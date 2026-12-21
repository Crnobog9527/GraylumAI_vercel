-- 0556 BILL-ACTUAL start threshold (#2116 round 4, 2026-12-08): a call that may end short (a chat or mentor reply, cuttable) is let
-- through when the balance pays for its input estimate and a sentence or two of visible answer (Owner 12-08 "按读入成本 + 最少一两句
-- 输出判断"); what its reasoning setting may think first (minOutput beyond the 1024 visible tokens) is left to the turn's overdraft
-- (policy.overdraftCredits, at most 20 credits, Graylum's, already approved). Before, the whole minOutput (2048 for Sonnet low and
-- Opus medium: 1024 of it thinking) had to be in the balance, and the overdraft only sized T: a free chat needed 13 credits and
-- was charged 7, a content chat 25 and was charged 17.
--
--   need = max( ceil(u x (inEst + least(minOutput, 1024) x out)),  ceil(u x (inEst + minOutput x out)) - overdraftCredits )
--
-- With an overdraft of 0 this is the rule before. Whenever it passes, T (sized on credits left + balance + overdraft, unchanged)
-- is at least minOutput, so a call is never let through with no room for its thinking floor. Calls that cannot end short, tools,
-- the U_fast check and T are unchanged. 1024 is actualBound.ts MIN_VISIBLE_TOKENS.
--
-- Compatibility: the signature, grants, errors and returned shape are unchanged; the application sends the same arguments (its
-- input estimate is now priced at the billed prompt price, which this function does not see). Old and new code both run on it.
-- Repeatable: one whole CREATE OR REPLACE (copied from packages/db/functions/turn/turn_call_begin.sql, edited there, no text patch).
-- Recovery: re-apply the 16-argument turn_call_begin from packages/db/functions/turn/turn_call_begin.sql as of 0555. No data changes.

BEGIN;
SET LOCAL lock_timeout='5s';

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
      -- A reply that may end short needs its input estimate and a sentence or two of visible answer in the balance; the thinking
      -- its reasoning may spend first is left to the overdraft (0556), which T below is sized on.
      need := CASE WHEN p_cuttable THEN greatest(ceil(unit * (p_in_est_usd + least(p_min_output, 1024) * p_out_usd)),
          ceil(unit * (p_in_est_usd + p_min_output * p_out_usd)) - (t.policy->>'overdraftCredits')::int) ELSE full_need END;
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

COMMIT;
