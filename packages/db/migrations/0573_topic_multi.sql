/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
-- TOPIC-MULTI. Deploy DB first. Legacy RPCs select the oldest surviving conversation.
-- Atomic and repeatable. The old PK guarantees an unambiguous backfill; missing bindings abort.
-- On failure roll back this transaction. After commit roll back the app only, retain all
-- sessions and correct forward. Never collapse multiple conversations to the old draft PK.
BEGIN;
SET LOCAL lock_timeout = '5s';

DO $migration$
BEGIN
 IF NOT EXISTS (SELECT FROM pg_attribute WHERE attrelid='public.opc_topic_openings'::regclass
                AND attname='session_id' AND NOT attisdropped) THEN
  LOCK TABLE opc_topic_workspaces,opc_topic_openings,opc_topic_draft_versions IN ACCESS EXCLUSIVE MODE;
  ALTER TABLE opc_topic_openings ADD COLUMN session_id uuid;
  ALTER TABLE opc_topic_draft_versions ADD COLUMN session_id uuid;
  ALTER TABLE opc_topic_openings DISABLE TRIGGER artifact_immutable;
  ALTER TABLE opc_topic_draft_versions DISABLE TRIGGER artifact_immutable;
  UPDATE opc_topic_openings o SET session_id=w.session_id FROM opc_topic_workspaces w WHERE o.draft_id=w.draft_id;
  UPDATE opc_topic_draft_versions v SET session_id=w.session_id FROM opc_topic_workspaces w
   WHERE v.draft_id=w.draft_id AND v.actor_id=w.actor_id;
  ALTER TABLE opc_topic_openings ENABLE TRIGGER artifact_immutable;
  ALTER TABLE opc_topic_draft_versions ENABLE TRIGGER artifact_immutable;
  ALTER TABLE opc_topic_openings DROP CONSTRAINT opc_topic_openings_draft_id_fkey, DROP CONSTRAINT opc_topic_openings_pkey;
  ALTER TABLE opc_topic_workspaces DROP CONSTRAINT opc_topic_workspaces_pkey,
   DROP CONSTRAINT opc_topic_workspaces_session_id_key, ADD PRIMARY KEY(session_id), ADD UNIQUE(draft_id,session_id);
  ALTER TABLE opc_topic_openings ADD PRIMARY KEY(session_id),
   ADD FOREIGN KEY(draft_id,session_id) REFERENCES opc_topic_workspaces(draft_id,session_id);
  ALTER TABLE opc_topic_draft_versions DROP CONSTRAINT opc_topic_draft_versions_draft_id_version_key,
   DROP CONSTRAINT opc_topic_draft_versions_draft_id_request_id_key, ALTER COLUMN session_id SET NOT NULL,
   ADD FOREIGN KEY(draft_id,session_id) REFERENCES opc_topic_workspaces(draft_id,session_id),
   ADD UNIQUE(session_id,version), ADD UNIQUE(session_id,request_id);
 END IF;
END $migration$;

-- Explicit ids never fall through to another session, even after deletion.
CREATE OR REPLACE FUNCTION public.opc_topic_session(a uuid,d uuid,s uuid) RETURNS uuid
 LANGUAGE sql STABLE SET search_path TO 'public','pg_temp' AS $function$
 SELECT w.session_id FROM opc_topic_workspaces w
 WHERE w.actor_id=a AND w.draft_id=d AND w.erased_at IS NULL AND (s IS NULL OR w.session_id=s)
 ORDER BY w.created_at,w.session_id LIMIT 1
$function$;
REVOKE ALL ON FUNCTION public.opc_topic_session(uuid,uuid,uuid) FROM PUBLIC,anon,authenticated,service_role;

CREATE OR REPLACE FUNCTION public.bill2_scope_allowed_before_library(a uuid, s jsonb)
 RETURNS boolean
 LANGUAGE plpgsql
 STABLE
 SET search_path TO 'public', 'pg_temp'
AS $function$
BEGIN
 RETURN (
 -- D7 scope tombstones
 SELECT NOT EXISTS(SELECT 1 FROM artifact_projects p WHERE p.actor_id=a AND p.erased_at IS NOT NULL
 AND (p.id=CASE WHEN (s->>'projectId') COLLATE "C" ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
                THEN (s->>'projectId')::uuid END OR p.id::text=s->>'workItemId'
 OR p.id IN (SELECT project_id FROM opc_drafts WHERE draft_id::text=s->>'draftId')))
 AND (bill2_scope_allowed_before_topic(a,s) OR (
  s->>'kind'='positioning_topic' AND (s?'draftId') AND NOT(s?'projectId') AND NOT(s?'workItemId') AND NOT(s?'account')
  AND EXISTS(
   SELECT 1 FROM opc_drafts d WHERE d.draft_id=(s->>'draftId')::uuid AND d.actor_id=a
   AND (
    -- Only the validated binding transaction may open an as-yet unbound scope.
    coalesce(current_setting('graylum.topic_create',true)=s::text,false)
    OR EXISTS(SELECT 1 FROM opc_topic_workspaces t JOIN runtime_sessions rs ON rs.id=t.session_id
     WHERE t.draft_id=d.draft_id AND t.actor_id=a AND rs.actor_id=a AND rs.scope=s
      AND t.erased_at IS NULL AND rs.content_deleted_at IS NULL AND rs.erased_at IS NULL
      AND opc_source_allowed(a,t.source_version_id))
   ))) ) AND NOT EXISTS(SELECT 1 FROM opc_drafts d JOIN opc_account_strategy_drafts binding ON binding.draft_id=d.draft_id
  WHERE s->>'kind'='positioning_draft' AND d.draft_id::text=s->>'draftId' AND d.actor_id=a
   AND (NOT opc_source_allowed(a,binding.base_source_version_id) OR NOT artifact_evidence_allowed(d.project_id,'[]')))
 );
END $function$;

CREATE OR REPLACE FUNCTION public.artifact_immutable()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE keep text[]:=ARRAY['source_version_id','source_hash','material_revision','history_floor_seq'];
BEGIN
  IF TG_OP='DELETE' AND public.erasure_business_delete_allowed(TG_TABLE_NAME,to_jsonb(OLD)) THEN
    RETURN OLD;
  END IF;
  IF TG_OP = 'UPDATE' AND TG_NARGS > 0
    AND public.erasure_update_allowed(to_jsonb(OLD), to_jsonb(NEW), TG_ARGV) THEN
    RETURN NEW;
  END IF;
  -- Owner 2026-11-02, option A: the topic workspace binding may be re-bound to the latest positioning, by opc_topic_consent only.
  IF TG_OP = 'UPDATE' AND TG_TABLE_NAME = 'opc_topic_workspaces' THEN
    IF current_setting('graylum.topic_rebind',true) IS NOT DISTINCT FROM (to_jsonb(OLD)->>'session_id')||':'||txid_current()::text
      AND (to_jsonb(OLD)-keep)=(to_jsonb(NEW)-keep) THEN
      RETURN NEW;
    END IF;
  END IF;
  RAISE EXCEPTION 'artifact history immutable';
END $function$;

