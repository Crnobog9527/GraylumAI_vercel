-- Apply in one transaction before switching the client. No backfill. Old callers retain
-- their existing publication contract. To roll back, switch the client back, restore the
-- previous definitions, then remove the new entry point and helpers. Keep accounts and goals.
CREATE OR REPLACE FUNCTION public.growth_simulated_platforms(steps jsonb)
 RETURNS text[] LANGUAGE plpgsql IMMUTABLE SET search_path TO 'public','pg_temp'
AS $function$
DECLARE answer jsonb:=steps#>'{step-1,information,platform}'; raw text; ids text[];
BEGIN
 IF answer->>'status' IS DISTINCT FROM 'confirmed' THEN PERFORM growth_refuse('GROWTH_POSITIONING_REQUIRED'); END IF;
 raw:=lower(regexp_replace(answer->>'value','^\s+|\s+$','','g'));
 ids:=regexp_split_to_array(raw,'\s*[、,，·]\s*');
 IF ids <@ ARRAY['instagram','tiktok','youtube','x'] THEN
  IF cardinality(ids)=(SELECT count(DISTINCT id) FROM unnest(ids) id) THEN RETURN ids; END IF;
 ELSIF raw ~ '^youtube([^a-z0-9]|$)' THEN
  -- Earlier single-platform drafts could contain notes after the name.
  RETURN ARRAY['youtube'];
 END IF;
 PERFORM growth_refuse('GROWTH_POSITIONING_REQUIRED');
END $function$;
REVOKE ALL ON FUNCTION public.growth_simulated_platforms(jsonb) FROM PUBLIC,anon,authenticated,service_role;

