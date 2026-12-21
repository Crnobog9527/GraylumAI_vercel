/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
-- Additive RPCs, repeatable before deploying the app. Old callers and links keep working.
-- Roll back the app first, keep existing workspaces and library documents and fix forward.
BEGIN;
SET LOCAL lock_timeout='5s';

-- Keep the original session, messages, turn ids and billing scope. The same consent request
-- always resolves to the same opening, even after the browser loses the response.
CREATE OR REPLACE FUNCTION public.opc_chat_plan(a uuid, account_id uuid, draft uuid, source_id uuid,
 sid uuid, request uuid, prompt text) RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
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
  OR ac.source_version_id IS DISTINCT FROM source_id OR ap.current_version IS DISTINCT FROM v.version
  OR r.state<>'published' OR opc_draft_readonly(a,draft) OR NOT opc_source_allowed(a,source_id)
  OR NOT EXISTS(SELECT FROM opc_draft_businesses b WHERE b.draft_id=draft AND b.business_id=ac.business_id)
  OR EXISTS(SELECT FROM opc_account_strategy_drafts b WHERE b.account_project_id=account_id AND b.current AND b.draft_id<>draft)
  THEN RAISE EXCEPTION 'OPC_TOPIC_SOURCE_CHANGED'; END IF;
 IF jsonb_typeof(r.workflow->'planResources') IS DISTINCT FROM 'array' OR jsonb_array_length(r.workflow->'planResources')=0
  THEN RAISE EXCEPTION 'OPC_TOPIC_SKILL_MISSING'; END IF;
 IF sid IS NULL THEN sid:=(opc_account_chat_start(a,request,account_id)->>'sessionId')::uuid; END IF;
 SELECT * INTO s FROM runtime_sessions WHERE id=sid AND actor_id=a FOR UPDATE;
 IF s.id IS NULL OR s.content_deleted_at IS NOT NULL OR s.erased_at IS NOT NULL OR s.scope->>'kind' IS DISTINCT FROM 'positioning_draft' OR s.scope?'workItemId'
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
END $$;
REVOKE ALL ON FUNCTION public.opc_chat_plan(uuid,uuid,uuid,uuid,uuid,uuid,text) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.opc_chat_plan(uuid,uuid,uuid,uuid,uuid,uuid,text) TO service_role;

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
  s.scope:=s.scope||jsonb_strip_nulls(coalesce((SELECT jsonb_build_object('chatAccountId',a.project_id,'topicDraftId',(SELECT t.draft_id FROM opc_topic_workspaces t WHERE t.session_id=s.id AND t.actor_id=p_actor_id AND t.erased_at IS NULL),'chatAccountName',coalesce(u.display_name,a.account_key))
   FROM opc_accounts a LEFT JOIN opc_account_ui u ON u.account_project_id=a.project_id AND u.actor_id=p_actor_id
   WHERE a.project_id=s.chat_account_id AND a.actor_id=p_actor_id AND a.erased_at IS NULL),'{}'::jsonb));
 END IF;
 RETURN jsonb_build_object('sessionId',s.id,'scope',s.scope,
  'legacy',NOT EXISTS(SELECT 1 FROM turns t WHERE t.actor_id=p_actor_id AND t.session_id=s.id)
    AND s.created_at < coalesce((SELECT min(opened_at) FROM turns),s.created_at) - interval '1 hour');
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
  WHERE s.actor_id=p_actor_id AND s.content_deleted_at IS NULL AND s.erased_at IS NULL
   AND (s.scope->>'kind' IN ('work_item','positioning_draft') OR (s.scope->>'kind'='positioning_topic' AND t.session_id IS NOT NULL))
   AND (p_search IS NOT NULL OR d.session_id IS NULL OR s.chat_archived)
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
END $function$;
CREATE OR REPLACE FUNCTION public.opc_chat_flag(p_actor_id uuid, p_session_id uuid, p_flag text, p_value boolean)
 RETURNS boolean
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE s runtime_sessions;
BEGIN
 PERFORM bill2_actor(p_actor_id);
 PERFORM opc_assert_business_writable(p_actor_id,jsonb_build_object('sessionId',p_session_id));
 SELECT * INTO s FROM runtime_sessions WHERE actor_id=p_actor_id AND id=p_session_id FOR UPDATE;
 IF s.id IS NULL OR s.erased_at IS NOT NULL OR s.content_deleted_at IS NOT NULL
  OR coalesce(s.scope->>'kind','') NOT IN ('positioning_draft','positioning_topic')
  OR (p_flag='pinned' AND EXISTS(SELECT 1 FROM opc_drafts d WHERE d.session_id=s.id))
  OR NOT coalesce(bill2_scope_allowed(p_actor_id,s.scope),false)
  OR p_value IS NULL OR p_flag IS NULL OR p_flag NOT IN ('archived','pinned')
 THEN RAISE EXCEPTION 'CONVERSATION_NOT_FOUND' USING ERRCODE='42501'; END IF;
 IF s.chat_account_id IS NOT NULL THEN
  PERFORM opc_assert_business_writable(p_actor_id,jsonb_build_object('projectId',s.chat_account_id));
 END IF;
 UPDATE runtime_sessions SET chat_archived=CASE WHEN p_flag='archived' THEN p_value ELSE chat_archived END,
  chat_pinned=CASE WHEN p_flag='pinned' THEN p_value ELSE chat_pinned END WHERE id=s.id;
 RETURN p_value;
