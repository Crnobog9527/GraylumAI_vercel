-- 0554 (BILL-ACTUAL PR-1, Owner 2026-12-08; MASTER_PLAN 2.1 and docs/ENGINEERING.md 5): billing on actual usage, cut where the
-- money runs out. Owner: "做到按用量扣费、边用边扣是最好的……只有一半的钱，那这个结果也只显示一半" and "不设固定开始门槛，每次按'读入
-- 这段对话的成本＋最少一两句输出'实时判断；透支最多 20 积分由 Graylum 承担、不记欠款；中途断的回答不限时间可以继续".
--
-- A new policy shape, policy.billing = 'actual' (chat, mentor, plan, review, voice, minutes; never the fixed-price report, compare,
-- jury or jury adoption):
--   - turn_open freezes nothing but the credits a resume carries, checks the balance against minCredits (what the first call needs
--     at least: its input and a sentence or two of output, sized by the application) and reserves only uTurnUsd (the positioning
--     check's bound, or 0) against the stop-loss. policy.overdraftCredits (0..20) is the output a call may write beyond the
--     balance, borne by Graylum. policy.continueOf continues a chat or mentor reply that was cut where the balance ran out
--     (failure_code turn_balance_cut), with no time limit, while no later reply of that conversation was delivered.
--   - turn_call_begin, a new overload with the request's own numbers (true input bound, input estimate, output price, the use's
--     output limit, the least output, cuttable): the call goes only when the frozen credits left plus the balance cover its input
--     and least output (an answer that cannot be cut short needs its whole output); its output limit T is what the credits left,
--     the balance and the overdraft pay for, never above the use's limit or U_fast; its estimate is frozen (one freeze per call,
--     named by turn and seq), its true bound (input bound + T x output price) is reserved against the stop-loss and is the bound
--     a receipt is held to (budget_conflict blocks the model on any overrun). T is stored (turn_calls.granted_output) so a repeated
--     begin returns the same T. Too little for the first call: TURN_INSUFFICIENT_CREDITS, nothing written; later in the turn:
--     paused for credits (V2-8, unchanged). The old 10-argument begin passes such a turn's tool calls and positioning check on.
--   - turn_settle_holds settles such a turn's first call freeze under the turn's first spend row (turn:<id>:spend, where the
--     credit records list its searches), as the open's freeze of the old shape.
--   - turn_call_supersede lets such a turn send a dropped attempt again (POSITIONING-FIX, 0553), as a turn that tops up: its
--     begin reserves each call's true bound and checks the stop-loss before the retry is sent.
--   - turn_session_view marks an assistant message whose turn was cut where the balance ran out (balanceCut), so a reload still
--     offers to continue it.
--   - turn_call_record, when a receipt costs more than the turn has frozen, freezes the rest from the balance (never below zero)
--     under the account lock, so turn_close, unchanged, pays D = min(N, H) of freezes that hold the usage; what the balance could
--     not cover stays absorbed_credits (Graylum's, honestly recorded). It reports creditsLow against the balance as for a turn
--     that tops up. turn_resume_carry carries N (not min(N, H)) from such a paused turn.
--
-- Compatibility: every turn of the old shape (no policy.billing) takes exactly the old code path: turn_open's new checks apply only
-- with billing or continueOf, the old begin delegates only for billing 'actual', turn_resume_carry, turn_call_record,
-- turn_call_supersede and turn_settle_holds change only for billing 'actual'; turn_close is not changed. The deployed application
-- (old shape only) runs unchanged before and after this migration; the application that sends the new shape is merged after it.
-- A turn opened under one shape closes under its own rules, also across a deploy or a rollback.
-- Repeatable: ADD COLUMN IF NOT EXISTS; every function is a whole CREATE OR REPLACE (copied from packages/db/functions and edited
-- there, no text patch); REVOKE and GRANT are idempotent.
-- Recovery: redeploying the old application stops new turns of the new shape; turns already open close under their own shape.
-- To withdraw the new overload: REVOKE EXECUTE ON FUNCTION public.turn_call_begin(uuid,bigint,integer,text,uuid,text,boolean,
-- text,numeric,numeric,numeric,numeric,numeric,integer,integer,boolean) FROM service_role; then re-apply the previous definitions
-- (packages/db/functions before this migration). The column is nullable and read only for the new shape.

BEGIN;
SET LOCAL lock_timeout='5s';

ALTER TABLE public.turn_calls ADD COLUMN IF NOT EXISTS granted_output integer;
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'turn_calls_granted_output_check' AND conrelid = 'public.turn_calls'::regclass) THEN
    ALTER TABLE public.turn_calls ADD CONSTRAINT turn_calls_granted_output_check CHECK (granted_output IS NULL OR granted_output >= 1);
  END IF;
END $$;

-- turn_open(uuid,uuid,uuid,text,jsonb,bigint)
CREATE OR REPLACE FUNCTION public.turn_open(p_actor_id uuid, p_session_id uuid, p_request_id uuid, p_kind text, p_policy jsonb, p_resume_of bigint DEFAULT NULL::bigint)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  s runtime_sessions; t turns; prof profiles; existing turns;
  v_day date := (now() AT TIME ZONE 'UTC')::date; v_bucket smallint; total numeric; band numeric;
  u_turn numeric; g integer; h integer; available integer; hold uuid; frozen jsonb; history jsonb;
  carried integer := 0;
