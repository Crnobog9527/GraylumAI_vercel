-- 4c: recheck a writing voice at the existing turn checkpoints. No new client fields or grants.
-- Compatible with current callers and open turns. Re-running replaces the same definitions.
-- Roll back by restoring voice_visible, turn_tombstones, turn_resume_read, turn_call_record and
-- turn_close from the preceding build, then dropping the four private helpers. No data backfill.
BEGIN;
SET LOCAL lock_timeout = '5s';

-- Both the initial lookup and the in-flight check use this grant decision.
CREATE OR REPLACE FUNCTION public.voice_scope_allowed(v voice_profile_versions, mode text, business uuid, account uuid, bound_platform text)
 RETURNS boolean LANGUAGE plpgsql STABLE SET search_path TO 'public', 'pg_temp'
AS $function$
BEGIN
 IF v.id IS NULL OR v.revoked_at IS NOT NULL OR mode IS NULL OR mode NOT IN ('free','legacy','shared','target')
   THEN RETURN false; END IF;
 IF v.selection_mode='legacy' THEN RETURN mode IN ('free','legacy'); END IF;
 IF v.selection_mode IS DISTINCT FROM 'selected' OR NOT EXISTS(SELECT FROM opc_businesses b
   WHERE b.actor_id=v.actor_id AND b.id=v.origin_business_id AND b.erased_at IS NULL AND b.archived_at IS NULL)
   THEN RETURN false; END IF;
 IF mode='free' THEN RETURN business IS NULL OR business=v.origin_business_id; END IF;
 IF business IS DISTINCT FROM v.origin_business_id THEN RETURN false; END IF;
 IF mode='shared' THEN RETURN v.allow_shared IS TRUE; END IF;
 -- A target's frozen mapping must still identify a live account of this brand and platform.
 IF mode='target' AND NOT EXISTS(SELECT FROM opc_accounts ac WHERE ac.actor_id=v.actor_id
   AND ac.project_id=account AND ac.business_id=business AND ac.platform=bound_platform AND ac.erased_at IS NULL)
   THEN RETURN false; END IF;
 RETURN account IS NOT NULL AND bound_platform IS NOT NULL AND (v.allow_shared IS TRUE
   OR coalesce(v.allowed_targets->>account::text=bound_platform,false));
END $function$;

CREATE OR REPLACE FUNCTION public.voice_visible(v voice_profile_versions, sid uuid)
 RETURNS boolean LANGUAGE plpgsql STABLE SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE ctx record;
BEGIN
 IF v.id IS NULL OR v.revoked_at IS NOT NULL THEN RETURN false; END IF;
 IF sid IS NULL THEN RETURN v.selection_mode='legacy'; END IF;
 SELECT * INTO ctx FROM library_turn_scope(v.actor_id,sid);
 IF NOT FOUND THEN RETURN false; END IF;
 IF v.selection_mode='legacy' THEN RETURN ctx.mode IN ('free','legacy'); END IF;
 IF EXISTS(SELECT FROM runtime_sessions s WHERE s.id=sid AND s.work_mapping_closed)
   THEN RETURN false; END IF;
 RETURN public.voice_scope_allowed(v,ctx.mode,ctx.business_id,ctx.account_id,ctx.platform);
END $function$;

-- Entry already authenticated the source via library_turn_scope. Re-resolve the live grant
-- coordinates from the server session and its mapping, never from a client-supplied account.
CREATE OR REPLACE FUNCTION public.voice_turn_visible(v voice_profile_versions, sid uuid, material jsonb)
 RETURNS boolean LANGUAGE plpgsql STABLE SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE s runtime_sessions; mode text; business uuid; account uuid; bound_platform text; work uuid;