END $function$;

-- The topic view still needs the original ordinary chat's minutes, result versions and comparison text.
-- Only the user's own rendered text, never raw receipts, model configuration or hidden messages.
CREATE OR REPLACE FUNCTION public.opc_chat_extras(a uuid,sid uuid) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=public,pg_temp AS $$
BEGIN
 PERFORM bill2_actor(a);
 IF NOT EXISTS(SELECT FROM runtime_sessions s WHERE s.id=sid AND s.actor_id=a AND s.erased_at IS NULL
  AND s.content_deleted_at IS NULL AND bill2_scope_allowed(a,s.scope)) THEN RAISE EXCEPTION 'CONTENT_NOT_FOUND'; END IF;
 RETURN (SELECT coalesce(jsonb_agg(jsonb_build_object('kind',part,'text',body) ORDER BY part,ord),'[]') FROM (
  SELECT 2 part,m.seq ord,'纪要'||E'\n'||m.content body
   FROM session_messages m JOIN turns t ON t.actor_id=a AND t.session_id=sid AND t.id=m.turn_id
   WHERE m.session_id=sid AND m.deleted_at IS NULL AND m.role='assistant' AND t.kind='minutes'
  UNION ALL SELECT 4,row_number() OVER (ORDER BY created_at,id),coalesce(title,'对话成果')||' · 第 '||version||' 版'||E'\n'||body
   FROM runtime_session_results WHERE actor_id=a AND session_id=sid
  UNION ALL SELECT 5,row_number() OVER (ORDER BY fc.created_at,fc.id),'多模型对比 · '||coalesce(fc.question,'')||
    coalesce((SELECT string_agg(E'\n'||(col->>'body'),E'\n' ORDER BY idx)
      FROM jsonb_array_elements(fusion_compare_turn_read(a,fc.id)->'columns') WITH ORDINALITY x(col,idx)),'')
   FROM fusion_compares fc WHERE fc.actor_id=a AND fc.session_id=sid AND fc.state<>'refused'
 ) parts WHERE body IS NOT NULL);
END $$;
REVOKE ALL ON FUNCTION public.opc_chat_extras(uuid,uuid) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.opc_chat_extras(uuid,uuid) TO service_role;

-- Snapshot the readable transcript and independent drafts. No hidden model context,
-- tool payloads or raw receipts leave the database. The client gets counts only.
CREATE OR REPLACE FUNCTION public.opc_chat_delete(a uuid, sid uuid, decision text, expected text)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE s runtime_sessions; transcript text; messages bigint; notes bigint; drafts bigint; results bigint;
 token text; bytes bigint; doc uuid; compare_count bigint; topic uuid;
