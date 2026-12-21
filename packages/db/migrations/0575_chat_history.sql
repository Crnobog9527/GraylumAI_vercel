/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
-- Repeatable and backward compatible. Existing messages, names, links and billing scopes stay intact.
-- The new account binding also applies the existing business archive guard to account chats.
-- Recovery: roll back the app first. Keep the additive fields and RPCs for forward recovery.
BEGIN;
SET LOCAL lock_timeout = '5s';
ALTER TABLE public.runtime_sessions
 ADD COLUMN IF NOT EXISTS chat_archived boolean NOT NULL DEFAULT false,
 ADD COLUMN IF NOT EXISTS chat_pinned boolean NOT NULL DEFAULT false,
 ADD COLUMN IF NOT EXISTS chat_account_id uuid;

CREATE OR REPLACE FUNCTION public.opc_account_chat_start(p_actor_id uuid,p_request_id uuid,p_account_id uuid)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE result jsonb;
BEGIN
 PERFORM bill2_actor(p_actor_id);
 PERFORM opc_assert_business_writable(p_actor_id,jsonb_build_object('projectId',p_account_id));
 PERFORM 1 FROM opc_accounts WHERE actor_id=p_actor_id AND project_id=p_account_id AND erased_at IS NULL FOR SHARE;
 IF NOT FOUND THEN RAISE EXCEPTION 'RUNTIME_SCOPE_DENIED'; END IF;
 -- The account is part of the idempotency payload, never an extra authority in the billing scope.
 result:=runtime_start(p_actor_id,p_request_id,jsonb_build_object('scope',jsonb_build_object('kind','positioning_draft'),'chatAccount',p_account_id));
 UPDATE runtime_sessions SET chat_account_id=p_account_id
 WHERE actor_id=p_actor_id AND id=(result->>'sessionId')::uuid AND chat_account_id IS NULL;
 RETURN result;
END $$;

CREATE OR REPLACE FUNCTION public.opc_chat_flag(p_actor_id uuid,p_session_id uuid,p_flag text,p_value boolean)
RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE s runtime_sessions;
BEGIN
 PERFORM bill2_actor(p_actor_id);
 PERFORM opc_assert_business_writable(p_actor_id,jsonb_build_object('sessionId',p_session_id));
 SELECT * INTO s FROM runtime_sessions WHERE actor_id=p_actor_id AND id=p_session_id FOR UPDATE;
 IF s.id IS NULL OR s.erased_at IS NOT NULL OR s.content_deleted_at IS NOT NULL
  OR coalesce(s.scope->>'kind','') NOT IN ('positioning_draft','positioning_topic')
  OR EXISTS(SELECT 1 FROM opc_drafts d WHERE d.session_id=s.id)
  OR NOT coalesce(bill2_scope_allowed(p_actor_id,s.scope),false)
  OR p_value IS NULL OR p_flag IS NULL OR p_flag NOT IN ('archived','pinned')
 THEN RAISE EXCEPTION 'CONVERSATION_NOT_FOUND' USING ERRCODE='42501'; END IF;
 IF s.chat_account_id IS NOT NULL THEN
  PERFORM opc_assert_business_writable(p_actor_id,jsonb_build_object('projectId',s.chat_account_id));
 END IF;
 UPDATE runtime_sessions SET chat_archived=CASE WHEN p_flag='archived' THEN p_value ELSE chat_archived END,
  chat_pinned=CASE WHEN p_flag='pinned' THEN p_value ELSE chat_pinned END WHERE id=s.id;
 RETURN p_value;
END $$;

-- Same exclusions and first-message ordering as opc_free_conversations. The rail only needs seven
-- free rows per group (six plus the overflow indicator). Search covers the full set before display.
CREATE OR REPLACE FUNCTION public.opc_chat_history(p_actor_id uuid,p_search text)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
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
  WHERE s.actor_id=p_actor_id AND s.content_deleted_at IS NULL AND s.erased_at IS NULL
   AND (s.scope->>'kind' IN ('work_item','positioning_draft') OR (s.scope->>'kind'='positioning_topic' AND t.session_id IS NOT NULL))
   AND (p_search IS NOT NULL OR d.session_id IS NULL)
   AND (s.chat_account_id IS NULL OR EXISTS(SELECT 1 FROM opc_accounts a
     WHERE a.actor_id=p_actor_id AND a.project_id=s.chat_account_id AND a.erased_at IS NULL))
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
END $$;