BEGIN
  IF p_kind NOT IN ('chat','mentor','report','plan','compare','jury','jury_adopt','review','voice','minutes') THEN
    RAISE EXCEPTION 'TURN_KIND_INVALID' USING ERRCODE='22023';
  END IF;
  IF jsonb_typeof(p_policy) <> 'object'
    OR jsonb_typeof(p_policy->'q') <> 'number' OR (p_policy->>'q')::numeric <= 0
    OR jsonb_typeof(p_policy->'uTurnUsd') <> 'number' OR (p_policy->>'uTurnUsd')::numeric < 0
    -- BILL-ACTUAL (Owner 12-08): a turn billed on its actual usage (policy.billing 'actual') has no G: it freezes nothing at the open
    -- and each model call freezes what its own request needs (turn_call_begin). Every other turn keeps G (the old shape).
    OR (p_policy->>'billing' IS NULL AND (jsonb_typeof(p_policy->'gCredits') IS DISTINCT FROM 'number'
      OR (p_policy->>'gCredits')::numeric <> floor((p_policy->>'gCredits')::numeric) OR (p_policy->>'gCredits')::numeric < 0))
    OR (p_policy ? 'billing' AND (p_policy->>'billing' IS DISTINCT FROM 'actual'
      OR p_kind NOT IN ('chat','mentor','plan','review','voice','minutes')
      OR p_policy ?| ARRAY['gCredits','holdCredits','holdUsd','fixedCredits']
      -- The overdraft a call's output may use beyond the balance, borne by Graylum (Owner 12-08: at most 20 credits).
      OR jsonb_typeof(p_policy->'overdraftCredits') IS DISTINCT FROM 'number'
      OR (p_policy->>'overdraftCredits')::numeric <> floor((p_policy->>'overdraftCredits')::numeric)
      OR (p_policy->>'overdraftCredits')::numeric NOT BETWEEN 0 AND 20))
    -- continueOf: a reply cut where the balance ran out (failure_code turn_balance_cut) is continued by a new turn (checked below).
    OR (p_policy ? 'continueOf' AND (p_policy->>'billing' IS DISTINCT FROM 'actual' OR p_kind NOT IN ('chat','mentor')
      OR p_resume_of IS NOT NULL OR jsonb_typeof(p_policy->'continueOf') IS DISTINCT FROM 'number'))
    OR jsonb_typeof(p_policy->'minCredits') <> 'number' OR (p_policy->>'minCredits')::numeric < 0
    OR jsonb_typeof(p_policy->'historyItems') <> 'number' OR (p_policy->>'historyItems')::numeric NOT BETWEEN 0 AND 200
    OR jsonb_typeof(p_policy->'limits') <> 'object'
    OR coalesce((p_policy->'limits'->>'model')::numeric, 0) < 1
    OR coalesce((p_policy->'limits'->>'paidTools')::numeric, -1) < 0
    OR coalesce((p_policy->'limits'->>'freeTools')::numeric, -1) < 0
    OR coalesce((p_policy->'limits'->>'decisions')::numeric, 0) < 0
    OR jsonb_typeof(p_policy->'stopLoss') <> 'object'
    OR coalesce((p_policy->'stopLoss'->>'limitUsd')::numeric, 0) <= 0
    OR coalesce((p_policy->'stopLoss'->>'p')::numeric, 0) < 1
    OR coalesce((p_policy->'stopLoss'->>'poolSize')::numeric, 0) < 1
    OR coalesce((p_policy->'stopLoss'->>'uFastUsd')::numeric, -1) < 0
    OR coalesce((p_policy->'stopLoss'->>'uBigUsd')::numeric, -1) < 0
    -- holdCredits: only a chat or mentor turn freezes less than G and tops up (turn_call_begin); a fixed-price kind keeps H = G.
    OR (p_policy ? 'holdCredits' AND (p_kind NOT IN ('chat','mentor') OR jsonb_typeof(p_policy->'holdCredits') <> 'number'
      OR (p_policy->>'holdCredits')::numeric <> floor((p_policy->>'holdCredits')::numeric)
      OR (p_policy->>'holdCredits')::numeric < 1 OR (p_policy->>'holdCredits')::numeric > (p_policy->>'gCredits')::numeric))
    -- holdUsd: the same for the stop-loss; only with holdCredits, never above U_turn.
    OR (p_policy ? 'holdUsd' AND (NOT p_policy ? 'holdCredits' OR jsonb_typeof(p_policy->'holdUsd') <> 'number'
      OR (p_policy->>'holdUsd')::numeric < 0 OR (p_policy->>'holdUsd')::numeric > (p_policy->>'uTurnUsd')::numeric))
    OR p_policy ?| ARRAY['day','bucket','holdId','heldCredits','carriedCredits','topUps'] THEN
    RAISE EXCEPTION 'TURN_POLICY_INVALID' USING ERRCODE='22023';
  END IF;

  -- 1. The account row first, then the session: one turn at a time per conversation (3a). The account comes first as in the
  -- erasure functions (they hold it before the session), so an open and a deletion of the same conversation never deadlock.
  SELECT * INTO prof FROM profiles WHERE id = p_actor_id FOR UPDATE;
  -- A voice generation (V2-12 B7) belongs to the account, not to a conversation: it has no session, and one is refused.
  IF p_kind = 'voice' THEN
    IF p_session_id IS NOT NULL THEN RAISE EXCEPTION 'TURN_SESSION_DENIED' USING ERRCODE='42501'; END IF;
  ELSE
    SELECT * INTO s FROM runtime_sessions WHERE id = p_session_id AND actor_id = p_actor_id FOR UPDATE;
    IF s.id IS NULL THEN RAISE EXCEPTION 'TURN_SESSION_DENIED' USING ERRCODE='42501'; END IF;
    -- CONTENT-CONVERSATION-2 (0542): minutes are taken of a conversation the page offers them on (a free conversation or a topic
    -- window, both of these two scope kinds); no other scope. The session row alone decides, so no other table is read here.
    IF p_kind = 'minutes' AND s.scope->>'kind' NOT IN ('work_item', 'positioning_draft') THEN
      RAISE EXCEPTION 'TURN_SESSION_DENIED' USING ERRCODE='42501';
    END IF;
  END IF;
  -- 2. The same request again: the turn it opened, unchanged.
  SELECT * INTO existing FROM turns WHERE actor_id = p_actor_id AND request_id = p_request_id;
  IF existing.id IS NOT NULL THEN
    IF existing.session_id IS DISTINCT FROM p_session_id OR existing.kind <> p_kind
      OR existing.resume_of IS DISTINCT FROM p_resume_of THEN
      RAISE EXCEPTION 'TURN_REQUEST_CONFLICT' USING ERRCODE='22023';
    END IF;
    -- A replay reads the history too: a deleted conversation or an erasing account is refused here as for a new request,
    -- so the same old request can never read back deleted content (as runtime_session_context).
    IF s.content_deleted_at IS NOT NULL OR s.erased_at IS NOT NULL THEN RAISE EXCEPTION 'TURN_SESSION_ERASED' USING ERRCODE='42501'; END IF;
    IF prof.id IS NULL OR prof.status IS DISTINCT FROM 'active' OR prof.is_deleted::text IS DISTINCT FROM 'false'
      OR EXISTS (SELECT 1 FROM account_erasure_requests WHERE profile_id = p_actor_id) THEN
      RAISE EXCEPTION 'TURN_ACCOUNT_ERASING' USING ERRCODE='42501';
    END IF;
    t := existing;
  ELSE
    IF s.content_deleted_at IS NOT NULL OR s.erased_at IS NOT NULL THEN RAISE EXCEPTION 'TURN_SESSION_ERASED' USING ERRCODE='42501'; END IF;
    IF EXISTS (SELECT 1 FROM account_erasure_requests WHERE profile_id = p_actor_id) THEN
      RAISE EXCEPTION 'TURN_ACCOUNT_ERASING' USING ERRCODE='42501';
    END IF;
    IF p_resume_of IS NULL THEN
      -- A jury (or its adoption) runs on the report's draft conversation without occupying it (V2-7b): the conversation stays
      -- usable while a review advances or waits, as before; one review per user is the review record's own rule.
      IF s.active_turn_id IS NOT NULL AND p_kind NOT IN ('jury','jury_adopt') THEN RAISE EXCEPTION 'TURN_SESSION_BUSY' USING ERRCODE='55P03'; END IF;
      -- V2-5c: the mentor's read before this turn is bound to it: a turn that closed since then makes that read stale (it could pay
      -- again for what that turn fetched, or use a grant it spent). Under this session's lock, so no close can slip in after it.
      IF p_kind = 'mentor' AND p_policy->'mentor'->>'preparedAt' IS NOT NULL AND EXISTS (SELECT 1 FROM turns x
          WHERE x.actor_id = p_actor_id AND x.session_id = p_session_id AND x.closed_at > (p_policy->'mentor'->>'preparedAt')::timestamptz) THEN
        RAISE EXCEPTION 'TURN_PREPARE_STALE' USING ERRCODE='55P03';
      END IF;
      -- BILL-ACTUAL: a continuation continues this conversation's reply that was cut where the balance ran out, with no time limit
      -- (Owner 12-08), as long as no later reply was delivered after it. Under this session's lock.
      IF p_policy ? 'continueOf' AND (NOT EXISTS (SELECT 1 FROM turns x WHERE x.actor_id = p_actor_id
            AND x.id = (p_policy->>'continueOf')::bigint AND x.session_id = p_session_id AND x.kind = p_kind
            AND x.state = 'closed' AND x.failure_code = 'turn_balance_cut')
          OR EXISTS (SELECT 1 FROM turns x WHERE x.actor_id = p_actor_id AND x.session_id = p_session_id
            AND x.id > (p_policy->>'continueOf')::bigint AND x.kind IN ('chat','mentor') AND x.delivered)) THEN
        RAISE EXCEPTION 'TURN_CONTINUE_DENIED' USING ERRCODE='55000';
      END IF;
    ELSE
      -- Resume (V2-8): the paused turn is checked, locked and priced by turn_resume_carry.
      carried := public.turn_resume_carry(p_actor_id, p_session_id, s.active_turn_id, p_resume_of, p_kind, p_policy);
    END IF;
    -- The same account check as bill2_actor: active and not deleted.
    IF prof.id IS NULL OR prof.status IS DISTINCT FROM 'active' OR prof.is_deleted::text IS DISTINCT FROM 'false' THEN
      RAISE EXCEPTION 'TURN_ACCOUNT_DENIED' USING ERRCODE='42501';
    END IF;

    -- 3. Stop-loss (2.5.1): reserve the first reservation (U_turn, or one call's holdUsd where the turn tops up, Owner 11-01) on the
    -- own bucket row first, then read the day's sum, then check with the band B.
    -- On a resume the paused turn's reservation is still counted here (it is released by its close below): refusing earlier,
    -- never later.
    -- The band's proof needs U_fast to bound what one transaction adds, so a holdUsd above it is a configuration fault.
    -- A turn billed on its actual usage reserves only what its open needs (the positioning check's bound, uTurnUsd); each call
    -- reserves its own true bound in turn_call_begin.
    IF (p_policy->'stopLoss'->>'p')::int < (p_policy->'stopLoss'->>'poolSize')::int
      OR coalesce((p_policy->>'holdUsd')::numeric, 0) > (p_policy->'stopLoss'->>'uFastUsd')::numeric
      OR (p_policy->>'billing' = 'actual' AND (p_policy->>'uTurnUsd')::numeric > (p_policy->'stopLoss'->>'uFastUsd')::numeric) THEN
      RAISE EXCEPTION 'TURN_STOP_LOSS_CONFIG' USING ERRCODE='22023';
    END IF;
    u_turn := coalesce((p_policy->>'holdUsd')::numeric, (p_policy->>'uTurnUsd')::numeric);
    v_bucket := CASE WHEN p_kind IN ('report','compare','jury','jury_adopt') THEN -1 ELSE abs(hashtext(p_actor_id::text)) % 16 END;
    INSERT INTO daily_spend AS d (day, bucket, reserved_usd) VALUES (v_day, v_bucket, u_turn)
      ON CONFLICT (day, bucket) DO UPDATE SET reserved_usd = d.reserved_usd + excluded.reserved_usd;
    SELECT sum(reserved_usd + spent_usd) INTO total FROM daily_spend WHERE daily_spend.day = v_day;
    band := ((p_policy->'stopLoss'->>'p')::numeric - 1) * (p_policy->'stopLoss'->>'uFastUsd')::numeric
      + (p_policy->'stopLoss'->>'uBigUsd')::numeric;
    IF total + band > (p_policy->'stopLoss'->>'limitUsd')::numeric THEN
      RAISE EXCEPTION 'STOP_LOSS_REACHED' USING ERRCODE='P0001';
    END IF;

    -- The paused turn closes before the new freeze is sized: its whole freeze comes back (refund_all; what it would have charged
    -- is carried above) and counts in the balance read below. Its receipts stay its own for the stop-loss. Not delivered, no
    -- messages: the turn that continues it saves the conversation.
    IF p_resume_of IS NOT NULL THEN
      PERFORM public.turn_resume_close(p_actor_id, p_resume_of, carried);
    END IF;

    -- 4. Credits: H = min(the first freeze, available), the first freeze being G_turn, or one call's bound where the turn tops up
    -- (Owner 11-01: "选 A 补冻"); below the start threshold the turn does not open. The balance is read under the
    -- account lock taken first: two sessions of one account in different stop-loss buckets never size H on the same balance.
    -- The account is checked again here (same lock) before anything is frozen.
    SELECT * INTO prof FROM profiles WHERE id = p_actor_id;
    IF prof.status IS DISTINCT FROM 'active' OR prof.is_deleted::text IS DISTINCT FROM 'false'
      OR EXISTS (SELECT 1 FROM account_erasure_requests WHERE profile_id = p_actor_id) THEN
      RAISE EXCEPTION 'TURN_ACCOUNT_ERASING' USING ERRCODE='42501';
    END IF;
    -- The freeze covers the carried credits too (the continuation settles them).
    IF p_kind = 'report' THEN PERFORM public.turn_report_admit(p_actor_id, p_session_id, p_policy); END IF;
    -- A turn billed on its actual usage freezes only the credits it carried from the paused turn it continues.
    g := CASE WHEN p_policy->>'billing' = 'actual' THEN 0
      ELSE coalesce((p_policy->>'holdCredits')::int, (p_policy->>'gCredits')::int) END + carried;
    available := greatest(public.credit_available(p_actor_id), 0);
    -- BILL-ACTUAL: minCredits is what the first call needs at least (its input and a sentence or two of output, Owner 12-08), not a
    -- fixed threshold; the first turn_call_begin checks it again on the exact request.
    -- The balance, not the freeze, is held against the start threshold L (as bill2_payg_claim): a balance that covers one
    -- normal turn starts it, and the freeze H may be below L when one call's bound G is (Owner 10-28, restating 10-01).
    -- On a resume the carried credits are owed already: the balance left after them must still cover one normal turn.
    IF available - carried < (p_policy->>'minCredits')::int THEN RAISE EXCEPTION 'TURN_INSUFFICIENT_CREDITS' USING ERRCODE='P0001'; END IF;
    h := least(g, available);
    IF h > 0 THEN
      SELECT pre_deduct_id INTO hold FROM public.atomic_pre_deduct(p_actor_id, h, 'AI turn freeze', p_request_id);
    END IF;

    frozen := p_policy || jsonb_build_object('day', v_day, 'bucket', v_bucket, 'holdId', hold, 'heldCredits', h)
      || CASE WHEN carried > 0 THEN jsonb_build_object('carriedCredits', carried) ELSE '{}'::jsonb END;
    INSERT INTO turns (actor_id, session_id, request_id, kind, state, resume_of, policy, reserved_credits, reserved_usd, input_bytes)
      -- reserved_credits is the freeze this turn's calls may use (turn_call_begin pauses on it); the carried part is added back
      -- at the close (turn_close), and the hold itself is the whole H (policy.heldCredits).
      VALUES (p_actor_id, p_session_id, p_request_id, p_kind, 'running', p_resume_of, frozen, h - carried, u_turn,
        (p_policy->>'inputBytes')::int)
      RETURNING * INTO t;
    IF p_kind NOT IN ('jury','jury_adopt','voice') THEN UPDATE runtime_sessions SET active_turn_id = t.id WHERE id = s.id; END IF;
  END IF;

  -- 5. The visible history, newest N in order.
  SELECT coalesce(jsonb_agg(jsonb_build_object('seq', m.seq, 'role', m.role, 'content', m.content, 'contentHash', m.content_hash)
    ORDER BY m.seq), '[]'::jsonb) INTO history
  FROM (SELECT seq, role, content, content_hash FROM session_messages
        WHERE session_id = p_session_id AND visible AND deleted_at IS NULL
        ORDER BY seq DESC LIMIT (t.policy->>'historyItems')::int) m;
  -- 6. What the turn's prompt needs from the account, read here instead of in more round trips: the reply language and, for a
  -- free chat, the positioning gate (confirmed positioning; refusals in 24 hours, counted on the turns refused for it).
  RETURN jsonb_build_object('turnId', t.id, 'state', t.state, 'replay', existing.id IS NOT NULL,
    'reservedCredits', t.reserved_credits, 'reservedUsd', t.reserved_usd, 'history', history, 'resumeOf', t.resume_of,
    'replyLanguage', prof.reply_language,
    'positioning', CASE WHEN p_kind = 'chat' THEN jsonb_build_object(
      'positioned', public.turn_positioned(p_actor_id),
      'refusals24h', (SELECT count(*) FROM turns r WHERE r.actor_id = p_actor_id AND r.failure_code = 'positioning_required'
        AND r.closed_at > now() - interval '24 hours')) END,
    -- Per-kind context for the prompt (2.7). Each kind reads its input from p_policy->'<kind>' and adds its own branch here
    -- (CASE p_kind WHEN '<kind>' THEN public.turn_<kind>_context(...) END); no kind has one yet.
    'kindContext', CASE p_kind WHEN 'mentor' THEN public.turn_mentor_context(p_actor_id, p_session_id, p_policy->'mentor')
      WHEN 'plan' THEN public.turn_plan_context(p_actor_id, p_session_id, p_policy)
      WHEN 'voice' THEN public.turn_voice_context(p_actor_id, p_policy) END);
END $function$;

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
  -- BILL-ACTUAL (Owner 12-08): a turn billed on its actual usage begins every call in the overload below; its tool calls and its
  -- positioning check come here with their fixed bound and are passed on unchanged.
  IF t.policy->>'billing' = 'actual' THEN
    RETURN public.turn_call_begin(p_actor_id, p_turn_id, p_seq, p_call_kind, p_model_id, p_tool_name, p_paid, p_request_hash,
      p_upper_usd, p_multiplier, NULL, NULL, NULL, NULL, NULL, NULL);
  END IF;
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

-- turn_call_begin(uuid,bigint,integer,text,uuid,text,boolean,text,numeric,numeric,numeric,numeric,numeric,integer,integer,boolean)
CREATE OR REPLACE FUNCTION public.turn_call_begin(p_actor_id uuid, p_turn_id bigint, p_seq integer, p_call_kind text, p_model_id uuid, p_tool_name text, p_paid boolean, p_request_hash text, p_upper_usd numeric, p_multiplier numeric, p_in_bound_usd numeric, p_in_est_usd numeric, p_out_usd numeric, p_output_limit integer, p_min_output integer, p_cuttable boolean)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE t turns; c turn_calls; q numeric; unit numeric; used integer; n_model integer; n_paid integer; n_free integer;
  n_decision integer; held boolean := false; short boolean := false; step integer; hold uuid; spent numeric; usd_step numeric;
  total numeric; v_upper numeric; granted integer; avail integer := 0; rem integer; need integer; full_need integer;
  u_fast numeric; cap integer; model_call boolean := p_in_bound_usd IS NOT NULL;
BEGIN
  -- BILL-ACTUAL (Owner 12-08, docs/ENGINEERING.md 5): the begin of a turn billed on its actual usage (policy.billing 'actual').
  -- A model call states its request: the true bound of its input (p_in_bound_usd: prompt tokens at most the request's bytes, plus
  -- images and the frame, at the highest input price, plus the per-request fee), an estimate of it (p_in_est_usd), the output
  -- price per token (reasoning included), the output limit of its use, the least output worth sending (a sentence or two, plus
  -- any reasoning budget) and whether its answer can be cut short (chat and mentor replies). Here, under the turn's lock:
  --   - it goes only when the frozen credits left and the balance cover its input and that least output (Owner: "每次按'读入这段
  --     对话的成本＋最少一两句输出'实时判断"); an answer that cannot be cut short needs its whole output limit;
  --   - its output limit T is what the credits left, the balance and the turn's overdraft (at most 20 credits, Graylum's) pay for,
  --     never above its use's limit, and never so large that its true bound passes U_fast (one transaction's stop-loss share);
  --   - what its estimate needs is frozen now (one freeze per call, named by turn and seq), its true bound is reserved against the
  --     stop-loss, and T is stored on the call (a repeated begin returns the same T).
  -- Too little for the very first call of a turn: TURN_INSUFFICIENT_CREDITS, nothing written (the turn fails and refunds); later in a
  -- turn: paused for credits, as before. A tool call or the positioning check passes p_in_bound_usd NULL and its fixed bound.
  IF model_call AND (p_call_kind <> 'model' OR p_in_est_usd IS NULL OR p_out_usd IS NULL OR p_output_limit IS NULL
      OR p_min_output IS NULL OR p_cuttable IS NULL OR p_multiplier IS NULL OR p_multiplier <= 0 OR p_in_bound_usd <= 0
      OR p_in_est_usd < 0 OR p_in_est_usd > p_in_bound_usd OR p_out_usd <= 0 OR p_output_limit < 1 OR p_min_output < 1
      OR p_min_output > p_output_limit)
    OR NOT model_call AND (p_call_kind = 'model' OR p_in_est_usd IS NOT NULL OR p_out_usd IS NOT NULL OR p_output_limit IS NOT NULL
      OR p_min_output IS NOT NULL OR p_cuttable IS NOT NULL) THEN
    RAISE EXCEPTION 'TURN_CALL_INVALID' USING ERRCODE='22023';
  END IF;
  -- Looked at first without any lock (as the old shape): only a call that needs more frozen credits than the turn holds takes the
  -- account, in turn_close's order (profile, session, turn). A repeated begin, the positioning check and a free tool never do.
  SELECT * INTO t FROM turns WHERE actor_id = p_actor_id AND id = p_turn_id;
  IF t.id IS NULL THEN RAISE EXCEPTION 'TURN_DENIED' USING ERRCODE='42501'; END IF;
  IF t.policy->>'billing' IS DISTINCT FROM 'actual' THEN RAISE EXCEPTION 'TURN_POLICY_INVALID' USING ERRCODE='22023'; END IF;
  q := (t.policy->>'q')::numeric;
  IF t.state = 'running' AND (model_call OR (p_call_kind = 'tool' AND p_paid))
    AND NOT EXISTS (SELECT 1 FROM turn_calls WHERE turn_id = p_turn_id AND seq = p_seq) THEN
    SELECT coalesce(sum(CASE WHEN status = 'ok' THEN ceil(q * nominal_usd * multiplier)
                             WHEN status IN ('dispatched','identified','unknown') THEN ceil(q * upper_usd * multiplier)
                             ELSE 0 END), 0) INTO used
    FROM turn_calls WHERE turn_id = p_turn_id AND call_kind <> 'decision' AND superseded_at IS NULL;
    IF t.reserved_credits - used < (CASE WHEN model_call THEN ceil(q * p_multiplier * (p_in_est_usd + p_output_limit * p_out_usd))
        ELSE ceil(q * p_upper_usd * p_multiplier) END) THEN
      PERFORM 1 FROM profiles WHERE id = p_actor_id FOR UPDATE;
      IF t.session_id IS NOT NULL THEN PERFORM 1 FROM runtime_sessions WHERE id = t.session_id FOR UPDATE; END IF;
      held := true;
    END IF;
  END IF;
  SELECT * INTO t FROM turns WHERE actor_id = p_actor_id AND id = p_turn_id FOR UPDATE;
  SELECT * INTO c FROM turn_calls WHERE turn_id = p_turn_id AND seq = p_seq;
  IF c.turn_id IS NOT NULL THEN
    IF c.request_hash <> p_request_hash THEN RAISE EXCEPTION 'TURN_CALL_CONFLICT' USING ERRCODE='22023'; END IF;
    RETURN jsonb_build_object('state', t.state, 'status', c.status, 'replay', true, 'upperUsd', c.upper_usd)
      || CASE WHEN c.granted_output IS NULL THEN '{}'::jsonb ELSE jsonb_build_object('grantedOutput', c.granted_output,
        'balanceLimited', c.granted_output < least(p_output_limit::numeric,
          floor(((t.policy->'stopLoss'->>'uFastUsd')::numeric - p_in_bound_usd) / p_out_usd))) END
      || turn_tombstones(p_actor_id, t.session_id, t.policy);
  END IF;
  IF t.state <> 'running' THEN RAISE EXCEPTION 'TURN_NOT_RUNNING' USING ERRCODE='55000'; END IF;
  IF p_seq <> coalesce((SELECT max(seq) FROM turn_calls WHERE turn_id = p_turn_id), 0) + 1 THEN
    RAISE EXCEPTION 'TURN_CALL_SEQUENCE' USING ERRCODE='22023';
  END IF;
  IF (p_call_kind = 'tool') IS DISTINCT FROM (p_paid IS NOT NULL) THEN RAISE EXCEPTION 'TURN_CALL_INVALID' USING ERRCODE='22023'; END IF;
  -- A model whose cost went above its bound is blocked until an administrator has checked its price and metering (BILL2). This
  -- replaces the measured evidence a model once needed (MODEL-ADMIT, superseded): one overrun blocks it for every user.
  IF p_call_kind = 'model' AND EXISTS (SELECT 1 FROM turn_calls WHERE model_id = p_model_id AND budget_conflict
      AND conflict_reviewed_at IS NULL) THEN
    RAISE EXCEPTION 'TURN_MODEL_METERING_BLOCKED' USING ERRCODE='P0001';
  END IF;
  -- Frozen limits (2.5.3), counted as in the old shape.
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
    OR (p_call_kind = 'tool' AND NOT p_paid AND p_upper_usd <> 0) OR (p_paid AND p_upper_usd <= 0)
    OR (p_call_kind = 'decision' AND (p_upper_usd IS NULL OR p_upper_usd < 0)) THEN
    RAISE EXCEPTION 'TURN_CALL_LIMIT' USING ERRCODE='22023';
  END IF;
  -- What this turn's calls have used of its frozen credits: a known receipt at its nominal cost, a call in flight or of unknown cost
  -- at its true bound. It can pass the frozen credits (a cost above its estimate): that part is paid at the close from the balance,
  -- or by the overdraft.
  SELECT coalesce(sum(CASE WHEN status = 'ok' THEN ceil(q * nominal_usd * multiplier)
                           WHEN status IN ('dispatched','identified','unknown') THEN ceil(q * upper_usd * multiplier)
                           ELSE 0 END), 0) INTO used
  FROM turn_calls WHERE turn_id = p_turn_id AND call_kind <> 'decision' AND superseded_at IS NULL;
  rem := t.reserved_credits - used;
  u_fast := (t.policy->'stopLoss'->>'uFastUsd')::numeric;
  IF model_call THEN
    unit := q * p_multiplier;
    -- One transaction's stop-loss share is at most U_fast: a call whose input and least output already pass it is never sent.
    IF p_in_bound_usd + p_min_output * p_out_usd > u_fast
      OR (NOT p_cuttable AND p_in_bound_usd + p_output_limit * p_out_usd > u_fast) THEN
      RAISE EXCEPTION 'TURN_CALL_TOO_LARGE' USING ERRCODE='P0001';
    END IF;
    full_need := ceil(unit * (p_in_est_usd + p_output_limit * p_out_usd));
    IF rem >= full_need THEN
      granted := p_output_limit;
    ELSE
      -- The balance is read only under the account lock taken above (two sessions of one account never size T on the same balance).
      IF NOT held THEN RAISE EXCEPTION 'TURN_HOLD_RETRY' USING ERRCODE='40001'; END IF;
      avail := greatest(public.credit_available(p_actor_id), 0);
      need := CASE WHEN p_cuttable THEN ceil(unit * (p_in_est_usd + p_min_output * p_out_usd)) ELSE full_need END;
      short := rem + avail < need;
      IF NOT short THEN
        granted := CASE WHEN p_cuttable THEN least(p_output_limit::numeric,
            floor(((rem + avail + (t.policy->>'overdraftCredits')::int)::numeric / unit - p_in_est_usd) / p_out_usd))::integer
          ELSE p_output_limit END;
      END IF;
    END IF;
    IF NOT short THEN
      -- U_fast caps T as the use's limit does: an answer stopped there was not stopped by the balance (balanceLimited).
      cap := least(p_output_limit::numeric, floor((u_fast - p_in_bound_usd) / p_out_usd))::integer;
      granted := least(granted, cap);
      v_upper := ceil((p_in_bound_usd + granted * p_out_usd) * 1000000000000) / 1000000000000;
      step := least(ceil(unit * (p_in_est_usd + granted * p_out_usd))::integer - rem, avail);
    END IF;
  ELSIF p_call_kind = 'tool' AND p_paid THEN
    -- A paid tool is bought whole: its bound comes from the credits left and the balance, never the overdraft. The open reserves
    -- nothing for it (uTurnUsd), so one transaction's stop-loss share is checked here, as for a model call.
    IF p_upper_usd > u_fast THEN RAISE EXCEPTION 'TURN_CALL_TOO_LARGE' USING ERRCODE='P0001'; END IF;
    v_upper := p_upper_usd;
    need := ceil(q * p_upper_usd * p_multiplier);
    IF rem < need THEN
      IF NOT held THEN RAISE EXCEPTION 'TURN_HOLD_RETRY' USING ERRCODE='40001'; END IF;
      avail := greatest(public.credit_available(p_actor_id), 0);
      short := rem + avail < need;
      step := need - rem;
    END IF;
  ELSE
    -- The positioning check (never the user's, Owner 10-12) and a free tool: nothing to freeze.
    v_upper := p_upper_usd;
  END IF;
  IF short THEN
    -- Nothing of this turn's to pay for yet: the turn has not started, so it is refused and refunded (Owner 12-08: "余额不足，请充值后
    -- 继续", no charge). Otherwise it waits for credits between two steps, as before (V2-8, 24-hour refund).
    IF coalesce((t.policy->>'carriedCredits')::int, 0) = 0 AND NOT EXISTS (SELECT 1 FROM turn_calls WHERE turn_id = p_turn_id
        AND call_kind <> 'decision' AND superseded_at IS NULL AND status NOT IN ('not_sent','rejected','no_charge_402')) THEN
      RAISE EXCEPTION 'TURN_INSUFFICIENT_CREDITS' USING ERRCODE='P0001';
    END IF;
    UPDATE turns SET state = 'paused', pause_reason = 'waiting_credits', updated_at = now() WHERE actor_id = p_actor_id AND id = p_turn_id;
    RETURN jsonb_build_object('state', 'paused', 'paused', true) || turn_tombstones(p_actor_id, t.session_id, t.policy);
  END IF;
  IF step > 0 THEN
    SELECT pre_deduct_id INTO hold FROM public.atomic_pre_deduct(p_actor_id, step, 'AI turn freeze top-up',
      md5('turn-top-up:'||p_actor_id||':'||p_turn_id||':'||p_seq)::uuid);
    UPDATE turns SET reserved_credits = reserved_credits + step,
        policy = jsonb_set(policy, '{topUps}', coalesce(policy->'topUps', '[]'::jsonb) || jsonb_build_object('holdId', hold, 'credits', step))
      WHERE actor_id = p_actor_id AND id = p_turn_id RETURNING * INTO t;
  END IF;
  -- The stop-loss (2.5.1): every call's true bound is reserved before it is sent, as in the old shape; only the size changed (the
  -- exact request, not the model's limits). Own bucket first, then the day's sum, then the check of turn_open; turn then bucket.
  IF v_upper > 0 THEN
    SELECT coalesce(sum(CASE WHEN status = 'ok' THEN turn_call_spent_usd(call_kind, nominal_usd, actual_usd)
                             WHEN status = 'unusable' THEN coalesce(actual_usd, 0)
                             WHEN status IN ('dispatched','identified','unknown') THEN upper_usd ELSE 0 END), 0) INTO spent
    FROM turn_calls WHERE turn_id = p_turn_id;
    IF t.reserved_usd - spent < v_upper THEN
      usd_step := v_upper - (t.reserved_usd - spent);
      UPDATE daily_spend SET reserved_usd = reserved_usd + usd_step
        WHERE day = (t.policy->>'day')::date AND bucket = (t.policy->>'bucket')::smallint;
      SELECT sum(reserved_usd + spent_usd) INTO total FROM daily_spend WHERE day = (t.policy->>'day')::date;
      IF total + ((t.policy->'stopLoss'->>'p')::numeric - 1) * u_fast
          + (t.policy->'stopLoss'->>'uBigUsd')::numeric > (t.policy->'stopLoss'->>'limitUsd')::numeric THEN
        RAISE EXCEPTION 'STOP_LOSS_REACHED' USING ERRCODE='P0001';
      END IF;
      UPDATE turns SET reserved_usd = reserved_usd + usd_step WHERE actor_id = p_actor_id AND id = p_turn_id;
    END IF;
  END IF;
  INSERT INTO turn_calls (actor_id, turn_id, seq, call_kind, model_id, tool_name, request_hash, upper_usd, multiplier, granted_output)
    VALUES (p_actor_id, p_turn_id, p_seq, p_call_kind, p_model_id, p_tool_name, p_request_hash, v_upper, p_multiplier, granted);
  UPDATE turns SET updated_at = now() WHERE actor_id = p_actor_id AND id = p_turn_id;
  RETURN jsonb_build_object('state', 'running', 'status', 'dispatched', 'replay', false, 'upperUsd', v_upper)
    || CASE WHEN granted IS NULL THEN '{}'::jsonb ELSE jsonb_build_object('grantedOutput', granted,
      'balanceLimited', granted < cap) END
    || turn_tombstones(p_actor_id, t.session_id, t.policy);
END $function$;

-- turn_call_record(uuid,bigint,integer,text,numeric,numeric,jsonb,text,text,text)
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
  -- BILL-ACTUAL: a receipt of a running turn billed on its actual usage may take the balance (below), so the account is locked
  -- first, in turn_close's order (profile, session, turn). Every other receipt never touches the profile.
  SELECT * INTO t FROM turns WHERE actor_id = p_actor_id AND id = p_turn_id;
  actual := t.policy->>'billing' = 'actual' AND t.state = 'running' AND p_status = 'ok';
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
      AND NOT (t.policy ? 'voice' AND (tomb->>'voiceSourceRevoked')::boolean) THEN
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
  IF actual AND fresh AND (t.state = 'running') THEN
    SELECT coalesce(sum(CASE WHEN status = 'ok' THEN ceil(q * nominal_usd * multiplier)
                             WHEN status IN ('dispatched','identified','unknown') THEN ceil(q * upper_usd * multiplier)
                             ELSE 0 END), 0) INTO owed
    FROM turn_calls WHERE turn_id = p_turn_id AND call_kind <> 'decision' AND superseded_at IS NULL;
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
  -- Only a turn that reserves more as it goes (policy.holdUsd: chat and mentor turns; BILL-ACTUAL: a turn billed on its actual
  -- usage, whose every call reserves its own true bound): turn_call_begin then tops up the reserve and checks the daily stop-loss
  -- before the retry is sent. A turn that reserved only its planned calls at the open (plan, report, ...) would send the retry's
  -- cost unreserved and unchecked, so its attempt ends unknown as before.
  IF NOT (t.policy ? 'holdUsd' OR t.policy->>'billing' = 'actual') THEN
    RETURN jsonb_build_object('superseded', false, 'reason', 'no_hold');
  END IF;
  SELECT count(*) INTO n FROM turn_calls WHERE turn_id = p_turn_id AND superseded_at IS NOT NULL;
  IF n >= 2 THEN RETURN jsonb_build_object('superseded', false, 'reason', 'limit'); END IF;
  -- The attempt is over: its cost is unknown until recovery looks it up (never presumed zero), and it is the platform's.
  UPDATE turn_calls SET status = 'unknown', cost_pending = true, superseded_at = clock_timestamp()
   WHERE turn_id = p_turn_id AND seq = p_seq;
  UPDATE turns SET updated_at = now() WHERE actor_id = p_actor_id AND id = p_turn_id;
  RETURN jsonb_build_object('superseded', true, 'replay', false);
END $function$;

-- turn_settle_holds(uuid,turns,integer)
CREATE OR REPLACE FUNCTION public.turn_settle_holds(p_actor_id uuid, t turns, p_charge integer)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE left_charge integer := p_charge; part integer; idx integer := 0; hold jsonb;
BEGIN
 -- The charge fills the first freeze, then each top-up in order: the same split every time, so a repeat settles the same parts.
 IF t.policy->>'holdId' IS NOT NULL THEN
  part := least(left_charge, (t.policy->>'heldCredits')::int);
  PERFORM public.turn_settle_credits(p_actor_id, (t.policy->>'holdId')::uuid, part, t.id, 0);
  left_charge := left_charge - part;
 END IF;
 FOR hold IN SELECT value FROM jsonb_array_elements(coalesce(t.policy->'topUps', '[]'::jsonb)) LOOP
  idx := idx + 1;
  part := least(left_charge, (hold->>'credits')::int);
  -- BILL-ACTUAL: a turn billed on its actual usage freezes nothing at the open, so its first call's freeze is its first freeze and
  -- settles under the turn's first spend row (turn:<id>:spend), where the credit records list the turn's searches.
  PERFORM public.turn_settle_credits(p_actor_id, (hold->>'holdId')::uuid, part, t.id,
    CASE WHEN idx = 1 AND t.policy->>'holdId' IS NULL AND t.policy->>'billing' = 'actual' THEN 0 ELSE idx END);
  left_charge := left_charge - part;
 END LOOP;
 IF left_charge > 0 THEN RAISE EXCEPTION 'TURN_SETTLE_INVALID' USING ERRCODE='22023'; END IF; -- D <= H, always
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
  -- What the paused turn would charge now (D = min(N, H), N over its known receipts plus what it carried itself; BILL-ACTUAL: N for a
  -- turn billed on its actual usage, whose continuation freezes it from the balance at its open and settles it). It is not
  -- charged there: it is carried into the turn that continues it and settled with it, once, by that turn's rule (a fixed
  -- price stays the fixed price; an expiry refunds the whole chain).
  SELECT least(ceil((prior.policy->>'q')::numeric * coalesce(sum(nominal_usd * multiplier)
           FILTER (WHERE status = 'ok' AND call_kind <> 'decision' AND superseded_at IS NULL AND seq < broke), 0))::integer
           + coalesce((prior.policy->>'carriedCredits')::int, 0),
         CASE WHEN prior.policy->>'billing' = 'actual' THEN NULL
           ELSE prior.reserved_credits + coalesce((prior.policy->>'carriedCredits')::int, 0) END)
    INTO carried
  FROM turn_calls WHERE turn_id = p_resume_of;
  RETURN carried;
END $function$;

-- turn_session_view(uuid,uuid,integer)
CREATE OR REPLACE FUNCTION public.turn_session_view(p_actor_id uuid, p_session_id uuid, p_after_seq integer DEFAULT 0)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE s runtime_sessions; a turns; l turns;
BEGIN
  -- A disabled or deleted account reads nothing, as every other read (bill2_actor) and turn_open refuse it.
  IF NOT EXISTS (SELECT 1 FROM profiles WHERE id = p_actor_id AND status = 'active' AND is_deleted::text = 'false') THEN
    RAISE EXCEPTION 'TURN_ACCOUNT_DENIED' USING ERRCODE='42501';
  END IF;
  SELECT * INTO s FROM runtime_sessions WHERE id = p_session_id AND actor_id = p_actor_id;
  IF s.id IS NULL THEN RAISE EXCEPTION 'TURN_SESSION_DENIED' USING ERRCODE='42501'; END IF;
  IF s.content_deleted_at IS NOT NULL OR s.erased_at IS NOT NULL THEN RAISE EXCEPTION 'TURN_SESSION_ERASED' USING ERRCODE='42501'; END IF;
  -- The conversation's whole scope is session_view_allowed, called first by Node (view.ts); a draft revoked since then is refused
  -- here, in the same snapshot as the messages.
  IF s.scope->>'kind' = 'positioning_draft' AND NOT (turn_mentor_draft_allowed(p_actor_id, (s.scope->>'draftId')::uuid)
      AND turn_mentor_source_live((s.scope->>'draftId')::uuid)) THEN
    RAISE EXCEPTION 'TURN_SESSION_DENIED' USING ERRCODE='42501';
  END IF;
  IF s.active_turn_id IS NOT NULL THEN SELECT * INTO a FROM turns WHERE actor_id = p_actor_id AND id = s.active_turn_id; END IF;
  SELECT * INTO l FROM turns WHERE session_id = p_session_id AND actor_id = p_actor_id AND state = 'closed'
    ORDER BY opened_at DESC LIMIT 1;
  RETURN jsonb_build_object(
    'activeTurn', CASE WHEN a.id IS NULL THEN NULL ELSE jsonb_build_object('turnId', a.id, 'kind', a.kind, 'state', a.state,
      'pauseReason', a.pause_reason, 'openedAt', a.opened_at, 'updatedAt', a.updated_at) END,
    'lastTurn', CASE WHEN l.id IS NULL THEN NULL ELSE jsonb_build_object('turnId', l.id, 'kind', l.kind, 'closeKind', l.close_kind,
      'failureCode', l.failure_code, 'settlement', l.settlement, 'chargedCredits', l.charged_credits, 'closedAt', l.closed_at) END,
    'messages', (SELECT coalesce(jsonb_agg(jsonb_build_object('seq', m.seq, 'role', m.role, 'turnId', m.turn_id, 'content', m.content,
          -- The page's handle of a topic reply (V2-10b): its turn's request id, what the topic draft and the adoption name.
          'requestId', (SELECT r.request_id FROM turns r WHERE r.actor_id = p_actor_id AND r.id = m.turn_id),
          -- A Skill reply of a work item (V2-10b C2): what the page offers to adopt.
          'workSkill', (SELECT r.policy ? 'workSkill' FROM turns r WHERE r.actor_id = p_actor_id AND r.id = m.turn_id),
          -- The request a resumed turn continues: what a video package is named by.
          'rootRequestId', opc_turn_root_request(p_actor_id, m.turn_id),
          -- The steps the reply showed while it was written (turn_chat_steps_apply, called by turn_close): only a tool kind, an end state, a Skill's public name
          -- and a count. Of the assistant's message only; NULL for a reply written before steps were kept.
          'steps', CASE WHEN m.role = 'assistant' THEN (SELECT r.steps FROM turns r WHERE r.actor_id = p_actor_id AND r.id = m.turn_id) END,
          -- BILL-ACTUAL: a reply cut where the balance ran out (turn_balance_cut), which the page offers to continue after a top-up
          -- (continueOf); of the assistant's message only.
          'balanceCut', CASE WHEN m.role = 'assistant' THEN coalesce((SELECT r.failure_code = 'turn_balance_cut' FROM turns r
            WHERE r.actor_id = p_actor_id AND r.id = m.turn_id), false) END)
        ORDER BY m.seq), '[]'::jsonb)
      FROM (SELECT seq, role, turn_id, content FROM session_messages
            WHERE session_id = p_session_id AND visible AND deleted_at IS NULL AND seq > greatest(coalesce(p_after_seq, 0), 0)
            ORDER BY seq LIMIT 50) m),
    -- The paid tool calls behind those replies, for the work rows a reload shows again (Owner 10-02): a reply's own turn and the
    -- paused turns it continued. What was asked is the tool call in the model receipt just before; a receipt that holds none
    -- gives null. Owner's key only; nothing is written.
    'calls', (WITH RECURSIVE shown AS (
        SELECT DISTINCT m.turn_id AS reply, m.turn_id AS id FROM (SELECT seq, turn_id FROM session_messages
            WHERE session_id = p_session_id AND visible AND deleted_at IS NULL AND seq > greatest(coalesce(p_after_seq, 0), 0)
            ORDER BY seq LIMIT 50) m
        UNION ALL
        SELECT x.reply, t.resume_of FROM shown x JOIN turns t ON t.actor_id = p_actor_id AND t.id = x.id WHERE t.resume_of IS NOT NULL)
      SELECT coalesce(jsonb_agg(jsonb_build_object('turnId', x.reply, 'seq', c.seq, 'toolName', c.tool_name, 'status', c.status,
          'usage', c.usage, 'q', t.policy->'q', 'multiplier', c.multiplier,
          -- The model call that asked: a benchmark lookup settles in several rows, so not always the row just before.
          -- Along the resume chain: a resumed turn's first real call may follow the model receipt of the turn it continued.
          'arguments', (WITH RECURSIVE up AS (SELECT t.id AS id, 0 AS depth, t.resume_of AS previous
              UNION ALL SELECT p.id, u.depth + 1, p.resume_of FROM up u JOIN turns p ON p.actor_id = p_actor_id AND p.id = u.previous)
            SELECT r.body::jsonb #>> '{choices,0,message,tool_calls,0,function,arguments}' FROM up u
              JOIN turn_calls m ON m.turn_id = u.id AND m.call_kind = 'model' AND (u.depth > 0 OR m.seq < c.seq)
              JOIN turn_call_raw r ON r.turn_id = m.turn_id AND r.seq = m.seq
              ORDER BY u.depth, m.seq DESC LIMIT 1)) ORDER BY t.id, c.seq), '[]'::jsonb)
      FROM shown x JOIN turns t ON t.actor_id = p_actor_id AND t.id = x.id AND t.session_id = p_session_id
      JOIN turn_calls c ON c.turn_id = t.id AND c.call_kind = 'tool' AND c.upper_usd > 0 AND c.status IN ('ok', 'unusable')));
END $function$;

DO $$
DECLARE f text;
BEGIN
  FOREACH f IN ARRAY ARRAY[
    'turn_call_begin(uuid,bigint,integer,text,uuid,text,boolean,text,numeric,numeric,numeric,numeric,numeric,integer,integer,boolean)'] LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION public.%s FROM PUBLIC, anon, authenticated, service_role', f);
  END LOOP;
  -- The new begin is a turn step (the service role's).
  GRANT EXECUTE ON FUNCTION public.turn_call_begin(uuid,bigint,integer,text,uuid,text,boolean,text,numeric,numeric,numeric,numeric,numeric,integer,integer,boolean) TO service_role;
END $$;

COMMIT;