CREATE OR REPLACE FUNCTION public.opc_topic_bind(p_actor_id uuid, p_draft_id uuid, p_request_id uuid, p_source_version_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE d opc_drafts;ap artifact_projects;r artifact_rounds;v artifact_versions;w opc_topic_workspaces;s runtime_sessions;m runtime_scope_material;sc jsonb;binding jsonb;mat jsonb;
BEGIN
 -- 0324 archived business guard
 IF true THEN PERFORM opc_assert_business_writable(p_actor_id,jsonb_build_object('draftId',p_draft_id)); END IF;

 IF opc_draft_readonly(p_actor_id,p_draft_id) THEN RAISE EXCEPTION 'CONTENT_ERASED' USING ERRCODE='42501'; END IF; -- 0249 read-only
 PERFORM bill2_actor(p_actor_id);
 IF p_request_id IS NULL OR p_source_version_id IS NULL THEN RAISE EXCEPTION 'OPC_TOPIC_INPUT';END IF;
 SELECT * INTO d FROM opc_drafts WHERE draft_id=p_draft_id AND actor_id=p_actor_id;
 IF d.draft_id IS NULL THEN RAISE EXCEPTION 'OPC_DENIED';END IF;
 PERFORM pg_advisory_xact_lock(hashtextextended(d.draft_id::text,113));
 SELECT * INTO w FROM opc_topic_workspaces WHERE draft_id=d.draft_id AND actor_id=p_actor_id AND request_id=p_request_id;
 IF w.draft_id IS NOT NULL THEN
  IF w.erased_at IS NOT NULL THEN RAISE EXCEPTION 'OPC_TOPIC_BOUND';END IF;
  IF w.source_version_id IS DISTINCT FROM p_source_version_id THEN RAISE EXCEPTION 'OPC_TOPIC_SOURCE_CHANGED';END IF;
  RETURN jsonb_build_object('bound',true,'sessionId',w.session_id,'sourceVersionId',w.source_version_id,'moduleId',w.module_id,'revisionId',w.revision_id,'materialRevision',w.material_revision);
 END IF;
 SELECT * INTO ap FROM artifact_projects WHERE id=d.project_id AND actor_id=p_actor_id FOR SHARE;
 SELECT * INTO r FROM artifact_rounds WHERE id=d.round_id AND project_id=d.project_id;
 SELECT * INTO v FROM artifact_versions WHERE id=p_source_version_id AND project_id=d.project_id;
 IF ap.id IS NULL OR r.id IS NULL OR r.state<>'published' OR v.id IS NULL OR v.version<>ap.current_version
  OR NOT opc_source_allowed(p_actor_id,v.id) THEN RAISE EXCEPTION 'OPC_TOPIC_SOURCE_DENIED';END IF;
 -- The pinned method revision is the only authority for the topic resources.
 IF r.workflow->'planResources' IS NULL OR jsonb_typeof(r.workflow->'planResources') IS DISTINCT FROM 'array'
  OR jsonb_array_length(r.workflow->'planResources')=0 THEN RAISE EXCEPTION 'OPC_TOPIC_SKILL_MISSING';END IF;
 sc:=jsonb_build_object('kind','positioning_topic','draftId',d.draft_id,'topicId',p_request_id);
 PERFORM set_config('graylum.topic_create',sc::text,true);
 binding:=runtime_start(p_actor_id,p_request_id,jsonb_build_object('scope',sc));
 s.id:=(binding->>'sessionId')::uuid;
 SELECT * INTO m FROM runtime_scope_material WHERE session_id=s.id ORDER BY revision DESC LIMIT 1;
 IF m.session_id IS NULL THEN
  -- The concise confirmed positioning content is assembled server-side from the
  -- authorized version; the user never has to paste positioning again.
  mat:=runtime_material(p_actor_id,s.id,'save',p_request_id,0,jsonb_build_object('brief','topic:first-week','material',opc_source_material(v.id,'topic:first-week'),'roundId',NULL));
  m.revision:=(mat->>'revision')::bigint;
 ELSIF m.request_id IS DISTINCT FROM p_request_id THEN RAISE EXCEPTION 'OPC_TOPIC_BOUND';
 END IF;
 INSERT INTO opc_topic_workspaces(draft_id,actor_id,request_id,source_version_id,source_hash,module_id,skill_id,revision_id,package_hash,session_id,material_revision)
 VALUES(d.draft_id,p_actor_id,p_request_id,v.id,coalesce(v.report_hash,''),ap.module_id,ap.skill_id,r.revision_id,r.package_hash,s.id,m.revision) RETURNING * INTO w;
 PERFORM set_config('graylum.topic_create','',true);
 RETURN jsonb_build_object('bound',true,'sessionId',w.session_id,'sourceVersionId',w.source_version_id,'moduleId',w.module_id,'revisionId',w.revision_id,'materialRevision',w.material_revision);
END $function$;

CREATE OR REPLACE FUNCTION public.opc_topic_read_before_opening_session(p_actor_id uuid, p_draft_id uuid, p_session_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE d opc_drafts;w opc_topic_workspaces;
BEGIN
 PERFORM bill2_actor(p_actor_id);
 SELECT * INTO d FROM opc_drafts WHERE draft_id=p_draft_id AND actor_id=p_actor_id;
 IF d.draft_id IS NULL THEN RAISE EXCEPTION 'OPC_DENIED';END IF;
 SELECT * INTO w FROM opc_topic_workspaces WHERE actor_id=p_actor_id AND session_id=opc_topic_session(p_actor_id,p_draft_id,p_session_id);
 IF w.draft_id IS NULL AND p_session_id IS NOT NULL THEN RAISE EXCEPTION 'OPC_TOPIC_UNBOUND';END IF;
 IF w.draft_id IS NULL THEN RETURN jsonb_build_object('bound',false);END IF;
 RETURN jsonb_build_object('bound',true,'sessionId',w.session_id,'sourceVersionId',w.source_version_id,
  'sourceAllowed',opc_source_allowed(p_actor_id,w.source_version_id),'moduleId',w.module_id,'revisionId',w.revision_id,
  'packageHash',w.package_hash,'materialRevision',w.material_revision,'createdAt',w.created_at,
  'profile',CASE WHEN opc_source_allowed(p_actor_id,w.source_version_id) THEN opc_profile(w.source_version_id) ELSE NULL END);
END $function$;

REVOKE ALL ON FUNCTION public.opc_topic_read_before_opening_session(uuid,uuid,uuid) FROM PUBLIC,anon,authenticated,service_role;

CREATE OR REPLACE FUNCTION public.opc_topic_read_before_opening(p_actor_id uuid, p_draft_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
BEGIN
 RETURN opc_topic_read_before_opening_session(p_actor_id,p_draft_id,NULL);
END $function$;

CREATE OR REPLACE FUNCTION public.opc_topic_read_session(p_actor_id uuid, p_draft_id uuid, p_session_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE result jsonb;w opc_topic_workspaces;o opc_topic_openings;v artifact_versions;ordinal integer;acct uuid;
BEGIN
 IF opc_draft_readonly(p_actor_id,p_draft_id) THEN RAISE EXCEPTION 'CONTENT_ERASED' USING ERRCODE='42501'; END IF; -- 0249 read-only
 result:=opc_topic_read_before_opening_session(p_actor_id,p_draft_id,p_session_id);
 IF NOT (result->>'bound')::boolean THEN RETURN result;END IF;
 SELECT * INTO w FROM opc_topic_workspaces WHERE session_id=(result->>'sessionId')::uuid AND actor_id=p_actor_id;
 SELECT * INTO v FROM artifact_versions WHERE id=w.source_version_id;
 SELECT * INTO o FROM opc_topic_openings WHERE session_id=w.session_id;
 -- CONTENT-CONVERSATION-2 (0541): the version shown to the user is the one the library rail and the strategy history show, its
 -- ordinal in an account's strategy history (opc_account_strategy_history 'version'), not the project's publish counter: staging
 -- validation batch 6 saw "绑定 v10" here against "当前 v9" in the rail. The first account of this user whose history holds the bound
 -- version gives it; an account that cannot be read is skipped. With none, the count of allowed versions of the bound version's
 -- project up to it (the shared part of every account's history).
 -- 0545 (review of #1993): only the accounts of this draft's business are read (the bound version is theirs), and only the two
 -- refusals of an account that cannot be read (CONTENT_ERASED, OPC_DENIED) are skipped; any other error is raised as before.
 FOR acct IN SELECT a.project_id FROM opc_accounts a JOIN opc_draft_businesses db ON db.business_id=a.business_id
   WHERE db.draft_id=p_draft_id AND a.actor_id=p_actor_id ORDER BY a.project_id LOOP
  BEGIN
   SELECT (h->>'version')::integer INTO ordinal FROM jsonb_array_elements(opc_account_strategy_history(p_actor_id,acct)) h
    WHERE h->>'id'=w.source_version_id::text;
  EXCEPTION WHEN OTHERS THEN
   IF SQLERRM NOT IN ('CONTENT_ERASED','OPC_DENIED') THEN RAISE; END IF;
   ordinal:=NULL;
  END;
  EXIT WHEN ordinal IS NOT NULL;
 END LOOP;
 IF ordinal IS NULL AND v.id IS NOT NULL THEN
  SELECT count(*)::integer INTO ordinal FROM artifact_versions x WHERE x.project_id=v.project_id
   AND (x.created_at,x.id)<=(v.created_at,v.id) AND opc_source_allowed(p_actor_id,x.id);
 END IF;
 RETURN result||jsonb_build_object('sourceRoundId',v.round_id,'sourceVersion',ordinal,
  'opening',CASE WHEN o.request_id IS NOT NULL THEN jsonb_build_object('draftId',p_draft_id,'requestId',o.request_id,'input',o.input,'executionId',(SELECT t.request_id FROM turns t WHERE t.actor_id=p_actor_id AND t.session_id=w.session_id AND t.request_id=o.request_id)) ELSE NULL END);
END $function$;

REVOKE ALL ON FUNCTION public.opc_topic_read_session(uuid,uuid,uuid) FROM PUBLIC,anon,authenticated,service_role;

GRANT EXECUTE ON FUNCTION public.opc_topic_read_session(uuid,uuid,uuid) TO service_role;

CREATE OR REPLACE FUNCTION public.opc_topic_read(p_actor_id uuid, p_draft_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
BEGIN
 RETURN opc_topic_read_session(p_actor_id,p_draft_id,NULL);
END $function$;

CREATE OR REPLACE FUNCTION public.opc_topic_consent_session(p_actor_id uuid, p_draft_id uuid, p_source_version_id uuid, p_session_id uuid, p_create_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE w opc_topic_workspaces; result jsonb; d opc_drafts; ap artifact_projects; v artifact_versions; r artifact_rounds; old_version bigint;
 mat jsonb; n bigint; floor_seq bigint;
BEGIN
 -- 0324 archived business guard
 IF true THEN PERFORM opc_assert_business_writable(p_actor_id,jsonb_build_object('draftId',p_draft_id)); END IF;

 IF opc_draft_readonly(p_actor_id,p_draft_id) THEN RAISE EXCEPTION 'CONTENT_ERASED' USING ERRCODE='42501'; END IF; -- 0249 read-only
 PERFORM bill2_actor(p_actor_id);
 IF NOT EXISTS(SELECT 1 FROM opc_drafts WHERE draft_id=p_draft_id AND actor_id=p_actor_id) THEN RAISE EXCEPTION 'OPC_DENIED';END IF;
 PERFORM pg_advisory_xact_lock(hashtextextended(p_draft_id::text,113));
 IF p_create_id IS NOT NULL AND p_session_id IS NOT NULL THEN RAISE EXCEPTION 'OPC_TOPIC_INPUT';END IF;
 IF p_create_id IS NULL THEN
  SELECT * INTO w FROM opc_topic_workspaces WHERE actor_id=p_actor_id AND session_id=opc_topic_session(p_actor_id,p_draft_id,p_session_id);
  IF w.session_id IS NULL AND p_session_id IS NOT NULL THEN RAISE EXCEPTION 'OPC_TOPIC_UNBOUND';END IF;
 END IF;
 IF w.draft_id IS NOT NULL AND w.source_version_id IS DISTINCT FROM p_source_version_id THEN
  -- Owner 2026-11-02 (option A): after the positioning is updated the user can start the topic work again on the latest
  -- positioning. Only the newest formal version of this draft's project qualifies, and only the same pinned method revision.
  SELECT * INTO d FROM opc_drafts WHERE draft_id=p_draft_id AND actor_id=p_actor_id;
  SELECT * INTO ap FROM artifact_projects WHERE id=d.project_id AND actor_id=p_actor_id;
  SELECT * INTO v FROM artifact_versions WHERE id=p_source_version_id AND project_id=d.project_id;
  SELECT version INTO old_version FROM artifact_versions WHERE id=w.source_version_id;
  IF ap.id IS NULL OR v.id IS NULL OR v.version IS DISTINCT FROM ap.current_version OR v.version<=coalesce(old_version,0)
   THEN RAISE EXCEPTION 'OPC_TOPIC_SOURCE_CHANGED';END IF;
  IF NOT opc_source_allowed(p_actor_id,v.id) THEN RAISE EXCEPTION 'OPC_TOPIC_SOURCE_DENIED';END IF;
  SELECT * INTO r FROM artifact_rounds WHERE id=v.round_id AND project_id=d.project_id;
  IF r.id IS NULL OR r.state<>'published' OR jsonb_typeof(r.workflow->'planResources') IS DISTINCT FROM 'array'
   OR jsonb_array_length(r.workflow->'planResources')=0 THEN RAISE EXCEPTION 'OPC_TOPIC_SKILL_MISSING';END IF;
  IF r.revision_id IS DISTINCT FROM w.revision_id OR ap.module_id IS DISTINCT FROM w.module_id OR ap.skill_id IS DISTINCT FROM w.skill_id
   THEN RAISE EXCEPTION 'OPC_TOPIC_SOURCE_CHANGED';END IF;
  -- An old turn still running (another tab) would write its messages after the floor: wait for the session lock, then refuse.
  PERFORM 1 FROM runtime_sessions WHERE id=w.session_id AND actor_id=p_actor_id FOR UPDATE;
  IF EXISTS(SELECT 1 FROM runtime_sessions WHERE id=w.session_id AND active_turn_id IS NOT NULL) THEN RAISE EXCEPTION 'OPC_TOPIC_TURN_ACTIVE';END IF;
  -- The same conversation, a new material revision; what the model is sent from the old conversation starts after floor_seq.
  SELECT coalesce(max(revision),0) INTO n FROM runtime_scope_material WHERE session_id=w.session_id;
  mat:=runtime_material(p_actor_id,w.session_id,'save',gen_random_uuid(),n,
   jsonb_build_object('brief','topic:first-week','material',opc_source_material(v.id,'topic:first-week'),'roundId',NULL));
  SELECT coalesce(max(seq),0) INTO floor_seq FROM session_messages WHERE session_id=w.session_id;
  -- The only update the binding's guard lets through: the marker names this session and this transaction.
  PERFORM set_config('graylum.topic_rebind',w.session_id::text||':'||txid_current()::text,true);
  UPDATE opc_topic_workspaces SET source_version_id=v.id,source_hash=coalesce(v.report_hash,''),
   material_revision=(mat->>'revision')::bigint,history_floor_seq=floor_seq WHERE session_id=w.session_id AND actor_id=p_actor_id;
  PERFORM set_config('graylum.topic_rebind','',true);
  RETURN opc_topic_read_session(p_actor_id,p_draft_id,w.session_id);
 END IF;
 IF NOT opc_source_allowed(p_actor_id,p_source_version_id) THEN RAISE EXCEPTION 'OPC_TOPIC_SOURCE_DENIED';END IF;
 result:=opc_topic_bind(p_actor_id,p_draft_id,coalesce(w.request_id,p_create_id,gen_random_uuid()),p_source_version_id);
 w.session_id:=(result->>'sessionId')::uuid;
 -- Upgraded workspaces with any prior topic turn already started their work.
 -- Do not append an automatic opening to an existing conversation.
 IF NOT EXISTS(SELECT 1 FROM opc_turns t WHERE t.session_id=w.session_id AND t.purpose='topic') THEN
  INSERT INTO opc_topic_openings(session_id,draft_id,input) VALUES(w.session_id,p_draft_id,'请根据已确认的定位和选题方法，提出第一周选题候选；区分已确认事实与建议，缺少必要信息时先问我。') ON CONFLICT(session_id) DO NOTHING;
 END IF;
 RETURN opc_topic_read_session(p_actor_id,p_draft_id,w.session_id);
END $function$;

REVOKE ALL ON FUNCTION public.opc_topic_consent_session(uuid,uuid,uuid,uuid,uuid) FROM PUBLIC,anon,authenticated,service_role;

GRANT EXECUTE ON FUNCTION public.opc_topic_consent_session(uuid,uuid,uuid,uuid,uuid) TO service_role;

CREATE OR REPLACE FUNCTION public.opc_topic_consent(p_actor_id uuid, p_draft_id uuid, p_source_version_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
BEGIN
 RETURN opc_topic_consent_session(p_actor_id,p_draft_id,p_source_version_id,NULL,NULL);
END $function$;

CREATE OR REPLACE FUNCTION public.topic_turn_source_session(p_actor_id uuid, p_draft_id uuid, p_request_id uuid, p_session_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE d opc_drafts;w opc_topic_workspaces;r artifact_rounds;m runtime_scope_material;
BEGIN
 SELECT * INTO d FROM opc_drafts WHERE draft_id=p_draft_id AND actor_id=p_actor_id;
 IF d.draft_id IS NULL THEN RAISE EXCEPTION 'OPC_TOPIC_UNBOUND';END IF;
 -- An archived business is read-only (0324), a deleted conversation's draft too (0249), as opc_topic_material; without its row locks.
 IF EXISTS(SELECT 1 FROM opc_draft_businesses db JOIN opc_businesses b ON b.id=db.business_id AND b.actor_id=p_actor_id
   WHERE db.draft_id=d.draft_id AND b.archived_at IS NOT NULL) THEN RAISE EXCEPTION 'OPC_BUSINESS_ARCHIVED';END IF;
 IF opc_draft_readonly(p_actor_id,p_draft_id) THEN RAISE EXCEPTION 'CONTENT_ERASED' USING ERRCODE='42501';END IF;
 SELECT * INTO w FROM opc_topic_workspaces WHERE actor_id=p_actor_id AND session_id=opc_topic_session(p_actor_id,p_draft_id,p_session_id);
 IF w.draft_id IS NULL THEN RAISE EXCEPTION 'OPC_TOPIC_UNBOUND';END IF;
 IF NOT opc_source_allowed(p_actor_id,w.source_version_id) THEN RAISE EXCEPTION 'OPC_TOPIC_SOURCE_REVOKED';END IF;
 -- A turn opens only on the latest formal positioning: a workspace behind it is read-only until the user starts again on the new version.
 IF (SELECT v.version FROM artifact_versions v WHERE v.id=w.source_version_id)
  IS DISTINCT FROM (SELECT ap.current_version FROM artifact_projects ap WHERE ap.id=d.project_id) THEN
  RAISE EXCEPTION 'OPC_TOPIC_SOURCE_CHANGED';END IF;
 SELECT * INTO m FROM runtime_scope_material WHERE session_id=w.session_id AND revision=w.material_revision;
 IF m.session_id IS NULL OR m.revoked THEN RAISE EXCEPTION 'OPC_TOPIC_MATERIAL_MISSING';END IF;
 SELECT * INTO r FROM artifact_rounds WHERE id=(SELECT round_id FROM artifact_versions WHERE id=w.source_version_id);
 IF r.id IS NULL THEN RAISE EXCEPTION 'OPC_TOPIC_UNBOUND';END IF;
 IF jsonb_typeof(r.workflow->'planResources') IS DISTINCT FROM 'array' OR jsonb_array_length(r.workflow->'planResources')=0 THEN
  RAISE EXCEPTION 'OPC_TOPIC_SKILL_MISSING';END IF;
 RETURN jsonb_build_object('sessionId',w.session_id,'moduleId',w.module_id,'skillId',w.skill_id,'revisionId',w.revision_id,
  'packageHash',r.package_hash,'resources',r.workflow->'planResources','sourceVersionId',w.source_version_id,
  'historyFloor',w.history_floor_seq,
  'material',jsonb_build_object('sessionId',m.session_id,'revision',m.revision,'hash',m.content_hash,'content',m.content));
END $function$;

REVOKE ALL ON FUNCTION public.topic_turn_source_session(uuid,uuid,uuid,uuid) FROM PUBLIC,anon,authenticated,service_role;

GRANT EXECUTE ON FUNCTION public.topic_turn_source_session(uuid,uuid,uuid,uuid) TO service_role;

CREATE OR REPLACE FUNCTION public.topic_turn_source(p_actor_id uuid, p_draft_id uuid, p_request_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
BEGIN
 RETURN topic_turn_source_session(p_actor_id,p_draft_id,p_request_id,NULL);
END $function$;

CREATE OR REPLACE FUNCTION public.opc_topic_material(p_actor_id uuid, p_draft_id uuid, p_request_id uuid, p_input text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE w opc_topic_workspaces;r artifact_rounds;m runtime_scope_material;o opc_turns;h text;
BEGIN
 -- 0324 archived business guard
 IF true THEN PERFORM opc_assert_business_writable(p_actor_id,jsonb_build_object('draftId',p_draft_id)); END IF;

 IF opc_draft_readonly(p_actor_id,p_draft_id) THEN RAISE EXCEPTION 'CONTENT_ERASED' USING ERRCODE='42501'; END IF; -- 0249 read-only
 PERFORM bill2_actor(p_actor_id);
 IF p_request_id IS NULL OR p_input IS NULL OR char_length(p_input) NOT BETWEEN 1 AND 8000 THEN RAISE EXCEPTION 'OPC_TOPIC_INPUT';END IF;
 SELECT * INTO w FROM opc_topic_workspaces WHERE actor_id=p_actor_id AND session_id=opc_topic_session(p_actor_id,p_draft_id,NULL);
 IF w.draft_id IS NULL THEN RAISE EXCEPTION 'OPC_TOPIC_UNBOUND';END IF;
 PERFORM 1 FROM runtime_sessions WHERE id=w.session_id AND actor_id=p_actor_id FOR UPDATE;
 IF NOT FOUND THEN RAISE EXCEPTION 'OPC_TOPIC_UNBOUND';END IF;
 IF NOT opc_source_allowed(p_actor_id,w.source_version_id) THEN RAISE EXCEPTION 'OPC_TOPIC_SOURCE_REVOKED';END IF;
 h:=artifact_hash(to_jsonb(p_input));
 SELECT * INTO o FROM opc_turns WHERE session_id=w.session_id AND request_id=p_request_id;
 IF o.token IS NOT NULL THEN
  IF o.purpose IS DISTINCT FROM 'topic' OR o.draft_id IS DISTINCT FROM w.draft_id OR o.input_hash IS DISTINCT FROM h
   THEN RAISE EXCEPTION 'OPC_REQUEST_CONFLICT';END IF;
  RETURN jsonb_build_object('revision',o.material_revision,'turnToken',o.token,'sessionId',w.session_id,
   'moduleId',w.module_id,'skillId',w.skill_id,'revisionId',w.revision_id,'sourceVersionId',w.source_version_id);
 END IF;
 SELECT * INTO m FROM runtime_scope_material WHERE session_id=w.session_id AND revision=w.material_revision;
 IF m.session_id IS NULL OR m.revoked THEN RAISE EXCEPTION 'OPC_TOPIC_MATERIAL_MISSING';END IF;
 SELECT * INTO r FROM artifact_rounds WHERE id=(SELECT round_id FROM artifact_versions WHERE id=w.source_version_id);
 IF r.id IS NULL THEN RAISE EXCEPTION 'OPC_TOPIC_UNBOUND';END IF;
 INSERT INTO opc_turns(draft_id,session_id,request_id,round_id,step_id,purpose,material_revision,input_hash)
  VALUES(w.draft_id,w.session_id,p_request_id,r.id,'topic','topic',m.revision,h) RETURNING * INTO o;
 RETURN jsonb_build_object('revision',o.material_revision,'turnToken',o.token,'sessionId',w.session_id,
  'moduleId',w.module_id,'skillId',w.skill_id,'revisionId',w.revision_id,'sourceVersionId',w.source_version_id);
END $function$;

CREATE OR REPLACE FUNCTION public.opc_topic_draft_read_session(p_actor_id uuid, p_draft_id uuid, p_session_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
BEGIN
 IF opc_draft_readonly(p_actor_id,p_draft_id) THEN RAISE EXCEPTION 'CONTENT_ERASED' USING ERRCODE='42501'; END IF; -- 0249 read-only
 PERFORM bill2_actor(p_actor_id);
 IF NOT EXISTS(SELECT 1 FROM opc_drafts WHERE draft_id=p_draft_id AND actor_id=p_actor_id) THEN RAISE EXCEPTION 'OPC_DENIED';END IF;
 RETURN coalesce((SELECT jsonb_build_object('draftVersionId',id,'requestId',request_id,'version',version,'sourceVersionId',source_version_id,
  'body',CASE WHEN opc_source_allowed(p_actor_id,source_version_id) THEN body ELSE NULL END,'createdAt',created_at)
  FROM opc_topic_draft_versions WHERE actor_id=p_actor_id AND session_id=opc_topic_session(p_actor_id,p_draft_id,p_session_id) ORDER BY version DESC LIMIT 1),jsonb_build_object('version',0));
END $function$;

REVOKE ALL ON FUNCTION public.opc_topic_draft_read_session(uuid,uuid,uuid) FROM PUBLIC,anon,authenticated,service_role;

GRANT EXECUTE ON FUNCTION public.opc_topic_draft_read_session(uuid,uuid,uuid) TO service_role;

CREATE OR REPLACE FUNCTION public.opc_topic_draft_read(p_actor_id uuid, p_draft_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
BEGIN
 RETURN opc_topic_draft_read_session(p_actor_id,p_draft_id,NULL);
END $function$;

CREATE OR REPLACE FUNCTION public.opc_topic_draft_save_session(p_actor_id uuid, p_draft_id uuid, p_request_id uuid, p_expected_version bigint, p_source_version_id uuid, p_body jsonb, p_session_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE sid uuid;d opc_drafts;v opc_topic_draft_versions;n bigint;req jsonb;item jsonb;
BEGIN
 -- 0324 archived business guard
 IF true THEN PERFORM opc_assert_business_writable(p_actor_id,jsonb_build_object('draftId',p_draft_id)); END IF;

 IF opc_draft_readonly(p_actor_id,p_draft_id) THEN RAISE EXCEPTION 'CONTENT_ERASED' USING ERRCODE='42501'; END IF; -- 0249 read-only
 PERFORM bill2_actor(p_actor_id);
 SELECT * INTO d FROM opc_drafts WHERE draft_id=p_draft_id AND actor_id=p_actor_id;
 IF d.draft_id IS NULL THEN RAISE EXCEPTION 'OPC_DENIED';END IF;
 PERFORM 1 FROM artifact_projects WHERE id=d.project_id FOR UPDATE;
 sid:=opc_topic_session(p_actor_id,p_draft_id,p_session_id);
 IF sid IS NULL THEN RAISE EXCEPTION 'OPC_TOPIC_UNBOUND';END IF;
 req:=jsonb_build_object('expectedVersion',p_expected_version,'sourceVersionId',p_source_version_id,'body',p_body);
 SELECT * INTO v FROM opc_topic_draft_versions WHERE session_id=sid AND actor_id=p_actor_id AND request_id=p_request_id;
 IF FOUND THEN IF v.request<>req THEN RAISE EXCEPTION 'OPC_REQUEST_CONFLICT';END IF;
 ELSE
  SELECT coalesce(max(version),0) INTO n FROM opc_topic_draft_versions WHERE session_id=sid AND actor_id=p_actor_id;
  IF n IS DISTINCT FROM p_expected_version THEN RAISE EXCEPTION 'OPC_VERSION_CONFLICT';END IF;
  IF NOT opc_source_allowed(p_actor_id,p_source_version_id) OR NOT EXISTS(SELECT 1 FROM artifact_versions WHERE id=p_source_version_id AND project_id=d.project_id)
   OR jsonb_typeof(p_body) IS DISTINCT FROM 'array' OR jsonb_array_length(p_body) NOT BETWEEN 1 AND 28 OR octet_length(p_body::text)>64000
  THEN RAISE EXCEPTION 'OPC_PLAN_INVALID';END IF;
  FOR item IN SELECT value FROM jsonb_array_elements(p_body) LOOP
   IF (item ? 'contentType' AND coalesce(item->>'contentType','') NOT IN ('article','image_text','video','unknown')) OR item-ARRAY['id','platform','account','title','brief','day','contentType']<>'{}' OR coalesce(item->>'id','')!~*'^[0-9a-f-]{36}$'
    OR coalesce(item->>'platform','')!~'^[a-z0-9_-]{1,32}$' OR coalesce(item->>'account','')!~'^[a-z0-9][a-z0-9._:-]{0,127}$'
    OR char_length(coalesce(item->>'title','')) NOT BETWEEN 1 AND 160 OR char_length(coalesce(item->>'brief','')) NOT BETWEEN 1 AND 2000
    OR coalesce(item->>'day','')!~'^\d{4}-\d{2}-\d{2}$' THEN RAISE EXCEPTION 'OPC_PLAN_INVALID';END IF;
  END LOOP;
  IF jsonb_array_length(p_body)<>(SELECT count(DISTINCT x->>'id') FROM jsonb_array_elements(p_body) x) THEN RAISE EXCEPTION 'OPC_DUPLICATE_ITEM';END IF;
  INSERT INTO opc_topic_draft_versions(session_id,draft_id,actor_id,version,source_version_id,request_id,request,body)
   VALUES(sid,p_draft_id,p_actor_id,n+1,p_source_version_id,p_request_id,req,p_body) RETURNING * INTO v;
 END IF;
 RETURN jsonb_build_object('draftVersionId',v.id,'version',v.version,'body',v.body);
END $function$;

REVOKE ALL ON FUNCTION public.opc_topic_draft_save_session(uuid,uuid,uuid,bigint,uuid,jsonb,uuid) FROM PUBLIC,anon,authenticated,service_role;

CREATE OR REPLACE FUNCTION public.opc_topic_draft_save(p_actor_id uuid, p_draft_id uuid, p_request_id uuid, p_expected_version bigint, p_source_version_id uuid, p_body jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
BEGIN
 RETURN opc_topic_draft_save_session(p_actor_id,p_draft_id,p_request_id,p_expected_version,p_source_version_id,p_body,NULL);
END $function$;

CREATE OR REPLACE FUNCTION public.opc_topic_original_session(a uuid, did uuid, vid uuid, eid uuid, p_session_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE w opc_topic_workspaces;d opc_drafts;raw text;part text[];candidate jsonb;result jsonb;source_turn jsonb;source_session uuid;
BEGIN
 -- CORE-PATH-V2 V2-12: eid is a topic turn's request id (the page's handle, as for a report); an old execution is no source.
 IF opc_data_source_turn(a,eid) IS NULL THEN RAISE EXCEPTION 'OPC_TOPIC_SOURCE_INVALID';END IF;
 source_turn:=opc_data_turn(a,eid);source_session:=(source_turn->>'sessionId')::uuid;raw:=source_turn->>'body';
 SELECT * INTO d FROM opc_drafts WHERE draft_id=did AND actor_id=a;
 SELECT * INTO w FROM opc_topic_workspaces WHERE session_id=opc_topic_session(a,did,p_session_id) AND actor_id=a;
 IF d.draft_id IS NULL OR w.session_id IS DISTINCT FROM source_session OR w.source_version_id IS DISTINCT FROM vid
  OR NOT opc_source_allowed(a,vid) THEN RAISE EXCEPTION 'OPC_TOPIC_SOURCE_INVALID';END IF;
 -- A reply from before the workspace was re-bound to a newer positioning is no source: it cannot be saved or adopted on the new version.
 IF w.history_floor_seq>0 AND (EXISTS(SELECT 1 FROM turns t JOIN session_messages m ON m.turn_id=t.id
   WHERE t.actor_id=a AND t.request_id=eid AND m.session_id=source_session AND m.seq<=w.history_floor_seq)) THEN
  RAISE EXCEPTION 'OPC_TOPIC_SOURCE_INVALID';END IF;
 IF raw IS NULL THEN RAISE EXCEPTION 'OPC_TOPIC_SOURCE_INVALID';END IF;
 FOR part IN SELECT regexp_matches(raw,'```(?:json)?\s*(\[[\s\S]*?\])\s*```','g') LOOP
  BEGIN
   candidate:=part[1]::jsonb;
   IF jsonb_typeof(candidate)='array' AND jsonb_array_length(candidate) BETWEEN 1 AND 28 THEN result:=candidate;END IF;
  EXCEPTION WHEN invalid_text_representation THEN NULL;END;
 END LOOP;
 BEGIN
  candidate:=btrim(raw)::jsonb;
  IF jsonb_typeof(candidate)='array' AND jsonb_array_length(candidate) BETWEEN 1 AND 28 THEN result:=candidate;END IF;
 EXCEPTION WHEN invalid_text_representation THEN NULL;END;
 IF result IS NULL OR EXISTS(SELECT 1 FROM jsonb_array_elements(result) x
  WHERE jsonb_typeof(x)<>'object' OR coalesce(x->>'id','')!~*'^[a-f0-9]{8}(-[a-f0-9]{4}){3}-[a-f0-9]{12}$'
   OR nullif(btrim(x->>'title'),'') IS NULL OR nullif(btrim(x->>'brief'),'') IS NULL)
  OR (SELECT count(DISTINCT x->>'id') FROM jsonb_array_elements(result) x)<>jsonb_array_length(result)
 THEN RAISE EXCEPTION 'OPC_TOPIC_SOURCE_INVALID';END IF;
 RETURN result;
END $function$;

REVOKE ALL ON FUNCTION public.opc_topic_original_session(uuid,uuid,uuid,uuid,uuid) FROM PUBLIC,anon,authenticated,service_role;

CREATE OR REPLACE FUNCTION public.opc_topic_original(a uuid, did uuid, vid uuid, eid uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
BEGIN
 RETURN opc_topic_original_session(a,did,vid,eid,NULL);
END $function$;

CREATE OR REPLACE FUNCTION public.opc_topic_draft_from_execution_session(p_actor_id uuid, p_draft_id uuid, p_request_id uuid, p_expected_version bigint, p_source_version_id uuid, p_execution_id uuid, p_body jsonb, p_session_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE original jsonb;result jsonb;prior opc_data_events;project uuid;source_turn bigint;
BEGIN
 -- 0324 archived business guard
 IF true THEN PERFORM opc_assert_business_writable(p_actor_id,jsonb_build_object('draftId',p_draft_id)); END IF;

 IF opc_draft_readonly(p_actor_id,p_draft_id) THEN RAISE EXCEPTION 'CONTENT_ERASED' USING ERRCODE='42501'; END IF; -- 0249 read-only
 original:=opc_topic_original_session(p_actor_id,p_draft_id,p_source_version_id,p_execution_id,p_session_id);
 source_turn:=opc_data_source_turn(p_actor_id,p_execution_id);
 SELECT project_id INTO project FROM opc_drafts WHERE draft_id=p_draft_id AND actor_id=p_actor_id;
 PERFORM 1 FROM artifact_projects WHERE id=project FOR UPDATE;
 IF jsonb_typeof(p_body) IS DISTINCT FROM 'array' OR EXISTS(SELECT 1 FROM jsonb_array_elements(p_body) x
  WHERE NOT EXISTS(SELECT 1 FROM jsonb_array_elements(original) o WHERE o->>'id'=x->>'id'))
 THEN RAISE EXCEPTION 'OPC_TOPIC_SOURCE_INVALID';END IF;
 SELECT * INTO prior FROM opc_data_events WHERE actor_id=p_actor_id AND request_id=p_request_id AND item_key='';
 IF FOUND AND (prior.action<>'topic_draft' OR opc_data_event_source(prior)<>p_execution_id OR prior.project_id<>project
  OR prior.source_version_id<>p_source_version_id OR prior.adopted IS DISTINCT FROM p_body)
 THEN RAISE EXCEPTION 'OPC_REQUEST_CONFLICT';END IF;
 result:=opc_topic_draft_save_session(p_actor_id,p_draft_id,p_request_id,p_expected_version,p_source_version_id,p_body,p_session_id);
 IF prior.request_id IS NULL THEN
  INSERT INTO opc_data_events(actor_id,request_id,item_key,action,execution_id,turn_actor_id,turn_id,project_id,source_version_id,original,adopted)
  VALUES(p_actor_id,p_request_id,'','topic_draft',CASE WHEN source_turn IS NULL THEN p_execution_id END,
   CASE WHEN source_turn IS NOT NULL THEN p_actor_id END,source_turn,project,p_source_version_id,original,p_body);
 END IF;
 RETURN result;
END $function$;

REVOKE ALL ON FUNCTION public.opc_topic_draft_from_execution_session(uuid,uuid,uuid,bigint,uuid,uuid,jsonb,uuid) FROM PUBLIC,anon,authenticated,service_role;

GRANT EXECUTE ON FUNCTION public.opc_topic_draft_from_execution_session(uuid,uuid,uuid,bigint,uuid,uuid,jsonb,uuid) TO service_role;

CREATE OR REPLACE FUNCTION public.opc_topic_draft_from_execution(p_actor_id uuid, p_draft_id uuid, p_request_id uuid, p_expected_version bigint, p_source_version_id uuid, p_execution_id uuid, p_body jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
BEGIN
 RETURN opc_topic_draft_from_execution_session(p_actor_id,p_draft_id,p_request_id,p_expected_version,p_source_version_id,p_execution_id,p_body,NULL);
END $function$;

-- An AI may reuse an item UUID in two independent conversations. The source turn, not
-- that UUID, determines which adoption to display and which duplicate to refuse.
CREATE OR REPLACE FUNCTION public.opc_adoption_topic(a uuid,r uuid) RETURNS uuid
 LANGUAGE sql STABLE SET search_path TO 'public','pg_temp' AS $function$
 SELECT t.session_id FROM opc_data_events e JOIN turns t ON t.id=e.turn_id AND t.actor_id=e.turn_actor_id
 WHERE e.actor_id=a AND t.actor_id=a AND e.request_id=r AND e.action='topic_adoption' LIMIT 1
$function$;
REVOKE ALL ON FUNCTION public.opc_adoption_topic(uuid,uuid) FROM PUBLIC,anon,authenticated,service_role;

CREATE OR REPLACE FUNCTION public.opc_adopt_topics_session(p_actor_id uuid, p_draft_id uuid, p_request_id uuid, p_expected_version bigint, p_source_version_id uuid, p_body jsonb, p_accounts jsonb, p_session_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE d opc_drafts;business uuid;plan jsonb;result jsonb;target jsonb;ac opc_accounts;replay boolean;
BEGIN
 -- 0324 archived business guard
 IF true THEN PERFORM opc_assert_business_writable(p_actor_id,jsonb_build_object('draftId',p_draft_id)); END IF;

 IF opc_draft_readonly(p_actor_id,p_draft_id) THEN RAISE EXCEPTION 'CONTENT_ERASED' USING ERRCODE='42501'; END IF; -- 0249 read-only
 PERFORM bill2_actor(p_actor_id);
 PERFORM pg_advisory_xact_lock(hashtextextended(p_actor_id::text,107));
 SELECT * INTO d FROM opc_drafts WHERE draft_id=p_draft_id AND actor_id=p_actor_id;
 IF d.draft_id IS NULL THEN RAISE EXCEPTION 'OPC_DENIED';END IF;
 SELECT EXISTS(SELECT 1 FROM opc_plans WHERE draft_id=p_draft_id AND request_id=p_request_id) INTO replay;
 SELECT business_id INTO business FROM opc_draft_businesses WHERE draft_id=d.draft_id;
 IF business IS NULL THEN RAISE EXCEPTION 'OPC_BUSINESS_DENIED';END IF;
 IF NOT replay AND EXISTS(
  SELECT 1 FROM jsonb_array_elements(p_body) proposed(value)
  JOIN opc_items adopted ON adopted.item_key=(proposed.value->>'id')::uuid
  JOIN opc_plans prior ON prior.id=adopted.plan_id
  WHERE prior.draft_id=p_draft_id AND (p_session_id IS NULL OR
   opc_adoption_topic(p_actor_id,prior.request_id) IS NOT DISTINCT FROM p_session_id)
 ) THEN RAISE EXCEPTION 'OPC_TOPIC_ALREADY_ADOPTED';END IF;
 FOR target IN SELECT value FROM jsonb_array_elements(p_accounts) LOOP
  SELECT * INTO ac FROM opc_accounts WHERE actor_id=p_actor_id AND platform=target->>'platform' AND account_key=target->>'account';
  IF ac.project_id IS NOT NULL AND ac.business_id IS NOT NULL AND ac.business_id IS DISTINCT FROM business THEN RAISE EXCEPTION 'OPC_BUSINESS_CONFLICT';END IF;
 END LOOP;
 plan:=opc_save_plan(p_actor_id,p_draft_id,p_request_id,p_expected_version,p_source_version_id,p_body);
 result:=opc_handoff_b1(p_actor_id,p_draft_id,p_request_id,(plan->>'planId')::uuid,p_accounts);
 -- Publishing alone selects the business's current formal positioning. Using
 -- a historical draft later must not roll that source backwards.
 RETURN jsonb_build_object('planId',plan->>'planId','version',(plan->>'version')::bigint,'items',result);
END $function$;
REVOKE ALL ON FUNCTION public.opc_adopt_topics_session(uuid,uuid,uuid,bigint,uuid,jsonb,jsonb,uuid) FROM PUBLIC,anon,authenticated,service_role;

CREATE OR REPLACE FUNCTION public.opc_adopt_topics(p_actor_id uuid, p_draft_id uuid, p_request_id uuid, p_expected_version bigint, p_source_version_id uuid, p_body jsonb, p_accounts jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
BEGIN
 RETURN opc_adopt_topics_session(p_actor_id,p_draft_id,p_request_id,p_expected_version,p_source_version_id,p_body,p_accounts,NULL);
END $function$;

CREATE OR REPLACE FUNCTION public.opc_adopt_topics_with_source_session(p_actor_id uuid, p_draft_id uuid, p_request_id uuid, p_expected_version bigint, p_source_version_id uuid, p_body jsonb, p_accounts jsonb, p_sources jsonb, p_source_draft_version_id uuid, p_session_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE item jsonb;original jsonb;eid uuid;ids uuid[];project uuid;result jsonb;bound jsonb:='[]';prior opc_data_events;
BEGIN
 -- 0324 archived business guard
 IF true THEN PERFORM opc_assert_business_writable(p_actor_id,jsonb_build_object('draftId',p_draft_id)); END IF;

 IF opc_draft_readonly(p_actor_id,p_draft_id) THEN RAISE EXCEPTION 'CONTENT_ERASED' USING ERRCODE='42501'; END IF; -- 0249 read-only
 PERFORM 1 FROM profiles WHERE id=p_actor_id FOR SHARE;PERFORM bill2_actor(p_actor_id);
 -- Same actor lock as the existing adoption RPC, before project locking.
 PERFORM pg_advisory_xact_lock(hashtextextended(p_actor_id::text,107));
 SELECT project_id INTO project FROM opc_drafts WHERE draft_id=p_draft_id AND actor_id=p_actor_id;
 IF project IS NULL THEN RAISE EXCEPTION 'OPC_DENIED';END IF;
 IF jsonb_typeof(p_body) IS DISTINCT FROM 'array' OR jsonb_array_length(p_body) NOT BETWEEN 1 AND 28
 THEN RAISE EXCEPTION 'OPC_TOPIC_SOURCE_INVALID';END IF;
 IF p_sources IS NOT NULL AND (jsonb_typeof(p_sources) IS DISTINCT FROM 'array'
  OR jsonb_array_length(p_sources)<>jsonb_array_length(p_body)
  OR (SELECT count(DISTINCT x->>'itemId') FROM jsonb_array_elements(p_sources) x)<>jsonb_array_length(p_body)
  OR EXISTS(SELECT 1 FROM jsonb_array_elements(p_sources) x WHERE x-ARRAY['itemId','executionId']<>'{}'
    OR NOT EXISTS(SELECT 1 FROM jsonb_array_elements(p_body) i WHERE i->>'id'=x->>'itemId')))
 THEN RAISE EXCEPTION 'OPC_TOPIC_SOURCE_INVALID';END IF;
 FOR item IN SELECT value FROM jsonb_array_elements(p_body) LOOP
  SELECT * INTO prior FROM opc_data_events WHERE actor_id=p_actor_id AND request_id=p_request_id AND item_key=item->>'id';
  IF p_sources IS NOT NULL THEN
   SELECT (x->>'executionId')::uuid INTO eid FROM jsonb_array_elements(p_sources) x WHERE x->>'itemId'=item->>'id';
  ELSIF p_source_draft_version_id IS NULL AND prior.request_id IS NOT NULL THEN eid:=opc_data_event_source(prior);
  ELSE
   -- Bind the submitted immutable draft identity even after another tab saves a revision.
   -- Old requests without identity must prove a unique source across history or fail closed.
   WITH submitted AS (
    SELECT * FROM opc_topic_draft_versions WHERE actor_id=p_actor_id AND session_id=opc_topic_session(p_actor_id,p_draft_id,p_session_id)
     AND (p_source_draft_version_id IS NULL OR id=p_source_draft_version_id)
   )
   SELECT array_agg(DISTINCT candidate.id) INTO ids FROM (
    SELECT opc_data_event_source(event) AS id FROM submitted v JOIN opc_data_events event ON event.request_id=v.request_id
    WHERE event.actor_id=p_actor_id AND event.project_id=project AND event.source_version_id=p_source_version_id
     AND event.action='topic_draft' AND v.erased_at IS NULL AND v.source_version_id=p_source_version_id
     AND EXISTS(SELECT 1 FROM jsonb_array_elements(v.body) o WHERE o->>'id'=item->>'id')
   ) candidate;
   IF cardinality(ids) IS DISTINCT FROM 1 THEN RAISE EXCEPTION 'OPC_TOPIC_SOURCE_REQUIRED';END IF;
   eid:=ids[1];
  END IF;
  original:=opc_topic_original_session(p_actor_id,p_draft_id,p_source_version_id,eid,p_session_id);
  SELECT o INTO original FROM jsonb_array_elements(original) o WHERE o->>'id'=item->>'id';
  IF original IS NULL THEN RAISE EXCEPTION 'OPC_TOPIC_SOURCE_INVALID';END IF;
  IF prior.request_id IS NOT NULL AND (prior.action<>'topic_adoption' OR prior.project_id<>project
   OR opc_data_event_source(prior)<>eid OR prior.adopted IS DISTINCT FROM item OR prior.source_version_id<>p_source_version_id)
  THEN RAISE EXCEPTION 'OPC_REQUEST_CONFLICT';END IF;
  bound:=bound||jsonb_build_array(jsonb_build_object('executionId',eid,'turnId',opc_data_source_turn(p_actor_id,eid),'original',original,'adopted',item));
 END LOOP;
 result:=opc_adopt_topics_session(p_actor_id,p_draft_id,p_request_id,p_expected_version,p_source_version_id,p_body,p_accounts,
  opc_topic_session(p_actor_id,p_draft_id,p_session_id));
 FOR item IN SELECT value FROM jsonb_array_elements(bound) LOOP
  INSERT INTO opc_data_events(actor_id,request_id,item_key,action,execution_id,turn_actor_id,turn_id,project_id,target_project_id,
   source_version_id,original,adopted)
  SELECT p_actor_id,p_request_id,item#>>'{adopted,id}','topic_adoption',
   CASE WHEN item->>'turnId' IS NULL THEN (item->>'executionId')::uuid END,
   CASE WHEN item->>'turnId' IS NOT NULL THEN p_actor_id END,(item->>'turnId')::bigint,project,
   i.work_item_id,p_source_version_id,item->'original',item->'adopted'
  FROM opc_items i WHERE i.plan_id=(result->>'planId')::uuid AND i.item_key=(item#>>'{adopted,id}')::uuid
  ON CONFLICT DO NOTHING;
 END LOOP;
 RETURN result;
END $function$;

REVOKE ALL ON FUNCTION public.opc_adopt_topics_with_source_session(uuid,uuid,uuid,bigint,uuid,jsonb,jsonb,jsonb,uuid,uuid) FROM PUBLIC,anon,authenticated,service_role;

GRANT EXECUTE ON FUNCTION public.opc_adopt_topics_with_source_session(uuid,uuid,uuid,bigint,uuid,jsonb,jsonb,jsonb,uuid,uuid) TO service_role;

CREATE OR REPLACE FUNCTION public.opc_adopt_topics_with_source(p_actor_id uuid, p_draft_id uuid, p_request_id uuid, p_expected_version bigint, p_source_version_id uuid, p_body jsonb, p_accounts jsonb, p_sources jsonb DEFAULT NULL::jsonb, p_source_draft_version_id uuid DEFAULT NULL::uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
BEGIN
 RETURN opc_adopt_topics_with_source_session(p_actor_id,p_draft_id,p_request_id,p_expected_version,p_source_version_id,p_body,p_accounts,p_sources,p_source_draft_version_id,NULL);
END $function$;

CREATE OR REPLACE FUNCTION public.opc_query_before_mentor_basis(p_actor_id uuid, p_draft_id uuid DEFAULT NULL::uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
-- 0249 readonly list

-- 0249 readonly flag

-- 0249 readonly read

DECLARE d opc_drafts;result jsonb;
BEGIN
 PERFORM bill2_actor(p_actor_id);
 IF p_draft_id IS NULL THEN
  RETURN jsonb_build_object('drafts',(SELECT coalesce(jsonb_agg(jsonb_build_object('draftId',draft_id,'sessionId',session_id,'projectId',project_id,'roundId',round_id,'mode',mode,'conversationDeleted',opc_draft_readonly(p_actor_id,draft_id),
   'topicSessionId',opc_topic_session(p_actor_id,draft_id,NULL),
   'topicSessions',(SELECT coalesce(jsonb_agg(jsonb_build_object('sessionId',q.session_id,'number',q.num)
      ORDER BY q.activity DESC,q.session_id),'[]') FROM (
    SELECT t.session_id,t.erased_at,row_number() OVER (ORDER BY t.created_at,t.session_id) AS num,
     greatest(t.created_at,(SELECT max(greatest(r.opened_at,r.closed_at)) FROM turns r
       WHERE r.actor_id=p_actor_id AND r.session_id=t.session_id)) AS activity
    FROM opc_topic_workspaces t WHERE t.draft_id=opc_drafts.draft_id AND t.actor_id=p_actor_id
   ) q WHERE q.erased_at IS NULL))),'[]') FROM opc_drafts
   WHERE actor_id=p_actor_id AND (NOT EXISTS(SELECT 1 FROM bill2_drafts b WHERE b.id=opc_drafts.draft_id AND b.revoked)
    OR (opc_draft_readonly(p_actor_id,draft_id) AND opc_draft_has_confirmed(draft_id)))),
   'accounts',(SELECT coalesce(jsonb_agg(jsonb_build_object('projectId',ac.project_id,'platform',platform,'account',account_key,'revision',revision,'sourceVersionId',ac.source_version_id,'profile',CASE WHEN opc_source_allowed(p_actor_id,ac.source_version_id) THEN opc_profile(ac.source_version_id) ELSE NULL END,
    'items',(SELECT coalesce(jsonb_agg(jsonb_build_object('workItemId',i.work_item_id,'title',w.work_title,'day',i.day,'brief',CASE WHEN opc_source_allowed(p_actor_id,i.source_version_id) THEN i.brief ELSE NULL END,'sessionId',ss.id)),'[]') FROM opc_items i JOIN artifact_projects w ON w.id=i.work_item_id JOIN runtime_sessions ss ON ss.actor_id=p_actor_id AND ss.scope=jsonb_build_object('kind','work_item','projectId',ac.project_id,'workItemId',i.work_item_id) WHERE i.account_project_id=ac.project_id))),'[]') FROM opc_accounts ac WHERE actor_id=p_actor_id));
 END IF;
 SELECT * INTO d FROM opc_drafts WHERE draft_id=p_draft_id AND actor_id=p_actor_id;
 IF d.draft_id IS NULL OR (NOT bill2_scope_allowed(p_actor_id,jsonb_build_object('kind','positioning_draft','draftId',d.draft_id))
  AND NOT opc_draft_readonly(p_actor_id,d.draft_id)) THEN RAISE EXCEPTION 'OPC_DENIED';END IF;
 result:=artifact_query(p_actor_id,'read',d.project_id,d.round_id);
 RETURN jsonb_build_object('conversationDeleted',opc_draft_readonly(p_actor_id,d.draft_id),'draftId',d.draft_id,'sessionId',d.session_id,'projectId',d.project_id,'roundId',d.round_id,'mode',d.mode,'snapshot',result,'information',(SELECT jsonb_object_agg(x->>'id',jsonb_build_object('schema',x->'information','values',r.steps->(x->>'id')->'information','reached',opc_historical_reach(p_actor_id,d.draft_id,x->>'id'))) FROM artifact_rounds r,jsonb_array_elements(r.workflow->'steps') x WHERE r.id=d.round_id),
 'turns','[]'::jsonb,
 'report',artifact_transition(p_actor_id,(SELECT module_id FROM artifact_projects WHERE id=d.project_id),(SELECT skill_id FROM artifact_projects WHERE id=d.project_id),'report',d.project_id,d.round_id),
 'plans',(SELECT coalesce(jsonb_agg(jsonb_build_object('planId',id,'topicSessionId',opc_adoption_topic(p_actor_id,request_id),'version',version,'sourceVersionId',source_version_id,'body',CASE WHEN opc_source_allowed(p_actor_id,source_version_id) THEN body ELSE NULL END) ORDER BY version DESC),'[]') FROM opc_plans WHERE draft_id=d.draft_id),
 'handoffs',(SELECT coalesce(jsonb_agg(jsonb_build_object('requestId',request_id,'topicSessionId',opc_adoption_topic(p_actor_id,h.request_id),'result',h.result)),'[]') FROM opc_handoffs h WHERE draft_id=d.draft_id));
END $function$;

CREATE OR REPLACE FUNCTION public.content_erasure_scope(a uuid, k text, target uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
-- R9 erasure preview

DECLARE sessions uuid[]:='{}'; executions uuid[]:='{}'; projects uuid[]:='{}'; versions uuid[]:='{}';
 content_ids uuid[]:='{}'; refs uuid[]:='{}'; turn_ids bigint[]:='{}';
 root_s runtime_sessions;root_p artifact_projects;root_c opc_content_versions;
 deleted boolean:=false;more uuid[];n integer;preserved bigint;dependents jsonb;
BEGIN
 IF a IS NULL OR target IS NULL THEN RAISE EXCEPTION 'CONTENT_NOT_FOUND' USING ERRCODE='42501'; END IF;
 IF k='answer' THEN
  -- CORE-PATH-V2 V2-12 F: an answer was one old execution; none exists any more.
  RAISE EXCEPTION 'CONTENT_NOT_FOUND' USING ERRCODE='42501';
 ELSIF k='session' THEN
  SELECT * INTO root_s FROM runtime_sessions WHERE id=target AND actor_id=a;
  IF NOT FOUND THEN RAISE EXCEPTION 'CONTENT_NOT_FOUND' USING ERRCODE='42501'; END IF;
  sessions:=ARRAY[root_s.id];deleted:=root_s.content_deleted_at IS NOT NULL OR root_s.erased_at IS NOT NULL;
 ELSIF k='artifact' THEN
  SELECT * INTO root_p FROM artifact_projects WHERE id=target AND actor_id=a;
  IF NOT FOUND THEN RAISE EXCEPTION 'CONTENT_NOT_FOUND' USING ERRCODE='42501'; END IF;
  projects:=ARRAY[root_p.id];deleted:=root_p.content_deleted_at IS NOT NULL OR root_p.erased_at IS NOT NULL;
  -- Account-specific strategy drafts are private copies in separate projects.
  projects:=projects||ARRAY(SELECT d.project_id FROM opc_account_strategy_drafts b
   JOIN opc_drafts d ON d.draft_id=b.draft_id JOIN artifact_projects p ON p.id=d.project_id
   WHERE b.account_project_id=root_p.id AND b.actor_id=a AND d.actor_id=a AND p.actor_id=a);
  versions:=ARRAY(SELECT id FROM artifact_versions WHERE project_id=ANY(projects) ORDER BY id);
  sessions:=ARRAY(SELECT w.session_id FROM opc_topic_workspaces w WHERE w.actor_id=a AND w.source_version_id=ANY(versions));
  content_ids:=ARRAY(SELECT id FROM opc_content_versions WHERE actor_id=a AND work_item_id=ANY(projects) ORDER BY id);
 ELSIF k='content' THEN
  SELECT * INTO root_c FROM opc_content_versions WHERE id=target AND actor_id=a;
  IF NOT FOUND THEN RAISE EXCEPTION 'CONTENT_NOT_FOUND' USING ERRCODE='42501'; END IF;
  content_ids:=ARRAY(SELECT id FROM opc_content_versions WHERE actor_id=a AND work_item_id=root_c.work_item_id AND kind=root_c.kind);
  deleted:=NOT EXISTS(SELECT 1 FROM opc_content_versions WHERE id=ANY(content_ids) AND erased_at IS NULL);
 ELSE RAISE EXCEPTION 'CONTENT_TARGET_INVALID' USING ERRCODE='22023'; END IF;
 -- The original producing execution predates the saved content UUID. Follow its
 -- persisted identity for the selected family only, not independent descendants.
 executions:=executions||ARRAY(SELECT execution_id FROM opc_content_versions
  WHERE actor_id=a AND id=ANY(content_ids) AND execution_id IS NOT NULL);
 -- Independent saved descendants stay intact, while their copied source contexts are invalidated.
 WITH RECURSIVE descendants(id) AS (
  SELECT id FROM opc_content_versions WHERE id=ANY(content_ids)
  UNION SELECT c.id FROM opc_content_versions c JOIN descendants d ON c.source_content_id=d.id WHERE c.actor_id=a
 ) SELECT coalesce(array_agg(id ORDER BY id),'{}') INTO refs FROM descendants;
 refs:=refs||executions||sessions||projects||versions||content_ids||
  ARRAY(SELECT id FROM artifact_evidence WHERE project_id=ANY(projects))||
  ARRAY(SELECT operation_id FROM artifact_evidence WHERE project_id=ANY(projects) AND operation_id IS NOT NULL)||
  ARRAY(SELECT draft_id FROM opc_drafts WHERE actor_id=a AND project_id=ANY(projects))||
  ARRAY(SELECT conversation_id FROM artifact_chats WHERE project_id=ANY(projects))||
  ARRAY(SELECT work_item_id FROM opc_items WHERE source_version_id=ANY(versions))||
  ARRAY(SELECT session_id FROM opc_topic_workspaces WHERE actor_id=a AND source_version_id=ANY(versions))||ARRAY(SELECT id FROM artifact_rounds WHERE project_id=ANY(projects));
 -- CORE-PATH-V2 V2-12 F: the executions are only the ids a saved version still names (rows of other tables keep them as plain values).
 -- CORE-PATH-V2 V2-10b C2: the turns of the same dependency, by what a turn can hold: the producing turn of a selected version, a turn
 -- given a script as material (any turn that read a claimed revision) or as source, every turn of a conversation in scope; then
 -- every later turn of those conversations, whose history held the reply.
 turn_ids:=ARRAY(SELECT t.id FROM turns t WHERE t.actor_id=a AND (t.session_id=ANY(sessions)
   OR t.id IN (SELECT c.turn_id FROM opc_content_versions c WHERE c.actor_id=a AND c.id=ANY(content_ids) AND c.turn_id IS NOT NULL)
   OR t.request_id IN (SELECT b.request_id FROM opc_video_material_bindings b WHERE b.actor_id=a AND b.source_script_id=ANY(refs))
   OR EXISTS(SELECT 1 FROM opc_video_material_bindings b WHERE b.actor_id=a AND b.session_id=t.session_id AND b.source_script_id=ANY(refs)
    AND b.material_revision::text=t.policy#>>'{workMaterial,revision}')
   OR t.policy#>>'{workSource,contentId}'=ANY(refs::text[])
   -- CONTENT-CONVERSATION-2 (0541): a topic-window turn given a script or storyboard among its sources.
   OR EXISTS(SELECT 1 FROM jsonb_array_elements(CASE WHEN jsonb_typeof(t.policy->'workSources')='array' THEN t.policy->'workSources' ELSE '[]'::jsonb END) e WHERE e->>'contentId'=ANY(refs::text[]))
   OR t.session_id IN (SELECT rs.id FROM runtime_sessions rs WHERE rs.actor_id=a AND content_erasure_references(rs.scope,refs)))
  ORDER BY t.id);
 -- A resumed turn's raw responses before the pause are on the turns it continues.
 -- BILL-ACTUAL PR-2b (0555): so is the text before the cut of a reply continued after a top-up (policy.continueOf, a reply of
 -- the same conversation): a version saved from any part of the chain holds the whole chain's text.
 WITH RECURSIVE chain(id,resume_of,continue_of,session_id) AS (SELECT t.id,t.resume_of,
    CASE WHEN jsonb_typeof(t.policy->'continueOf')='number' THEN (t.policy->>'continueOf')::bigint END,t.session_id
   FROM turns t WHERE t.actor_id=a AND t.id=ANY(turn_ids)
   UNION SELECT p.id,p.resume_of,CASE WHEN jsonb_typeof(p.policy->'continueOf')='number' THEN (p.policy->>'continueOf')::bigint END,p.session_id
   FROM chain c JOIN turns p ON p.actor_id=a AND (p.id=c.resume_of OR (p.id=c.continue_of AND p.session_id=c.session_id)))
 SELECT coalesce(array_agg(id ORDER BY id),'{}') INTO turn_ids FROM chain;
 turn_ids:=ARRAY(SELECT t.id FROM turns t WHERE t.actor_id=a AND EXISTS(SELECT 1 FROM turns src
   WHERE src.actor_id=a AND src.id=ANY(turn_ids) AND src.session_id=t.session_id AND src.id<=t.id) ORDER BY t.id);
 SELECT count(*) INTO preserved FROM opc_content_versions c0 WHERE c0.actor_id=a AND c0.erased_at IS NULL
  AND NOT c0.id=ANY(content_ids) AND (c0.execution_id=ANY(executions) OR c0.turn_id=ANY(turn_ids) OR c0.source_content_id=ANY(content_ids));
 preserved:=preserved+(SELECT count(*) FROM artifact_versions v WHERE NOT v.project_id=ANY(projects)
  AND EXISTS(SELECT 1 FROM artifact_projects p0 WHERE p0.id=v.project_id AND p0.actor_id=a)
  AND (EXISTS(SELECT 1 FROM artifact_work_references r WHERE r.project_id=v.project_id AND r.source_version_id=ANY(versions))
   OR EXISTS(SELECT 1 FROM opc_result_links l WHERE l.round_id=v.round_id AND l.execution_id=ANY(executions))
   -- CORE-PATH-V2 V2-7a2: the same for a report finalized from a turn of these conversations.
   OR EXISTS(SELECT 1 FROM opc_result_links l JOIN turns t ON t.actor_id=l.turn_actor_id AND t.id=l.turn_id
    WHERE l.round_id=v.round_id AND t.actor_id=a AND t.session_id=ANY(sessions))));
 SELECT coalesce(jsonb_agg(jsonb_build_object('kind',kind,'id',id) ORDER BY kind,id),'[]') INTO dependents FROM (
  SELECT 'account' kind,p.project_id id FROM opc_accounts p WHERE p.actor_id=a AND p.source_version_id=ANY(versions)
  UNION SELECT 'work_item',i.work_item_id FROM opc_items i JOIN artifact_projects p ON p.id=i.work_item_id
   WHERE p.actor_id=a AND i.source_version_id=ANY(versions)
  UNION SELECT 'reference',r.project_id FROM artifact_work_references r JOIN artifact_projects p ON p.id=r.project_id
   WHERE p.actor_id=a AND r.source_version_id=ANY(versions)
  UNION SELECT 'content',c.id FROM opc_content_versions c WHERE c.actor_id=a AND NOT c.id=ANY(content_ids)
   AND (c.execution_id=ANY(executions) OR c.turn_id=ANY(turn_ids) OR c.id=ANY(refs))
 ) affected;
 -- Canonical sets make the preview hash independent of query plans and physical row order.
 SELECT coalesce(array_agg(DISTINCT id ORDER BY id),'{}') INTO sessions FROM unnest(sessions) id WHERE id IS NOT NULL;
 SELECT coalesce(array_agg(DISTINCT id ORDER BY id),'{}') INTO executions FROM unnest(executions) id WHERE id IS NOT NULL;
 SELECT coalesce(array_agg(DISTINCT id ORDER BY id),'{}') INTO projects FROM unnest(projects) id WHERE id IS NOT NULL;
 SELECT coalesce(array_agg(DISTINCT id ORDER BY id),'{}') INTO versions FROM unnest(versions) id WHERE id IS NOT NULL;
 SELECT coalesce(array_agg(DISTINCT id ORDER BY id),'{}') INTO content_ids FROM unnest(content_ids) id WHERE id IS NOT NULL;
 SELECT coalesce(array_agg(DISTINCT id ORDER BY id),'{}') INTO refs FROM unnest(refs) id WHERE id IS NOT NULL;
 RETURN jsonb_build_object('kind',k,'id',target,'alreadyDeleted',deleted,
  'sessions',to_jsonb(sessions),'executions',to_jsonb(executions),'turns',to_jsonb(turn_ids),'projects',to_jsonb(projects),
  'versions',to_jsonb(versions),'contents',to_jsonb(content_ids),'references',to_jsonb(refs),
  'affectedSources',dependents,'preservedSavedVersions',preserved,
  'dataEvents',coalesce((SELECT jsonb_agg(jsonb_build_array(request_id,item_key,created_at) ORDER BY request_id,item_key)
   FROM opc_data_events WHERE actor_id=a AND (execution_id=ANY(executions) OR project_id=ANY(projects)
    OR turn_id IN (SELECT t.id FROM turns t WHERE t.actor_id=a AND t.session_id=ANY(sessions))
    OR target_project_id=ANY(projects) OR source_version_id=ANY(versions))),'[]'::jsonb));
END $function$;

CREATE OR REPLACE FUNCTION public.content_erasure_confirm(a uuid, k text, target uuid, expected_hash text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
-- 0338 conversation results erasure

-- 0232 conversation name erasure

-- R9 erasure content

DECLARE scope jsonb; turn_ids bigint[]; ids uuid[]; sessions uuid[]; projects uuid[]; versions uuid[]; contents uuid[];
 refs uuid[]; rounds uuid[]; chats uuid[]; research_ids uuid[]; research_plan_ids uuid[]; stamp timestamptz:=clock_timestamp();
 remaining bigint:=0; deleted boolean; linked uuid[];
BEGIN
 PERFORM bill2_actor(a);
 -- Runtime writers use session -> execution -> run. NOWAIT prevents inverse
 -- legacy/project lock orders from turning erasure into a cross-domain deadlock.
 PERFORM id FROM profiles WHERE id=a FOR SHARE NOWAIT;
 PERFORM bill2_actor(a);
 -- 0231 marked session locks
 IF k='session' AND EXISTS(SELECT 1 FROM runtime_sessions WHERE id=target AND actor_id=a AND content_deleted_at IS NOT NULL) THEN
  scope:=content_erasure_scope(a,k,target);
  SELECT coalesce(array_agg(v::uuid),'{}') INTO ids FROM jsonb_array_elements_text(scope->'executions') v;
  SELECT coalesce(array_agg(v::uuid),'{}') INTO sessions FROM jsonb_array_elements_text(scope->'sessions') v;
  rounds:=ARRAY(SELECT DISTINCT s0.id FROM runtime_sessions s0 WHERE s0.actor_id=a AND s0.id=ANY(sessions) ORDER BY s0.id);
  PERFORM id FROM runtime_sessions WHERE id=ANY(rounds) ORDER BY id FOR UPDATE NOWAIT;
  -- Works these conversations feed (draft, topic workspace or captured field): capture locks the
  -- project before writing, so holding it here serializes capture with this cleanup.
  PERFORM id FROM artifact_projects WHERE actor_id=a AND (id IN (SELECT d0.project_id FROM opc_drafts d0 WHERE d0.session_id=ANY(rounds))
   OR id IN (SELECT d1.project_id FROM opc_topic_workspaces t1 JOIN opc_drafts d1 ON d1.draft_id=t1.draft_id WHERE t1.session_id=ANY(rounds))
   OR id IN (SELECT r0.project_id FROM artifact_rounds r0 JOIN artifact_projects p0 ON p0.id=r0.project_id
    WHERE p0.actor_id=a AND content_erasure_references(r0.steps,ids))) ORDER BY id FOR UPDATE NOWAIT;
  scope:=content_erasure_scope(a,k,target);
  SELECT coalesce(array_agg(v::uuid),'{}') INTO ids FROM jsonb_array_elements_text(scope->'executions') v;
  SELECT coalesce(array_agg(v::uuid),'{}') INTO sessions FROM jsonb_array_elements_text(scope->'sessions') v;
  IF NOT sessions<@rounds OR jsonb_array_length(scope->'projects')>0 THEN
   RAISE EXCEPTION 'CONTENT_ERASURE_BUSY' USING ERRCODE='55P03';
  END IF;
 ELSE
  PERFORM id FROM runtime_sessions WHERE actor_id=a ORDER BY id FOR UPDATE NOWAIT;
  PERFORM id FROM artifact_projects WHERE actor_id=a ORDER BY id FOR UPDATE NOWAIT;
  scope:=content_erasure_scope(a,k,target);
 END IF;
 deleted:=(scope->>'alreadyDeleted')::boolean;
 -- 0227 erasure manifest
 PERFORM erasure_manifest_note(k,target,a,stamp);
 IF NOT deleted AND expected_hash IS DISTINCT FROM encode(sha256(convert_to(scope::text,'utf8')),'hex') THEN
  RAISE EXCEPTION 'CONTENT_ERASURE_PREVIEW_CHANGED' USING ERRCODE='PT409';
 END IF;
 SELECT coalesce(array_agg(v::uuid),'{}') INTO ids FROM jsonb_array_elements_text(scope->'executions') v;
 SELECT coalesce(array_agg(v::uuid),'{}') INTO sessions FROM jsonb_array_elements_text(scope->'sessions') v;
 SELECT coalesce(array_agg(v::uuid),'{}') INTO projects FROM jsonb_array_elements_text(scope->'projects') v;
 SELECT coalesce(array_agg(v::uuid),'{}') INTO versions FROM jsonb_array_elements_text(scope->'versions') v;
 SELECT coalesce(array_agg(v::uuid),'{}') INTO contents FROM jsonb_array_elements_text(scope->'contents') v;
 SELECT coalesce(array_agg(v::bigint),'{}') INTO turn_ids FROM jsonb_array_elements_text(scope->'turns') v;
 -- Existing UI writers lock their item/account before updating private settings.
 PERFORM work_item_id FROM opc_items WHERE work_item_id=ANY(projects) ORDER BY work_item_id FOR UPDATE NOWAIT;
 PERFORM project_id FROM opc_accounts WHERE project_id=ANY(projects) ORDER BY project_id FOR UPDATE NOWAIT;
 PERFORM work_item_id FROM opc_work_ui WHERE actor_id=a AND work_item_id=ANY(projects) ORDER BY work_item_id FOR UPDATE NOWAIT;
 PERFORM account_project_id FROM opc_account_ui WHERE actor_id=a AND account_project_id=ANY(projects) ORDER BY account_project_id FOR UPDATE NOWAIT;
 PERFORM work_item_id FROM opc_publication_ui WHERE actor_id=a AND work_item_id=ANY(projects) ORDER BY work_item_id FOR UPDATE NOWAIT;
 rounds:=ARRAY(SELECT id FROM artifact_rounds WHERE project_id=ANY(projects));
 chats:=ARRAY(SELECT c.conversation_id FROM artifact_chats c JOIN conversations v ON v.id=c.conversation_id
  WHERE c.project_id=ANY(projects) AND v.user_id=a);
 PERFORM id FROM conversations WHERE id=ANY(chats) ORDER BY id FOR UPDATE NOWAIT;
 -- CORE-PATH-V2 V2-7a2: evidence linked to these runs, or to a turn of these conversations.
 linked:=ARRAY(SELECT evidence_id FROM opc_result_links WHERE execution_id=ANY(ids))
  ||ARRAY(SELECT l.evidence_id FROM opc_result_links l JOIN turns t ON t.actor_id=l.turn_actor_id AND t.id=l.turn_id WHERE t.actor_id=a AND t.session_id=ANY(sessions));
 research_ids:=ARRAY(SELECT DISTINCT o.id FROM research_operations o JOIN research_plans p ON p.id=o.plan_id
  JOIN artifact_evidence e ON e.operation_id=o.id WHERE p.actor_id=a AND
   (e.project_id=ANY(projects) OR e.id=ANY(linked)));
 -- 0263 runtime research: conversation searches have no artifact evidence.
 research_plan_ids:=ARRAY(SELECT p.id FROM research_plans p WHERE p.actor_id=a AND (p.session_id=ANY(sessions) OR p.execution_id=ANY(ids) OR p.discovery_id IN (
   SELECT d.id FROM research_discoveries d JOIN research_selection_cards c ON c.confirmation_id=d.keyword_confirmation_id
   WHERE c.actor_id=a AND (c.session_id=ANY(sessions) OR c.execution_id=ANY(ids)))));
 research_ids:=research_ids||ARRAY(SELECT o.id FROM research_operations o
  WHERE o.plan_id=ANY(research_plan_ids) AND NOT o.id=ANY(research_ids));
 research_plan_ids:=research_plan_ids||ARRAY(SELECT DISTINCT plan_id FROM research_operations WHERE id=ANY(research_ids));

 -- Research RPCs serialize on the plan. NOWAIT avoids their plan -> project lock inversion.
 PERFORM id FROM research_plans WHERE id=ANY(research_plan_ids) ORDER BY id FOR UPDATE NOWAIT;
 PERFORM id FROM research_operations WHERE id=ANY(research_ids) ORDER BY id FOR UPDATE NOWAIT;
 IF EXISTS(SELECT 1 FROM research_operations WHERE id=ANY(research_ids) AND erased_at IS NULL AND
   (NOT research_operation_settled(research_operations) OR (pre_deduct_id IS NOT NULL AND charged_credits IS NULL))) THEN
  RAISE EXCEPTION 'CONTENT_ERASURE_BUSY' USING ERRCODE='55P03';
 END IF;
 SELECT coalesce(array_agg(v::uuid),'{}') INTO refs FROM jsonb_array_elements_text(scope->'references') v;
 refs:=refs||ids||sessions||projects||versions||contents||rounds;
 -- CORE-PATH-V2 V2-7a2: a report turn's request id is its executionId in the edit and publish requests, which hold the edited text.
 refs:=refs||ARRAY(SELECT request_id FROM turns WHERE actor_id=a AND session_id=ANY(sessions) AND kind='report');
 -- CORE-PATH-V2 V2-10b: a topic turn's request id is its executionId in the topic drafts and the adoption requests.
 refs:=refs||ARRAY(SELECT t.request_id FROM turns t JOIN opc_topic_workspaces w ON w.session_id=t.session_id AND w.actor_id=a
  WHERE t.actor_id=a AND t.session_id=ANY(sessions) AND t.kind='chat');
 -- CORE-PATH-V2 turns: after the account row and their sessions, the order turn_close takes them. A receipt holding one either committed its
 -- response body before this (removed below) or runs after and sees the tombstone (turn_call_record stores no body then).
 PERFORM 1 FROM turns WHERE actor_id=a AND session_id=ANY(sessions) ORDER BY id FOR UPDATE NOWAIT;
 IF EXISTS(SELECT 1 FROM artifact_generations g WHERE g.state NOT IN ('succeeded','refunded')
  AND (g.project_id=ANY(projects) OR content_erasure_references(g.input,refs))) THEN
  RAISE EXCEPTION 'CONTENT_ERASURE_BUSY' USING ERRCODE='55P03';
 END IF;
 UPDATE runtime_sessions SET content_deleted_at=stamp WHERE id=ANY(sessions) AND content_deleted_at IS NULL;
 UPDATE artifact_projects SET content_deleted_at=stamp WHERE id=ANY(projects) AND content_deleted_at IS NULL;
 -- 0290 fusion compares
 PERFORM fc.id FROM fusion_compares fc WHERE fc.actor_id=a AND (fc.session_id=ANY(sessions)
  OR fc.session_id IN (SELECT d.session_id FROM opc_drafts d WHERE d.actor_id=a AND d.project_id=ANY(projects))
  OR content_erasure_references(fc.workspace_dependencies,refs)) ORDER BY fc.id FOR UPDATE NOWAIT;
 DELETE FROM fusion_call_outputs o USING fusion_compares fc
  WHERE o.group_id=fc.group_id AND fc.actor_id=a AND content_erasure_references(fc.workspace_dependencies,refs);
 DELETE FROM fusion_compares fc WHERE fc.actor_id=a AND (fc.session_id=ANY(sessions)
  OR fc.session_id IN (SELECT d.session_id FROM opc_drafts d WHERE d.actor_id=a AND d.project_id=ANY(projects))
  OR content_erasure_references(fc.workspace_dependencies,refs));
 -- 0236 fusion reviews
 -- NOWAIT like the session/project/run locks: a claim holding a review row fails this fast (retryable
 -- CONTENT_ERASURE_BUSY) instead of a deadlock (#955 review).
 PERFORM fr.id FROM fusion_reviews fr WHERE fr.actor_id=a AND (fr.project_id=ANY(projects) OR fr.source_session_id=ANY(sessions)
  OR fr.source_version_id=ANY(versions)) ORDER BY fr.id FOR UPDATE NOWAIT;
 DELETE FROM fusion_reviews fr WHERE fr.actor_id=a AND (fr.project_id=ANY(projects) OR fr.source_session_id=ANY(sessions)
  OR fr.source_version_id=ANY(versions));
 UPDATE runtime_scope_material m SET request=NULL,content=NULL,content_hash=NULL,erased_at=stamp
  WHERE m.erased_at IS NULL AND EXISTS(SELECT 1 FROM runtime_sessions s WHERE s.id=m.session_id AND s.actor_id=a)
   AND (m.session_id=ANY(refs) OR m.request_id=ANY(refs)
    OR EXISTS(SELECT 1 FROM runtime_sessions rs WHERE rs.id=m.session_id AND content_erasure_references(rs.scope,refs))
    OR content_erasure_references(m.request,refs) OR content_erasure_references(m.content,refs)
    OR EXISTS(SELECT 1 FROM opc_video_material_bindings b WHERE b.session_id=m.session_id AND b.material_revision=m.revision AND b.source_script_id=ANY(refs)));
 UPDATE bill2_drafts SET revoked=true WHERE actor_id=a AND id IN
  (SELECT (rs.scope->>'draftId')::uuid FROM runtime_sessions rs WHERE rs.id=ANY(sessions) AND (rs.scope->>'kind'='positioning_draft' OR (k='artifact' AND rs.scope->>'kind'='positioning_topic')));
 DELETE FROM runtime_session_names WHERE session_id=ANY(sessions);
 -- A session with a turn still open keeps its (tombstoned, content-free) shell until that turn closes: an erased row is
 -- immutable and the closing turn releases active_turn_id on it. The sweep erases it on a later pass.
 UPDATE runtime_sessions SET scope=NULL,start_payload=NULL,erased_at=stamp WHERE id=ANY(sessions) AND erased_at IS NULL
  AND active_turn_id IS NULL;
 -- CORE-PATH-V2 conversation content: the provider response bodies of its turns and its message text. The turns and their
 -- receipts are billing records and keep their billing fields (plan 4.6).
 DELETE FROM turn_call_raw r USING turns t WHERE t.actor_id=a AND t.session_id=ANY(sessions) AND r.turn_id=t.id;
 UPDATE session_messages SET content='',content_hash=encode(sha256(''::bytea),'hex'),visible=false,deleted_at=coalesce(deleted_at,stamp)
  WHERE session_id=ANY(sessions) AND (content<>'' OR visible);
 -- The turns behind deleted content (content_erasure_scope), in conversations that stay. One still running would write its receipt and
 -- reply after this cleanup, and the conversation has no tombstone to stop it: the delete waits for it (retryable).
 IF EXISTS(SELECT 1 FROM turns t WHERE t.actor_id=a AND t.id=ANY(turn_ids) AND t.state<>'closed' AND NOT t.session_id=ANY(sessions)) THEN
  RAISE EXCEPTION 'CONTENT_ERASURE_BUSY' USING ERRCODE='55P03';
 END IF;
 DELETE FROM turn_call_raw r USING turns t WHERE t.actor_id=a AND t.id=ANY(turn_ids) AND r.turn_id=t.id;
 UPDATE session_messages m SET content='',content_hash=encode(sha256(''::bytea),'hex'),visible=false,deleted_at=coalesce(m.deleted_at,stamp)
  FROM turns t WHERE t.actor_id=a AND t.id=ANY(turn_ids) AND m.session_id=t.session_id AND m.turn_id=t.id AND (m.content<>'' OR m.visible);
 UPDATE opc_content_versions SET body=NULL,title=NULL,erased_at=stamp WHERE id=ANY(contents) AND erased_at IS NULL;
 -- System capture fields and suggestions carry exact execution provenance. Preserve
 -- unrelated manual fields and independently saved published bodies.
 UPDATE artifact_rounds r SET steps=content_erasure_capture_steps(r.steps)
  WHERE r.erased_at IS NULL AND NOT r.id=ANY(rounds)
  AND EXISTS(SELECT 1 FROM artifact_projects p WHERE p.id=r.project_id AND p.actor_id=a)
  AND content_erasure_references(r.steps,ids)
  AND r.steps IS DISTINCT FROM content_erasure_capture_steps(r.steps);
 UPDATE artifact_generations g SET input=NULL,result=(SELECT jsonb_object_agg(key,value)
  FROM jsonb_each(coalesce(g.result,'{}')) WHERE key IN ('credits','inputTokens','outputTokens','costUsd')),erased_at=stamp
  WHERE g.erased_at IS NULL AND g.state IN ('succeeded','refunded') AND
   (g.project_id=ANY(projects) OR content_erasure_references(g.input,refs));
 UPDATE agent_slice_executions SET preference_refs=NULL,discussion_refs=NULL,input_hash=NULL,erased_at=stamp
  WHERE erased_at IS NULL AND project_id=ANY(projects);
 UPDATE agent_slice_links SET source_hash=NULL,erased_at=stamp WHERE erased_at IS NULL AND round_id=ANY(rounds);
 UPDATE opc_library_requests SET payload=NULL,result=NULL,erased_at=stamp WHERE actor_id=a AND erased_at IS NULL
  AND (request_id IN (SELECT request_id FROM opc_content_versions WHERE id=ANY(contents))
   OR result->>'id'=ANY(contents::text[]) OR content_erasure_references(payload,refs) OR content_erasure_references(result,refs));
 UPDATE opc_handoffs SET payload=NULL,result=NULL,erased_at=stamp WHERE actor_id=a AND erased_at IS NULL
  AND (content_erasure_references(payload,refs) OR content_erasure_references(result,refs));
 UPDATE opc_topic_draft_versions SET request=NULL,body=NULL,erased_at=stamp WHERE actor_id=a AND erased_at IS NULL
  AND (session_id=ANY(sessions) OR source_version_id=ANY(versions) OR request_id=ANY(refs)
   OR content_erasure_references(request,refs) OR content_erasure_references(body,refs)
   OR request_id IN (SELECT event.request_id FROM opc_data_events event WHERE event.actor_id=a
    AND event.action='topic_draft' AND (event.execution_id=ANY(ids)
     OR event.turn_id IN (SELECT t.id FROM turns t WHERE t.actor_id=a AND t.session_id=ANY(sessions)))));
 DELETE FROM opc_data_events WHERE actor_id=a AND (execution_id=ANY(ids) OR project_id=ANY(projects)
  OR turn_id IN (SELECT t.id FROM turns t WHERE t.actor_id=a AND t.session_id=ANY(sessions))
  OR target_project_id=ANY(projects) OR source_version_id=ANY(versions));
 -- Frozen source bodies and request caches are system copies, not independent saved content.
 UPDATE opc_turns t SET input_hash=NULL,erased_at=stamp WHERE t.erased_at IS NULL AND
  (t.session_id=ANY(sessions) OR t.round_id=ANY(rounds));
 UPDATE opc_topic_workspaces SET source_hash=NULL,erased_at=stamp WHERE actor_id=a AND erased_at IS NULL
  AND (session_id=ANY(sessions) OR source_version_id=ANY(versions));
 UPDATE opc_topic_openings SET input=NULL,erased_at=stamp WHERE erased_at IS NULL AND (session_id=ANY(sessions) OR draft_id IN
  (SELECT draft_id FROM opc_drafts WHERE actor_id=a AND (session_id=ANY(sessions) OR project_id=ANY(projects))));
 UPDATE opc_plans SET request=NULL,body=NULL,erased_at=stamp WHERE erased_at IS NULL AND source_version_id=ANY(versions);
 -- Same private-setting removal as account erasure, restricted to the selected family.
 DELETE FROM opc_work_ui WHERE actor_id=a AND work_item_id=ANY(projects);
 DELETE FROM opc_account_ui WHERE actor_id=a AND account_project_id=ANY(projects);
 DELETE FROM opc_publication_ui WHERE actor_id=a AND work_item_id=ANY(projects);
 UPDATE opc_item_edits SET title=NULL,brief=NULL,erased_at=stamp WHERE erased_at IS NULL AND work_item_id=ANY(projects);
 UPDATE opc_items SET brief=NULL,erased_at=stamp WHERE erased_at IS NULL AND work_item_id=ANY(projects);
 UPDATE opc_accounts SET account_key='erased:'||project_id,erased_at=stamp WHERE erased_at IS NULL AND project_id=ANY(projects);
 -- Guided Skill chats belong to the selected artifact family. Clear snapshots
 -- before message bodies and retain content-free identity shells for accounting.
 UPDATE conversation_context_snapshots SET content=NULL,metadata=NULL,erased_at=stamp
  WHERE conversation_id=ANY(chats) AND erased_at IS NULL;
 UPDATE messages SET content=NULL,erased_at=stamp WHERE conversation_id=ANY(chats) AND erased_at IS NULL;
 UPDATE artifact_chat_turns SET body=NULL,erased_at=stamp WHERE conversation_id=ANY(chats) AND erased_at IS NULL;
 UPDATE conversations SET is_deleted='true',deleted_at=stamp WHERE id=ANY(chats) AND erased_at IS NULL;
 UPDATE conversations SET title=NULL,summary=NULL,summary_metadata=NULL,erased_at=stamp WHERE id=ANY(chats) AND erased_at IS NULL;
 UPDATE artifact_versions SET report=NULL,report_hash=NULL,erased_at=stamp WHERE project_id=ANY(projects) AND erased_at IS NULL;
 UPDATE artifact_candidates SET body=NULL,erased_at=stamp WHERE round_id=ANY(rounds) AND erased_at IS NULL;
 UPDATE artifact_confirmations SET body=NULL,erased_at=stamp WHERE round_id=ANY(rounds) AND erased_at IS NULL;
 -- Bound plans include approved operations that were never reserved; erasing them prevents late reserve.
 UPDATE research_plans p SET operations=NULL,erased_at=stamp WHERE p.actor_id=a AND p.erased_at IS NULL AND (p.session_id=ANY(sessions) OR p.execution_id=ANY(ids) OR p.discovery_id IN (
   SELECT d.id FROM research_discoveries d JOIN research_selection_cards c ON c.confirmation_id=d.keyword_confirmation_id
   WHERE c.actor_id=a AND (c.session_id=ANY(sessions) OR c.execution_id=ANY(ids))));
 WITH removed AS (
  DELETE FROM research_discoveries d WHERE d.actor_id=a AND (d.session_id=ANY(sessions) OR d.execution_id=ANY(ids)
   OR d.keyword_confirmation_id IN (SELECT confirmation_id FROM research_selection_cards
    WHERE actor_id=a AND (session_id=ANY(sessions) OR execution_id=ANY(ids)))) RETURNING id
 ) DELETE FROM research_selection_cards WHERE actor_id=a AND
  (session_id=ANY(sessions) OR execution_id=ANY(ids) OR discovery_id IN (SELECT id FROM removed));
 -- Deleting only the answer of a later refresh keeps the earlier success of a remaining answer: the record goes back
 -- to that success (the refresh attempt is dropped and can never finish), so it is reused and never paid for again.
 UPDATE research_account_fetches SET state=CASE WHEN state='failed_charged' THEN state ELSE 'succeeded' END,execution_id=last_success_execution_id,evidence=last_success,
   attempt=gen_random_uuid(),refresh_id=NULL,updated_at=clock_timestamp()
 WHERE actor_id=a AND execution_id=ANY(ids) AND last_success IS NOT NULL
   AND NOT coalesce(last_success_execution_id=ANY(ids),false) AND NOT coalesce(session_id=ANY(sessions),false);
 -- A sent charged/unknown result must not become payable again when only its answer is removed.
 -- Retain only the session-scoped digest and terminal state; revoke late completion tokens and all private payload.
 UPDATE research_account_fetches SET execution_id=NULL,account=NULL,evidence=NULL,last_success=NULL,
   last_success_execution_id=NULL,refresh_id=NULL,attempt=gen_random_uuid(),updated_at=stamp
 WHERE actor_id=a AND state IN ('failed_charged','unknown')
   AND (execution_id=ANY(ids) OR last_success_execution_id=ANY(ids)) AND NOT coalesce(session_id=ANY(sessions),false);
 DELETE FROM research_account_fetches WHERE actor_id=a AND (session_id=ANY(sessions) OR execution_id=ANY(ids)
   OR last_success_execution_id=ANY(ids));
 DELETE FROM research_refresh_grants WHERE actor_id=a AND (session_id=ANY(sessions)
   OR used_execution_id=ANY(ids) OR source_execution_id=ANY(ids));
 DELETE FROM research_discoveries WHERE actor_id=a AND (session_id=ANY(sessions) OR execution_id=ANY(ids));
 -- 0338 session results: a saved result goes with its conversation; erasing only its source reply keeps it (shown as source unavailable).
 DELETE FROM runtime_session_results WHERE actor_id=a AND session_id=ANY(sessions);
 -- 0320 shortfall: the choice card goes with its answer or conversation.
 DELETE FROM research_benchmark_shortfalls WHERE actor_id=a AND (session_id=ANY(sessions) OR execution_id=ANY(ids));
 -- 0268 benchmarks: derived numbers go with their answer, conversation or evidence.
 DELETE FROM research_benchmarks WHERE actor_id=a AND (session_id=ANY(sessions) OR execution_id=ANY(ids)
   OR operation_ids && research_ids);
 -- Same terminal-result cost projection as account erasure; original amounts and charge IDs stay intact.
 UPDATE research_operations o SET erased_at=stamp,
  result=(SELECT jsonb_object_agg(e.key,e.value) FROM jsonb_each(
   CASE WHEN jsonb_typeof(o.result)='object' THEN o.result ELSE '{}'::jsonb END) e WHERE e.key='cost')
 WHERE o.id=ANY(research_ids) AND o.erased_at IS NULL;
 -- Plans contain approved operation IDs/hashes/quote ceilings, never query text. Preserve
 -- mixed plans for unrelated operations; clear only when every approved operation is erased.
 UPDATE research_plans p SET operations=NULL,erased_at=stamp WHERE p.id=ANY(research_plan_ids)
  AND p.erased_at IS NULL AND NOT EXISTS(SELECT 1 FROM jsonb_array_elements(p.operations) item
   WHERE NOT EXISTS(SELECT 1 FROM research_operations o WHERE o.plan_id=p.id
    AND o.id::text=item->>'operationId' AND o.erased_at IS NOT NULL));
 UPDATE artifact_evidence SET payload=NULL,content_hash=NULL,erased_at=stamp WHERE erased_at IS NULL AND
  (project_id=ANY(projects) OR id=ANY(linked));
 UPDATE artifact_requests SET payload=(SELECT jsonb_object_agg(key,value) FROM jsonb_each(coalesce(payload,'{}'))
  WHERE key IN ('sliceExecution','slicePhase')),response=NULL,erased_at=stamp WHERE erased_at IS NULL AND
  EXISTS(SELECT 1 FROM artifact_projects p WHERE p.id=artifact_requests.project_id AND p.actor_id=a)
  AND (project_id=ANY(projects) OR content_erasure_references(payload,refs) OR content_erasure_references(response,refs));
 UPDATE artifact_rounds SET steps=NULL,erased_at=stamp WHERE id=ANY(rounds) AND erased_at IS NULL;
 UPDATE artifact_work_references SET creation_payload=NULL,source_hash=NULL,erased_at=stamp WHERE erased_at IS NULL AND
  (project_id=ANY(projects) OR source_version_id=ANY(versions));
 UPDATE artifact_projects SET work_title=NULL,account='erased:'||id,erased_at=stamp WHERE id=ANY(projects) AND erased_at IS NULL;
 -- This status is about content. The core-path turns keep their own receipts; no old run is left to leave money pending.
 RETURN jsonb_build_object('kind',k,'id',target,'status',CASE WHEN remaining>0 THEN 'review_required' ELSE 'deleted' END,
  'alreadyDeleted',deleted,'preservedSavedVersions',scope->'preservedSavedVersions','financialReviewCount',remaining);
EXCEPTION WHEN lock_not_available OR deadlock_detected THEN
 RAISE EXCEPTION 'CONTENT_ERASURE_BUSY' USING ERRCODE='55P03';
END $function$;

NOTIFY pgrst, 'reload schema';
COMMIT;