CREATE OR REPLACE FUNCTION public.opc_conversation_rename(p_actor_id uuid, p_session_id uuid, p_name text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE s runtime_sessions; clean text:=btrim(coalesce(p_name,''));
BEGIN
 -- 0324 archived business guard
 IF true THEN PERFORM opc_assert_business_writable(p_actor_id,jsonb_build_object('sessionId',p_session_id)); END IF;

 PERFORM bill2_actor(p_actor_id);
 SELECT * INTO s FROM runtime_sessions WHERE id=p_session_id AND actor_id=p_actor_id FOR SHARE;
 IF s.id IS NULL THEN RAISE EXCEPTION 'CONVERSATION_NOT_FOUND' USING ERRCODE='42501'; END IF;
 IF s.content_deleted_at IS NOT NULL OR s.erased_at IS NOT NULL THEN
  RAISE EXCEPTION 'CONTENT_ERASED' USING ERRCODE='42501';
 END IF;
 IF coalesce(s.scope->>'kind','') NOT IN ('positioning_draft','positioning_topic')
  OR EXISTS(SELECT 1 FROM opc_drafts draft WHERE draft.session_id=s.id)
  OR NOT coalesce(bill2_scope_allowed(p_actor_id,s.scope),false) THEN
  RAISE EXCEPTION 'CONVERSATION_NOT_FOUND' USING ERRCODE='42501';
 END IF;
 IF s.chat_account_id IS NOT NULL THEN
  PERFORM opc_assert_business_writable(p_actor_id,jsonb_build_object('projectId',s.chat_account_id));
 END IF;
 IF char_length(clean)>80 OR clean ~ '[[:cntrl:]]' THEN
  RAISE EXCEPTION 'CONVERSATION_NAME_INVALID' USING ERRCODE='22023';
 END IF;
 IF clean='' THEN
  DELETE FROM runtime_session_names WHERE session_id=s.id;
 ELSE
  INSERT INTO runtime_session_names(session_id,actor_id,name) VALUES(s.id,p_actor_id,clean)
  ON CONFLICT (session_id) DO UPDATE SET name=EXCLUDED.name,updated_at=now();
 END IF;
 RETURN jsonb_build_object('sessionId',s.id,'name',nullif(clean,''));
END $function$;

REVOKE ALL ON FUNCTION public.opc_account_chat_start(uuid,uuid,uuid) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.opc_account_chat_start(uuid,uuid,uuid) TO service_role;
REVOKE ALL ON FUNCTION public.opc_chat_flag(uuid,uuid,text,boolean) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.opc_chat_flag(uuid,uuid,text,boolean) TO service_role;
REVOKE ALL ON FUNCTION public.opc_chat_history(uuid,text) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.opc_chat_history(uuid,text) TO service_role;
CREATE OR REPLACE FUNCTION public.runtime_session_scope(p_actor_id uuid, p_session_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE s runtime_sessions;
BEGIN
 -- D7 read boundary
 IF EXISTS(SELECT 1 FROM runtime_sessions WHERE id=p_session_id AND actor_id=p_actor_id AND (erased_at IS NOT NULL OR content_deleted_at IS NOT NULL)) THEN
  RAISE EXCEPTION 'CONTENT_ERASED' USING ERRCODE='42501';
 END IF;
 PERFORM bill2_actor(p_actor_id);
 SELECT * INTO s FROM runtime_sessions WHERE id=p_session_id AND actor_id=p_actor_id;
 IF s.id IS NULL OR NOT coalesce(bill2_scope_allowed(p_actor_id,s.scope),false) THEN RAISE EXCEPTION 'RUNTIME_SCOPE_DENIED'; END IF;
 -- The display label is read from this actor's live account, never from the URL or the model.
 IF s.chat_account_id IS NOT NULL THEN
  s.scope:=s.scope||coalesce((SELECT jsonb_build_object('chatAccountName',coalesce(u.display_name,a.account_key))
   FROM opc_accounts a LEFT JOIN opc_account_ui u ON u.account_project_id=a.project_id AND u.actor_id=p_actor_id
   WHERE a.project_id=s.chat_account_id AND a.actor_id=p_actor_id AND a.erased_at IS NULL),'{}'::jsonb);
 END IF;
 RETURN jsonb_build_object('sessionId',s.id,'scope',s.scope,
  'legacy',NOT EXISTS(SELECT 1 FROM turns t WHERE t.actor_id=p_actor_id AND t.session_id=s.id)
    AND s.created_at < coalesce((SELECT min(opened_at) FROM turns),s.created_at) - interval '1 hour');
END $function$;

CREATE OR REPLACE FUNCTION public.opc_target_business(a uuid, t jsonb)
 RETURNS uuid
 LANGUAGE plpgsql
 STABLE
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE scope jsonb;bid uuid;pid uuid;did uuid;
BEGIN
 IF t->>'sessionId' IS NOT NULL THEN
  SELECT s.scope,s.chat_account_id INTO scope,pid FROM runtime_sessions s WHERE s.id=(t->>'sessionId')::uuid AND s.actor_id=a;
  IF pid IS NOT NULL THEN
   RETURN (SELECT ac.business_id FROM opc_accounts ac WHERE ac.actor_id=a AND ac.project_id=pid);
  END IF;
 ELSE scope:=t; END IF;
 did:=coalesce(scope->>'draftId',t->>'draftId')::uuid;
 pid:=coalesce(scope->>'workItemId',scope->>'projectId')::uuid;
 SELECT b.id INTO bid FROM opc_businesses b WHERE b.actor_id=a AND (
  b.id=(t->>'businessId')::uuid OR EXISTS(
   SELECT 1 FROM opc_draft_businesses db JOIN opc_drafts d ON d.draft_id=db.draft_id
    WHERE db.business_id=b.id AND d.actor_id=a AND (d.draft_id=did OR d.project_id=pid)) OR EXISTS(
   SELECT 1 FROM opc_accounts ac WHERE ac.business_id=b.id AND ac.actor_id=a
    AND (ac.project_id=pid OR EXISTS(SELECT 1 FROM opc_items i
     WHERE i.account_project_id=ac.project_id AND i.work_item_id=pid))));
 RETURN bid;
END $function$;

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
    IF s.chat_account_id IS NOT NULL THEN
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

COMMIT;