BEGIN
 SELECT * INTO s FROM runtime_sessions rs WHERE rs.id=sid AND rs.actor_id=v.actor_id
   AND rs.content_deleted_at IS NULL AND rs.erased_at IS NULL AND NOT rs.work_mapping_closed
   AND NOT EXISTS(SELECT FROM account_erasure_requests r WHERE r.profile_id=v.actor_id);
 IF NOT FOUND OR (s.start_payload?'scope' AND (s.start_payload->'scope'->>'kind' IS DISTINCT FROM s.scope->>'kind'
   OR NOT (s.scope @> (s.start_payload->'scope'))))
   THEN RETURN false; END IF;
 IF s.scope->>'kind'='positioning_draft' THEN
   IF s.scope-'draftId'<>'{"kind":"positioning_draft"}' OR NOT coalesce(pg_input_is_valid(s.scope->>'draftId','uuid'),false)
     OR (s.start_payload?'chatAccount' AND s.start_payload->>'chatAccount' IS DISTINCT FROM s.chat_account_id::text)
     THEN RETURN false; END IF;
   mode:='free';
   account:=s.chat_account_id;
 ELSIF s.scope->>'kind'='work_item' AND NOT (s.start_payload?'chatAccount') THEN
   IF NOT coalesce(pg_input_is_valid(s.scope->>'workItemId','uuid'),false) THEN RETURN false; END IF;
   work:=(s.scope->>'workItemId')::uuid;
   IF s.scope?'audience' THEN
     IF material IS NULL OR s.work_material_stamp IS DISTINCT FROM material
       OR coalesce(cardinality(s.work_basis_sessions),0) NOT BETWEEN 1 AND 3
       OR (SELECT count(*) FROM runtime_sessions src WHERE src.actor_id=v.actor_id AND src.id=ANY(s.work_basis_sessions)
         AND src.erased_at IS NULL AND src.content_deleted_at IS NULL)<>cardinality(s.work_basis_sessions)
       THEN RETURN false; END IF;
     mode:=s.scope->>'audience';
     SELECT o.business_id,t.account_project_id,t.platform INTO business,account,bound_platform
     FROM growth_work_origins o LEFT JOIN growth_work_targets t ON t.actor_id=o.actor_id
       AND t.work_item_id=o.work_item_id AND t.target_session_id=s.id
     WHERE o.actor_id=v.actor_id AND o.work_item_id=work AND s.scope=
       jsonb_build_object('kind','work_item','workItemId',work,'projectId',o.account_project_id) ||
       CASE WHEN o.shared_session_id=s.id THEN '{"audience":"shared"}'::jsonb
         WHEN t.target_session_id=s.id THEN jsonb_build_object('audience','target','accountProjectId',t.account_project_id,'platform',t.platform) END;
   ELSE
     mode:='legacy';
     SELECT i.account_project_id INTO account FROM opc_items i WHERE i.work_item_id=work
       AND s.scope=jsonb_build_object('kind','work_item','workItemId',work,'projectId',i.account_project_id);
   END IF;
   IF NOT FOUND OR (s.chat_account_id IS NOT NULL AND s.chat_account_id IS DISTINCT FROM account) THEN RETURN false; END IF;
 ELSE RETURN false;
 END IF;
 IF account IS NOT NULL AND mode<>'target' THEN
   SELECT b.id,ac.platform INTO business,bound_platform FROM opc_accounts ac JOIN opc_businesses b
     ON b.actor_id=ac.actor_id AND b.id=ac.business_id
   WHERE ac.actor_id=v.actor_id AND ac.project_id=account AND ac.erased_at IS NULL AND b.archived_at IS NULL AND b.erased_at IS NULL;
   IF NOT FOUND THEN RETURN false; END IF;
 END IF;
 RETURN public.voice_scope_allowed(v,mode,business,account,bound_platform);
END $function$;

CREATE OR REPLACE FUNCTION public.turn_base_tombstones(p_actor_id uuid, p_session_id uuid, p_policy jsonb)
 RETURNS jsonb
 LANGUAGE sql
 STABLE
 SET search_path TO 'public', 'pg_temp'
AS $function$
 SELECT jsonb_build_object(
  -- A voice generation has no conversation (V2-12 B7), so the missing session is not a tombstone.
  'sessionTombstoned', CASE WHEN p_policy ? 'voice' THEN false ELSE p_session_id IS NULL OR NOT EXISTS (SELECT 1 FROM runtime_sessions s
    WHERE s.id = p_session_id AND s.actor_id = p_actor_id AND s.content_deleted_at IS NULL AND s.erased_at IS NULL) END,
  'accountErasing', EXISTS (SELECT 1 FROM account_erasure_requests r WHERE r.profile_id = p_actor_id),
  -- For a voice generation the source is the version being written: deleted (or no longer generating) means the work is void.
  'voiceSourceRevoked', CASE WHEN p_policy ? 'voice' THEN public.turn_voice_revoked(p_actor_id, p_policy)
    ELSE p_policy ? 'voiceVersionId' AND NOT EXISTS (SELECT 1 FROM voice_profiles v WHERE v.actor_id = p_actor_id
      AND v.enabled AND v.confirmed_version_id::text = p_policy->>'voiceVersionId') END)
$function$;

