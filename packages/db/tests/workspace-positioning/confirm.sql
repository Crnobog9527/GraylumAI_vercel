-- Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved.
CREATE FUNCTION ws_test.confirm_input(a uuid) RETURNS jsonb LANGUAGE plpgsql AS $$
DECLARE
  fixture jsonb := ws_test.positioning(a,'Confirm step','test',false);
  project uuid := gen_random_uuid();
  r uuid := gen_random_uuid();
  d uuid := bill2_create_draft(a);
  sid uuid;
  wf jsonb;
  m uuid;
  initial jsonb := '{"version":0,"reviewVersion":0,"valid":false,"body":"","evidenceIds":[],"provenanceIds":[]}';
BEGIN
  INSERT INTO artifact_projects(id,actor_id,module_id,skill_id,work_kind)
    SELECT project,a,module_id,skill_id,'positioning' FROM artifact_projects WHERE id=(fixture->>'project')::uuid RETURNING module_id INTO m;
  wf := '{"steps":[{"id":"s1","information":[{"id":"i1","title":"目标","required":true}]},
      {"id":"s2","dependsOn":["s1"],"information":[{"id":"i1","title":"内容","required":true}]}]}';
  INSERT INTO artifact_rounds(id,project_id,revision_id,package_hash,workflow,workflow_hash,template_hash,state,steps)
    SELECT r,project,revision_id,package_hash,wf,artifact_hash(wf),template_hash,'draft',jsonb_build_object('s1',initial,'s2',initial)
    FROM artifact_rounds WHERE project_id=(fixture->>'project')::uuid;
  INSERT INTO runtime_sessions(actor_id,scope,start_request_id,start_payload)
    VALUES(a,jsonb_build_object('kind','positioning_draft','draftId',d),gen_random_uuid(),'{}') RETURNING id INTO sid;
  INSERT INTO opc_drafts SELECT d,a,project,r,sid,gen_random_uuid(),registration,'manual' FROM opc_drafts WHERE draft_id=(fixture->>'draft')::uuid;
  RETURN jsonb_build_object('draftId',d,'sessionId',sid,'projectId',project,
    'roundId',r,'moduleId',m,'requestId',gen_random_uuid(),'stepId','s1','expectedVersion',0,'expectedReviewVersion',0,
    'upstream','{}'::jsonb,'updates','{}'::jsonb,'baseline','{}'::jsonb,
    'values','{"i1":{"value":"分享陶艺","status":"confirmed","nature":"fact"}}'::jsonb);
END $$;

DO $$
DECLARE
  a uuid := ws_test.actor();
  input jsonb := ws_test.confirm_input(a);
  project uuid := (input->>'projectId')::uuid;
  r uuid := (input->>'roundId')::uuid;
  d uuid := (input->>'draftId')::uuid;
  initial jsonb := (SELECT steps->'s2' FROM artifact_rounds WHERE id=r);
  result jsonb;
  changed jsonb;
BEGIN
  ASSERT (SELECT proconfig @> ARRAY['jit=off'] FROM pg_proc WHERE oid='opc_confirm_step(uuid,jsonb)'::regprocedure);
  ASSERT NOT has_function_privilege('anon','opc_confirm_step(uuid,jsonb)','execute');
  ASSERT NOT has_function_privilege('authenticated','opc_confirm_step(uuid,jsonb)','execute');
  ASSERT has_function_privilege('service_role','opc_confirm_step(uuid,jsonb)','execute');
  BEGIN
    PERFORM opc_confirm_step(ws_test.actor(),input);
    RAISE EXCEPTION 'wrong actor accepted';
  EXCEPTION WHEN raise_exception THEN IF SQLERRM<>'OPC_DENIED' THEN RAISE; END IF; END;
  FOR changed IN SELECT value FROM jsonb_array_elements(jsonb_build_array(
    '{"expectedVersion":1}'::jsonb,'{"expectedReviewVersion":1}'::jsonb,'{"updates":{"i1":"old"}}'::jsonb,
    '{"baseline":{"i1":{}}}'::jsonb,jsonb_build_object('roundId',gen_random_uuid()),
    jsonb_build_object('moduleId',gen_random_uuid()),
    -- Reaches the last transition with an unconfirmed dependency. All writes must roll back.
    '{"stepId":"s2","upstream":{"s1":0}}'::jsonb)) LOOP
    BEGIN
      PERFORM opc_confirm_step(a,input||changed);
      RAISE EXCEPTION 'stale step accepted';
    EXCEPTION WHEN raise_exception THEN IF SQLERRM<>'OPC_INFORMATION_CONFLICT' THEN RAISE; END IF; END;
  END LOOP;
  ASSERT NOT EXISTS(SELECT 1 FROM artifact_requests WHERE project_id=project);
  ASSERT (SELECT steps->'s2' FROM artifact_rounds WHERE id=r)=initial;
  result := opc_confirm_step(a,input);
  ASSERT result#>>'{snapshot,steps,s1,body}'=E'目标\n分享陶艺';
  ASSERT result#>>'{snapshot,steps,s1,valid}'='true';
  ASSERT result#>>'{snapshot,steps,s1,version}'='2';
  ASSERT result#>'{information,s1,values}'=input->'values';
  ASSERT opc_confirm_step(a,input)#>'{snapshot,steps}'=result#>'{snapshot,steps}';
  ASSERT (SELECT count(*) FROM artifact_confirmations WHERE round_id=r)=1;
  BEGIN
    PERFORM opc_confirm_step(a,jsonb_set(input,'{values,i1,value}','"different"'));
    RAISE EXCEPTION 'reused id accepted';
  EXCEPTION WHEN raise_exception THEN IF SQLERRM<>'OPC_INFORMATION_CONFLICT' THEN RAISE; END IF; END;
  changed := input||jsonb_build_object('stepId','s2','requestId',gen_random_uuid(),'expectedReviewVersion',2);
  BEGIN
    PERFORM opc_confirm_step(a,changed||'{"upstream":{"s1":0}}'::jsonb);
    RAISE EXCEPTION 'stale upstream accepted';
  EXCEPTION WHEN raise_exception THEN IF SQLERRM<>'OPC_INFORMATION_CONFLICT' THEN RAISE; END IF; END;
  changed := changed||'{"upstream":{"s1":2}}'::jsonb;
  ASSERT opc_confirm_step(a,changed)#>>'{snapshot,steps,s2,valid}'='true';
  PERFORM opc_information(a,d,'s1',gen_random_uuid(),2,input->'values');
  BEGIN
    PERFORM opc_confirm_step(a,changed);
    RAISE EXCEPTION 'obsolete retry accepted';
  EXCEPTION WHEN raise_exception THEN IF SQLERRM<>'OPC_INFORMATION_CONFLICT' THEN RAISE; END IF; END;
END $$;
