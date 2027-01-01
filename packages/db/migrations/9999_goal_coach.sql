-- Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved.
-- Database first, compatible with existing clients. Safe to repeat. Disable the feature to roll back.
-- Keep the purpose checks until there are no live goal conversations.
BEGIN;
SET LOCAL lock_timeout='5s';

CREATE OR REPLACE FUNCTION public.goal_coach_session(p_actor_id uuid, p_request_id uuid, p_business_id uuid, p_view text, p_create boolean)
 RETURNS uuid
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE start_key uuid; generation bigint:=0; sid uuid; carrier uuid; previous uuid; primary_account uuid; source_id uuid;
BEGIN
 -- Same lock order as turn_open and archive. A request id only identifies one attempt, not the discussion.
 PERFORM 1 FROM profiles WHERE id=p_actor_id AND status='active' AND is_deleted='false' FOR UPDATE;
 IF NOT FOUND OR p_view IS NULL OR p_view NOT IN ('all','youtube','instagram','tiktok','x')
   OR EXISTS (SELECT FROM account_erasure_requests WHERE profile_id=p_actor_id)
 THEN RAISE EXCEPTION 'TURN_SESSION_DENIED' USING ERRCODE='42501'; END IF;
 -- Entry checks the full positioning chain. Open/view recheck ownership and live rows within their existing read budget.
 SELECT current_source_version_id INTO source_id FROM opc_businesses
 WHERE actor_id=p_actor_id AND id=p_business_id AND archived_at IS NULL AND erased_at IS NULL;
 IF source_id IS NULL OR growth_position_source(p_actor_id,p_business_id,source_id) IS NOT TRUE
 THEN RAISE EXCEPTION 'TURN_SESSION_DENIED' USING ERRCODE='42501'; END IF;

 SELECT id,chat_account_id INTO sid,previous FROM runtime_sessions
 WHERE actor_id=p_actor_id AND start_payload?'goal' AND content_deleted_at IS NULL AND erased_at IS NULL
   AND start_payload->'goal'->>'businessId'=p_business_id::text AND start_payload->'goal'->>'view'=p_view FOR UPDATE;
 IF p_view='all' THEN
  SELECT (array_agg(account_project_id))[1] INTO primary_account FROM
   (SELECT DISTINCT ON (account_project_id) account_project_id,assignment FROM growth_account_profile_versions
    WHERE actor_id=p_actor_id AND business_id=p_business_id ORDER BY account_project_id,seq DESC) latest
   WHERE assignment='primary' HAVING count(*)=1;
 END IF;
 SELECT a.project_id INTO carrier FROM opc_accounts a JOIN artifact_projects p ON p.id=a.project_id AND p.actor_id=a.actor_id
 WHERE a.actor_id=p_actor_id AND a.business_id=p_business_id AND a.erased_at IS NULL AND p.erased_at IS NULL AND p.content_deleted_at IS NULL
   AND (p_view='all' OR a.platform=p_view)
 ORDER BY (a.project_id=primary_account) DESC,(p_view='all' AND a.project_id=previous) DESC,p.created_at,a.project_id LIMIT 1;
 IF carrier IS NULL OR (p_view<>'all' AND sid IS NOT NULL AND previous IS DISTINCT FROM carrier) THEN RAISE EXCEPTION 'TURN_SESSION_DENIED' USING ERRCODE='42501'; END IF;
 IF sid IS NULL THEN
  IF p_create IS NOT TRUE THEN RETURN NULL; END IF;
  IF p_request_id IS NULL THEN RAISE EXCEPTION 'RUNTIME_INVALID_START'; END IF;
  -- Reuse UNIQUE(actor_id,start_request_id). A new sessions index costs a lock on every chat.
  -- Both windows derive the same key. Skip tombstones (even after payload scrubbing) and unrelated starts.
  LOOP
   start_key:=md5('goal-coach:'||p_business_id::text||':'||p_view||':'||generation::text)::uuid;
   EXIT WHEN NOT EXISTS (SELECT FROM runtime_sessions WHERE actor_id=p_actor_id AND start_request_id=start_key);
   generation:=generation+1;
  END LOOP;
  sid:=(runtime_start(p_actor_id,start_key,jsonb_build_object('scope',jsonb_build_object('kind','positioning_draft'),
    'goalRequest',p_request_id,
    'goal',jsonb_build_object('businessId',p_business_id,'view',p_view)))->>'sessionId')::uuid;
 END IF;
 IF previous IS DISTINCT FROM carrier THEN
  UPDATE runtime_sessions SET chat_account_id=carrier WHERE actor_id=p_actor_id AND id=sid;
 END IF;
 RETURN sid;
