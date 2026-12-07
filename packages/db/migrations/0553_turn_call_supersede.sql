-- 0553 (POSITIONING-FIX, Owner 2026-12-07 "连接不稳定时应该自动续上，不用用户按重试"; controller 2026-12-07 option A): a model call
-- that broke before the user was shown anything may be sent again within the same turn. The broken attempt is first marked
-- "replaced by its retry" (turn_calls.superseded_at, by turn_call_supersede); from then on it is the platform's:
--   - it no longer counts against the turn's frozen model-call limit M or the user's freeze (turn_call_begin, turn_hold_short),
--     so the retry can be begun on the turn's own limits;
--   - its cost stays unknown until recovery looks it up, as any unknown call (never presumed zero); a cost found later is kept on
--     its receipt and counted in the platform's spend and the stop-loss (n_total, daily_spend), but never in the user's base N,
--     and its unknown cost never holds the user's settlement (turn_close, both the close and the later settlement pass);
--   - it is never carried into, replayed by or waited for by a resume (turn_resume_carry, turn_resume_close, turn_resume_break,
--     turn_resume_read).
-- Abuse bound: at most 2 replaced attempts per turn, only for a running turn's open model call, never for Fusion turns, and
-- only for a turn that tops up its reserve per call (policy.holdUsd: chat and mentor), so each retry is an ordinary
-- turn_call_begin that reserves its bound and passes the daily stop-loss before it is sent (freeze, concurrency slot too);
-- the stop-loss still counts every replaced attempt's bound until its cost is known.
--
-- Compatibility: the column is nullable and every changed function reads only "superseded_at IS NULL", so with no replaced row
-- (the old application never calls turn_call_supersede) every function returns exactly what it returned before. The new
-- application calls turn_call_supersede before a retry and, on a database without it (or any refusal), does not retry: it may
-- be deployed before or after this migration.
-- Repeatable: ADD COLUMN IF NOT EXISTS; every function is a whole CREATE OR REPLACE (copied from packages/db/functions and edited
-- there, no text patch); REVOKE and GRANT are idempotent.
-- Recovery: REVOKE EXECUTE ON FUNCTION public.turn_call_supersede(uuid,bigint,integer) FROM service_role stops new retries (the
-- application falls back to the old behaviour). Rows already marked keep their meaning; to undo the column, first re-apply the
-- previous function definitions (packages/db/functions at 0552), then DROP COLUMN superseded_at.

BEGIN;
SET LOCAL lock_timeout='5s';

ALTER TABLE public.turn_calls ADD COLUMN IF NOT EXISTS superseded_at timestamptz;

-- turn_call_supersede(uuid,bigint,integer)
CREATE OR REPLACE FUNCTION public.turn_call_supersede(p_actor_id uuid, p_turn_id bigint, p_seq integer)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE t turns; c turn_calls; n integer;
BEGIN
  -- Serialized with turn_call_begin, turn_close and the other call writes of this turn on the turn row.
  SELECT * INTO t FROM turns WHERE actor_id = p_actor_id AND id = p_turn_id FOR UPDATE;
  IF t.id IS NULL THEN RAISE EXCEPTION 'TURN_DENIED' USING ERRCODE='42501'; END IF;
  SELECT * INTO c FROM turn_calls WHERE actor_id = p_actor_id AND turn_id = p_turn_id AND seq = p_seq;
  IF c.turn_id IS NULL THEN RAISE EXCEPTION 'TURN_CALL_DENIED' USING ERRCODE='42501'; END IF;
  -- Repeated for the same attempt: the first answer.
  IF c.superseded_at IS NOT NULL THEN RETURN jsonb_build_object('superseded', true, 'replay', true); END IF;
  -- Only a model call of a running turn whose outcome is still open, and never a Fusion column (each column keeps its own
  -- output row, which already keeps a broken column off the user). At most TURN_SUPERSEDE_LIMIT replaced attempts per turn:
  -- a failure that keeps coming back ends the turn as before instead of spending the platform's money without end.
  IF t.state <> 'running' OR t.kind IN ('compare','jury','jury_adopt') OR c.call_kind <> 'model'
    OR c.status NOT IN ('dispatched','identified') THEN
    RETURN jsonb_build_object('superseded', false, 'reason', 'not_open');
  END IF;
  -- Only a turn that reserves more as it goes (policy.holdUsd: chat and mentor turns): turn_call_begin then tops up the
  -- reserve and checks the daily stop-loss before the retry is sent. A turn that reserved only its planned calls at the open
  -- (plan, report, ...) would send the retry's cost unreserved and unchecked, so its attempt ends unknown as before.
  IF NOT (t.policy ? 'holdUsd') THEN RETURN jsonb_build_object('superseded', false, 'reason', 'no_hold'); END IF;
  SELECT count(*) INTO n FROM turn_calls WHERE turn_id = p_turn_id AND superseded_at IS NOT NULL;
  IF n >= 2 THEN RETURN jsonb_build_object('superseded', false, 'reason', 'limit'); END IF;
  -- The attempt is over: its cost is unknown until recovery looks it up (never presumed zero), and it is the platform's.
  UPDATE turn_calls SET status = 'unknown', cost_pending = true, superseded_at = clock_timestamp()
   WHERE turn_id = p_turn_id AND seq = p_seq;
  UPDATE turns SET updated_at = now() WHERE actor_id = p_actor_id AND id = p_turn_id;
  RETURN jsonb_build_object('superseded', true, 'replay', false);