BEGIN
 PERFORM bill2_actor(a);
 IF decision IS NULL OR decision NOT IN ('preview','empty','save','discard') THEN RAISE EXCEPTION 'CONTENT_ERASURE_PREVIEW_CHANGED'; END IF;
 PERFORM set_config('lock_timeout','2000',true);
 IF decision='save' THEN PERFORM library_actor(a); END IF;
 IF decision<>'preview' THEN
  PERFORM id FROM profiles WHERE id=a FOR SHARE;
  SELECT * INTO s FROM runtime_sessions WHERE id=sid AND actor_id=a FOR UPDATE;
 ELSE SELECT * INTO s FROM runtime_sessions WHERE id=sid AND actor_id=a;
 END IF;
 IF s.id IS NULL THEN RAISE EXCEPTION 'CONTENT_NOT_FOUND'; END IF;
 IF s.erased_at IS NOT NULL OR s.content_deleted_at IS NOT NULL THEN
  IF decision='preview' THEN RAISE EXCEPTION 'CONTENT_ERASED'; END IF;
  RETURN content_erasure_mark_session(a,sid);
 END IF;
 IF s.active_turn_id IS NOT NULL THEN RAISE EXCEPTION 'CONTENT_ERASURE_BUSY'; END IF;
 SELECT draft_id INTO topic FROM opc_topic_workspaces WHERE actor_id=a AND session_id=sid;
 IF topic IS NOT NULL AND decision<>'preview' THEN
  PERFORM p.id FROM artifact_projects p JOIN opc_drafts d ON d.project_id=p.id
   WHERE d.actor_id=a AND d.draft_id=topic FOR UPDATE OF p;
 END IF;
 SELECT count(*) FILTER(WHERE part=1), count(*) FILTER(WHERE part=2), count(*) FILTER(WHERE part=3),
  count(*) FILTER(WHERE part IN (4,6)),count(*) FILTER(WHERE part=5),string_agg(label||E'\n'||body,E'\n\n' ORDER BY part,ord)
 INTO messages,notes,drafts,results,compare_count,transcript FROM (
  SELECT 1 part,m.seq ord,
   CASE WHEN m.role='user' THEN '我' ELSE '助手' END label,m.content body
   FROM session_messages m LEFT JOIN turns t ON t.actor_id=a AND t.session_id=sid AND t.id=m.turn_id
   WHERE m.session_id=sid AND m.deleted_at IS NULL AND m.role IN ('user','assistant')
    AND m.visible AND t.kind IS DISTINCT FROM 'minutes'
  -- Reports are hidden from chat history but readable in the positioning panel.
  -- Resolve each version through the canonical reader, including unpublished or stopped reports.
  UNION ALL SELECT 6,t.id,'定位报告',turn_report_read(a,sid,NULL,t.id)->>'body'
   FROM turns t WHERE t.actor_id=a AND t.session_id=sid AND t.kind='report'
  UNION ALL SELECT 3,version,'选题草稿 · 第 '||version||' 版',body::text FROM opc_topic_draft_versions
   WHERE actor_id=a AND session_id=sid AND erased_at IS NULL AND body IS NOT NULL AND opc_source_allowed(a,source_version_id)
  UNION ALL SELECT (x->>'kind')::int,idx,'',x->>'text'
   FROM jsonb_array_elements(opc_chat_extras(a,sid)) WITH ORDINALITY items(x,idx)
  UNION ALL SELECT 1,0,'待发送的选题请求',o.input FROM opc_topic_openings o WHERE o.session_id=sid AND o.erased_at IS NULL
   AND NOT EXISTS(SELECT FROM turns t WHERE t.actor_id=a AND t.session_id=sid AND t.request_id=o.request_id)
 ) parts WHERE body IS NOT NULL;
 token:=encode(sha256(convert_to(jsonb_build_array(a,sid,transcript,compare_count)::text,'UTF8')),'hex');
 IF decision='preview' THEN
  RETURN jsonb_build_object('revision',token,'messages',messages,'notes',notes,'drafts',drafts,'results',results,'comparisons',compare_count);
 END IF;
 IF (decision='empty' AND (transcript IS NOT NULL OR compare_count>0)) OR
    (decision<>'empty' AND expected IS DISTINCT FROM token)
  THEN RAISE EXCEPTION 'CONTENT_ERASURE_PREVIEW_CHANGED'; END IF;
 IF decision='save' THEN
  -- Same text-only library records as library_import_posts. A transcript is reference
  -- material, never a sample of the owner's voice. No storage grant or external upload.
  bytes:=octet_length(transcript);
  IF EXISTS(SELECT FROM fusion_compares WHERE actor_id=a AND session_id=sid AND state<>'refused' AND turn_id IS NULL)
   OR NOT coalesce(bill2_scope_allowed(a,s.scope),false)
   OR bytes IS NULL OR bytes NOT BETWEEN 1 AND 10000000
   OR NOT EXISTS(SELECT FROM system_settings WHERE key='library_upload_enabled' AND value::jsonb='true'::jsonb)
   OR library_usage(a)+bytes>library_capacity(a) OR (SELECT count(*) FROM library_documents WHERE actor_id=a)>=10000
   THEN RAISE EXCEPTION 'CHAT_SAVE_FAILED'; END IF;
  INSERT INTO library_documents(actor_id,request_id,kind,format,purpose,filename)
   VALUES(a,gen_random_uuid(),'document','txt','reference','对话记录 · '||
     to_char(clock_timestamp(),'YYYY-MM-DD HH24MI')||' · '||left(sid::text,8)||'.txt') RETURNING id INTO doc;
  INSERT INTO library_upload_reservations(document_id,actor_id,original_hold,segment_hold,original_guard_until,original_path)
   VALUES(doc,a,0,bytes,clock_timestamp(),a::text||'/'||doc::text||'/original');
  INSERT INTO library_document_segments(document_id,actor_id,ordinal,title,body,source)
   SELECT doc,a,k,'',substr(transcript,1+k*2000,2000),'extracted' FROM generate_series(0,(length(transcript)-1)/2000) k;
  UPDATE library_documents SET status='ready',original_bytes=0,text_bytes=bytes WHERE id=doc;
 END IF;
 RETURN content_erasure_mark_session(a,sid);
EXCEPTION WHEN lock_not_available OR deadlock_detected THEN RAISE EXCEPTION 'CONTENT_ERASURE_BUSY' USING ERRCODE='55P03';
END $$;
REVOKE ALL ON FUNCTION public.opc_chat_delete(uuid,uuid,text,text) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.opc_chat_delete(uuid,uuid,text,text) TO service_role;
COMMIT;