END $function$;
REVOKE ALL ON FUNCTION public.goal_coach_session(uuid,uuid,uuid,text,boolean) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.goal_coach_session(uuid,uuid,uuid,text,boolean) TO service_role;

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
  goal_context jsonb; goal_sources jsonb;
  slot_no integer; cap integer; earmark integer;
  carried integer := 0; account_archived boolean;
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
      -- The overdraft a call's output may use beyond the balance, borne by Graylum: the admin setting billing_overdraft_credits,
      -- whole credits 0-100 (Owner 12-09), frozen by the application at the open.
      OR jsonb_typeof(p_policy->'overdraftCredits') IS DISTINCT FROM 'number'
      OR (p_policy->>'overdraftCredits')::numeric <> floor((p_policy->>'overdraftCredits')::numeric)
      OR (p_policy->>'overdraftCredits')::numeric NOT BETWEEN 0 AND 100))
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
    -- Goal coaches are never general chats. Scope comes from the saved session, also on replay.
    IF s.start_payload?'goal' OR p_policy?'goalCoach' THEN
      IF p_kind IS DISTINCT FROM 'chat' OR s.chat_account_id IS NULL OR NOT s.start_payload?'goal'
        OR NOT EXISTS (SELECT FROM bill2_drafts gd WHERE gd.actor_id=p_actor_id AND gd.id=(s.scope->>'draftId')::uuid AND NOT gd.revoked)
        OR s.start_payload->'goal' IS DISTINCT FROM p_policy->'goalCoach'
      THEN RAISE EXCEPTION 'TURN_SESSION_DENIED' USING ERRCODE='42501'; END IF;
      PERFORM 1 FROM opc_accounts ac JOIN opc_businesses b ON b.id=ac.business_id
        WHERE ac.project_id=s.chat_account_id AND ac.actor_id=p_actor_id AND b.actor_id=p_actor_id
          AND EXISTS (SELECT FROM artifact_projects cp WHERE cp.id=ac.project_id AND cp.actor_id=p_actor_id
            AND cp.erased_at IS NULL AND cp.content_deleted_at IS NULL)
          AND b.id=(s.start_payload#>>'{goal,businessId}')::uuid AND (s.start_payload#>>'{goal,view}' IN ('all',ac.platform))
          AND EXISTS (SELECT FROM artifact_versions v JOIN artifact_projects ap ON ap.id=v.project_id
             JOIN artifact_rounds ar ON ar.id=v.round_id AND ar.state='published'
             WHERE v.id=b.current_source_version_id AND v.erased_at IS NULL AND ap.actor_id=p_actor_id AND ap.erased_at IS NULL AND ap.content_deleted_at IS NULL
               AND EXISTS (SELECT FROM opc_drafts d JOIN bill2_drafts bd ON bd.id=d.draft_id
                  JOIN runtime_sessions src ON src.id=d.session_id AND src.actor_id=p_actor_id
                  WHERE d.project_id=ap.id AND d.actor_id=p_actor_id AND NOT bd.revoked
                    AND src.content_deleted_at IS NULL AND src.erased_at IS NULL))
          AND ac.erased_at IS NULL AND b.erased_at IS NULL AND b.archived_at IS NULL;
      IF NOT FOUND THEN RAISE EXCEPTION 'TURN_SESSION_DENIED' USING ERRCODE='42501'; END IF;
    END IF;
    -- Before both replay and fresh admission. Neither the browser workItem hint nor a previously valid stamp
    -- authorizes a revoked source. This adds no business lock and reads at most three source sessions.
    IF s.work_mapping_closed THEN RAISE EXCEPTION 'TURN_SESSION_DENIED' USING ERRCODE='42501'; END IF;
    IF s.scope?'audience' THEN
      IF coalesce(cardinality(s.work_basis_sessions),0) NOT BETWEEN 1 AND 3 OR s.work_material_stamp IS NULL
        -- Rebased conversations are simulation-only until the caller can isolate history by material.
        OR ((s.work_material_stamp->>'revision')::bigint>1 AND (p_kind IS DISTINCT FROM 'chat' OR p_resume_of IS NOT NULL
          OR p_policy?'continueOf' OR p_policy->'historyItems' IS DISTINCT FROM '0'::jsonb
          OR p_policy->>'simulation' IS DISTINCT FROM CASE WHEN s.scope->>'audience'='target' THEN 'platform-script-v1' ELSE 'shared-script-v1' END))
        OR (p_kind='chat' AND NOT p_policy?'continueOf' AND p_policy->'workMaterial' IS DISTINCT FROM s.work_material_stamp)
        OR (SELECT count(*) FROM runtime_sessions basis WHERE basis.actor_id=p_actor_id AND basis.id=ANY(s.work_basis_sessions)
          AND basis.content_deleted_at IS NULL AND basis.erased_at IS NULL)<>cardinality(s.work_basis_sessions)
      THEN RAISE EXCEPTION 'TURN_SESSION_DENIED' USING ERRCODE='42501'; END IF;
    END IF;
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
    -- Account chats retain their ordinary billing scope. The profile lock serializes admission
    -- with opc_business_archive. Guard every new turn (including resume) before any reserve.
    IF s.chat_account_id IS NOT NULL AND NOT s.start_payload?'goal' THEN
      SELECT b.archived_at IS NOT NULL INTO account_archived
        FROM opc_accounts ac JOIN opc_businesses b ON b.id=ac.business_id
        WHERE ac.project_id=s.chat_account_id AND ac.actor_id=p_actor_id AND b.actor_id=p_actor_id
          AND ac.erased_at IS NULL AND b.erased_at IS NULL;
      IF NOT FOUND THEN RAISE EXCEPTION 'TURN_SESSION_DENIED' USING ERRCODE='42501'; END IF;
      IF account_archived THEN RAISE EXCEPTION 'OPC_BUSINESS_ARCHIVED'; END IF;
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
    IF p_kind = 'report' AND p_policy->'reportV2' = 'true'::jsonb THEN
      IF prof.membership_level = 'free' THEN
        cap := public.free_report_cap();
        -- Claim one numbered slot. A rollback releases it, no global counter or advisory lock.
        SELECT count(*)+1 INTO slot_no FROM public.report_reservations WHERE gift_day=public.signup_gift_day();
        IF slot_no>cap THEN RAISE EXCEPTION 'REPORT_DAILY_LIMIT'; END IF;
        LOOP
          SELECT i INTO slot_no FROM generate_series(1,cap) i
           WHERE (SELECT count(*) FROM public.report_reservations WHERE gift_day=public.signup_gift_day()) < cap AND NOT EXISTS (SELECT 1 FROM public.report_reservations f WHERE f.gift_day=public.signup_gift_day() AND f.slot=i)
           ORDER BY i LIMIT 1;
          IF slot_no IS NULL THEN RAISE EXCEPTION 'REPORT_DAILY_LIMIT'; END IF;
          INSERT INTO public.report_reservations(gift_day,slot,actor_id,request_id) VALUES(public.signup_gift_day(),slot_no,p_actor_id,p_request_id)
            ON CONFLICT(gift_day,slot) DO NOTHING;
          EXIT WHEN FOUND;
        END LOOP;
      END IF;
      DELETE FROM public.report_reservations WHERE request_id IS NULL AND actor_id=p_actor_id RETURNING credits INTO earmark;
    END IF;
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

    frozen := (p_policy - 'reportEarmark') || CASE WHEN earmark IS NULL THEN '{}'::jsonb ELSE jsonb_build_object('reportEarmark',earmark) END || jsonb_build_object('day', v_day, 'bucket', v_bucket, 'holdId', hold, 'heldCredits', h)
      || CASE WHEN carried > 0 THEN jsonb_build_object('carriedCredits', carried) ELSE '{}'::jsonb END;
    -- Keep platform history out of the global transcript. Only this new turn gets the text.
    -- Check both halves before taking the newest pairs from each live platform session.
    IF p_kind='chat' AND s.start_payload#>>'{goal,view}'='all' AND (p_policy->>'historyItems')::int>0 THEN
      SELECT jsonb_agg(jsonb_build_object('platform',ac.platform,'recent',pairs.items) ORDER BY ac.platform),
             jsonb_agg(gs.id ORDER BY gs.id)
      INTO goal_context, goal_sources
      FROM runtime_sessions gs
      JOIN opc_accounts ac ON ac.actor_id=p_actor_id AND ac.project_id=gs.chat_account_id AND ac.erased_at IS NULL
      JOIN artifact_projects cp ON cp.actor_id=p_actor_id AND cp.id=ac.project_id AND cp.erased_at IS NULL AND cp.content_deleted_at IS NULL
      CROSS JOIN LATERAL (
        SELECT jsonb_agg(x.item ORDER BY x.seq DESC) AS items FROM (
          SELECT q.seq,jsonb_build_object('at',r.created_at,
            'question',CASE WHEN length(q.content)>1024 THEN left(q.content,512)||'…'||right(q.content,511) ELSE q.content END,
            'answer',CASE WHEN length(r.content)>1024 THEN left(r.content,512)||'…'||right(r.content,511) ELSE r.content END,
            'excerpt',length(q.content)>1024 OR length(r.content)>1024 OR coalesce(h.failure_code IN ('turn_balance_cut','turn_reply_cut'),false)) AS item
          FROM session_messages q JOIN session_messages r ON r.session_id=gs.id AND r.turn_id=q.turn_id AND r.seq=q.seq+1
          JOIN turns h ON h.actor_id=p_actor_id AND h.id=q.turn_id AND h.session_id=gs.id
          WHERE q.session_id=gs.id AND q.role='user' AND r.role='assistant'
            AND q.visible AND r.visible AND q.deleted_at IS NULL AND r.deleted_at IS NULL
            AND btrim(q.content)<>'' AND btrim(r.content)<>''
            AND h.kind='chat' AND h.state='closed' AND h.delivered AND h.close_kind='completed'
            AND h.policy->'goalCoach'=gs.start_payload->'goal'
          ORDER BY q.seq DESC LIMIT least(12,(p_policy->>'historyItems')::int/2)
        ) x
      ) pairs
      WHERE gs.actor_id=p_actor_id AND gs.content_deleted_at IS NULL AND gs.erased_at IS NULL
        AND ac.business_id=(s.start_payload#>>'{goal,businessId}')::uuid
        AND ac.platform IN ('instagram','tiktok','youtube','x')
        AND gs.start_payload->'goal'=jsonb_build_object('businessId',ac.business_id,'view',ac.platform)
        -- Goal drafts are standalone. Strategy and positioning drafts always have an opc_drafts row.
        AND gs.scope->>'kind'='positioning_draft'
        AND EXISTS (SELECT FROM bill2_drafts gd WHERE gd.actor_id=p_actor_id AND gd.id=(gs.scope->>'draftId')::uuid AND NOT gd.revoked)
        AND NOT EXISTS (SELECT FROM opc_drafts od WHERE od.actor_id=p_actor_id AND od.draft_id=(gs.scope->>'draftId')::uuid)
        AND pairs.items IS NOT NULL;
      IF goal_sources IS NOT NULL THEN
        frozen:=frozen||jsonb_build_object('goalSources',goal_sources);
      END IF;
    END IF;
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
    'kindContext', CASE p_kind WHEN 'chat' THEN goal_context WHEN 'mentor' THEN public.turn_mentor_context(p_actor_id, p_session_id, p_policy->'mentor')
      WHEN 'plan' THEN public.turn_plan_context(p_actor_id, p_session_id, p_policy)
      WHEN 'voice' THEN public.turn_voice_context(p_actor_id, p_policy) END);
END $function$;

CREATE OR REPLACE FUNCTION public.turn_session_view(p_actor_id uuid, p_session_id uuid, p_after_seq integer DEFAULT 0)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE s runtime_sessions; a turns; l turns; backwards boolean;
BEGIN
  -- A disabled or deleted account reads nothing, as every other read (bill2_actor) and turn_open refuse it.
  IF NOT EXISTS (SELECT 1 FROM profiles WHERE id = p_actor_id AND status = 'active' AND is_deleted::text = 'false') THEN
    RAISE EXCEPTION 'TURN_ACCOUNT_DENIED' USING ERRCODE='42501';
  END IF;
  SELECT * INTO s FROM runtime_sessions WHERE id = p_session_id AND actor_id = p_actor_id;
  IF s.id IS NULL THEN RAISE EXCEPTION 'TURN_SESSION_DENIED' USING ERRCODE='42501'; END IF;
  IF s.content_deleted_at IS NOT NULL OR s.erased_at IS NOT NULL THEN RAISE EXCEPTION 'TURN_SESSION_ERASED' USING ERRCODE='42501'; END IF;
  IF s.start_payload?'goal' AND (EXISTS (SELECT FROM account_erasure_requests WHERE profile_id=p_actor_id)
    OR NOT EXISTS (SELECT FROM opc_accounts ac JOIN opc_businesses b ON b.id=ac.business_id
      WHERE ac.actor_id=p_actor_id AND ac.project_id=s.chat_account_id AND b.actor_id=p_actor_id
        AND EXISTS (SELECT FROM artifact_projects cp WHERE cp.id=ac.project_id AND cp.actor_id=p_actor_id
            AND cp.erased_at IS NULL AND cp.content_deleted_at IS NULL)
          AND b.id=(s.start_payload#>>'{goal,businessId}')::uuid AND (s.start_payload#>>'{goal,view}' IN ('all',ac.platform))
        AND ac.erased_at IS NULL AND b.erased_at IS NULL AND b.archived_at IS NULL
        AND EXISTS (SELECT FROM artifact_versions v JOIN artifact_projects ap ON ap.id=v.project_id
          JOIN artifact_rounds ar ON ar.id=v.round_id AND ar.state='published'
          WHERE v.id=b.current_source_version_id AND v.erased_at IS NULL AND ap.actor_id=p_actor_id AND ap.erased_at IS NULL AND ap.content_deleted_at IS NULL
            AND EXISTS (SELECT FROM opc_drafts d JOIN bill2_drafts bd ON bd.id=d.draft_id
                  JOIN runtime_sessions src ON src.id=d.session_id AND src.actor_id=p_actor_id
                  WHERE d.project_id=ap.id AND d.actor_id=p_actor_id AND NOT bd.revoked
                    AND src.content_deleted_at IS NULL AND src.erased_at IS NULL)) ))
  THEN RAISE EXCEPTION 'TURN_SESSION_DENIED' USING ERRCODE='42501'; END IF;
  -- The conversation's whole scope is session_view_allowed, called first by Node (view.ts); a draft revoked since then is refused
  -- here, in the same snapshot as the messages.
  IF s.scope->>'kind' = 'positioning_draft' AND NOT (turn_mentor_draft_allowed(p_actor_id, (s.scope->>'draftId')::uuid)
      AND turn_mentor_source_live((s.scope->>'draftId')::uuid)) THEN
    RAISE EXCEPTION 'TURN_SESSION_DENIED' USING ERRCODE='42501';
  END IF;
  IF s.active_turn_id IS NOT NULL THEN SELECT * INTO a FROM turns WHERE actor_id = p_actor_id AND id = s.active_turn_id; END IF;
  SELECT * INTO l FROM turns WHERE session_id = p_session_id AND actor_id = p_actor_id AND state = 'closed'
    ORDER BY opened_at DESC LIMIT 1;
  -- Keep the existing three-argument RPC. Only goals use zero for latest and -N for strictly before N.
  -- Positive cursors still fetch changes since the last read. Both lists use the same visible window.
  backwards := s.start_payload?'goal' AND coalesce(p_after_seq,0)<=0;
  RETURN (WITH page AS (
    (SELECT seq, role, turn_id, content FROM session_messages
      WHERE NOT backwards AND session_id=p_session_id AND visible AND deleted_at IS NULL
        AND seq>greatest(coalesce(p_after_seq,0),0) ORDER BY seq LIMIT 50)
    UNION ALL
    (SELECT seq, role, turn_id, content FROM session_messages
      WHERE backwards AND session_id=p_session_id AND visible AND deleted_at IS NULL
        AND seq<coalesce(-nullif(p_after_seq,0)::bigint,2147483648) ORDER BY seq DESC LIMIT 50)
  )
  SELECT (CASE WHEN s.start_payload?'goal' THEN jsonb_build_object('goal',s.start_payload->'goal') ELSE '{}'::jsonb END)
   || jsonb_build_object(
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
      FROM page m),
    -- The paid tool calls behind those replies, for the work rows a reload shows again (Owner 10-02): a reply's own turn and the
    -- paused turns it continued. What was asked is the tool call in the model receipt just before; a receipt that holds none
    -- gives null. Owner's key only; nothing is written.
    'calls', (WITH RECURSIVE shown AS (
        SELECT DISTINCT m.turn_id AS reply, m.turn_id AS id FROM page m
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
      JOIN turn_calls c ON c.turn_id = t.id AND c.call_kind = 'tool' AND c.upper_usd > 0 AND c.status IN ('ok', 'unusable'))));
END $function$;

CREATE OR REPLACE FUNCTION public.posts_turn_read(p_actor_id uuid, p_session_id uuid, p_window_days integer, p_review boolean, p_benchmarks boolean)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE goal_platform text; work_brand uuid; since timestamptz; since_day date; today date := (clock_timestamp() AT TIME ZONE 'UTC')::date; data jsonb; review jsonb; brands jsonb;
BEGIN
 IF p_actor_id IS NULL OR p_session_id IS NULL OR p_window_days IS NULL OR p_window_days NOT BETWEEN 1 AND 90
   OR p_review IS NULL OR p_benchmarks IS NULL THEN
  RAISE EXCEPTION 'POSTS_TURN_READ_INVALID' USING ERRCODE='22023';
 END IF;
 IF NOT EXISTS (SELECT 1 FROM runtime_sessions s WHERE s.id = p_session_id AND s.actor_id = p_actor_id
     AND s.content_deleted_at IS NULL AND s.erased_at IS NULL)
   OR EXISTS (SELECT 1 FROM account_erasure_requests r WHERE r.profile_id = p_actor_id) THEN
  RETURN jsonb_build_object('kind', 'unavailable', 'reason', 'source_deleted');
 END IF;
 SELECT (s.start_payload#>>'{goal,businessId}')::uuid,nullif(s.start_payload#>>'{goal,view}','all')
 INTO work_brand,goal_platform FROM runtime_sessions s WHERE s.actor_id=p_actor_id AND s.id=p_session_id AND s.start_payload?'goal';
 IF FOUND AND NOT EXISTS (SELECT FROM opc_businesses b JOIN opc_accounts ac ON ac.business_id=b.id
    JOIN runtime_sessions rs ON rs.chat_account_id=ac.project_id AND rs.id=p_session_id AND rs.actor_id=p_actor_id
    JOIN artifact_projects cp ON cp.id=ac.project_id AND cp.actor_id=ac.actor_id AND cp.erased_at IS NULL AND cp.content_deleted_at IS NULL
    WHERE b.id=work_brand AND b.actor_id=p_actor_id AND b.archived_at IS NULL AND b.erased_at IS NULL
      AND ac.actor_id=p_actor_id AND ac.erased_at IS NULL AND (goal_platform IS NULL OR ac.platform=goal_platform)
      AND EXISTS (SELECT FROM artifact_versions v JOIN artifact_projects ap ON ap.id=v.project_id AND ap.actor_id=p_actor_id
       JOIN artifact_rounds ar ON ar.id=v.round_id AND ar.state='published'
       JOIN opc_drafts d ON d.project_id=ap.id AND d.actor_id=p_actor_id
       JOIN bill2_drafts bd ON bd.id=d.draft_id AND bd.actor_id=p_actor_id
       JOIN runtime_sessions src ON src.id=d.session_id AND src.actor_id=p_actor_id
       WHERE v.id=b.current_source_version_id AND v.erased_at IS NULL AND ap.erased_at IS NULL AND ap.content_deleted_at IS NULL
        AND NOT bd.revoked AND src.content_deleted_at IS NULL AND src.erased_at IS NULL))
 THEN RETURN jsonb_build_object('kind','unavailable','reason','source_deleted'); END IF;
 -- Resolve legacy, shared and platform work sessions again, including revoked positioning sources.
 IF EXISTS (SELECT FROM runtime_sessions s WHERE s.id=p_session_id AND s.actor_id=p_actor_id
   AND s.scope->>'kind'='work_item') THEN
  SELECT t.business_id INTO work_brand FROM library_turn_scope(p_actor_id,p_session_id) t
   WHERE t.mode IN ('legacy','shared','target');
  IF work_brand IS NULL THEN
   RETURN jsonb_build_object('kind','unavailable','reason','source_deleted');
  END IF;
 END IF;
 since := clock_timestamp() - make_interval(days => p_window_days);
 since_day := (since AT TIME ZONE 'UTC')::date;
 -- The shape of publish_monitor_data, every table by the owner.
 SELECT jsonb_build_object('windowDays', p_window_days,
  'connections', coalesce((SELECT jsonb_agg(jsonb_build_object('id', c.id, 'platform', c.platform, 'status', c.status,
    'lastSuccessAt', c.last_success_at, 'refreshDay', c.refresh_day, 'refreshState', c.refresh_state,
    'refreshError', c.refresh_error, 'autoTrack', c.consent_auto_track,
    'delayed', c.status = 'connected' AND c.consent_auto_track AND (c.last_success_at IS NULL
     OR c.last_success_at < clock_timestamp() - interval '2 days') AND (c.refresh_day IS NULL OR c.refresh_day < today - 1),
    'manualRefreshAt', c.manual_refresh_at) ORDER BY c.created_at, c.id)
   FROM social_connections c WHERE c.actor_id = p_actor_id AND c.role = 'own' AND (work_brand IS NULL OR c.business_id=work_brand) AND (goal_platform IS NULL OR c.platform=goal_platform)
    AND c.status NOT IN ('deleting', 'pending_selection')), '[]'::jsonb),
  'posts', coalesce((SELECT jsonb_agg(jsonb_build_object('id', p.id, 'connectionId', p.connection_id, 'source', p.source,
    'url', p.post_url, 'postedAt', p.posted_at, 'postedAtSource', p.posted_at_source, 'firstSeenAt', p.created_at,
    'titleExcerpt', p.title_excerpt, 'workItemId', p.work_item_id,
    'latest', (SELECT jsonb_build_object('capturedOn', s.captured_on, 'metrics', s.metrics, 'missingFields', to_jsonb(s.missing_fields),
      'breakdowns', s.breakdowns)
     FROM social_metric_snapshots s WHERE s.actor_id = p_actor_id AND s.post_id = p.id AND s.captured_on >= since_day
     ORDER BY s.captured_on DESC LIMIT 1)) ORDER BY coalesce(p.posted_at, p.created_at) DESC, p.id)
   FROM (SELECT q.* FROM social_posts q JOIN social_connections c ON c.id = q.connection_id AND c.actor_id = p_actor_id
    WHERE q.actor_id = p_actor_id AND NOT q.work_erased
     AND NOT EXISTS (SELECT FROM growth_publications gp WHERE gp.actor_id=p_actor_id AND gp.post_id=q.id AND gp.simulated)
     AND c.role = 'own' AND (work_brand IS NULL OR c.business_id=work_brand) AND (goal_platform IS NULL OR c.platform=goal_platform)
    AND c.status NOT IN ('deleting', 'pending_selection')
     AND coalesce(q.posted_at, q.created_at) >= since
    ORDER BY coalesce(q.posted_at, q.created_at) DESC, q.id LIMIT 500) p), '[]'::jsonb)) INTO data;
 -- Keep data and review compatible with strict clients during a database-first rollout.
 SELECT coalesce(jsonb_object_agg(c.id,jsonb_build_object('businessId',c.business_id,'name',
   (SELECT b.name FROM opc_businesses b WHERE b.actor_id=p_actor_id AND b.id=c.business_id
      AND b.erased_at IS NULL AND b.archived_at IS NULL))),'{}') INTO brands
 FROM social_connections c WHERE c.actor_id=p_actor_id AND (work_brand IS NULL OR c.business_id=work_brand) AND (goal_platform IS NULL OR c.platform=goal_platform)
  AND ((c.role='own' AND c.status NOT IN ('deleting','pending_selection'))
    OR (p_review AND p_benchmarks AND c.role='benchmark' AND c.status='connected' AND c.consent_read));
 IF NOT p_review THEN RETURN jsonb_build_object('kind', 'posts', 'brands', brands, 'data', data); END IF;
 -- The review's history in this one read: the 30 newest own posts, and the benchmark supplement of a plan that has it.
 WITH accounts AS (SELECT c.id, c.platform FROM social_connections c WHERE c.actor_id = p_actor_id AND c.role = 'benchmark' AND (work_brand IS NULL OR c.business_id=work_brand) AND (goal_platform IS NULL OR c.platform=goal_platform)
   AND c.status = 'connected' AND c.consent_read AND p_benchmarks),
 own AS (SELECT q.id FROM social_posts q JOIN social_connections c ON c.id = q.connection_id AND c.actor_id = p_actor_id
   WHERE q.actor_id = p_actor_id AND NOT q.work_erased
     AND NOT EXISTS (SELECT FROM growth_publications gp WHERE gp.actor_id=p_actor_id AND gp.post_id=q.id AND gp.simulated)
     AND c.role = 'own' AND (work_brand IS NULL OR c.business_id=work_brand) AND (goal_platform IS NULL OR c.platform=goal_platform)
    AND c.status NOT IN ('deleting', 'pending_selection')
    AND q.posted_at >= since AND q.posted_at <= clock_timestamp() ORDER BY q.posted_at DESC, q.id LIMIT 30),
 benchmark AS (SELECT q.* FROM social_posts q JOIN accounts c ON c.id = q.connection_id
   WHERE q.actor_id = p_actor_id AND NOT q.work_erased
     AND NOT EXISTS (SELECT FROM growth_publications gp WHERE gp.actor_id=p_actor_id AND gp.post_id=q.id AND gp.simulated)
     AND q.posted_at >= since AND q.posted_at <= clock_timestamp() ORDER BY q.posted_at DESC, q.id LIMIT 30)
 SELECT jsonb_build_object(
  'histories', coalesce((SELECT jsonb_agg(jsonb_build_object('postId', o.id, 'snapshots', coalesce((SELECT jsonb_agg(
    jsonb_build_object('capturedOn', s.captured_on, 'metrics', s.metrics, 'missingFields', to_jsonb(s.missing_fields), 'source', s.source)
    ORDER BY s.captured_on) FROM social_metric_snapshots s WHERE s.actor_id = p_actor_id AND s.post_id = o.id AND s.captured_on >= since_day), '[]')))
    FROM own o), '[]'),
  'connections', coalesce((SELECT jsonb_agg(jsonb_build_object('id', a.id, 'platform', a.platform)) FROM accounts a), '[]'),
  'posts', coalesce((SELECT jsonb_agg(jsonb_build_object('id', b.id, 'connectionId', b.connection_id, 'postedAt', b.posted_at,
    'source', b.source, 'titleExcerpt', b.title_excerpt)) FROM benchmark b), '[]'),
  'benchmarkHistories', coalesce((SELECT jsonb_agg(jsonb_build_object('postId', b.id, 'snapshots', coalesce((SELECT jsonb_agg(
    jsonb_build_object('capturedOn', s.captured_on, 'metrics', s.metrics, 'missingFields', to_jsonb(s.missing_fields), 'source', s.source)
    ORDER BY s.captured_on) FROM social_metric_snapshots s WHERE s.actor_id = p_actor_id AND s.post_id = b.id AND s.captured_on >= since_day), '[]')))
    FROM benchmark b), '[]'),
  'followers', coalesce((SELECT jsonb_agg(jsonb_build_object('connectionId', c.id, 'platform', c.platform, 'source', c.source,
    'current', (SELECT jsonb_build_object('date', s.captured_on, 'value', s.metrics->'followers') FROM social_metric_snapshots s
     WHERE s.actor_id = p_actor_id AND s.connection_id = c.id AND s.post_id IS NULL AND s.metrics ? 'followers'
      AND NOT ('followers' = ANY(s.missing_fields)) ORDER BY s.captured_on DESC LIMIT 1),
    'previous', (SELECT jsonb_build_object('date', s.captured_on, 'value', s.metrics->'followers') FROM social_metric_snapshots s
     WHERE s.actor_id = p_actor_id AND s.connection_id = c.id AND s.post_id IS NULL AND s.metrics ? 'followers'
      AND NOT ('followers' = ANY(s.missing_fields)) AND s.captured_on = today - 7 LIMIT 1),
    'note', CASE WHEN c.source = 'postforme' THEN '平台不提供' ELSE '未取到时不比较' END))
   FROM social_connections c WHERE c.actor_id = p_actor_id AND c.role = 'own' AND (work_brand IS NULL OR c.business_id=work_brand) AND (goal_platform IS NULL OR c.platform=goal_platform)
    AND c.status = 'connected'), '[]')) INTO review;
 RETURN jsonb_build_object('kind', 'posts', 'brands', brands, 'data', data, 'review', review);
END $function$;

CREATE OR REPLACE FUNCTION public.coach_pack_turn_read(p_actor_id uuid, p_session_id uuid, p_business_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE goal_platform text; work_brand uuid; since timestamptz := clock_timestamp() - make_interval(weeks => 52); brands jsonb; biz uuid := p_business_id;
BEGIN
 IF p_actor_id IS NULL OR p_session_id IS NULL THEN RAISE EXCEPTION 'COACH_PACK_TURN_READ_INVALID' USING ERRCODE='22023'; END IF;
 IF NOT EXISTS (SELECT 1 FROM runtime_sessions s WHERE s.id = p_session_id AND s.actor_id = p_actor_id
     AND s.content_deleted_at IS NULL AND s.erased_at IS NULL)
   OR EXISTS (SELECT 1 FROM account_erasure_requests r WHERE r.profile_id = p_actor_id) THEN
  RETURN jsonb_build_object('kind', 'unavailable', 'reason', 'source_deleted');
 END IF;
 SELECT (s.start_payload#>>'{goal,businessId}')::uuid,nullif(s.start_payload#>>'{goal,view}','all')
 INTO work_brand,goal_platform FROM runtime_sessions s WHERE s.actor_id=p_actor_id AND s.id=p_session_id AND s.start_payload?'goal';
 IF FOUND AND NOT EXISTS (SELECT FROM opc_businesses b JOIN opc_accounts ac ON ac.business_id=b.id
    JOIN runtime_sessions rs ON rs.chat_account_id=ac.project_id AND rs.id=p_session_id AND rs.actor_id=p_actor_id
    JOIN artifact_projects cp ON cp.id=ac.project_id AND cp.actor_id=ac.actor_id AND cp.erased_at IS NULL AND cp.content_deleted_at IS NULL
    WHERE b.id=work_brand AND b.actor_id=p_actor_id AND b.archived_at IS NULL AND b.erased_at IS NULL
      AND ac.actor_id=p_actor_id AND ac.erased_at IS NULL AND (goal_platform IS NULL OR ac.platform=goal_platform)
      AND EXISTS (SELECT FROM artifact_versions v JOIN artifact_projects ap ON ap.id=v.project_id AND ap.actor_id=p_actor_id
       JOIN artifact_rounds ar ON ar.id=v.round_id AND ar.state='published'
       JOIN opc_drafts d ON d.project_id=ap.id AND d.actor_id=p_actor_id
       JOIN bill2_drafts bd ON bd.id=d.draft_id AND bd.actor_id=p_actor_id
       JOIN runtime_sessions src ON src.id=d.session_id AND src.actor_id=p_actor_id
       WHERE v.id=b.current_source_version_id AND v.erased_at IS NULL AND ap.erased_at IS NULL AND ap.content_deleted_at IS NULL
        AND NOT bd.revoked AND src.content_deleted_at IS NULL AND src.erased_at IS NULL))
 THEN RETURN jsonb_build_object('kind','unavailable','reason','source_deleted'); END IF;
 -- Resolve legacy, shared and platform work sessions again, including revoked positioning sources.
 IF EXISTS (SELECT FROM runtime_sessions s WHERE s.id=p_session_id AND s.actor_id=p_actor_id
   AND s.scope->>'kind'='work_item') THEN
  SELECT t.business_id INTO work_brand FROM library_turn_scope(p_actor_id,p_session_id) t
   WHERE t.mode IN ('legacy','shared','target');
  IF work_brand IS NULL THEN
   RETURN jsonb_build_object('kind','unavailable','reason','source_deleted');
  END IF;
 END IF;
 IF work_brand IS NOT NULL THEN
  IF biz IS NOT NULL AND biz<>work_brand THEN
   RETURN jsonb_build_object('kind','unavailable','reason','brand_not_found');
  END IF;
  biz:=work_brand;
 END IF;
 -- The brands a review can cover: the scheduled coach's (an own connection, the brand neither erased nor archived).
 IF biz IS NULL THEN
  SELECT coalesce(jsonb_agg(jsonb_build_object('id', x.id, 'name', x.name) ORDER BY x.id), '[]') INTO brands FROM (
   SELECT DISTINCT b.id, b.name FROM opc_businesses b JOIN social_connections c ON c.business_id = b.id AND c.actor_id = p_actor_id
    AND (goal_platform IS NULL OR c.platform=goal_platform) AND c.role = 'own' AND c.status IN ('connected', 'reauth_required', 'quarantined')
   WHERE b.actor_id = p_actor_id AND b.erased_at IS NULL AND b.archived_at IS NULL ORDER BY b.id LIMIT 20) x;
  IF jsonb_array_length(brands) = 0 THEN RETURN jsonb_build_object('kind', 'coach_review', 'status', 'no_brand'); END IF;
  IF jsonb_array_length(brands) > 1 THEN RETURN jsonb_build_object('kind', 'coach_brands', 'brands', brands); END IF;
  biz := (brands->0->>'id')::uuid;
 -- A named brand is checked on its own, so one beyond the listed twenty can still be read.
 ELSIF NOT EXISTS (SELECT 1 FROM opc_businesses b JOIN social_connections c ON c.business_id = b.id AND c.actor_id = p_actor_id
    AND (goal_platform IS NULL OR c.platform=goal_platform) AND c.role = 'own' AND c.status IN ('connected', 'reauth_required', 'quarantined')
   WHERE b.id = biz AND b.actor_id = p_actor_id AND b.erased_at IS NULL AND b.archived_at IS NULL) THEN
  RETURN jsonb_build_object('kind', 'unavailable', 'reason', 'brand_not_found');
 END IF;
 -- The rows of publish_monitor_review_pack_rows(actor, brand, 52), each table by the owner.
 RETURN jsonb_build_object('kind', 'coach_rows', 'businessId', biz,
  'businessName', (SELECT b.name FROM opc_businesses b WHERE b.actor_id=p_actor_id AND b.id=biz),
  'rows', jsonb_build_object(
  'profile', (SELECT jsonb_build_object('strategyVersionId', p.strategy_version_id, 'pillars', p.pillars,
    'pillarsSource', p.pillars_source, 'pillarMixTarget', p.pillar_mix_target, 'strategyCheckedAt', p.strategy_checked_at)
   FROM social_coach_profiles p WHERE p.actor_id = p_actor_id AND p.business_id = biz),
  'strategy', (SELECT jsonb_object_agg(k, d->k) FROM social_coach_profiles p JOIN artifact_versions v ON v.id = p.strategy_version_id
    CROSS JOIN LATERAL (SELECT opc_strategy_data(v.id)->'data' d) x
    CROSS JOIN unnest(ARRAY['summary','goal','positioning','audience','accountKit','content','roadmap','funnel']) k
   WHERE p.actor_id = p_actor_id AND p.business_id = biz AND x.d ? k),
  'accounts', coalesce((SELECT jsonb_agg(jsonb_build_object('projectId', o.project_id, 'platform', o.platform, 'stage', o.stage)
    ORDER BY o.platform) FROM opc_accounts o WHERE o.actor_id = p_actor_id AND o.business_id = biz AND o.erased_at IS NULL AND (goal_platform IS NULL OR o.platform=goal_platform)), '[]'),
  'followers', coalesce((SELECT jsonb_agg(jsonb_build_object('connectionId', c.id, 'platform', c.platform, 'source', c.source,
    'points', (SELECT coalesce(jsonb_agg(jsonb_build_object('date', s.captured_on, 'value', s.metrics->'followers') ORDER BY s.captured_on), '[]')
     FROM social_metric_snapshots s WHERE s.actor_id = p_actor_id AND s.connection_id = c.id AND s.post_id IS NULL
      AND s.metrics ? 'followers' AND NOT ('followers' = ANY(s.missing_fields)))) ORDER BY c.platform)
   FROM social_connections c WHERE c.actor_id = p_actor_id AND c.business_id = biz AND (goal_platform IS NULL OR c.platform=goal_platform) AND c.role = 'own'
    AND c.status IN ('connected', 'reauth_required', 'quarantined')), '[]'),
  'facts', coalesce((SELECT jsonb_agg(jsonb_build_object('postId', f.post_id, 'platform', f.platform, 'postedAt', f.posted_at,
    'source', sp.source, 'title', sp.title_excerpt, 'url', sp.post_url, 'pillarKey', f.pillar_key, 'pillarSource', f.pillar_source, 'formatTags', f.format_tags,
    'basis', f.settled_basis, 'day7', f.day7, 'day7On', f.day7_on, 'day30', f.day30, 'day30On', f.day30_on,
    'importCumulative', f.import_cumulative, 'importOn', f.import_on, 'missing', f.missing_fields) ORDER BY f.posted_at DESC)
   FROM (SELECT * FROM social_post_facts q WHERE q.actor_id = p_actor_id AND q.business_id = biz
    AND EXISTS (SELECT FROM social_posts p JOIN social_connections c ON c.id=p.connection_id AND c.actor_id=p_actor_id
     WHERE p.actor_id=p_actor_id AND p.id=q.post_id AND c.business_id=biz AND (goal_platform IS NULL OR c.platform=goal_platform) AND c.role='own' AND NOT p.work_erased
     AND NOT EXISTS (SELECT FROM growth_publications gp WHERE gp.actor_id=p_actor_id AND gp.post_id=p.id AND gp.simulated))
    AND q.posted_at >= since
    ORDER BY q.posted_at DESC LIMIT 1500) f JOIN social_posts sp ON sp.id = f.post_id AND sp.actor_id = p_actor_id), '[]'),
  'recent', coalesce((SELECT jsonb_agg(jsonb_build_object('postId', sp.id, 'platform', c.platform, 'postedAt', sp.posted_at,
    'title', sp.title_excerpt,
    'pillarKey', (SELECT f.pillar_key FROM social_post_facts f WHERE f.actor_id = p_actor_id AND f.post_id = sp.id))
    ORDER BY sp.posted_at DESC)
   FROM social_posts sp JOIN social_connections c ON c.id = sp.connection_id AND c.actor_id = p_actor_id AND (goal_platform IS NULL OR c.platform=goal_platform) AND c.role = 'own'
    AND c.business_id = biz
   -- pack_rows' LEFT JOIN, spelled as subselects (an outer join's ON does not hold the owner key for the free-read scan).
   WHERE sp.actor_id = p_actor_id AND NOT sp.work_erased
     AND NOT EXISTS (SELECT FROM growth_publications gp WHERE gp.actor_id=p_actor_id AND gp.post_id=sp.id AND gp.simulated)
    AND sp.posted_at >= clock_timestamp() - interval '14 days'
    AND NOT EXISTS (SELECT 1 FROM social_post_facts f WHERE f.actor_id = p_actor_id AND f.post_id = sp.id
     AND (f.day7 IS NOT NULL OR f.import_cumulative IS NOT NULL))), '[]'),
  'experiments', coalesce((SELECT jsonb_agg(to_jsonb(e) - 'actor_id' - 'business_id' || jsonb_build_object(
    'erasedMatch',e.status IN ('proposed','running','extended') AND EXISTS (
     SELECT FROM social_post_facts f JOIN social_posts p ON p.id=f.post_id AND p.actor_id=p_actor_id
      JOIN social_connections c ON c.id=p.connection_id AND c.actor_id=p_actor_id AND (goal_platform IS NULL OR c.platform=goal_platform) AND c.role='own' AND c.business_id=biz
     WHERE f.actor_id=p_actor_id AND f.business_id=biz AND p.work_erased
      AND NOT EXISTS (SELECT FROM growth_publications gp WHERE gp.actor_id=p_actor_id AND gp.post_id=p.id AND gp.simulated)
      AND f.posted_at >= (e.period_start::timestamp AT TIME ZONE 'UTC')
      AND f.posted_at < ((e.period_end+1)::timestamp AT TIME ZONE 'UTC')
      AND f.pillar_key=e.match->>'pillar_key'
      AND (e.match->>'platform' IS NULL OR f.platform=e.match->>'platform')
      AND to_jsonb(f.format_tags) @> coalesce(e.match->'format_tags','[]'::jsonb))) ORDER BY e.created_at DESC)
   FROM (SELECT * FROM social_review_experiments q WHERE q.actor_id = p_actor_id AND q.business_id = biz
    AND (goal_platform IS NULL OR q.match->>'platform'=goal_platform)
    ORDER BY q.created_at DESC LIMIT 100) e), '[]'),
  'diagnostics', coalesce((SELECT jsonb_agg(jsonb_build_object('id', d.id, 'postId', d.post_id, 'platform', d.platform,
    'source', d.source, 'rates', d.rates, 'openingText', d.opening_text, 'videoSeconds', d.video_seconds, 'dropSecond', d.drop_second,
    'capturedOn', d.captured_on, 'reviewRunId', d.review_run_id) ORDER BY d.captured_on DESC)
   FROM (SELECT * FROM social_post_diagnostics q WHERE q.actor_id = p_actor_id AND q.business_id = biz
    AND EXISTS (SELECT FROM social_posts p JOIN social_connections c ON c.id=p.connection_id AND c.actor_id=p_actor_id
     WHERE p.actor_id=p_actor_id AND p.id=q.post_id AND c.business_id=biz AND (goal_platform IS NULL OR c.platform=goal_platform) AND c.role='own' AND NOT p.work_erased
     AND NOT EXISTS (SELECT FROM growth_publications gp WHERE gp.actor_id=p_actor_id AND gp.post_id=p.id AND gp.simulated))
    AND q.captured_on >= (since AT TIME ZONE 'UTC')::date ORDER BY q.captured_on DESC LIMIT 30) d), '[]')));
END $function$;

CREATE OR REPLACE FUNCTION public.workspace_turn_read(p_actor_id uuid, p_session_id uuid, p_query text, p_allowed uuid[])
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE goal_platform text; work_brand uuid; sc jsonb; scoped_source uuid; q text := coalesce(p_query, ''); entries jsonb; entry jsonb; body text; version_id uuid; item_id uuid; bench_session uuid;
  cap integer := 4000; produced jsonb; strategy jsonb; fit jsonb; profile jsonb;
BEGIN
 IF p_actor_id IS NULL OR p_session_id IS NULL OR octet_length(q) > 400 OR p_allowed IS NULL OR cardinality(p_allowed) > 200 THEN
  RAISE EXCEPTION 'WORKSPACE_TURN_READ_INVALID' USING ERRCODE='22023';
 END IF;
 -- Only the caller's own live conversation, and never while the account is being erased (the same checks as library_turn_read).
 IF NOT EXISTS (SELECT 1 FROM runtime_sessions s WHERE s.id = p_session_id AND s.actor_id = p_actor_id
     AND s.content_deleted_at IS NULL AND s.erased_at IS NULL)
   OR EXISTS (SELECT 1 FROM account_erasure_requests r WHERE r.profile_id = p_actor_id) THEN
  RETURN jsonb_build_object('kind', 'unavailable', 'reason', 'source_deleted');
 END IF;

 SELECT (s.start_payload#>>'{goal,businessId}')::uuid,nullif(s.start_payload#>>'{goal,view}','all')
 INTO work_brand,goal_platform FROM runtime_sessions s WHERE s.actor_id=p_actor_id AND s.id=p_session_id AND s.start_payload?'goal';
 IF FOUND AND NOT EXISTS (SELECT FROM opc_businesses b JOIN opc_accounts ac ON ac.business_id=b.id
    JOIN runtime_sessions rs ON rs.chat_account_id=ac.project_id AND rs.id=p_session_id AND rs.actor_id=p_actor_id
    JOIN artifact_projects cp ON cp.id=ac.project_id AND cp.actor_id=ac.actor_id AND cp.erased_at IS NULL AND cp.content_deleted_at IS NULL
    WHERE b.id=work_brand AND b.actor_id=p_actor_id AND b.archived_at IS NULL AND b.erased_at IS NULL
      AND ac.actor_id=p_actor_id AND ac.erased_at IS NULL AND (goal_platform IS NULL OR ac.platform=goal_platform)
      AND EXISTS (SELECT FROM artifact_versions v JOIN artifact_projects ap ON ap.id=v.project_id AND ap.actor_id=p_actor_id
       JOIN artifact_rounds ar ON ar.id=v.round_id AND ar.state='published'
       JOIN opc_drafts d ON d.project_id=ap.id AND d.actor_id=p_actor_id
       JOIN bill2_drafts bd ON bd.id=d.draft_id AND bd.actor_id=p_actor_id
       JOIN runtime_sessions src ON src.id=d.session_id AND src.actor_id=p_actor_id
       WHERE v.id=b.current_source_version_id AND v.erased_at IS NULL AND ap.erased_at IS NULL AND ap.content_deleted_at IS NULL
        AND NOT bd.revoked AND src.content_deleted_at IS NULL AND src.erased_at IS NULL))
 THEN RETURN jsonb_build_object('kind','unavailable','reason','source_deleted'); END IF;
 SELECT scope INTO sc FROM runtime_sessions WHERE id=p_session_id AND actor_id=p_actor_id;
 IF sc?'audience' THEN
  scoped_source:=growth_session_read_source(p_actor_id,p_session_id);
  IF scoped_source IS NULL OR (scoped_source=ANY(p_allowed)) IS NOT TRUE THEN
   RETURN jsonb_build_object('kind','unavailable','reason','source_deleted');
  END IF;
  p_allowed:=ARRAY[scoped_source];
 END IF;
 -- A revoked draft or an erased version is dropped at every read, not only at turn start: the list from turn_open can be minutes old.
 -- (The deeper chain, evidence and result-link tombstones, is the check before turn_open; the next turn sees any change there.)
 SELECT coalesce(array_agg(v.id), '{}') INTO p_allowed FROM artifact_versions v
  WHERE v.id = ANY(p_allowed) AND v.erased_at IS NULL
   AND NOT EXISTS (SELECT 1 FROM opc_drafts d JOIN bill2_drafts bd ON bd.id = d.draft_id AND bd.actor_id = p_actor_id
    WHERE d.actor_id = p_actor_id AND d.project_id = v.project_id AND bd.revoked);
 -- The same directory as runtime_workspace_source, over the versions the check before turn_open allowed.
 SELECT coalesce(jsonb_agg(x.entry ORDER BY x.rank, x.id), '[]') INTO entries FROM (
  SELECT 0 rank, b.id::text id, jsonb_build_object('id', b.id, 'kind', 'positioning', 'name', b.name, 'confirmedAt', v.created_at,
     'sourceVersionId', b.current_source_version_id)
   || CASE WHEN opc_strategy_data(b.current_source_version_id) IS NULL THEN '{}'::jsonb ELSE jsonb_build_object('strategyReport',
    jsonb_build_object('id', 'strategy_report:' || b.id, 'use', 'Finalized report strategy data with these confirmed fields: next steps, '
     || 'this week, 30-day plan and metrics, monetization, audience, benchmarks, assumptions.')) END entry
  FROM opc_businesses b JOIN artifact_versions v ON v.id = b.current_source_version_id
  WHERE b.actor_id = p_actor_id AND b.erased_at IS NULL AND b.current_source_version_id = ANY(p_allowed)
   AND (work_brand IS NULL OR b.id=work_brand)
  UNION ALL
  SELECT 1, s.session_id::text, jsonb_build_object('id', s.session_id, 'kind', 'benchmarks', 'name', b.name, 'sessionId', s.session_id,
    'accounts', s.accounts, 'qualified', s.qualified, 'fetchedAt', s.fetched_at, 'sourceVersionId', b.current_source_version_id,
    'use', 'Real public data of benchmark accounts fetched during positioning research; numbers come only from this table.')
  FROM opc_businesses b CROSS JOIN LATERAL (
   SELECT d.session_id, count(*)::int accounts, (count(*) FILTER (WHERE rb.qualified))::int qualified, max(rb.fetched_at) fetched_at
   FROM opc_draft_businesses db JOIN opc_drafts d ON d.draft_id = db.draft_id AND d.actor_id = p_actor_id
    AND d.project_id = (SELECT cv.project_id FROM artifact_versions cv WHERE cv.id = b.current_source_version_id)
   JOIN runtime_sessions rs ON rs.id = d.session_id AND rs.actor_id = p_actor_id AND rs.content_deleted_at IS NULL AND rs.erased_at IS NULL
   JOIN research_benchmarks rb ON rb.session_id = d.session_id AND rb.actor_id = p_actor_id
   WHERE db.business_id = b.id AND rb.turn_id IS NOT NULL AND (goal_platform IS NULL OR rb.platform=goal_platform)
   GROUP BY d.session_id ORDER BY max(rb.fetched_at) DESC, d.session_id LIMIT 1) s
  WHERE b.actor_id = p_actor_id AND b.erased_at IS NULL AND b.current_source_version_id = ANY(p_allowed)
   AND (work_brand IS NULL OR b.id=work_brand)
  UNION ALL
  SELECT 2, ac.project_id::text, jsonb_build_object('id', ac.project_id, 'kind', 'strategy', 'platform', ac.platform,
    'account', coalesce((SELECT u.display_name FROM opc_account_ui u WHERE u.actor_id = p_actor_id AND u.account_project_id = ac.project_id),
     ac.account_key), 'sourceVersionId', ac.source_version_id)
  FROM opc_accounts ac WHERE ac.actor_id = p_actor_id AND (work_brand IS NULL OR (ac.business_id=work_brand AND ac.erased_at IS NULL))
   AND (goal_platform IS NULL OR ac.platform=goal_platform) AND ac.source_version_id = ANY(p_allowed)
   AND (NOT (sc?'audience') OR ac.project_id::text=sc->>'accountProjectId')
  UNION ALL
  SELECT 2, i.work_item_id::text, jsonb_build_object('id', i.work_item_id, 'kind', 'topic', 'platform', ac.platform,
    'account', coalesce((SELECT u.display_name FROM opc_account_ui u WHERE u.actor_id = p_actor_id AND u.account_project_id = ac.project_id),
     ac.account_key), 'title', coalesce((SELECT e.title FROM opc_item_edits e WHERE e.work_item_id = i.work_item_id), p.work_title),
    'sourceVersionId', i.source_version_id)
  FROM opc_items i JOIN opc_accounts ac ON ac.project_id = i.account_project_id
  JOIN artifact_projects p ON p.id = i.work_item_id AND p.actor_id = p_actor_id
  WHERE ac.actor_id = p_actor_id AND (work_brand IS NULL OR (ac.business_id=work_brand AND ac.erased_at IS NULL))
   AND (goal_platform IS NULL OR ac.platform=goal_platform) AND i.source_version_id = ANY(p_allowed)
   AND NOT (sc?'audience')
  ORDER BY rank, id LIMIT 40
 ) x;
 IF q = '' THEN RETURN jsonb_build_object('kind', 'workspace_index', 'entries', entries); END IF;

 -- One read gives the confirmed fields and both strategy groups; over 48000 bytes whole strategy fields are dropped in the fixed order.
 IF q LIKE 'strategy\_report:%' THEN
  SELECT x INTO entry FROM jsonb_array_elements(entries) x WHERE x->>'kind' = 'positioning' AND x->'strategyReport'->>'id' = q;
  IF entry IS NULL THEN RETURN jsonb_build_object('kind', 'unavailable'); END IF;
  version_id := (entry->>'sourceVersionId')::uuid; strategy := opc_strategy_data(version_id);
  IF strategy IS NULL THEN RETURN jsonb_build_object('kind', 'unavailable'); END IF;
  profile := opc_profile(version_id);
  fit := report_strategy_fit(strategy->'data', report_strategy_fields(), greatest(0, 48000 - octet_length(coalesce(profile, 'null'::jsonb)::text)));
  RETURN jsonb_build_object('kind', 'workspace_source',
   'identity', (entry - 'strategyReport') || jsonb_build_object('id', q, 'kind', 'strategy_report', 'positioningId', entry->'id'),
   'body', jsonb_build_object('profile', profile, 'strategy', fit->'strategy', 'strategyTextEdited', strategy->'textEdited',
    'strategyDropped', fit->'dropped', 'use', opc_strategy_use()),
   'truncated', jsonb_array_length(fit->'dropped') > 0);
 END IF;

 SELECT x INTO entry FROM jsonb_array_elements(entries) x WHERE x->>'id' = q;
 IF entry IS NULL THEN RETURN jsonb_build_object('kind', 'unavailable'); END IF;
 version_id := (entry->>'sourceVersionId')::uuid;
 IF entry->>'kind' IN ('strategy', 'positioning') THEN body := opc_profile(version_id)::text;
 ELSIF entry->>'kind' = 'benchmarks' THEN
  bench_session := (entry->>'sessionId')::uuid;
  SELECT coalesce(jsonb_agg(jsonb_build_object('platform', b.platform, 'account', b.account, 'followers', b.followers,
    'medianViews', b.median_views, 'engagementRate', b.engagement_rate, 'postsPerWeek', b.posts_per_week,
    'lastPublishedAt', b.last_published_at, 'postsAnalyzed', b.posts_analyzed, 'category', b.category, 'qualified', b.qualified,
    'excluded', b.excluded, 'missing', to_jsonb(b.missing), 'fetchedAt', b.fetched_at)
    ORDER BY b.qualified DESC, b.followers DESC NULLS LAST, b.platform, b.account), '[]'::jsonb)::text INTO body
  FROM (SELECT rb.* FROM research_benchmarks rb
    WHERE rb.actor_id = p_actor_id AND rb.session_id = bench_session
      AND rb.turn_id IS NOT NULL AND (goal_platform IS NULL OR rb.platform=goal_platform)
    ORDER BY rb.qualified DESC, rb.followers DESC NULLS LAST, rb.platform, rb.account LIMIT 30) b;
  cap := 8000;
  entry := entry - 'accounts' - 'qualified' - 'fetchedAt';
 ELSE
  item_id := (entry->>'id')::uuid;
  SELECT coalesce((SELECT e.brief FROM opc_item_edits e WHERE e.work_item_id = i.work_item_id), i.brief) INTO body
   FROM opc_items i JOIN opc_accounts ac ON ac.project_id = i.account_project_id
   WHERE i.work_item_id = item_id AND ac.actor_id = p_actor_id;
 END IF;
 RETURN jsonb_build_object('kind', 'workspace_source', 'identity', entry, 'body', left(body, cap), 'truncated', length(body) > cap);
END $function$;

CREATE OR REPLACE FUNCTION public.opc_chat_history(p_actor_id uuid, p_search text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE result jsonb; opened boolean;
BEGIN
 PERFORM bill2_actor(p_actor_id);
 opened:=runtime_check_memo_open();
 WITH owned AS MATERIALIZED (
  SELECT s.id,s.created_at,s.chat_account_id,s.chat_archived,s.chat_pinned,s.scope->>'kind' AS kind,
   t.draft_id,d.draft_id AS strategy_id,n.name
  FROM runtime_sessions s
  LEFT JOIN opc_topic_workspaces t ON t.session_id=s.id AND t.actor_id=p_actor_id AND t.erased_at IS NULL
  LEFT JOIN opc_drafts d ON d.session_id=s.id AND d.actor_id=p_actor_id
  LEFT JOIN runtime_session_names n ON n.session_id=s.id AND n.actor_id=p_actor_id
  WHERE s.actor_id=p_actor_id AND NOT s.start_payload?'goal' AND s.content_deleted_at IS NULL AND s.erased_at IS NULL
   AND (s.scope->>'kind' IN ('work_item','positioning_draft') OR (s.scope->>'kind'='positioning_topic' AND t.session_id IS NOT NULL))
   AND (p_search IS NOT NULL OR d.session_id IS NULL OR s.chat_archived)
   AND (s.chat_account_id IS NULL OR EXISTS(SELECT 1 FROM opc_accounts a
     WHERE a.actor_id=p_actor_id AND a.project_id=s.chat_account_id AND a.erased_at IS NULL))
   AND (NOT (s.scope?'audience') OR s.scope=growth_default_scope(p_actor_id,
     (s.scope->>'projectId')::uuid,(s.scope->>'workItemId')::uuid))
   AND bill2_scope_allowed(p_actor_id,s.scope)
   AND (d.draft_id IS NULL OR turn_mentor_source_live(d.draft_id))
 ), records AS (
  SELECT s.*,coalesce(greatest(c.last_at,m.last_at,r.last_at),s.created_at) AS activity,
   CASE WHEN s.kind='work_item' THEN 'work' WHEN s.strategy_id IS NOT NULL THEN 'strategy'
    WHEN s.draft_id IS NOT NULL THEN 'topic' ELSE 'free' END AS category,
   coalesce(s.name,CASE WHEN s.draft_id IS NULL AND s.kind='positioning_draft' AND s.strategy_id IS NULL THEN
    left(coalesce(nullif(trim(CASE WHEN c.first_at<m.first_at OR m.first_at IS NULL THEN c.question ELSE m.content END),''),'新对话'),80) END,'') AS title,
   coalesce(m.hit OR c.hit,false) AS hit
  FROM owned s
  CROSS JOIN LATERAL (
   SELECT min(created_at) AS first_at,max(created_at) AS last_at,
    (array_agg(left(question,256) ORDER BY created_at,id))[1] AS question,
    bool_or(CASE WHEN length(p_search)>0 THEN strpos(lower(question),lower(p_search))>0 END) AS hit
   FROM fusion_compares WHERE session_id=s.id AND actor_id=p_actor_id AND state<>'refused'
    AND NOT (state='admitting' AND created_at<=clock_timestamp()-interval '5 minutes')
  ) c
  CROSS JOIN LATERAL (
   SELECT min(created_at) FILTER(WHERE role='user') AS first_at,max(created_at) AS last_at,
    (SELECT left(first_msg.content,256) FROM session_messages first_msg
      WHERE first_msg.session_id=s.id AND first_msg.role='user' AND first_msg.visible AND first_msg.deleted_at IS NULL
      ORDER BY first_msg.seq LIMIT 1) AS content,
    bool_or(CASE WHEN length(p_search)>0 AND role IN ('user','assistant') THEN strpos(lower(content),lower(p_search))>0 END) AS hit
   FROM session_messages WHERE session_id=s.id AND visible AND deleted_at IS NULL
  ) m
  CROSS JOIN LATERAL (SELECT max(greatest(opened_at,closed_at)) AS last_at FROM turns
    WHERE session_id=s.id AND actor_id=p_actor_id) r
  WHERE s.draft_id IS NOT NULL OR s.strategy_id IS NOT NULL OR c.first_at IS NOT NULL OR m.first_at IS NOT NULL
   OR (s.kind='work_item' AND r.last_at IS NOT NULL)
 ), ranked AS (
  SELECT *,row_number() OVER (PARTITION BY category,chat_account_id,chat_archived ORDER BY chat_pinned DESC,activity DESC,id) AS pos
  FROM records
 )
 SELECT coalesce(jsonb_agg(jsonb_strip_nulls(jsonb_build_object(
   'sessionId',id,'title',title,'lastActivityAt',activity,'accountId',chat_account_id,
   'category',category,'archived',chat_archived,'pinned',chat_pinned,'hit',hit))
   ORDER BY chat_pinned DESC,activity DESC,id),'[]') INTO result FROM ranked
 WHERE p_search IS NOT NULL OR category<>'free' OR pos<=7;
 PERFORM runtime_check_memo_close(opened);
 RETURN result;
END $function$;

CREATE OR REPLACE FUNCTION public.opc_free_conversations(p_actor_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
-- 0232 conversation name; 0444 conversations of the turn path

DECLARE conversations jsonb;memo_opened boolean;
BEGIN
 -- DB-PERF PR-7b-B memo scope: identical permission sub-checks of this list are evaluated once (0367).
 memo_opened:=runtime_check_memo_open();
 PERFORM bill2_actor(p_actor_id);
 WITH ranked AS MATERIALIZED (
 SELECT s.id,s.scope,first_compare.id AS compare_id,first_compare.question AS compare_question,first_compare.created_at AS compare_at,
  first_msg.content AS message_text,first_msg.created_at AS message_at,activity.last_activity
 FROM runtime_sessions s
 -- FUSION-COMPARE first message: a conversation that so far holds only a compare
 LEFT JOIN LATERAL (
  SELECT c.id,c.question,c.created_at FROM fusion_compares c
  WHERE c.session_id=s.id AND c.actor_id=p_actor_id AND c.state<>'refused' AND NOT (c.state='admitting' AND c.created_at<=clock_timestamp()-interval '5 minutes')
  ORDER BY c.created_at,c.id LIMIT 1
 ) first_compare ON true
 -- CORE-PATH-V2: a conversation of the turn path has no execution; its first visible user message names it.
 LEFT JOIN LATERAL (
  SELECT m.content,m.created_at FROM session_messages m
  WHERE m.session_id=s.id AND m.role='user' AND m.visible AND m.deleted_at IS NULL
  ORDER BY m.seq LIMIT 1
 ) first_msg ON true
 CROSS JOIN LATERAL (
  SELECT greatest((SELECT max(c.created_at) FROM fusion_compares c
   WHERE c.session_id=s.id AND c.actor_id=p_actor_id AND c.state<>'refused' AND NOT (c.state='admitting' AND c.created_at<=clock_timestamp()-interval '5 minutes')),
   (SELECT max(greatest(t.opened_at,t.closed_at)) FROM turns t WHERE t.session_id=s.id AND t.actor_id=p_actor_id),
   (SELECT max(m.created_at) FROM session_messages m WHERE m.session_id=s.id AND m.visible AND m.deleted_at IS NULL)) AS last_activity
 ) activity
 WHERE s.actor_id=p_actor_id AND NOT s.start_payload?'goal' AND s.erased_at IS NULL AND s.content_deleted_at IS NULL
  AND s.scope->>'kind'='positioning_draft'
  AND NOT EXISTS (SELECT 1 FROM opc_drafts d WHERE d.session_id=s.id)
  AND NOT EXISTS (SELECT 1 FROM opc_topic_workspaces t WHERE t.session_id=s.id)
  AND (first_compare.id IS NOT NULL OR first_msg.created_at IS NOT NULL)
 ORDER BY activity.last_activity DESC,s.id
 ), recent AS MATERIALIZED (
 -- Check the ranked list until 100 allowed rows have been found. Empty sessions
 -- cannot contribute a result. A denied row never uses a place in the limit.
 SELECT * FROM ranked WHERE bill2_scope_allowed(p_actor_id,scope)
 ORDER BY last_activity DESC,id LIMIT 100
 )
 SELECT coalesce(jsonb_agg(jsonb_build_object(
  'sessionId',s.id,
  'title',coalesce((SELECT n.name FROM runtime_session_names n WHERE n.session_id=s.id AND n.actor_id=p_actor_id),
   CASE WHEN s.message_at IS NOT NULL AND (s.compare_at IS NULL OR s.message_at<=s.compare_at)
      THEN left(coalesce(nullif(btrim(s.message_text),''),'新对话'),80)
     WHEN s.compare_question IS NOT NULL THEN left(coalesce(nullif(btrim(s.compare_question),''),'新对话'),80) ELSE '对话记录' END),
  'lastActivityAt',s.last_activity
 ) ORDER BY s.last_activity DESC,s.id),'[]'::jsonb) INTO conversations
 FROM recent s;
 PERFORM runtime_check_memo_close(memo_opened);
 RETURN conversations;
END $function$;

CREATE OR REPLACE FUNCTION public.opc_chat_plan(a uuid, account_id uuid, draft uuid, source_id uuid, sid uuid, request uuid, prompt text)
 RETURNS uuid
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE d opc_drafts; v artifact_versions; r artifact_rounds; ap artifact_projects; s runtime_sessions;
 w opc_topic_workspaces; ac opc_accounts; mat jsonb; n bigint; brief text;
BEGIN
 PERFORM bill2_actor(a);
 IF request IS NULL OR coalesce(length(trim(prompt)),0) NOT BETWEEN 1 AND 8000 THEN RAISE EXCEPTION 'OPC_TOPIC_INPUT'; END IF;
 PERFORM opc_assert_business_writable(a,jsonb_build_object('projectId',account_id));
 PERFORM pg_advisory_xact_lock(hashtextextended(draft::text,113));
 SELECT * INTO ac FROM opc_accounts WHERE project_id=account_id AND actor_id=a AND erased_at IS NULL FOR SHARE;
 SELECT * INTO d FROM opc_drafts WHERE actor_id=a AND draft_id=draft;
 SELECT * INTO v FROM artifact_versions WHERE id=source_id AND project_id=d.project_id;
 SELECT * INTO ap FROM artifact_projects WHERE id=d.project_id AND actor_id=a FOR SHARE;
 SELECT * INTO r FROM artifact_rounds WHERE id=v.round_id AND project_id=ap.id;
 IF ac.project_id IS NULL OR d.draft_id IS NULL OR v.id IS NULL OR ap.id IS NULL OR r.id IS NULL
  OR ac.source_version_id IS DISTINCT FROM source_id OR (CASE WHEN EXISTS(SELECT FROM opc_businesses o WHERE o.id=ac.business_id AND o.strategy_version=1)
   THEN NOT EXISTS(SELECT FROM growth_strategy_bindings l WHERE l.account_project_id=account_id AND l.effective_version_id=source_id
    AND growth_position_valid(a,ac.business_id,account_id,l.id)) ELSE ap.current_version IS DISTINCT FROM v.version END)
  OR r.state<>'published' OR opc_draft_readonly(a,draft) OR NOT opc_source_allowed(a,source_id)
  OR NOT EXISTS(SELECT FROM opc_draft_businesses b WHERE b.draft_id=draft AND b.business_id=ac.business_id)
  OR EXISTS(SELECT FROM (SELECT * FROM opc_account_strategy_drafts WHERE ownership='revision') b WHERE b.account_project_id=account_id AND b.current AND b.draft_id<>draft)
  THEN RAISE EXCEPTION 'OPC_TOPIC_SOURCE_CHANGED'; END IF;
 IF jsonb_typeof(r.workflow->'planResources') IS DISTINCT FROM 'array' OR jsonb_array_length(r.workflow->'planResources')=0
  THEN RAISE EXCEPTION 'OPC_TOPIC_SKILL_MISSING'; END IF;
 IF sid IS NULL THEN sid:=(opc_account_chat_start(a,request,account_id)->>'sessionId')::uuid; END IF;
 SELECT * INTO s FROM runtime_sessions WHERE id=sid AND actor_id=a FOR UPDATE;
 IF s.id IS NULL OR s.start_payload?'goal' OR s.content_deleted_at IS NOT NULL OR s.erased_at IS NOT NULL OR s.scope->>'kind' IS DISTINCT FROM 'positioning_draft' OR s.scope?'workItemId'
  OR (s.chat_account_id IS NOT NULL AND s.chat_account_id<>account_id)
  OR EXISTS(SELECT FROM opc_drafts WHERE session_id=sid)
  OR NOT coalesce(bill2_scope_allowed(a,s.scope),false) THEN RAISE EXCEPTION 'OPC_DENIED'; END IF;
 SELECT * INTO w FROM opc_topic_workspaces WHERE session_id=sid;
 IF FOUND THEN
  IF w.actor_id=a AND w.draft_id=draft AND w.request_id=request AND w.source_version_id=source_id AND w.erased_at IS NULL
   AND EXISTS(SELECT FROM opc_topic_openings o WHERE o.session_id=sid AND o.input=prompt AND o.erased_at IS NULL)
   THEN RETURN sid; END IF;
  RAISE EXCEPTION 'OPC_REQUEST_CONFLICT';
 END IF;
 IF s.active_turn_id IS NOT NULL THEN RAISE EXCEPTION 'OPC_TOPIC_TURN_ACTIVE'; END IF;
 UPDATE runtime_sessions SET chat_account_id=account_id WHERE id=sid AND chat_account_id IS NULL;
 SELECT coalesce(max(revision),0) INTO n FROM runtime_scope_material WHERE session_id=sid;
 brief:='Plan for this account only: '||jsonb_build_object('platform',ac.platform,'account',ac.account_key)::text;
 mat:=runtime_material(a,sid,'save',request,n,jsonb_build_object('brief',brief,
    'material',opc_source_material(v.id,brief),'roundId',NULL));
 INSERT INTO opc_topic_workspaces(draft_id,actor_id,request_id,source_version_id,source_hash,module_id,skill_id,
  revision_id,package_hash,session_id,material_revision)
 VALUES(draft,a,request,v.id,coalesce(v.report_hash,''),ap.module_id,ap.skill_id,r.revision_id,r.package_hash,sid,(mat->>'revision')::bigint);
 INSERT INTO opc_topic_openings(session_id,draft_id,input) VALUES(sid,draft,prompt);
 RETURN sid;
END $function$;

CREATE OR REPLACE FUNCTION public.content_erasure_scope(a uuid, k text, target uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
-- R9 erasure preview

DECLARE sessions uuid[]:='{}'; executions uuid[]:='{}'; projects uuid[]:='{}'; versions uuid[]:='{}';
 content_ids uuid[]:='{}'; refs uuid[]:='{}'; turn_ids bigint[]:='{}';
 root_s runtime_sessions;root_p artifact_projects;root_c opc_content_versions;
 plan_deps uuid[]; deleted boolean:=false;more uuid[];n integer;preserved bigint;dependents jsonb;
BEGIN
 IF a IS NULL OR target IS NULL THEN RAISE EXCEPTION 'CONTENT_NOT_FOUND' USING ERRCODE='42501'; END IF;
 IF k='answer' THEN
  -- CORE-PATH-V2 V2-12 F: an answer was one old execution; none exists any more.
  RAISE EXCEPTION 'CONTENT_NOT_FOUND' USING ERRCODE='42501';
 ELSIF k='session' THEN
  SELECT * INTO root_s FROM runtime_sessions WHERE id=target AND actor_id=a;
  IF NOT FOUND THEN RAISE EXCEPTION 'CONTENT_NOT_FOUND' USING ERRCODE='42501'; END IF;
  sessions:=ARRAY[root_s.id];deleted:=root_s.content_deleted_at IS NOT NULL OR root_s.erased_at IS NOT NULL;
 ELSIF k='artifact' THEN
  SELECT * INTO root_p FROM artifact_projects WHERE id=target AND actor_id=a;
  IF NOT FOUND THEN RAISE EXCEPTION 'CONTENT_NOT_FOUND' USING ERRCODE='42501'; END IF;
  projects:=ARRAY[root_p.id];deleted:=root_p.content_deleted_at IS NOT NULL OR root_p.erased_at IS NOT NULL;
  -- Account-specific strategy drafts are private copies in separate projects.
  projects:=projects||ARRAY(SELECT d.project_id FROM opc_account_strategy_drafts b
   JOIN opc_drafts d ON d.draft_id=b.draft_id JOIN artifact_projects p ON p.id=d.project_id
   WHERE b.account_project_id=root_p.id AND b.actor_id=a AND d.actor_id=a AND p.actor_id=a
    AND (b.ownership='revision' OR (b.ownership='unresolved' AND EXISTS(
      SELECT FROM opc_accounts ac JOIN opc_businesses o ON o.id=ac.business_id AND o.actor_id=a
      JOIN opc_draft_businesses m ON m.draft_id=d.draft_id AND m.business_id=o.id
      JOIN artifact_versions v ON v.id=b.root_source_version_id AND v.project_id<>d.project_id
      JOIN opc_drafts origin ON origin.project_id=v.project_id AND origin.actor_id=a
      JOIN opc_draft_businesses om ON om.draft_id=origin.draft_id AND om.business_id=o.id
      WHERE ac.project_id=b.account_project_id AND ac.actor_id=a
       AND NOT EXISTS(SELECT FROM artifact_versions cv WHERE cv.project_id=d.project_id AND cv.id=o.current_source_version_id)
       AND EXISTS(SELECT FROM artifact_requests h WHERE h.project_id=d.project_id AND h.action='opc_account_inherit' AND h.erased_at IS NOT NULL)
       AND NOT EXISTS(SELECT FROM artifact_requests h WHERE h.project_id=d.project_id AND h.action='report_account' AND h.erased_at IS NULL AND h.response->>'destinationId' IS DISTINCT FROM b.account_project_id::text)
    ))));
  versions:=ARRAY(SELECT id FROM artifact_versions WHERE project_id=ANY(projects) ORDER BY id);
  sessions:=ARRAY(SELECT w.session_id FROM opc_topic_workspaces w WHERE w.actor_id=a AND w.source_version_id=ANY(versions));
  content_ids:=ARRAY(SELECT id FROM opc_content_versions WHERE actor_id=a AND work_item_id=ANY(projects) ORDER BY id);
 ELSIF k='content' THEN
  SELECT * INTO root_c FROM opc_content_versions WHERE id=target AND actor_id=a;
  IF NOT FOUND THEN RAISE EXCEPTION 'CONTENT_NOT_FOUND' USING ERRCODE='42501'; END IF;
  content_ids:=ARRAY(SELECT id FROM opc_content_versions WHERE actor_id=a AND work_item_id=root_c.work_item_id AND kind=root_c.kind);
  deleted:=NOT EXISTS(SELECT 1 FROM opc_content_versions WHERE id=ANY(content_ids) AND erased_at IS NULL);
 ELSE RAISE EXCEPTION 'CONTENT_TARGET_INVALID' USING ERRCODE='22023'; END IF;
 -- Include the exact sessions before discovering turns, raw responses and frozen materials.
 IF k='artifact' THEN
  -- Explicitly approved derivatives are tied to the selected account. Erase only their actual descendants.
  content_ids:=content_ids||ARRAY(
   WITH RECURSIVE linked(id) AS (
    SELECT c.id FROM opc_content_versions c JOIN growth_platform_versions v ON v.id=c.derived_platform_id
    JOIN growth_strategy_bindings l ON l.actor_id=a AND l.id=v.binding_id
    WHERE c.actor_id=a AND v.actor_id=a AND (v.account_project_id=ANY(projects) OR l.effective_version_id=ANY(versions)
     OR l.brand_version_id=ANY(versions) OR l.base_version_id=ANY(versions) OR l.root_version_id=ANY(versions))
    UNION SELECT c.id FROM opc_content_versions c WHERE c.actor_id=a AND c.shared_brand_id=ANY(versions)
    UNION
    SELECT c.id FROM opc_content_versions c JOIN linked ON linked.id=c.source_content_id
     WHERE c.actor_id=a AND c.shared_brand_id IS NOT NULL
   ) SELECT id FROM linked);
  sessions:=sessions||ARRAY(
   SELECT o.shared_session_id FROM growth_work_origins o JOIN growth_strategy_bindings l ON l.id=o.binding_id
   WHERE o.actor_id=a AND (o.work_item_id=ANY(projects) OR o.account_project_id=ANY(projects)
    OR o.brand_version_id=ANY(versions) OR o.working_brand_id=ANY(versions) OR l.effective_version_id=ANY(versions)
    OR EXISTS(SELECT FROM artifact_versions v JOIN opc_drafts d ON d.project_id=v.project_id
      WHERE v.id IN (o.brand_version_id,l.effective_version_id) AND d.actor_id=a AND d.session_id=ANY(sessions)))
   UNION
   SELECT t.target_session_id FROM growth_work_targets t JOIN growth_work_origins o USING(work_item_id)
   JOIN growth_strategy_bindings l ON l.id=t.binding_id JOIN growth_strategy_bindings m ON m.id=o.binding_id
   WHERE t.actor_id=a AND (o.work_item_id=ANY(projects) OR o.account_project_id=ANY(projects)
    OR t.account_project_id=ANY(projects) OR o.brand_version_id=ANY(versions) OR l.effective_version_id=ANY(versions)
    OR m.effective_version_id=ANY(versions) OR EXISTS(SELECT FROM artifact_versions v JOIN opc_drafts d ON d.project_id=v.project_id
      WHERE v.id IN (o.brand_version_id,l.effective_version_id,m.effective_version_id) AND d.actor_id=a AND d.session_id=ANY(sessions)))
  );
 END IF;
 -- The original producing execution predates the saved content UUID. Follow its
 -- persisted identity for the selected family only, not independent descendants.
 executions:=executions||ARRAY(SELECT execution_id FROM opc_content_versions
  WHERE actor_id=a AND id=ANY(content_ids) AND execution_id IS NOT NULL);
 -- Independent saved descendants stay intact, while their copied source contexts are invalidated.
 WITH RECURSIVE descendants(id) AS (
  SELECT id FROM opc_content_versions WHERE id=ANY(content_ids)
  UNION SELECT c.id FROM opc_content_versions c JOIN descendants d ON c.source_content_id=d.id WHERE c.actor_id=a
 ) SELECT coalesce(array_agg(id ORDER BY id),'{}') INTO refs FROM descendants;
 refs:=refs||executions||sessions||projects||versions||content_ids||
  ARRAY(SELECT id FROM artifact_evidence WHERE project_id=ANY(projects))||
  ARRAY(SELECT operation_id FROM artifact_evidence WHERE project_id=ANY(projects) AND operation_id IS NOT NULL)||
  ARRAY(SELECT draft_id FROM opc_drafts WHERE actor_id=a AND project_id=ANY(projects))||
  ARRAY(SELECT conversation_id FROM artifact_chats WHERE project_id=ANY(projects))||
  ARRAY(SELECT work_item_id FROM opc_items WHERE source_version_id=ANY(versions))||
  ARRAY(SELECT session_id FROM opc_topic_workspaces WHERE actor_id=a AND source_version_id=ANY(versions))||ARRAY(SELECT id FROM artifact_rounds WHERE project_id=ANY(projects));
 -- CORE-PATH-V2 V2-12 F: the executions are only the ids a saved version still names (rows of other tables keep them as plain values).
 -- CORE-PATH-V2 V2-10b C2: the turns of the same dependency, by what a turn can hold: the producing turn of a selected version, a turn
 -- given a script as material (any turn that read a claimed revision) or as source, every turn of a conversation in scope; then
 -- every later turn of those conversations, whose history held the reply.
 turn_ids:=ARRAY(SELECT t.id FROM turns t WHERE t.actor_id=a AND (t.session_id=ANY(sessions)
   -- A global goal reply can quote a platform exchange. The normal history cascade also covers its later replies.
   OR (t.policy#>>'{goalCoach,view}'='all' AND t.policy->'goalSources' ?| sessions::text[])
   OR t.id IN (SELECT c.turn_id FROM opc_content_versions c WHERE c.actor_id=a AND c.id=ANY(content_ids) AND c.turn_id IS NOT NULL)
   OR t.request_id IN (SELECT b.request_id FROM opc_video_material_bindings b WHERE b.actor_id=a AND b.source_script_id=ANY(refs))
   OR EXISTS(SELECT 1 FROM opc_video_material_bindings b WHERE b.actor_id=a AND b.session_id=t.session_id AND b.source_script_id=ANY(refs)
    AND b.material_revision::text=t.policy#>>'{workMaterial,revision}')
   OR t.policy#>>'{workSource,contentId}'=ANY(refs::text[])
   -- CONTENT-CONVERSATION-2 (0541): a topic-window turn given a script or storyboard among its sources.
   OR EXISTS(SELECT 1 FROM jsonb_array_elements(CASE WHEN jsonb_typeof(t.policy->'workSources')='array' THEN t.policy->'workSources' ELSE '[]'::jsonb END) e WHERE e->>'contentId'=ANY(refs::text[]))
   OR t.session_id IN (SELECT rs.id FROM runtime_sessions rs WHERE rs.actor_id=a AND content_erasure_references(rs.scope,refs)))
  ORDER BY t.id);
 -- A resumed turn's raw responses before the pause are on the turns it continues.
 -- BILL-ACTUAL PR-2b (0555): so is the text before the cut of a reply continued after a top-up (policy.continueOf, a reply of
 -- the same conversation): a version saved from any part of the chain holds the whole chain's text.
 WITH RECURSIVE chain(id,resume_of,continue_of,session_id) AS (SELECT t.id,t.resume_of,
    CASE WHEN jsonb_typeof(t.policy->'continueOf')='number' THEN (t.policy->>'continueOf')::bigint END,t.session_id
   FROM turns t WHERE t.actor_id=a AND t.id=ANY(turn_ids)
   UNION SELECT p.id,p.resume_of,CASE WHEN jsonb_typeof(p.policy->'continueOf')='number' THEN (p.policy->>'continueOf')::bigint END,p.session_id
   FROM chain c JOIN turns p ON p.actor_id=a AND (p.id=c.resume_of OR (p.id=c.continue_of AND p.session_id=c.session_id)))
 SELECT coalesce(array_agg(id ORDER BY id),'{}') INTO turn_ids FROM chain;
 turn_ids:=ARRAY(SELECT t.id FROM turns t WHERE t.actor_id=a AND EXISTS(SELECT 1 FROM turns src
   WHERE src.actor_id=a AND src.id=ANY(turn_ids) AND src.session_id=t.session_id AND src.id<=t.id) ORDER BY t.id);
 SELECT count(*) INTO preserved FROM opc_content_versions c0 WHERE c0.actor_id=a AND c0.erased_at IS NULL
  AND NOT c0.id=ANY(content_ids) AND (c0.execution_id=ANY(executions) OR c0.turn_id=ANY(turn_ids) OR c0.source_content_id=ANY(content_ids));
 preserved:=preserved+(SELECT count(*) FROM artifact_versions v WHERE NOT v.project_id=ANY(projects)
  AND EXISTS(SELECT 1 FROM artifact_projects p0 WHERE p0.id=v.project_id AND p0.actor_id=a)
  AND (EXISTS(SELECT 1 FROM artifact_work_references r WHERE r.project_id=v.project_id AND r.source_version_id=ANY(versions))
   OR EXISTS(SELECT 1 FROM opc_result_links l WHERE l.round_id=v.round_id AND l.execution_id=ANY(executions))
   -- CORE-PATH-V2 V2-7a2: the same for a report finalized from a turn of these conversations.
   OR EXISTS(SELECT 1 FROM opc_result_links l JOIN turns t ON t.actor_id=l.turn_actor_id AND t.id=l.turn_id
    WHERE l.round_id=v.round_id AND t.actor_id=a AND t.session_id=ANY(sessions))));
 SELECT coalesce(jsonb_agg(jsonb_build_object('kind',kind,'id',id) ORDER BY kind,id),'[]') INTO dependents FROM (
  SELECT 'account' kind,p.project_id id FROM opc_accounts p WHERE p.actor_id=a AND p.source_version_id=ANY(versions)
  UNION SELECT 'work_item',i.work_item_id FROM opc_items i JOIN artifact_projects p ON p.id=i.work_item_id
   WHERE p.actor_id=a AND i.source_version_id=ANY(versions)
  UNION SELECT 'work_item',i.work_item_id FROM opc_items i WHERE i.account_project_id=target AND k='artifact'
  UNION SELECT 'work_item',t.work_item_id FROM growth_work_targets t JOIN growth_strategy_bindings l ON l.id=t.binding_id
   WHERE t.actor_id=a AND (t.account_project_id=ANY(projects) OR l.effective_version_id=ANY(versions) OR l.brand_version_id=ANY(versions))
  UNION SELECT 'reference',d.project_id FROM opc_account_strategy_drafts l JOIN opc_drafts d USING(draft_id)
   WHERE k='artifact' AND l.actor_id=a AND d.actor_id=a AND l.account_project_id=target
   AND l.ownership='unresolved' AND NOT d.project_id=ANY(projects)
  UNION SELECT 'reference',r.project_id FROM artifact_work_references r JOIN artifact_projects p ON p.id=r.project_id
   WHERE p.actor_id=a AND r.source_version_id=ANY(versions)
  UNION SELECT 'content',c.id FROM opc_content_versions c WHERE c.actor_id=a AND NOT c.id=ANY(content_ids)
   AND (c.execution_id=ANY(executions) OR c.turn_id=ANY(turn_ids) OR c.id=ANY(refs))
 ) affected;
 -- Use the same field-level provenance for preview and erasure. Keep these details in the confirmation hash.
 IF k IN ('content','artifact') THEN
  WITH removed AS (
   SELECT t.id,t.work_item_id,t.platform FROM growth_work_targets t
   JOIN growth_work_origins o ON o.work_item_id=t.work_item_id
   JOIN growth_strategy_bindings l ON l.id IN (o.binding_id,t.binding_id)
   WHERE t.actor_id=a AND (t.account_project_id=ANY(projects) OR t.work_item_id=ANY(projects)
    OR o.account_project_id=ANY(projects) OR l.brand_version_id=ANY(versions) OR l.effective_version_id=ANY(versions)
    OR l.root_version_id=ANY(versions) OR l.base_version_id=ANY(versions))
  ), lost AS (
   SELECT id FROM growth_strategy_bindings WHERE actor_id=a AND
    (brand_version_id=ANY(versions) OR effective_version_id=ANY(versions)
      OR root_version_id=ANY(versions) OR base_version_id=ANY(versions))
  ), affected AS (
   SELECT v.id,jsonb_build_object('kind','platform_version','id',v.id,'workItemId',v.work_item_id,
    'platform',v.platform,'version',v.version,'published',EXISTS(
     SELECT FROM growth_target_snapshots snap JOIN growth_publications g ON g.id=snap.publication_id
      WHERE snap.platform_version_id=v.id AND g.state='published')) AS item
   FROM growth_platform_versions v WHERE v.actor_id=a AND v.erased_at IS NULL
    AND (v.target_id IN (SELECT id FROM removed) OR v.binding_id IN (SELECT id FROM lost) OR EXISTS(
     SELECT FROM jsonb_each_text(v.dependencies->'sources') d WHERE d.value::uuid=ANY(content_ids)))
   UNION ALL
   SELECT v.id,jsonb_build_object('kind',CASE WHEN carry.kept THEN 'retained_basis'
     WHEN v.dependencies->'priorBindings' ?| ARRAY(SELECT id::text FROM lost) THEN 'retained_revision' ELSE 'retained_rewrite' END,'id',v.id,'workItemId',v.work_item_id,
    'platform',v.platform,'version',v.version)
   FROM growth_platform_versions v
   CROSS JOIN LATERAL (SELECT EXISTS(
    SELECT FROM growth_platform_versions old WHERE old.actor_id=a AND old.target_id=v.target_id AND old.version<v.version
     AND old.binding_id IN (SELECT id FROM lost) AND old.erased_at IS NULL
     AND (old.body=v.body OR (old.description<>'' AND old.description=v.description)
       OR (old.title=v.title AND 'title'=ANY(old.manual)))) AS kept) carry
   WHERE v.actor_id=a AND v.erased_at IS NULL
    AND NOT EXISTS(SELECT FROM removed WHERE id=v.target_id) AND v.binding_id NOT IN (SELECT id FROM lost)
    AND (carry.kept OR v.dependencies->'priorBindings' ?| ARRAY(SELECT id::text FROM lost)
      OR EXISTS(SELECT FROM jsonb_array_elements_text(v.dependencies->'rewritten') d WHERE d::uuid=ANY(content_ids)))
    AND NOT EXISTS(SELECT FROM jsonb_each_text(v.dependencies->'sources') d WHERE d.value::uuid=ANY(content_ids))
   UNION ALL
   SELECT c.id,jsonb_build_object('kind','shared_version','id',c.id,'workItemId',c.work_item_id,
     'part',c.kind,'version',c.version)
   FROM opc_content_versions c WHERE k='artifact' AND c.actor_id=a AND c.erased_at IS NULL
    AND c.shared_brand_id IS NOT NULL AND c.id=ANY(content_ids)
   UNION ALL
   SELECT tr.id,jsonb_build_object('kind','trial','id',tr.id,'workItemId',tr.target_work_item_id,
    'platform',tr.platform,'revision',tr.revision) FROM growth_tries tr
    WHERE tr.actor_id=a AND tr.state='accepted' AND EXISTS(
     SELECT FROM removed t WHERE t.work_item_id=tr.target_work_item_id AND t.platform=tr.platform)
  ) SELECT dependents||coalesce(jsonb_agg(affected.item||CASE WHEN title.value IS NULL THEN '{}'::jsonb
     ELSE jsonb_build_object('workTitle',title.value) END ORDER BY affected.id),'[]'::jsonb)
    INTO dependents FROM affected LEFT JOIN LATERAL (
     SELECT nullif(btrim(coalesce(e.title,pr.work_title)),'') AS value
     FROM artifact_projects pr JOIN opc_items i ON i.work_item_id=pr.id
     LEFT JOIN opc_item_edits e ON e.work_item_id=pr.id
     WHERE pr.id=(affected.item->>'workItemId')::uuid AND pr.actor_id=a AND pr.erased_at IS NULL
      AND pr.content_deleted_at IS NULL AND i.erased_at IS NULL AND opc_source_allowed(a,i.source_version_id)
      AND NOT EXISTS(SELECT FROM opc_work_ui ui WHERE ui.actor_id=a AND ui.work_item_id=pr.id AND ui.deleted)
    ) title ON true;
 END IF;
 -- Canonical sets make the preview hash independent of query plans and physical row order.
 SELECT coalesce(array_agg(DISTINCT id ORDER BY id),'{}') INTO sessions FROM unnest(sessions) id WHERE id IS NOT NULL;
 SELECT coalesce(array_agg(DISTINCT id ORDER BY id),'{}') INTO executions FROM unnest(executions) id WHERE id IS NOT NULL;
 SELECT coalesce(array_agg(DISTINCT id ORDER BY id),'{}') INTO projects FROM unnest(projects) id WHERE id IS NOT NULL;
 SELECT coalesce(array_agg(DISTINCT id ORDER BY id),'{}') INTO versions FROM unnest(versions) id WHERE id IS NOT NULL;
 SELECT coalesce(array_agg(DISTINCT id ORDER BY id),'{}') INTO content_ids FROM unnest(content_ids) id WHERE id IS NOT NULL;
 SELECT coalesce(array_agg(DISTINCT id ORDER BY id),'{}') INTO refs FROM unnest(refs) id WHERE id IS NOT NULL;
 plan_deps:=growth_plan_sources(a,projects,versions||ARRAY(
   SELECT v.id FROM artifact_versions v JOIN opc_drafts d ON d.project_id=v.project_id WHERE d.actor_id=a AND d.session_id=ANY(sessions)));
 RETURN jsonb_build_object('planChanges',ARRAY(SELECT change_id FROM growth_plan_changes c WHERE actor_id=a
    AND (slots||works||trials||publications||accounts||c.versions) && plan_deps ORDER BY change_id),
'kind',k,'id',target,'alreadyDeleted',deleted,
  'sessions',to_jsonb(sessions),'executions',to_jsonb(executions),'turns',to_jsonb(turn_ids),'projects',to_jsonb(projects),
  'versions',to_jsonb(versions),'contents',to_jsonb(content_ids),'references',to_jsonb(refs),
  'affectedSources',dependents,'preservedSavedVersions',preserved,
  'dataEvents',coalesce((SELECT jsonb_agg(jsonb_build_array(request_id,item_key,created_at) ORDER BY request_id,item_key)
   FROM opc_data_events WHERE actor_id=a AND (execution_id=ANY(executions) OR project_id=ANY(projects)
    OR turn_id IN (SELECT t.id FROM turns t WHERE t.actor_id=a AND t.session_id=ANY(sessions))
    OR target_project_id=ANY(projects) OR source_version_id=ANY(versions))),'[]'::jsonb));
END $function$;

COMMIT;