END $function$;

-- turn_hold_short(turns,numeric,numeric)
CREATE OR REPLACE FUNCTION public.turn_hold_short(t turns, p_upper_usd numeric, p_multiplier numeric)
 RETURNS boolean
 LANGUAGE sql
 STABLE
 SET search_path TO 'public', 'pg_temp'
AS $function$
 SELECT t.reserved_credits - coalesce(sum(CASE WHEN status = 'ok' THEN ceil((t.policy->>'q')::numeric * nominal_usd * multiplier)
     WHEN status IN ('dispatched','identified','unknown') THEN ceil((t.policy->>'q')::numeric * upper_usd * multiplier) ELSE 0 END), 0)
   < ceil((t.policy->>'q')::numeric * p_upper_usd * p_multiplier)
 FROM turn_calls WHERE turn_id = t.id AND call_kind <> 'decision' AND superseded_at IS NULL
$function$;

-- turn_call_begin(uuid,bigint,integer,text,uuid,text,boolean,text,numeric,numeric)
CREATE OR REPLACE FUNCTION public.turn_call_begin(p_actor_id uuid, p_turn_id bigint, p_seq integer, p_call_kind text, p_model_id uuid, p_tool_name text, p_paid boolean, p_request_hash text, p_upper_usd numeric, p_multiplier numeric)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE t turns; c turn_calls; q numeric; used integer; need integer; n_model integer; n_paid integer; n_free integer;
  n_decision integer; bound integer; held boolean := false; step integer; hold uuid; spent numeric; usd_step numeric; total numeric;
