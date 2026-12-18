-- Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved.
-- Additive RPCs. Apply before the new app. Old clients keep report_document. Repeatable via CREATE OR REPLACE.
-- Recovery: roll the app back first, then drop these two functions if necessary. Keep published versions,
-- account links and request receipts. Never revert a successful account selection by deleting a version.
BEGIN;
SET LOCAL lock_timeout = '5s';

CREATE OR REPLACE FUNCTION public.report_account_choices(p_actor_id uuid, p_draft_id uuid)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path TO public, pg_temp AS $$
DECLARE business uuid; bound uuid; choices jsonb; taken jsonb;
BEGIN
 PERFORM bill2_actor(p_actor_id);
 SELECT b.id INTO business FROM opc_drafts d JOIN opc_draft_businesses m USING(draft_id)
 JOIN opc_businesses b ON b.id=m.business_id AND b.actor_id=d.actor_id
 WHERE d.draft_id=p_draft_id AND d.actor_id=p_actor_id AND b.erased_at IS NULL AND b.archived_at IS NULL;
 IF business IS NULL OR opc_draft_readonly(p_actor_id,p_draft_id) THEN RETURN NULL; END IF;
 SELECT account_project_id INTO bound FROM opc_account_strategy_drafts WHERE draft_id=p_draft_id AND actor_id=p_actor_id;
 SELECT coalesce(jsonb_agg(jsonb_build_object('projectId',a.project_id,'platform',a.platform,'name',coalesce(u.display_name,a.account_key),
  'revision',a.revision,'uiRevision',coalesce(u.revision,1)) ORDER BY a.platform,a.account_key),'[]') INTO choices
 FROM opc_accounts a JOIN artifact_projects p ON p.id=a.project_id AND p.actor_id=a.actor_id
 LEFT JOIN opc_account_ui u ON u.account_project_id=a.project_id AND u.actor_id=a.actor_id
 WHERE a.business_id=business AND a.actor_id=p_actor_id AND a.erased_at IS NULL
 AND p.content_deleted_at IS NULL AND p.erased_at IS NULL AND opc_source_allowed(p_actor_id,a.source_version_id)
 AND (bound IS NULL OR bound=a.project_id)
 AND NOT EXISTS(SELECT 1 FROM opc_account_strategy_drafts h JOIN opc_drafts d USING(draft_id)
  JOIN artifact_rounds r ON r.id=d.round_id WHERE h.account_project_id=a.project_id AND h.current
  AND h.draft_id<>p_draft_id AND r.state='draft');
 SELECT coalesce(jsonb_agg(platform),'[]') INTO taken FROM opc_accounts
 WHERE actor_id=p_actor_id AND business_id=business AND erased_at IS NULL;
 RETURN jsonb_build_object('accounts',choices,'bound',bound,'taken',taken);
END $$;

