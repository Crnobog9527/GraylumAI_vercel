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