BEGIN
  -- A turn that tops up (holdCredits): looked at first without any lock. Only a call the freeze does not cover takes the account,
  -- so in turn_close's order (profile, session, turn); every other call never touches the profile.
  SELECT * INTO t FROM turns WHERE actor_id = p_actor_id AND id = p_turn_id;
  IF t.policy ? 'holdCredits' AND t.state = 'running' AND p_call_kind <> 'decision' AND public.turn_hold_short(t, p_upper_usd, p_multiplier) THEN
    PERFORM 1 FROM profiles WHERE id = p_actor_id FOR UPDATE;
    PERFORM 1 FROM runtime_sessions WHERE id = t.session_id FOR UPDATE;
    held := true;
  END IF;
  SELECT * INTO t FROM turns WHERE actor_id = p_actor_id AND id = p_turn_id FOR UPDATE;
  IF t.id IS NULL THEN RAISE EXCEPTION 'TURN_DENIED' USING ERRCODE='42501'; END IF;
  SELECT * INTO c FROM turn_calls WHERE turn_id = p_turn_id AND seq = p_seq;
  IF c.turn_id IS NOT NULL THEN
    IF c.request_hash <> p_request_hash THEN RAISE EXCEPTION 'TURN_CALL_CONFLICT' USING ERRCODE='22023'; END IF;
    RETURN jsonb_build_object('state', t.state, 'status', c.status, 'replay', true) || turn_tombstones(p_actor_id, t.session_id, t.policy);
  END IF;
  IF t.state <> 'running' THEN RAISE EXCEPTION 'TURN_NOT_RUNNING' USING ERRCODE='55000'; END IF;
  IF p_seq <> coalesce((SELECT max(seq) FROM turn_calls WHERE turn_id = p_turn_id), 0) + 1 THEN
    RAISE EXCEPTION 'TURN_CALL_SEQUENCE' USING ERRCODE='22023';
  END IF;
  IF (p_call_kind = 'tool') IS DISTINCT FROM (p_paid IS NOT NULL) THEN RAISE EXCEPTION 'TURN_CALL_INVALID' USING ERRCODE='22023'; END IF;
  -- A model whose cost went above its bound is blocked until an administrator has checked its price and metering (BILL2).
  IF p_call_kind = 'model' AND EXISTS (SELECT 1 FROM turn_calls WHERE model_id = p_model_id AND budget_conflict
      AND conflict_reviewed_at IS NULL) THEN
    RAISE EXCEPTION 'TURN_MODEL_METERING_BLOCKED' USING ERRCODE='P0001';
  END IF;
  -- Frozen limits (2.5.3): attempts that certainly cost nothing (not_sent, rejected, 402) do not count against them. M counts
  -- the model calls the user pays for; the positioning check (decision) is its own limit outside M (Fable 10-28). An attempt
  -- replaced by its automatic retry (turn_call_supersede, 0553) is the platform's: the retry takes its place in M.
  SELECT count(*) FILTER (WHERE call_kind = 'model'),
         count(*) FILTER (WHERE call_kind = 'tool' AND upper_usd > 0),
         count(*) FILTER (WHERE call_kind = 'tool' AND upper_usd = 0),
         count(*) FILTER (WHERE call_kind = 'decision')
    INTO n_model, n_paid, n_free, n_decision
  FROM turn_calls WHERE turn_id = p_turn_id AND status NOT IN ('not_sent','rejected','no_charge_402') AND superseded_at IS NULL;
  IF (p_call_kind = 'model' AND n_model >= (t.policy->'limits'->>'model')::int)
    OR (p_call_kind = 'decision' AND n_decision >= coalesce((t.policy->'limits'->>'decisions')::int, 0))
    OR (p_call_kind = 'tool' AND p_paid AND n_paid >= coalesce((t.policy->'limits'->>'toolRows')::int, (t.policy->'limits'->>'paidTools')::int))
    OR (p_call_kind = 'tool' AND NOT p_paid AND n_free >= (t.policy->'limits'->>'freeTools')::int)
    OR (p_call_kind = 'tool' AND NOT p_paid AND p_upper_usd <> 0) OR (p_paid AND p_upper_usd <= 0) THEN
    RAISE EXCEPTION 'TURN_CALL_LIMIT' USING ERRCODE='22023';
  END IF;
  -- The remaining freeze must cover min(G_i, L): this call's bound G_i = ceil(q x U_i x m_i), or the start threshold L when the
  -- freeze was capped by the balance (H = min(G, A), Owner 10-01 and 10-28: a balance that covers one normal turn starts it; the
  -- part of a call above the freeze is the platform's, E = N - D). Below that the turn waits for credits. The positioning check
  -- is never charged to the user (Owner 10-12): it needs no freeze; its upper bound counts in U_turn and the stop-loss only.
  q := (t.policy->>'q')::numeric;
  IF t.kind = 'jury' THEN
    -- A jury pays its fixed price whatever its calls cost (Owner 10-17); the freeze above it is the temporary bound of the group
    -- in flight (10-13): only calls still in flight count against it, a finished group's bound is free again (V2-7b). A call
    -- whose answer is saved and judged has finished, with only its cost pending: it does not hold the next group back.
    SELECT coalesce((t.policy->>'fixedCredits')::int, 0) + coalesce(sum(ceil(q * k.upper_usd * k.multiplier)), 0) INTO used
    FROM turn_calls k WHERE k.turn_id = p_turn_id AND k.call_kind <> 'decision' AND k.status IN ('dispatched','identified')
      AND NOT EXISTS (SELECT 1 FROM fusion_turn_outputs o WHERE o.turn_id = k.turn_id AND o.seq = k.seq);
  ELSE
    SELECT coalesce(sum(CASE WHEN status = 'ok' THEN ceil(q * nominal_usd * multiplier)
                             WHEN status IN ('dispatched','identified','unknown') THEN ceil(q * upper_usd * multiplier)
                             ELSE 0 END), 0) INTO used
    FROM turn_calls WHERE turn_id = p_turn_id AND call_kind <> 'decision' AND superseded_at IS NULL;
  END IF;
  -- A jury adoption is free to the user (10-20): nothing is frozen and nothing needs to be.
  need := CASE WHEN p_call_kind = 'decision' OR t.kind = 'jury_adopt' THEN 0
    ELSE least(ceil(q * p_upper_usd * p_multiplier), coalesce((t.policy->>'minCredits')::numeric, ceil(q * p_upper_usd * p_multiplier))) END;
  -- The freeze does not cover this call's bound G_i: freeze more, only what the balance holds and never beyond G_turn. One top-up per
  -- call, named by its turn and seq; a repeated begin returned above. Only what is still short after it pauses, as before.
  IF t.policy ? 'holdCredits' AND p_call_kind <> 'decision' THEN
    bound := ceil(q * p_upper_usd * p_multiplier);
    IF t.reserved_credits - used < bound THEN
      -- A call between the look above and this lock used the freeze: the caller asks again, with the account taken first.
      IF NOT held THEN RAISE EXCEPTION 'TURN_HOLD_RETRY' USING ERRCODE='40001'; END IF;
      step := least(greatest(bound - (t.reserved_credits - used), (t.policy->>'holdCredits')::int),
        greatest((t.policy->>'gCredits')::int - t.reserved_credits, 0), greatest(public.credit_available(p_actor_id), 0));
      IF step > 0 THEN
        SELECT pre_deduct_id INTO hold FROM public.atomic_pre_deduct(p_actor_id, step, 'AI turn freeze top-up',
          md5('turn-top-up:'||p_actor_id||':'||p_turn_id||':'||p_seq)::uuid);
        UPDATE turns SET reserved_credits = reserved_credits + step,
            policy = jsonb_set(policy, '{topUps}', coalesce(policy->'topUps', '[]'::jsonb) || jsonb_build_object('holdId', hold, 'credits', step))
          WHERE actor_id = p_actor_id AND id = p_turn_id RETURNING * INTO t;
      END IF;
    END IF;
  END IF;
  IF t.reserved_credits - used < need THEN
    UPDATE turns SET state = 'paused', pause_reason = 'waiting_credits', updated_at = now() WHERE actor_id = p_actor_id AND id = p_turn_id;
    RETURN jsonb_build_object('state', 'paused', 'paused', true) || turn_tombstones(p_actor_id, t.session_id, t.policy);
  END IF;
  -- The stop-loss the same way (2.5.1, Owner 11-01): every call's bound is reserved before it is sent. Last before the insert: the
  -- bucket row is held shortest, turn then bucket as turn_close. Own bucket first, then the day's sum, then the check of turn_open;
  -- the refusal rolls this begin back (no call row, no freeze). The row of the turn's open day, as its close releases. A replaced
  -- attempt (0553) still counts here: its cost, known or not, is the platform's and stays inside the stop-loss.
  IF t.policy ? 'holdUsd' AND p_upper_usd > 0 THEN
    SELECT coalesce(sum(CASE WHEN status = 'ok' THEN turn_call_spent_usd(call_kind, nominal_usd, actual_usd)
                             WHEN status = 'unusable' THEN coalesce(actual_usd, 0)
                             WHEN status IN ('dispatched','identified','unknown') THEN upper_usd ELSE 0 END), 0) INTO spent
    FROM turn_calls WHERE turn_id = p_turn_id;
    IF t.reserved_usd - spent < p_upper_usd THEN
      usd_step := greatest(p_upper_usd - (t.reserved_usd - spent),
        least((t.policy->>'holdUsd')::numeric, greatest((t.policy->>'uTurnUsd')::numeric - t.reserved_usd, 0)));
      UPDATE daily_spend SET reserved_usd = reserved_usd + usd_step
        WHERE day = (t.policy->>'day')::date AND bucket = (t.policy->>'bucket')::smallint;
      SELECT sum(reserved_usd + spent_usd) INTO total FROM daily_spend WHERE day = (t.policy->>'day')::date;
      IF total + ((t.policy->'stopLoss'->>'p')::numeric - 1) * (t.policy->'stopLoss'->>'uFastUsd')::numeric
          + (t.policy->'stopLoss'->>'uBigUsd')::numeric > (t.policy->'stopLoss'->>'limitUsd')::numeric THEN
        RAISE EXCEPTION 'STOP_LOSS_REACHED' USING ERRCODE='P0001';
      END IF;
      UPDATE turns SET reserved_usd = reserved_usd + usd_step WHERE actor_id = p_actor_id AND id = p_turn_id;
    END IF;
  END IF;
  INSERT INTO turn_calls (actor_id, turn_id, seq, call_kind, model_id, tool_name, request_hash, upper_usd, multiplier)
    VALUES (p_actor_id, p_turn_id, p_seq, p_call_kind, p_model_id, p_tool_name, p_request_hash, p_upper_usd, p_multiplier);
  UPDATE turns SET updated_at = now() WHERE actor_id = p_actor_id AND id = p_turn_id;
  RETURN jsonb_build_object('state', 'running', 'status', 'dispatched', 'replay', false) || turn_tombstones(p_actor_id, t.session_id, t.policy);
END $function$;

-- turn_close(uuid,bigint,text,jsonb,boolean,boolean,text,jsonb)
CREATE OR REPLACE FUNCTION public.turn_close(p_actor_id uuid, p_turn_id bigint, p_close_kind text, p_messages jsonb DEFAULT '[]'::jsonb, p_delivered boolean DEFAULT false, p_refund_all boolean DEFAULT false, p_failure_code text DEFAULT NULL::text, p_kind_result jsonb DEFAULT NULL::jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  t turns; s runtime_sessions; q numeric; n_total numeric; pending_upper numeric; credits integer; charge integer; h integer;
  v_kind text := p_close_kind; tomb jsonb; next_seq integer; msg jsonb; pending boolean; user_pending boolean;
  marker timestamptz; kind_result jsonb; voice_only boolean;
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
  tomb := turn_tombstones(p_actor_id, t.session_id, t.policy);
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
  IF p_kind_result IS NOT NULL THEN
    IF t.kind = 'mentor' THEN
      -- V2-5c: what this turn's research made, on any close that saves anything (paid lookups stay paid when the reply failed).
      IF v_kind <> 'erased' AND p_kind_result ? 'research' THEN PERFORM public.research_turn_apply(p_actor_id, t, p_kind_result->'research'); END IF;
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

-- turn_resume_break(uuid,bigint)
CREATE OR REPLACE FUNCTION public.turn_resume_break(p_actor_id uuid, p_turn_id bigint)
 RETURNS integer
 LANGUAGE plpgsql
 STABLE
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE found_at integer;
BEGIN
  -- The first call of this turn a resume cannot answer from its receipt (none: 2147483647). Each turn of a chain has its own: what a
  -- turn made after an earlier turn's break is exactly the calls that break made again, so it follows that turn's good receipts.
  SELECT min(c.seq) INTO found_at FROM turn_calls c LEFT JOIN turn_call_raw r ON r.turn_id = c.turn_id AND r.seq = c.seq
   WHERE c.turn_id = p_turn_id AND c.status IN ('ok','unusable') AND c.call_kind IN ('model','tool') AND c.superseded_at IS NULL
     AND NOT (c.call_kind = 'tool' AND c.upper_usd = 0)
     AND NOT coalesce(CASE c.call_kind WHEN 'model' THEN position('"choices"' IN r.body) > 0 ELSE r.body LIKE '[%' END, false);
  RETURN coalesce(found_at, 2147483647);
END $function$;

-- turn_resume_read(uuid,uuid,bigint)
CREATE OR REPLACE FUNCTION public.turn_resume_read(p_actor_id uuid, p_session_id uuid, p_turn_id bigint)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE s runtime_sessions; t turns; n_model integer; n_paid integer; n_free integer; n_decision integer; broke integer;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM profiles WHERE id = p_actor_id AND status = 'active' AND is_deleted::text = 'false') THEN
    RAISE EXCEPTION 'TURN_ACCOUNT_DENIED' USING ERRCODE='42501';
  END IF;
  SELECT * INTO s FROM runtime_sessions WHERE id = p_session_id AND actor_id = p_actor_id;
  IF s.id IS NULL THEN RAISE EXCEPTION 'TURN_SESSION_DENIED' USING ERRCODE='42501'; END IF;
  IF s.content_deleted_at IS NOT NULL OR s.erased_at IS NOT NULL THEN RAISE EXCEPTION 'TURN_SESSION_ERASED' USING ERRCODE='42501'; END IF;
  SELECT * INTO t FROM turns WHERE actor_id = p_actor_id AND id = p_turn_id AND session_id = p_session_id;
  -- As turn_resume_carry, which checks all of this again under the locks.
  IF t.id IS NULL OR s.active_turn_id IS DISTINCT FROM t.id OR t.state IS DISTINCT FROM 'paused'
    OR t.pause_reason IS DISTINCT FROM 'waiting_credits' THEN RAISE EXCEPTION 'TURN_RESUME_DENIED' USING ERRCODE='55000'; END IF;
  -- A call that will be made again does not use up the limits (turn_resume_carry counts the same way).
  broke := public.turn_resume_break(p_actor_id, t.id);
  SELECT count(*) FILTER (WHERE call_kind = 'model'), count(*) FILTER (WHERE call_kind = 'tool' AND upper_usd > 0),
         count(*) FILTER (WHERE call_kind = 'tool' AND upper_usd = 0), count(*) FILTER (WHERE call_kind = 'decision')
    INTO n_model, n_paid, n_free, n_decision
  FROM turn_calls WHERE turn_id = t.id AND status NOT IN ('not_sent','rejected','no_charge_402') AND superseded_at IS NULL
    AND (seq < broke OR call_kind = 'decision');
  RETURN jsonb_build_object('kind', t.kind,
    'limits', jsonb_build_object('model', (t.policy->'limits'->>'model')::int - n_model,
      'paidTools', coalesce((t.policy->'limits'->>'toolRows')::int, (t.policy->'limits'->>'paidTools')::int) - n_paid, 'freeTools', (t.policy->'limits'->>'freeTools')::int - n_free,
      'decisions', greatest(coalesce((t.policy->'limits'->>'decisions')::int, 0) - n_decision, 0)),
    'decided', EXISTS (SELECT 1 FROM turn_calls WHERE turn_id = t.id AND call_kind = 'decision' AND status = 'ok'),
    'input', (SELECT m.content::jsonb FROM session_messages m WHERE m.session_id = s.id AND m.turn_id = t.id AND NOT m.visible LIMIT 1),
    'calls', (WITH RECURSIVE chain AS (
        SELECT t.id AS id, t.resume_of AS previous
        UNION ALL
        SELECT x.id, x.resume_of FROM chain c JOIN turns x ON x.actor_id = p_actor_id AND x.id = c.previous)
      SELECT coalesce(jsonb_agg(jsonb_build_object('seq', c.seq, 'callKind', c.call_kind, 'toolName', c.tool_name, 'status', c.status,
          'body', r.body) ORDER BY c.turn_id, c.seq), '[]'::jsonb)
      FROM chain x JOIN turn_calls c ON c.turn_id = x.id AND c.call_kind IN ('model', 'tool') AND c.status IN ('ok', 'unusable')
        AND c.superseded_at IS NULL
        AND NOT (c.call_kind = 'tool' AND c.upper_usd = 0) AND c.seq < public.turn_resume_break(p_actor_id, c.turn_id)
      LEFT JOIN turn_call_raw r ON r.turn_id = c.turn_id AND r.seq = c.seq));
END $function$;

-- turn_resume_carry(uuid,uuid,bigint,bigint,text,jsonb)
CREATE OR REPLACE FUNCTION public.turn_resume_carry(p_actor_id uuid, p_session_id uuid, p_active_turn_id bigint, p_resume_of bigint, p_kind text, p_policy jsonb)
 RETURNS integer
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE prior turns; n_model integer; n_paid integer; n_free integer; n_decision integer; carried integer; broke integer;
BEGIN
  -- Resume (2.2): only this session's turn paused for credits, by the same kind. Locked after the session (as turn_close).
  IF p_active_turn_id IS DISTINCT FROM p_resume_of THEN RAISE EXCEPTION 'TURN_RESUME_DENIED' USING ERRCODE='55000'; END IF;
  SELECT * INTO prior FROM turns WHERE actor_id = p_actor_id AND id = p_resume_of FOR UPDATE;
  IF prior.id IS NULL OR prior.state IS DISTINCT FROM 'paused' OR prior.pause_reason IS DISTINCT FROM 'waiting_credits'
    OR prior.kind <> p_kind OR prior.session_id IS DISTINCT FROM p_session_id THEN
    RAISE EXCEPTION 'TURN_RESUME_DENIED' USING ERRCODE='55000';
  END IF;
  -- A model call whose cost is not final yet would be lost to the carry (the paused turn is refunded in full when it closes):
  -- the resume waits until its receipt arrives. A third-party tool's unknown cost is 0 to the user (2.5.2), so it does not wait.
  -- A replaced attempt (0553) is the platform's and never carried, so it does not wait either.
  IF EXISTS (SELECT 1 FROM turn_calls WHERE turn_id = p_resume_of AND call_kind = 'model' AND superseded_at IS NULL
             AND status IN ('dispatched','identified','unknown')) THEN
    RAISE EXCEPTION 'TURN_RESUME_COST_PENDING' USING ERRCODE='55000';
  END IF;
  -- What is left of the paused turn's frozen limits, counted as turn_call_begin counts them: the new turn may use no more. From the
  -- first receipt that cannot be replayed the calls are made again: they use no limit and carry no charge.
  broke := public.turn_resume_break(p_actor_id, p_resume_of);
  SELECT count(*) FILTER (WHERE call_kind = 'model'),
         count(*) FILTER (WHERE call_kind = 'tool' AND upper_usd > 0),
         count(*) FILTER (WHERE call_kind = 'tool' AND upper_usd = 0),
         count(*) FILTER (WHERE call_kind = 'decision')
    INTO n_model, n_paid, n_free, n_decision
  FROM turn_calls WHERE turn_id = p_resume_of AND status NOT IN ('not_sent','rejected','no_charge_402') AND superseded_at IS NULL
    AND (seq < broke OR call_kind = 'decision');
  IF (p_policy->'limits'->>'model')::int > (prior.policy->'limits'->>'model')::int - n_model
    -- Rows, not calls: a benchmark call settles in several (limits.toolRows, as turn_call_begin counts them).
    OR coalesce((p_policy->'limits'->>'toolRows')::int, (p_policy->'limits'->>'paidTools')::int)
       > coalesce((prior.policy->'limits'->>'toolRows')::int, (prior.policy->'limits'->>'paidTools')::int) - n_paid
    OR (p_policy->'limits'->>'freeTools')::int > (prior.policy->'limits'->>'freeTools')::int - n_free
    OR coalesce((p_policy->'limits'->>'decisions')::int, 0) > coalesce((prior.policy->'limits'->>'decisions')::int, 0) - n_decision THEN
    RAISE EXCEPTION 'TURN_POLICY_INVALID' USING ERRCODE='22023';
  END IF;
  -- What the paused turn would charge now (D = min(N, H), N over its known receipts plus what it carried itself). It is not
  -- charged there: it is carried into the turn that continues it and settled with it, once, by that turn's rule (a fixed
  -- price stays the fixed price; an expiry refunds the whole chain).
  SELECT least(ceil((prior.policy->>'q')::numeric * coalesce(sum(nominal_usd * multiplier)
           FILTER (WHERE status = 'ok' AND call_kind <> 'decision' AND superseded_at IS NULL AND seq < broke), 0))::integer
           + coalesce((prior.policy->>'carriedCredits')::int, 0),
         prior.reserved_credits + coalesce((prior.policy->>'carriedCredits')::int, 0))
    INTO carried
  FROM turn_calls WHERE turn_id = p_resume_of;
  RETURN carried;
END $function$;

-- turn_resume_close(uuid,bigint,integer)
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
  DELETE FROM session_messages WHERE session_id = t.session_id AND turn_id = p_turn_id AND NOT visible;
  UPDATE runtime_sessions SET active_turn_id = NULL
    WHERE id = t.session_id AND actor_id = p_actor_id AND active_turn_id = p_turn_id;
END $function$;

REVOKE ALL ON FUNCTION public.turn_call_supersede(uuid,bigint,integer) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.turn_call_supersede(uuid,bigint,integer) TO service_role;

COMMIT;