CREATE OR REPLACE FUNCTION public.report_account_finalize(p_actor_id uuid,p_execution_id uuid,p_request_id uuid,
 p_expected_revision bigint,p_expected_body_hash text,p_report_data jsonb,p_target jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path TO public, pg_temp AS $$
DECLARE src jsonb; doc jsonb; did uuid; pid uuid; chosen uuid; vid uuid; business uuid; receipt jsonb;
 ac opc_accounts; binding opc_account_strategy_drafts; old_binding opc_account_strategy_drafts; result jsonb; root uuid;
 receipt_id uuid:=md5('report-account:'||p_request_id::text)::uuid;
BEGIN
 -- Same actor and handoff fences as publish_monitor_account_add. Never upgrade a shared profile lock.
 PERFORM publish_monitor_actor(p_actor_id);
 PERFORM pg_advisory_xact_lock(hashtextextended(p_actor_id::text,107));
 src:=report_document_source(p_actor_id,p_execution_id);
 did:=(src->>'draftId')::uuid; pid:=(src->>'projectId')::uuid;
 IF p_target IS NULL OR jsonb_typeof(p_target)<>'object' THEN RAISE EXCEPTION 'REPORT_ACCOUNT_REQUIRED'; END IF;
 SELECT response INTO receipt FROM artifact_requests WHERE project_id=pid AND request_id=receipt_id AND action='report_account';
 IF FOUND THEN
  IF receipt->>'reportTarget' IS DISTINCT FROM md5(p_target::text) THEN RAISE EXCEPTION 'REPORT_REQUEST_CONFLICT'; END IF;
  RETURN report_document(p_actor_id,p_execution_id,'finalize',p_request_id,p_expected_revision,NULL,p_expected_body_hash,p_report_data)
   || jsonb_build_object('destinationId',receipt->>'destinationId');
 END IF;
 -- A legacy publish has no account receipt. Reusing it must never bind a second destination.
 IF src->>'finalized'='true' THEN RAISE EXCEPTION 'REPORT_ALREADY_FINALIZED'; END IF;
 IF did IS NULL OR opc_draft_readonly(p_actor_id,did) THEN RAISE EXCEPTION 'REPORT_SOURCE_CONFLICT'; END IF;
 PERFORM opc_assert_business_writable(p_actor_id,jsonb_build_object('draftId',did));
 SELECT b.id INTO business FROM opc_draft_businesses m JOIN opc_businesses b ON b.id=m.business_id
 WHERE m.draft_id=did AND b.actor_id=p_actor_id AND b.archived_at IS NULL AND b.erased_at IS NULL FOR UPDATE OF b,m;
 IF business IS NULL THEN RAISE EXCEPTION 'REPORT_ACCOUNT_CONFLICT'; END IF;
 SELECT * INTO binding FROM opc_account_strategy_drafts WHERE draft_id=did AND actor_id=p_actor_id;
 IF p_target->>'kind'='existing' THEN
  chosen:=(p_target->>'projectId')::uuid;
  SELECT * INTO ac FROM opc_accounts WHERE project_id=chosen AND actor_id=p_actor_id AND business_id=business AND erased_at IS NULL FOR UPDATE;
  IF ac.project_id IS NULL OR ac.revision IS DISTINCT FROM (p_target->>'revision')::bigint OR
   (binding.draft_id IS NOT NULL AND (NOT binding.current OR binding.account_project_id<>chosen)) THEN
   RAISE EXCEPTION 'REPORT_ACCOUNT_CONFLICT'; END IF;
  IF NOT EXISTS(SELECT 1 FROM jsonb_array_elements(report_account_choices(p_actor_id,did)->'accounts') x
   WHERE x->>'projectId'=chosen::text AND x->>'uiRevision'=p_target->>'uiRevision') THEN RAISE EXCEPTION 'REPORT_ACCOUNT_CONFLICT'; END IF;
  SELECT * INTO old_binding FROM opc_account_strategy_drafts WHERE account_project_id=chosen AND current FOR UPDATE;
  root:=coalesce(old_binding.root_source_version_id,ac.source_version_id);
 ELSIF p_target->>'kind'='new' AND binding.draft_id IS NULL THEN
  IF coalesce(p_target->>'platform','') NOT IN ('x','youtube','tiktok','instagram','facebook','threads','linkedin','pinterest','bluesky','douyin')
   OR coalesce(p_target->>'account','') !~ '^[a-z0-9][a-z0-9._:-]{0,127}$' THEN RAISE EXCEPTION 'REPORT_ACCOUNT_REQUIRED'; END IF;
 ELSE RAISE EXCEPTION 'REPORT_ACCOUNT_REQUIRED';
 END IF;
 doc:=report_document(p_actor_id,p_execution_id,'finalize',p_request_id,p_expected_revision,NULL,p_expected_body_hash,p_report_data);
 vid:=(doc->>'versionId')::uuid;
 IF vid IS NULL THEN RAISE EXCEPTION 'REPORT_VERSION_CONFLICT'; END IF;
 IF chosen IS NULL THEN
  result:=publish_monitor_account_add(p_actor_id,business,p_target->>'platform',p_target->>'account');
  IF result->>'created' IS DISTINCT FROM 'true' THEN RAISE EXCEPTION 'REPORT_ACCOUNT_CONFLICT'; END IF;
  chosen:=(result->>'accountProjectId')::uuid;
 ELSIF binding.draft_id IS NULL THEN
  -- A prior account-specific draft remains in history. Never replace a pending revision.
  UPDATE opc_account_strategy_drafts SET current=false WHERE account_project_id=chosen AND actor_id=p_actor_id AND current;
  UPDATE opc_accounts SET source_version_id=vid,revision=revision+1 WHERE project_id=chosen AND actor_id=p_actor_id RETURNING * INTO ac;
  INSERT INTO opc_account_strategy_drafts(account_project_id,draft_id,actor_id,root_source_version_id,base_source_version_id,base_account_revision)
   VALUES(chosen,did,p_actor_id,root,vid,ac.revision);
 END IF;
 -- Existing bound revisions are already advanced by artifact_transition. Check the same visibility as the library.
 IF NOT EXISTS(SELECT 1 FROM opc_accounts a WHERE a.project_id=chosen AND a.actor_id=p_actor_id AND a.business_id=business
  AND a.source_version_id=vid AND a.erased_at IS NULL) OR NOT EXISTS(
  SELECT 1 FROM opc_account_strategy_versions(p_actor_id,chosen) WHERE version_id=vid)
 THEN RAISE EXCEPTION 'REPORT_ACCOUNT_CONFLICT'; END IF;
 -- Publish receipts are immutable. Append a separate receipt, without retaining the account name.
 INSERT INTO artifact_requests(project_id,request_id,round_id,action,payload,response)
 VALUES(pid,receipt_id,(src->>'roundId')::uuid,'report_account',jsonb_build_object('publishRequest',p_request_id),
  jsonb_build_object('reportTarget',md5(p_target::text),'destinationId',chosen));
 RETURN doc||jsonb_build_object('destinationId',chosen);
END $$;

REVOKE ALL ON FUNCTION public.report_account_choices(uuid,uuid),
 public.report_account_finalize(uuid,uuid,uuid,bigint,text,jsonb,jsonb) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.report_account_choices(uuid,uuid),
 public.report_account_finalize(uuid,uuid,uuid,bigint,text,jsonb,jsonb) TO service_role;
COMMIT;
