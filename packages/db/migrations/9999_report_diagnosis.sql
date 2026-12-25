-- GROWTH-LOOP. Deploy before enabling free report admission. Preserve both guards on rollback.
CREATE OR REPLACE FUNCTION public.turn_report_read(p_actor_id uuid, p_session_id uuid, p_round_id uuid, p_turn_id bigint)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE t turns; body text; visible boolean;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM runtime_sessions s WHERE s.id = p_session_id AND s.actor_id = p_actor_id) THEN
    RAISE EXCEPTION 'TURN_SESSION_DENIED' USING ERRCODE='42501';
  END IF;
  SELECT * INTO t FROM turns r WHERE r.session_id = p_session_id AND r.actor_id = p_actor_id AND r.kind = 'report'
      AND (p_turn_id IS NULL OR r.id = p_turn_id) AND (p_round_id IS NULL OR r.policy#>>'{report,roundId}' = p_round_id::text)
    ORDER BY r.opened_at DESC, r.id DESC LIMIT 1;
  IF t.id IS NULL THEN RETURN NULL; END IF;
  visible := NOT (turn_tombstones(p_actor_id, p_session_id, '{}'::jsonb)->>'sessionTombstoned')::boolean
    AND NOT (turn_tombstones(p_actor_id, p_session_id, '{}'::jsonb)->>'accountErasing')::boolean;
  IF visible THEN
    SELECT m.content INTO body FROM session_messages m
     WHERE m.session_id = p_session_id AND m.turn_id = t.id AND m.role = 'assistant' AND m.deleted_at IS NULL
     ORDER BY m.seq DESC LIMIT 1;
  END IF;
  RETURN jsonb_build_object('turnId', t.id, 'requestId', t.request_id, 'state', t.state, 'closeKind', t.close_kind, 'delivered', t.delivered AND t.close_kind = 'completed',
    'chargedCredits', t.charged_credits, 'settlement', t.settlement, 'fixedCredits', (t.policy->>'fixedCredits')::int,
    'stopChargeable', (t.policy->>'stopChargeable')::boolean, 'report', t.policy->'report', 'body', CASE WHEN t.policy->>'freeReport' = 'true' THEN NULL ELSE body END,
    'openedAt', t.opened_at, 'closedAt', t.closed_at)
    -- Only the service role reads this field. Old API clients strip unknown fields.
    || CASE WHEN t.policy->>'freeReport' = 'true' THEN jsonb_build_object('restrictedBody', body) ELSE '{}'::jsonb END;
END $function$;

CREATE OR REPLACE FUNCTION public.report_document_source(a uuid, eid uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE p artifact_projects;r artifact_rounds;source jsonb;spec jsonb;
 q artifact_requests;v artifact_versions;body text;revision bigint:=0;item jsonb;sid uuid;
 nt jsonb;gen_body text;gen_completeness text;gen_done boolean;
BEGIN
 PERFORM bill2_actor(a);
 -- CORE-PATH-V2 V2-12 B6: a report is found by its turn's request id (the page's handle for it); there is no other source.
 nt:=report_turn_source(a,eid);sid:=(nt->>'sessionId')::uuid;
 IF sid IS NULL THEN RAISE EXCEPTION 'REPORT_EXECUTION_REQUIRED'; END IF;
 -- Free generation never grants access to the full document, even by direct execution id.
 -- Check before session locks. A closed turn's policy cannot change between reads.
 IF EXISTS (SELECT 1 FROM turns t WHERE t.actor_id=a AND t.id=(nt->>'turnId')::bigint AND t.kind='report'
     AND t.policy->>'freeReport'='true') THEN
  PERFORM report_membership_check(a);
 END IF;
 PERFORM id FROM profiles WHERE id=a FOR SHARE;
 PERFORM id FROM runtime_sessions WHERE id=sid AND actor_id=a FOR UPDATE;
 -- Read again under the session lock; a deleted conversation or an erasing account has no report to edit or publish.
 nt:=report_turn_source(a,eid);
 IF nt IS NULL OR (turn_tombstones(a,sid,'{}'::jsonb)->>'sessionTombstoned')::boolean
  OR (turn_tombstones(a,sid,'{}'::jsonb)->>'accountErasing')::boolean THEN RAISE EXCEPTION 'CONTENT_ERASED'; END IF;
 spec:=nt->'spec';
 gen_body:=nt->>'body';gen_completeness:=nt->>'completeness';gen_done:=(nt->>'completed')::boolean;
 IF spec IS NULL OR jsonb_typeof(spec)<>'object' THEN RAISE EXCEPTION 'REPORT_EXECUTION_REQUIRED'; END IF;
 SELECT * INTO p FROM artifact_projects WHERE id=(spec->>'projectId')::uuid AND actor_id=a FOR UPDATE;
 SELECT * INTO r FROM artifact_rounds WHERE id=(spec->>'roundId')::uuid AND project_id=p.id;
 IF p.id IS NULL OR r.id IS NULL THEN RAISE EXCEPTION 'REPORT_SOURCE_CONFLICT'; END IF;
 IF p.erased_at IS NOT NULL OR p.content_deleted_at IS NOT NULL OR r.erased_at IS NOT NULL THEN
  RAISE EXCEPTION 'CONTENT_ERASED'; END IF;
 source:=report_source(a,sid,p.id,r.id);
 IF source->>'snapshotHash' IS DISTINCT FROM spec->>'snapshotHash'
  OR r.package_hash IS DISTINCT FROM spec->>'packageHash'
  OR r.workflow_hash IS DISTINCT FROM spec->>'workflowHash'
  OR r.template_hash IS DISTINCT FROM spec->>'templateHash'
  OR r.workflow#>'{reportGeneration,sections}' IS DISTINCT FROM spec->'sections'
  OR r.workflow#>'{reportGeneration,maxCharacters}' IS DISTINCT FROM spec->'maxCharacters' THEN
  RAISE EXCEPTION 'REPORT_SOURCE_CONFLICT'; END IF;
 FOR item IN SELECT value FROM jsonb_each(source#>'{snapshot,steps}') LOOP
  IF item->>'valid' IS DISTINCT FROM 'true' OR item->>'confirmationId' IS NULL OR item->>'body' IS NULL
   OR item->>'available'='false' THEN RAISE EXCEPTION 'REPORT_CONFIRMATION_REQUIRED'; END IF;
 END LOOP;
 SELECT * INTO q FROM artifact_requests WHERE project_id=p.id AND round_id=r.id AND action='report_edit'
  AND payload->>'executionId'=eid::text AND erased_at IS NULL
  ORDER BY (response->>'revision')::bigint DESC LIMIT 1;
 body:=coalesce(q.payload->>'body',gen_body,'');
 revision:=coalesce((q.response->>'revision')::bigint,0);
 SELECT * INTO v FROM artifact_versions WHERE project_id=p.id AND round_id=r.id AND erased_at IS NULL;
 RETURN jsonb_build_object('executionId',eid,'projectId',p.id,'roundId',r.id,'moduleId',p.module_id,'skillId',p.skill_id,
  'draftId',(SELECT draft_id FROM opc_drafts WHERE actor_id=a AND project_id=p.id AND round_id=r.id),
  'revision',revision,'body',body,'bodyHash',encode(sha256(convert_to(body,'utf8')),'hex'),
  'manuallyEdited',revision>0,'completeness',gen_completeness,'state',r.state,'sessionId',sid,
  'candidate',coalesce(gen_done AND gen_completeness='complete'
    AND report_body_complete(gen_body,spec) AND report_body_complete(body,spec),false),
  'finalized',v.id IS NOT NULL,'versionId',v.id,'version',v.version,
  'next',CASE WHEN v.id IS NOT NULL AND EXISTS(SELECT 1 FROM opc_drafts WHERE actor_id=a AND project_id=p.id AND round_id=r.id)
   THEN jsonb_build_object('kind','first_week_topics','draftId',
    (SELECT draft_id FROM opc_drafts WHERE actor_id=a AND project_id=p.id AND round_id=r.id),'sourceVersionId',v.id) ELSE NULL END);
END $function$;

CREATE OR REPLACE FUNCTION public.opc_chat_delete(a uuid, sid uuid, decision text, expected text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE s runtime_sessions; transcript text; messages bigint; notes bigint; drafts bigint; results bigint;
 token text; bytes bigint; doc uuid; compare_count bigint; topic uuid; restricted boolean:=false;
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
 -- Re-check access for preview and save. A change between them changes the transcript token.
 IF EXISTS(SELECT FROM turns t WHERE t.actor_id=a AND t.session_id=sid AND t.kind='report'
           AND t.policy->>'freeReport'='true' AND t.delivered AND t.close_kind='completed') THEN
  BEGIN
   PERFORM report_membership_check(a);
  EXCEPTION WHEN raise_exception THEN
   IF SQLERRM<>'REPORT_MEMBERSHIP_REQUIRED' THEN RAISE; END IF;
   restricted:=true;
  END;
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
  UNION ALL SELECT 6,t.id,'定位报告',
    CASE WHEN item->>'restrictedBody' IS NOT NULL AND item->>'delivered'='true' THEN
     CASE WHEN restricted THEN '未订阅，未保存受限报告正文。' ELSE item->>'restrictedBody' END
    ELSE item->>'body' END
   FROM turns t CROSS JOIN LATERAL turn_report_read(a,sid,NULL,t.id) AS snapshot(item)
   WHERE t.actor_id=a AND t.session_id=sid AND t.kind='report'
  UNION ALL SELECT 3,version,'选题草稿 · 第 '||version||' 版',body::text FROM opc_topic_draft_versions
   WHERE actor_id=a AND session_id=sid AND erased_at IS NULL AND body IS NOT NULL AND opc_source_allowed(a,source_version_id)
  UNION ALL SELECT (x->>'kind')::int,idx,'',x->>'text'
   FROM jsonb_array_elements(opc_chat_extras(a,sid)) WITH ORDINALITY items(x,idx)
  UNION ALL SELECT 1,0,'待发送的选题请求',o.input FROM opc_topic_openings o WHERE o.session_id=sid AND o.erased_at IS NULL
   AND NOT EXISTS(SELECT FROM turns t WHERE t.actor_id=a AND t.session_id=sid AND t.request_id=o.request_id)
 ) parts WHERE body IS NOT NULL;
 token:=encode(sha256(convert_to(jsonb_build_array(a,sid,transcript,compare_count)::text,'UTF8')),'hex');
 IF decision='preview' THEN
  RETURN jsonb_build_object('revision',token,'messages',messages,'notes',notes,'drafts',drafts,'results',results,'comparisons',compare_count)
   || CASE WHEN restricted THEN '{"restrictedReport":true}'::jsonb ELSE '{}'::jsonb END;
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
END $function$;
