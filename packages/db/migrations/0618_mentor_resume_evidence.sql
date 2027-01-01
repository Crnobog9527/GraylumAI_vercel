-- Additive and repeatable. Existing callers may omit the nullable evidence field.
BEGIN;
SET LOCAL lock_timeout = '5s';

-- Keep retry evidence across pause cleanup. Reversion: roll back callers first, retain evidence;
-- restore the prior full definitions in a subsequent migration only after draining paused mentors.
ALTER TABLE public.session_messages ADD COLUMN IF NOT EXISTS research_operation_ids uuid[];

-- Internal only. Run under the turn's existing locks, before consuming its hidden envelope.
CREATE OR REPLACE FUNCTION public.research_keep_attempts(t turns, journal jsonb)
RETURNS void LANGUAGE plpgsql SET search_path = public, pg_temp AS $function$
DECLARE a uuid := t.actor_id; s uuid := t.session_id; n bigint := t.id;
  envelope jsonb; item jsonb; result jsonb; batch jsonb := coalesce(journal->'operations','[]');
BEGIN
  IF t.kind <> 'mentor' OR NOT EXISTS (
    SELECT FROM runtime_sessions rs JOIN profiles u ON u.id=rs.actor_id
    WHERE rs.actor_id=a AND rs.id=s AND rs.content_deleted_at IS NULL AND rs.erased_at IS NULL AND u.is_deleted::text='false'
      AND NOT EXISTS (SELECT FROM account_erasure_requests e WHERE e.profile_id=a)
  ) THEN RETURN; END IF;
  IF t.state='paused' AND t.pause_reason='waiting_credits' THEN
    SELECT m.content::jsonb INTO envelope FROM session_messages m
      WHERE m.session_id=s AND m.turn_id=n AND m.role='user' AND NOT m.visible AND m.deleted_at IS NULL;
    IF envelope->>'kind'='mentor' AND envelope->>'moduleId'=t.policy#>>'{mentor,moduleId}'
      AND envelope->>'stepId'=t.policy#>>'{mentor,stepId}'
      AND (NOT envelope?'requestId' OR envelope->>'requestId'=opc_turn_root_request(a,n)::text) THEN
      batch := batch || coalesce(envelope#>'{research,operations}','[]');
    END IF;
  END IF;
  -- A partial checkpoint must not shadow a batch with a durable raw receipt.
  FOR result IN SELECT r.body::jsonb FROM turn_calls c JOIN turn_call_raw r ON r.turn_id=c.turn_id AND r.seq=c.seq
    WHERE c.turn_id=n AND c.call_kind='tool' AND c.tool_name IN ('benchmark_fetch','benchmark_discover')
      AND c.status IN ('ok','unusable') AND c.superseded_at IS NULL LOOP
    IF jsonb_typeof(result)='array' THEN batch := batch || result; END IF;
  END LOOP;
  FOR item IN SELECT value FROM jsonb_array_elements(batch)
    WHERE value->>'state' IN ('succeeded','unknown','failed') AND value#>>'{result,outcome}' IS DISTINCT FROM 'not_sent'
      AND value->>'id' IS NOT NULL AND value->>'identityHash' IS NOT NULL LOOP
    result := item->'result';
    IF jsonb_typeof(result)='object' THEN
      IF result?'call' THEN result := (result-'call') || jsonb_build_object('recoveryCall',result->'call'); END IF;
      IF jsonb_typeof(result->'items')='array' THEN
        result := jsonb_set(result,'{items}',coalesce((SELECT jsonb_agg(
          CASE WHEN x?'url' THEN (x-'url')||jsonb_build_object('recoveryUrl',x->'url') ELSE x END ORDER BY ord)
          FROM jsonb_array_elements(result->'items') WITH ORDINALITY v(x,ord)),'[]'));
      END IF;
      item := jsonb_set(item,'{result}',result||'{"privateAttempt":true}');
    END IF;
    item := item-'discoveryId';
    INSERT INTO research_plans(id, actor_id, budget_units, max_operations, operations, reserved_units, session_id, discovery_id, turn_actor_id, turn_id)
    VALUES ((item->>'id')::uuid, a, greatest(1, (item->>'quoteUnits')::bigint), 1, jsonb_build_array(jsonb_build_object('operationId', item->>'id',
      'identityHash', item->>'identityHash', 'maxQuoteUnits', (item->>'quoteUnits')::bigint)), (item->>'quoteUnits')::bigint, s,
      (item->>'discoveryId')::uuid, a, n) ON CONFLICT (id) DO NOTHING;
    INSERT INTO research_operations(id, plan_id, identity_hash, quote_units, dispatch_token, state, result)
    VALUES ((item->>'id')::uuid, (item->>'id')::uuid, item->>'identityHash', (item->>'quoteUnits')::bigint, gen_random_uuid(), item->>'state', item->'result')
    ON CONFLICT (id) DO NOTHING;
    IF NOT EXISTS (SELECT FROM research_operations o JOIN research_plans p ON p.id=o.plan_id
       WHERE o.id=(item->>'id')::uuid AND p.id=o.id AND p.actor_id=a AND p.session_id=s AND p.turn_id IS NOT NULL
         AND o.identity_hash=item->>'identityHash' AND p.erased_at IS NULL AND o.erased_at IS NULL) THEN
      RAISE EXCEPTION 'RESEARCH_SCOPE_DENIED' USING ERRCODE='42501';
    END IF;
  END LOOP;
END $function$;
REVOKE ALL ON FUNCTION public.research_keep_attempts(turns,jsonb) FROM PUBLIC, anon, authenticated, service_role;


CREATE OR REPLACE FUNCTION public.mentor_turn_prepare(p_actor_id uuid, p_session_id uuid, p_research boolean, p_refresh uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE a uuid := p_actor_id; s uuid := p_session_id; d opc_drafts; source jsonb;
BEGIN
  SELECT * INTO d FROM opc_drafts WHERE actor_id = a AND session_id = s;
  IF d.draft_id IS NULL THEN RETURN jsonb_build_object('source', jsonb_build_object('allowed', false)); END IF;
  -- Only a draft with a source pays for the whole chain, as turn_open requires.
  IF EXISTS (SELECT 1 FROM opc_account_strategy_drafts WHERE ownership<>'delivery' AND draft_id = d.draft_id)
    OR EXISTS (SELECT 1 FROM opc_draft_businesses db JOIN opc_businesses b ON b.id = db.business_id
      WHERE db.draft_id = d.draft_id AND b.current_source_version_id IS NOT NULL) THEN
    source := mentor_source_check(a, s);
  END IF;
  IF NOT p_research OR source->'allowed' = 'false'::jsonb THEN RETURN jsonb_build_object('source', source); END IF;
  RETURN jsonb_build_object('source', source, 'cards', research_user_cards(a, s),
    -- The user's Refresh of one account: null when it is not theirs, is used, or its answer was deleted.
    'refresh', CASE WHEN p_refresh IS NULL THEN NULL ELSE research_runtime_read(a, s, NULL, 'refresh', p_refresh) END,
    'cardDiscoveries', (SELECT coalesce(jsonb_object_agg(c.id, c.discovery_id), '{}'::jsonb) FROM research_selection_cards c
      WHERE c.actor_id = a AND c.session_id = s AND c.discovery_id IS NOT NULL), 'benchmarks', research_benchmark_rows(a, s),
    'shortfall', research_user_shortfall(a, s),
    'fetches', (SELECT coalesce(jsonb_agg(jsonb_build_object('id', f.id, 'attempt', f.attempt, 'platform', f.platform, 'account', f.account,
        'state', f.state, 'evidence', f.last_success)), '[]'::jsonb) FROM research_account_fetches f WHERE f.actor_id = a AND f.session_id = s AND f.account IS NOT NULL),
    -- What a deleted answer left of a charged or unknown fetch: no account, only its digest, so the same account is not paid for again.
    'fetchGuards', (SELECT coalesce(jsonb_agg(jsonb_build_object('id', f.id, 'platform', f.platform, 'accountKey', f.account_key, 'state', f.state)), '[]'::jsonb)
      FROM research_account_fetches f WHERE f.actor_id = a AND f.session_id = s AND f.account IS NULL),
    -- Every round of the session: a follow-up card reads a finished round's candidates, and a finished round is never run again.
    'discoveries', (SELECT coalesce(jsonb_agg(jsonb_build_object('discoveryId', x.id, 'keywords', x.keywords, 'platforms', to_jsonb(x.platforms),
        'cursor', x.cursor, 'state', x.state, 'keywordConfirmationId', x.keyword_confirmation_id)), '[]'::jsonb)
      FROM research_discoveries x WHERE x.actor_id = a AND x.session_id = s),
    -- turn_open refuses this read if a turn of the session closed after it: what is below would be stale, and could pay twice.
    'preparedAt', (SELECT coalesce(max(t.closed_at), 'epoch'::timestamptz) FROM turns t WHERE t.actor_id = a AND t.session_id = s),
    -- Look up exact operation ids in memory, only after authorizing a fetch. Keep this index
    -- separate from active discoveries: history is not evidence for the current round.
    'priorOperations', (SELECT coalesce(jsonb_object_agg(o.id, jsonb_build_object(
        'identityHash', o.identity_hash, 'state', o.state, 'result', o.result)), '{}'::jsonb)
      FROM research_operations o JOIN research_plans p ON p.id = o.plan_id
      -- Mirror turn_close / turn_resume_close: only a completed, delivered reply
      -- applies public research. Unknown and failed private receipts can have no result.
      JOIN turns t ON t.actor_id = p.actor_id AND t.id = p.turn_id AND t.session_id = p.session_id
      WHERE p.actor_id = a AND p.session_id = s AND o.erased_at IS NULL AND p.erased_at IS NULL
        AND t.kind = 'mentor' AND t.state = 'closed' AND NOT (t.close_kind = 'completed' AND t.delivered)),
    'operations', (SELECT coalesce(jsonb_agg(jsonb_build_object('id', o.id, 'identityHash', o.identity_hash, 'state', o.state, 'result', o.result)), '[]'::jsonb)
      FROM research_operations o JOIN research_plans p ON p.id = o.plan_id
      WHERE p.actor_id = a AND p.session_id = s AND o.erased_at IS NULL AND p.erased_at IS NULL
        AND p.discovery_id IN (SELECT x.id FROM research_discoveries x WHERE x.actor_id = a AND x.session_id = s AND x.state = 'running')),
    -- Receipts of a turn that ended before it could apply them (a crash): their lookups are paid, so they are reused, not resent.
    'unapplied', (SELECT coalesce(jsonb_agg(r.body::jsonb), '[]'::jsonb) FROM turns t JOIN turn_calls c ON c.turn_id = t.id AND c.call_kind = 'tool'
      JOIN turn_call_raw r ON r.turn_id = c.turn_id AND r.seq = c.seq
      WHERE t.actor_id = a AND t.session_id = s AND t.kind = 'mentor' AND t.opened_at > clock_timestamp() - interval '1 day'
        AND NOT EXISTS (SELECT 1 FROM research_plans p WHERE p.actor_id = a AND p.turn_id = t.id)));
END $function$;

CREATE OR REPLACE FUNCTION public.research_turn_apply(p_actor_id uuid, t turns, p jsonb)
 RETURNS void
 LANGUAGE plpgsql
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE a uuid := p_actor_id; s uuid := t.session_id; item jsonb; f research_account_fetches; n bigint := t.id; key text;
BEGIN
  IF t.kind IS DISTINCT FROM 'mentor' OR a IS DISTINCT FROM t.actor_id THEN
    RAISE EXCEPTION 'RESEARCH_SCOPE_DENIED' USING ERRCODE='42501';
  END IF;
  IF p ? 'privateOnly' THEN
    PERFORM public.research_keep_attempts(t,p->'privateOnly');
    RETURN;
  END IF;
  -- Replayed by a repeated close: every write below is keyed by the ids Node chose during the turn.
  -- The discovery first: a candidate card names it, and a short card needs its completed state.
  FOR item IN SELECT * FROM jsonb_array_elements(coalesce(p->'discoveries', '[]')) LOOP
    INSERT INTO research_discoveries(id, actor_id, session_id, turn_actor_id, turn_id, keyword_confirmation_id, platforms, keywords, cursor, state)
    SELECT (item->>'id')::uuid, a, s, a, n, c.confirmation_id, ARRAY(SELECT jsonb_array_elements_text(item->'platforms')), c.confirmed_items,
      item->'cursor', item->>'state'
    FROM research_selection_cards c WHERE c.confirmation_id = (item->>'keywordConfirmationId')::uuid AND c.actor_id = a AND c.session_id = s AND c.kind = 'keywords'
    ON CONFLICT (id) DO UPDATE SET cursor = excluded.cursor, state = excluded.state, updated_at = clock_timestamp()
      WHERE research_discoveries.actor_id = a AND research_discoveries.session_id = s;
    IF NOT FOUND AND NOT EXISTS (SELECT 1 FROM research_discoveries WHERE id = (item->>'id')::uuid AND actor_id = a AND session_id = s) THEN
      RAISE EXCEPTION 'RESEARCH_NOT_CONFIRMED';
    END IF;
  END LOOP;
  FOR item IN SELECT * FROM jsonb_array_elements(coalesce(p->'cards', '[]')) LOOP
    PERFORM research_card_create(a, (item->>'id')::uuid, s, NULL, item->'payload');
    UPDATE research_selection_cards SET turn_actor_id = a, turn_id = n WHERE id = (item->>'id')::uuid AND actor_id = a AND execution_id IS NULL;
  END LOOP;
  FOR item IN SELECT * FROM jsonb_array_elements(coalesce(p->'operations', '[]')) LOOP
    INSERT INTO research_plans(id, actor_id, budget_units, max_operations, operations, reserved_units, session_id, discovery_id, turn_actor_id, turn_id)
    VALUES ((item->>'id')::uuid, a, greatest(1, (item->>'quoteUnits')::bigint), 1, jsonb_build_array(jsonb_build_object('operationId', item->>'id',
      'identityHash', item->>'identityHash', 'maxQuoteUnits', (item->>'quoteUnits')::bigint)), (item->>'quoteUnits')::bigint, s,
      (item->>'discoveryId')::uuid, a, n) ON CONFLICT (id) DO NOTHING;
    INSERT INTO research_operations(id, plan_id, identity_hash, quote_units, dispatch_token, state, result)
    VALUES ((item->>'id')::uuid, (item->>'id')::uuid, item->>'identityHash', (item->>'quoteUnits')::bigint, gen_random_uuid(), item->>'state', item->'result')
    ON CONFLICT (id) DO NOTHING;
  END LOOP;
  -- After the operations: a fetch's evidence cites them (research_benchmark_project).
  FOR item IN SELECT * FROM jsonb_array_elements(coalesce(p->'fetches', '[]')) LOOP
    f := NULL;
    key := encode(sha256(convert_to(s::text || ':' || research_account_key(item->>'platform', item->>'account'), 'utf8')), 'hex');
    INSERT INTO research_account_fetches(id, actor_id, session_id, turn_actor_id, turn_id, platform, account, account_key, state, attempt)
    VALUES ((item->>'id')::uuid, a, s, a, n, item->>'platform', item->>'account', key, 'in_progress', (item->>'attempt')::uuid)
    ON CONFLICT (session_id, platform, account_key) DO UPDATE SET state = 'in_progress', attempt = excluded.attempt, execution_id = NULL,
      turn_actor_id = a, turn_id = n, evidence = NULL, updated_at = clock_timestamp()
      WHERE research_account_fetches.actor_id = a AND research_account_fetches.attempt <> excluded.attempt
    RETURNING * INTO f;
    IF f.id IS NULL THEN CONTINUE; END IF; -- This attempt was applied by an earlier close.
    IF item ? 'refreshId' THEN
      UPDATE research_refresh_grants SET used_at = coalesce(used_at, clock_timestamp()), used_turn_id = n
       WHERE id = (item->>'refreshId')::uuid AND actor_id = a AND session_id = s;
    END IF;
    PERFORM research_account_fetch_finish(a, f.id, f.attempt, item->>'state', nullif(item->'evidence', 'null'::jsonb));
    -- Only a check that succeeded counts as a round (Owner 10-27).
    IF (item->'pasted') = 'true'::jsonb AND item->>'state' = 'succeeded' THEN
      UPDATE research_account_fetches SET pasted_turns = array_append(pasted_turns, n) WHERE id = f.id AND NOT (n = ANY(pasted_turns));
    END IF;
  END LOOP;
  FOR item IN SELECT * FROM jsonb_array_elements(coalesce(p->'shortfalls', '[]')) LOOP
    BEGIN
      PERFORM research_benchmark_shortfall_offer(a, s, NULL, (item->>'id')::uuid);
      UPDATE research_benchmark_shortfalls SET turn_actor_id = a, turn_id = n WHERE id = (item->>'id')::uuid AND actor_id = a AND execution_id IS NULL;
    EXCEPTION WHEN raise_exception THEN NULL; -- Not due once the real counts are in: no card.
    END;
  END LOOP;
  UPDATE opc_drafts SET research_rounds = research_benchmark_rounds(a, s), research_qualified = research_benchmark_qualified(a, s)
   WHERE actor_id = a AND session_id = s;
  -- Associate only paid private results reused by this delivered answer, never the whole checkpoint.
  IF jsonb_array_length(p->'reusedOperations') > 0 THEN
    UPDATE session_messages m SET research_operation_ids = (
      SELECT array_agg(DISTINCT o.id)
      FROM jsonb_array_elements(p->'reusedOperations') ref
      JOIN research_operations o ON o.id=(ref->>'id')::uuid AND o.identity_hash=ref->>'identityHash'
      JOIN research_plans plan ON plan.id=o.plan_id AND plan.actor_id=a AND plan.session_id=s
      WHERE o.state='succeeded' AND plan.turn_id IS NOT NULL AND o.erased_at IS NULL AND plan.erased_at IS NULL
        AND o.result ?| ARRAY['privateAttempt','recoveryCall']
    ) WHERE m.session_id=s AND m.turn_id=n AND m.role='assistant' AND m.visible AND m.deleted_at IS NULL;
  END IF;
END $function$;

CREATE OR REPLACE FUNCTION public.turn_resume_close(p_actor_id uuid, p_turn_id bigint, p_carried integer)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE t turns; credits integer; n_total numeric; pending_upper numeric; pending boolean; marker timestamptz;
BEGIN
  -- The profile, the session and this turn are locked already (turn_open, turn_resume_carry).
  SELECT * INTO t FROM turns WHERE actor_id = p_actor_id AND id = p_turn_id;
  -- Keep in step with turn_close: the turn-core recovery suite compares this close with turn_close's on the same paused turn.
  UPDATE turn_calls SET status = 'unknown', cost_pending = true
   WHERE turn_id = p_turn_id AND status IN ('dispatched','identified');
  SELECT ceil((t.policy->>'q')::numeric * coalesce(sum(nominal_usd * multiplier) FILTER (WHERE status = 'ok' AND call_kind <> 'decision' AND superseded_at IS NULL), 0))::integer,
         coalesce(sum(turn_call_spent_usd(call_kind, nominal_usd, actual_usd)) FILTER (WHERE status = 'ok'), 0) + coalesce(sum(actual_usd) FILTER (WHERE status = 'unusable'), 0),
         coalesce(sum(upper_usd) FILTER (WHERE cost_pending), 0),
         coalesce(bool_or(cost_pending), false)
    INTO credits, n_total, pending_upper, pending
  FROM turn_calls WHERE turn_id = p_turn_id;
  credits := credits + coalesce((t.policy->>'carriedCredits')::int, 0);
  UPDATE daily_spend SET spent_usd = spent_usd + n_total,
      reserved_usd = greatest(reserved_usd - (t.reserved_usd - pending_upper), 0)
    WHERE day = (t.policy->>'day')::date AND bucket = (t.policy->>'bucket')::smallint;
  marker := clock_timestamp();
  PERFORM public.turn_settle_holds(p_actor_id, t, 0);
  -- What it carries is not borne by the platform: only what the chain finally does not charge is recorded as absorbed.
  UPDATE turns SET state = 'closed', pause_reason = NULL, close_kind = 'failed', closed_at = marker, updated_at = marker,
      charged_credits = 0, absorbed_credits = greatest(credits - p_carried, 0),
      settlement = CASE WHEN pending THEN 'pending' ELSE 'done' END,
      stopped_by_user = false, delivered = false, failure_code = 'resumed'
    WHERE actor_id = p_actor_id AND id = p_turn_id;
  IF t.kind = 'mentor' THEN
    PERFORM public.research_turn_apply(p_actor_id,t,jsonb_build_object('privateOnly',NULL));
  END IF;
  DELETE FROM session_messages WHERE session_id = t.session_id AND turn_id = p_turn_id AND NOT visible;
  UPDATE runtime_sessions SET active_turn_id = NULL
    WHERE id = t.session_id AND actor_id = p_actor_id AND active_turn_id = p_turn_id;
END $function$;

CREATE OR REPLACE FUNCTION public.turn_close(p_actor_id uuid, p_turn_id bigint, p_close_kind text, p_messages jsonb DEFAULT '[]'::jsonb, p_delivered boolean DEFAULT false, p_refund_all boolean DEFAULT false, p_failure_code text DEFAULT NULL::text, p_kind_result jsonb DEFAULT NULL::jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  t turns; s runtime_sessions; q numeric; n_total numeric; pending_upper numeric; credits integer; charge integer; h integer;
  v_kind text := p_close_kind; tomb jsonb; next_seq integer; msg jsonb; pending boolean; user_pending boolean;
  apply_research boolean := false; marker timestamptz; kind_result jsonb; voice_only boolean;
BEGIN
  IF p_close_kind NOT IN ('completed','stopped','failed','interrupted','expired','erased') THEN
    RAISE EXCEPTION 'TURN_CLOSE_INVALID' USING ERRCODE='22023';
  END IF;
  SELECT * INTO t FROM turns WHERE actor_id = p_actor_id AND id = p_turn_id;
  IF t.id IS NULL THEN RAISE EXCEPTION 'TURN_DENIED' USING ERRCODE='42501'; END IF;
  -- Lock order: the profile, the session, the turn, then the stop-loss bucket (as turn_open and the erasure functions). The
  -- profile also serializes the actor's closes (the free-stop count) before the settlement locks it again.
  PERFORM 1 FROM profiles WHERE id = p_actor_id FOR UPDATE;
  IF t.session_id IS NOT NULL THEN SELECT * INTO s FROM runtime_sessions WHERE id = t.session_id FOR UPDATE; END IF;
  SELECT * INTO t FROM turns WHERE actor_id = p_actor_id AND id = p_turn_id FOR UPDATE;
  IF t.state = 'closed' THEN
    -- Closed with a provider cost still unknown: calling turn_close again settles what has become known since (recovery, a late
    -- receipt). The close itself (kind, messages) is kept; each receipt is counted once, by settled_at after the last pass
    -- (both stamped with clock_timestamp under this turn's row lock, so a receipt and a pass never miss each other).
    IF t.settlement = 'pending' THEN
      marker := clock_timestamp();
      SELECT coalesce(sum(turn_call_spent_usd(call_kind, nominal_usd, actual_usd)) FILTER (WHERE status = 'ok'), 0) + coalesce(sum(actual_usd) FILTER (WHERE status = 'unusable'), 0),
             coalesce(sum(upper_usd), 0)
        INTO n_total, pending_upper
      FROM turn_calls WHERE turn_id = p_turn_id AND NOT cost_pending AND settled_at > t.updated_at;
      UPDATE daily_spend SET spent_usd = spent_usd + n_total, reserved_usd = greatest(reserved_usd - pending_upper, 0)
        WHERE day = (t.policy->>'day')::date AND bucket = (t.policy->>'bucket')::smallint;
      q := (t.policy->>'q')::numeric;
      -- The user's base is what it was at the close plus the late model receipts: a tool whose result was unknown at the close
      -- stays 0 to the user (2.5.2) however late its receipt comes; only its cost goes to the stop-loss above.
      -- A replaced attempt's late receipt (0553) is the platform's: never in the user's base, never holding their settlement.
      SELECT ceil(q * coalesce(sum(nominal_usd * multiplier) FILTER (WHERE status = 'ok' AND call_kind <> 'decision'
               AND superseded_at IS NULL AND NOT (call_kind = 'tool' AND settled_at > t.closed_at)), 0))::integer,
             coalesce(bool_or(cost_pending), false), coalesce(bool_or(cost_pending AND call_kind = 'model' AND superseded_at IS NULL), false)
        INTO credits, pending, user_pending
      FROM turn_calls WHERE turn_id = p_turn_id;
      credits := credits + coalesce((t.policy->>'carriedCredits')::int, 0);
      IF t.charged_credits IS NULL AND NOT user_pending THEN
        charge := CASE WHEN t.kind = 'report' THEN (public.turn_report_settlement(t, t.close_kind, t.delivered, credits,
            t.reserved_credits + coalesce((t.policy->>'carriedCredits')::int, 0), t.closed_at)).charge
          ELSE public.turn_user_charge(p_actor_id, p_turn_id, t.close_kind, t.delivered,
          coalesce((t.policy->>'closeRefundAll')::boolean, false), credits,
          t.reserved_credits + coalesce((t.policy->>'carriedCredits')::int, 0), (t.policy->>'fixedCredits')::int, t.closed_at) END;
        PERFORM public.turn_settle_holds(p_actor_id, t, charge);
        t.charged_credits := charge; t.absorbed_credits := greatest(credits - charge, 0);
      END IF;
      UPDATE turns SET charged_credits = t.charged_credits, absorbed_credits = t.absorbed_credits,
          settlement = CASE WHEN pending THEN 'pending' ELSE 'done' END, updated_at = marker
        WHERE actor_id = p_actor_id AND id = p_turn_id RETURNING * INTO t;
    END IF;
    RETURN jsonb_build_object('turnId', t.id, 'closeKind', t.close_kind, 'chargedCredits', t.charged_credits,
      'absorbedCredits', t.absorbed_credits, 'settlement', t.settlement, 'replay', true);
  END IF;
  -- Only a report can be stopped by its user (Owner 10-28).
  IF v_kind = 'stopped' AND t.kind <> 'report' THEN RAISE EXCEPTION 'TURN_STOP_NOT_ALLOWED' USING ERRCODE='42501'; END IF;
  IF p_refund_all AND v_kind NOT IN ('failed','expired','erased') THEN RAISE EXCEPTION 'TURN_CLOSE_INVALID' USING ERRCODE='22023'; END IF;
  -- A tombstone wins: nothing is saved and the turn closes as erased.
  IF t.kind = 'report' THEN v_kind := public.turn_report_close_kind(t, v_kind); END IF;
  -- Only chat binds a writing voice. Other kinds keep their original checks, including voice generation.
  IF t.kind = 'chat' THEN
    tomb := public.turn_tombstones(p_actor_id, t.session_id, t.policy);
    IF t.policy ? 'voiceVersionId' AND (tomb->>'voiceSourceRevoked')::boolean
      AND (public.voice_turn_selected(p_actor_id,t.policy)).id IS NOT NULL THEN
      -- The actor's turn is locked above, in the same order as receipt recording.
      DELETE FROM turn_call_raw WHERE turn_id=t.id;
    END IF;
  ELSE
    tomb := public.turn_base_tombstones(p_actor_id, t.session_id, t.policy);
  END IF;
  IF v_kind IN ('completed','stopped') AND ((tomb->>'sessionTombstoned')::boolean OR (tomb->>'accountErasing')::boolean
    OR (tomb->>'voiceSourceRevoked')::boolean) THEN v_kind := 'erased'; END IF;
  -- VOICE-ABORT-FIX (0535): erased only because the writing voice it used was deleted (the conversation and the account are
  -- still there). Only this round's reply is void: the user's own message is kept below, so the conversation is not emptied.
  voice_only := v_kind = 'erased' AND t.session_id IS NOT NULL AND (tomb->>'voiceSourceRevoked')::boolean
    AND NOT (tomb->>'sessionTombstoned')::boolean AND NOT (tomb->>'accountErasing')::boolean;
  -- The per-kind hook: what a kind keeps from its result (a draft, a report, a verdict) is written in the same transaction as the
  -- close, by that kind's own function (e.g. turn_mentor_apply(t, v_kind, p_kind_result)), one branch per kind:
  --   IF t.kind = '<kind>' THEN PERFORM public.turn_<kind>_apply(...); ELSE ... END IF;
  -- A kind without a branch has its result refused rather than dropped.
  IF t.kind = 'mentor' AND v_kind<>'erased' AND NOT (tomb->>'accountErasing')::boolean
     AND NOT (tomb->>'sessionTombstoned')::boolean THEN
    IF v_kind='completed' AND p_delivered THEN
      apply_research := p_kind_result ? 'research';
    ELSE
      -- Capture attempts before the hidden pause envelope is consumed.
      PERFORM public.research_turn_apply(p_actor_id,t,jsonb_build_object('privateOnly',p_kind_result->'research'));
    END IF;
  END IF;
  IF p_kind_result IS NOT NULL THEN
    IF t.kind = 'mentor' THEN
      -- V2-5: the organizer's checklist patches; only a delivered completed turn applies them (an erased one saves nothing).
      IF v_kind = 'completed' AND p_delivered AND p_kind_result ? 'organizerInput' THEN kind_result := public.turn_mentor_apply(p_actor_id, p_turn_id, p_kind_result); END IF;
      -- TURN-STEPS: the steps the reply showed (the step's method read, a source read, a search), kept for a delivered completed turn so a
      -- reload shows them again. Best effort, as for a chat turn: its own savepoint, so a failure there never touches the close or the settlement.
      IF v_kind = 'completed' AND p_delivered AND p_kind_result ? 'steps' THEN
        BEGIN
          IF NOT public.turn_chat_steps_apply(p_actor_id, p_turn_id, p_kind_result->'steps') THEN
            RAISE WARNING 'turn_chat_steps_apply refused the steps of turn %', p_turn_id;
          END IF;
        EXCEPTION WHEN OTHERS THEN
          RAISE WARNING 'turn_chat_steps_apply failed: %', SQLERRM;
        END;
      END IF;
    ELSIF t.kind = 'report' THEN
      PERFORM public.turn_report_apply(t, v_kind, p_kind_result);
    ELSIF t.kind = 'plan' THEN
      PERFORM public.turn_plan_apply(t, v_kind, p_kind_result);
    ELSIF t.kind = 'voice' THEN
      PERFORM public.turn_voice_apply(t, v_kind, p_kind_result);
    ELSIF t.kind = 'minutes' THEN
      -- CONTENT-CONVERSATION-2 (0542): the minutes are one message of the conversation that is never visible, so no later turn's
      -- history (turn_open step 5) and no page read (turn_session_view) ever holds them; turn_session_minutes lists them. Deleting the
      -- conversation, its content or the account clears them with every other message.
      IF jsonb_typeof(p_kind_result) IS DISTINCT FROM 'object' OR jsonb_typeof(p_kind_result->'minutes') IS DISTINCT FROM 'string'
        OR EXISTS (SELECT 1 FROM jsonb_object_keys(p_kind_result) AS k(key) WHERE k.key <> 'minutes')
        OR char_length(p_kind_result->>'minutes') NOT BETWEEN 1 AND 40000 THEN
        RAISE EXCEPTION 'TURN_KIND_RESULT_UNSUPPORTED' USING ERRCODE='22023';
      END IF;
      IF v_kind = 'completed' AND p_delivered THEN
        SELECT coalesce(max(seq), 0) + 1 INTO next_seq FROM session_messages WHERE session_id = t.session_id;
        INSERT INTO session_messages (session_id, seq, role, turn_id, content, content_hash, visible)
          VALUES (t.session_id, next_seq, 'assistant', p_turn_id, p_kind_result->>'minutes',
            encode(sha256(convert_to(p_kind_result->>'minutes', 'UTF8')), 'hex'), false);
      END IF;
    ELSIF t.kind = 'chat' THEN
      -- PUBLISH-MONITOR: the numbers the coach read from the user's screenshots in this reply, and TURN-STEPS: the steps the reply
      -- showed (a tool kind, an end state, a Skill's public name, a count). Both are best effort: a failure in either never touches
      -- the close or the settlement below (each has its own savepoint that rolls back only itself), and only a delivered completed
      -- turn saves them (an erased or failed one saves nothing). A chat result holds at most these two keys; any other is still
      -- refused, as before.
      IF jsonb_typeof(p_kind_result) IS DISTINCT FROM 'object' OR p_kind_result = '{}'::jsonb
        OR EXISTS (SELECT 1 FROM jsonb_object_keys(p_kind_result) AS k(key) WHERE k.key NOT IN ('coachScreenshots', 'steps')) THEN
        RAISE EXCEPTION 'TURN_KIND_RESULT_UNSUPPORTED' USING ERRCODE='22023';
      END IF;
      IF v_kind = 'completed' AND p_delivered AND p_kind_result ? 'coachScreenshots' THEN
        BEGIN
          PERFORM public.turn_chat_screenshots_apply(p_actor_id, p_kind_result->'coachScreenshots');
        EXCEPTION WHEN OTHERS THEN
          RAISE WARNING 'turn_chat_screenshots_apply failed: %', SQLERRM;
        END;
      END IF;
      IF v_kind = 'completed' AND p_delivered AND p_kind_result ? 'steps' THEN
        BEGIN
          IF NOT public.turn_chat_steps_apply(p_actor_id, p_turn_id, p_kind_result->'steps') THEN
            RAISE WARNING 'turn_chat_steps_apply refused the steps of turn %', p_turn_id;
          END IF;
        EXCEPTION WHEN OTHERS THEN
          RAISE WARNING 'turn_chat_steps_apply failed: %', SQLERRM;
        END;
      END IF;
    ELSE
      RAISE EXCEPTION 'TURN_KIND_RESULT_UNSUPPORTED' USING ERRCODE='22023';
    END IF;
  END IF;

  -- Calls without a final receipt: their cost is unknown; it is never presumed zero and never retried (2.5.2).
  UPDATE turn_calls SET status = 'unknown', cost_pending = true
   WHERE turn_id = p_turn_id AND status IN ('dispatched','identified');
  q := (t.policy->>'q')::numeric;
  -- N = ceil(q x sum(n_i x m_i)) over the known receipts the user pays for (never the positioning check); n_total is the provider
  -- cost of every receipt, the positioning check and the platform-paid unusable results included, which the stop-loss counts; a
  -- tool receipt counts its whole known supplier cost (turn_call_spent_usd), the subcalls the user does not pay for included.
  -- An attempt replaced by its automatic retry (turn_call_supersede, 0553) is the platform's: its cost is in n_total and the
  -- stop-loss as any other, never in the user's base N, and its unknown cost does not hold the user's settlement.
  SELECT ceil(q * coalesce(sum(nominal_usd * multiplier) FILTER (WHERE status = 'ok' AND call_kind <> 'decision' AND superseded_at IS NULL), 0))::integer,
         coalesce(sum(turn_call_spent_usd(call_kind, nominal_usd, actual_usd)) FILTER (WHERE status = 'ok'), 0) + coalesce(sum(actual_usd) FILTER (WHERE status = 'unusable'), 0),
         coalesce(sum(upper_usd) FILTER (WHERE cost_pending), 0),
         coalesce(bool_or(cost_pending), false),
         -- Only an unknown model call holds the user's settlement: a third-party tool whose result is unknown is 0 to the user
         -- (Owner 10-13, plan 2.5.2) and the positioning check is never theirs; both keep only the provider cost pending.
         coalesce(bool_or(cost_pending AND call_kind = 'model' AND superseded_at IS NULL), false)
    INTO credits, n_total, pending_upper, pending, user_pending
  FROM turn_calls WHERE turn_id = p_turn_id;
  -- Credits a resumed turn carried from the turn it continues (V2-8): settled here, once, under this turn's rule.
  credits := credits + coalesce((t.policy->>'carriedCredits')::int, 0);
  -- H: the whole hold, the carried credits included (reserved_credits leaves them out for the calls' own checks).
  h := t.reserved_credits + coalesce((t.policy->>'carriedCredits')::int, 0);

  -- Stop-loss: what is known is spent; the reservation of calls with an unknown cost stays until recovery settles them.
  UPDATE daily_spend SET spent_usd = spent_usd + n_total,
      reserved_usd = greatest(reserved_usd - (t.reserved_usd - pending_upper), 0)
    WHERE day = (t.policy->>'day')::date AND bucket = (t.policy->>'bucket')::smallint;

  -- What the user pays (turn_user_charge: D = min(N, H), the stop and fixed-price rules).
  -- One instant for this close, taken under the account lock: the stop count, closed_at and the settlement pass all use it, so a
  -- concurrent close of the same actor that committed first is always before it, and a later settlement counts the same.
  marker := clock_timestamp();
  IF t.kind = 'report' THEN
    SELECT r.charge, user_pending AND NOT r.settle_now INTO charge, user_pending FROM public.turn_report_settlement(t, v_kind, p_delivered, credits, h, marker) r;
  ELSE
    charge := public.turn_user_charge(p_actor_id, p_turn_id, v_kind, p_delivered, p_refund_all, credits, h,
      (t.policy->>'fixedCredits')::int, marker);
  END IF;

  -- Credits: settled once, each freeze of the turn exactly once; with an unknown model cost they all wait for recovery.
  -- settlement stays 'pending' while any provider cost is unknown, so recovery still settles the stop-loss; a repeated credit
  -- settlement of the same freeze returns the first one.
  IF NOT user_pending THEN PERFORM public.turn_settle_holds(p_actor_id, t, charge); END IF;

  -- What a paused turn kept for its resume ends with it (the 24-hour expiry closes here).
  IF t.state = 'paused' THEN DELETE FROM session_messages WHERE session_id = t.session_id AND turn_id = p_turn_id AND NOT visible; END IF;

  -- The messages of a delivered turn, appended in order.
  -- A round voided by a deleted voice keeps only the user's message (voice_only above).
  IF (v_kind IN ('completed','stopped') OR voice_only) AND t.session_id IS NOT NULL AND jsonb_typeof(p_messages) = 'array' THEN
    SELECT coalesce(max(seq), 0) INTO next_seq FROM session_messages WHERE session_id = t.session_id;
    FOR msg IN SELECT value FROM jsonb_array_elements(p_messages) WHERE NOT voice_only OR value->>'role' = 'user' LOOP
      next_seq := next_seq + 1;
      INSERT INTO session_messages (session_id, seq, role, turn_id, content, content_hash)
        VALUES (t.session_id, next_seq, msg->>'role', p_turn_id, msg->>'content', encode(sha256(convert_to(msg->>'content', 'UTF8')), 'hex'));
    END LOOP;
  END IF;

  -- The assistant message must exist before attaching a validated operation. Still one close transaction.
  IF apply_research THEN
    PERFORM public.research_turn_apply(p_actor_id,t,(p_kind_result->'research') - 'privateOnly');
  END IF;

  -- updated_at marks this settlement pass (see the closed branch above); a full refund still owed is kept with the turn.
  UPDATE turns SET state = 'closed', pause_reason = NULL, close_kind = v_kind, closed_at = marker, updated_at = marker,
      policy = CASE WHEN user_pending AND p_refund_all THEN policy || '{"closeRefundAll": true}'::jsonb ELSE policy END,
      charged_credits = CASE WHEN user_pending THEN NULL ELSE charge END,
      absorbed_credits = CASE WHEN user_pending THEN NULL ELSE greatest(credits - charge, 0) END,
      settlement = CASE WHEN pending THEN 'pending' ELSE 'done' END,
      stopped_by_user = (v_kind = 'stopped'), delivered = p_delivered AND v_kind IN ('completed','stopped'),
      failure_code = p_failure_code
    WHERE actor_id = p_actor_id AND id = p_turn_id RETURNING * INTO t;
  IF s.id IS NOT NULL AND s.active_turn_id = p_turn_id THEN UPDATE runtime_sessions SET active_turn_id = NULL WHERE id = s.id; END IF;
  RETURN jsonb_build_object('turnId', t.id, 'closeKind', t.close_kind, 'chargedCredits', t.charged_credits,
    'absorbedCredits', t.absorbed_credits, 'settlement', t.settlement, 'replay', false, 'kindResult', kind_result) || tomb;
END $function$;

CREATE OR REPLACE FUNCTION public.research_user_evidence(a uuid, p_limit integer, p_cursor_time timestamp with time zone, p_cursor_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE output jsonb;
BEGIN
 PERFORM bill2_actor(a);
 IF p_limit NOT BETWEEN 1 AND 101 OR (p_cursor_time IS NULL)<>(p_cursor_id IS NULL)
 THEN RAISE EXCEPTION 'RESEARCH_SCOPE_DENIED' USING ERRCODE='42501';END IF;
 SELECT coalesce(jsonb_agg(row ORDER BY stamp DESC,oid DESC),'[]'::jsonb) INTO output FROM (
  SELECT o.created_at stamp,o.id oid,jsonb_build_object(
   'operationId',o.id,'toolName',o.result->>'toolName','args',CASE WHEN NOT flags.hidden THEN o.result->'args' END,'state',o.state,
   'query',coalesce(o.result->'call',CASE WHEN flags.released THEN o.result->'recoveryCall' END)->>'query','platform',coalesce(o.result->'call',CASE WHEN flags.released THEN o.result->'recoveryCall' END)->>'platform','dataKind',coalesce(o.result->'call',CASE WHEN flags.released THEN o.result->'recoveryCall' END)->>'dataKind',
   'fetchedAt',o.result->>'fetchedAt',
   'itemCount',CASE WHEN jsonb_typeof(o.result->'items')='array' THEN jsonb_array_length(o.result->'items') END,
   'truncated',o.result->'truncated',
   'sources',coalesce((SELECT jsonb_agg(coalesce(item->>'url',CASE WHEN flags.released THEN item->>'recoveryUrl' END)) FROM jsonb_array_elements(
     CASE WHEN jsonb_typeof(o.result->'items')='array' THEN o.result->'items' ELSE '[]'::jsonb END) item
     WHERE jsonb_typeof(coalesce(item->'url',CASE WHEN flags.released THEN item->'recoveryUrl' END))='string'),'[]'::jsonb),
   'sessionId',s.id,'sessionTitle',coalesce(n.name,(SELECT left(nullif(btrim(m.content),''),80)
     FROM session_messages m WHERE m.session_id=s.id AND m.role='user' AND m.visible AND m.deleted_at IS NULL
     ORDER BY m.seq LIMIT 1)),
   'createdAt',o.created_at) row
  FROM research_operations o JOIN research_plans p ON p.id=o.plan_id AND p.actor_id=a
  JOIN runtime_sessions s ON s.id=p.session_id AND s.actor_id=a
  CROSS JOIN LATERAL (SELECT o.result ?| ARRAY['privateAttempt','recoveryCall'] AS hidden,
    o.state='succeeded' AND EXISTS (
      SELECT FROM session_messages m JOIN turns t ON t.id=m.turn_id AND t.actor_id=a AND t.session_id=m.session_id
      WHERE m.session_id=s.id AND m.role='assistant' AND m.visible AND m.deleted_at IS NULL
        AND t.kind='mentor' AND t.state='closed' AND t.close_kind='completed' AND t.delivered
        AND o.id=ANY(m.research_operation_ids)
    ) AS released) flags
  LEFT JOIN runtime_session_names n ON n.session_id=s.id AND n.actor_id=a
  WHERE o.erased_at IS NULL AND p.erased_at IS NULL AND p.turn_id IS NOT NULL
   AND s.content_deleted_at IS NULL AND s.erased_at IS NULL AND o.state IN ('succeeded','failed','unknown')
   AND CASE WHEN s.scope->>'kind'='positioning_draft' THEN
     session_view_allowed(a,s.id) AND turn_mentor_draft_allowed(a,(s.scope->>'draftId')::uuid)
       AND turn_mentor_source_live((s.scope->>'draftId')::uuid)
     ELSE true END
   AND (p_cursor_time IS NULL OR (o.created_at,o.id)<(p_cursor_time,p_cursor_id))
  ORDER BY o.created_at DESC,o.id DESC LIMIT p_limit
 ) records;
 RETURN output;
END $function$;

-- Resolve only the authenticated root's own chain. The ordinary view remains current.
CREATE OR REPLACE FUNCTION public.turn_coach_session_view(p_actor_id uuid, p_session_id uuid, p_after_seq integer,
  p_root_request_id uuid, p_coach_scope jsonb)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $function$
DECLARE result jsonb; current_turn turns; prior bigint; seen bigint[]:='{}'; expected jsonb; confirmed_choice uuid; older_replay boolean:=false;
BEGIN
  -- The handler checks session_view_allowed and coachAccess before this read. Recheck the
  -- pilot's narrower positioning scope on the message snapshot. In particular no revision
  -- can reach this path (it would need the full account source and evidence chain).
  IF NOT EXISTS (
    SELECT FROM runtime_sessions rs JOIN opc_drafts d ON d.actor_id=rs.actor_id AND d.session_id=rs.id
    WHERE rs.actor_id=p_actor_id AND rs.id=p_session_id AND d.mode='mentor'
      AND rs.scope->>'kind'='positioning_draft' AND rs.scope->>'draftId'=d.draft_id::text
      AND NOT (rs.scope ?| ARRAY['projectId','workItemId'])
      AND NOT EXISTS (SELECT FROM opc_account_strategy_drafts b WHERE b.draft_id=d.draft_id AND b.ownership<>'delivery')
  )
    OR EXISTS (SELECT FROM account_erasure_requests WHERE profile_id=p_actor_id) THEN
    RAISE EXCEPTION 'TURN_SESSION_DENIED' USING ERRCODE='42501';
  END IF;
  result := turn_session_view(p_actor_id,p_session_id,p_after_seq)||jsonb_build_object('matchedClose',NULL);
  IF NOT EXISTS (
    SELECT FROM runtime_sessions s JOIN opc_drafts d ON d.actor_id=s.actor_id AND d.session_id=s.id
    JOIN opc_draft_businesses db ON db.draft_id=d.draft_id
    JOIN opc_businesses b ON b.id=db.business_id AND b.actor_id=s.actor_id
    JOIN artifact_projects p ON p.id=d.project_id AND p.actor_id=d.actor_id
    JOIN artifact_rounds r ON r.id=d.round_id AND r.project_id=p.id
    WHERE s.id=p_session_id AND s.actor_id=p_actor_id AND s.scope->>'kind'='positioning_draft'
      AND s.scope->>'draftId'=d.draft_id::text AND d.mode='mentor' AND b.archived_at IS NULL
      AND turn_mentor_draft_allowed(p_actor_id,d.draft_id) AND turn_mentor_source_live(d.draft_id)
      AND b.id::text=p_coach_scope->>'businessId' AND d.draft_id::text=p_coach_scope->>'draftId'
      AND p.id::text=p_coach_scope->>'projectId' AND r.id::text=p_coach_scope->>'roundId'
      AND p.module_id::text=p_coach_scope->>'moduleId' AND r.steps ? (p_coach_scope->>'stepId')
      AND p.erased_at IS NULL AND p.content_deleted_at IS NULL AND r.state='draft'
      AND jsonb_typeof(p_coach_scope->'version')='number'
  ) THEN RETURN result; END IF;
  expected := p_coach_scope - ARRAY['moduleId','stepId','knownTurnId','confirmationId','openingId'];
  SELECT * INTO current_turn FROM turns WHERE actor_id=p_actor_id AND session_id=p_session_id
    AND request_id=p_root_request_id AND resume_of IS NULL;
  -- Across an edit, only accept a failed replay of the exact original turn.
  -- The service derives openingId from the authorized draft, round and step.
  IF current_turn.policy#>'{mentor,coach,version}' IS DISTINCT FROM expected->'version' THEN
    IF current_turn.id IS NULL OR current_turn.id::text IS DISTINCT FROM p_coach_scope->>'knownTurnId'
       OR jsonb_typeof(current_turn.policy#>'{mentor,coach,version}') IS DISTINCT FROM 'number'
       OR (current_turn.policy#>>'{mentor,coach,version}')::numeric >= (expected->>'version')::numeric
    THEN RETURN result; END IF;
    IF p_coach_scope?'openingId' THEN
      IF p_coach_scope?'confirmationId' OR p_coach_scope->>'openingId' IS DISTINCT FROM p_root_request_id::text
      THEN RETURN result; END IF;
    ELSE
      -- nextChoiceAttempt changes only UUID group two.
      confirmed_choice := (p_coach_scope->>'confirmationId')::uuid;
      IF confirmed_choice IS NULL
         OR overlay(confirmed_choice::text placing '0000' from 10 for 4) <> overlay(p_root_request_id::text placing '0000' from 10 for 4)
         OR NOT EXISTS (
           SELECT FROM research_selection_cards c WHERE c.actor_id=p_actor_id AND c.session_id=p_session_id AND c.confirmation_id=confirmed_choice
           UNION ALL
           SELECT FROM research_benchmark_shortfalls b WHERE b.actor_id=p_actor_id AND b.session_id=p_session_id AND b.confirmation_id=confirmed_choice
         ) THEN RETURN result; END IF;
    END IF;
    expected:=jsonb_set(expected,'{version}',current_turn.policy#>'{mentor,coach,version}');
    older_replay:=true;
  END IF;
  LOOP
    IF current_turn.id IS NULL OR current_turn.id=ANY(seen) OR current_turn.kind<>'mentor'
      OR current_turn.state<>'closed' OR current_turn.close_kind NOT IN ('completed','interrupted','expired','failed')
      OR current_turn.policy#>'{mentor,coach}' IS DISTINCT FROM expected
      OR current_turn.policy#>>'{mentor,moduleId}' IS DISTINCT FROM p_coach_scope->>'moduleId'
      OR current_turn.policy#>>'{mentor,stepId}' IS DISTINCT FROM p_coach_scope->>'stepId'
    THEN RETURN result; END IF;
    seen := array_append(seen,current_turn.id);
    prior := current_turn.id;
    EXIT WHEN current_turn.failure_code IS DISTINCT FROM 'resumed';
    IF current_turn.close_kind<>'failed' OR current_turn.delivered OR
      (SELECT count(*) FROM turns WHERE resume_of=prior)<>1 THEN RETURN result; END IF;
    SELECT * INTO current_turn FROM turns WHERE actor_id=p_actor_id AND session_id=p_session_id AND resume_of=prior;
  END LOOP;
  IF (older_replay AND (current_turn.delivered IS DISTINCT FROM false OR current_turn.close_kind NOT IN ('interrupted','expired','failed')))
    OR EXISTS (SELECT FROM turns WHERE resume_of=prior) OR
    (p_coach_scope?'knownTurnId' AND NOT EXISTS (SELECT FROM unnest(seen) i WHERE i::text=p_coach_scope->>'knownTurnId'))
  THEN RETURN result; END IF;
  RETURN result || jsonb_build_object('matchedClose',jsonb_build_object('turnId',current_turn.id,'rootRequestId',p_root_request_id,
    'closeKind',current_turn.close_kind,'delivered',current_turn.delivered,
    'failureCode',substring(split_part(current_turn.failure_code,':',1) FROM '^[A-Za-z0-9_]+$')));
END $function$;
REVOKE ALL ON FUNCTION public.turn_coach_session_view(uuid,uuid,integer,uuid,jsonb) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.turn_coach_session_view(uuid,uuid,integer,uuid,jsonb) TO service_role;

COMMIT;