-- Classify the original binding, never the current pointer. Deleted rows have no trustworthy
-- mode: preserve voice_delete_versions and the pre-4c receipt, close and resume behaviour.
CREATE OR REPLACE FUNCTION public.voice_turn_selected(p_actor_id uuid, p_policy jsonb)
 RETURNS voice_profile_versions LANGUAGE sql STABLE SET search_path TO 'public', 'pg_temp'
AS $function$
 SELECT v FROM voice_profile_versions v
 WHERE v.actor_id=p_actor_id AND v.selection_mode='selected' AND NOT (p_policy?'voice')
   AND v.id=CASE WHEN pg_input_is_valid(p_policy->>'voiceVersionId','uuid') THEN (p_policy->>'voiceVersionId')::uuid END
$function$;

CREATE OR REPLACE FUNCTION public.turn_tombstones(p_actor_id uuid, p_session_id uuid, p_policy jsonb)
 RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE tomb jsonb; v voice_profile_versions;
BEGIN
  tomb:=public.turn_base_tombstones(p_actor_id,p_session_id,p_policy);
  IF p_policy?'voiceVersionId' AND NOT (tomb->>'voiceSourceRevoked')::boolean THEN
    v:=public.voice_turn_selected(p_actor_id,p_policy);
    IF v.id IS NOT NULL AND (v.status IS DISTINCT FROM 'confirmed' OR v.revoked_at IS NOT NULL
      OR public.voice_turn_visible(v,p_session_id,p_policy->'workMaterial') IS NOT TRUE) THEN
      RETURN tomb || '{"voiceSourceRevoked":true}'::jsonb;
    END IF;
  END IF;
  RETURN tomb;
END $function$;

REVOKE ALL ON FUNCTION public.turn_base_tombstones(uuid,uuid,jsonb),
  public.voice_turn_selected(uuid,jsonb),
  public.voice_turn_visible(voice_profile_versions,uuid,jsonb),
  public.voice_scope_allowed(voice_profile_versions,text,uuid,uuid,text) FROM PUBLIC, anon, authenticated, service_role;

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
  -- Replay can include bodies inherited from earlier pauses. Check every original binding.
  IF t.policy?'voiceVersionId' OR t.resume_of IS NOT NULL THEN
    IF EXISTS(WITH RECURSIVE chain AS (
        SELECT t.policy AS policy, t.resume_of AS previous
        UNION ALL
        SELECT x.policy, x.resume_of FROM chain c JOIN turns x ON x.actor_id=p_actor_id AND x.id=c.previous)
      -- A removed version cannot be classified. Only a surviving selected binding adds a refusal.
      SELECT FROM chain WHERE policy?'voiceVersionId'
        AND (public.voice_turn_selected(p_actor_id,policy)).id IS NOT NULL
        AND (public.turn_tombstones(p_actor_id,p_session_id,policy)->>'voiceSourceRevoked')::boolean)
      THEN RAISE EXCEPTION 'TURN_RESUME_DENIED' USING ERRCODE='55000'; END IF;
  END IF;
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

