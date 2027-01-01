-- Upgrade an existing database after 0613 in one transaction, before enabling the new client.
-- Stop old local work-version clients first. They still call the two retired RPCs (already revoked on hosted DBs).
-- The deployed first-loop client can still publish and retry with the same account key. Old rows are unchanged.
-- Repeatable by DROP IF EXISTS and complete CREATE OR REPLACE definitions. No data backfill or new grants.
-- On failure roll back the transaction. After commit, disable intake, restore the previous seven definitions
-- and the two retired functions from the prior snapshot, revoke the latter from PUBLIC, anon, authenticated
-- and service_role as in 0598, then drop growth_simulation_scope and revert the client. Keep accounts and works.
-- Only the service RPCs accept the host assertion. The public command schemas reject it.
DROP FUNCTION IF EXISTS public.growth_map_direct(uuid,jsonb);
DROP FUNCTION IF EXISTS public.growth_legacy_preview(uuid,uuid,uuid);

CREATE OR REPLACE FUNCTION public.growth_simulation_scope(a uuid, rid uuid)
 RETURNS boolean LANGUAGE plpgsql STABLE SET search_path TO 'public','pg_temp'
AS $function$
DECLARE cfg jsonb;
BEGIN
 SELECT value::jsonb INTO cfg FROM system_settings WHERE key='workspace_v3';
 IF jsonb_typeof(cfg)='string' THEN cfg:=(cfg#>>'{}')::jsonb; END IF;
 IF cfg->'enabled' IS DISTINCT FROM 'true' OR cfg->'version' IS DISTINCT FROM '1'
  OR cfg-ARRAY['version','enabled','userIds']<>'{}' OR jsonb_typeof(cfg->'userIds') IS DISTINCT FROM 'array'
  OR jsonb_array_length(cfg->'userIds')>50 OR NOT EXISTS(SELECT FROM jsonb_array_elements_text(cfg->'userIds') u WHERE lower(u)=a::text)
  OR EXISTS(SELECT FROM jsonb_array_elements_text(cfg->'userIds') u WHERE u IS NULL OR lower(u)<>u::uuid::text)
 THEN RETURN false; END IF;
 RETURN EXISTS(SELECT FROM artifact_rounds r JOIN artifact_projects pr ON pr.id=r.project_id
  JOIN opc_drafts d ON d.project_id=pr.id AND d.actor_id=a
  JOIN artifact_workflows wf ON wf.id=d.registration AND wf.module_id=pr.module_id AND wf.skill_id=pr.skill_id
  JOIN modules m ON m.id=wf.module_id AND m.active
  WHERE r.id=rid AND pr.actor_id=a AND r.erased_at IS NULL AND pr.erased_at IS NULL AND pr.content_deleted_at IS NULL
    AND wf.enabled AND wf.id='sim-blank-seven' AND wf.module_id='41500000-0000-4000-8000-000000004403'
    AND wf.workflow=r.workflow AND wf.revision_id=r.revision_id AND NOT r.workflow?'reportGeneration');
EXCEPTION WHEN data_exception THEN RETURN false;
END $function$;
REVOKE ALL ON FUNCTION public.growth_simulation_scope(uuid,uuid) FROM PUBLIC,anon,authenticated,service_role;

CREATE OR REPLACE FUNCTION public.artifact_publish_current(p_actor_id uuid, p_module_id uuid, p_skill_id uuid, p_project_id uuid, p_round_id uuid, p_request_id uuid, p_expected_steps jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE saved jsonb; did uuid; b uuid; snapshot jsonb; actual jsonb; payload jsonb:=jsonb_build_object('expectedSteps',p_expected_steps);
BEGIN
 PERFORM growth_position_fence(p_actor_id,p_project_id,NULL,NULL);
 -- V2-5: the positioning draft's session row first (see artifact_transition); then account -> project, as before.
 PERFORM 1 FROM runtime_sessions s JOIN opc_drafts d ON d.session_id=s.id
   WHERE d.project_id=p_project_id AND d.actor_id=p_actor_id AND s.actor_id=p_actor_id FOR UPDATE OF s;
 -- Account edits and publication share account -> project lock order.
 PERFORM 1 FROM opc_accounts acct JOIN (SELECT * FROM opc_account_strategy_drafts WHERE ownership='revision') draft_binding ON draft_binding.account_project_id=acct.project_id JOIN opc_drafts d ON d.draft_id=draft_binding.draft_id
  WHERE d.project_id=p_project_id AND d.round_id=p_round_id AND acct.actor_id=p_actor_id FOR UPDATE OF acct;
 PERFORM 1 FROM artifact_projects WHERE id=p_project_id FOR UPDATE;
 snapshot:=artifact_transition(p_actor_id,p_module_id,p_skill_id,'read',p_project_id,p_round_id);
 IF NOT EXISTS(SELECT 1 FROM artifact_requests WHERE project_id=p_project_id AND request_id=p_request_id) THEN
  SELECT jsonb_object_agg(key,jsonb_build_object('version',value->'version','reviewVersion',value->'reviewVersion')) INTO actual FROM jsonb_each(snapshot->'steps');
  IF actual IS DISTINCT FROM p_expected_steps THEN RAISE EXCEPTION 'publication conflict'; END IF;
 END IF;
 saved:=artifact_transition(p_actor_id,p_module_id,p_skill_id,'publish',p_project_id,p_round_id,p_request_id,payload);
 -- Workbench has already authenticated the host and actor. Do not touch paid reports,
 -- derived versions, a superseded draft or a brand with an existing platform account.
 IF EXISTS(SELECT FROM artifact_rounds WHERE id=p_round_id AND workflow->>'id'='sim-blank-seven') THEN
  IF NOT growth_simulation_scope(p_actor_id,p_round_id) THEN RAISE EXCEPTION 'ARTIFACT_DENIED' USING ERRCODE='42501'; END IF;
  SELECT d.draft_id,o.id INTO did,b FROM opc_drafts d JOIN opc_draft_businesses m USING(draft_id)
   JOIN opc_businesses o ON o.id=m.business_id AND o.actor_id=p_actor_id
   WHERE d.actor_id=p_actor_id AND d.project_id=p_project_id AND d.round_id=p_round_id
    AND o.current_source_version_id=(saved->>'versionId')::uuid AND o.strategy_version IS NULL
    AND NOT EXISTS(SELECT FROM opc_accounts ac WHERE ac.business_id=o.id AND ac.platform='youtube' AND ac.erased_at IS NULL);
  IF did IS NOT NULL THEN
   -- Same fixed key as attachDraftAccount / attachAccountKey. The actor lock covers publication and account creation.
   PERFORM publish_monitor_account_add(p_actor_id,b,'youtube','youtube-'||left(did::text,8));
  END IF;
 END IF;
 RETURN saved;
END $function$;
CREATE OR REPLACE FUNCTION public.growth_position_preview(a uuid, p jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE b uuid:=(p->>'businessId')::uuid; ch jsonb:=p->'change'; op text:=ch->>'action';
 candidate artifact_rounds; project artifact_projects; draft opc_drafts; rv artifact_requests;
 inv jsonb; row_data jsonb; src uuid; account_id uuid; mode text; projected jsonb; patch jsonb;
 affected jsonb:='[]'; selected jsonb:=coalesce(ch->'include','[]'); conflict boolean; report jsonb;
 previous growth_strategy_bindings; old growth_account_profile_versions; action_data jsonb; reason text; fields jsonb; base jsonb;
 host_ok boolean:=coalesce(p->'simulationActor'=to_jsonb(a),false);
BEGIN
 p:=p-'simulationActor';
 IF jsonb_typeof(p) IS DISTINCT FROM 'object' OR p-ARRAY['businessId','change']<>'{}' OR octet_length(p::text)>95000
  OR jsonb_typeof(ch) IS DISTINCT FROM 'object' OR op IS NULL OR op NOT IN ('read','enable','profile','undoProfile','undoBinding','add','bind','brand','publish','review','workflow')
  OR jsonb_typeof(selected)<>'array' OR jsonb_array_length(selected)>32
  OR jsonb_array_length(selected)<>(SELECT count(DISTINCT value) FROM jsonb_array_elements_text(selected))
  OR ch-(CASE op WHEN 'read' THEN ARRAY['action'] WHEN 'enable' THEN ARRAY['action']
   WHEN 'add' THEN ARRAY['action','account','platform'] WHEN 'profile' THEN ARRAY['action','accountId','profile']
   WHEN 'undoProfile' THEN ARRAY['action','accountId','profileId']
   WHEN 'undoBinding' THEN ARRAY['action','accountId','bindingId']
   WHEN 'bind' THEN ARRAY['action','accountId','mode','overrides','reviewed']
   WHEN 'brand' THEN ARRAY['action','sourceId','overrides','include','reviewed']
   WHEN 'review' THEN ARRAY['action','draftId','revisionId','diffHash']
   WHEN 'workflow' THEN ARRAY['action','draftId','roundId','expectedSteps']
   ELSE ARRAY['action','executionId','revision','bodyHash','include'] END)<>'{}'
 THEN PERFORM growth_refuse('GROWTH_INPUT_INVALID'); END IF;
 inv:=growth_position_inventory(a,b);
 IF op='read' THEN RETURN inv; END IF;
 IF EXISTS(SELECT FROM artifact_versions v JOIN artifact_rounds r ON r.id=v.round_id
  WHERE v.id::text=inv->>'brandId' AND r.workflow->>'id'='sim-blank-seven'
   AND (NOT host_ok OR NOT growth_simulation_scope(a,r.id))) THEN PERFORM growth_refuse('GROWTH_POSITIONING_REQUIRED'); END IF;
 IF (inv->>'enabled')::boolean=(op='enable') THEN PERFORM growth_refuse('GROWTH_VERSION_CONFLICT'); END IF;
 src:=(inv->>'brandId')::uuid;
 IF inv->'brandUnavailable'='true' AND op NOT IN ('publish','workflow','review') THEN PERFORM growth_refuse('GROWTH_POSITIONING_REQUIRED'); END IF;
 IF op='enable' AND EXISTS(SELECT FROM jsonb_array_elements(inv->'accounts') x WHERE x->>'pendingDraftId' IS NOT NULL)
  THEN PERFORM growth_refuse('GROWTH_POSITIONING_REQUIRED'); END IF;
 IF op IN ('profile','undoProfile','bind','undoBinding') THEN
  account_id:=(ch->>'accountId')::uuid;
  SELECT x INTO row_data FROM jsonb_array_elements(inv->'accounts') x WHERE x->>'id'=account_id::text;
  IF row_data IS NULL OR (row_data->>'sourceId' IS NULL AND NOT (op='bind' AND ch->>'mode' IS NOT DISTINCT FROM 'follow'
   AND row_data->'canReplace'='true')) THEN PERFORM growth_refuse('GROWTH_NOT_FOUND'); END IF;
  IF op='undoBinding' THEN
   SELECT * INTO previous FROM growth_strategy_bindings WHERE actor_id=a AND business_id=b AND account_project_id=account_id
    AND id::text=row_data->>'previousBindingId';
   IF previous.id IS NULL OR row_data->>'bindingId' IS DISTINCT FROM ch->>'bindingId'
    THEN PERFORM growth_refuse('GROWTH_VERSION_CONFLICT'); END IF;
  ELSIF op='undoProfile' THEN
   SELECT * INTO old FROM growth_account_profile_versions WHERE actor_id=a AND business_id=b AND account_project_id=account_id
    AND id::text=row_data->>'previousProfileId';
   IF row_data->>'profileId' IS DISTINCT FROM ch->>'profileId' OR old.id IS NULL THEN PERFORM growth_refuse('GROWTH_VERSION_CONFLICT'); END IF;
   IF EXISTS(SELECT FROM growth_account_profile_versions pr WHERE pr.request_id=(SELECT request_id FROM growth_account_profile_versions WHERE id::text=ch->>'profileId')
    AND pr.actor_id=a AND pr.business_id=b AND pr.account_project_id<>account_id AND EXISTS(
     SELECT FROM growth_account_profile_versions newer WHERE newer.account_project_id=pr.account_project_id AND newer.seq>pr.seq AND newer.request_id<>pr.request_id))
    THEN PERFORM growth_refuse('GROWTH_VERSION_CONFLICT'); END IF;
   action_data:=jsonb_build_object('name',old.display_name,'bio',growth_position_bio(old),'assignment',old.assignment,'directions',old.directions);
  ELSIF op='profile' THEN
   action_data:=ch->'profile';
   IF action_data IS NULL OR jsonb_typeof(action_data)<>'object' OR action_data='{}' THEN PERFORM growth_refuse('GROWTH_INPUT_INVALID'); END IF;
   IF action_data?'readName' THEN
    IF action_data<>'{"readName":true}' OR row_data->>'authorizedName' IS NULL THEN PERFORM growth_refuse('GROWTH_NOT_FOUND'); END IF;
    action_data:=jsonb_build_object('name',row_data->'authorizedName');
   ELSIF action_data->'suggest'='true' THEN
    IF action_data<>'{"suggest":true}' THEN PERFORM growth_refuse('GROWTH_INPUT_INVALID'); END IF;
    action_data:=jsonb_build_object('name',left((SELECT name FROM opc_businesses WHERE id=b)||' · '||(row_data->>'platform'),120),
     'bio',left(coalesce((SELECT x->>'value' FROM jsonb_array_elements(row_data->'fields') x WHERE x->>'value'<>'' LIMIT 1),
     left((SELECT name FROM opc_businesses WHERE id=b)||' · '||(row_data->>'platform'),120)),500));
   END IF;
  ELSE
   IF coalesce(ch->>'mode','') NOT IN ('follow','adapt','independent') OR row_data->>'reason' IN ('multiple','draft','unresolved','conflict')
    OR (ch->>'mode'='independent' AND (row_data->>'mode' IS DISTINCT FROM 'independent' AND NOT ch?'overrides'))
    OR (ch->>'mode'='follow' AND ch?'overrides') THEN PERFORM growth_refuse('GROWTH_POSITIONING_REQUIRED'); END IF;
  END IF;
 ELSIF op='brand' THEN
  src:=(ch->>'sourceId')::uuid;
  IF EXISTS(SELECT FROM artifact_versions v JOIN opc_drafts d ON d.project_id=v.project_id JOIN artifact_rounds r ON r.id=d.round_id
    WHERE v.id=src AND d.actor_id=a AND r.state='draft') THEN PERFORM growth_refuse('GROWTH_VERSION_CONFLICT'); END IF;
  IF NOT EXISTS(SELECT FROM jsonb_array_elements(inv->'history') x WHERE x->>'id'=src::text)
   OR (src=(inv->>'brandId')::uuid AND coalesce(ch->'overrides','{}')='{}') THEN PERFORM growth_refuse('GROWTH_POSITIONING_REQUIRED'); END IF;
 ELSIF op IN ('review','workflow') THEN
  SELECT d.* INTO draft FROM opc_drafts d JOIN opc_draft_businesses m USING(draft_id)
   WHERE d.actor_id=a AND d.draft_id::text=ch->>'draftId' AND m.business_id=b
    AND NOT EXISTS(SELECT FROM opc_account_strategy_drafts q WHERE q.draft_id=d.draft_id AND q.ownership<>'delivery');
  IF draft.draft_id IS NULL OR opc_draft_readonly(a,draft.draft_id) OR NOT bill2_scope_allowed(a,
   jsonb_build_object('kind','positioning_draft','draftId',draft.draft_id)) THEN PERFORM growth_refuse('GROWTH_NOT_FOUND'); END IF;
  SELECT * INTO project FROM artifact_projects WHERE id=draft.project_id AND actor_id=a AND erased_at IS NULL AND content_deleted_at IS NULL;
  SELECT * INTO candidate FROM artifact_rounds WHERE project_id=project.id AND id=draft.round_id AND erased_at IS NULL;
  IF candidate.id IS NULL OR (candidate.workflow->>'id'='sim-blank-seven'
   AND (NOT host_ok OR NOT growth_simulation_scope(a,candidate.id))) THEN PERFORM growth_refuse('GROWTH_NOT_FOUND'); END IF;
  action_data:=jsonb_build_object('projectId',project.id,'moduleId',project.module_id,'skillId',project.skill_id,'roundId',candidate.id);
  IF op='review' THEN
   SELECT * INTO rv FROM artifact_requests WHERE project_id=project.id AND request_id::text=ch->>'revisionId'
    AND action='report_revision' AND erased_at IS NULL AND payload->>'draftId'=draft.draft_id::text;
   IF rv.request_id IS NOT NULL AND rv.round_id<>candidate.id THEN
    IF report_revision_state(project.id,rv)->>'decision' IS NOT NULL THEN RAISE EXCEPTION 'REPORT_REVISION_DECIDED'; END IF;
    RAISE EXCEPTION 'REPORT_REVISION_STALE';
   END IF;
   IF rv.request_id IS NULL OR candidate.state<>'published' OR rv.response->>'diffHash' IS DISTINCT FROM ch->>'diffHash'
    OR NOT growth_position_source(a,b,(rv.payload->>'sourceVersionId')::uuid)
    OR NOT report_revision_readable(a,project.id,rv) OR report_revision_state(project.id,rv)->>'decision' IS NOT NULL
    THEN PERFORM growth_refuse('GROWTH_VERSION_CONFLICT'); END IF;
   action_data:=action_data||jsonb_build_object('body',rv.payload->'body','changes',rv.response#>'{diff,changes}');
  ELSE
   IF candidate.state<>'draft' OR candidate.id::text IS DISTINCT FROM ch->>'roundId' OR candidate.workflow?'reportGeneration'
    OR EXISTS(SELECT FROM jsonb_each(candidate.steps) st WHERE st.value->'valid' IS DISTINCT FROM 'true')
    OR ch->'expectedSteps' IS DISTINCT FROM (SELECT jsonb_object_agg(key,jsonb_build_object('version',value->'version',
      'reviewVersion',value->'reviewVersion')) FROM jsonb_each(candidate.steps))
    THEN PERFORM growth_refuse('GROWTH_VERSION_CONFLICT'); END IF;
  END IF;
 ELSIF op='publish' THEN
  report:=report_document_source(a,(ch->>'executionId')::uuid);
  IF report->>'candidate' IS DISTINCT FROM 'true' OR report->>'bodyHash' IS DISTINCT FROM ch->>'bodyHash'
   OR report->'revision' IS DISTINCT FROM ch->'revision' OR report->>'finalized'='true'
   OR NOT EXISTS(SELECT FROM opc_drafts d JOIN opc_draft_businesses m USING(draft_id)
    WHERE d.draft_id::text=report->>'draftId' AND d.actor_id=a AND m.business_id=b
    AND NOT EXISTS(SELECT FROM opc_account_strategy_drafts q WHERE q.draft_id=d.draft_id AND q.ownership<>'delivery'))
   THEN PERFORM growth_refuse('GROWTH_POSITIONING_REQUIRED'); END IF;
  action_data:=jsonb_build_object('roundId',report->'roundId','body',report->'body');
 ELSIF op='add' THEN
  IF EXISTS(SELECT FROM opc_accounts ac WHERE ac.actor_id=a AND ac.platform=ch->>'platform'
    AND ac.account_key=ch->>'account' AND ac.erased_at IS NULL) THEN PERFORM growth_refuse('GROWTH_VERSION_CONFLICT'); END IF;
  IF coalesce(ch->>'platform','') NOT IN ('youtube','instagram','tiktok','x','facebook','threads','linkedin','pinterest','bluesky','douyin')
   OR coalesce(ch->>'account','') !~ '^[a-z0-9][a-z0-9._:-]{0,127}$'
   OR EXISTS(SELECT FROM jsonb_array_elements(inv->'accounts') x WHERE x->>'platform'=ch->>'platform')
  THEN PERFORM growth_refuse('GROWTH_INPUT_INVALID'); END IF;
 END IF;
 IF ch?'overrides' AND (ch->'reviewed' IS DISTINCT FROM 'true' OR (jsonb_array_length(coalesce(ch#>'{overrides,fields}','[]'))=0
  AND jsonb_array_length(coalesce(ch#>'{overrides,paragraphs}','[]'))=0)) THEN PERFORM growth_refuse('GROWTH_INPUT_INVALID'); END IF;
 IF op='brand' THEN
  base:=growth_project_position(src,coalesce(ch->'overrides','{}'));
  action_data:=jsonb_build_object('fields',base->'fields','needsReview',base->'needsReview','body',base#>'{report,body}','textEdited',base#>'{report,data,textEdited}');
 END IF;
 FOR row_data IN SELECT * FROM jsonb_array_elements(inv->'accounts') LOOP
  mode:=row_data->>'mode';reason:=row_data->>'reason';conflict:=false;fields:=NULL;projected:=NULL;
  IF op='undoBinding' THEN
   CONTINUE WHEN row_data->>'id'<>account_id::text;
   mode:=previous.mode;fields:=growth_position_fields(previous.effective_version_id);
   projected:=growth_project_position(previous.effective_version_id,'{}');
  ELSIF op='bind' THEN
   CONTINUE WHEN row_data->>'id'<>account_id::text;
   mode:=ch->>'mode';patch:=coalesce(ch->'overrides','{}');
   IF mode='follow' THEN fields:=inv->'fields';
   ELSIF mode='adapt' OR ch?'overrides' THEN
    IF NOT ch?'overrides' THEN PERFORM growth_refuse('GROWTH_INPUT_INVALID'); END IF;
    projected:=growth_project_position(CASE WHEN mode='independent' AND row_data->>'mode'='independent'
     THEN (row_data->>'sourceId')::uuid ELSE src END,patch);fields:=projected->'fields';
   ELSE fields:=row_data->'fields'; END IF;
  ELSIF op IN ('brand','publish','review','workflow') THEN
   IF mode IS NULL AND reason IS DISTINCT FROM 'unavailable' AND EXISTS(SELECT FROM growth_strategy_bindings l WHERE l.id::text=row_data->>'bindingId'
    AND l.mode='follow') THEN PERFORM growth_refuse('GROWTH_VERSION_CONFLICT'); END IF;
   IF mode='follow' AND row_data->>'bindingId' IS NOT NULL THEN
    IF reason IS NOT NULL THEN PERFORM growth_refuse('GROWTH_VERSION_CONFLICT'); END IF;
    fields:=base->'fields';
   ELSIF mode='adapt' AND row_data->>'bindingId' IS NOT NULL THEN
    BEGIN
     IF op<>'brand' OR reason IS NOT NULL THEN conflict:=true;
     ELSE
      projected:=growth_project_position(src,row_data->'overrides',base);
      fields:=projected->'fields';
     END IF;
    EXCEPTION WHEN SQLSTATE 'PT409' OR invalid_parameter_value THEN conflict:=true; END;
   ELSE fields:=row_data->'fields';conflict:=reason IS NOT NULL; END IF;
  ELSIF op IN ('profile','undoProfile') THEN
   CONTINUE WHEN row_data->>'id'<>account_id::text AND NOT (coalesce(action_data->>'assignment','')='primary' AND row_data->>'assignment'='primary')
    AND NOT (op='undoProfile' AND EXISTS(SELECT FROM growth_account_profile_versions pr WHERE pr.account_project_id::text=row_data->>'id'
      AND pr.actor_id=a AND pr.request_id=(SELECT request_id FROM growth_account_profile_versions WHERE id::text=ch->>'profileId')));
  ELSIF op='enable' THEN conflict:=reason IS NOT NULL;
  ELSE CONTINUE;
  END IF;
  affected:=affected||jsonb_build_object('accountId',row_data->'id','mode',mode,'conflict',conflict,'fields',fields,
   'needsReview',projected->'needsReview','body',projected#>'{report,body}','textEdited',projected#>'{report,data,textEdited}',
   'apply',CASE WHEN op IN ('brand','publish','review','workflow') THEN coalesce((mode='follow' AND row_data->>'bindingId' IS NOT NULL)
     OR selected?(row_data->>'id'),false) ELSE NOT conflict END);
 END LOOP;
 IF EXISTS(SELECT FROM jsonb_array_elements_text(selected) id WHERE NOT EXISTS(SELECT FROM jsonb_array_elements(affected) x
  WHERE x->>'accountId'=id AND x->>'mode' IN ('adapt','independent') AND x->'conflict'='false')) THEN
  PERFORM growth_refuse('GROWTH_POSITIONING_REQUIRED'); END IF;
 inv:=inv||jsonb_build_object('affected',affected,'proposal',action_data);
 RETURN inv||jsonb_build_object('previewHash',artifact_hash(jsonb_build_object('view',inv,'change',ch)));
END $function$;
CREATE OR REPLACE FUNCTION public.growth_position_confirm(a uuid, p jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE b uuid:=(p->>'businessId')::uuid; req uuid:=(p->>'requestId')::uuid; ch jsonb:=p->'change'; op text:=ch->>'action';
 previous growth_strategy_bindings; checked jsonb:=p->'checkedReport'; prior jsonb; inv jsonb; x jsonb; mode text; c uuid; src uuid; patch jsonb; proposal jsonb; bid uuid;
 v uuid; saved jsonb; counts int:=0; refs uuid[]:='{}'; rev jsonb; done jsonb; before_count int; preview text:=p->>'previewHash';
 host_ok boolean:=coalesce(p->'simulationActor'=to_jsonb(a),false);
BEGIN
 PERFORM set_config('graylum.simulation_actor','',true);
 p:=p-'simulationActor';
 -- Strategy metadata is calculated server-side. Its validation time is not part of the client request.
 IF op='publish' THEN p:=p-'checkedReport';

 END IF;
 IF req IS NULL OR b IS NULL OR op='read' OR p-ARRAY['businessId','requestId','previewHash','change']<>'{}' THEN
  PERFORM growth_refuse('GROWTH_INPUT_INVALID'); END IF;
 PERFORM growth_position_lock(a,b);
 prior:=growth_begin(a,p,'position');
 IF prior IS NOT NULL THEN
  PERFORM set_config('graylum.simulation_actor','',true);
  RETURN growth_position_receipt(a,b,req);
 END IF;
 IF op NOT IN ('review','workflow') AND (op<>'publish' OR ch->'include' IS DISTINCT FROM '[]') THEN PERFORM report_membership_check(a); END IF;
 IF host_ok THEN PERFORM set_config('graylum.simulation_actor',a::text,true); END IF;
 inv:=growth_position_preview(a,(p-ARRAY['requestId','previewHash'])||
  CASE WHEN host_ok THEN jsonb_build_object('simulationActor',a) ELSE '{}'::jsonb END);
 IF preview IS NULL OR preview IS DISTINCT FROM inv->>'previewHash' THEN PERFORM growth_refuse('GROWTH_VERSION_CONFLICT'); END IF;
 src:=(inv->>'brandId')::uuid;proposal:=inv->'proposal';
 SELECT count(*) INTO before_count FROM growth_strategy_bindings WHERE actor_id=a AND business_id=b AND current;
 refs:=CASE WHEN inv->'brandUnavailable'='true' THEN ARRAY[]::uuid[] ELSE ARRAY[src] END; c:=(ch->>'accountId')::uuid;
 IF op='enable' THEN
  UPDATE opc_businesses SET strategy_version=1 WHERE actor_id=a AND id=b AND strategy_version IS NULL;
  IF NOT FOUND THEN PERFORM growth_refuse('GROWTH_VERSION_CONFLICT'); END IF;
 ELSIF op='add' THEN
  PERFORM set_config('graylum.position_add',b::text,true);
  saved:=publish_monitor_account_add(a,b,ch->>'platform',ch->>'account');
  PERFORM set_config('graylum.position_add','',true);
  IF saved->'created' IS DISTINCT FROM 'true' THEN PERFORM growth_refuse('GROWTH_VERSION_CONFLICT'); END IF;
  c:=(saved->>'accountProjectId')::uuid;
  bid:=growth_bind_position(a,b,c,'follow','{}',req,op);counts:=1;refs:=refs||c;
 ELSIF op IN ('profile','undoProfile') THEN
  IF ch#>'{profile,readName}'='true' THEN
   PERFORM 1 FROM social_connections sc WHERE sc.id::text=(SELECT j->>'connectionId' FROM jsonb_array_elements(inv->'accounts') j WHERE j->>'id'=c::text)
     AND sc.actor_id=a AND sc.business_id=b AND sc.account_project_id=c AND sc.role='own' AND sc.status='connected' AND sc.consent_read
     AND btrim(sc.display_hint)=proposal->>'name' FOR SHARE;
   IF NOT FOUND THEN PERFORM growth_refuse('GROWTH_VERSION_CONFLICT'); END IF;
  END IF;
  bid:=growth_save_profile(a,b,c,req,CASE WHEN op='profile' THEN ch->'profile' ELSE proposal END);
  IF op='undoProfile' THEN
   UPDATE growth_account_profile_versions pr SET sources=old.sources FROM growth_account_profile_versions old
    WHERE pr.id=bid AND old.id::text=(SELECT j->>'previousProfileId' FROM jsonb_array_elements(inv->'accounts') j WHERE j->>'id'=c::text)
     AND old.actor_id=a AND old.account_project_id=c;
   FOR rev IN SELECT jsonb_build_object('id',pr.account_project_id,'assignment',prev.assignment)
    FROM growth_account_profile_versions pr JOIN growth_account_profile_versions prev ON prev.id=pr.previous_id
    WHERE pr.actor_id=a AND pr.business_id=b AND pr.account_project_id<>c AND pr.request_id=
     (SELECT request_id FROM growth_account_profile_versions WHERE id::text=ch->>'profileId') LOOP
    PERFORM growth_save_profile(a,b,(rev->>'id')::uuid,req,jsonb_build_object('assignment',rev->>'assignment'));
   END LOOP;
  END IF;
  refs:=refs||ARRAY(SELECT DISTINCT account_project_id FROM growth_account_profile_versions WHERE request_id=req AND actor_id=a);
 ELSIF op='brand' THEN
  src:=growth_derive_position(a,b,NULL,(ch->>'sourceId')::uuid,coalesce(ch->'overrides','{}'),req,preview);
  refs:=refs||src||(ch->>'sourceId')::uuid;
 ELSIF op IN ('review','workflow') THEN
  IF op='review' THEN
   PERFORM set_config('graylum.position_review',ch->>'revisionId',true);
   saved:=report_revision(a,(ch->>'draftId')::uuid,'apply',req,(ch->>'revisionId')::uuid,NULL,NULL,NULL,ch->>'diffHash');
   PERFORM set_config('graylum.position_review','',true);
  ELSE
   PERFORM set_config('graylum.position_round',proposal->>'roundId',true);
   saved:=artifact_publish_current(a,(proposal->>'moduleId')::uuid,(proposal->>'skillId')::uuid,
    (proposal->>'projectId')::uuid,(proposal->>'roundId')::uuid,req,ch->'expectedSteps');
  END IF;
  PERFORM set_config('graylum.position_round','',true);
  src:=(saved->>'versionId')::uuid;refs:=refs||src;
 ELSIF op='publish' THEN
  PERFORM set_config('graylum.position_round',proposal->>'roundId',true);
  saved:=report_document(a,(ch->>'executionId')::uuid,'finalize',req,(ch->>'revision')::bigint,NULL,ch->>'bodyHash',checked);
  PERFORM set_config('graylum.position_round','',true);
  src:=(saved->>'versionId')::uuid;refs:=refs||src;
 END IF;
 IF NOT growth_position_source(a,b,src) OR NOT EXISTS(SELECT FROM opc_businesses WHERE id=b AND actor_id=a AND current_source_version_id=src)
  THEN PERFORM growth_refuse('GROWTH_VERSION_CONFLICT'); END IF;
 IF op IN ('enable','brand','publish','review','workflow','bind','undoBinding') THEN
  FOR x IN SELECT j FROM jsonb_array_elements(inv->'affected') j WHERE j->'apply'='true'
   ORDER BY CASE j->>'mode' WHEN 'follow' THEN 1 WHEN 'adapt' THEN 2 ELSE 3 END,j->>'accountId' LOOP
   c:=(x->>'accountId')::uuid;mode:=x->>'mode';
   SELECT y INTO rev FROM jsonb_array_elements(inv->'accounts') y WHERE y->>'id'=c::text;
   patch:=CASE WHEN op='bind' THEN coalesce(ch->'overrides','{}') ELSE rev->'overrides' END;
   IF op='undoBinding' THEN
    SELECT * INTO previous FROM growth_strategy_bindings WHERE actor_id=a AND business_id=b AND account_project_id=c
     AND id::text=rev->>'previousBindingId';
    IF previous.mode='independent' AND EXISTS(SELECT FROM growth_strategy_bindings cur
     WHERE cur.id::text=rev->>'bindingId' AND cur.draft_id=previous.draft_id AND cur.effective_version_id<>previous.effective_version_id) THEN
    -- Undo an edit by publishing a fresh round, never by rewinding a published draft.
    v:=growth_derive_position(a,b,c,previous.effective_version_id,'{}',req,preview);
    IF growth_position_fields(v) IS DISTINCT FROM x->'fields' OR (SELECT report#>>'{generatedReport,body}' FROM artifact_versions WHERE id=v)
     IS DISTINCT FROM x->>'body' THEN PERFORM growth_refuse('GROWTH_VERSION_CONFLICT'); END IF;
   ELSIF previous.mode<>'follow' THEN
     UPDATE opc_account_strategy_drafts SET current=false WHERE actor_id=a AND account_project_id=c AND ownership='revision' AND current;
     UPDATE opc_account_strategy_drafts q SET current=true,
      base_account_revision=(SELECT revision+1 FROM opc_accounts WHERE project_id=c AND actor_id=a) WHERE q.actor_id=a AND q.account_project_id=c AND q.ownership='revision'
      AND q.draft_id=previous.draft_id AND q.base_source_version_id=previous.effective_version_id;
     IF NOT FOUND THEN PERFORM growth_refuse('GROWTH_VERSION_CONFLICT'); END IF;
     UPDATE opc_accounts SET source_version_id=previous.effective_version_id,revision=revision+1 WHERE project_id=c AND actor_id=a;
    END IF;
    patch:=previous.overrides;
   ELSIF mode='adapt' OR (mode='independent' AND op='bind' AND ch?'overrides') THEN
    v:=growth_derive_position(a,b,c,CASE WHEN mode='independent' AND rev->>'mode'='independent'
     THEN (rev->>'sourceId')::uuid ELSE src END,patch,req,preview);
    IF growth_position_fields(v) IS DISTINCT FROM x->'fields' OR (SELECT report#>>'{generatedReport,body}' FROM artifact_versions WHERE id=v)
     IS DISTINCT FROM x->>'body' THEN PERFORM growth_refuse('GROWTH_VERSION_CONFLICT'); END IF;
   END IF;
   bid:=growth_bind_position(a,b,c,mode,CASE WHEN mode='adapt' THEN patch ELSE '{}' END,req,op);
   refs:=refs||c||(SELECT effective_version_id FROM growth_strategy_bindings WHERE id=bid);counts:=counts+1;
  END LOOP;
 END IF;
 done:=jsonb_build_object('requestId',req,'brandId',src,'applied',counts,'previousCount',before_count,
  'currentCount',(SELECT count(*) FROM growth_strategy_bindings WHERE actor_id=a AND business_id=b AND current));
 PERFORM growth_done(a,p,'position',done);
 UPDATE growth_requests SET durable=true,object_ids=refs WHERE actor_id=a AND request_id=req;
 PERFORM set_config('graylum.simulation_actor','',true);
 RETURN done;
END $function$;
CREATE OR REPLACE FUNCTION public.growth_derive_position(a uuid, b uuid, c uuid, v uuid, patch jsonb, req uuid, preview text)
 RETURNS uuid
 LANGUAGE plpgsql
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE ac opc_accounts; p artifact_projects; d opc_drafts; src artifact_versions; r artifact_rounds;
 pid uuid; rid uuid:=gen_random_uuid(); ticket uuid:=gen_random_uuid(); ev uuid:=gen_random_uuid();
 edit jsonb; states jsonb; st jsonb; new_scope jsonb; evidence jsonb; k text; step jsonb;
 did uuid; kind text; pass int; result jsonb; ids jsonb; ctx jsonb; previous uuid; own boolean;
BEGIN
 IF NOT growth_position_source(a,b,v) THEN PERFORM growth_refuse('GROWTH_POSITIONING_REQUIRED'); END IF;
 SELECT * INTO src FROM artifact_versions WHERE id=v;
 SELECT * INTO p FROM artifact_projects WHERE id=src.project_id AND actor_id=a;
 SELECT * INTO d FROM opc_drafts WHERE project_id=p.id AND actor_id=a;
 SELECT * INTO r FROM artifact_rounds WHERE id=src.round_id AND state='published';
 own:=EXISTS(SELECT FROM opc_account_strategy_drafts q WHERE q.draft_id=d.draft_id AND q.ownership<>'delivery')
  OR EXISTS(SELECT FROM artifact_requests h WHERE h.project_id=p.id AND h.action='opc_account_inherit');
 IF (own AND c IS NULL)
  OR (r.workflow->>'id'='sim-blank-seven' AND
    (current_setting('graylum.simulation_actor',true) IS DISTINCT FROM a::text OR NOT growth_simulation_scope(a,r.id)))
  OR src.report_hash IS DISTINCT FROM artifact_hash(src.report)
 THEN PERFORM growth_refuse('GROWTH_POSITIONING_REQUIRED'); END IF;
 PERFORM artifact_validate_workflow(r.workflow,read_skill_package(a,p.module_id,p.skill_id,r.revision_id,r.package_hash,NULL));
 edit:=growth_project_position(v,patch);states:=edit->'steps';
 IF c IS NOT NULL THEN
  kind:='adapt';
  SELECT * INTO ac FROM opc_accounts WHERE actor_id=a AND business_id=b AND project_id=c AND erased_at IS NULL FOR UPDATE;
  IF ac.project_id IS NULL OR (NOT own AND v IS DISTINCT FROM (SELECT current_source_version_id FROM opc_businesses WHERE id=b))
   OR EXISTS(SELECT FROM opc_account_strategy_drafts q JOIN opc_drafts dd USING(draft_id) JOIN artifact_rounds rr ON rr.id=dd.round_id
    WHERE q.account_project_id=c AND rr.erased_at IS NULL AND (q.ownership='unresolved' OR q.current AND rr.state='draft'))
  THEN PERFORM growth_refuse('GROWTH_VERSION_CONFLICT'); END IF;
 END IF;
 IF c IS NOT NULL AND NOT own THEN
  pid:=gen_random_uuid();
  new_scope:=runtime_start(a,gen_random_uuid(),jsonb_build_object('scope',jsonb_build_object('kind','positioning_draft')));
  did:=(new_scope#>>'{scope,draftId}')::uuid;
  INSERT INTO artifact_projects(id,actor_id,module_id,skill_id,work_kind) VALUES(pid,a,p.module_id,p.skill_id,'positioning');
  INSERT INTO opc_drafts VALUES(did,a,pid,rid,(new_scope->>'sessionId')::uuid,gen_random_uuid(),d.registration,'mentor');
  INSERT INTO opc_draft_businesses VALUES(did,b);
  UPDATE opc_account_strategy_drafts SET current=false WHERE actor_id=a AND account_project_id=c AND current AND ownership='revision';
  INSERT INTO opc_account_strategy_drafts(account_project_id,draft_id,actor_id,root_source_version_id,base_source_version_id,
   base_account_revision,ownership,adaptation_basis_version_id) VALUES(c,did,a,v,ac.source_version_id,ac.revision,'revision',v);
  evidence:=jsonb_build_object('sourceVersionId',v,'sourceRoundId',r.id);
  INSERT INTO artifact_evidence(id,project_id,kind,payload,content_hash) VALUES(ev,pid,'revision',evidence,artifact_hash(evidence));
  INSERT INTO artifact_evidence_restrictions(evidence_id) VALUES(ev);
 ELSE
  -- Further independent edits are new rounds of the same account project.
  -- Keep the original cross-project evidence. Never point its root at the preceding edit.
  kind:='restore';pid:=p.id;did:=d.draft_id;previous:=d.round_id;
  IF own THEN
   IF growth_revision_root(a,b,c,ac.source_version_id) IS NULL OR NOT EXISTS(
    SELECT FROM opc_account_strategy_drafts q WHERE q.actor_id=a AND q.account_project_id=c
     AND q.current AND q.ownership='revision' AND q.draft_id=did AND q.base_source_version_id=ac.source_version_id
     AND q.base_account_revision<=ac.revision) OR (v<>ac.source_version_id AND NOT EXISTS(
      SELECT FROM growth_strategy_bindings cur JOIN growth_strategy_bindings prior ON prior.id=cur.previous_id
      WHERE cur.actor_id=a AND cur.business_id=b AND cur.account_project_id=c AND cur.current AND cur.draft_id=did
       AND prior.actor_id=a AND prior.business_id=b AND prior.account_project_id=c AND prior.draft_id=did
       AND prior.effective_version_id=v AND patch='{}'))
    THEN PERFORM growth_refuse('GROWTH_VERSION_CONFLICT'); END IF;
   -- Legacy topic handoff advanced the locked account without changing its source.
   -- Align only its verified current revision before publishing another round.
   UPDATE opc_account_strategy_drafts q SET base_account_revision=ac.revision
    WHERE q.actor_id=a AND q.account_project_id=c AND q.current AND q.ownership='revision'
     AND q.draft_id=did AND q.base_source_version_id=ac.source_version_id AND q.base_account_revision<ac.revision;
  END IF;
  IF NOT EXISTS(SELECT FROM artifact_rounds WHERE id=previous AND state='published') THEN PERFORM growth_refuse('GROWTH_VERSION_CONFLICT'); END IF;
  UPDATE opc_drafts SET round_id=rid WHERE draft_id=did;
 END IF;
 FOR k,st IN SELECT * FROM jsonb_each(states) LOOP
  ids:=CASE WHEN previous IS NOT NULL THEN (SELECT coalesce(jsonb_agg(DISTINCT x),'[]') FROM jsonb_array_elements(
    coalesce(st->'evidenceIds','[]')||src.evidence_ids) x) ELSE jsonb_build_array(ev) END;
  states:=jsonb_set(states,ARRAY[k],st||jsonb_build_object('valid',false,'confirmationId',NULL,'version',1,'reviewVersion',1,
   'evidenceIds',ids,'provenanceIds',ids));
 END LOOP;
 INSERT INTO artifact_rounds(id,project_id,revision_id,package_hash,workflow,workflow_hash,template_hash,steps)
  VALUES(rid,pid,r.revision_id,r.package_hash,r.workflow,r.workflow_hash,r.template_hash,states);
 IF previous IS NULL THEN
  INSERT INTO artifact_requests VALUES(pid,gen_random_uuid(),rid,'opc_account_inherit',evidence,jsonb_build_object('evidenceId',ev));
 ELSE
  INSERT INTO artifact_requests VALUES(pid,rid,rid,'opc_revision',jsonb_build_object('fromRoundId',previous),jsonb_build_object('roundId',rid));
 END IF;
 FOR pass IN 1..jsonb_array_length(r.workflow->'steps') LOOP
  FOR step IN SELECT * FROM jsonb_array_elements(r.workflow->'steps') LOOP
   k:=step->>'id';
   IF (states->k->>'valid')::boolean OR EXISTS(SELECT FROM jsonb_array_elements_text(step->'dependsOn') dep
    WHERE NOT (states->dep->>'valid')::boolean) THEN CONTINUE; END IF;
   PERFORM artifact_transition_before_account_strategy(a,p.module_id,p.skill_id,'confirm',pid,rid,gen_random_uuid(),
    jsonb_build_object('stepId',k,'expectedVersion',1,'expectedReviewVersion',1));
   SELECT steps INTO states FROM artifact_rounds WHERE id=rid;
  END LOOP;
  EXIT WHEN NOT EXISTS(SELECT FROM jsonb_each(states) s WHERE NOT (s.value->>'valid')::boolean);
 END LOOP;
 ctx:=jsonb_build_object('actorId',a,'businessId',b,'accountProjectId',c,'accountRevision',ac.revision,'sourceVersionId',v,
  'sourceHash',src.report_hash,'workflowHash',r.workflow_hash,'stepsHash',artifact_hash(states),'reportHash',artifact_hash(edit->'report'),
  'kind',kind,'tx',pg_current_xact_id()::text,'requestId',req,'preview',preview,'scopeHash',artifact_hash(patch));
 INSERT INTO artifact_requests VALUES(pid,ticket,rid,'position_derive',ctx,'{}');
 PERFORM set_config('graylum.position_ticket',jsonb_build_object('ticket',ticket,'report',edit->'report')::text,true);
 PERFORM set_config('graylum.position_round',rid::text,true);
 result:=artifact_transition(a,p.module_id,p.skill_id,'publish',pid,rid,gen_random_uuid(),jsonb_build_object('positionTicket',ticket));
 PERFORM set_config('graylum.position_round','',true);
 PERFORM set_config('graylum.position_ticket','',true);
 RETURN (result->>'versionId')::uuid;
END $function$;
CREATE OR REPLACE FUNCTION public.growth_protect_positioning()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE src uuid; previous uuid;
BEGIN
 IF TG_TABLE_NAME='opc_businesses' THEN
  src:=NEW.current_source_version_id; previous:=OLD.current_source_version_id;
 ELSE
  src:=NEW.source_version_id; previous:=OLD.source_version_id;
 END IF;
 IF src IS DISTINCT FROM previous AND EXISTS (
  SELECT 1 FROM artifact_versions v JOIN artifact_rounds r ON r.id=v.round_id
   WHERE v.id=src AND r.workflow->>'id'='sim-blank-seven'
    AND (current_setting('graylum.simulation_actor',true) IS DISTINCT FROM NEW.actor_id::text
     OR NOT growth_simulation_scope(NEW.actor_id,r.id))
 ) AND (TG_TABLE_NAME='opc_accounts' OR previous IS NOT NULL OR
    EXISTS(SELECT 1 FROM opc_accounts ac WHERE ac.business_id=(to_jsonb(NEW)->>'id')::uuid)) THEN
  RAISE EXCEPTION 'OPC_VERSION_CONFLICT';
 END IF;
 RETURN NEW;
END $function$;
CREATE OR REPLACE FUNCTION public.growth_work_summary(a uuid, b uuid, p_from date, p_schedule boolean)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE result jsonb; works jsonb; legacy jsonb;
BEGIN
 result:=CASE WHEN p_schedule THEN growth_schedule_summary(a,b,p_from) ELSE growth_summary(a,b,p_from,true) END;
 -- Unmanaged brands continue through growth_start_work. Only a recorded origin identifies a new canvas.
 IF NOT result?'bindings' THEN RETURN result; END IF;
 result:=jsonb_set(result,'{slots}',coalesce((
  SELECT jsonb_agg(CASE WHEN sl->>'workItemId' IS NOT NULL AND NOT EXISTS(
   SELECT FROM growth_work_origins o WHERE o.actor_id=a AND o.business_id=b AND o.work_item_id=(sl->>'workItemId')::uuid)
   THEN sl||'{"legacy":true}'::jsonb ELSE sl END ORDER BY n)
  FROM jsonb_array_elements(result->'slots') WITH ORDINALITY rows_(sl,n)
 ),'[]'::jsonb));
 -- Both summary paths already require an open actor. Check the live brand once for the directory.
 IF NOT EXISTS(SELECT FROM opc_businesses WHERE id=b AND actor_id=a AND archived_at IS NULL AND erased_at IS NULL)
 THEN RETURN result||'{"independentWorks":[],"legacyWorks":[]}'::jsonb; END IF;

 -- Day tasks also include other stages, reminders turned off and works without a slot.
 -- IDs only route owned works. Day tasks and canvas reads still enforce source and content access.
 WITH old_items AS MATERIALIZED (
  SELECT i.work_item_id
  FROM growth_strategy_bindings l
  JOIN opc_accounts ac ON ac.project_id=l.account_project_id AND ac.actor_id=a AND ac.business_id=b
   AND ac.platform=l.platform AND ac.erased_at IS NULL
  JOIN artifact_projects account ON account.id=ac.project_id AND account.actor_id=a
   AND account.erased_at IS NULL AND account.content_deleted_at IS NULL
  JOIN opc_items i ON i.account_project_id=ac.project_id AND i.erased_at IS NULL
  JOIN artifact_projects ap ON ap.id=i.work_item_id AND ap.actor_id=a AND ap.erased_at IS NULL AND ap.content_deleted_at IS NULL
  LEFT JOIN opc_work_ui ui ON ui.actor_id=a AND ui.work_item_id=i.work_item_id
  WHERE l.actor_id=a AND l.business_id=b AND l.current AND l.platform IN ('youtube','instagram','tiktok','x')
   AND NOT coalesce(ui.deleted OR ui.archived,false)
   AND NOT EXISTS(SELECT FROM growth_work_origins o WHERE o.work_item_id=i.work_item_id)
   AND NOT EXISTS(SELECT FROM jsonb_array_elements(result->'slots') sl WHERE (sl->>'workItemId')::uuid=i.work_item_id)
 )
 SELECT coalesce(jsonb_agg(work_item_id ORDER BY work_item_id),'[]') INTO legacy FROM old_items;

 WITH candidates AS MATERIALIZED (
  SELECT o.work_item_id,o.created_at,o.derivation,o.parent_work_id,o.parent_version_id
  FROM growth_work_origins o
  WHERE o.actor_id=a AND o.business_id=b AND o.slot_id IS NULL
   AND NOT EXISTS(SELECT FROM growth_plan_slots l WHERE l.business_id=b AND l.work_item_id=o.work_item_id)
 ), work_ids AS MATERIALIZED (
  SELECT work_item_id AS id FROM candidates UNION SELECT parent_work_id FROM candidates WHERE parent_work_id IS NOT NULL
 ), visible AS MATERIALIZED (
  SELECT i.id,pr.work_title FROM work_ids i JOIN artifact_projects pr ON pr.id=i.id AND pr.actor_id=a
  WHERE growth_schedule_visible(a,b,i.id)
 ), refs AS MATERIALIZED (
  SELECT DISTINCT c.parent_work_id,c.parent_version_id FROM candidates c JOIN visible child ON child.id=c.work_item_id
  WHERE c.parent_work_id IS NOT NULL
 ), matched AS MATERIALIZED (
  -- Keep the permission predicate outside the version scan, including on generic plans.
  SELECT p.id,p.work_title,v.id AS version_id FROM refs r JOIN visible p ON p.id=r.parent_work_id
  CROSS JOIN LATERAL (
   SELECT pv.id FROM growth_platform_versions pv WHERE pv.id=r.parent_version_id
    AND pv.work_item_id=p.id AND pv.actor_id=a AND pv.business_id=b LIMIT 1
  ) v
 ), allowed AS MATERIALIZED (
  SELECT * FROM matched m WHERE growth_platform_allowed(a,m.version_id)
 )
 SELECT coalesce(jsonb_agg(jsonb_build_object('workItemId',o.work_item_id,'title',pr.work_title,
  'createdOn',(o.created_at AT TIME ZONE coalesce(result#>>'{stage,timeZone}','UTC'))::date,
  'source',CASE WHEN src.id IS NOT NULL THEN jsonb_build_object('title',src.work_title,'action',o.derivation,'workItemId',src.id) END,
  'platforms',ARRAY(SELECT t.platform FROM growth_work_targets t WHERE t.actor_id=a AND t.business_id=b
    AND t.work_item_id=o.work_item_id AND t.active ORDER BY t.platform))
  ORDER BY o.created_at DESC,o.work_item_id),'[]') INTO works
 FROM candidates o JOIN visible pr ON pr.id=o.work_item_id
 LEFT JOIN allowed src ON src.id=o.parent_work_id AND src.version_id=o.parent_version_id;
 RETURN result||jsonb_build_object('independentWorks',works,'legacyWorks',legacy);
END $function$;

CREATE OR REPLACE FUNCTION public.growth_accept_goals(a uuid, p jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE done jsonb; managed boolean; b uuid:=(p->>'businessId')::uuid;
 did uuid; rid uuid; host_ok boolean:=coalesce(p->'simulationActor'=to_jsonb(a),false);
BEGIN
 -- The host assertion is never part of the idempotency key or the stored request.
 p:=p-'simulationActor';
 IF EXISTS(SELECT FROM opc_businesses WHERE id=b AND actor_id=a AND strategy_version=1) THEN
  PERFORM growth_position_lock(a,b);
  managed:=true;
 ELSE
  PERFORM publish_monitor_actor(a);
  PERFORM pg_advisory_xact_lock(hashtextextended(a::text,107));
  SELECT strategy_version IS NOT NULL INTO managed FROM opc_businesses WHERE id=b AND actor_id=a;
  IF managed THEN PERFORM growth_position_lock(a,b); END IF;
 END IF;
 done:=growth_begin(a,p,'accept_goals');
 IF managed AND done IS NULL THEN PERFORM report_membership_check(a); END IF;
 IF done IS NOT NULL THEN RETURN done; END IF;
 -- Before automatic attachment, a published simulation could have no YouTube account.
 -- Reuse the same actor lock and key on first-month confirmation. A replay has no side effects.
 IF NOT managed AND p#>>'{stage,number}'='1' AND p->'goals' @> '[{"platform":"youtube"}]'::jsonb
  AND NOT EXISTS(SELECT FROM opc_accounts WHERE business_id=b AND platform='youtube' AND erased_at IS NULL)
 THEN
  SELECT d.draft_id,r.id INTO did,rid FROM opc_businesses o
   JOIN artifact_versions v ON v.id=o.current_source_version_id
   JOIN artifact_rounds r ON r.id=v.round_id AND r.project_id=v.project_id
   JOIN opc_drafts d ON d.project_id=v.project_id AND d.round_id=r.id AND d.actor_id=a
   JOIN opc_draft_businesses m ON m.draft_id=d.draft_id AND m.business_id=o.id
   WHERE o.id=b AND o.actor_id=a AND o.archived_at IS NULL AND o.erased_at IS NULL
    AND r.workflow->>'id'='sim-blank-seven'
    AND p->'goals' @> jsonb_build_array(jsonb_build_object('platform','youtube','positioningVersionId',v.id));
  IF did IS NOT NULL THEN
   IF NOT host_ok OR NOT growth_simulation_scope(a,rid) THEN PERFORM growth_refuse('GROWTH_POSITIONING_REQUIRED'); END IF;
   PERFORM publish_monitor_account_add(a,b,'youtube','youtube-'||left(did::text,8));
  END IF;
 END IF;
 -- The v1 entry still supports the first stage, existing stages and legacy brands.
 IF managed AND (p#>>'{stage,number}')::int>1 AND NOT EXISTS(
  SELECT FROM growth_stages WHERE actor_id=a AND business_id=b AND number=(p#>>'{stage,number}')::int)
 THEN PERFORM growth_refuse('GROWTH_VERSION_CONFLICT'); END IF;
 RETURN growth_done(a,p,'accept_goals',growth_plan_apply_goals(a,p,managed));
END $function$;
