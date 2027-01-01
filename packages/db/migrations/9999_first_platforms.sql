-- Apply in one transaction before switching the client. No backfill. Old callers retain
-- their existing publication contract. To roll back, switch the client back, restore the
-- two previous definitions, then remove the entry point and parser. Keep accounts and goals.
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
 ELSIF raw ~ '^youtube([^a-z0-9]|$)' AND raw !~ '[、·]' THEN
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
DECLARE plat text; saved jsonb; did uuid; b uuid; snapshot jsonb; actual jsonb; payload jsonb:=jsonb_build_object('expectedSteps',p_expected_steps);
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
 -- Resolve the selection from the confirmed round, never from a supplied platform array.
 IF EXISTS(SELECT FROM artifact_rounds WHERE id=p_round_id AND workflow->>'id'='sim-blank-seven') THEN
  IF NOT growth_simulation_scope(p_actor_id,p_round_id) THEN RAISE EXCEPTION 'ARTIFACT_DENIED' USING ERRCODE='42501'; END IF;
  SELECT d.draft_id,o.id INTO did,b FROM opc_drafts d JOIN opc_draft_businesses m USING(draft_id)
   JOIN opc_businesses o ON o.id=m.business_id AND o.actor_id=p_actor_id
   WHERE d.actor_id=p_actor_id AND d.project_id=p_project_id AND d.round_id=p_round_id
    AND o.current_source_version_id=(saved->>'versionId')::uuid AND o.strategy_version IS NULL;
  IF did IS NOT NULL AND actual IS NOT NULL THEN
   FOREACH plat IN ARRAY (SELECT growth_simulated_platforms(steps) FROM artifact_rounds WHERE id=p_round_id) LOOP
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
 -- Repair a pre-upgrade simulation only for platforms actually present in its confirmed report.
 IF NOT managed AND p#>>'{stage,number}'='1' THEN
  SELECT d.draft_id,r.id,growth_simulated_platforms(r.steps) INTO did,rid,selected FROM opc_businesses o
   JOIN artifact_versions v ON v.id=o.current_source_version_id
   JOIN artifact_rounds r ON r.id=v.round_id AND r.project_id=v.project_id
   JOIN opc_drafts d ON d.project_id=v.project_id AND d.round_id=r.id AND d.actor_id=a
   JOIN opc_draft_businesses m ON m.draft_id=d.draft_id AND m.business_id=o.id
   WHERE o.id=b AND o.actor_id=a AND o.archived_at IS NULL AND o.erased_at IS NULL
    AND r.workflow->>'id'='sim-blank-seven';
  IF did IS NOT NULL THEN
   FOR plat IN SELECT x->>'platform' FROM jsonb_array_elements(p->'goals') x LOOP
    IF NOT EXISTS(SELECT FROM opc_accounts WHERE business_id=b AND platform=plat AND erased_at IS NULL) THEN
     IF NOT host_ok OR NOT growth_simulation_scope(a,rid) OR plat<>ALL(selected)
      THEN PERFORM growth_refuse('GROWTH_POSITIONING_REQUIRED'); END IF;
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