CREATE OR REPLACE FUNCTION public.artifact_publish_current(p_actor_id uuid, p_module_id uuid, p_skill_id uuid, p_project_id uuid, p_round_id uuid, p_request_id uuid, p_expected_steps jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE plat text; saved jsonb; did uuid; b uuid; snapshot jsonb; actual jsonb; selection jsonb; payload jsonb:=jsonb_build_object('expectedSteps',p_expected_steps);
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
 SELECT ar.payload->'simulationPlatforms' INTO selection FROM artifact_requests ar
  WHERE ar.project_id=p_project_id AND ar.request_id=p_request_id;
 IF NOT FOUND THEN
  SELECT jsonb_object_agg(key,jsonb_build_object('version',value->'version','reviewVersion',value->'reviewVersion')) INTO actual FROM jsonb_each(snapshot->'steps');
  IF actual IS DISTINCT FROM p_expected_steps THEN RAISE EXCEPTION 'publication conflict'; END IF;
  SELECT to_jsonb(growth_simulated_platforms(r.steps)) INTO selection FROM artifact_rounds r
   WHERE r.project_id=p_project_id AND r.id=p_round_id AND r.workflow->>'id'='sim-blank-seven';
 END IF;
 -- Freeze the exact choice in the publication receipt. Older retries keep their original payload.
 IF selection IS NOT NULL THEN payload:=payload||jsonb_build_object('simulationPlatforms',selection); END IF;
 saved:=artifact_transition(p_actor_id,p_module_id,p_skill_id,'publish',p_project_id,p_round_id,p_request_id,payload);
 -- Resolve the selection from the confirmed round, never from a supplied platform array.
 IF EXISTS(SELECT FROM artifact_rounds WHERE id=p_round_id AND workflow->>'id'='sim-blank-seven') THEN
  IF NOT growth_simulation_scope(p_actor_id,p_round_id) THEN RAISE EXCEPTION 'ARTIFACT_DENIED' USING ERRCODE='42501'; END IF;
  SELECT d.draft_id,o.id INTO did,b FROM opc_drafts d JOIN opc_draft_businesses m USING(draft_id)
   JOIN opc_businesses o ON o.id=m.business_id AND o.actor_id=p_actor_id
   WHERE d.actor_id=p_actor_id AND d.project_id=p_project_id AND d.round_id=p_round_id
    AND o.current_source_version_id=(saved->>'versionId')::uuid AND o.strategy_version IS NULL;
  IF did IS NOT NULL AND actual IS NOT NULL THEN
   FOR plat IN SELECT jsonb_array_elements_text(selection) LOOP
    IF NOT EXISTS(SELECT FROM opc_accounts WHERE business_id=b AND platform=plat AND erased_at IS NULL) THEN
     PERFORM publish_monitor_account_add(p_actor_id,b,plat,plat||'-'||left(did::text,8));
    END IF;
   END LOOP;
  END IF;
 END IF;
 RETURN saved;
END $function$;

-- The host selects this service-only entry point only for admitted simulations.
-- Existing brands and replays cannot be enrolled by resubmitting an earlier publish.
CREATE OR REPLACE FUNCTION public.growth_publish_first_position(p_actor_id uuid, p_module_id uuid, p_skill_id uuid,
 p_project_id uuid, p_round_id uuid, p_request_id uuid, p_expected_steps jsonb)
 RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public','pg_temp'
AS $function$
DECLARE b uuid; saved jsonb; command jsonb; preview jsonb; result jsonb; cfg jsonb; selected text[];
BEGIN
 PERFORM growth_position_fence(p_actor_id,p_project_id,NULL,NULL);
 IF NOT growth_simulation_scope(p_actor_id,p_round_id) THEN RAISE EXCEPTION 'ARTIFACT_DENIED' USING ERRCODE='42501'; END IF;
 SELECT o.id INTO b FROM opc_drafts d JOIN opc_draft_businesses m USING(draft_id)
  JOIN opc_businesses o ON o.id=m.business_id AND o.actor_id=p_actor_id
  WHERE d.actor_id=p_actor_id AND d.project_id=p_project_id AND d.round_id=p_round_id
   AND o.strategy_version IS NULL AND o.current_source_version_id IS NULL
   AND NOT EXISTS(SELECT FROM opc_accounts WHERE business_id=o.id)
   AND NOT EXISTS(SELECT FROM growth_stages WHERE business_id=o.id)
   AND NOT EXISTS(SELECT FROM artifact_requests WHERE project_id=p_project_id AND request_id=p_request_id);
 saved:=artifact_publish_current(p_actor_id,p_module_id,p_skill_id,p_project_id,p_round_id,p_request_id,p_expected_steps);
 IF b IS NULL THEN RETURN saved; END IF;
 SELECT value::jsonb INTO cfg FROM system_settings WHERE key='workspace_platform_intake' FOR SHARE;
 IF jsonb_typeof(cfg)='string' THEN cfg:=(cfg#>>'{}')::jsonb; END IF;
 IF cfg->'enabled' IS DISTINCT FROM 'true' OR cfg->'version' IS DISTINCT FROM '1'
  OR cfg-ARRAY['version','enabled','userIds']<>'{}' OR jsonb_typeof(cfg->'userIds') IS DISTINCT FROM 'array'
  OR jsonb_array_length(cfg->'userIds')>50 OR NOT EXISTS(SELECT FROM jsonb_array_elements_text(cfg->'userIds') u WHERE lower(u)=p_actor_id::text)
  OR EXISTS(SELECT FROM jsonb_array_elements_text(cfg->'userIds') u WHERE u IS NULL OR lower(u)<>u::uuid::text)
 THEN RAISE EXCEPTION 'ARTIFACT_DENIED' USING ERRCODE='42501'; END IF;
 SELECT growth_simulated_platforms(steps) INTO selected FROM artifact_rounds WHERE id=p_round_id;
 command:=jsonb_build_object('businessId',b,'simulationActor',p_actor_id,'change',jsonb_build_object('action','enable'));
 preview:=growth_position_preview(p_actor_id,command);
 IF preview->>'brandId' IS DISTINCT FROM saved->>'versionId' OR jsonb_array_length(preview->'accounts')<>cardinality(selected)
  OR EXISTS(SELECT FROM jsonb_array_elements(preview->'accounts') x WHERE x->>'platform'<>ALL(selected) OR x->>'mode' IS DISTINCT FROM 'follow')
 THEN PERFORM growth_refuse('GROWTH_POSITIONING_REQUIRED'); END IF;
 result:=growth_position_confirm(p_actor_id,command||jsonb_build_object('requestId',gen_random_uuid(),'previewHash',preview->'previewHash'));
 IF (result->>'applied')::int IS DISTINCT FROM cardinality(selected) THEN PERFORM growth_refuse('GROWTH_POSITIONING_REQUIRED'); END IF;
 RETURN saved;
END $function$;
REVOKE ALL ON FUNCTION public.growth_publish_first_position(uuid,uuid,uuid,uuid,uuid,uuid,jsonb) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.growth_publish_first_position(uuid,uuid,uuid,uuid,uuid,uuid,jsonb) TO service_role;

-- Old publications treated every YouTube-prefixed answer as a single channel,
-- including free text that happens to look like a second platform.
CREATE OR REPLACE FUNCTION public.growth_first_platforms(a uuid,b uuid)
 RETURNS TABLE(did uuid,rid uuid,platforms text[]) LANGUAGE sql STABLE SET search_path TO 'public','pg_temp'
AS $function$
 SELECT d.draft_id,r.id,CASE WHEN ar.payload?'simulationPlatforms'
   THEN ARRAY(SELECT jsonb_array_elements_text(ar.payload->'simulationPlatforms'))
   WHEN lower(r.steps#>>'{step-1,information,platform,value}') ~ '^\s*youtube([^a-z0-9]|$)' THEN ARRAY['youtube']
   ELSE growth_simulated_platforms(r.steps) END
 FROM opc_businesses o JOIN artifact_versions v ON v.id=o.current_source_version_id
 JOIN artifact_rounds r ON r.id=v.round_id AND r.project_id=v.project_id
 JOIN opc_drafts d ON d.project_id=v.project_id AND d.actor_id=a
 JOIN opc_draft_businesses m ON m.draft_id=d.draft_id AND m.business_id=o.id
 LEFT JOIN artifact_requests ar ON ar.project_id=v.project_id AND ar.round_id=r.id AND ar.action='publish'
  AND ar.response->>'versionId'=v.id::text
 WHERE o.id=b AND o.actor_id=a AND o.archived_at IS NULL AND o.erased_at IS NULL
  AND r.workflow->>'id'='sim-blank-seven'
$function$;
REVOKE ALL ON FUNCTION public.growth_first_platforms(uuid,uuid) FROM PUBLIC,anon,authenticated,service_role;

CREATE OR REPLACE FUNCTION public.growth_accept_goals(a uuid, p jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE done jsonb; managed boolean; b uuid:=(p->>'businessId')::uuid;
 did uuid; rid uuid; plat text; selected text[]; host_ok boolean:=coalesce(p->'simulationActor'=to_jsonb(a),false);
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
 -- Only stage creation must cover the complete selection. Subsequent edits may target one goal.
 IF (p#>>'{stage,number}')::int=1 AND NOT EXISTS(SELECT FROM growth_stages WHERE business_id=b AND number=1) THEN
  SELECT * INTO did,rid,selected FROM growth_first_platforms(a,b);
  IF selected IS NOT NULL AND ARRAY(SELECT x->>'platform' FROM jsonb_array_elements(p->'goals') x ORDER BY 1)
    IS DISTINCT FROM ARRAY(SELECT unnest(selected) ORDER BY 1)
   THEN PERFORM growth_refuse('GROWTH_POSITIONING_REQUIRED'); END IF;
  IF NOT managed AND did IS NOT NULL THEN
   FOREACH plat IN ARRAY selected LOOP
    IF NOT EXISTS(SELECT FROM opc_accounts WHERE business_id=b AND platform=plat AND erased_at IS NULL) THEN
     IF NOT host_ok OR NOT growth_simulation_scope(a,rid) THEN PERFORM growth_refuse('GROWTH_POSITIONING_REQUIRED'); END IF;
     PERFORM publish_monitor_account_add(a,b,plat,plat||'-'||left(did::text,8));
    END IF;
   END LOOP;
  END IF;
 END IF;
 -- The v1 entry still supports the first stage, existing stages and legacy brands.
 IF managed AND (p#>>'{stage,number}')::int>1 AND NOT EXISTS(
  SELECT FROM growth_stages WHERE actor_id=a AND business_id=b AND number=(p#>>'{stage,number}')::int)
 THEN PERFORM growth_refuse('GROWTH_VERSION_CONFLICT'); END IF;
 RETURN growth_done(a,p,'accept_goals',growth_plan_apply_goals(a,p,managed));
END $function$;

CREATE OR REPLACE FUNCTION public.growth_save_slots(a uuid, p jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE b uuid:=(p->>'businessId')::uuid; ids uuid[]; done jsonb; s growth_stages; sl growth_plan_slots;
 x jsonb; f jsonb; op text; platforms_new text[]; selected text[]; required_platforms text[];
BEGIN
 IF NOT EXISTS(SELECT FROM opc_businesses WHERE actor_id=a AND id=b AND erased_at IS NULL)
  THEN PERFORM growth_refuse('GROWTH_NOT_FOUND'); END IF;
 -- An archived brand still permits v1 receipt recovery. This path never writes.
 IF EXISTS(SELECT FROM opc_businesses WHERE actor_id=a AND id=b AND archived_at IS NOT NULL) THEN
  done:=growth_begin(a,p,'save_slots');
  IF done IS NOT NULL THEN RETURN done; END IF;
  PERFORM growth_refuse('GROWTH_NOT_FOUND');
 END IF;
 IF octet_length(p::text)>200000 OR jsonb_typeof(p->'changes') IS DISTINCT FROM 'array'
   OR jsonb_array_length(p->'changes') NOT BETWEEN 1 AND 100 THEN PERFORM growth_refuse('GROWTH_INPUT_INVALID'); END IF;
 ids:=ARRAY(SELECT DISTINCT (v->>'slotId')::uuid FROM jsonb_array_elements(p->'changes') v);
 IF cardinality(ids)<>jsonb_array_length(p->'changes') THEN PERFORM growth_refuse('GROWTH_INPUT_INVALID'); END IF;
 PERFORM growth_plan_lock(a,b,ids,NULL);
 done:=growth_begin(a,p,'save_slots');
 IF done IS NOT NULL THEN RETURN done; END IF;
 SELECT * INTO s FROM growth_stages WHERE id=(p->>'stageId')::uuid AND business_id=b AND actor_id=a FOR UPDATE;
 IF NOT FOUND THEN PERFORM growth_refuse('GROWTH_NOT_FOUND'); END IF;
 IF EXISTS(SELECT FROM opc_businesses WHERE id=b AND strategy_version=1) THEN
  PERFORM report_membership_check(a);
 END IF;
 IF s.plan_revision IS DISTINCT FROM (p->>'expectedPlanRevision')::int THEN PERFORM growth_refuse('GROWTH_VERSION_CONFLICT'); END IF;
 IF (clock_timestamp() AT TIME ZONE s.time_zone)::date>=s.starts_on+28 THEN PERFORM growth_refuse('GROWTH_STAGE_ENDED'); END IF;
 IF s.number=1 AND s.plan_revision=0 THEN
  -- The report stays authoritative even while the draft points to a newer, unpublished round.
  SELECT f.platforms INTO required_platforms FROM growth_first_platforms(a,b) f;
  IF required_platforms IS NOT NULL THEN
   -- A user may have added another platform and goal after accepting the initial goals.
   selected:=ARRAY(
   SELECT g.platform FROM (SELECT DISTINCT ON (platform) * FROM growth_goals
    WHERE stage_id=s.id AND actor_id=a AND business_id=b ORDER BY platform,version DESC) g
   JOIN opc_businesses o ON o.id=g.business_id AND o.current_source_version_id=g.positioning_version_id
   LEFT JOIN growth_strategy_bindings l ON l.id=g.binding_id AND l.platform=g.platform
   WHERE 0<ANY(g.weeks) AND (o.strategy_version IS NULL OR growth_position_valid(a,b,l.account_project_id,l.id))
   ORDER BY g.platform);
   IF NOT required_platforms <@ selected THEN PERFORM growth_refuse('GROWTH_POSITIONING_REQUIRED'); END IF;
  END IF;
 END IF;
 -- growth_plan_lock already holds the work and positioning locks for the whole batch.
 -- Validate all managed works once. Keep the per-item lock, trial and reminder checks below.
 IF EXISTS(SELECT FROM opc_businesses WHERE id=b AND strategy_version=1) AND EXISTS(
   SELECT FROM growth_plan_slots WHERE actor_id=a AND stage_id=s.id AND id=ANY(ids) AND work_item_id IS NOT NULL)
 THEN PERFORM growth_plan_snapshot(a,b,s.id,ids,NULL); END IF;
 FOR x IN SELECT * FROM jsonb_array_elements(p->'changes') ORDER BY value->>'slotId' LOOP
  f:=x->'slot'; op:=x->>'op'; platforms_new:=ARRAY(SELECT jsonb_array_elements_text(f->'platforms') ORDER BY 1);
  IF selected IS NOT NULL AND (op IS DISTINCT FROM 'add' OR platforms_new IS DISTINCT FROM selected)
   THEN PERFORM growth_refuse('GROWTH_POSITIONING_REQUIRED'); END IF;
  SELECT * INTO sl FROM growth_plan_slots WHERE id=(x->>'slotId')::uuid AND stage_id=s.id AND actor_id=a FOR UPDATE;
  IF op='add' THEN
   IF sl.id IS NOT NULL THEN PERFORM growth_refuse('GROWTH_INPUT_INVALID'); END IF;
   sl.id:=(x->>'slotId')::uuid; sl.revision:=0; sl.reminder_enabled:=true;
  ELSE
   IF sl.id IS NULL THEN PERFORM growth_refuse('GROWTH_NOT_FOUND'); END IF;
   IF sl.state='taken' AND (op IS DISTINCT FROM 'edit' OR (platforms_new,f->>'direction',f->>'title')
      IS DISTINCT FROM (sl.platforms,sl.direction,sl.title)) THEN PERFORM growth_refuse('GROWTH_SLOT_TAKEN'); END IF;
   IF (CASE op WHEN 'edit' THEN sl.state NOT IN ('open','taken') WHEN 'skip' THEN sl.state<>'open'
    WHEN 'reopen' THEN sl.state<>'skipped' ELSE true END) THEN PERFORM growth_refuse('GROWTH_INPUT_INVALID'); END IF;
   IF growth_plan_locked(a,sl.work_item_id) OR NOT sl.reminder_enabled OR EXISTS(
     SELECT FROM growth_tries WHERE target_slot_id=sl.id AND state='accepted' AND
       (op<>'edit' OR (sl.state='open' AND platform<>ALL(platforms_new))))
    THEN PERFORM growth_refuse('GROWTH_VERSION_CONFLICT'); END IF;
  END IF;
  IF op IN ('add','edit') THEN
   sl.planned_on:=(f->>'plannedOn')::date;
   IF (sl.planned_on BETWEEN s.starts_on AND s.starts_on+27) IS NOT TRUE THEN PERFORM growth_refuse('GROWTH_INPUT_INVALID'); END IF;
   sl.platforms:=platforms_new; sl.direction:=f->>'direction'; sl.title:=f->>'title';
  ELSE
   sl.state:=CASE op WHEN 'skip' THEN 'skipped' ELSE 'open' END;
  END IF;
  sl.revision:=sl.revision+1;
  PERFORM growth_plan_write_slot(a,b,s.id,sl);
 END LOOP;
 IF (SELECT count(*) FROM growth_plan_slots WHERE stage_id=s.id AND NOT undone_add)>200 THEN PERFORM growth_refuse('GROWTH_INPUT_INVALID'); END IF;
 UPDATE growth_stages SET plan_revision=plan_revision+1,updated_at=clock_timestamp() WHERE id=s.id RETURNING * INTO s;
 RETURN growth_done(a,p,'save_slots',jsonb_build_object('stageId',s.id,'planRevision',s.plan_revision));
END $function$;

CREATE OR REPLACE FUNCTION public.opc_query(p_actor_id uuid, p_draft_id uuid DEFAULT NULL::uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
-- 0249 readonly projection

DECLARE projection_result jsonb;information jsonb;binding opc_account_strategy_drafts;source_r artifact_rounds;source_information jsonb;capture_round artifact_rounds;st jsonb;step_id text;field_id text;meta jsonb;metas jsonb;available_ids uuid[];
BEGIN
 -- D7 read boundary
 IF EXISTS(SELECT 1 FROM opc_drafts d JOIN artifact_projects p ON p.id=d.project_id WHERE d.actor_id=p_actor_id AND d.draft_id=p_draft_id AND p.erased_at IS NOT NULL) THEN RAISE EXCEPTION 'CONTENT_ERASED' USING ERRCODE='42501'; END IF;
 projection_result:=opc_query_before_entry_projection(p_actor_id,p_draft_id);
 IF p_draft_id IS NOT NULL THEN
  -- The predecessor already verifies actor ownership and source access. Only
  -- successful immutable writes of this same project/round/step can prove a
  -- field was confirmed; a revision may also inherit confirmed fields from its
  -- exact published predecessor. Reach alone includes deferred questions.
  SELECT jsonb_object_agg(info.key,info.value || jsonb_build_object('previouslyConfirmed',coalesce((
   SELECT jsonb_agg(field->>'id' ORDER BY ord)
   FROM jsonb_array_elements(info.value->'schema') WITH ORDINALITY fields(field,ord)
   WHERE EXISTS(SELECT 1 FROM artifact_requests a
    WHERE a.project_id=(projection_result->>'projectId')::uuid AND a.round_id=(projection_result->>'roundId')::uuid
     AND a.action='opc_information' AND a.payload->>'stepId'=info.key
     AND a.payload->'values'->(field->>'id')->>'status'='confirmed')
    OR EXISTS(SELECT 1 FROM artifact_requests revision
     JOIN artifact_rounds prior ON prior.id=(revision.payload->>'fromRoundId')::uuid
      AND prior.project_id=revision.project_id AND prior.state='published'
     WHERE revision.project_id=(projection_result->>'projectId')::uuid AND revision.round_id=(projection_result->>'roundId')::uuid
      AND revision.request_id=revision.round_id AND revision.action='opc_revision'
      AND prior.steps->info.key->'information'->(field->>'id')->>'status'='confirmed')
  ),'[]'::jsonb))) INTO information FROM jsonb_each(projection_result->'information') info;
  SELECT * INTO binding FROM opc_account_strategy_drafts WHERE ownership='revision' AND draft_id=p_draft_id AND actor_id=p_actor_id;
  IF binding.draft_id IS NOT NULL THEN
   SELECT r.* INTO source_r FROM artifact_versions v JOIN artifact_rounds r ON r.id=v.round_id WHERE v.id=binding.base_source_version_id;
   SELECT jsonb_object_agg(step->>'id',jsonb_build_object('title',step->>'title','schema',step->'information','values',source_r.steps->(step->>'id')->'information'))
    INTO source_information FROM jsonb_array_elements(source_r.workflow->'steps') step;
   projection_result:=projection_result||jsonb_build_object('accountRevision',jsonb_build_object('accountProjectId',binding.account_project_id,
    'sourceVersionId',binding.base_source_version_id,'officialVersion',jsonb_array_length(opc_account_strategy_history(p_actor_id,binding.account_project_id)),
    'methodConflict',source_r.workflow IS DISTINCT FROM (SELECT workflow FROM artifact_rounds WHERE id=(projection_result->>'roundId')::uuid) OR source_r.revision_id IS DISTINCT FROM (SELECT revision_id FROM artifact_rounds WHERE id=(projection_result->>'roundId')::uuid),
    'sourceInformation',source_information));
   IF NOT (projection_result->'accountRevision'->>'methodConflict')::boolean THEN
    SELECT jsonb_object_agg(info.key,info.value||jsonb_build_object(
     'reached',(SELECT jsonb_agg(field->>'id') FROM jsonb_array_elements(info.value->'schema') field),
     'previouslyConfirmed',(SELECT coalesce(jsonb_agg(field->>'id'),'[]') FROM jsonb_array_elements(info.value->'schema') field
      WHERE info.value->'previouslyConfirmed' ? (field->>'id') OR source_r.steps->info.key->'information'->(field->>'id')->>'status'='confirmed')))
     INTO information FROM jsonb_each(information) info;
   END IF;
  END IF;
  SELECT * INTO capture_round FROM artifact_rounds WHERE id=(projection_result->>'roundId')::uuid;
  available_ids:='{}';
  -- V2-5b: suggestions a mentor turn of the new path wrote; their executionId is that turn's request id (turn_mentor_apply).
  SELECT available_ids||coalesce(array_agg(x.id),'{}') INTO available_ids FROM (
   SELECT DISTINCT (m.value#>>ARRAY[k,'executionId'])::uuid id FROM jsonb_each(capture_round.steps) s,
    jsonb_each(coalesce(s.value->'fieldMeta','{}')) m, unnest(ARRAY['suggestion','withdrawnSuggestion']) k
   WHERE m.value#>>ARRAY[k,'executionId'] ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
    AND NOT coalesce((m.value#>>ARRAY[k,'executionId'])=ANY(available_ids::text[]),false)) x
  WHERE turn_mentor_source_available(p_actor_id,(projection_result->>'sessionId')::uuid,x.id,capture_round.project_id,capture_round.id);
  FOR step_id,st IN SELECT key,value FROM jsonb_each(capture_round.steps) LOOP
   metas:='{}';
   FOR field_id IN SELECT f->>'id' FROM jsonb_array_elements(information->step_id->'schema') f LOOP
    meta:=coalesce(st->'fieldMeta'->field_id,'{}')-'fp';
    IF meta ? 'suggestion' AND NOT coalesce((meta#>>'{suggestion,executionId}')=ANY(available_ids::text[]),false)
    THEN meta:=meta-'suggestion';END IF;
    -- v3 suggestion withdraw: hide a withdrawn record whose source conversation is unavailable.
    IF meta ? 'withdrawnSuggestion' AND NOT coalesce((meta#>>'{withdrawnSuggestion,executionId}')=ANY(available_ids::text[]),false)
    THEN meta:=meta-'withdrawnSuggestion';END IF;
    meta:=meta||jsonb_build_object('protected',NOT coalesce(NOT coalesce((st->>'valid')::boolean,false)
 AND coalesce(st->'information'->(field_id)->>'status','unknown') NOT IN ('confirmed','deferred') AND (
  (st->'fieldMeta'->(field_id)->>'source'='capture' AND st->'fieldMeta'->(field_id)->>'fp'=artifact_hash(st->'information'->(field_id))
   AND EXISTS(SELECT 1 FROM artifact_requests cap WHERE cap.project_id=capture_round.project_id AND cap.round_id=capture_round.id
    AND cap.request_id=overlay(md5('opc_capture:'||(st->'fieldMeta'->(field_id)->>'executionId')) placing 'f' from 13 for 1)::uuid
    AND cap.action='opc_capture' AND cap.payload->>'executionId'=st->'fieldMeta'->(field_id)->>'executionId'
    AND cap.response->'versions' ? (step_id)
    AND NOT EXISTS(SELECT 1 FROM artifact_requests manual WHERE manual.project_id=capture_round.project_id AND manual.round_id=capture_round.id
     AND manual.action='opc_information' AND manual.payload->>'stepId'=(step_id)
     AND (manual.payload->>'expectedVersion')::integer >= (cap.response->'versions'->>(step_id))::integer
     AND artifact_hash(manual.payload->'values'->(field_id)) IS DISTINCT FROM st->'fieldMeta'->(field_id)->>'fp')))
  OR (st->'fieldMeta'->(field_id)->>'source' IS NULL AND coalesce(st->'information'->(field_id)->>'value','')='' AND coalesce(st->'information'->(field_id)->>'status','unknown')='unknown'
   AND NOT EXISTS(SELECT 1 FROM artifact_requests history WHERE history.project_id=capture_round.project_id AND history.round_id=capture_round.id
    AND ((history.action='opc_information' AND history.payload->>'stepId'=(step_id)
      AND coalesce(history.payload->'values'->(field_id)->>'value','')<>'')
     OR (history.action='opc_capture' AND history.response->'fields'->(step_id) ? (field_id)))))
 ),false));
    metas:=metas||jsonb_build_object(field_id,meta);
   END LOOP;
   information:=jsonb_set(information,ARRAY[step_id],information->step_id||jsonb_build_object('meta',metas,'notes',coalesce(st->'notes','[]')));
  END LOOP;
  projection_result:=projection_result||coalesce((SELECT jsonb_build_object('positionBusinessId',o.id)
   FROM opc_draft_businesses m JOIN opc_businesses o ON o.id=m.business_id WHERE m.draft_id=p_draft_id
    AND o.actor_id=p_actor_id AND o.strategy_version=1 AND binding.draft_id IS NULL),'{}');
  -- Expose only the confirmed selection for this exact publication. Unmarked reports retain legacy semantics.
  projection_result:=projection_result||coalesce((SELECT jsonb_build_object('simulationPlatforms',ar.payload->'simulationPlatforms')
   FROM artifact_requests ar WHERE ar.project_id=(projection_result->>'projectId')::uuid
    AND ar.round_id=(projection_result->>'roundId')::uuid AND ar.action='publish' AND ar.payload?'simulationPlatforms'),'{}');
  RETURN opc_readonly_projection(jsonb_set(projection_result,'{information}',coalesce(information,'{}'::jsonb)));
 END IF;
 projection_result:=jsonb_set(projection_result,'{drafts}',coalesce((SELECT jsonb_agg(entry || jsonb_build_object(
   'businessId',b.id,'businessName',b.name,'createdAt',p.created_at,'currentVersion',p.current_version,'state',r.state) ORDER BY p.created_at DESC,p.id)
  FROM jsonb_array_elements(projection_result->'drafts') entry
  JOIN opc_drafts d ON d.draft_id=(entry->>'draftId')::uuid AND d.actor_id=p_actor_id
  JOIN opc_draft_businesses db ON db.draft_id=d.draft_id
  JOIN opc_businesses b ON b.id=db.business_id AND b.actor_id=p_actor_id
  JOIN artifact_projects p ON p.id=d.project_id AND p.actor_id=p_actor_id
  JOIN artifact_rounds r ON r.id=d.round_id),'[]'::jsonb));
 projection_result:=jsonb_set(projection_result,'{accounts}',coalesce((SELECT jsonb_agg(jsonb_set(account,'{items}',coalesce((
  SELECT jsonb_agg(item || jsonb_build_object('moduleId',p.module_id,'methodRevisionId',r.revision_id))
  FROM jsonb_array_elements(account->'items') item
  JOIN artifact_projects p ON p.id=(item->>'workItemId')::uuid AND p.actor_id=p_actor_id
  JOIN opc_items i ON i.work_item_id=p.id
  JOIN artifact_versions v ON v.id=i.source_version_id
  JOIN artifact_rounds r ON r.id=v.round_id
 ),'[]'::jsonb))) FROM jsonb_array_elements(projection_result->'accounts') account),'[]'::jsonb));
 RETURN projection_result;
END $function$;

CREATE OR REPLACE FUNCTION public.growth_derive_position(a uuid, b uuid, c uuid, v uuid, patch jsonb, req uuid, preview text)
 RETURNS uuid
 LANGUAGE plpgsql
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE ac opc_accounts; p artifact_projects; d opc_drafts; src artifact_versions; r artifact_rounds;
 pid uuid; rid uuid:=gen_random_uuid(); ticket uuid:=gen_random_uuid(); ev uuid:=gen_random_uuid();
 edit jsonb; states jsonb; st jsonb; new_scope jsonb; evidence jsonb; k text; step jsonb;
 did uuid; kind text; pass int; result jsonb; ids jsonb; ctx jsonb; previous uuid; own boolean; publication jsonb; selection jsonb;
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
 publication:=jsonb_build_object('positionTicket',ticket);
 IF c IS NULL AND r.workflow->>'id'='sim-blank-seven' THEN
  -- Restore from the chosen source, which need not be the most recent round.
  -- Preserve an unmarked legacy answer unless the platform field itself changed.
  IF states#>>'{step-1,information,platform,value}' IS DISTINCT FROM r.steps#>>'{step-1,information,platform,value}' THEN
   selection:=to_jsonb(growth_simulated_platforms(states));
  ELSE
   SELECT ar.payload->'simulationPlatforms' INTO selection FROM artifact_requests ar
    WHERE ar.project_id=src.project_id AND ar.round_id=src.round_id AND ar.action='publish'
     AND ar.response->>'versionId'=src.id::text;
  END IF;
  IF selection IS NOT NULL THEN publication:=publication||jsonb_build_object('simulationPlatforms',selection); END IF;
 END IF;
 result:=artifact_transition(a,p.module_id,p.skill_id,'publish',pid,rid,gen_random_uuid(),publication);
 PERFORM set_config('graylum.position_round','',true);
 PERFORM set_config('graylum.position_ticket','',true);
 RETURN (result->>'versionId')::uuid;
END $function$;
