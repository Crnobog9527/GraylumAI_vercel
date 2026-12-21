/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
-- Presentation only. Neither the billing scope nor an existing message, name or link changes.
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

COMMIT;