CREATE OR REPLACE FUNCTION public.turn_call_record(p_actor_id uuid, p_turn_id bigint, p_seq integer, p_status text, p_nominal_usd numeric, p_actual_usd numeric, p_usage jsonb, p_provider_id text, p_payload_hash text, p_raw text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE t turns; c turn_calls; q numeric; used integer; next_need integer; tomb jsonb; more integer := 0; fresh boolean := false;
  actual boolean; owed integer; extra integer; hold uuid;
BEGIN
  IF p_status NOT IN ('ok','not_sent','rejected','no_charge_402','unusable') THEN RAISE EXCEPTION 'TURN_CALL_INVALID' USING ERRCODE='22023'; END IF;
  -- BILL-ACTUAL: a receipt of a turn billed on its actual usage that the user may still be charged for may take the balance
  -- (below): the turn runs or waits for credits, or it closed with its answer delivered and the user's settlement still waiting
  -- for this receipt (charged_credits NULL: a reply cut off mid-stream, recorded later by recovery). A closed turn whose user was
  -- already charged keeps settlement 'pending' only for the platform's costs (a replaced attempt's receipt): its receipts never
  -- touch the balance, since turn_close would never settle a freeze taken now. The account is locked first, in turn_close's order
  -- (profile, session, turn). Every other receipt never touches the profile.
  SELECT * INTO t FROM turns WHERE actor_id = p_actor_id AND id = p_turn_id;
  actual := t.policy->>'billing' IS NOT DISTINCT FROM 'actual' AND p_status = 'ok'
    AND (t.state IN ('running','paused') OR (t.state = 'closed' AND t.settlement = 'pending' AND t.delivered AND t.charged_credits IS NULL));
  IF actual THEN
    PERFORM 1 FROM profiles WHERE id = p_actor_id FOR UPDATE;
    IF t.session_id IS NOT NULL THEN PERFORM 1 FROM runtime_sessions WHERE id = t.session_id FOR UPDATE; END IF;
  END IF;
  -- Lock the turn row before reading the call: turn_close may be marking it unknown, or the same receipt may arrive twice.
  SELECT * INTO t FROM turns WHERE actor_id = p_actor_id AND id = p_turn_id FOR UPDATE;
  SELECT * INTO c FROM turn_calls WHERE actor_id = p_actor_id AND turn_id = p_turn_id AND seq = p_seq;
  IF c.turn_id IS NULL THEN RAISE EXCEPTION 'TURN_CALL_DENIED' USING ERRCODE='42501'; END IF;
  tomb := turn_tombstones(p_actor_id, t.session_id, t.policy);
  -- A final receipt that arrives after turn_close marked the call unknown is the cost evidence recovery would look up: kept. So is
  -- a late proof that the request was never billed (not_sent, rejected), under the same no-provider-id check below; it frees the
  -- freeze and the stop-loss share at the next settlement.
  IF c.status = 'unknown' AND c.cost_pending AND p_status IN ('ok','no_charge_402','unusable','not_sent','rejected') THEN
    c.status := 'identified';
  END IF;
  IF c.status IN ('dispatched','identified') THEN
    IF p_status = 'ok' AND (p_nominal_usd IS NULL OR p_nominal_usd < 0) THEN RAISE EXCEPTION 'TURN_CALL_INVALID' USING ERRCODE='22023'; END IF;
    fresh := true;
    -- not_sent and rejected are only for requests the provider certainly never billed: no provider id, no cost.
    IF p_status IN ('not_sent','rejected') AND (c.provider_id IS NOT NULL OR p_provider_id IS NOT NULL) THEN
      RAISE EXCEPTION 'TURN_CALL_INVALID' USING ERRCODE='22023';
    END IF;
    UPDATE turn_calls SET status = p_status,
        nominal_usd = CASE WHEN p_status = 'ok' THEN p_nominal_usd ELSE 0 END,
        -- unusable: the provider charged for a result that cannot be used; the user's base is 0, the platform's cost is kept.
        actual_usd = CASE WHEN p_status IN ('ok','unusable') THEN p_actual_usd END,
        usage = coalesce(p_usage, '{}'::jsonb), provider_id = coalesce(c.provider_id, p_provider_id),
        payload_hash = p_payload_hash, settled_at = clock_timestamp(), cost_pending = false,
        -- Above the frozen bound: the estimate failed (price or metering); the model is blocked for new calls (turn_call_begin).
        -- BILL-BYOK: the bound prices the vendor's charge; a BYOK call's OpenRouter fee (usage.byok.feeUsd) is on top of it.
        budget_conflict = c.call_kind = 'model' AND p_status = 'ok'
          AND (coalesce(p_actual_usd, 0) - least(coalesce(p_actual_usd, 0), CASE WHEN jsonb_typeof(p_usage->'byok'->'feeUsd') = 'string'
                AND (p_usage->'byok'->>'feeUsd') ~ '^[0-9]{1,12}(\.[0-9]{1,12})?$' THEN (p_usage->'byok'->>'feeUsd')::numeric ELSE 0 END)
                > c.upper_usd
            OR coalesce(p_nominal_usd, 0) > c.upper_usd)
      WHERE turn_id = p_turn_id AND seq = p_seq;
    -- The billing fields are kept; the response text is not stored once the conversation is deleted or the account is being
    -- erased (a late receipt would otherwise bring user content back after the erasure scrub). Race-free with the scrub: it runs
    -- only after account_erasure_barrier, so any receipt still writing then started after the request and sees it here.
    -- A voice generation's answer quotes the user's own documents: once its version is deleted (voiceSourceRevoked) a receipt that
    -- arrives later is not stored either (V2-12 B7; voice_delete_versions removes what was stored before).
    IF p_raw IS NOT NULL AND NOT (tomb->>'sessionTombstoned')::boolean AND NOT (tomb->>'accountErasing')::boolean
      AND NOT (t.policy ? 'voice' AND (tomb->>'voiceSourceRevoked')::boolean)
      AND NOT (t.policy ? 'voiceVersionId' AND ((tomb->>'voiceSourceRevoked')::boolean OR t.close_kind IS NOT DISTINCT FROM 'erased')
        AND (public.voice_turn_selected(p_actor_id,t.policy)).id IS NOT NULL) THEN
      INSERT INTO turn_call_raw (turn_id, seq, body) VALUES (p_turn_id, p_seq, p_raw);
    END IF;
  ELSIF c.status <> p_status OR c.payload_hash IS DISTINCT FROM p_payload_hash THEN
    RAISE EXCEPTION 'TURN_CALL_CONFLICT' USING ERRCODE='22023';
  END IF;
  q := (t.policy->>'q')::numeric;
  -- BILL-ACTUAL (Owner 12-08): the usage is paid from the turn's freezes and then from the balance, never below zero. A cost above
  -- what the turn froze (the input estimate was low, or the output ran into the overdraft) is frozen now from what the balance has,
  -- once, when the receipt is first recorded, so the close pays D = min(N, H) of freezes that hold it. What the balance cannot
  -- cover stays Graylum's (absorbed_credits at the close). Under the account lock taken above; a balance under accounting review
  -- is never spent (credit_available refuses), and nothing is taken.
  -- Only a receipt the user pays for tops up: a replaced attempt's (0553) and a decision's are the platform's, and so is a tool's
  -- that comes after the close (turn_close keeps it 0 to the user). owed counts what the close will charge, nothing else.
  IF actual AND fresh AND c.call_kind <> 'decision' AND c.superseded_at IS NULL AND NOT (c.call_kind = 'tool' AND t.state = 'closed')
    AND (t.state IN ('running','paused') OR (t.state = 'closed' AND t.settlement = 'pending' AND t.delivered AND t.charged_credits IS NULL)) THEN
    SELECT coalesce(sum(CASE WHEN status = 'ok' THEN ceil(q * nominal_usd * multiplier)
                             WHEN status IN ('dispatched','identified','unknown') THEN ceil(q * upper_usd * multiplier)
                             ELSE 0 END), 0) INTO owed
    FROM turn_calls WHERE turn_id = p_turn_id AND call_kind <> 'decision' AND superseded_at IS NULL
      AND NOT (t.state = 'closed' AND call_kind = 'tool' AND settled_at > t.closed_at);
    IF owed > t.reserved_credits THEN
      BEGIN extra := greatest(public.credit_available(p_actor_id), 0); EXCEPTION WHEN raise_exception THEN extra := 0; END;
      extra := least(owed - t.reserved_credits, extra);
      IF extra > 0 THEN
        SELECT pre_deduct_id INTO hold FROM public.atomic_pre_deduct(p_actor_id, extra, 'AI turn freeze top-up',
          md5('turn-receipt-top-up:'||p_actor_id||':'||p_turn_id||':'||p_seq)::uuid);
        UPDATE turns SET reserved_credits = reserved_credits + extra,
            policy = jsonb_set(policy, '{topUps}', coalesce(policy->'topUps', '[]'::jsonb) || jsonb_build_object('holdId', hold, 'credits', extra))
          WHERE actor_id = p_actor_id AND id = p_turn_id RETURNING * INTO t;
      END IF;
    END IF;
  END IF;
  -- credits_low: the remaining freeze cannot cover one more model call of this turn.
  SELECT coalesce(sum(CASE WHEN status = 'ok' THEN ceil(q * nominal_usd * multiplier)
                           WHEN status IN ('dispatched','identified','unknown') THEN ceil(q * upper_usd * multiplier)
                           ELSE 0 END), 0) INTO used
  FROM turn_calls WHERE turn_id = p_turn_id AND call_kind <> 'decision';
  -- credits_low: the same rule that pauses the next call (turn_call_begin): the remaining freeze below the start threshold L.
  next_need := coalesce((t.policy->>'minCredits')::int, (t.policy->>'uModelCredits')::int, 0);
  -- A turn that tops up can still freeze the balance: what is low is the two together. Never in the way of a receipt.
  -- BILL-ACTUAL: a turn billed on its actual usage freezes each call from the balance too; minCredits is its first call's least need.
  IF t.policy ? 'holdCredits' OR t.policy->>'billing' = 'actual' THEN
    BEGIN more := greatest(public.credit_available(p_actor_id), 0); EXCEPTION WHEN raise_exception THEN more := 0; END;
  END IF;
  RETURN jsonb_build_object('status', p_status, 'creditsLow', t.reserved_credits + more - used < next_need) || tomb;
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

COMMIT;
