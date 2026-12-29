-- Workspace positioning only. Additive and repeatable. Old clients keep using the original three functions.
-- Recovery: roll back the web/API change first, then drop public.opc_confirm_step(uuid,jsonb).
CREATE OR REPLACE FUNCTION public.opc_confirm_step(p_actor_id uuid, p_input jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp
-- Two short draft reads cost more to JIT-compile than to execute. Restore the caller's setting on return.
SET jit = off AS $$
DECLARE
  draft uuid := (p_input->>'draftId')::uuid;
  project uuid := (p_input->>'projectId')::uuid;
  round_id_expected uuid := (p_input->>'roundId')::uuid;
  session_expected uuid := (p_input->>'sessionId')::uuid;
  request uuid := (p_input->>'requestId')::uuid;
  k text := p_input->>'stepId';
  vals jsonb := p_input->'values';
  p artifact_projects;
  req artifact_requests;
  snapshot_read jsonb;
  st jsonb;
  info jsonb;
  upstream jsonb;
  updates jsonb;
  canonical text;
  saved jsonb;
  confirmed jsonb;
BEGIN
  PERFORM bill2_actor(p_actor_id);
  PERFORM opc_assert_business_writable(p_actor_id, jsonb_build_object('draftId',draft));
  -- Same serialization order as opc_information, then check the binding again under the project lock.
  PERFORM 1 FROM runtime_sessions WHERE id=session_expected AND actor_id=p_actor_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'OPC_DENIED'; END IF;
  SELECT * INTO p FROM artifact_projects WHERE id=project AND actor_id=p_actor_id
    AND module_id=(p_input->>'moduleId')::uuid AND work_kind='positioning' FOR UPDATE;
  IF NOT FOUND OR NOT EXISTS (SELECT 1 FROM opc_drafts d WHERE d.actor_id=p_actor_id AND d.draft_id=draft
    AND d.session_id=session_expected AND d.project_id=project AND d.round_id=round_id_expected)
  THEN RAISE EXCEPTION 'OPC_INFORMATION_CONFLICT'; END IF;

  snapshot_read := opc_query(p_actor_id,draft);
  st := snapshot_read#>ARRAY['snapshot','steps',k];
  info := snapshot_read#>ARRAY['information',k];
  IF snapshot_read->'conversationDeleted' IS DISTINCT FROM 'false'::jsonb OR snapshot_read ? 'accountRevision'
    OR snapshot_read#>>'{snapshot,state}' IS DISTINCT FROM 'draft' OR st IS NULL OR info IS NULL
  THEN RAISE EXCEPTION 'OPC_INFORMATION_CONFLICT'; END IF;

  -- A lost response is replayable only while this exact confirmation is still current.
  SELECT * INTO req FROM artifact_requests WHERE project_id=project AND request_id=request;
  IF FOUND THEN
    IF req.action IS DISTINCT FROM 'opc_confirm_step' OR req.round_id IS DISTINCT FROM round_id_expected
      OR req.payload->>'hash' IS DISTINCT FROM artifact_hash(p_input)
      OR st->'valid' IS DISTINCT FROM 'true'::jsonb OR st->'confirmationId' IS DISTINCT FROM req.response->'confirmationId'
    THEN RAISE EXCEPTION 'OPC_INFORMATION_CONFLICT'; END IF;
    PERFORM read_skill_package(p_actor_id,p.module_id,p.skill_id,r.revision_id,r.package_hash,NULL)
      FROM artifact_rounds r WHERE r.id=round_id_expected AND r.project_id=project;
    RETURN snapshot_read;
  END IF;

  WITH RECURSIVE ancestors(id) AS (
    SELECT k
    UNION
    SELECT dep FROM ancestors a, jsonb_array_elements(snapshot_read#>'{snapshot,workflow,steps}') s,
      jsonb_array_elements_text(nullif(s->'dependsOn','null')) dep WHERE s->>'id'=a.id
  )
  SELECT coalesce(jsonb_object_agg(id,snapshot_read#>ARRAY['snapshot','steps',id,'version']),'{}')
    INTO upstream FROM ancestors WHERE id<>k;
  SELECT coalesce(jsonb_object_agg(key,(value#>>'{suggestion,executionId}')||':'||(value#>>'{suggestion,hash}')),'{}')
    INTO updates FROM jsonb_each(info->'meta') WHERE value ? 'suggestion';
  IF st->'version' IS DISTINCT FROM p_input->'expectedVersion'
    OR st->'reviewVersion' IS DISTINCT FROM p_input->'expectedReviewVersion'
    OR upstream IS DISTINCT FROM p_input->'upstream' OR updates IS DISTINCT FROM p_input->'updates'
    OR coalesce(nullif(info->'values','null'),'{}') IS DISTINCT FROM p_input->'baseline'
  THEN RAISE EXCEPTION 'OPC_INFORMATION_CONFLICT'; END IF;

  -- Build the same body as stepBody, using the frozen field order and titles. Evidence comes from the locked read.
  SELECT string_agg((f->>'title')||E'\n'||CASE WHEN vals->(f->>'id')->>'status'='deferred'
    THEN '（暂缓确认）' ELSE '' END||(vals->(f->>'id')->>'value'), E'\n\n' ORDER BY ord)
    INTO canonical FROM jsonb_array_elements(info->'schema') WITH ORDINALITY fields(f,ord)
    WHERE coalesce(vals->(f->>'id')->>'value','')<>'';
  IF canonical IS NULL OR EXISTS (SELECT 1 FROM jsonb_array_elements(info->'schema') f
    WHERE (f->>'required')::boolean AND coalesce(vals->(f->>'id')->>'status','') NOT IN ('confirmed','deferred'))
  THEN RAISE EXCEPTION 'OPC_INFORMATION_REQUIRED'; END IF;

  PERFORM opc_information(p_actor_id,draft,k,gen_random_uuid(),(st->>'version')::int,vals);
  saved := artifact_transition(p_actor_id,p.module_id,p.skill_id,'save',project,round_id_expected,gen_random_uuid(),
    jsonb_build_object('stepId',k,'expectedVersion',(st->>'version')::int+1,'body',canonical,'evidenceIds',st->'evidenceIds'));
  SELECT steps->k INTO st FROM artifact_rounds WHERE id=round_id_expected AND project_id=project;
  confirmed := artifact_transition(p_actor_id,p.module_id,p.skill_id,'confirm',project,round_id_expected,gen_random_uuid(),
    jsonb_build_object('stepId',k,'expectedVersion',saved->'version','expectedReviewVersion',st->'reviewVersion'));
  snapshot_read := opc_query(p_actor_id,draft);
  st := snapshot_read#>ARRAY['snapshot','steps',k];
  IF st->'valid' IS DISTINCT FROM 'true'::jsonb OR st->>'body' IS DISTINCT FROM canonical
    OR st->'confirmationId' IS DISTINCT FROM confirmed->'confirmationId'
    OR snapshot_read#>ARRAY['information',k,'values'] IS DISTINCT FROM vals
  THEN RAISE EXCEPTION 'OPC_INFORMATION_CONFLICT'; END IF;
  INSERT INTO artifact_requests(project_id,request_id,round_id,action,payload,response)
    VALUES(project,request,round_id_expected,'opc_confirm_step',jsonb_build_object('hash',artifact_hash(p_input)),confirmed);
  RETURN snapshot_read;
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM IN ('confirmation conflict','dependency review required','save conflict','round closed','invalid content or evidence',
                 'dependency evidence unavailable','invalid direct evidence') THEN
    RAISE EXCEPTION 'OPC_INFORMATION_CONFLICT';
  END IF;
  RAISE;
END $$;
REVOKE ALL ON FUNCTION public.opc_confirm_step(uuid,jsonb) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.opc_confirm_step(uuid,jsonb) TO service_role;
