-- Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved.
-- Internal draft only. Requires the work audiences and library scopes migrations.
-- No backfill, grants or remote operations. Keep writes disabled during rollback.
-- Repeatable. Existing readers keep their legacy paths. Roll back the app with new writes off, retaining data.
BEGIN;
SET LOCAL lock_timeout='5s';
CREATE TABLE IF NOT EXISTS public.growth_platform_versions(
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),actor_id uuid NOT NULL,business_id uuid NOT NULL,work_item_id uuid NOT NULL,
 account_project_id uuid NOT NULL,platform text NOT NULL,target_id uuid NOT NULL,version int NOT NULL CHECK(version>0),
 previous_id uuid,derived_id uuid,binding_id uuid CHECK(erased_at IS NOT NULL OR binding_id IS NOT NULL),brand_version_id uuid NOT NULL,
 form text NOT NULL CHECK(form IN ('video','article','image_text')),status text NOT NULL CHECK(status IN ('draft','final')),
 erased_at timestamptz,title text CHECK(erased_at IS NOT NULL OR length(title) BETWEEN 1 AND 160),body text CHECK(erased_at IS NOT NULL OR length(body) BETWEEN 1 AND 20000),
 description text CHECK(erased_at IS NOT NULL OR length(description)<=5000),manual text[],shared_body_id uuid,shared_copy_id uuid,
 dependencies jsonb,assets jsonb CHECK(erased_at IS NOT NULL OR jsonb_typeof(assets)='array'),reason text NOT NULL,
 turn_id bigint,root_id uuid,simulated boolean NOT NULL,request_id uuid NOT NULL,created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 UNIQUE(actor_id,business_id,work_item_id,account_project_id,platform,version),UNIQUE(target_id,request_id),
 UNIQUE(actor_id,business_id,work_item_id,account_project_id,platform,target_id,id),UNIQUE(target_id,id),
 CHECK(CASE WHEN erased_at IS NULL THEN num_nonnulls(title,body,description,manual,assets,dependencies)=6
   ELSE num_nonnulls(title,body,description,manual,assets,dependencies)=0 END),
 CHECK((version=1)=(previous_id IS NULL)),CHECK(form<>'video' OR root_id IS NOT NULL),
 CHECK(turn_id IS NULL OR (root_id=id AND simulated)),UNIQUE(actor_id,turn_id),
 FOREIGN KEY(actor_id,business_id,work_item_id,account_project_id,platform,target_id)
  REFERENCES public.growth_work_targets(actor_id,business_id,work_item_id,account_project_id,platform,id) ON DELETE CASCADE,
 FOREIGN KEY(actor_id,business_id,account_project_id,platform,binding_id)
  REFERENCES public.growth_strategy_bindings(actor_id,business_id,account_project_id,platform,id) ON DELETE CASCADE,
 FOREIGN KEY(target_id,derived_id) REFERENCES public.growth_platform_versions(target_id,id) DEFERRABLE INITIALLY DEFERRED,
 FOREIGN KEY(target_id,previous_id) REFERENCES public.growth_platform_versions(target_id,id) DEFERRABLE INITIALLY DEFERRED,
 FOREIGN KEY(target_id,root_id) REFERENCES public.growth_platform_versions(target_id,id) DEFERRABLE INITIALLY DEFERRED
);
-- Preserve the locked version identity and provenance. Only the erasure transition may clear content.
CREATE OR REPLACE TRIGGER growth_version_immutable BEFORE UPDATE ON public.growth_platform_versions
 FOR EACH ROW EXECUTE FUNCTION public.artifact_immutable('title','body','description','assets','dependencies','manual','binding_id');
ALTER TABLE public.growth_platform_versions ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.growth_platform_versions FROM PUBLIC,anon,authenticated,service_role;
ALTER TABLE public.growth_work_targets ADD COLUMN IF NOT EXISTS selected_id uuid;
DO $$ BEGIN
 IF NOT EXISTS(SELECT FROM pg_constraint WHERE conrelid='growth_work_targets'::regclass AND conname='growth_selected_platform_version') THEN
  ALTER TABLE public.growth_work_targets ADD CONSTRAINT growth_selected_platform_version
   FOREIGN KEY(actor_id,business_id,work_item_id,account_project_id,platform,id,selected_id)
   REFERENCES public.growth_platform_versions(actor_id,business_id,work_item_id,account_project_id,platform,target_id,id)
   DEFERRABLE INITIALLY DEFERRED;
 END IF;
END $$;

ALTER TABLE public.growth_publications
 ADD COLUMN IF NOT EXISTS simulation_batch int,
 ADD COLUMN IF NOT EXISTS cancel_requested_at timestamptz,
 ADD COLUMN IF NOT EXISTS outcome_id uuid,
 ADD COLUMN IF NOT EXISTS outcome_at timestamptz;
DO $$ BEGIN
 IF NOT EXISTS(SELECT FROM pg_constraint WHERE conrelid='growth_publications'::regclass AND conname='growth_simulated_shape') THEN
  ALTER TABLE public.growth_publications ADD CONSTRAINT growth_simulated_shape CHECK(simulation_batch IS NULL OR
   (simulation_batch>0 AND simulated AND source='manual' AND NOT auto_match AND job_id IS NULL AND post_id IS NULL
    AND connection_id IS NULL AND url IS NULL AND (state IN ('published','failed','cancelled'))=(outcome_at IS NOT NULL AND outcome_id IS NOT NULL)));
 END IF;
END $$;
CREATE UNIQUE INDEX IF NOT EXISTS growth_confirmation_identity ON public.growth_publications(actor_id,business_id,work_item_id,platform,id,simulation_batch);
CREATE UNIQUE INDEX IF NOT EXISTS growth_confirmation_pending ON public.growth_publications(actor_id,business_id,work_item_id,platform)
 WHERE simulation_batch IS NOT NULL AND state IN ('pending','unknown');
CREATE UNIQUE INDEX IF NOT EXISTS growth_confirmation_outcome ON public.growth_publications(actor_id,outcome_id) WHERE outcome_id IS NOT NULL;
CREATE TABLE IF NOT EXISTS public.growth_target_snapshots(
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),actor_id uuid NOT NULL,business_id uuid NOT NULL,work_item_id uuid NOT NULL,
 account_project_id uuid NOT NULL,platform text NOT NULL,target_id uuid NOT NULL,platform_version_id uuid NOT NULL,
 target_revision int NOT NULL,manifest_revision int NOT NULL,batch int NOT NULL,publication_id uuid NOT NULL UNIQUE,
 request_id uuid NOT NULL,confirmed_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 kind text NOT NULL CHECK(kind IN ('submit','schedule')),local_time timestamp,zone text,scheduled_at timestamptz,
 UNIQUE(target_id,batch),UNIQUE(actor_id,request_id),
 CHECK(CASE WHEN kind='submit' THEN num_nonnulls(local_time,zone,scheduled_at)=0 ELSE num_nonnulls(local_time,zone,scheduled_at)=3 END),
 FOREIGN KEY(actor_id,business_id,work_item_id,platform,publication_id,batch)
  REFERENCES public.growth_publications(actor_id,business_id,work_item_id,platform,id,simulation_batch) ON DELETE CASCADE,
 FOREIGN KEY(actor_id,business_id,work_item_id,account_project_id,platform,target_id,platform_version_id)
  REFERENCES public.growth_platform_versions(actor_id,business_id,work_item_id,account_project_id,platform,target_id,id) ON DELETE CASCADE
);
CREATE OR REPLACE TRIGGER growth_snapshot_immutable BEFORE UPDATE ON public.growth_target_snapshots
 FOR EACH ROW EXECUTE FUNCTION public.artifact_immutable();
ALTER TABLE public.growth_target_snapshots ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.growth_target_snapshots FROM PUBLIC,anon,authenticated,service_role;

ALTER TABLE public.opc_content_versions
 ADD COLUMN IF NOT EXISTS shared_brand_id uuid,
 ADD COLUMN IF NOT EXISTS derived_platform_id uuid,
 ADD COLUMN IF NOT EXISTS approved_fields text[],
 ADD COLUMN IF NOT EXISTS shared_simulated boolean;
CREATE INDEX IF NOT EXISTS opc_content_derivation ON public.opc_content_versions(derived_platform_id) WHERE derived_platform_id IS NOT NULL;

CREATE OR REPLACE FUNCTION public.growth_work_begin(a uuid,p jsonb,op text)
 RETURNS jsonb LANGUAGE plpgsql SET search_path=public,pg_temp AS $$
DECLARE w uuid:=(p->>'workItemId')::uuid; b uuid:=(p->>'businessId')::uuid; done jsonb;
BEGIN
 PERFORM 1 FROM opc_items i JOIN growth_work_origins o USING(work_item_id)
  WHERE o.actor_id=a AND o.business_id=b AND o.work_item_id=w FOR NO KEY UPDATE OF i;
 IF NOT FOUND THEN PERFORM growth_refuse('GROWTH_NOT_FOUND'); END IF;
 PERFORM growth_position_lock(a,b);
 done:=growth_begin(a,p,op);
 PERFORM growth_copy_access(a,b,w);
 IF done IS NOT NULL THEN RETURN done; END IF;
 PERFORM report_membership_check(a);
 PERFORM 1 FROM growth_work_origins o JOIN opc_businesses ob ON ob.id=b
  WHERE o.work_item_id=w AND o.revision=(p->>'manifestRevision')::int AND (coalesce(o.working_brand_id,o.brand_version_id)=ob.current_source_version_id
    OR op IN ('shared_basis','platform_save','confirm_target','reopen_session','derive_work')
    OR (op='target_change' AND p->'active'='false'::jsonb))
   AND growth_position_source(a,b,o.brand_version_id) FOR UPDATE OF o;
 IF NOT FOUND THEN PERFORM growth_refuse('GROWTH_VERSION_CONFLICT'); END IF;
 RETURN NULL;
END $$;

CREATE OR REPLACE FUNCTION public.growth_work_finish(a uuid,p jsonb,op text,result_data jsonb,refs uuid[])
 RETURNS jsonb LANGUAGE plpgsql SET search_path=public,pg_temp AS $$
BEGIN
 PERFORM growth_done(a,p,op,result_data);
 UPDATE growth_requests SET durable=true,object_ids=refs||(p->>'workItemId')::uuid
  WHERE actor_id=a AND request_id=(p->>'requestId')::uuid;
 RETURN result_data;
END $$;

CREATE INDEX IF NOT EXISTS social_posts_linked_work ON public.social_posts(work_item_id) WHERE work_item_id IS NOT NULL;
CREATE OR REPLACE FUNCTION public.growth_target_locked(w uuid,plat text)
 RETURNS boolean LANGUAGE sql STABLE SET search_path=public,pg_temp AS $$
 SELECT EXISTS(SELECT FROM growth_publications g LEFT JOIN growth_target_snapshots s ON s.publication_id=g.id
   LEFT JOIN growth_work_targets t ON t.id=s.target_id
   WHERE g.work_item_id=w AND g.platform=plat AND (g.state IN ('pending','unknown') OR
    (g.state='published' AND (s.id IS NULL OR t.batch=s.batch))))
  OR EXISTS(SELECT FROM social_posts p JOIN social_connections c ON c.id=p.connection_id
   WHERE p.work_item_id=w AND c.platform=plat)
  OR EXISTS(SELECT FROM social_publish_jobs j WHERE j.work_item_id=w AND j.state NOT IN ('released','failed')
   AND (jsonb_array_length(j.targets)=0 OR EXISTS(SELECT FROM jsonb_array_elements(j.targets) x
    WHERE x->>'platform'=plat OR x->>'platform' IS NULL)))
$$;

CREATE OR REPLACE FUNCTION public.growth_target_change(a uuid,p jsonb)
 RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE w uuid:=(p->>'workItemId')::uuid; b uuid:=(p->>'businessId')::uuid; plat text:=p->>'platform';
 o growth_work_origins; t growth_work_targets; l growth_strategy_bindings; g growth_goals; tr growth_tries;
 done jsonb; enable boolean; sc jsonb; r int;
BEGIN
 IF p-ARRAY['workItemId','businessId','requestId','manifestRevision','platform','bindingId','targetRevision',
   'active','form','goalId','withdraw']<>'{}' OR NOT (p?&ARRAY['active','targetRevision','goalId','form','bindingId','platform'])
  OR jsonb_typeof(p->'active') IS DISTINCT FROM 'boolean' OR plat IS NULL OR plat NOT IN ('youtube','instagram','tiktok','x')
  OR coalesce(p->>'form','') NOT IN ('video','image_text','article') OR (plat IN ('youtube','tiktok') AND p->>'form'<>'video')
  OR (plat='instagram' AND p->>'form'='article') THEN PERFORM growth_refuse('GROWTH_INPUT_INVALID'); END IF;
 done:=growth_work_begin(a,p,'target_change');
 IF done IS NOT NULL THEN
  IF NOT EXISTS(SELECT FROM growth_work_targets wt WHERE wt.actor_id=a AND wt.business_id=b AND wt.work_item_id=w
   AND wt.id=(done->>'targetId')::uuid AND (growth_session_read_source(a,wt.target_session_id) IS NOT NULL
     OR (p->'active'='false' AND NOT wt.active AND wt.revision=(done->>'revision')::int
       AND wt.binding_id=(p->>'bindingId')::uuid AND wt.platform=plat)
     OR (p->'active'='true' AND wt.active AND wt.revision=(done->>'revision')::int AND EXISTS(
       SELECT FROM jsonb_array_elements(growth_target_preparation(a,b,w)->'targets') row_data
       WHERE row_data->>'targetId'=wt.id::text AND row_data#>>'{basisReview,proposed,bindingId}'=p->>'bindingId'))))
   THEN PERFORM growth_refuse('GROWTH_NOT_FOUND'); END IF;
  RETURN done;
 END IF;
 enable:=(p->>'active')::boolean;
 SELECT * INTO STRICT o FROM growth_work_origins WHERE work_item_id=w;
 SELECT * INTO l FROM growth_strategy_bindings WHERE actor_id=a AND business_id=b AND id=(p->>'bindingId')::uuid AND platform=plat;
 IF NOT FOUND OR (enable AND NOT growth_position_valid(a,b,l.account_project_id,l.id)) THEN PERFORM growth_refuse('GROWTH_POSITIONING_REQUIRED'); END IF;
 SELECT * INTO t FROM growth_work_targets WHERE work_item_id=w AND platform=plat FOR UPDATE;
 IF coalesce(t.revision,0) IS DISTINCT FROM (p->>'targetRevision')::int OR coalesce(t.active,false)=enable
  OR (t.id IS NOT NULL AND ((t.binding_id<>l.id AND (NOT enable OR t.account_project_id<>l.account_project_id))
    OR t.form<>p->>'form'
    -- Adding back an owned target restores membership only. Reopening and adopting the
    -- new basis require a separate review. Never substitute a different account or scope.
    OR (NOT EXISTS(SELECT FROM runtime_sessions s WHERE s.id=t.target_session_id AND s.actor_id=a AND bill2_scope_allowed(a,s.scope))
      AND NOT (growth_basis_reopen(a,t.target_session_id,jsonb_build_object(
        'kind','work_item','projectId',o.account_project_id,'workItemId',w,'audience','target',
        'accountProjectId',t.account_project_id,'platform',plat)) IS NOT NULL))))
 THEN PERFORM growth_refuse('GROWTH_VERSION_CONFLICT'); END IF;
 IF growth_target_locked(w,plat) THEN PERFORM growth_refuse('GROWTH_TARGET_PUBLISHED'); END IF;
 SELECT * INTO g FROM growth_goals WHERE actor_id=a AND business_id=b AND stage_id=coalesce(o.stage_id,(SELECT stage_id FROM growth_plan_slots WHERE work_item_id=w AND state='taken')) AND platform=plat ORDER BY version DESC LIMIT 1;
 IF (CASE WHEN enable THEN g.id ELSE t.goal_id END) IS DISTINCT FROM (p->>'goalId')::uuid OR (enable AND g.id IS NOT NULL AND (g.binding_id IS DISTINCT FROM l.id OR g.weeks=ARRAY[0,0,0,0]))
 THEN PERFORM growth_refuse('GROWTH_VERSION_CONFLICT'); END IF;
 SELECT * INTO tr FROM growth_tries WHERE actor_id=a AND business_id=b AND target_work_item_id=w AND platform=plat AND state='accepted' FOR UPDATE;
 IF tr.id IS NOT NULL AND NOT enable THEN
  IF p->'withdraw' IS DISTINCT FROM jsonb_build_object('tryId',tr.id,'revision',tr.revision) THEN PERFORM growth_refuse('GROWTH_TARGET_TAKEN'); END IF;
  UPDATE growth_tries SET state='withdrawn',revision=revision+1,updated_at=clock_timestamp() WHERE id=tr.id;
 ELSIF p?'withdraw' THEN PERFORM growth_refuse('GROWTH_VERSION_CONFLICT'); END IF;
 IF t.id IS NULL THEN
  INSERT INTO growth_work_targets(actor_id,business_id,work_item_id,account_project_id,platform,form,binding_id,goal_id,target_session_id)
   VALUES(a,b,w,l.account_project_id,plat,p->>'form',l.id,g.id,gen_random_uuid()) RETURNING * INTO t;
  sc:=jsonb_build_object('kind','work_item','projectId',o.account_project_id,'workItemId',w,'audience','target',
   'accountProjectId',t.account_project_id,'platform',plat);
  PERFORM growth_open_session(a,sc);
 ELSE
  UPDATE growth_work_targets SET active=enable,revision=revision+1,batch=batch+1,goal_id=CASE WHEN enable THEN g.id ELSE goal_id END WHERE id=t.id RETURNING * INTO t;
 END IF;
 UPDATE growth_work_origins SET revision=revision+1 WHERE work_item_id=w RETURNING revision INTO r;
 RETURN growth_work_finish(a,p,'target_change',jsonb_build_object('targetId',t.id,'revision',t.revision,'manifestRevision',r),
  ARRAY[t.account_project_id,l.brand_version_id,l.effective_version_id]);
END $$;

CREATE OR REPLACE FUNCTION public.growth_platform_text_allowed(a uuid,v uuid)
 RETURNS boolean LANGUAGE plpgsql SET search_path=public,pg_temp AS $$
DECLARE pv growth_platform_versions; t growth_work_targets; l growth_strategy_bindings; root growth_platform_versions;
BEGIN
 SELECT * INTO pv FROM growth_platform_versions WHERE id=v AND actor_id=a AND erased_at IS NULL;
 IF NOT FOUND THEN RETURN false; END IF;
 SELECT * INTO STRICT t FROM growth_work_targets WHERE id=pv.target_id;
 SELECT * INTO STRICT l FROM growth_strategy_bindings WHERE id=pv.binding_id;
 IF NOT EXISTS(SELECT FROM runtime_sessions s WHERE s.id=t.target_session_id AND s.actor_id=a AND s.work_material_stamp IS NOT NULL AND bill2_scope_allowed(a,s.scope))
  OR NOT growth_position_source(a,t.business_id,l.effective_version_id) OR NOT growth_position_source(a,t.business_id,pv.brand_version_id)
  OR (pv.shared_body_id IS NOT NULL AND NOT opc_content_allowed(a,pv.shared_body_id))
  OR (pv.shared_copy_id IS NOT NULL AND NOT opc_content_allowed(a,pv.shared_copy_id)) THEN RETURN false; END IF;
 IF EXISTS(SELECT FROM jsonb_each_text(pv.dependencies->'sources') dep
  WHERE opc_content_allowed(a,dep.value::uuid) IS NOT TRUE) THEN RETURN false; END IF;
 IF pv.form='video' THEN
  SELECT * INTO root FROM growth_platform_versions WHERE id=pv.root_id AND target_id=t.id;
  RETURN root.erased_at IS NULL AND root.root_id=root.id AND root.reason='simulate' AND root.version<=pv.version AND root.binding_id=pv.binding_id AND root.brand_version_id=pv.brand_version_id
   AND root.simulated AND pv.simulated AND EXISTS(SELECT FROM turns r JOIN session_messages m ON m.turn_id=r.id AND m.session_id=r.session_id
    JOIN runtime_scope_material mat ON mat.session_id=r.session_id AND mat.revision=(r.policy#>>'{workMaterial,revision}')::bigint
    WHERE r.id=root.turn_id AND r.actor_id=a AND r.session_id=t.target_session_id AND r.kind='chat' AND r.delivered
     AND r.state='closed' AND r.close_kind='completed' AND r.charged_credits=0 AND r.reserved_credits=0
     AND r.policy->>'simulation'='platform-script-v1' AND r.policy->>'targetId'=t.id::text
     AND r.policy->>'bindingId'=pv.binding_id::text AND r.policy->>'workItemId'=t.work_item_id::text
     AND mat.content_hash=r.policy#>>'{workMaterial,hash}' AND NOT mat.revoked AND mat.erased_at IS NULL
     AND m.role='assistant' AND m.visible AND m.content=root.body AND opc_content_turn_available(a,r.id));
 END IF;
 RETURN true;
END $$;

REVOKE ALL ON FUNCTION public.growth_platform_text_allowed FROM PUBLIC,anon,authenticated,service_role;
CREATE OR REPLACE FUNCTION public.growth_platform_allowed(a uuid,v uuid)
 RETURNS boolean LANGUAGE plpgsql SET search_path=public,pg_temp AS $$
BEGIN
 IF growth_platform_text_allowed(a,v) IS NOT TRUE THEN RETURN false; END IF;
 RETURN EXISTS(SELECT FROM growth_platform_versions pv JOIN growth_work_targets t ON t.id=pv.target_id
  WHERE pv.actor_id=a AND pv.id=v AND (pv.assets='[]' OR growth_media_allowed(t,pv.assets)));
END $$;

-- Only inherited fields follow upstream revisions. A deliberate keep acknowledges a
-- particular revision without transferring its contents or changing the actual source.
CREATE OR REPLACE FUNCTION public.growth_review_fields(v growth_platform_versions)
 RETURNS text[] LANGUAGE sql STABLE SET search_path=public,pg_temp AS $$
 SELECT ARRAY(SELECT src.key FROM jsonb_each_text(v.dependencies->'sources') src
  JOIN opc_content_versions original ON original.id=src.value::uuid AND original.actor_id=v.actor_id
   AND original.work_item_id=v.work_item_id
  -- Version numbers are monotonic per work and kind across brand changes.
  LEFT JOIN opc_content_versions seen ON seen.id=(v.dependencies->'reviewed'->>src.key)::uuid
   AND seen.actor_id=v.actor_id AND seen.work_item_id=v.work_item_id AND seen.kind=original.kind
  JOIN LATERAL (SELECT id,version,title,body,shared_brand_id FROM opc_content_versions next
   WHERE next.actor_id=v.actor_id AND next.work_item_id=v.work_item_id AND next.kind=original.kind
    AND next.shared_brand_id IS NOT NULL AND next.erased_at IS NULL
   ORDER BY next.version DESC LIMIT 1) latest ON true
  WHERE latest.version>greatest(original.version,seen.version) AND NOT src.key=ANY(v.manual)
   AND opc_content_allowed(v.actor_id,latest.id) IS TRUE
   -- A copy revision packages two fields. Editing just one leaves the other's decision intact.
   AND (src.key='body' OR latest.shared_brand_id<>coalesce(seen.shared_brand_id,original.shared_brand_id)
     OR CASE WHEN src.key='title' THEN latest.title IS DISTINCT FROM (CASE WHEN seen.id IS NULL THEN original.title ELSE seen.title END)
             ELSE latest.body IS DISTINCT FROM (CASE WHEN seen.id IS NULL THEN original.body ELSE seen.body END) END)
   ORDER BY src.key)
$$;
REVOKE ALL ON FUNCTION public.growth_review_fields FROM PUBLIC,anon,authenticated,service_role;

CREATE OR REPLACE FUNCTION public.growth_platform_save(a uuid,p jsonb)
 RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE rewritten jsonb; basis jsonb; readable boolean; sources jsonb; media jsonb; base_version growth_platform_versions; w uuid:=(p->>'workItemId')::uuid; b uuid:=(p->>'businessId')::uuid; op text:=p->>'action';
 t growth_work_targets; prev growth_platform_versions; l growth_strategy_bindings; o growth_work_origins;
 done jsonb; vid uuid:=gen_random_uuid(); patch jsonb:=p->'fields'; message text; ttl text; descr text; edited text[];
 config jsonb; opened jsonb; closed jsonb; tid bigint; work jsonb; root uuid; r int; state text;
BEGIN
 IF p-ARRAY['workItemId','businessId','requestId','manifestRevision','targetId','targetRevision','selectedId','fields','action','assets','sourceId','confirmed','previewHash']<>'{}'
  OR (p?'assets' AND (op NOT IN ('fork','edit') OR jsonb_typeof(p->'assets') IS DISTINCT FROM 'array')) OR NOT p?'selectedId' OR op IS NULL OR op NOT IN ('simulate','edit','final','fork','restore','undo','rebase')
  OR (op='rebase' AND (p->'confirmed' IS DISTINCT FROM 'true'::jsonb OR coalesce(p->>'previewHash','')!~'^[0-9a-f]{64}$'))
  OR (op<>'rebase' AND p?|ARRAY['previewHash','confirmed'])
  OR (p?'sourceId')<>(op IN ('restore','undo')) OR (op IN ('restore','undo') AND (p->>'sourceId' IS NULL OR patch<>'{}'))
  OR jsonb_typeof(patch) IS DISTINCT FROM 'object' OR patch-ARRAY['title','body','description']<>'{}'
  OR EXISTS(SELECT FROM jsonb_each(patch) f WHERE jsonb_typeof(f.value)<>'string')
  OR (op='simulate' AND patch<>'{}') OR (op='rebase' AND patch<>'{}' AND (patch-'body'<>'{}' OR NOT patch?'body')) OR (op='edit' AND patch='{}' AND NOT p?'assets')
 THEN PERFORM growth_refuse('GROWTH_INPUT_INVALID'); END IF;
 done:=growth_work_begin(a,p,'platform_save');
 IF done IS NOT NULL THEN
  IF growth_platform_allowed(a,(done->>'versionId')::uuid) IS NOT TRUE THEN PERFORM growth_refuse('GROWTH_NOT_FOUND'); END IF;
  RETURN done;
 END IF;
 SELECT * INTO STRICT o FROM growth_work_origins WHERE work_item_id=w;
 SELECT * INTO t FROM growth_work_targets WHERE actor_id=a AND business_id=b AND work_item_id=w AND id=(p->>'targetId')::uuid AND active FOR UPDATE;
 IF NOT FOUND THEN PERFORM growth_refuse('GROWTH_NOT_FOUND'); END IF;
 IF t.revision IS DISTINCT FROM (p->>'targetRevision')::int OR t.selected_id IS DISTINCT FROM (p->>'selectedId')::uuid
  THEN PERFORM growth_refuse('GROWTH_VERSION_CONFLICT'); END IF;
 IF growth_target_locked(w,t.platform) AND NOT (op IN ('fork','simulate','rebase') AND growth_fork_published(w,t.id,t.selected_id)) THEN PERFORM growth_refuse('GROWTH_TARGET_PUBLISHED'); END IF;
 IF op='rebase' THEN
  IF t.form='video' AND patch<>'{}' THEN PERFORM growth_refuse('GROWTH_INPUT_INVALID'); END IF;
  SELECT item->'basisReview' INTO basis FROM jsonb_array_elements(growth_target_preparation(a,b,w)->'targets') item
   WHERE item->>'targetId'=t.id::text;
  IF basis->>'previewHash' IS DISTINCT FROM p->>'previewHash' OR basis#>>'{proposed,bindingId}' IS NULL
   THEN PERFORM growth_refuse('GROWTH_VERSION_CONFLICT'); END IF;
  IF patch<>'{}' AND basis->'available'='true' THEN PERFORM growth_refuse('GROWTH_INPUT_INVALID'); END IF;
  UPDATE growth_work_targets SET binding_id=(basis#>>'{proposed,bindingId}')::uuid
   WHERE id=t.id RETURNING * INTO t;
  t.target_session_id:=growth_resume_basis(a,w,t.target_session_id,basis);
  UPDATE growth_work_origins SET revision=revision+1 WHERE work_item_id=w RETURNING revision INTO o.revision;
 END IF;
 SELECT * INTO STRICT l FROM growth_strategy_bindings WHERE id=t.binding_id;
 IF NOT growth_position_valid(a,b,t.account_project_id,l.id) OR NOT EXISTS(SELECT FROM runtime_sessions s
  WHERE s.id=t.target_session_id AND s.actor_id=a AND s.work_material_stamp IS NOT NULL AND bill2_scope_allowed(a,s.scope))
 THEN PERFORM growth_refuse('GROWTH_POSITIONING_REQUIRED'); END IF;
 IF t.selected_id IS NOT NULL THEN
  SELECT * INTO STRICT prev FROM growth_platform_versions WHERE id=t.selected_id AND target_id=t.id;
  readable:=growth_platform_text_allowed(a,prev.id) IS TRUE AND (basis IS NULL OR basis->'available'='true');
  IF NOT readable AND NOT (op='rebase' AND (t.form='video' OR patch?'body')) AND op NOT IN ('restore','undo','simulate')
    AND NOT (op IN ('fork','edit') AND t.form<>'video' AND patch?'body')
   THEN PERFORM growth_refuse('GROWTH_NOT_FOUND'); END IF;
 END IF;
 IF op='final' AND prev.id IS NOT NULL AND cardinality(growth_review_fields(prev))>0
  THEN PERFORM growth_refuse('GROWTH_VERSION_CONFLICT'); END IF;
 IF (prev.status='final' AND op NOT IN ('fork','restore','undo','simulate','rebase')) OR (op IN ('fork','restore','undo') AND prev.id IS NULL)
  THEN PERFORM growth_refuse('GROWTH_VERSION_CONFLICT'); END IF;
 -- Only a new asset list may replace a revoked list. Never inherit inaccessible text.
 IF op='rebase' AND t.form='video' THEN op:='simulate'; END IF;
 IF readable AND op<>'simulate' THEN base_version:=prev; END IF;
 IF op IN ('restore','undo') THEN
  SELECT * INTO base_version FROM growth_platform_versions WHERE actor_id=a AND target_id=t.id
   AND id=(p->>'sourceId')::uuid AND version<prev.version AND binding_id=t.binding_id AND form=t.form;
  IF NOT FOUND OR (op='undo' AND base_version.id IS DISTINCT FROM prev.previous_id)
   OR growth_platform_allowed(a,base_version.id) IS NOT TRUE THEN PERFORM growth_refuse('GROWTH_VERSION_CONFLICT'); END IF;
 END IF;
 ttl:=btrim(coalesce(patch->>'title',base_version.title,(SELECT work_title FROM artifact_projects WHERE id=w)));
 descr:=btrim(coalesce(patch->>'description',base_version.description,''));
 message:=btrim(coalesce(patch->>'body',base_version.body,''));
 edited:=ARRAY(SELECT DISTINCT k FROM (SELECT jsonb_object_keys(patch) k UNION SELECT unnest(base_version.manual)) q ORDER BY k);
 state:=CASE WHEN op='final' THEN 'final' ELSE 'draft' END;
 root:=base_version.root_id;
 media:=CASE WHEN basis IS NOT NULL THEN '[]'::jsonb ELSE coalesce(p->'assets',base_version.assets,'[]'::jsonb) END;
 IF media<>'[]' THEN PERFORM growth_require_media(t,media); END IF;
 IF op='simulate' THEN
  IF t.form<>'video' OR (readable AND basis IS NULL) THEN PERFORM growth_refuse('GROWTH_VERSION_CONFLICT'); END IF;
  SELECT value::jsonb INTO config FROM system_settings WHERE key='core_path_v2';
  IF config->'enabled' IS DISTINCT FROM 'true'::jsonb OR jsonb_typeof(config->'stopLoss') IS DISTINCT FROM 'object'
   THEN PERFORM growth_refuse('GROWTH_OFF'); END IF;
  work:=opc_work_check(a,t.target_session_id,true,NULL)->'work';
  message:='【模拟脚本】'||o.original_title||E'\n先看实际例子，再试一次。';
  opened:=turn_open(a,t.target_session_id,gen_random_uuid(),'chat',jsonb_build_object(
   'simulation','platform-script-v1','targetId',t.id,'workItemId',w,'bindingId',l.id,'targetRevision',t.revision,
   'workMaterial',jsonb_build_object('revision',work->'materialRevision','hash',work->'materialHash'),
   'q',1,'uTurnUsd',0,'gCredits',0,'minCredits',0,'historyItems',0,'inputBytes',octet_length(o.original_title),
   'limits',jsonb_build_object('model',1,'paidTools',0,'freeTools',0,'decisions',0),'stopLoss',config->'stopLoss'));
  tid:=(opened->>'turnId')::bigint;
  IF tid IS NULL OR opened->'replay' IS DISTINCT FROM 'false' OR opened->'reservedCredits' IS DISTINCT FROM '0'
   THEN PERFORM growth_refuse('GROWTH_UNAVAILABLE'); END IF;
  closed:=turn_close(a,tid,'completed',jsonb_build_array(
    jsonb_build_object('role','user','content','模拟生成 · '||o.original_title),
    jsonb_build_object('role','assistant','content',message)),true);
  IF closed->'chargedCredits' IS DISTINCT FROM '0' OR closed->>'settlement' IS DISTINCT FROM 'done'
   THEN PERFORM growth_refuse('GROWTH_UNAVAILABLE'); END IF;
  root:=vid;
 END IF;
 -- Forms may resubmit unchanged values. Only sever a source if the stored field actually changes.
 sources:=coalesce(base_version.dependencies->'sources','{}');
 IF ttl IS DISTINCT FROM base_version.title THEN sources:=sources-'title'; END IF;
 IF message IS DISTINCT FROM base_version.body THEN sources:=sources-'body'; END IF;
 IF descr IS DISTINCT FROM base_version.description THEN sources:=sources-'description'; END IF;
 -- Keep non-authorizing lineage for disclosure only. It never grants access to the old text.
 SELECT coalesce(jsonb_agg(DISTINCT src ORDER BY src),'[]') INTO rewritten FROM (
  SELECT value AS src FROM jsonb_array_elements_text(base_version.dependencies->'rewritten')
  UNION SELECT value FROM jsonb_each_text(base_version.dependencies->'sources') WHERE NOT sources?key
 ) history;
 IF t.form='video' AND root IS NULL THEN PERFORM growth_refuse('GROWTH_SCRIPT_REQUIRED'); END IF;
 IF length(ttl) NOT BETWEEN 1 AND 160 OR length(message) NOT BETWEEN 1 AND 20000 OR length(descr)>5000
  THEN PERFORM growth_refuse('GROWTH_INPUT_INVALID'); END IF;
 INSERT INTO growth_platform_versions(id,actor_id,business_id,work_item_id,account_project_id,platform,target_id,version,previous_id,
  binding_id,brand_version_id,form,status,title,body,description,manual,dependencies,assets,reason,turn_id,root_id,simulated,request_id,shared_body_id,shared_copy_id,derived_id)
 VALUES(vid,a,b,w,t.account_project_id,t.platform,t.id,coalesce(prev.version,0)+1,prev.id,l.id,l.brand_version_id,t.form,state,
  ttl,message,descr,edited,jsonb_build_object('origin',o.request_id,'previous',prev.id,'fields',edited,'sources',sources,'rewritten',rewritten,
   'reviewed',coalesce(base_version.dependencies->'reviewed','{}'),
   'priorBindings',coalesce(base_version.dependencies->'priorBindings','[]')||
     CASE WHEN op='rebase' AND base_version.id IS NOT NULL THEN jsonb_build_array(base_version.binding_id) ELSE '[]'::jsonb END),media,op,tid,root,
  tid IS NOT NULL OR coalesce(base_version.simulated,false),(p->>'requestId')::uuid,(sources->>'body')::uuid,
  coalesce(sources->>'title',sources->>'description')::uuid,
  CASE WHEN op IN ('restore','undo') THEN base_version.id ELSE base_version.derived_id END);
 IF growth_platform_allowed(a,vid) IS NOT TRUE THEN PERFORM growth_refuse('GROWTH_NOT_FOUND'); END IF;
 UPDATE growth_work_targets SET revision=revision+1,selected_id=vid,batch=batch+CASE WHEN basis IS NOT NULL OR op IN ('fork','restore','undo') OR (op='simulate' AND prev.id IS NOT NULL) THEN 1 ELSE 0 END
  WHERE id=t.id RETURNING revision INTO r;
 RETURN growth_work_finish(a,p,'platform_save',jsonb_build_object('versionId',vid,'revision',r)||CASE WHEN basis IS NOT NULL THEN jsonb_build_object('manifestRevision',o.revision) ELSE '{}'::jsonb END,
  ARRAY[t.account_project_id,l.brand_version_id,l.effective_version_id,t.target_session_id,vid]);
END $$;

-- Resolve the brand, main account and selected basis during handoff. Admission reads only owned session rows.
ALTER TABLE public.runtime_sessions ADD COLUMN IF NOT EXISTS work_mapping_closed boolean NOT NULL DEFAULT false,
 ADD COLUMN IF NOT EXISTS work_basis_sessions uuid[],
 ADD COLUMN IF NOT EXISTS work_material_stamp jsonb;
-- These two transitions permanently close ordinary work sessions. Invalidate the admission
-- stamp outside turn_open; do not add business relations to a turn or wait on a session in reverse order.
CREATE OR REPLACE FUNCTION public.growth_stop_work_sessions()
 RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE w uuid; b uuid; ids uuid[];
BEGIN
 IF TG_TABLE_NAME='opc_work_ui' THEN w:=NEW.work_item_id; ELSE b:=NEW.id; END IF;
 SELECT array_agg(id) INTO ids FROM (
  SELECT s.id FROM runtime_sessions s JOIN growth_work_origins o
   ON o.actor_id=s.actor_id AND o.work_item_id::text=s.scope->>'workItemId'
   WHERE s.actor_id=NEW.actor_id AND s.work_material_stamp IS NOT NULL AND s.scope?'audience'
    AND (o.work_item_id=w OR o.business_id=b) ORDER BY s.id FOR UPDATE OF s NOWAIT
 ) locked;
 IF ids IS NOT NULL THEN
  UPDATE runtime_sessions SET work_material_stamp=NULL WHERE actor_id=NEW.actor_id AND id=ANY(ids);
 END IF;
 RETURN NULL;
EXCEPTION WHEN lock_not_available THEN RAISE EXCEPTION 'OPC_BUSINESS_BUSY';
END $$;
REVOKE ALL ON FUNCTION public.growth_stop_work_sessions FROM PUBLIC,anon,authenticated,service_role;
CREATE OR REPLACE TRIGGER growth_stop_deleted_work AFTER UPDATE OF deleted ON public.opc_work_ui
 FOR EACH ROW WHEN (NEW.deleted AND NOT OLD.deleted) EXECUTE FUNCTION public.growth_stop_work_sessions();
CREATE OR REPLACE TRIGGER growth_stop_archived_brand AFTER UPDATE OF archived_at ON public.opc_businesses
 FOR EACH ROW WHEN (NEW.archived_at IS NOT NULL AND OLD.archived_at IS NULL) EXECUTE FUNCTION public.growth_stop_work_sessions();

-- No history or material may be read after a source is deleted. Check the exact reverse pointer as well.
CREATE OR REPLACE FUNCTION public.growth_session_read_source(p_actor_id uuid,p_session_id uuid)
 RETURNS uuid LANGUAGE sql STABLE SET search_path=public,pg_temp AS $$
 SELECT src_scope.source_id
 FROM runtime_sessions s
 JOIN growth_work_origins o ON o.actor_id=p_actor_id AND o.work_item_id::text=s.scope->>'workItemId'
 JOIN opc_businesses b ON b.id=o.business_id AND b.actor_id=p_actor_id
 JOIN artifact_projects ap ON ap.id=o.work_item_id AND ap.actor_id=p_actor_id
 CROSS JOIN LATERAL (
  SELECT coalesce(o.working_brand_id,o.brand_version_id) AS source_id,jsonb_build_object('audience','shared') AS suffix
   WHERE o.shared_session_id=s.id
  UNION ALL
  SELECT l.effective_version_id,jsonb_build_object('audience','target','accountProjectId',t.account_project_id,'platform',t.platform)
   FROM growth_work_targets t JOIN growth_strategy_bindings l ON l.id=t.binding_id
   WHERE t.actor_id=p_actor_id AND l.actor_id=p_actor_id AND t.work_item_id=o.work_item_id AND t.target_session_id=s.id
 ) src_scope
 WHERE s.id=p_session_id AND s.actor_id=p_actor_id AND s.erased_at IS NULL AND s.content_deleted_at IS NULL
  AND ap.erased_at IS NULL AND ap.content_deleted_at IS NULL AND b.archived_at IS NULL AND b.erased_at IS NULL
  AND NOT EXISTS(SELECT FROM opc_work_ui ui WHERE ui.actor_id=p_actor_id AND ui.work_item_id=o.work_item_id AND ui.deleted)
  AND s.work_material_stamp IS NOT NULL AND cardinality(s.work_basis_sessions) BETWEEN 1 AND 3
  AND (SELECT count(*) FROM runtime_sessions src WHERE src.actor_id=p_actor_id AND src.id=ANY(s.work_basis_sessions)
    AND src.content_deleted_at IS NULL AND src.erased_at IS NULL)=cardinality(s.work_basis_sessions)
  AND NOT EXISTS(SELECT FROM opc_drafts d JOIN bill2_drafts bd ON bd.id=d.draft_id AND bd.actor_id=p_actor_id
    WHERE d.actor_id=p_actor_id AND d.session_id=ANY(s.work_basis_sessions) AND bd.revoked)
  AND s.scope=jsonb_build_object('kind','work_item','projectId',o.account_project_id,'workItemId',o.work_item_id)||
    src_scope.suffix
$$;
REVOKE ALL ON FUNCTION public.growth_session_read_source FROM PUBLIC,anon,authenticated,service_role;
CREATE OR REPLACE FUNCTION public.growth_clear_session_basis()
 RETURNS trigger LANGUAGE plpgsql SET search_path=public,pg_temp AS $$
BEGIN
 NEW.work_basis_sessions:=NULL;
 NEW.work_material_stamp:=NULL;
 RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION public.growth_clear_session_basis FROM PUBLIC,anon,authenticated,service_role;
CREATE OR REPLACE TRIGGER growth_clear_session_basis BEFORE UPDATE OF content_deleted_at,erased_at ON public.runtime_sessions
 FOR EACH ROW WHEN (OLD.work_basis_sessions IS NOT NULL AND (NEW.content_deleted_at IS NOT NULL OR NEW.erased_at IS NOT NULL))
 EXECUTE FUNCTION public.growth_clear_session_basis();

CREATE OR REPLACE FUNCTION public.workspace_turn_read(p_actor_id uuid, p_session_id uuid, p_query text, p_allowed uuid[])
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE sc jsonb; scoped_source uuid; q text := coalesce(p_query, ''); entries jsonb; entry jsonb; body text; version_id uuid; item_id uuid; bench_session uuid;
  cap integer := 4000; produced jsonb; strategy jsonb; fit jsonb; profile jsonb;
BEGIN
 IF p_actor_id IS NULL OR p_session_id IS NULL OR octet_length(q) > 400 OR p_allowed IS NULL OR cardinality(p_allowed) > 200 THEN
  RAISE EXCEPTION 'WORKSPACE_TURN_READ_INVALID' USING ERRCODE='22023';
 END IF;
 -- Only the caller's own live conversation, and never while the account is being erased (the same checks as library_turn_read).
 IF NOT EXISTS (SELECT 1 FROM runtime_sessions s WHERE s.id = p_session_id AND s.actor_id = p_actor_id
     AND s.content_deleted_at IS NULL AND s.erased_at IS NULL)
   OR EXISTS (SELECT 1 FROM account_erasure_requests r WHERE r.profile_id = p_actor_id) THEN
  RETURN jsonb_build_object('kind', 'unavailable', 'reason', 'source_deleted');
 END IF;

 SELECT scope INTO sc FROM runtime_sessions WHERE id=p_session_id AND actor_id=p_actor_id;
 IF sc?'audience' THEN
  scoped_source:=growth_session_read_source(p_actor_id,p_session_id);
  IF scoped_source IS NULL OR (scoped_source=ANY(p_allowed)) IS NOT TRUE THEN
   RETURN jsonb_build_object('kind','unavailable','reason','source_deleted');
  END IF;
  p_allowed:=ARRAY[scoped_source];
 END IF;
 -- A revoked draft or an erased version is dropped at every read, not only at turn start: the list from turn_open can be minutes old.
 -- (The deeper chain, evidence and result-link tombstones, is the check before turn_open; the next turn sees any change there.)
 SELECT coalesce(array_agg(v.id), '{}') INTO p_allowed FROM artifact_versions v
  WHERE v.id = ANY(p_allowed) AND v.erased_at IS NULL
   AND NOT EXISTS (SELECT 1 FROM opc_drafts d JOIN bill2_drafts bd ON bd.id = d.draft_id AND bd.actor_id = p_actor_id
    WHERE d.actor_id = p_actor_id AND d.project_id = v.project_id AND bd.revoked);
 -- The same directory as runtime_workspace_source, over the versions the check before turn_open allowed.
 SELECT coalesce(jsonb_agg(x.entry ORDER BY x.rank, x.id), '[]') INTO entries FROM (
  SELECT 0 rank, b.id::text id, jsonb_build_object('id', b.id, 'kind', 'positioning', 'name', b.name, 'confirmedAt', v.created_at,
     'sourceVersionId', b.current_source_version_id)
   || CASE WHEN opc_strategy_data(b.current_source_version_id) IS NULL THEN '{}'::jsonb ELSE jsonb_build_object('strategyReport',
    jsonb_build_object('id', 'strategy_report:' || b.id, 'use', 'Finalized report strategy data with these confirmed fields: next steps, '
     || 'this week, 30-day plan and metrics, monetization, audience, benchmarks, assumptions.')) END entry
  FROM opc_businesses b JOIN artifact_versions v ON v.id = b.current_source_version_id
  WHERE b.actor_id = p_actor_id AND b.erased_at IS NULL AND b.current_source_version_id = ANY(p_allowed)
  UNION ALL
  SELECT 1, s.session_id::text, jsonb_build_object('id', s.session_id, 'kind', 'benchmarks', 'name', b.name, 'sessionId', s.session_id,
    'accounts', s.accounts, 'qualified', s.qualified, 'fetchedAt', s.fetched_at, 'sourceVersionId', b.current_source_version_id,
    'use', 'Real public data of benchmark accounts fetched during positioning research; numbers come only from this table.')
  FROM opc_businesses b CROSS JOIN LATERAL (
   SELECT d.session_id, count(*)::int accounts, (count(*) FILTER (WHERE rb.qualified))::int qualified, max(rb.fetched_at) fetched_at
   FROM opc_draft_businesses db JOIN opc_drafts d ON d.draft_id = db.draft_id AND d.actor_id = p_actor_id
    AND d.project_id = (SELECT cv.project_id FROM artifact_versions cv WHERE cv.id = b.current_source_version_id)
   JOIN runtime_sessions rs ON rs.id = d.session_id AND rs.actor_id = p_actor_id AND rs.content_deleted_at IS NULL AND rs.erased_at IS NULL
   JOIN research_benchmarks rb ON rb.session_id = d.session_id AND rb.actor_id = p_actor_id
   WHERE db.business_id = b.id AND rb.turn_id IS NOT NULL
   GROUP BY d.session_id ORDER BY max(rb.fetched_at) DESC, d.session_id LIMIT 1) s
  WHERE b.actor_id = p_actor_id AND b.erased_at IS NULL AND b.current_source_version_id = ANY(p_allowed)
  UNION ALL
  SELECT 2, ac.project_id::text, jsonb_build_object('id', ac.project_id, 'kind', 'strategy', 'platform', ac.platform,
    'account', coalesce((SELECT u.display_name FROM opc_account_ui u WHERE u.actor_id = p_actor_id AND u.account_project_id = ac.project_id),
     ac.account_key), 'sourceVersionId', ac.source_version_id)
  FROM opc_accounts ac WHERE ac.actor_id = p_actor_id AND ac.source_version_id = ANY(p_allowed)
   AND (NOT (sc?'audience') OR ac.project_id::text=sc->>'accountProjectId')
  UNION ALL
  SELECT 2, i.work_item_id::text, jsonb_build_object('id', i.work_item_id, 'kind', 'topic', 'platform', ac.platform,
    'account', coalesce((SELECT u.display_name FROM opc_account_ui u WHERE u.actor_id = p_actor_id AND u.account_project_id = ac.project_id),
     ac.account_key), 'title', coalesce((SELECT e.title FROM opc_item_edits e WHERE e.work_item_id = i.work_item_id), p.work_title),
    'sourceVersionId', i.source_version_id)
  FROM opc_items i JOIN opc_accounts ac ON ac.project_id = i.account_project_id
  JOIN artifact_projects p ON p.id = i.work_item_id AND p.actor_id = p_actor_id
  WHERE ac.actor_id = p_actor_id AND i.source_version_id = ANY(p_allowed)
   AND NOT (sc?'audience')
  ORDER BY rank, id LIMIT 40
 ) x;
 IF q = '' THEN RETURN jsonb_build_object('kind', 'workspace_index', 'entries', entries); END IF;

 -- One read gives the confirmed fields and both strategy groups; over 48000 bytes whole strategy fields are dropped in the fixed order.
 IF q LIKE 'strategy\_report:%' THEN
  SELECT x INTO entry FROM jsonb_array_elements(entries) x WHERE x->>'kind' = 'positioning' AND x->'strategyReport'->>'id' = q;
  IF entry IS NULL THEN RETURN jsonb_build_object('kind', 'unavailable'); END IF;
  version_id := (entry->>'sourceVersionId')::uuid; strategy := opc_strategy_data(version_id);
  IF strategy IS NULL THEN RETURN jsonb_build_object('kind', 'unavailable'); END IF;
  profile := opc_profile(version_id);
  fit := report_strategy_fit(strategy->'data', report_strategy_fields(), greatest(0, 48000 - octet_length(coalesce(profile, 'null'::jsonb)::text)));
  RETURN jsonb_build_object('kind', 'workspace_source',
   'identity', (entry - 'strategyReport') || jsonb_build_object('id', q, 'kind', 'strategy_report', 'positioningId', entry->'id'),
   'body', jsonb_build_object('profile', profile, 'strategy', fit->'strategy', 'strategyTextEdited', strategy->'textEdited',
    'strategyDropped', fit->'dropped', 'use', opc_strategy_use()),
   'truncated', jsonb_array_length(fit->'dropped') > 0);
 END IF;

 SELECT x INTO entry FROM jsonb_array_elements(entries) x WHERE x->>'id' = q;
 IF entry IS NULL THEN RETURN jsonb_build_object('kind', 'unavailable'); END IF;
 version_id := (entry->>'sourceVersionId')::uuid;
 IF entry->>'kind' IN ('strategy', 'positioning') THEN body := opc_profile(version_id)::text;
 ELSIF entry->>'kind' = 'benchmarks' THEN
  bench_session := (entry->>'sessionId')::uuid;
  SELECT coalesce(jsonb_agg(jsonb_build_object('platform', b.platform, 'account', b.account, 'followers', b.followers,
    'medianViews', b.median_views, 'engagementRate', b.engagement_rate, 'postsPerWeek', b.posts_per_week,
    'lastPublishedAt', b.last_published_at, 'postsAnalyzed', b.posts_analyzed, 'category', b.category, 'qualified', b.qualified,
    'excluded', b.excluded, 'missing', to_jsonb(b.missing), 'fetchedAt', b.fetched_at)
    ORDER BY b.qualified DESC, b.followers DESC NULLS LAST, b.platform, b.account), '[]'::jsonb)::text INTO body
  FROM (SELECT rb.* FROM research_benchmarks rb
    WHERE rb.actor_id = p_actor_id AND rb.session_id = bench_session
      AND rb.turn_id IS NOT NULL
    ORDER BY rb.qualified DESC, rb.followers DESC NULLS LAST, rb.platform, rb.account LIMIT 30) b;
  cap := 8000;
  entry := entry - 'accounts' - 'qualified' - 'fetchedAt';
 ELSE
  item_id := (entry->>'id')::uuid;
  SELECT coalesce((SELECT e.brief FROM opc_item_edits e WHERE e.work_item_id = i.work_item_id), i.brief) INTO body
   FROM opc_items i JOIN opc_accounts ac ON ac.project_id = i.account_project_id
   WHERE i.work_item_id = item_id AND ac.actor_id = p_actor_id;
 END IF;
 RETURN jsonb_build_object('kind', 'workspace_source', 'identity', entry, 'body', left(body, cap), 'truncated', length(body) > cap);
END $function$;

CREATE OR REPLACE FUNCTION public.opc_content_source_current(p_actor_id uuid, p_session_id uuid, p_kind text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE s runtime_sessions;picked jsonb;
BEGIN
 PERFORM bill2_actor(p_actor_id);
 SELECT * INTO s FROM runtime_sessions WHERE id=p_session_id AND actor_id=p_actor_id;
 IF s.id IS NULL OR NOT coalesce(bill2_scope_allowed(p_actor_id,s.scope),false) THEN RAISE EXCEPTION 'RUNTIME_SCOPE_DENIED';END IF;
 IF s.scope?'audience' OR s.scope->>'kind' IS DISTINCT FROM 'work_item' THEN RETURN jsonb_build_object('status','none');END IF;
 picked:=opc_content_source_pick(p_actor_id,(s.scope->>'workItemId')::uuid,p_kind,NULL,false);
 IF picked->>'status'<>'ready' THEN RETURN picked;END IF;
 RETURN jsonb_build_object('status','ready','contentId',picked->'contentId','kind',picked->'kind','bytes',picked->'bytes');
END $function$;

CREATE OR REPLACE FUNCTION public.opc_work_check(p_actor_id uuid, p_session_id uuid, p_video_required boolean, p_request_id uuid DEFAULT NULL::uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE s runtime_sessions;item uuid;work jsonb;m runtime_scope_material;binding opc_video_material_bindings;sources jsonb:='[]'::jsonb;pick jsonb;k text;
BEGIN
 SELECT * INTO s FROM runtime_sessions WHERE id=p_session_id AND actor_id=p_actor_id;
 IF s.id IS NULL OR s.scope->>'kind' IS DISTINCT FROM 'work_item' THEN RETURN jsonb_build_object('work',NULL); END IF; -- turn_open refuses another account's conversation
 -- By read only: opc_assert_business_writable takes a row lock, which the read client refuses.
 IF EXISTS(SELECT 1 FROM opc_businesses b WHERE b.id=opc_target_business(p_actor_id,jsonb_build_object('sessionId',p_session_id))
   AND b.actor_id=p_actor_id AND b.archived_at IS NOT NULL) THEN
  RAISE EXCEPTION 'OPC_BUSINESS_ARCHIVED' USING ERRCODE='42501';
 END IF;
 item:=(s.scope->>'workItemId')::uuid;
 IF s.scope?'audience' THEN
  IF NOT coalesce(bill2_scope_allowed(p_actor_id,s.scope),false) THEN RAISE EXCEPTION 'RUNTIME_SCOPE_DENIED'; END IF;
  SELECT jsonb_build_object('moduleId',pr.module_id,'skillId',pr.skill_id,'revisionId',r.revision_id) INTO work
   FROM growth_session_basis(p_actor_id,s.scope) x JOIN artifact_versions v ON v.id=x.source_id
   JOIN artifact_projects pr ON pr.id=v.project_id JOIN artifact_rounds r ON r.id=v.round_id
   WHERE x.sid=s.id AND (NOT p_video_required OR x.form='video');
  SELECT * INTO m FROM runtime_scope_material WHERE session_id=s.id AND NOT revoked AND erased_at IS NULL ORDER BY revision DESC LIMIT 1;
  IF work IS NULL OR m.session_id IS NULL OR encode(sha256(convert_to(m.content::text,'UTF8')),'hex') IS DISTINCT FROM m.content_hash
   THEN RAISE EXCEPTION 'OPC_CONTENT_BINDING' USING ERRCODE='42501'; END IF;
  RETURN jsonb_build_object('work',work||jsonb_build_object('brief',m.content->'brief','material',m.content->'material',
   'sources','[]'::jsonb,'videoPackage',false,'materialRevision',m.revision,'materialHash',m.content_hash));
 END IF;
 IF p_video_required AND opc_item_content_type(item)<>'video' THEN RAISE EXCEPTION 'OPC_VIDEO_TYPE_REQUIRED'; END IF;
 -- The work method is the Skill revision of the round the item came from (opc_query's methodRevisionId), never the module's latest.
 SELECT jsonb_build_object('moduleId',p.module_id,'skillId',p.skill_id,'revisionId',r.revision_id) INTO work
  FROM artifact_projects p JOIN opc_items i ON i.work_item_id=p.id JOIN artifact_versions v ON v.id=i.source_version_id
  JOIN artifact_rounds r ON r.id=v.round_id WHERE p.id=item AND p.actor_id=p_actor_id;
 -- A request that claimed video material (opc_video_material_prepare) reads exactly that revision.
 IF p_request_id IS NOT NULL THEN
  SELECT * INTO binding FROM opc_video_material_bindings WHERE actor_id=p_actor_id AND request_id=p_request_id;
 END IF;
 IF binding.request_id IS NOT NULL THEN
  SELECT * INTO m FROM runtime_scope_material WHERE session_id=binding.session_id AND revision=binding.material_revision;
  IF binding.session_id<>s.id OR binding.work_item_id<>item OR m.session_id IS NULL OR m.revoked OR m.erased_at IS NOT NULL THEN
   RAISE EXCEPTION 'OPC_CONTENT_BINDING' USING ERRCODE='42501';
  END IF;
 ELSE
  -- The brief and material the old path froze for the next turn: the newest of this conversation not revoked. A claimed revision that
  -- has not opened its turn does not hold other requests back: a turn reads the material and does not use it up.
  SELECT * INTO m FROM runtime_scope_material
   WHERE session_id=s.id AND NOT revoked AND erased_at IS NULL ORDER BY revision DESC LIMIT 1;
 END IF;
 -- CONTENT-CONVERSATION-2 (0541): a video item's conversation is given its current final script and that script's newest storyboard on
 -- every turn, so a writing Skill the model loads during the turn can write a storyboard or editing advice from them and the reply can
 -- be saved as one (opc_content_from_turn reads the kind it needs from policy.workSources). Not for a turn that claimed video material
 -- (the old package flow keeps its own source); a storyboard of an older script is not given (opc_content_source_pick's STALE refusal).
 IF binding.request_id IS NULL AND opc_item_content_type(item)='video' THEN
  FOREACH k IN ARRAY ARRAY['script','storyboard'] LOOP
   pick:=opc_content_source_pick(p_actor_id,item,k,NULL,false);
   EXIT WHEN pick->>'status' IS DISTINCT FROM 'ready';
   sources:=sources||jsonb_build_array(pick-'status');
  END LOOP;
 END IF;
 RETURN jsonb_build_object('work',work||jsonb_build_object('brief',m.content->'brief','material',m.content->'material','sources',sources,
  'videoPackage',binding.request_id IS NOT NULL,'materialRevision',m.revision,'materialHash',m.content_hash));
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
   AND (NOT (s.scope?'audience') OR s.scope=growth_default_scope(p_actor_id,
     (s.scope->>'projectId')::uuid,(s.scope->>'workItemId')::uuid))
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

CREATE OR REPLACE FUNCTION public.growth_reopen_session(a uuid,p jsonb)
 RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE w uuid:=(p->>'workItemId')::uuid; b uuid:=(p->>'businessId')::uuid; previous uuid:=(p->>'deletedSessionId')::uuid;
 o growth_work_origins; t growth_work_targets; sc jsonb; sid uuid:=gen_random_uuid(); done jsonb; c uuid;
BEGIN
 IF p-ARRAY['workItemId','businessId','requestId','manifestRevision','deletedSessionId']<>'{}' OR previous IS NULL
  THEN PERFORM growth_refuse('GROWTH_INPUT_INVALID'); END IF;
 done:=growth_work_begin(a,p,'reopen_session');
 IF done IS NOT NULL THEN
  IF NOT EXISTS(SELECT FROM runtime_sessions s WHERE s.id=(done->>'sessionId')::uuid AND s.actor_id=a
    AND s.content_deleted_at IS NULL AND s.erased_at IS NULL AND s.scope->>'workItemId'=w::text AND bill2_scope_allowed(a,s.scope))
   THEN PERFORM growth_refuse('GROWTH_NOT_FOUND'); END IF;
  RETURN done;
 END IF;
 SELECT * INTO STRICT o FROM growth_work_origins WHERE actor_id=a AND business_id=b AND work_item_id=w;
 IF NOT EXISTS(SELECT FROM runtime_sessions s WHERE s.id=previous AND s.actor_id=a AND s.erased_at IS NOT NULL
  AND s.scope IS NULL AND s.content_deleted_at IS NOT NULL AND s.active_turn_id IS NULL)
 THEN PERFORM growth_refuse('GROWTH_NOT_FOUND'); END IF;
 sc:=jsonb_build_object('kind','work_item','projectId',o.account_project_id,'workItemId',w);
 IF o.shared_session_id=previous THEN
  -- A target may already have its new basis while the shared manuscript still needs confirmation.
  IF NOT EXISTS(SELECT FROM opc_businesses ob WHERE ob.actor_id=a AND ob.id=b
    AND ob.current_source_version_id=coalesce(o.working_brand_id,o.brand_version_id))
   THEN PERFORM growth_refuse('GROWTH_VERSION_CONFLICT'); END IF;
  c:=o.account_project_id;
  sc:=sc||jsonb_build_object('audience','shared');
  UPDATE growth_work_origins SET shared_session_id=sid WHERE work_item_id=w;
 ELSE
  SELECT * INTO t FROM growth_work_targets WHERE actor_id=a AND business_id=b AND work_item_id=w
   AND target_session_id=previous AND active FOR UPDATE;
  IF NOT FOUND OR NOT growth_position_valid(a,b,t.account_project_id,t.binding_id) THEN PERFORM growth_refuse('GROWTH_NOT_FOUND'); END IF;
  c:=t.account_project_id;
  sc:=sc||jsonb_build_object('audience','target','accountProjectId',c,'platform',t.platform);
  UPDATE growth_work_targets SET target_session_id=sid,revision=revision+1 WHERE id=t.id;
 END IF;
 UPDATE growth_work_origins SET revision=revision+1 WHERE work_item_id=w;
 PERFORM growth_open_session(a,sc);
 RETURN growth_work_finish(a,p,'reopen_session',jsonb_build_object('sessionId',sid,'manifestRevision',o.revision+1),
  ARRAY[c,o.brand_version_id,sid]);
END $$;

CREATE OR REPLACE FUNCTION public.publish_monitor_erasure_remaining(a uuid)
 RETURNS bigint
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
 SELECT (SELECT count(*) FROM growth_target_snapshots WHERE actor_id=a)
  +(SELECT count(*) FROM growth_platform_versions WHERE actor_id=a)
  +(SELECT count(*) FROM growth_work_origins WHERE actor_id=a)
 +(SELECT count(*) FROM growth_work_targets WHERE actor_id=a)
 +(SELECT count(*) FROM growth_account_profile_versions WHERE actor_id=a)
 +(SELECT count(*) FROM growth_strategy_bindings WHERE actor_id=a)
 +(SELECT count(*) FROM social_monitor_settings WHERE actor_id=a)
 +(SELECT count(*) FROM social_review_runs WHERE actor_id=a)
 +(SELECT count(*) FROM social_metric_snapshots WHERE actor_id=a)
 +(SELECT count(*) FROM social_posts WHERE actor_id=a)
 +(SELECT count(*) FROM social_connections WHERE actor_id=a AND provider_account_id IS NULL)
 +(SELECT count(*) FROM social_connections WHERE actor_id=a AND provider_account_id IS NOT NULL
   AND (status<>'deleting' OR business_id IS NOT NULL))
 +(SELECT count(*) FROM social_publish_jobs WHERE actor_id=a
   AND (state NOT IN ('claimed','dispatching','scheduled','unknown') OR business_id IS NOT NULL OR caption_preview IS NOT NULL))
 +(SELECT count(*) FROM social_connect_requests WHERE actor_id=a
   AND (business_id IS NOT NULL OR target_account_project_id IS NOT NULL
    OR NOT (state IN ('awaiting_callback','pending_confirm') OR cleaned_at IS NULL
     OR created_at>clock_timestamp()-interval '30 days')))
 -- 0457: removed with their posts, review runs and brands (ON DELETE CASCADE); counted so erasure waits for them.
 +(SELECT count(*) FROM social_post_facts WHERE actor_id=a)
 +(SELECT count(*) FROM social_post_diagnostics WHERE actor_id=a)
 +(SELECT count(*) FROM social_review_experiments WHERE actor_id=a)
 +(SELECT count(*) FROM social_coach_profiles WHERE actor_id=a)
 -- GROWTH-LOOP: removed by publish_monitor_erasure_scrub.
 +(SELECT count(*) FROM growth_stages WHERE actor_id=a)+(SELECT count(*) FROM growth_goals WHERE actor_id=a)
 +(SELECT count(*) FROM growth_plan_slots WHERE actor_id=a)+(SELECT count(*) FROM growth_publications WHERE actor_id=a)
 +(SELECT count(*) FROM growth_tries WHERE actor_id=a)+(SELECT count(*) FROM growth_lessons WHERE actor_id=a)
 +(SELECT count(*) FROM growth_requests WHERE actor_id=a)+(SELECT count(*) FROM growth_erased_posts WHERE actor_id=a)
$function$;

CREATE OR REPLACE FUNCTION public.account_erasure_body_remaining(p_profile_id uuid)
 RETURNS bigint
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
-- 0338 account results proof

-- 0232 account name proof

-- R9 account proof

DECLARE entry record; n bigint; total bigint:=(SELECT count(*) FROM growth_target_snapshots WHERE actor_id=p_profile_id)
  +(SELECT count(*) FROM growth_platform_versions WHERE actor_id=p_profile_id)
  +(SELECT count(*) FROM growth_work_origins WHERE actor_id=p_profile_id)+(SELECT count(*) FROM growth_account_profile_versions WHERE actor_id=p_profile_id)
  +(SELECT count(*) FROM growth_strategy_bindings WHERE actor_id=p_profile_id)
  +(SELECT count(*) FROM opc_data_events WHERE actor_id=p_profile_id)
  +(SELECT count(*) FROM fusion_call_outputs WHERE actor_id=p_profile_id)+(SELECT count(*) FROM fusion_reviews WHERE actor_id=p_profile_id)+(SELECT count(*) FROM fusion_compares WHERE actor_id=p_profile_id)
  +(SELECT count(*) FROM runtime_session_results WHERE actor_id=p_profile_id)
  +(SELECT count(*) FROM runtime_session_names WHERE actor_id=p_profile_id)
  -- CORE-PATH-V2 (account_erasure_scrub_turns): message text and provider response bodies still held.
  +(SELECT count(*) FROM session_messages m JOIN runtime_sessions s ON s.id=m.session_id
     WHERE s.actor_id=p_profile_id AND (m.content<>'' OR m.visible))
  +(SELECT count(*) FROM turn_call_raw r JOIN turn_calls c ON c.turn_id=r.turn_id AND c.seq=r.seq WHERE c.actor_id=p_profile_id);
BEGIN
 FOR entry IN SELECT * FROM (VALUES
  ('runtime_sessions','t.actor_id=$1'),
  ('artifact_projects','t.actor_id=$1'),
  ('opc_accounts','t.actor_id=$1'),
  ('opc_businesses','t.actor_id=$1'),
  ('opc_handoffs','t.actor_id=$1'),
  ('opc_content_versions','t.actor_id=$1'),
  ('opc_library_requests','t.actor_id=$1'),
  ('opc_topic_workspaces','t.actor_id=$1'),
  ('opc_topic_draft_versions','t.actor_id=$1'),
  ('research_plans','t.actor_id=$1'),
  ('conversations','t.user_id=$1'),
  -- 0271 legacy chat tables
  ('messages','EXISTS(SELECT 1 FROM conversations p WHERE p.id=t.conversation_id AND p.user_id=$1)'),
  ('conversation_context_snapshots','EXISTS(SELECT 1 FROM conversations p WHERE p.id=t.conversation_id AND p.user_id=$1)'),
  ('runtime_scope_material','EXISTS(SELECT 1 FROM runtime_sessions p WHERE p.id=t.session_id AND p.actor_id=$1)'),
  ('artifact_rounds','EXISTS(SELECT 1 FROM artifact_projects p WHERE p.id=t.project_id AND p.actor_id=$1)'),
  ('artifact_evidence','EXISTS(SELECT 1 FROM artifact_projects p WHERE p.id=t.project_id AND p.actor_id=$1)'),
  ('artifact_versions','EXISTS(SELECT 1 FROM artifact_projects p WHERE p.id=t.project_id AND p.actor_id=$1)'),
  ('artifact_requests','EXISTS(SELECT 1 FROM artifact_projects p WHERE p.id=t.project_id AND p.actor_id=$1)'),
  ('artifact_generations','EXISTS(SELECT 1 FROM artifact_projects p WHERE p.id=t.project_id AND p.actor_id=$1)'),
  ('artifact_work_references','EXISTS(SELECT 1 FROM artifact_projects p WHERE p.id=t.project_id AND p.actor_id=$1)'),
  ('agent_slice_executions','EXISTS(SELECT 1 FROM artifact_projects p WHERE p.id=t.project_id AND p.actor_id=$1)'),
  ('artifact_confirmations','EXISTS(SELECT 1 FROM artifact_rounds r JOIN artifact_projects p ON p.id=r.project_id WHERE r.id=t.round_id AND p.actor_id=$1)'),
  ('artifact_candidates','EXISTS(SELECT 1 FROM artifact_rounds r JOIN artifact_projects p ON p.id=r.project_id WHERE r.id=t.round_id AND p.actor_id=$1)'),
  ('agent_slice_links','EXISTS(SELECT 1 FROM artifact_rounds r JOIN artifact_projects p ON p.id=r.project_id WHERE r.id=t.round_id AND p.actor_id=$1)'),
  ('artifact_chat_turns','EXISTS(SELECT 1 FROM conversations p WHERE p.id=t.conversation_id AND p.user_id=$1)'),
  ('research_operations','EXISTS(SELECT 1 FROM research_plans p WHERE p.id=t.plan_id AND p.actor_id=$1)'),
  ('opc_plans','EXISTS(SELECT 1 FROM opc_drafts p WHERE p.draft_id=t.draft_id AND p.actor_id=$1)'),
  ('opc_turns','EXISTS(SELECT 1 FROM opc_drafts p WHERE p.draft_id=t.draft_id AND p.actor_id=$1)'),
  ('opc_topic_openings','EXISTS(SELECT 1 FROM opc_drafts p WHERE p.draft_id=t.draft_id AND p.actor_id=$1)'),
  ('opc_items','EXISTS(SELECT 1 FROM artifact_projects p WHERE p.id=t.work_item_id AND p.actor_id=$1)'),
  ('opc_item_edits','EXISTS(SELECT 1 FROM artifact_projects p WHERE p.id=t.work_item_id AND p.actor_id=$1)')
 ) AS v(tbl,predicate) LOOP
  EXECUTE format('SELECT count(*) FROM public.%I t WHERE (%s) AND t.erased_at IS NULL',entry.tbl,entry.predicate)
   INTO n USING p_profile_id;
  total:=total+n;
 END LOOP;
 RETURN total;
END $function$;

CREATE OR REPLACE FUNCTION public.account_erasure_scrub_content(p_profile_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
-- 0338 account results scrub

-- 0232 account name scrub

-- R9 account scrub

DECLARE
  now_at timestamptz := clock_timestamp(); counts jsonb := '{}'; n bigint;
BEGIN
  IF p_profile_id IS NULL OR NOT EXISTS (
    SELECT 1 FROM account_erasure_requests WHERE profile_id = p_profile_id) THEN
    RAISE EXCEPTION 'ACCOUNT_ERASURE_NOT_CLOSED' USING ERRCODE = '42501';
  END IF;
  IF NOT public.account_erasure_barrier() THEN
    RETURN jsonb_build_object('retry', true, 'reason', 'transactions_pending');
  END IF;
  -- confirm and scrub must use separate transactions. The service cannot backdate confirmed_at.
  -- Conservatively also retry a caller whose transaction predates a concurrent confirmation;
  -- this is not the barrier cutoff or proof of commit (the activity/prepared checks remain).
  IF EXISTS (SELECT 1 FROM account_erasure_requests WHERE profile_id = p_profile_id
    AND confirmed_at >= transaction_timestamp()) THEN
    RETURN jsonb_build_object('retry', true, 'reason', 'transactions_pending');
  END IF;

 DELETE FROM growth_target_snapshots WHERE actor_id=p_profile_id;
  UPDATE growth_work_targets SET selected_id=NULL WHERE actor_id=p_profile_id AND selected_id IS NOT NULL;
  DELETE FROM growth_platform_versions WHERE actor_id=p_profile_id;
  DELETE FROM growth_work_origins WHERE actor_id=p_profile_id;
  DELETE FROM growth_account_profile_versions WHERE actor_id=p_profile_id;
  DELETE FROM growth_strategy_bindings WHERE actor_id=p_profile_id;
  CREATE TEMP TABLE IF NOT EXISTS erasure_scope(kind text, id uuid) ON COMMIT DROP;
  TRUNCATE TABLE pg_temp.erasure_scope;
  INSERT INTO pg_temp.erasure_scope SELECT 'project', id FROM artifact_projects WHERE actor_id = p_profile_id;
  INSERT INTO pg_temp.erasure_scope SELECT 'round', r.id FROM artifact_rounds r
    JOIN pg_temp.erasure_scope s ON s.kind = 'project' AND s.id = r.project_id;
  INSERT INTO pg_temp.erasure_scope SELECT 'draft', draft_id FROM opc_drafts WHERE actor_id = p_profile_id;
  INSERT INTO pg_temp.erasure_scope SELECT 'plan', p.id FROM opc_plans p
    JOIN pg_temp.erasure_scope s ON s.kind = 'draft' AND s.id = p.draft_id;
  INSERT INTO pg_temp.erasure_scope SELECT 'item', i.work_item_id FROM opc_items i
    JOIN pg_temp.erasure_scope s ON s.kind = 'plan' AND s.id = i.plan_id;

  -- artifact chat turns first: the generation guard compares a live instruction with its turn.
  UPDATE artifact_chat_turns t SET body = NULL, erased_at = now_at
  FROM artifact_chats c JOIN pg_temp.erasure_scope s ON s.kind = 'project' AND s.id = c.project_id
  WHERE t.conversation_id = c.conversation_id AND t.erased_at IS NULL;
  GET DIAGNOSTICS n = ROW_COUNT; counts := counts || jsonb_build_object('artifact_chat_turns', n);

  -- Result keeps only its money keys; provider_observations is financial evidence (PR-B2).
  UPDATE artifact_generations g SET input = NULL, erased_at = now_at,
    result = (SELECT jsonb_object_agg(e.key, e.value) FROM jsonb_each(
      CASE WHEN jsonb_typeof(g.result) = 'object' THEN g.result ELSE '{}'::jsonb END) e
      WHERE e.key IN ('credits', 'inputTokens', 'outputTokens', 'costUsd'))
  FROM pg_temp.erasure_scope s WHERE s.kind = 'project' AND s.id = g.project_id AND g.erased_at IS NULL
    AND g.state IN ('succeeded', 'refunded');
  GET DIAGNOSTICS n = ROW_COUNT; counts := counts || jsonb_build_object('artifact_generations', n);
  SELECT count(*) INTO n FROM artifact_generations g JOIN pg_temp.erasure_scope s ON s.kind = 'project' AND s.id = g.project_id
  WHERE g.erased_at IS NULL;
  counts := counts || jsonb_build_object('artifact_generations_skipped', n);

  UPDATE artifact_rounds r SET steps = NULL, erased_at = now_at
  FROM pg_temp.erasure_scope s WHERE s.kind = 'round' AND s.id = r.id AND r.erased_at IS NULL;
  GET DIAGNOSTICS n = ROW_COUNT; counts := counts || jsonb_build_object('artifact_rounds', n);
  UPDATE artifact_evidence e SET payload = NULL, content_hash = NULL, erased_at = now_at
  FROM pg_temp.erasure_scope s WHERE s.kind = 'project' AND s.id = e.project_id AND e.erased_at IS NULL;
  GET DIAGNOSTICS n = ROW_COUNT; counts := counts || jsonb_build_object('artifact_evidence', n);
  UPDATE artifact_confirmations c SET body = NULL, erased_at = now_at
  FROM pg_temp.erasure_scope s WHERE s.kind = 'round' AND s.id = c.round_id AND c.erased_at IS NULL;
  GET DIAGNOSTICS n = ROW_COUNT; counts := counts || jsonb_build_object('artifact_confirmations', n);
  UPDATE artifact_candidates c SET body = NULL, erased_at = now_at
  FROM pg_temp.erasure_scope s WHERE s.kind = 'round' AND s.id = c.round_id AND c.erased_at IS NULL;
  GET DIAGNOSTICS n = ROW_COUNT; counts := counts || jsonb_build_object('artifact_candidates', n);
  UPDATE artifact_versions v SET report = NULL, report_hash = NULL, erased_at = now_at
  FROM pg_temp.erasure_scope s WHERE s.kind = 'project' AND s.id = v.project_id AND v.erased_at IS NULL;
  GET DIAGNOSTICS n = ROW_COUNT; counts := counts || jsonb_build_object('artifact_versions', n);
  UPDATE artifact_requests q SET response = NULL, erased_at = now_at,
    payload = (SELECT jsonb_object_agg(e.key, e.value) FROM jsonb_each(
      CASE WHEN jsonb_typeof(q.payload) = 'object' THEN q.payload ELSE '{}'::jsonb END) e
      WHERE e.key IN ('sliceExecution', 'slicePhase'))
  FROM pg_temp.erasure_scope s WHERE s.kind = 'project' AND s.id = q.project_id AND q.erased_at IS NULL;
  GET DIAGNOSTICS n = ROW_COUNT; counts := counts || jsonb_build_object('artifact_requests', n);
  UPDATE artifact_work_references w SET creation_payload = NULL, source_hash = NULL, erased_at = now_at
  FROM pg_temp.erasure_scope s WHERE s.kind = 'project' AND s.id = w.project_id AND w.erased_at IS NULL;
  GET DIAGNOSTICS n = ROW_COUNT; counts := counts || jsonb_build_object('artifact_work_references', n);
  UPDATE agent_slice_links l SET source_hash = NULL, erased_at = now_at
  FROM pg_temp.erasure_scope s WHERE s.kind = 'round' AND s.id = l.round_id AND l.erased_at IS NULL;
  GET DIAGNOSTICS n = ROW_COUNT; counts := counts || jsonb_build_object('agent_slice_links', n);
  UPDATE agent_slice_executions x SET preference_refs = NULL, discussion_refs = NULL, input_hash = NULL, erased_at = now_at
  FROM pg_temp.erasure_scope s WHERE s.kind = 'project' AND s.id = x.project_id AND x.erased_at IS NULL;
  GET DIAGNOSTICS n = ROW_COUNT; counts := counts || jsonb_build_object('agent_slice_executions', n);
  UPDATE artifact_projects p SET work_title = NULL, erased_at = now_at,
    account = CASE WHEN p.account IS NULL THEN NULL ELSE 'erased:' || p.id END
  WHERE p.actor_id = p_profile_id AND p.erased_at IS NULL;
  GET DIAGNOSTICS n = ROW_COUNT; counts := counts || jsonb_build_object('artifact_projects', n);

  UPDATE research_operations o SET erased_at = now_at,
    result = (SELECT jsonb_object_agg(e.key, e.value) FROM jsonb_each(
      CASE WHEN jsonb_typeof(o.result) = 'object' THEN o.result ELSE '{}'::jsonb END) e WHERE e.key = 'cost')
  FROM research_plans p WHERE p.actor_id = p_profile_id AND o.plan_id = p.id AND o.erased_at IS NULL
    AND research_operation_settled(o);
  GET DIAGNOSTICS n = ROW_COUNT; counts := counts || jsonb_build_object('research_operations', n);
  SELECT count(*) INTO n FROM research_operations o JOIN research_plans p ON p.id = o.plan_id
  WHERE p.actor_id = p_profile_id AND o.erased_at IS NULL;
  counts := counts || jsonb_build_object('research_operations_skipped', n);
  UPDATE research_plans p SET operations = NULL, erased_at = now_at
  WHERE p.actor_id = p_profile_id AND p.erased_at IS NULL AND NOT EXISTS (
    SELECT 1 FROM research_operations o WHERE o.plan_id = p.id AND o.erased_at IS NULL);
  GET DIAGNOSTICS n = ROW_COUNT; counts := counts || jsonb_build_object('research_plans', n);

  UPDATE opc_turns t SET input_hash = NULL, erased_at = now_at
  FROM pg_temp.erasure_scope s WHERE s.kind = 'draft' AND s.id = t.draft_id AND t.erased_at IS NULL;
  GET DIAGNOSTICS n = ROW_COUNT; counts := counts || jsonb_build_object('opc_turns', n);
  UPDATE opc_plans p SET request = NULL, body = NULL, erased_at = now_at
  FROM pg_temp.erasure_scope s WHERE s.kind = 'draft' AND s.id = p.draft_id AND p.erased_at IS NULL;
  GET DIAGNOSTICS n = ROW_COUNT; counts := counts || jsonb_build_object('opc_plans', n);
  UPDATE opc_items i SET brief = NULL, erased_at = now_at
  FROM pg_temp.erasure_scope s WHERE s.kind = 'item' AND s.id = i.work_item_id AND i.erased_at IS NULL;
  GET DIAGNOSTICS n = ROW_COUNT; counts := counts || jsonb_build_object('opc_items', n);
  UPDATE opc_item_edits e SET title = NULL, brief = NULL, erased_at = now_at
  FROM pg_temp.erasure_scope s WHERE s.kind = 'item' AND s.id = e.work_item_id AND e.erased_at IS NULL;
  GET DIAGNOSTICS n = ROW_COUNT; counts := counts || jsonb_build_object('opc_item_edits', n);
  UPDATE opc_handoffs h SET payload = NULL, result = NULL, erased_at = now_at
  WHERE h.actor_id = p_profile_id AND h.erased_at IS NULL;
  GET DIAGNOSTICS n = ROW_COUNT; counts := counts || jsonb_build_object('opc_handoffs', n);
  UPDATE opc_topic_openings o SET input = NULL, erased_at = now_at
  FROM opc_topic_workspaces w WHERE w.actor_id = p_profile_id AND o.draft_id = w.draft_id AND o.erased_at IS NULL;
  GET DIAGNOSTICS n = ROW_COUNT; counts := counts || jsonb_build_object('opc_topic_openings', n);
  UPDATE opc_topic_workspaces w SET source_hash = NULL, erased_at = now_at
  WHERE w.actor_id = p_profile_id AND w.erased_at IS NULL;
  GET DIAGNOSTICS n = ROW_COUNT; counts := counts || jsonb_build_object('opc_topic_workspaces', n);
  UPDATE opc_topic_draft_versions v SET request = NULL, body = NULL, erased_at = now_at
  WHERE v.actor_id = p_profile_id AND v.erased_at IS NULL;
  GET DIAGNOSTICS n = ROW_COUNT; counts := counts || jsonb_build_object('opc_topic_draft_versions', n);
  UPDATE opc_library_requests r SET payload = NULL, result = NULL, erased_at = now_at
  WHERE r.actor_id = p_profile_id AND r.erased_at IS NULL;
  GET DIAGNOSTICS n = ROW_COUNT; counts := counts || jsonb_build_object('opc_library_requests', n);
  UPDATE opc_content_versions c SET body = NULL, title = NULL, erased_at = now_at
  WHERE c.actor_id = p_profile_id AND c.erased_at IS NULL;
  GET DIAGNOSTICS n = ROW_COUNT; counts := counts || jsonb_build_object('opc_content_versions', n);
  UPDATE opc_accounts a SET account_key = 'erased:' || a.project_id, erased_at = now_at
  WHERE a.actor_id = p_profile_id AND a.erased_at IS NULL;
  GET DIAGNOSTICS n = ROW_COUNT; counts := counts || jsonb_build_object('opc_accounts', n);
  UPDATE opc_businesses b SET name = NULL, erased_at = now_at
  WHERE b.actor_id = p_profile_id AND b.erased_at IS NULL;
  GET DIAGNOSTICS n = ROW_COUNT; counts := counts || jsonb_build_object('opc_businesses', n);

  -- Private settings with no inbound references are removed outright.
  DELETE FROM opc_work_ui WHERE actor_id = p_profile_id;
  GET DIAGNOSTICS n = ROW_COUNT; counts := counts || jsonb_build_object('opc_work_ui_deleted', n);
  DELETE FROM opc_account_ui WHERE actor_id = p_profile_id;
  GET DIAGNOSTICS n = ROW_COUNT; counts := counts || jsonb_build_object('opc_account_ui_deleted', n);
  DELETE FROM opc_publication_ui WHERE actor_id = p_profile_id;
  GET DIAGNOSTICS n = ROW_COUNT; counts := counts || jsonb_build_object('opc_publication_ui_deleted', n);
  -- 0271 legacy chat tables
  DELETE FROM artifact_accounts WHERE actor_id = p_profile_id;
  GET DIAGNOSTICS n = ROW_COUNT; counts := counts || jsonb_build_object('artifact_accounts_deleted', n);
  DELETE FROM opc_data_events WHERE actor_id=p_profile_id;
  GET DIAGNOSTICS n=ROW_COUNT;counts:=counts||jsonb_build_object('opc_data_events',n);
  DELETE FROM runtime_session_names WHERE actor_id=p_profile_id;
  GET DIAGNOSTICS n=ROW_COUNT;counts:=counts||jsonb_build_object('runtime_session_names_deleted',n);
  DELETE FROM fusion_call_outputs WHERE actor_id=p_profile_id;
  GET DIAGNOSTICS n=ROW_COUNT;counts := counts || jsonb_build_object('fusion_call_outputs', n);
  DELETE FROM fusion_reviews WHERE actor_id=p_profile_id;
  GET DIAGNOSTICS n=ROW_COUNT;
  counts := counts || jsonb_build_object('fusion_reviews', n);
  -- 0338 session results
  DELETE FROM runtime_session_results WHERE actor_id=p_profile_id;
  GET DIAGNOSTICS n=ROW_COUNT;counts:=counts||jsonb_build_object('runtime_session_results_deleted',n);
  -- 0320 shortfall
  DELETE FROM research_benchmark_shortfalls WHERE actor_id=p_profile_id;
  GET DIAGNOSTICS n=ROW_COUNT;counts:=counts||jsonb_build_object('research_benchmark_shortfalls_deleted',n);
  -- 0268 benchmarks
  DELETE FROM research_benchmarks WHERE actor_id=p_profile_id;
  GET DIAGNOSTICS n=ROW_COUNT;counts:=counts||jsonb_build_object('research_benchmarks_deleted',n);
  -- 0263 runtime research
  DELETE FROM research_selection_cards WHERE actor_id=p_profile_id;
  GET DIAGNOSTICS n=ROW_COUNT;counts:=counts||jsonb_build_object('research_selection_cards_deleted',n);
  DELETE FROM research_account_fetches WHERE actor_id=p_profile_id;
  GET DIAGNOSTICS n=ROW_COUNT;counts:=counts||jsonb_build_object('research_account_fetches_deleted',n);
  DELETE FROM research_refresh_grants WHERE actor_id=p_profile_id;
  GET DIAGNOSTICS n=ROW_COUNT;counts:=counts||jsonb_build_object('research_refresh_grants_deleted',n);
  DELETE FROM research_discoveries WHERE actor_id=p_profile_id;
  GET DIAGNOSTICS n=ROW_COUNT;counts:=counts||jsonb_build_object('research_discoveries_deleted',n);
  DELETE FROM fusion_compares WHERE actor_id=p_profile_id;
  GET DIAGNOSTICS n=ROW_COUNT;
  counts := counts || jsonb_build_object('fusion_compares', n);
  RETURN counts;
END $function$;

CREATE OR REPLACE FUNCTION public.publish_monitor_erasure_scrub(a uuid)
 RETURNS integer
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE n integer; total integer:=0; t text;
BEGIN
 PERFORM account_erasure_assert_closed(a);
 -- GROWTH-LOOP: goals, plans, lessons and what links them hold no money and no provider state, so they go at once instead of
 -- waiting for the brand row.
 UPDATE growth_work_targets SET selected_id=NULL WHERE actor_id=a AND selected_id IS NOT NULL;
 FOREACH t IN ARRAY ARRAY['growth_target_snapshots','growth_platform_versions','growth_work_targets','growth_work_origins','growth_tries','growth_lessons','growth_publications','growth_plan_slots','growth_goals','growth_stages',
  'growth_requests','growth_erased_posts','growth_account_profile_versions','growth_strategy_bindings'] LOOP
  EXECUTE format('DELETE FROM public.%I WHERE actor_id=$1',t) USING a;
  GET DIAGNOSTICS n=ROW_COUNT;total:=total+n;
 END LOOP;
 -- Posts and snapshots go first through the prune loop; detach retained rows from the brand now. Deletion is a new
 -- cleanup episode (as in publish_monitor_disconnect): it must not inherit an exhausted takeover-disconnect retry count.
 UPDATE social_connections SET status='deleting',business_id=NULL,account_project_id=NULL,display_hint=NULL,
  profile_ref=NULL,consent_read=false,consent_auto_track=false,consent_publish=false,refresh_id=NULL,
  refresh_cursor=NULL,lease_owner=NULL,lease_expires_at=NULL,deletion_attempts=0,deletion_error=NULL,
  updated_at=clock_timestamp()
 WHERE actor_id=a AND provider_account_id IS NOT NULL AND status<>'deleting';
 GET DIAGNOSTICS n=ROW_COUNT;total:=total+n;
 UPDATE social_publish_jobs SET business_id=NULL,work_item_id=NULL,caption_preview=NULL,updated_at=clock_timestamp()
 WHERE actor_id=a AND state IN ('claimed','dispatching','scheduled','unknown')
  AND (business_id IS NOT NULL OR work_item_id IS NOT NULL OR caption_preview IS NOT NULL);
 GET DIAGNOSTICS n=ROW_COUNT;total:=total+n;
 UPDATE social_connect_requests SET business_id=NULL,target_account_project_id=NULL
 WHERE actor_id=a AND (state IN ('awaiting_callback','pending_confirm') OR cleaned_at IS NULL
   OR created_at>clock_timestamp()-interval '30 days')
  AND (business_id IS NOT NULL OR target_account_project_id IS NOT NULL);
 GET DIAGNOSTICS n=ROW_COUNT;total:=total+n;
 RETURN total;
END $function$;

CREATE OR REPLACE FUNCTION public.growth_review_target(a uuid,b uuid,w uuid,plat text,proof jsonb)
 RETURNS void LANGUAGE plpgsql SET search_path=public,pg_temp AS $$
DECLARE t growth_work_targets; o growth_work_origins; body_id uuid; copy_id uuid;
BEGIN
 PERFORM report_membership_check(a);
 PERFORM growth_copy_access(a,b,w);
 SELECT * INTO STRICT o FROM growth_work_origins WHERE actor_id=a AND business_id=b AND work_item_id=w FOR UPDATE;
 SELECT * INTO t FROM growth_work_targets WHERE actor_id=a AND business_id=b AND work_item_id=w
  AND platform=plat AND active FOR UPDATE;
 IF NOT FOUND THEN PERFORM growth_refuse('GROWTH_PLATFORM_MISMATCH'); END IF;
 IF NOT growth_position_valid(a,b,t.account_project_id,t.binding_id) OR NOT EXISTS(SELECT FROM runtime_sessions rs
   WHERE rs.id=t.target_session_id AND rs.actor_id=a AND bill2_scope_allowed(a,rs.scope))
  OR (t.selected_id IS NOT NULL AND growth_platform_allowed(a,t.selected_id) IS NOT TRUE)
  THEN PERFORM growth_refuse('GROWTH_POSITIONING_REQUIRED'); END IF;
 SELECT id INTO body_id FROM opc_content_versions WHERE actor_id=a AND work_item_id=w
  AND kind=CASE WHEN o.form='video' THEN 'script' ELSE 'brief' END ORDER BY version DESC LIMIT 1;
 SELECT id INTO copy_id FROM opc_content_versions WHERE actor_id=a AND work_item_id=w AND kind='copy' ORDER BY version DESC LIMIT 1;
 IF proof IS DISTINCT FROM jsonb_build_object('manifestRevision',o.revision,'targetId',t.id,'targetRevision',t.revision,
  'selectedId',t.selected_id,'contentVersionId',body_id,'copyVersionId',copy_id)
  OR (body_id IS NOT NULL AND opc_content_allowed(a,body_id) IS NOT TRUE)
  OR (copy_id IS NOT NULL AND opc_content_allowed(a,copy_id) IS NOT TRUE)
  THEN PERFORM growth_refuse('GROWTH_VERSION_CONFLICT'); END IF;
 IF growth_target_locked(w,plat) THEN PERFORM growth_refuse('GROWTH_TARGET_PUBLISHED'); END IF;
END $$;

CREATE OR REPLACE FUNCTION public.growth_decide_review(a uuid, p jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE done jsonb; b uuid:=(p->>'businessId')::uuid; g growth_publications; sl growth_plan_slots; w uuid; l uuid;
 accepted boolean:=p->>'decision'='accepted'; said text; t growth_tries; target uuid:=(p#>>'{target,id}')::uuid;
 locked_work uuid; body_id uuid; copy_id uuid;
BEGIN
 -- Match manual saves, copy saves and publication: lock the target work before the actor.
 -- If an open slot gains a work in between, reject rather than use an unlocked snapshot.
 IF accepted AND p#>>'{target,kind}'='slot' THEN
  SELECT i.work_item_id INTO locked_work FROM growth_plan_slots s JOIN opc_items i ON i.work_item_id=s.work_item_id
   WHERE s.id=target AND s.actor_id=a AND s.business_id=b FOR NO KEY UPDATE OF i;
 END IF;
 IF accepted AND p#>>'{target,kind}'='work' THEN
  SELECT i.work_item_id INTO locked_work FROM opc_items i JOIN opc_accounts ac ON ac.project_id=i.account_project_id
   WHERE i.work_item_id=target AND ac.actor_id=a AND ac.business_id=b FOR NO KEY UPDATE OF i;
 END IF;
 IF locked_work IS NOT NULL AND EXISTS(SELECT FROM growth_work_origins o WHERE o.work_item_id=locked_work) THEN
  PERFORM growth_position_lock(a,b);
 END IF;
 done:=growth_begin(a,p,'decide_review');
 IF done IS NOT NULL THEN RETURN done; END IF;
 IF accepted IS NULL OR accepted<>(target IS NOT NULL) OR (NOT accepted AND p->>'lessonId' IS NOT NULL)
  THEN PERFORM growth_refuse('GROWTH_INPUT_INVALID'); END IF;
 SELECT * INTO g FROM growth_publications WHERE id=(p->>'publicationId')::uuid AND business_id=b FOR UPDATE;
 -- Legacy first-loop simulations can still seed a rehearsal. New snapshots cannot seed evidence.
 IF g.id IS NULL OR g.simulation_batch IS NOT NULL THEN PERFORM growth_refuse('GROWTH_NOT_FOUND'); END IF;
 IF g.state<>'published' THEN PERFORM growth_refuse('GROWTH_NOT_PUBLISHED'); END IF;
 -- The advice outlives the work, so it must not carry the work's title.
 IF EXISTS(SELECT 1 FROM (SELECT title FROM opc_item_edits WHERE work_item_id=g.work_item_id UNION SELECT work_title FROM artifact_projects
  WHERE id=g.work_item_id
   UNION SELECT title FROM growth_platform_versions WHERE work_item_id=g.work_item_id
   UNION SELECT title FROM opc_content_versions WHERE work_item_id=g.work_item_id
   UNION SELECT original_title FROM growth_work_origins WHERE work_item_id=g.work_item_id
   UNION SELECT title FROM growth_plan_slots WHERE work_item_id=g.work_item_id) x WHERE char_length(title)>=4 AND position(title IN p->>'change')>0) THEN
  PERFORM growth_refuse('GROWTH_TEXT_NAMES_WORK'); END IF;
 IF accepted THEN
  IF p#>>'{target,kind}'='slot' THEN
   SELECT * INTO sl FROM growth_plan_slots WHERE id=target AND business_id=b FOR UPDATE;
   IF sl.id IS NULL THEN PERFORM growth_refuse('GROWTH_NOT_FOUND'); END IF;
   IF sl.state NOT IN ('open','taken') OR sl.work_item_id IS DISTINCT FROM locked_work
    OR sl.revision IS DISTINCT FROM (p#>>'{target,expectedRevision}')::int THEN PERFORM growth_refuse('GROWTH_VERSION_CONFLICT'); END IF;
   IF NOT EXISTS(SELECT FROM growth_work_origins WHERE work_item_id=sl.work_item_id) AND g.platform<>ALL(sl.platforms) THEN PERFORM growth_refuse('GROWTH_PLATFORM_MISMATCH'); END IF;
   w:=sl.work_item_id;
   IF w IS NOT NULL THEN
    PERFORM growth_copy_access(a,b,w);
    SELECT id INTO body_id FROM opc_content_versions WHERE actor_id=a AND work_item_id=w
     AND kind=CASE WHEN opc_item_content_type(w)='video' THEN 'script' ELSE 'brief' END ORDER BY version DESC LIMIT 1;
    SELECT id INTO copy_id FROM opc_content_versions WHERE actor_id=a AND work_item_id=w AND kind='copy' ORDER BY version DESC LIMIT 1;
   END IF;
   -- Null is a snapshot of a missing version; omitting either field is not a snapshot.
   IF NOT EXISTS(SELECT FROM growth_work_origins WHERE work_item_id=w) AND (NOT ((p->'target') ?& ARRAY['contentVersionId','copyVersionId'])
    OR body_id IS DISTINCT FROM (p#>>'{target,contentVersionId}')::uuid
    OR copy_id IS DISTINCT FROM (p#>>'{target,copyVersionId}')::uuid) THEN PERFORM growth_refuse('GROWTH_VERSION_CONFLICT'); END IF;
  ELSE
   w:=growth_work(a,b,target);
   SELECT * INTO sl FROM growth_plan_slots WHERE work_item_id=w FOR UPDATE;
  END IF;
  IF EXISTS(SELECT FROM growth_work_origins o WHERE o.work_item_id=w) THEN
   IF locked_work IS DISTINCT FROM w THEN PERFORM growth_refuse('GROWTH_VERSION_CONFLICT'); END IF;
   PERFORM growth_review_target(a,b,w,g.platform,p#>'{target,proof}');
  END IF;
  IF w=g.work_item_id THEN PERFORM growth_refuse('GROWTH_INPUT_INVALID'); END IF;
  -- Advice can only be carried out by something that is not out yet.
  IF NOT EXISTS(SELECT FROM growth_work_origins WHERE work_item_id=w) AND EXISTS(SELECT 1 FROM growth_publications WHERE work_item_id=w AND platform=g.platform AND state IN ('published','unknown','pending'))
   THEN PERFORM growth_refuse('GROWTH_TARGET_PUBLISHED'); END IF;
  IF EXISTS(SELECT 1 FROM growth_tries WHERE state='accepted' AND (target_slot_id=sl.id OR target_work_item_id=w
    OR (publication_id=g.id AND variable=p->>'variable'))) THEN PERFORM growth_refuse('GROWTH_TARGET_TAKEN'); END IF;
  l:=(p->>'lessonId')::uuid;
  IF l IS NULL THEN
   INSERT INTO growth_lessons(id,actor_id,business_id,platform,statement,origin) VALUES(gen_random_uuid(),a,b,g.platform,p->>'change',
    'review') RETURNING id INTO l;
  ELSE
   SELECT statement INTO said FROM growth_lessons WHERE id=l AND business_id=b AND (platform IS NULL OR platform=g.platform);
   IF NOT FOUND THEN PERFORM growth_refuse('GROWTH_NOT_FOUND'); END IF;
   -- A lesson is only tested again by the very same change; anything else is another lesson.
   IF said IS DISTINCT FROM p->>'change' OR EXISTS(SELECT 1 FROM growth_tries WHERE lesson_id=l AND variable IS DISTINCT FROM p->>'variable') THEN
    PERFORM growth_refuse('GROWTH_LESSON_DIFFERS'); END IF;
  END IF;
 END IF;
 INSERT INTO growth_tries(actor_id,business_id,platform,publication_id,variable,change,metric,basis,state,target_slot_id,target_work_item_id,lesson_id)
 VALUES(a,b,g.platform,g.id,p->>'variable',p->>'change',p->>'metric',p->'basis',p->>'decision',sl.id,w,l) RETURNING * INTO t;
 RETURN growth_done(a,p,'decide_review',jsonb_build_object('tryId',t.id,'revision',t.revision,'lessonId',l,'targetSlotId',sl.id,'targetWorkItemId',w));
END $function$;

CREATE OR REPLACE FUNCTION public.growth_target_receipt(a uuid,b uuid,pid uuid)
 RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE s growth_target_snapshots; g growth_publications; v growth_platform_versions;
BEGIN
 SELECT * INTO s FROM growth_target_snapshots WHERE actor_id=a AND business_id=b AND publication_id=pid;
 IF NOT FOUND OR NOT publish_monitor_actor_open(a)
  OR NOT EXISTS(SELECT FROM opc_businesses WHERE id=b AND actor_id=a AND archived_at IS NULL AND erased_at IS NULL)
 THEN PERFORM growth_refuse('GROWTH_NOT_FOUND'); END IF;
 SELECT * INTO STRICT g FROM growth_publications WHERE id=pid;
 SELECT * INTO STRICT v FROM growth_platform_versions WHERE id=s.platform_version_id;
 RETURN jsonb_build_object('publicationId',pid,'snapshotId',s.id,'revision',g.revision,'simulated',true,
  'platform',s.platform,'accountId',s.account_project_id,'workItemId',s.work_item_id,'targetId',s.target_id,
  'batch',s.batch,'versionId',v.id,'form',v.form,'kind',s.kind,'state',g.state,
  'confirmedAt',s.confirmed_at,'scheduledAt',s.scheduled_at,'localTime',s.local_time,'zone',s.zone,
  'cancelRequestedAt',g.cancel_requested_at,'resolvedAt',g.outcome_at,
  'lockReason',CASE WHEN g.state='published' THEN 'published' WHEN g.state IN ('unknown','pending')
   THEN CASE WHEN g.cancel_requested_at IS NOT NULL THEN 'cancelling' ELSE g.state END END)
  || CASE WHEN growth_platform_allowed(a,v.id) IS TRUE THEN jsonb_build_object(
   'bindingId',v.binding_id,'brandId',v.brand_version_id,'body',v.body,'title',v.title,'description',v.description,
   'assets',v.assets,'sharedBodyId',v.shared_body_id,'sharedCopyId',v.shared_copy_id)
  ELSE jsonb_build_object('contentUnavailable',true) END;
END $$;

CREATE OR REPLACE FUNCTION public.growth_confirm_target(a uuid,p jsonb)
 RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE b uuid:=(p->>'businessId')::uuid; w uuid:=(p->>'workItemId')::uuid; t growth_work_targets; v growth_platform_versions;
 done jsonb; pid uuid; at_time timestamptz; zone_name text; local_at timestamp; action text:=p->>'kind';
BEGIN
 IF p-ARRAY['workItemId','businessId','requestId','manifestRevision','targetId','targetRevision','selectedId','batch','kind','schedule']<>'{}'
  OR action IS NULL OR action NOT IN ('schedule','submit') OR (action='schedule')<>(p?'schedule')
 THEN PERFORM growth_refuse('GROWTH_INPUT_INVALID'); END IF;
 done:=growth_work_begin(a,p,'confirm_target');
 IF done IS NOT NULL THEN
  PERFORM growth_target_receipt(a,b,(done->>'publicationId')::uuid);
  RETURN done;
 END IF;
 SELECT * INTO t FROM growth_work_targets WHERE actor_id=a AND business_id=b AND work_item_id=w AND id=(p->>'targetId')::uuid AND active FOR UPDATE;
 IF NOT FOUND THEN PERFORM growth_refuse('GROWTH_NOT_FOUND'); END IF;
 IF t.revision IS DISTINCT FROM (p->>'targetRevision')::int OR t.batch IS DISTINCT FROM (p->>'batch')::int
  OR t.selected_id IS NULL OR t.selected_id IS DISTINCT FROM (p->>'selectedId')::uuid
  OR NOT growth_position_valid(a,b,t.account_project_id,t.binding_id)
 THEN PERFORM growth_refuse('GROWTH_VERSION_CONFLICT'); END IF;
 IF growth_target_locked(w,t.platform) THEN PERFORM growth_refuse('GROWTH_TARGET_PUBLISHED'); END IF;
 SELECT * INTO STRICT v FROM growth_platform_versions WHERE id=t.selected_id AND target_id=t.id;
 IF v.status<>'final' OR cardinality(growth_review_fields(v))>0 OR v.binding_id<>t.binding_id OR v.form<>t.form OR growth_platform_allowed(a,v.id) IS NOT TRUE
  THEN PERFORM growth_refuse('GROWTH_VERSION_CONFLICT'); END IF;
 PERFORM growth_require_media(t,v.assets);
 IF action='schedule' THEN
  zone_name:=p#>>'{schedule,zone}';
  IF jsonb_typeof(p->'schedule') IS DISTINCT FROM 'object' OR (p->'schedule')-ARRAY['zone','local','utc']<>'{}'
   OR coalesce(p#>>'{schedule,utc}','')!~'^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:00Z$'
   OR coalesce(p#>>'{schedule,local}','')!~'^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}$'
   OR NOT EXISTS(SELECT FROM pg_timezone_names WHERE name=zone_name) THEN PERFORM growth_refuse('GROWTH_INPUT_INVALID'); END IF;
  BEGIN
   local_at:=(p#>>'{schedule,local}')::timestamp;
   at_time:=(p#>>'{schedule,utc}')::timestamptz;
  EXCEPTION WHEN datetime_field_overflow OR invalid_datetime_format THEN
   PERFORM growth_refuse('GROWTH_INPUT_INVALID');
  END;
  IF at_time<=clock_timestamp() OR at_time AT TIME ZONE zone_name<>local_at THEN PERFORM growth_refuse('GROWTH_INPUT_INVALID'); END IF;
 END IF;
 INSERT INTO growth_publications(actor_id,business_id,work_item_id,platform,content_version_id,copy_version_id,source,
  simulated,auto_match,state,simulation_batch)
 VALUES(a,b,w,t.platform,v.shared_body_id,v.shared_copy_id,'manual',true,false,'pending',t.batch) RETURNING id INTO pid;
 INSERT INTO growth_target_snapshots(actor_id,business_id,work_item_id,account_project_id,platform,target_id,platform_version_id,
  target_revision,manifest_revision,batch,publication_id,request_id,kind,local_time,zone,scheduled_at)
 VALUES(a,b,w,t.account_project_id,t.platform,t.id,v.id,t.revision,(p->>'manifestRevision')::int,t.batch,pid,
  (p->>'requestId')::uuid,action,local_at,zone_name,at_time);
 UPDATE growth_work_targets SET revision=revision+1 WHERE id=t.id;
 RETURN growth_work_finish(a,p,'confirm_target',jsonb_build_object('publicationId',pid),ARRAY[t.account_project_id,v.id,v.brand_version_id,pid]);
END $$;

CREATE OR REPLACE FUNCTION public.growth_resolve_target(a uuid,p jsonb)
 RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE b uuid:=(p->>'businessId')::uuid; w uuid:=(p->>'workItemId')::uuid; pid uuid:=(p->>'publicationId')::uuid;
 s growth_target_snapshots; g growth_publications; event text:=p->>'event'; done jsonb; stamp timestamptz;
BEGIN
 IF p-ARRAY['workItemId','businessId','requestId','publicationId','revision','event']<>'{}'
  OR event IS NULL OR event NOT IN ('cancel','unknown','cancelled','published','failed')
 THEN PERFORM growth_refuse('GROWTH_INPUT_INVALID'); END IF;
 PERFORM 1 FROM opc_items i JOIN growth_work_origins o USING(work_item_id)
  WHERE o.actor_id=a AND o.business_id=b AND o.work_item_id=w FOR NO KEY UPDATE OF i;
 IF NOT FOUND THEN PERFORM growth_refuse('GROWTH_NOT_FOUND'); END IF;
 PERFORM growth_position_lock(a,b);
 done:=growth_begin(a,p,'resolve_target');

 SELECT * INTO s FROM growth_target_snapshots WHERE actor_id=a AND business_id=b AND work_item_id=w AND publication_id=pid;
 IF NOT FOUND THEN PERFORM growth_refuse('GROWTH_NOT_FOUND'); END IF;
 IF done IS NOT NULL THEN RETURN done; END IF;
 PERFORM 1 FROM growth_work_targets WHERE id=s.target_id AND batch=s.batch FOR UPDATE;
 IF NOT FOUND THEN PERFORM growth_refuse('GROWTH_VERSION_CONFLICT'); END IF;
 SELECT * INTO STRICT g FROM growth_publications WHERE id=pid AND simulated FOR UPDATE;
 IF g.revision IS DISTINCT FROM (p->>'revision')::int OR g.state NOT IN ('pending','unknown')
  OR (event='unknown' AND g.state='unknown') OR (event='cancel' AND g.cancel_requested_at IS NOT NULL)
  OR (event='cancelled' AND g.cancel_requested_at IS NULL)
 THEN PERFORM growth_refuse('GROWTH_VERSION_CONFLICT'); END IF;
 stamp:=clock_timestamp();
 IF event='cancel' THEN
  UPDATE growth_publications SET cancel_requested_at=stamp,revision=revision+1,updated_at=stamp WHERE id=pid;
 ELSE
  UPDATE growth_publications SET state=event,revision=revision+1,updated_at=stamp,
   outcome_id=CASE WHEN event<>'unknown' THEN (p->>'requestId')::uuid END,
   outcome_at=CASE WHEN event<>'unknown' THEN stamp END,published_at=CASE WHEN event='published' THEN stamp END WHERE id=pid;
 END IF;
 UPDATE growth_work_targets SET revision=revision+1,batch=batch+CASE WHEN event IN ('cancelled','failed') THEN 1 ELSE 0 END
  WHERE id=s.target_id;
 RETURN growth_work_finish(a,p,'resolve_target',jsonb_build_object('publicationId',pid,'revision',g.revision+1),
  ARRAY[s.account_project_id,s.platform_version_id,pid]);
END $$;

CREATE OR REPLACE FUNCTION public.growth_attach_post(a uuid, p jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE done jsonb:=growth_begin(a,p,'attach_post'); b uuid:=(p->>'businessId')::uuid; g growth_publications; s social_posts; c social_connections;
 other uuid; why text:=nullif(btrim(p->>'reason'),'');
BEGIN
 IF done IS NOT NULL THEN RETURN done; END IF;
 IF p->>'postId' IS NOT NULL THEN
  SELECT * INTO s FROM social_posts WHERE id=(p->>'postId')::uuid AND actor_id=a FOR UPDATE;
  SELECT * INTO c FROM social_connections WHERE id=s.connection_id AND actor_id=a AND business_id=b AND role='own';
 END IF;
 SELECT * INTO g FROM growth_publications WHERE id=(p->>'publicationId')::uuid AND business_id=b FOR UPDATE;
 IF g.simulated OR g.id IS NULL OR (p->>'postId' IS NOT NULL AND (s.id IS NULL OR c.id IS NULL)) THEN PERFORM growth_refuse('GROWTH_NOT_FOUND'); END IF;
 IF g.revision IS DISTINCT FROM (p->>'expectedRevision')::int THEN PERFORM growth_refuse('GROWTH_VERSION_CONFLICT'); END IF;
 IF g.post_id IS NOT NULL AND g.post_id IS DISTINCT FROM s.id AND why IS NULL THEN PERFORM growth_refuse('GROWTH_REASON_REQUIRED'); END IF;
 IF s.id IS NULL THEN
  UPDATE growth_publications SET post_id=NULL,auto_match=false,post_reason=why,revision=revision+1,updated_at=clock_timestamp()
  WHERE id=g.id RETURNING * INTO g;
 ELSIF g.post_id IS DISTINCT FROM s.id THEN
  IF s.work_erased THEN PERFORM growth_refuse('GROWTH_POST_DELETED'); END IF;
  -- The same connected account; a new connection of the same platform only when the old one is gone.
  IF c.platform<>g.platform OR (c.id<>g.connection_id AND EXISTS(SELECT 1 FROM social_connections WHERE id=g.connection_id AND status<>'deleting')) THEN
   PERFORM growth_refuse('GROWTH_PLATFORM_MISMATCH'); END IF;
  IF g.state NOT IN ('published','unknown') THEN PERFORM growth_refuse('GROWTH_NOT_PUBLISHED'); END IF;
  SELECT id INTO other FROM growth_publications WHERE post_id=s.id FOR UPDATE;
  IF (other IS NOT NULL OR s.work_item_id<>g.work_item_id) AND why IS NULL THEN PERFORM growth_refuse('GROWTH_POST_TAKEN'); END IF;
  UPDATE growth_publications SET post_id=NULL,auto_match=false,post_reason=why,revision=revision+1,updated_at=clock_timestamp() WHERE id=other;
  IF s.work_item_id<>g.work_item_id THEN UPDATE social_posts SET work_item_id=NULL,updated_at=clock_timestamp() WHERE id=s.id; END IF;
  UPDATE growth_publications SET post_id=s.id,connection_id=c.id,state='published',published_at=coalesce(published_at,s.posted_at,clock_timestamp()),
   post_reason=why,revision=revision+1,updated_at=clock_timestamp() WHERE id=g.id RETURNING * INTO g;
 END IF;
 RETURN growth_done(a,p,'attach_post',jsonb_build_object('publicationId',g.id,'revision',g.revision,'postId',g.post_id,'movedFrom',other));
END $function$;

CREATE OR REPLACE FUNCTION public.growth_record_publication(a uuid, p jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE done jsonb:=growth_begin(a,p,'record_publication'); b uuid:=(p->>'businessId')::uuid; j social_publish_jobs; c social_connections; w uuid;
 content uuid:=(p->>'contentVersionId')::uuid; at timestamptz:=(p->>'publishedAt')::timestamptz; ids uuid[]; one uuid;
BEGIN
 IF done IS NOT NULL THEN RETURN done; END IF;
 IF p->>'source'='job' THEN
  SELECT * INTO j FROM social_publish_jobs WHERE id=(p->>'jobId')::uuid AND actor_id=a AND business_id=b;
  IF j.id IS NULL THEN PERFORM growth_refuse('GROWTH_NOT_FOUND'); END IF;
  -- A job that sent something other than a work has no place in the loop.
  IF j.work_item_id IS NULL THEN PERFORM growth_refuse('GROWTH_INPUT_INVALID'); END IF;
  w:=growth_work(a,b,j.work_item_id);
 ELSIF p->>'source'='manual' THEN w:=growth_work(a,b,(p->>'workItemId')::uuid);
 ELSE PERFORM growth_refuse('GROWTH_INPUT_INVALID'); END IF;
 IF content IS NOT NULL AND NOT EXISTS(SELECT 1 FROM opc_content_versions WHERE id=content AND actor_id=a AND work_item_id=w AND erased_at IS NULL) THEN
  PERFORM growth_refuse('GROWTH_NOT_FOUND'); END IF;
 IF j.id IS NOT NULL THEN
  SELECT * INTO j FROM social_publish_jobs WHERE id=j.id FOR UPDATE;
  INSERT INTO growth_publications(actor_id,business_id,work_item_id,platform,connection_id,job_id,content_version_id,source,state)
  SELECT a,b,w,t->>'platform',(SELECT id FROM social_connections WHERE id=(t->>'connectionId')::uuid),j.id,content,'job','pending'
  FROM jsonb_array_elements(j.targets) t WHERE t->>'platform' IN ('instagram','tiktok','youtube','x')
  ON CONFLICT(job_id,platform) DO UPDATE SET content_version_id=coalesce(growth_publications.content_version_id,EXCLUDED.content_version_id);
  PERFORM growth_sync_job(j);
  ids:=ARRAY(SELECT id FROM growth_publications WHERE job_id=j.id ORDER BY platform);
  IF cardinality(ids)=0 THEN PERFORM growth_refuse('GROWTH_PLATFORM_MISMATCH'); END IF;
 ELSE
  SELECT * INTO c FROM social_connections WHERE id=(p->>'connectionId')::uuid AND actor_id=a AND business_id=b AND role='own'
   AND status IN ('connected','reauth_required','quarantined') FOR SHARE;
  IF c.id IS NULL THEN PERFORM growth_refuse('GROWTH_NOT_FOUND'); END IF;
  IF c.platform NOT IN ('instagram','tiktok','youtube','x') THEN PERFORM growth_refuse('GROWTH_PLATFORM_MISMATCH'); END IF;
  IF at IS NULL OR at>clock_timestamp()+interval '5 minutes' OR at<'2005-01-01' THEN PERFORM growth_refuse('GROWTH_INPUT_INVALID'); END IF;
  -- The same link, or without one the same moment, is the same publication however often it is said.
  SELECT id INTO one FROM growth_publications WHERE work_item_id=w AND NOT simulated AND platform=c.platform
   AND CASE WHEN p->>'url' IS NULL THEN published_at=at ELSE url=p->>'url' END ORDER BY created_at LIMIT 1;
  IF one IS NULL THEN
   IF p->>'url' IS NOT NULL AND growth_post_marked(a,c.platform,NULL,NULL,p->>'url') THEN PERFORM growth_refuse('GROWTH_POST_DELETED'); END IF;
   IF EXISTS(SELECT 1 FROM growth_publications WHERE business_id=b AND platform=c.platform AND url=p->>'url')
    THEN PERFORM growth_refuse('GROWTH_POST_TAKEN'); END IF;
   INSERT INTO growth_publications(actor_id,business_id,work_item_id,platform,connection_id,content_version_id,source,state,published_at,url)
   VALUES(a,b,w,c.platform,c.id,content,'manual','published',at,p->>'url') RETURNING id INTO one;
   PERFORM growth_match(one);
  END IF;
  ids:=ARRAY[one];
 END IF;
 RETURN growth_done(a,p,'record_publication',jsonb_build_object('publications',(SELECT jsonb_agg(jsonb_build_object('id',id,'platform',platform,
  'revision',revision,'state',state) ORDER BY platform) FROM growth_publications WHERE id=ANY(ids))));
END $function$;

CREATE OR REPLACE FUNCTION public.growth_match(p_publication uuid)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE g growth_publications; publish_id text; found_ids uuid[]; s social_posts;
BEGIN
 SELECT * INTO g FROM growth_publications WHERE id=p_publication;
 -- Legacy simulated jobs must match their own synthetic results to exclude them from metrics.
 IF g.id IS NULL OR (g.simulated AND g.job_id IS NULL) OR g.post_id IS NOT NULL OR NOT g.auto_match OR g.state NOT IN ('published','unknown') THEN RETURN; END IF;
 SELECT provider_post_id INTO publish_id FROM social_publish_jobs WHERE id=g.job_id;
 WITH mine AS (
  SELECT p.id,p.provider_publish_id=publish_id AS by_id,p.source='manual' AS typed FROM social_posts p JOIN social_connections c ON c.id=p.connection_id
  WHERE p.actor_id=g.actor_id AND c.business_id=g.business_id AND c.role='own' AND c.platform=g.platform AND NOT p.work_erased
   AND (c.id=g.connection_id OR NOT EXISTS(SELECT 1 FROM social_connections o WHERE o.id=g.connection_id AND o.status<>'deleting'))
   AND (p.work_item_id IS NULL OR p.work_item_id=g.work_item_id) AND (p.provider_publish_id=publish_id OR p.post_url=g.url)
   AND NOT EXISTS(SELECT 1 FROM growth_publications x WHERE x.post_id=p.id)
 ), ranked AS (SELECT id,rank() OVER (ORDER BY coalesce(by_id,false) DESC,typed) AS r FROM mine)
 SELECT array_agg(id) INTO found_ids FROM ranked WHERE r=1;
 IF cardinality(found_ids) IS DISTINCT FROM 1 THEN RETURN; END IF;
 -- The post is taken before the publication, as in the refresh; a post being deleted right now is simply not matched.
 SELECT * INTO s FROM social_posts WHERE id=found_ids[1] FOR KEY SHARE SKIP LOCKED;
 IF s.id IS NULL THEN RETURN; END IF;
 UPDATE growth_publications SET post_id=s.id,connection_id=s.connection_id,state='published',url=coalesce(url,CASE WHEN s.post_url ~ '^https://'
  THEN s.post_url END),
  published_at=coalesce(published_at,s.posted_at,clock_timestamp()),revision=revision+1,updated_at=clock_timestamp()
 WHERE id=g.id AND post_id IS NULL AND auto_match AND NOT EXISTS(SELECT 1 FROM growth_publications x WHERE x.post_id=s.id);
END $function$;

CREATE OR REPLACE FUNCTION public.growth_simulation_receipt(a uuid, b uuid, p_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE pub growth_publications; receipt jsonb;
BEGIN
 IF NOT publish_monitor_actor_open(a) THEN RAISE EXCEPTION 'PUBLISH_MONITOR_ACCOUNT_CLOSED' USING ERRCODE='42501'; END IF;
 IF EXISTS(SELECT FROM growth_target_snapshots ss WHERE ss.publication_id=p_id AND ss.actor_id=a AND ss.business_id=b) THEN
  RETURN growth_target_receipt(a,b,p_id);
 END IF;
 SELECT * INTO pub FROM growth_publications
  WHERE id=p_id AND actor_id=a AND business_id=b AND simulated AND state='published';
 IF NOT FOUND THEN PERFORM growth_refuse('GROWTH_NOT_FOUND'); END IF;
 PERFORM 1 FROM opc_items i JOIN artifact_projects ap ON ap.id=i.work_item_id AND ap.actor_id=a
  JOIN opc_accounts ac ON ac.project_id=i.account_project_id AND ac.actor_id=a AND ac.business_id=b
  JOIN opc_businesses biz ON biz.id=b AND biz.actor_id=a
  WHERE i.work_item_id=pub.work_item_id AND biz.archived_at IS NULL AND ac.erased_at IS NULL
   AND ap.content_deleted_at IS NULL AND ap.erased_at IS NULL AND i.erased_at IS NULL AND opc_source_allowed(a,i.source_version_id)
   AND NOT EXISTS(SELECT 1 FROM opc_work_ui ui WHERE ui.actor_id=a AND ui.work_item_id=i.work_item_id AND ui.deleted);
 IF NOT FOUND THEN PERFORM growth_refuse('GROWTH_NOT_FOUND'); END IF;
 SELECT jsonb_build_object('contentVersion',body.version,'copyVersion',cp.version) INTO receipt
  FROM opc_content_versions body JOIN opc_content_versions cp ON cp.work_item_id=body.work_item_id
  WHERE body.id=pub.content_version_id AND cp.id=pub.copy_version_id AND body.work_item_id=pub.work_item_id
   AND body.actor_id=a AND cp.actor_id=a AND body.kind IN ('script','brief') AND cp.kind='copy'
   AND opc_content_allowed(a,body.id) AND opc_content_allowed(a,cp.id);
 IF NOT FOUND THEN PERFORM growth_refuse('GROWTH_NOT_FOUND'); END IF;
 RETURN receipt;
END $function$;

CREATE OR REPLACE FUNCTION public.growth_fork_published(w uuid,tid uuid,selected uuid)
 RETURNS boolean LANGUAGE sql STABLE SET search_path=public,pg_temp AS $$
 SELECT EXISTS(SELECT FROM growth_target_snapshots s JOIN growth_publications g ON g.id=s.publication_id
   WHERE s.target_id=tid AND s.platform_version_id=selected AND s.work_item_id=w AND g.state='published'
    AND NOT EXISTS(SELECT FROM growth_publications p WHERE p.work_item_id=w AND p.platform=g.platform
     AND (p.state IN ('pending','unknown') OR (p.state='published' AND p.simulation_batch IS NULL)))
    AND NOT EXISTS(SELECT FROM social_posts p JOIN social_connections c ON c.id=p.connection_id
     WHERE p.work_item_id=w AND c.platform=g.platform)
    AND NOT EXISTS(SELECT FROM social_publish_jobs j WHERE j.work_item_id=w AND j.state NOT IN ('released','failed')))
$$;

-- Cascades can also start at the brand binding, without deleting the work or the account.
CREATE OR REPLACE FUNCTION public.growth_cleanup_target()
 RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
BEGIN
 IF TG_TABLE_NAME='growth_target_snapshots' THEN
  DELETE FROM growth_publications WHERE id=OLD.publication_id AND actor_id=OLD.actor_id
   AND work_item_id=OLD.work_item_id AND simulated AND simulation_batch=OLD.batch;
 ELSE
  UPDATE growth_tries SET state='withdrawn',revision=revision+1,updated_at=clock_timestamp()
   WHERE actor_id=OLD.actor_id AND business_id=OLD.business_id AND target_work_item_id=OLD.work_item_id
    AND platform=OLD.platform AND state='accepted';
 END IF;
 RETURN NULL;
END $$;
REVOKE ALL ON FUNCTION public.growth_cleanup_target FROM PUBLIC,anon,authenticated,service_role;
CREATE OR REPLACE TRIGGER growth_cleanup_attempt AFTER DELETE ON public.growth_target_snapshots
 FOR EACH ROW EXECUTE FUNCTION public.growth_cleanup_target();
CREATE OR REPLACE TRIGGER growth_cleanup_trial AFTER DELETE ON public.growth_work_targets
 FOR EACH ROW EXECUTE FUNCTION public.growth_cleanup_target();

CREATE OR REPLACE FUNCTION public.growth_position_erasure(a uuid, projects uuid[], versions uuid[])
 RETURNS void
 LANGUAGE plpgsql
 SET search_path TO 'public', 'pg_temp'
AS $function$
BEGIN
 -- Simulations have no external job. A deleted secondary account must not leave an orphaned pending lock.
 DELETE FROM growth_publications g USING growth_target_snapshots s
  WHERE g.actor_id=a AND g.simulated AND g.id=s.publication_id AND s.actor_id=a AND
   (s.account_project_id=ANY(projects) OR s.work_item_id=ANY(projects));
 DELETE FROM growth_work_origins WHERE actor_id=a AND work_item_id=ANY(projects);
 UPDATE growth_account_profile_versions SET bio='',sources=sources-'bio'||
  jsonb_build_object('bio',jsonb_build_object('kind','inherited','ref',account_project_id,'at',created_at))
 WHERE actor_id=a AND sources#>>'{bio,kind}'='simulated' AND (sources#>>'{bio,ref}')::uuid=ANY(versions);
 UPDATE growth_requests SET deleted=true,business_id=NULL,command=NULL,input_hash=NULL,result=NULL,object_ids='{}',created_at=NULL
 WHERE actor_id=a AND durable AND NOT deleted AND object_ids && (projects||versions);
END $function$;

CREATE OR REPLACE FUNCTION public.growth_share_preview(a uuid,p jsonb)
 RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE w uuid:=(p->>'workItemId')::uuid; b uuid:=(p->>'businessId')::uuid; t growth_work_targets; o growth_work_origins;
 pv growth_platform_versions; body opc_content_versions; cp opc_content_versions; base jsonb; fields text[]; kind_name text;
BEGIN
 IF jsonb_typeof(p) IS DISTINCT FROM 'object' OR p-ARRAY['businessId','workItemId','targetId']<>'{}'
  OR NOT (p?'targetId') THEN PERFORM growth_refuse('GROWTH_INPUT_INVALID'); END IF;
 SELECT oo.* INTO o FROM growth_work_origins oo JOIN opc_businesses ob ON ob.id=oo.business_id AND ob.actor_id=a
  WHERE oo.work_item_id=w AND oo.actor_id=a AND oo.business_id=b AND ob.archived_at IS NULL
   AND ob.current_source_version_id=coalesce(oo.working_brand_id,oo.brand_version_id);
 IF NOT FOUND OR NOT publish_monitor_actor_open(a) OR NOT EXISTS(SELECT FROM runtime_sessions s WHERE s.actor_id=a
   AND s.id=o.shared_session_id AND s.content_deleted_at IS NULL AND s.erased_at IS NULL AND bill2_scope_allowed(a,s.scope))
  THEN PERFORM growth_refuse('GROWTH_NOT_FOUND'); END IF;
 o.brand_version_id:=coalesce(o.working_brand_id,o.brand_version_id);
 kind_name:=CASE WHEN o.form='video' THEN 'script' ELSE 'brief' END;
 SELECT * INTO body FROM opc_content_versions WHERE actor_id=a AND work_item_id=w AND kind=kind_name ORDER BY version DESC LIMIT 1;
 SELECT * INTO cp FROM opc_content_versions WHERE actor_id=a AND work_item_id=w AND kind='copy' ORDER BY version DESC LIMIT 1;
 -- Reserve the high-water marks without inheriting any revoked payload or source link.
 IF body.shared_brand_id IS DISTINCT FROM o.brand_version_id OR opc_content_allowed(a,body.id) IS NOT TRUE THEN body.id:=NULL; END IF;
 IF cp.shared_brand_id IS DISTINCT FROM o.brand_version_id OR opc_content_allowed(a,cp.id) IS NOT TRUE THEN cp.id:=NULL; END IF;
 IF p->>'targetId' IS NOT NULL THEN
  SELECT * INTO t FROM growth_work_targets WHERE actor_id=a AND business_id=b AND work_item_id=w AND active AND id=(p->>'targetId')::uuid;
  IF NOT FOUND OR t.selected_id IS NULL OR NOT growth_position_valid(a,b,t.account_project_id,t.binding_id)
   OR growth_platform_allowed(a,t.selected_id) IS NOT TRUE THEN PERFORM growth_refuse('GROWTH_NOT_FOUND'); END IF;
  SELECT * INTO STRICT pv FROM growth_platform_versions WHERE target_id=t.id AND id=t.selected_id;
  -- The current fixture path accepts only self-authored text or our fixed local template. No tools, attachments or upstream imports.
  IF pv.assets='[]' AND num_nonnulls(pv.shared_body_id,pv.shared_copy_id,pv.derived_id)=0 THEN
   fields:=ARRAY(SELECT k FROM unnest(ARRAY['title','description','body']) k WHERE
    (k=ANY(pv.manual) OR (k='body' AND pv.simulated)) AND (k<>'body' OR pv.form=o.form));
  END IF;
 END IF;
 base:=jsonb_build_object('workItemId',w,'businessId',b,'brandId',o.brand_version_id,'manifestRevision',o.revision,
  'sessionId',o.shared_session_id,'kind',kind_name,'bodyId',body.id,'bodyVersion',coalesce(body.version,0),'copyId',cp.id,'copyVersion',coalesce(cp.version,0),
  'targetId',t.id,'targetRevision',t.revision,'platformVersionId',pv.id,'eligible',coalesce(fields,'{}'::text[]),
  'excludedAssets',coalesce(jsonb_array_length(pv.assets),0),'needsRoot',o.form='video' AND body.id IS NULL);
 RETURN base||jsonb_build_object('previewHash',encode(sha256(convert_to(base::text,'UTF8')),'hex'));
END $$;

CREATE OR REPLACE FUNCTION public.growth_share_save(a uuid,p jsonb)
 RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE w uuid:=(p->>'workItemId')::uuid; b uuid:=(p->>'businessId')::uuid; req uuid:=(p->>'requestId')::uuid; pv growth_platform_versions;
 done jsonb; base jsonb; selected text[]; sid uuid; brand uuid; prev uuid; cp opc_content_versions; out_body uuid; out_copy uuid;
 config jsonb; opened jsonb; closed jsonb; tid bigint; work jsonb; topic text; ttl text; msg text; simulated boolean; r jsonb;
BEGIN
 IF p-ARRAY['businessId','workItemId','targetId','requestId','manifestRevision','previewHash','fields']<>'{}'
   OR jsonb_typeof(p->'fields') IS DISTINCT FROM 'array' OR jsonb_array_length(p->'fields') NOT BETWEEN 1 AND 3
   OR EXISTS(SELECT FROM jsonb_array_elements(p->'fields') f WHERE jsonb_typeof(f)<>'string')
   THEN PERFORM growth_refuse('GROWTH_INPUT_INVALID'); END IF;
 done:=growth_work_begin(a,p,'share_save');
 IF done IS NOT NULL THEN
  IF EXISTS(SELECT FROM jsonb_each_text(done) e WHERE e.value IS NOT NULL AND opc_content_allowed(a,e.value::uuid) IS NOT TRUE)
   THEN PERFORM growth_refuse('GROWTH_NOT_FOUND'); END IF;
  RETURN done;
 END IF;
 base:=growth_share_preview(a,p-ARRAY['requestId','manifestRevision','previewHash','fields']);
 IF base->>'previewHash' IS DISTINCT FROM p->>'previewHash' THEN PERFORM growth_refuse('GROWTH_VERSION_CONFLICT'); END IF;
 selected:=ARRAY(SELECT DISTINCT v FROM jsonb_array_elements_text(p->'fields') v ORDER BY v);
 IF cardinality(selected)<>jsonb_array_length(p->'fields') THEN PERFORM growth_refuse('GROWTH_INPUT_INVALID'); END IF;
 sid:=(base->>'sessionId')::uuid; brand:=(base->>'brandId')::uuid; prev:=(base->>'bodyId')::uuid;
 SELECT original_title INTO STRICT topic FROM growth_work_origins WHERE work_item_id=w;
 IF p->>'targetId' IS NULL THEN
  IF selected<>ARRAY['generate'] OR base->'needsRoot'<>'true' THEN PERFORM growth_refuse('GROWTH_INPUT_INVALID'); END IF;
  SELECT value::jsonb INTO config FROM system_settings WHERE key='core_path_v2';
  IF config->'enabled' IS DISTINCT FROM 'true'::jsonb OR jsonb_typeof(config->'stopLoss') IS DISTINCT FROM 'object'
   THEN PERFORM growth_refuse('GROWTH_OFF'); END IF;
  work:=opc_work_check(a,sid,true,NULL)->'work';
  opened:=turn_open(a,sid,gen_random_uuid(),'chat',jsonb_build_object('simulation','shared-script-v1','workItemId',w,
   'brandId',brand,'workMaterial',jsonb_build_object('revision',work->'materialRevision','hash',work->'materialHash'),
   'q',1,'uTurnUsd',0,'gCredits',0,'minCredits',0,'historyItems',0,'inputBytes',octet_length(topic),
   'limits',jsonb_build_object('model',1,'paidTools',0,'freeTools',0,'decisions',0),'stopLoss',config->'stopLoss'));
  tid:=(opened->>'turnId')::bigint;
  IF tid IS NULL OR opened->'replay' IS DISTINCT FROM 'false' OR opened->'reservedCredits' IS DISTINCT FROM '0'
   THEN PERFORM growth_refuse('GROWTH_UNAVAILABLE'); END IF;
  closed:=turn_close(a,tid,'completed',jsonb_build_array(jsonb_build_object('role','user','content','模拟共用脚本 · '||topic),
   jsonb_build_object('role','assistant','content','【模拟共用脚本】'||topic||E'\n从品牌视角举例。')),true);
  IF closed->'chargedCredits' IS DISTINCT FROM '0' OR closed->>'settlement' IS DISTINCT FROM 'done'
   THEN PERFORM growth_refuse('GROWTH_UNAVAILABLE'); END IF;
  PERFORM set_config('graylum.shared_save',req::text,true);
  r:=opc_content_from_turn(a,w,req,(base->>'bodyVersion')::bigint,'script','draft',tid,NULL);
  PERFORM set_config('graylum.shared_save','',true);
  out_body:=(r->>'id')::uuid;
 ELSE
  IF NOT ((base->'eligible')?&selected) THEN PERFORM growth_refuse('GROWTH_INPUT_INVALID'); END IF;
  SELECT * INTO STRICT pv FROM growth_platform_versions WHERE id=(base->>'platformVersionId')::uuid;
  IF 'body'=ANY(selected) THEN
   IF base->'needsRoot'='true' THEN PERFORM growth_refuse('GROWTH_SCRIPT_REQUIRED'); END IF;
   SELECT coalesce(title,left(topic,160)),shared_simulated INTO ttl,simulated FROM opc_content_versions WHERE id=prev;
   PERFORM set_config('graylum.shared_save',req::text,true);
   PERFORM set_config('graylum.approved_source',pv.id::text,true);
   r:=opc_content_manual_save(a,w,req,(base->>'bodyVersion')::bigint,prev,base->>'kind','draft',coalesce(ttl,left(topic,160)),pv.body);
   PERFORM set_config('graylum.shared_save','',true);
   PERFORM set_config('graylum.approved_source','',true);
   out_body:=(r->>'id')::uuid;
  END IF;
  IF selected && ARRAY['title','description'] THEN
   SELECT * INTO cp FROM opc_content_versions WHERE id=(base->>'copyId')::uuid;
   ttl:=CASE WHEN 'title'=ANY(selected) THEN pv.title ELSE cp.title END;
   msg:=CASE WHEN 'description'=ANY(selected) THEN pv.description ELSE coalesce(cp.body,'') END;
   IF ttl IS NULL AND msg='' THEN PERFORM growth_refuse('GROWTH_INPUT_INVALID'); END IF;
   INSERT INTO opc_content_versions(actor_id,work_item_id,kind,version,status,title,body,source_content_id,request_id,
    shared_brand_id,derived_platform_id,approved_fields,shared_simulated)
    VALUES(a,w,'copy',(base->>'copyVersion')::bigint+1,'draft',ttl,msg,cp.id,req,brand,pv.id,array_remove(selected,'body'),
     pv.simulated OR coalesce(cp.shared_simulated,false)) RETURNING id INTO out_copy;
  END IF;
 END IF;
 RETURN growth_work_finish(a,p,'share_save',jsonb_build_object('bodyId',out_body,'copyId',out_copy),
  array_remove(ARRAY[brand,pv.account_project_id,pv.id,out_body,out_copy,sid],NULL));
END $$;

CREATE OR REPLACE FUNCTION public.opc_content_from_turn(p_actor_id uuid, p_work_item_id uuid, p_request_id uuid, p_expected_version bigint, p_kind text, p_status text, p_turn_id bigint, p_source_content_id uuid DEFAULT NULL::uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE scoped growth_work_origins; approved growth_platform_versions; i opc_items;s runtime_sessions;t turns;c opc_content_versions;n bigint;source opc_content_versions;body text;frozen uuid;
  head turns;step turns;chain bigint[];k integer;
BEGIN
 SELECT * INTO scoped FROM growth_work_origins o WHERE o.actor_id=p_actor_id AND o.work_item_id=p_work_item_id;
 IF FOUND THEN
  IF p_request_id IS NULL OR current_setting('graylum.shared_save',true) IS DISTINCT FROM p_request_id::text
   OR p_kind IS DISTINCT FROM (CASE WHEN scoped.form='video' THEN 'script' ELSE 'brief' END)
   THEN RAISE EXCEPTION 'OPC_CONTENT_BINDING' USING ERRCODE='42501'; END IF;
  IF p_kind<>'script' OR NOT EXISTS(SELECT FROM turns tr WHERE tr.actor_id=p_actor_id
    AND tr.id=p_turn_id AND tr.session_id=scoped.shared_session_id AND tr.delivered AND tr.charged_credits=0
    AND tr.reserved_credits=0 AND tr.policy->>'brandId'=coalesce(scoped.working_brand_id,scoped.brand_version_id)::text AND tr.policy->>'simulation'='shared-script-v1')
    THEN RAISE EXCEPTION 'OPC_CONTENT_BINDING'; END IF;
 END IF;
 PERFORM opc_assert_business_writable(p_actor_id,jsonb_build_object('workItemId',p_work_item_id));
 IF EXISTS(SELECT 1 FROM opc_content_versions WHERE actor_id=p_actor_id AND request_id=p_request_id AND kind=p_kind AND erased_at IS NOT NULL) THEN RAISE EXCEPTION 'CONTENT_ERASED' USING ERRCODE='42501'; END IF;
 PERFORM bill2_actor(p_actor_id);
 SELECT wi.* INTO i FROM opc_items wi JOIN artifact_projects p ON p.id=wi.work_item_id WHERE wi.work_item_id=p_work_item_id AND p.actor_id=p_actor_id;
 -- The session first, then the turn (turn_open's order): a delete that marked this conversation is seen below, one that waits
 -- sees the version committed and cleans it (opc_work_result_turn).
 SELECT * INTO s FROM runtime_sessions WHERE actor_id=p_actor_id AND scope=jsonb_build_object('kind','work_item','projectId',i.account_project_id,'workItemId',i.work_item_id)||CASE WHEN scoped.work_item_id IS NULL THEN '{}'::jsonb ELSE jsonb_build_object('audience','shared') END
   AND (scoped.work_item_id IS NULL OR id=scoped.shared_session_id) FOR SHARE;
 SELECT * INTO t FROM turns WHERE actor_id=p_actor_id AND id=p_turn_id AND session_id=s.id FOR UPDATE;
 IF i.work_item_id IS NULL OR t.id IS NULL OR t.kind<>'chat' OR t.close_kind IS DISTINCT FROM 'completed'
   OR NOT opc_content_turn_available(p_actor_id,p_turn_id) THEN RAISE EXCEPTION 'OPC_CONTENT_DENIED';END IF;
 -- BILL-ACTUAL (Owner 12-08, option B): a reply cut where the balance ran out and the replies that continued it (policy.continueOf,
 -- each checked by turn_open: same conversation, only a cut reply, no later reply delivered) are one reply. Saved from any of them,
 -- the whole chain is saved: back to the first cut reply, then forward through each continuation delivered in this conversation,
 -- while the one before it was cut (a refused attempt in between delivered nothing and is skipped). Joined as written, as the
 -- model was given them (history.ts); the first reply's frozen sources stand for the chain. A turn outside a chain is itself alone.
 head:=t;
 FOR k IN 1..50 LOOP
  EXIT WHEN jsonb_typeof(head.policy->'continueOf') IS DISTINCT FROM 'number';
  SELECT * INTO step FROM turns WHERE actor_id=p_actor_id AND id=(head.policy->>'continueOf')::bigint AND session_id=s.id AND kind='chat'
   AND close_kind='completed' AND delivered AND failure_code='turn_balance_cut';
  EXIT WHEN step.id IS NULL;
  head:=step;
 END LOOP;
 chain:=ARRAY[head.id];step:=head;
 FOR k IN 1..50 LOOP
  EXIT WHEN step.failure_code IS DISTINCT FROM 'turn_balance_cut';
  SELECT * INTO step FROM turns WHERE actor_id=p_actor_id AND session_id=s.id AND kind='chat' AND policy->>'continueOf'=step.id::text
   AND close_kind='completed' AND delivered ORDER BY id LIMIT 1;
  EXIT WHEN step.id IS NULL;
  chain:=chain||step.id;
 END LOOP;
 SELECT string_agg(part,'' ORDER BY ord) INTO body FROM (
  SELECT x.ord,string_agg(m.content,E'\n\n' ORDER BY m.seq) part
  FROM unnest(chain) WITH ORDINALITY x(id,ord) JOIN session_messages m ON m.session_id=s.id AND m.turn_id=x.id AND m.role='assistant' AND m.visible
  GROUP BY x.ord) parts;
 IF p_kind NOT IN ('brief','script','storyboard','editing') OR p_status NOT IN ('draft','final') OR char_length(coalesce(body,'')) NOT BETWEEN 1 AND 20000 THEN RAISE EXCEPTION 'OPC_CONTENT_INVALID';END IF;
 -- A storyboard reads the script, editing the storyboard, as supplied to the turn that wrote it (policy.workSource; of a chain, its first).
 IF p_kind IN ('storyboard','editing') THEN
  frozen:=CASE WHEN head.policy#>>'{workSource,kind}'=CASE p_kind WHEN 'storyboard' THEN 'script' ELSE 'storyboard' END THEN (head.policy#>>'{workSource,contentId}')::uuid END;
  -- CONTENT-CONVERSATION-2 (0541): a topic-window turn was given its sources as a list (opc_work_check); the one of the kind this
  -- save needs is the frozen source. The single workSource of a turn that chose a derived method is read as before.
  frozen:=coalesce((SELECT (e->>'contentId')::uuid FROM jsonb_array_elements(CASE WHEN jsonb_typeof(head.policy->'workSources')='array' THEN head.policy->'workSources' ELSE '[]'::jsonb END) e
   WHERE e->>'kind'=CASE p_kind WHEN 'storyboard' THEN 'script' ELSE 'storyboard' END LIMIT 1),frozen);
  IF p_source_content_id IS NULL THEN p_source_content_id:=frozen;
  ELSIF p_source_content_id IS DISTINCT FROM frozen THEN RAISE EXCEPTION 'OPC_CONTENT_SOURCE';
  END IF;
  IF p_source_content_id IS NULL OR NOT opc_content_allowed(p_actor_id,p_source_content_id) THEN RAISE EXCEPTION 'OPC_CONTENT_SOURCE';END IF;
 END IF;
 SELECT * INTO c FROM opc_content_versions WHERE actor_id=p_actor_id AND request_id=p_request_id AND kind=p_kind;
 IF FOUND THEN
  IF c.work_item_id<>p_work_item_id OR c.turn_id IS DISTINCT FROM p_turn_id OR c.status<>p_status OR c.source_content_id IS DISTINCT FROM p_source_content_id OR c.version<>p_expected_version+1 THEN RAISE EXCEPTION 'OPC_REQUEST_CONFLICT';END IF;
 ELSE
  IF p_kind IN ('script','storyboard','editing') AND opc_item_content_type(p_work_item_id)<>'video' THEN RAISE EXCEPTION 'OPC_VIDEO_TYPE_REQUIRED';END IF;
  SELECT coalesce(max(version),0) INTO n FROM opc_content_versions WHERE work_item_id=p_work_item_id AND kind=p_kind;
  IF n<>p_expected_version THEN RAISE EXCEPTION 'OPC_VERSION_CONFLICT';END IF;
  IF p_source_content_id IS NOT NULL THEN SELECT * INTO source FROM opc_content_versions WHERE id=p_source_content_id AND work_item_id=p_work_item_id;IF source.id IS NULL THEN RAISE EXCEPTION 'OPC_CONTENT_SOURCE';END IF;END IF;
  INSERT INTO opc_content_versions(actor_id,work_item_id,kind,version,status,body,source_content_id,turn_actor_id,turn_id,request_id,shared_brand_id,shared_simulated)
   VALUES(p_actor_id,p_work_item_id,p_kind,n+1,p_status,body,p_source_content_id,p_actor_id,p_turn_id,p_request_id,coalesce(scoped.working_brand_id,scoped.brand_version_id),
     CASE WHEN scoped.work_item_id IS NOT NULL THEN true END) RETURNING * INTO c;
 END IF;
 RETURN jsonb_build_object('id',c.id,'kind',c.kind,'version',c.version,'status',c.status,'body',c.body);
END $function$;

CREATE OR REPLACE FUNCTION public.opc_content_manual_save(p_actor_id uuid, p_work_item_id uuid, p_request_id uuid, p_expected_version bigint, p_source_content_id uuid, p_kind text, p_status text, p_title text, p_body text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE scoped growth_work_origins; approved growth_platform_versions; i opc_items;s runtime_sessions;c opc_content_versions;previous opc_content_versions;
 n bigint;material_revision bigint;clean_title text:=trim(coalesce(p_title,''));
 clean_body text:=trim(coalesce(p_body,''));
BEGIN
 SELECT * INTO scoped FROM growth_work_origins o WHERE o.actor_id=p_actor_id AND o.work_item_id=p_work_item_id;
 IF FOUND THEN
  IF p_request_id IS NULL OR current_setting('graylum.shared_save',true) IS DISTINCT FROM p_request_id::text
   OR p_kind IS DISTINCT FROM (CASE WHEN scoped.form='video' THEN 'script' ELSE 'brief' END)
   THEN RAISE EXCEPTION 'OPC_CONTENT_BINDING' USING ERRCODE='42501'; END IF;
  SELECT * INTO approved FROM growth_platform_versions WHERE actor_id=p_actor_id AND work_item_id=p_work_item_id
   AND id=nullif(current_setting('graylum.approved_source',true),'')::uuid;
  IF current_setting('graylum.shared_authored',true) IS DISTINCT FROM p_request_id::text AND
   (NOT FOUND OR approved.body IS DISTINCT FROM clean_body OR approved.form<>scoped.form
    OR growth_platform_allowed(p_actor_id,approved.id) IS NOT TRUE) THEN RAISE EXCEPTION 'OPC_CONTENT_BINDING'; END IF;
 END IF;
 -- 0324 archived business guard
 IF true THEN PERFORM opc_assert_business_writable(p_actor_id,jsonb_build_object('workItemId',p_work_item_id)); END IF;

 -- D7 read boundary
 IF EXISTS(SELECT 1 FROM opc_content_versions WHERE actor_id=p_actor_id AND request_id=p_request_id AND kind=p_kind AND erased_at IS NOT NULL) THEN RAISE EXCEPTION 'CONTENT_ERASED' USING ERRCODE='42501'; END IF;
 PERFORM bill2_actor(p_actor_id);
 -- A manually revised script must descend from a saved script execution.
 IF p_kind IS NULL OR p_kind NOT IN ('brief','script') OR p_status IS NULL OR p_status NOT IN ('draft','final')
  OR char_length(clean_title) NOT BETWEEN 1 AND 160
  OR char_length(clean_body) NOT BETWEEN 1 AND 20000
  OR p_expected_version IS NULL OR p_expected_version<0 THEN RAISE EXCEPTION 'OPC_CONTENT_INVALID';END IF;
 -- Serialise the same request before reading its immutable result. The second
 -- lock serialises different edits on one work item without blocking other work.
 PERFORM pg_advisory_xact_lock(hashtextextended(p_actor_id::text||p_request_id::text,123));
 SELECT wi.* INTO i FROM opc_items wi JOIN artifact_projects p ON p.id=wi.work_item_id
  WHERE wi.work_item_id=p_work_item_id AND p.actor_id=p_actor_id
   AND opc_source_allowed(p_actor_id,wi.source_version_id) FOR NO KEY UPDATE OF wi;
 IF i.work_item_id IS NULL THEN RAISE EXCEPTION 'OPC_CONTENT_DENIED';END IF;
 IF (p_kind='brief' AND opc_item_content_type(p_work_item_id) NOT IN ('article','image_text'))
  OR (p_kind='script' AND opc_item_content_type(p_work_item_id)<>'video')
  THEN RAISE EXCEPTION 'OPC_CONTENT_INVALID';END IF;
 SELECT * INTO s FROM runtime_sessions WHERE actor_id=p_actor_id
  AND scope=jsonb_build_object('kind','work_item','projectId',i.account_project_id,'workItemId',i.work_item_id)||CASE WHEN scoped.work_item_id IS NULL THEN '{}'::jsonb ELSE jsonb_build_object('audience','shared') END;
 IF s.id IS NULL THEN RAISE EXCEPTION 'OPC_CONTENT_BINDING';END IF;
 SELECT * INTO c FROM opc_content_versions WHERE actor_id=p_actor_id
  AND request_id=p_request_id AND kind=p_kind;
 IF FOUND THEN
  IF c.work_item_id<>p_work_item_id OR c.version<>p_expected_version+1
   OR c.source_content_id IS DISTINCT FROM p_source_content_id
   OR c.status<>p_status OR c.title IS DISTINCT FROM clean_title
   OR c.body<>clean_body OR c.execution_id IS NOT NULL OR c.turn_id IS NOT NULL
   THEN RAISE EXCEPTION 'OPC_REQUEST_CONFLICT';END IF;
  IF NOT opc_content_allowed(p_actor_id,c.id) THEN RAISE EXCEPTION 'OPC_CONTENT_SOURCE';END IF;
 ELSE
  SELECT coalesce(max(version),0) INTO n FROM opc_content_versions
   WHERE work_item_id=p_work_item_id AND kind=p_kind;
  IF n<>p_expected_version THEN RAISE EXCEPTION 'OPC_VERSION_CONFLICT';END IF;
  IF n>0 AND NOT (scoped.work_item_id IS NOT NULL AND p_kind='brief' AND p_source_content_id IS NULL) THEN
   SELECT * INTO previous FROM opc_content_versions WHERE work_item_id=p_work_item_id
    AND kind=p_kind AND version=n;
   IF previous.id IS DISTINCT FROM p_source_content_id OR
    NOT opc_content_allowed(p_actor_id,previous.id) THEN
    RAISE EXCEPTION 'OPC_CONTENT_SOURCE';END IF;
  ELSIF p_source_content_id IS NOT NULL THEN RAISE EXCEPTION 'OPC_CONTENT_SOURCE';END IF;
  IF p_kind='script' THEN
   -- Manual video revisions are never a new root. Follow the immutable source
   -- chain to an admitted Runtime execution, including old revisions.
   IF p_source_content_id IS NULL OR NOT EXISTS(
    WITH RECURSIVE ancestry AS (
     SELECT id,source_content_id,execution_id,turn_id,ARRAY[id] visited FROM opc_content_versions
      WHERE id=p_source_content_id AND actor_id=p_actor_id AND work_item_id=p_work_item_id AND kind='script'
     UNION ALL
     SELECT parent.id,parent.source_content_id,parent.execution_id,parent.turn_id,ancestry.visited||parent.id
      FROM opc_content_versions parent JOIN ancestry ON parent.id=ancestry.source_content_id
      WHERE parent.actor_id=p_actor_id AND parent.work_item_id=p_work_item_id AND parent.kind='script' AND NOT parent.id=ANY(ancestry.visited)
    ) SELECT 1 FROM ancestry WHERE execution_id IS NOT NULL OR turn_id IS NOT NULL
   ) THEN RAISE EXCEPTION 'OPC_CONTENT_SOURCE';END IF;
  END IF;
  INSERT INTO opc_content_versions(actor_id,work_item_id,kind,version,status,title,body,
   source_content_id,execution_id,request_id,shared_brand_id,derived_platform_id,approved_fields,shared_simulated)
   VALUES(p_actor_id,p_work_item_id,p_kind,n+1,p_status,clean_title,clean_body,
    p_source_content_id,NULL,p_request_id,coalesce(scoped.working_brand_id,scoped.brand_version_id),approved.id,
     CASE WHEN approved.id IS NOT NULL THEN ARRAY['body'] END,
     CASE WHEN scoped.work_item_id IS NOT NULL THEN coalesce(approved.simulated,false) OR coalesce(previous.shared_simulated,false) END) RETURNING * INTO c;
  -- A1 saved bodies stay out of scope material; injection is per derived turn (A2).
 END IF;
 RETURN jsonb_build_object('id',c.id,'kind',c.kind,'version',c.version,
  'status',c.status,'title',c.title,'body',c.body);
END $function$;

CREATE OR REPLACE FUNCTION public.opc_content_allowed(p_actor_id uuid, p_content_id uuid)
 RETURNS boolean
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE current_id uuid:=p_content_id;seen uuid[]:='{}';c opc_content_versions;i opc_items;p artifact_projects;
BEGIN
 -- D7 read boundary
 IF EXISTS(SELECT 1 FROM opc_content_versions WHERE id=p_content_id AND actor_id=p_actor_id AND erased_at IS NOT NULL) THEN RETURN false; END IF;
 LOOP
  IF current_id IS NULL THEN RETURN true;END IF;
  IF current_id=ANY(seen) THEN RETURN false;END IF;
  SELECT * INTO c FROM opc_content_versions WHERE id=current_id AND actor_id=p_actor_id;
  IF NOT FOUND OR c.erased_at IS NOT NULL THEN RETURN false;END IF;
  IF c.shared_brand_id IS NOT NULL AND NOT EXISTS(SELECT FROM growth_work_origins o WHERE o.actor_id=p_actor_id
   AND o.work_item_id=c.work_item_id AND growth_position_source(p_actor_id,o.business_id,c.shared_brand_id))
   THEN RETURN false; END IF;
  IF c.derived_platform_id IS NOT NULL AND NOT EXISTS(SELECT FROM growth_platform_versions v WHERE v.id=c.derived_platform_id
   AND v.actor_id=p_actor_id AND v.work_item_id=c.work_item_id AND v.shared_body_id IS NULL AND v.shared_copy_id IS NULL
   AND growth_platform_allowed(p_actor_id,v.id)) THEN RETURN false; END IF;
  SELECT wi.* INTO i FROM opc_items wi WHERE wi.work_item_id=c.work_item_id;
  SELECT ap.* INTO p FROM artifact_projects ap WHERE ap.id=i.work_item_id AND ap.actor_id=p_actor_id;
  IF i.work_item_id IS NULL OR p.id IS NULL OR NOT opc_source_allowed(p_actor_id,i.source_version_id)
   OR c.execution_id IS NOT NULL
   OR (c.turn_id IS NOT NULL AND NOT opc_content_turn_available(p_actor_id,c.turn_id)) THEN RETURN false;END IF;
  seen:=array_append(seen,current_id);current_id:=c.source_content_id;
 END LOOP;
END $function$;

CREATE OR REPLACE FUNCTION public.growth_media_allowed(t growth_work_targets,refs jsonb)
 RETURNS boolean LANGUAGE plpgsql STABLE SET search_path=public,pg_temp AS $$
DECLARE amount int; matches int; media_kind text;
BEGIN
 IF jsonb_typeof(refs) IS DISTINCT FROM 'array' THEN RETURN false; END IF;
 amount:=jsonb_array_length(refs);
 IF t.form='article' THEN RETURN t.platform='x' AND amount=0; END IF;
 IF amount NOT BETWEEN 1 AND 20 OR (t.form='video' AND amount<>1) THEN RETURN false; END IF;
 media_kind:=CASE WHEN t.form='video' THEN 'video' ELSE 'image' END;
 SELECT count(DISTINCT d.id) INTO matches
 FROM jsonb_array_elements(refs) WITH ORDINALITY r(asset,n)
 JOIN library_documents d ON d.id::text=asset->>'id' AND d.actor_id=t.actor_id
 JOIN library_item_scopes x ON x.document_id=d.id AND x.actor_id=t.actor_id AND x.business_id=t.business_id
 WHERE d.status='ready' AND d.deleted_at IS NULL AND d.kind=media_kind AND d.original_bytes>0 AND d.purpose='authored'
  AND x.source_version=d.content_version AND x.source_purpose=d.purpose AND x.archived_at IS NULL
  AND x.direction_id IS NULL AND NOT x.detached AND (x.access_mode='shared'
   OR (x.access_mode='targets' AND x.targets->>t.account_project_id::text=t.platform))
  AND NOT EXISTS(SELECT FROM library_document_imports imp WHERE imp.actor_id=t.actor_id AND imp.document_id=d.id)
  AND asset=jsonb_build_object('id',d.id,'version',d.content_version,'accessRevision',x.access_revision,
   'order',n,'usage',CASE WHEN t.form='video' THEN 'finished_video' ELSE 'slide' END,'source','library',
   'accountId',t.account_project_id,'platform',t.platform);
 RETURN amount=matches;
END $$;

CREATE OR REPLACE FUNCTION public.growth_require_media(t growth_work_targets,refs jsonb)
 RETURNS void LANGUAGE plpgsql SET search_path=public,pg_temp AS $$
BEGIN
 IF jsonb_typeof(refs) IS DISTINCT FROM 'array' THEN PERFORM growth_refuse('GROWTH_MEDIA_REQUIRED'); END IF;
 PERFORM d.id FROM library_documents d JOIN library_item_scopes x ON x.actor_id=d.actor_id AND x.document_id=d.id
  WHERE d.actor_id=t.actor_id AND d.id::text IN (SELECT f->>'id' FROM jsonb_array_elements(refs) f)
  ORDER BY d.id FOR SHARE OF d,x;
 IF growth_media_allowed(t,refs) IS NOT TRUE THEN PERFORM growth_refuse('GROWTH_MEDIA_REQUIRED'); END IF;
END $$;

CREATE OR REPLACE FUNCTION public.library_turn_scope(p_actor_id uuid,p_session_id uuid)
RETURNS TABLE (mode text,business_id uuid,account_id uuid,platform text)
LANGUAGE plpgsql STABLE SET search_path=public,pg_temp AS $$
DECLARE s runtime_sessions; v_account_project uuid;
BEGIN
 SELECT rs.* INTO s FROM runtime_sessions rs
 WHERE rs.actor_id=p_actor_id AND rs.id=p_session_id AND rs.erased_at IS NULL AND rs.content_deleted_at IS NULL
   -- turn_open validates the profile before any model call. Recheck erasure here on each read.
   AND NOT EXISTS (SELECT FROM account_erasure_requests e WHERE e.profile_id=p_actor_id);
 IF NOT FOUND THEN RETURN; END IF;
 IF s.start_payload ? 'scope' AND (s.start_payload->'scope'->>'kind' IS DISTINCT FROM s.scope->>'kind'
   OR NOT (s.scope @> (s.start_payload->'scope'))) THEN RETURN; END IF;
 IF s.scope->>'kind'='positioning_draft' THEN
  IF s.scope - 'draftId' <> '{"kind":"positioning_draft"}'
    OR NOT EXISTS (SELECT FROM bill2_drafts d WHERE d.actor_id=p_actor_id AND d.id::text=s.scope->>'draftId' AND NOT d.revoked)
    OR EXISTS (SELECT FROM opc_drafts d WHERE d.actor_id=p_actor_id AND d.session_id=p_session_id)
    OR EXISTS (SELECT FROM opc_topic_workspaces t WHERE t.actor_id=p_actor_id AND t.session_id=p_session_id)
    OR (s.start_payload ? 'chatAccount' AND s.start_payload->>'chatAccount' IS DISTINCT FROM s.chat_account_id::text)
    THEN RETURN; END IF;
  mode:='free';
  v_account_project:=s.chat_account_id;
  IF v_account_project IS NULL THEN RETURN NEXT; RETURN; END IF;
 ELSIF s.scope->>'kind'='work_item' THEN
  IF s.scope?'audience' THEN
   IF s.start_payload?'chatAccount' OR growth_session_read_source(p_actor_id,p_session_id) IS NULL THEN RETURN; END IF;
   SELECT o.business_id INTO business_id FROM growth_work_origins o JOIN opc_businesses b
    ON b.id=o.business_id AND b.actor_id=p_actor_id WHERE o.actor_id=p_actor_id
    AND o.work_item_id::text=s.scope->>'workItemId' AND b.archived_at IS NULL AND b.erased_at IS NULL;
   IF NOT FOUND THEN RETURN; END IF;
   mode:=s.scope->>'audience';
   IF mode='target' THEN account_id:=(s.scope->>'accountProjectId')::uuid; platform:=s.scope->>'platform'; END IF;
   IF s.chat_account_id IS NOT NULL AND s.chat_account_id IS DISTINCT FROM account_id THEN RETURN; END IF;
   RETURN NEXT; RETURN;
  END IF;
  IF s.start_payload ? 'chatAccount' OR s.scope - 'projectId' - 'workItemId' <> '{"kind":"work_item"}' THEN RETURN; END IF;
  SELECT i.account_project_id INTO v_account_project
   FROM artifact_projects w JOIN opc_items i ON i.work_item_id=w.id AND i.account_project_id=w.source_project_id
   JOIN artifact_versions v ON v.id=i.source_version_id AND v.erased_at IS NULL
   JOIN artifact_projects src ON src.id=v.project_id AND src.actor_id=p_actor_id AND src.erased_at IS NULL
   WHERE w.actor_id=p_actor_id AND w.id::text=s.scope->>'workItemId' AND w.erased_at IS NULL
     AND i.account_project_id::text=s.scope->>'projectId'
     AND NOT EXISTS (SELECT FROM opc_work_ui ui WHERE ui.actor_id=p_actor_id AND ui.work_item_id=w.id AND ui.deleted)
     AND NOT EXISTS (SELECT FROM opc_drafts d JOIN bill2_drafts bd ON bd.id=d.draft_id AND bd.actor_id=p_actor_id
       WHERE d.actor_id=p_actor_id AND d.project_id=src.id AND bd.revoked);
  IF NOT FOUND OR (s.chat_account_id IS NOT NULL AND s.chat_account_id<>v_account_project) THEN RETURN; END IF;
  mode:='legacy';
 ELSE RETURN;
 END IF;
 SELECT b.id,ac.project_id,ac.platform INTO business_id,account_id,platform
 FROM opc_accounts ac JOIN opc_businesses b ON b.id=ac.business_id AND b.actor_id=p_actor_id
 JOIN artifact_projects ap ON ap.id=ac.project_id AND ap.actor_id=p_actor_id
 WHERE ac.actor_id=p_actor_id AND ac.project_id=v_account_project AND ac.erased_at IS NULL
   AND b.archived_at IS NULL AND b.erased_at IS NULL AND ap.erased_at IS NULL;
 IF FOUND THEN RETURN NEXT; END IF;
END $$;

CREATE OR REPLACE FUNCTION public.growth_sync_versions(a uuid,p jsonb)
 RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE sources jsonb; w uuid:=(p->>'workItemId')::uuid; b uuid:=(p->>'businessId')::uuid; req uuid:=(p->>'requestId')::uuid; row_data jsonb;
 base jsonb; done jsonb; t growth_work_targets; v growth_platform_versions; cp opc_content_versions; bk opc_content_versions;
 applied text[]; kept text[]; result_data jsonb:='[]'; refs uuid[]:='{}'; vid uuid; use_body boolean; use_copy boolean;
BEGIN
 IF p-ARRAY['businessId','workItemId','requestId','manifestRevision','bodyId','copyId','targets']<>'{}'
  OR NOT p?&ARRAY['bodyId','copyId'] OR jsonb_typeof(p->'targets') IS DISTINCT FROM 'array'
  OR jsonb_array_length(p->'targets') NOT BETWEEN 1 AND 4
  OR (SELECT count(DISTINCT r->>'targetId') FROM jsonb_array_elements(p->'targets') r)<>jsonb_array_length(p->'targets')
 THEN PERFORM growth_refuse('GROWTH_INPUT_INVALID'); END IF;
 done:=growth_work_begin(a,p,'sync_versions');
 IF done IS NOT NULL THEN
  IF EXISTS(SELECT FROM jsonb_array_elements(done->'versions') r WHERE growth_platform_allowed(a,(r->>'versionId')::uuid) IS NOT TRUE)
   THEN PERFORM growth_refuse('GROWTH_NOT_FOUND'); END IF;
  RETURN done;
 END IF;
 base:=growth_share_preview(a,jsonb_build_object('businessId',b,'workItemId',w,'targetId',NULL));
 IF p->'bodyId' IS DISTINCT FROM base->'bodyId' OR p->'copyId' IS DISTINCT FROM base->'copyId'
  THEN PERFORM growth_refuse('GROWTH_VERSION_CONFLICT'); END IF;
 SELECT * INTO bk FROM opc_content_versions WHERE id=(base->>'bodyId')::uuid;
 SELECT * INTO cp FROM opc_content_versions WHERE id=(base->>'copyId')::uuid;
 FOR row_data IN SELECT r FROM jsonb_array_elements(p->'targets') r ORDER BY r->>'targetId' LOOP
  IF row_data-ARRAY['targetId','targetRevision','selectedId','fields','keep']<>'{}'
   OR jsonb_typeof(row_data->'fields') IS DISTINCT FROM 'array' OR jsonb_typeof(row_data->'keep') IS DISTINCT FROM 'array'
   OR NOT row_data?&ARRAY['targetId','selectedId','targetRevision']
   OR jsonb_array_length(row_data->'fields') NOT BETWEEN 0 AND 3
   OR EXISTS(SELECT FROM jsonb_array_elements(row_data->'fields'||(row_data->'keep')) f
    WHERE f NOT IN ('"title"'::jsonb,'"description"'::jsonb,'"body"'::jsonb))
   THEN PERFORM growth_refuse('GROWTH_INPUT_INVALID'); END IF;
  SELECT * INTO t FROM growth_work_targets WHERE actor_id=a AND business_id=b AND work_item_id=w AND active
   AND id=(row_data->>'targetId')::uuid FOR UPDATE;
  IF NOT FOUND OR t.selected_id IS DISTINCT FROM (row_data->>'selectedId')::uuid
   OR t.revision IS DISTINCT FROM (row_data->>'targetRevision')::int OR NOT growth_position_valid(a,b,t.account_project_id,t.binding_id)
   OR (t.selected_id IS NOT NULL AND growth_platform_allowed(a,t.selected_id) IS NOT TRUE)
   OR growth_session_read_source(a,t.target_session_id) IS NULL
   THEN PERFORM growth_refuse('GROWTH_VERSION_CONFLICT'); END IF;
  IF growth_target_locked(w,t.platform) THEN PERFORM growth_refuse('GROWTH_TARGET_PUBLISHED'); END IF;
  SELECT * INTO v FROM growth_platform_versions WHERE id=t.selected_id AND target_id=t.id;
  IF t.selected_id IS NULL THEN
   IF t.form='video' OR NOT (row_data->'fields'?'body') THEN PERFORM growth_refuse('GROWTH_SCRIPT_REQUIRED'); END IF;
   SELECT brand_version_id INTO v.brand_version_id FROM growth_strategy_bindings WHERE id=t.binding_id;
   SELECT work_title INTO v.title FROM artifact_projects WHERE id=w;
   v.version:=0; v.assets:='[]'; v.description:=''; v.status:='draft'; v.manual:='{}'; v.simulated:=false;
  END IF;
  IF v.status<>'draft' THEN PERFORM growth_refuse('GROWTH_VERSION_CONFLICT'); END IF;
  applied:=ARRAY(SELECT DISTINCT f FROM jsonb_array_elements_text(row_data->'fields') f ORDER BY f);
  kept:=ARRAY(SELECT DISTINCT f FROM jsonb_array_elements_text(row_data->'keep') f ORDER BY f);
  IF cardinality(applied)<>jsonb_array_length(row_data->'fields') OR cardinality(kept)<>jsonb_array_length(row_data->'keep')
   OR (cardinality(applied)=0 AND NOT (kept && growth_review_fields(v)))
   OR applied && kept OR applied && v.manual THEN PERFORM growth_refuse('GROWTH_INPUT_INVALID'); END IF;
  use_body:='body'=ANY(applied); use_copy:=applied && ARRAY['title','description'];
  IF (use_body AND (bk.id IS NULL OR (t.form='video')<>(bk.kind='script')))
    OR (use_copy AND cp.id IS NULL) OR ('title'=ANY(applied) AND cp.title IS NULL)
   THEN PERFORM growth_refuse('GROWTH_INPUT_INVALID'); END IF;
  -- A changed title or description needs the explicit decision to keep the target's body or use the shared one.
  IF (use_copy AND NOT use_body AND NOT 'body'=ANY(kept))
   OR ('title'=ANY(applied) AND NOT ('description'=ANY(applied) OR 'description'=ANY(kept)))
   THEN PERFORM growth_refuse('GROWTH_VERSION_CONFLICT'); END IF;
  IF use_body AND v.assets<>'[]' THEN PERFORM growth_refuse('GROWTH_MEDIA_REQUIRED'); END IF;
  IF v.assets<>'[]' THEN PERFORM growth_require_media(t,v.assets); END IF;
  -- Preserve the exact source of each kept field, even across two different packaging revisions.
  sources:=coalesce(v.dependencies->'sources','{}')||
   coalesce((SELECT jsonb_object_agg(k,CASE WHEN k='body' THEN bk.id ELSE cp.id END) FROM unnest(applied) k),'{}');
  INSERT INTO growth_platform_versions(actor_id,business_id,work_item_id,account_project_id,platform,target_id,version,previous_id,
   binding_id,brand_version_id,form,status,title,body,description,manual,dependencies,assets,reason,root_id,simulated,request_id,
   shared_body_id,shared_copy_id)
  VALUES(a,b,w,t.account_project_id,t.platform,t.id,v.version+1,v.id,t.binding_id,v.brand_version_id,t.form,'draft',
   CASE WHEN 'title'=ANY(applied) THEN cp.title ELSE v.title END,CASE WHEN use_body THEN bk.body ELSE v.body END,
   CASE WHEN 'description'=ANY(applied) THEN cp.body ELSE v.description END,v.manual,
   jsonb_build_object('previous',v.id,'inherited',applied,'kept',kept,'sources',sources,
     'reviewed', (coalesce(v.dependencies->'reviewed','{}')-applied)||
       coalesce((SELECT jsonb_object_agg(k,CASE WHEN k='body' THEN bk.id ELSE cp.id END)
         FROM unnest(kept) k WHERE sources?k),'{}'),
     'rewritten',coalesce(v.dependencies->'rewritten','[]'),
     'priorBindings',coalesce(v.dependencies->'priorBindings','[]')),v.assets,'sync',v.root_id,
   v.simulated OR (use_body AND coalesce(bk.shared_simulated,false)) OR (use_copy AND coalesce(cp.shared_simulated,false)),req,
   (sources->>'body')::uuid,coalesce(sources->>'title',sources->>'description')::uuid)
   RETURNING id INTO vid;
  IF growth_platform_allowed(a,vid) IS NOT TRUE THEN PERFORM growth_refuse('GROWTH_NOT_FOUND'); END IF;
  UPDATE growth_work_targets SET revision=revision+1,selected_id=vid WHERE id=t.id;
  refs:=refs||ARRAY[vid,t.account_project_id,v.brand_version_id];
  result_data:=result_data||jsonb_build_array(jsonb_build_object('targetId',t.id,'versionId',vid,'revision',t.revision+1));
 END LOOP;
 RETURN growth_work_finish(a,p,'sync_versions',jsonb_build_object('versions',result_data),refs);
END $$;

REVOKE ALL ON FUNCTION public.growth_work_begin,public.growth_work_finish,public.growth_target_locked,
 public.growth_target_change,public.growth_platform_save,public.growth_platform_allowed FROM PUBLIC,anon,authenticated,service_role;
REVOKE ALL ON FUNCTION public.growth_reopen_session FROM PUBLIC,anon,authenticated,service_role;
REVOKE ALL ON FUNCTION public.growth_review_target FROM PUBLIC,anon,authenticated,service_role;
REVOKE ALL ON FUNCTION public.growth_target_receipt,public.growth_confirm_target,public.growth_resolve_target
 FROM PUBLIC,anon,authenticated,service_role;
REVOKE ALL ON FUNCTION public.growth_fork_published FROM PUBLIC,anon,authenticated,service_role;
REVOKE ALL ON FUNCTION public.growth_share_preview,public.growth_share_save FROM PUBLIC,anon,authenticated,service_role;
REVOKE ALL ON FUNCTION public.growth_media_allowed FROM PUBLIC,anon,authenticated,service_role;
REVOKE ALL ON FUNCTION public.growth_require_media FROM PUBLIC,anon,authenticated,service_role;
REVOKE ALL ON FUNCTION public.library_turn_scope(uuid,uuid) FROM PUBLIC,anon,authenticated,service_role;
REVOKE ALL ON FUNCTION public.growth_sync_versions FROM PUBLIC,anon,authenticated,service_role;

CREATE OR REPLACE FUNCTION public.growth_open_session(a uuid, sc jsonb)
 RETURNS uuid
 LANGUAGE plpgsql
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE sid uuid; sources uuid[]; stamp jsonb; req uuid:=gen_random_uuid();
BEGIN
 SELECT x.sid INTO STRICT sid FROM growth_session_basis(a,sc) x;
 PERFORM set_config('graylum.work_session',req::text,true);
 PERFORM runtime_start(a,req,jsonb_build_object('scope',sc));
 PERFORM set_config('graylum.work_session','',true);
 stamp:=runtime_material(a,sid,'save',gen_random_uuid(),0,growth_session_material(a,sc));
 SELECT array_agg(DISTINCT d.session_id ORDER BY d.session_id) INTO sources
 FROM growth_session_basis(a,sc) x JOIN growth_work_origins o ON o.actor_id=a AND o.work_item_id::text=sc->>'workItemId'
 JOIN opc_items i ON i.work_item_id=o.work_item_id
 JOIN artifact_versions v ON v.id IN (x.source_id,o.brand_version_id,i.source_version_id)
 JOIN opc_drafts d ON d.project_id=v.project_id AND d.actor_id=a;
 IF coalesce(cardinality(sources),0) NOT BETWEEN 1 AND 3 THEN PERFORM growth_refuse('GROWTH_NOT_FOUND'); END IF;
 UPDATE runtime_sessions SET work_basis_sessions=sources,
   work_material_stamp=jsonb_build_object('revision',stamp->'revision','hash',stamp->'hash')
 WHERE actor_id=a AND id=sid;
 RETURN sid;
END $function$;
CREATE OR REPLACE FUNCTION public.runtime_material(p_actor_id uuid, p_session_id uuid, p_action text, p_request_id uuid DEFAULT NULL::uuid, p_expected_revision bigint DEFAULT NULL::bigint, p_payload jsonb DEFAULT NULL::jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE s runtime_sessions;m runtime_scope_material;n bigint;content jsonb;
BEGIN
 -- 0324 archived business guard
 IF true THEN PERFORM opc_assert_business_writable(p_actor_id,jsonb_build_object('sessionId',p_session_id)); END IF;

 -- D7 read boundary
 IF EXISTS(SELECT 1 FROM runtime_sessions WHERE id=p_session_id AND actor_id=p_actor_id AND (erased_at IS NOT NULL OR content_deleted_at IS NOT NULL)) THEN RAISE EXCEPTION 'CONTENT_ERASED' USING ERRCODE='42501'; END IF;
 PERFORM bill2_actor(p_actor_id);
 SELECT * INTO s FROM runtime_sessions WHERE id=p_session_id AND actor_id=p_actor_id FOR UPDATE;
 IF s.id IS NULL OR NOT coalesce(bill2_scope_allowed(p_actor_id,s.scope),false) THEN RAISE EXCEPTION 'RUNTIME_SCOPE_DENIED';END IF;
 SELECT coalesce(max(revision),0) INTO n FROM runtime_scope_material WHERE session_id=s.id;
 IF p_action='save' THEN
  IF s.scope?'audience' AND ((n<>0 AND nullif(current_setting('graylum.material_refresh',true),'') IS DISTINCT FROM p_request_id::text)
    OR p_payload IS DISTINCT FROM growth_session_material(p_actor_id,s.scope))
   THEN RAISE EXCEPTION 'RUNTIME_MATERIAL_INVALID'; END IF;
  IF p_request_id IS NULL OR p_expected_revision IS NULL OR jsonb_typeof(p_payload) IS DISTINCT FROM 'object'
   OR jsonb_typeof(p_payload->'brief') IS DISTINCT FROM 'string' OR jsonb_typeof(p_payload->'material') IS DISTINCT FROM 'string'
   OR octet_length(p_payload::text)>24000 OR p_payload-ARRAY['brief','material','roundId']<>'{}'::jsonb THEN RAISE EXCEPTION 'RUNTIME_MATERIAL_INVALID';END IF;
  SELECT * INTO m FROM runtime_scope_material WHERE session_id=s.id AND request_id=p_request_id;
  IF m.request_id IS NOT NULL THEN
   IF m.request IS DISTINCT FROM jsonb_build_object('expectedRevision',p_expected_revision,'payload',p_payload) THEN RAISE EXCEPTION 'RUNTIME_REQUEST_CONFLICT';END IF;
  ELSE
   IF n<>p_expected_revision THEN RAISE EXCEPTION 'RUNTIME_MATERIAL_CONFLICT';END IF;
   content:=p_payload||jsonb_build_object('work',runtime_work_projection(p_actor_id,s.id,(p_payload->>'roundId')::uuid));
   INSERT INTO runtime_scope_material(session_id,revision,request_id,request,content,content_hash)
   VALUES(s.id,n+1,p_request_id,jsonb_build_object('expectedRevision',p_expected_revision,'payload',p_payload),content,encode(sha256(convert_to(content::text,'UTF8')),'hex')) RETURNING * INTO m;
  END IF;
 ELSIF p_action='revoke' THEN
  UPDATE runtime_scope_material SET revoked=true WHERE session_id=s.id AND revision=p_expected_revision RETURNING * INTO m;
  IF m.session_id IS NULL THEN RAISE EXCEPTION 'RUNTIME_MATERIAL_MISSING';END IF;
  IF s.scope?'audience' THEN
   UPDATE runtime_sessions SET work_material_stamp=NULL WHERE actor_id=p_actor_id AND id=s.id;
  END IF;
 ELSE RAISE EXCEPTION 'RUNTIME_MATERIAL_ACTION';END IF;
 RETURN jsonb_build_object('sessionId',m.session_id,'revision',m.revision,'hash',m.content_hash,'revoked',m.revoked);
END $function$;
CREATE OR REPLACE FUNCTION public.turn_open(p_actor_id uuid, p_session_id uuid, p_request_id uuid, p_kind text, p_policy jsonb, p_resume_of bigint DEFAULT NULL::bigint)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  s runtime_sessions; t turns; prof profiles; existing turns;
  v_day date := (now() AT TIME ZONE 'UTC')::date; v_bucket smallint; total numeric; band numeric;
  u_turn numeric; g integer; h integer; available integer; hold uuid; frozen jsonb; history jsonb;
  slot_no integer; cap integer; earmark integer;
  carried integer := 0; account_archived boolean;
BEGIN
  IF p_kind NOT IN ('chat','mentor','report','plan','compare','jury','jury_adopt','review','voice','minutes') THEN
    RAISE EXCEPTION 'TURN_KIND_INVALID' USING ERRCODE='22023';
  END IF;
  IF jsonb_typeof(p_policy) <> 'object'
    OR jsonb_typeof(p_policy->'q') <> 'number' OR (p_policy->>'q')::numeric <= 0
    OR jsonb_typeof(p_policy->'uTurnUsd') <> 'number' OR (p_policy->>'uTurnUsd')::numeric < 0
    -- BILL-ACTUAL (Owner 12-08): a turn billed on its actual usage (policy.billing 'actual') has no G: it freezes nothing at the open
    -- and each model call freezes what its own request needs (turn_call_begin). Every other turn keeps G (the old shape).
    OR (p_policy->>'billing' IS NULL AND (jsonb_typeof(p_policy->'gCredits') IS DISTINCT FROM 'number'
      OR (p_policy->>'gCredits')::numeric <> floor((p_policy->>'gCredits')::numeric) OR (p_policy->>'gCredits')::numeric < 0))
    OR (p_policy ? 'billing' AND (p_policy->>'billing' IS DISTINCT FROM 'actual'
      OR p_kind NOT IN ('chat','mentor','plan','review','voice','minutes')
      OR p_policy ?| ARRAY['gCredits','holdCredits','holdUsd','fixedCredits']
      -- The overdraft a call's output may use beyond the balance, borne by Graylum: the admin setting billing_overdraft_credits,
      -- whole credits 0-100 (Owner 12-09), frozen by the application at the open.
      OR jsonb_typeof(p_policy->'overdraftCredits') IS DISTINCT FROM 'number'
      OR (p_policy->>'overdraftCredits')::numeric <> floor((p_policy->>'overdraftCredits')::numeric)
      OR (p_policy->>'overdraftCredits')::numeric NOT BETWEEN 0 AND 100))
    -- continueOf: a reply cut where the balance ran out (failure_code turn_balance_cut) is continued by a new turn (checked below).
    OR (p_policy ? 'continueOf' AND (p_policy->>'billing' IS DISTINCT FROM 'actual' OR p_kind NOT IN ('chat','mentor')
      OR p_resume_of IS NOT NULL OR jsonb_typeof(p_policy->'continueOf') IS DISTINCT FROM 'number'))
    OR jsonb_typeof(p_policy->'minCredits') <> 'number' OR (p_policy->>'minCredits')::numeric < 0
    OR jsonb_typeof(p_policy->'historyItems') <> 'number' OR (p_policy->>'historyItems')::numeric NOT BETWEEN 0 AND 200
    OR jsonb_typeof(p_policy->'limits') <> 'object'
    OR coalesce((p_policy->'limits'->>'model')::numeric, 0) < 1
    OR coalesce((p_policy->'limits'->>'paidTools')::numeric, -1) < 0
    OR coalesce((p_policy->'limits'->>'freeTools')::numeric, -1) < 0
    OR coalesce((p_policy->'limits'->>'decisions')::numeric, 0) < 0
    OR jsonb_typeof(p_policy->'stopLoss') <> 'object'
    OR coalesce((p_policy->'stopLoss'->>'limitUsd')::numeric, 0) <= 0
    OR coalesce((p_policy->'stopLoss'->>'p')::numeric, 0) < 1
    OR coalesce((p_policy->'stopLoss'->>'poolSize')::numeric, 0) < 1
    OR coalesce((p_policy->'stopLoss'->>'uFastUsd')::numeric, -1) < 0
    OR coalesce((p_policy->'stopLoss'->>'uBigUsd')::numeric, -1) < 0
    -- holdCredits: only a chat or mentor turn freezes less than G and tops up (turn_call_begin); a fixed-price kind keeps H = G.
    OR (p_policy ? 'holdCredits' AND (p_kind NOT IN ('chat','mentor') OR jsonb_typeof(p_policy->'holdCredits') <> 'number'
      OR (p_policy->>'holdCredits')::numeric <> floor((p_policy->>'holdCredits')::numeric)
      OR (p_policy->>'holdCredits')::numeric < 1 OR (p_policy->>'holdCredits')::numeric > (p_policy->>'gCredits')::numeric))
    -- holdUsd: the same for the stop-loss; only with holdCredits, never above U_turn.
    OR (p_policy ? 'holdUsd' AND (NOT p_policy ? 'holdCredits' OR jsonb_typeof(p_policy->'holdUsd') <> 'number'
      OR (p_policy->>'holdUsd')::numeric < 0 OR (p_policy->>'holdUsd')::numeric > (p_policy->>'uTurnUsd')::numeric))
    OR p_policy ?| ARRAY['day','bucket','holdId','heldCredits','carriedCredits','topUps'] THEN
    RAISE EXCEPTION 'TURN_POLICY_INVALID' USING ERRCODE='22023';
  END IF;

  -- 1. The account row first, then the session: one turn at a time per conversation (3a). The account comes first as in the
  -- erasure functions (they hold it before the session), so an open and a deletion of the same conversation never deadlock.
  SELECT * INTO prof FROM profiles WHERE id = p_actor_id FOR UPDATE;
  -- A voice generation (V2-12 B7) belongs to the account, not to a conversation: it has no session, and one is refused.
  IF p_kind = 'voice' THEN
    IF p_session_id IS NOT NULL THEN RAISE EXCEPTION 'TURN_SESSION_DENIED' USING ERRCODE='42501'; END IF;
  ELSE
    SELECT * INTO s FROM runtime_sessions WHERE id = p_session_id AND actor_id = p_actor_id FOR UPDATE;
    IF s.id IS NULL THEN RAISE EXCEPTION 'TURN_SESSION_DENIED' USING ERRCODE='42501'; END IF;
    -- Before both replay and fresh admission. Neither the browser workItem hint nor a previously valid stamp
    -- authorizes a revoked source. This adds no business lock and reads at most three source sessions.
    IF s.work_mapping_closed THEN RAISE EXCEPTION 'TURN_SESSION_DENIED' USING ERRCODE='42501'; END IF;
    IF s.scope?'audience' THEN
      IF coalesce(cardinality(s.work_basis_sessions),0) NOT BETWEEN 1 AND 3 OR s.work_material_stamp IS NULL
        -- Rebased conversations are simulation-only until the caller can isolate history by material.
        OR ((s.work_material_stamp->>'revision')::bigint>1 AND (p_kind IS DISTINCT FROM 'chat' OR p_resume_of IS NOT NULL
          OR p_policy?'continueOf' OR p_policy->'historyItems' IS DISTINCT FROM '0'::jsonb
          OR p_policy->>'simulation' IS DISTINCT FROM CASE WHEN s.scope->>'audience'='target' THEN 'platform-script-v1' ELSE 'shared-script-v1' END))
        OR (p_kind='chat' AND NOT p_policy?'continueOf' AND p_policy->'workMaterial' IS DISTINCT FROM s.work_material_stamp)
        OR (SELECT count(*) FROM runtime_sessions basis WHERE basis.actor_id=p_actor_id AND basis.id=ANY(s.work_basis_sessions)
          AND basis.content_deleted_at IS NULL AND basis.erased_at IS NULL)<>cardinality(s.work_basis_sessions)
      THEN RAISE EXCEPTION 'TURN_SESSION_DENIED' USING ERRCODE='42501'; END IF;
    END IF;
    -- CONTENT-CONVERSATION-2 (0542): minutes are taken of a conversation the page offers them on (a free conversation or a topic
    -- window, both of these two scope kinds); no other scope. The session row alone decides, so no other table is read here.
    IF p_kind = 'minutes' AND s.scope->>'kind' NOT IN ('work_item', 'positioning_draft') THEN
      RAISE EXCEPTION 'TURN_SESSION_DENIED' USING ERRCODE='42501';
    END IF;
  END IF;
  -- 2. The same request again: the turn it opened, unchanged.
  SELECT * INTO existing FROM turns WHERE actor_id = p_actor_id AND request_id = p_request_id;
  IF existing.id IS NOT NULL THEN
    IF existing.session_id IS DISTINCT FROM p_session_id OR existing.kind <> p_kind
      OR existing.resume_of IS DISTINCT FROM p_resume_of THEN
      RAISE EXCEPTION 'TURN_REQUEST_CONFLICT' USING ERRCODE='22023';
    END IF;
    -- A replay reads the history too: a deleted conversation or an erasing account is refused here as for a new request,
    -- so the same old request can never read back deleted content (as runtime_session_context).
    IF s.content_deleted_at IS NOT NULL OR s.erased_at IS NOT NULL THEN RAISE EXCEPTION 'TURN_SESSION_ERASED' USING ERRCODE='42501'; END IF;
    IF prof.id IS NULL OR prof.status IS DISTINCT FROM 'active' OR prof.is_deleted::text IS DISTINCT FROM 'false'
      OR EXISTS (SELECT 1 FROM account_erasure_requests WHERE profile_id = p_actor_id) THEN
      RAISE EXCEPTION 'TURN_ACCOUNT_ERASING' USING ERRCODE='42501';
    END IF;
    t := existing;
  ELSE
    IF s.content_deleted_at IS NOT NULL OR s.erased_at IS NOT NULL THEN RAISE EXCEPTION 'TURN_SESSION_ERASED' USING ERRCODE='42501'; END IF;
    IF EXISTS (SELECT 1 FROM account_erasure_requests WHERE profile_id = p_actor_id) THEN
      RAISE EXCEPTION 'TURN_ACCOUNT_ERASING' USING ERRCODE='42501';
    END IF;
    -- Account chats retain their ordinary billing scope. The profile lock serializes admission
    -- with opc_business_archive. Guard every new turn (including resume) before any reserve.
    IF s.chat_account_id IS NOT NULL THEN
      SELECT b.archived_at IS NOT NULL INTO account_archived
        FROM opc_accounts ac JOIN opc_businesses b ON b.id=ac.business_id
        WHERE ac.project_id=s.chat_account_id AND ac.actor_id=p_actor_id AND b.actor_id=p_actor_id
          AND ac.erased_at IS NULL AND b.erased_at IS NULL;
      IF NOT FOUND THEN RAISE EXCEPTION 'TURN_SESSION_DENIED' USING ERRCODE='42501'; END IF;
      IF account_archived THEN RAISE EXCEPTION 'OPC_BUSINESS_ARCHIVED'; END IF;
    END IF;
    IF p_resume_of IS NULL THEN
      -- A jury (or its adoption) runs on the report's draft conversation without occupying it (V2-7b): the conversation stays
      -- usable while a review advances or waits, as before; one review per user is the review record's own rule.
      IF s.active_turn_id IS NOT NULL AND p_kind NOT IN ('jury','jury_adopt') THEN RAISE EXCEPTION 'TURN_SESSION_BUSY' USING ERRCODE='55P03'; END IF;
      -- V2-5c: the mentor's read before this turn is bound to it: a turn that closed since then makes that read stale (it could pay
      -- again for what that turn fetched, or use a grant it spent). Under this session's lock, so no close can slip in after it.
      IF p_kind = 'mentor' AND p_policy->'mentor'->>'preparedAt' IS NOT NULL AND EXISTS (SELECT 1 FROM turns x
          WHERE x.actor_id = p_actor_id AND x.session_id = p_session_id AND x.closed_at > (p_policy->'mentor'->>'preparedAt')::timestamptz) THEN
        RAISE EXCEPTION 'TURN_PREPARE_STALE' USING ERRCODE='55P03';
      END IF;
      -- BILL-ACTUAL: a continuation continues this conversation's reply that was cut where the balance ran out, with no time limit
      -- (Owner 12-08), as long as no later reply was delivered after it. Under this session's lock.
      IF p_policy ? 'continueOf' AND (NOT EXISTS (SELECT 1 FROM turns x WHERE x.actor_id = p_actor_id
            AND x.id = (p_policy->>'continueOf')::bigint AND x.session_id = p_session_id AND x.kind = p_kind
            AND x.state = 'closed' AND x.failure_code = 'turn_balance_cut')
          OR EXISTS (SELECT 1 FROM turns x WHERE x.actor_id = p_actor_id AND x.session_id = p_session_id
            AND x.id > (p_policy->>'continueOf')::bigint AND x.kind IN ('chat','mentor') AND x.delivered)) THEN
        RAISE EXCEPTION 'TURN_CONTINUE_DENIED' USING ERRCODE='55000';
      END IF;
    ELSE
      -- Resume (V2-8): the paused turn is checked, locked and priced by turn_resume_carry.
      carried := public.turn_resume_carry(p_actor_id, p_session_id, s.active_turn_id, p_resume_of, p_kind, p_policy);
    END IF;
    -- The same account check as bill2_actor: active and not deleted.
    IF prof.id IS NULL OR prof.status IS DISTINCT FROM 'active' OR prof.is_deleted::text IS DISTINCT FROM 'false' THEN
      RAISE EXCEPTION 'TURN_ACCOUNT_DENIED' USING ERRCODE='42501';
    END IF;

    -- 3. Stop-loss (2.5.1): reserve the first reservation (U_turn, or one call's holdUsd where the turn tops up, Owner 11-01) on the
    -- own bucket row first, then read the day's sum, then check with the band B.
    -- On a resume the paused turn's reservation is still counted here (it is released by its close below): refusing earlier,
    -- never later.
    -- The band's proof needs U_fast to bound what one transaction adds, so a holdUsd above it is a configuration fault.
    -- A turn billed on its actual usage reserves only what its open needs (the positioning check's bound, uTurnUsd); each call
    -- reserves its own true bound in turn_call_begin.
    IF (p_policy->'stopLoss'->>'p')::int < (p_policy->'stopLoss'->>'poolSize')::int
      OR coalesce((p_policy->>'holdUsd')::numeric, 0) > (p_policy->'stopLoss'->>'uFastUsd')::numeric
      OR (p_policy->>'billing' = 'actual' AND (p_policy->>'uTurnUsd')::numeric > (p_policy->'stopLoss'->>'uFastUsd')::numeric) THEN
      RAISE EXCEPTION 'TURN_STOP_LOSS_CONFIG' USING ERRCODE='22023';
    END IF;
    u_turn := coalesce((p_policy->>'holdUsd')::numeric, (p_policy->>'uTurnUsd')::numeric);
    v_bucket := CASE WHEN p_kind IN ('report','compare','jury','jury_adopt') THEN -1 ELSE abs(hashtext(p_actor_id::text)) % 16 END;
    INSERT INTO daily_spend AS d (day, bucket, reserved_usd) VALUES (v_day, v_bucket, u_turn)
      ON CONFLICT (day, bucket) DO UPDATE SET reserved_usd = d.reserved_usd + excluded.reserved_usd;
    SELECT sum(reserved_usd + spent_usd) INTO total FROM daily_spend WHERE daily_spend.day = v_day;
    band := ((p_policy->'stopLoss'->>'p')::numeric - 1) * (p_policy->'stopLoss'->>'uFastUsd')::numeric
      + (p_policy->'stopLoss'->>'uBigUsd')::numeric;
    IF total + band > (p_policy->'stopLoss'->>'limitUsd')::numeric THEN
      RAISE EXCEPTION 'STOP_LOSS_REACHED' USING ERRCODE='P0001';
    END IF;

    -- The paused turn closes before the new freeze is sized: its whole freeze comes back (refund_all; what it would have charged
    -- is carried above) and counts in the balance read below. Its receipts stay its own for the stop-loss. Not delivered, no
    -- messages: the turn that continues it saves the conversation.
    IF p_resume_of IS NOT NULL THEN
      PERFORM public.turn_resume_close(p_actor_id, p_resume_of, carried);
    END IF;

    -- 4. Credits: H = min(the first freeze, available), the first freeze being G_turn, or one call's bound where the turn tops up
    -- (Owner 11-01: "选 A 补冻"); below the start threshold the turn does not open. The balance is read under the
    -- account lock taken first: two sessions of one account in different stop-loss buckets never size H on the same balance.
    -- The account is checked again here (same lock) before anything is frozen.
    SELECT * INTO prof FROM profiles WHERE id = p_actor_id;
    IF prof.status IS DISTINCT FROM 'active' OR prof.is_deleted::text IS DISTINCT FROM 'false'
      OR EXISTS (SELECT 1 FROM account_erasure_requests WHERE profile_id = p_actor_id) THEN
      RAISE EXCEPTION 'TURN_ACCOUNT_ERASING' USING ERRCODE='42501';
    END IF;
    -- The freeze covers the carried credits too (the continuation settles them).
    IF p_kind = 'report' THEN PERFORM public.turn_report_admit(p_actor_id, p_session_id, p_policy); END IF;
    -- A turn billed on its actual usage freezes only the credits it carried from the paused turn it continues.
    IF p_kind = 'report' AND p_policy->'reportV2' = 'true'::jsonb THEN
      IF prof.membership_level = 'free' THEN
        cap := public.free_report_cap();
        -- Claim one numbered slot. A rollback releases it, no global counter or advisory lock.
        SELECT count(*)+1 INTO slot_no FROM public.report_reservations WHERE gift_day=public.signup_gift_day();
        IF slot_no>cap THEN RAISE EXCEPTION 'REPORT_DAILY_LIMIT'; END IF;
        LOOP
          SELECT i INTO slot_no FROM generate_series(1,cap) i
           WHERE (SELECT count(*) FROM public.report_reservations WHERE gift_day=public.signup_gift_day()) < cap AND NOT EXISTS (SELECT 1 FROM public.report_reservations f WHERE f.gift_day=public.signup_gift_day() AND f.slot=i)
           ORDER BY i LIMIT 1;
          IF slot_no IS NULL THEN RAISE EXCEPTION 'REPORT_DAILY_LIMIT'; END IF;
          INSERT INTO public.report_reservations(gift_day,slot,actor_id,request_id) VALUES(public.signup_gift_day(),slot_no,p_actor_id,p_request_id)
            ON CONFLICT(gift_day,slot) DO NOTHING;
          EXIT WHEN FOUND;
        END LOOP;
      END IF;
      DELETE FROM public.report_reservations WHERE request_id IS NULL AND actor_id=p_actor_id RETURNING credits INTO earmark;
    END IF;
    g := CASE WHEN p_policy->>'billing' = 'actual' THEN 0
      ELSE coalesce((p_policy->>'holdCredits')::int, (p_policy->>'gCredits')::int) END + carried;
    available := greatest(public.credit_available(p_actor_id), 0);
    -- BILL-ACTUAL: minCredits is what the first call needs at least (its input and a sentence or two of output, Owner 12-08), not a
    -- fixed threshold; the first turn_call_begin checks it again on the exact request.
    -- The balance, not the freeze, is held against the start threshold L (as bill2_payg_claim): a balance that covers one
    -- normal turn starts it, and the freeze H may be below L when one call's bound G is (Owner 10-28, restating 10-01).
    -- On a resume the carried credits are owed already: the balance left after them must still cover one normal turn.
    IF available - carried < (p_policy->>'minCredits')::int THEN RAISE EXCEPTION 'TURN_INSUFFICIENT_CREDITS' USING ERRCODE='P0001'; END IF;
    h := least(g, available);
    IF h > 0 THEN
      SELECT pre_deduct_id INTO hold FROM public.atomic_pre_deduct(p_actor_id, h, 'AI turn freeze', p_request_id);
    END IF;

    frozen := (p_policy - 'reportEarmark') || CASE WHEN earmark IS NULL THEN '{}'::jsonb ELSE jsonb_build_object('reportEarmark',earmark) END || jsonb_build_object('day', v_day, 'bucket', v_bucket, 'holdId', hold, 'heldCredits', h)
      || CASE WHEN carried > 0 THEN jsonb_build_object('carriedCredits', carried) ELSE '{}'::jsonb END;
    INSERT INTO turns (actor_id, session_id, request_id, kind, state, resume_of, policy, reserved_credits, reserved_usd, input_bytes)
      -- reserved_credits is the freeze this turn's calls may use (turn_call_begin pauses on it); the carried part is added back
      -- at the close (turn_close), and the hold itself is the whole H (policy.heldCredits).
      VALUES (p_actor_id, p_session_id, p_request_id, p_kind, 'running', p_resume_of, frozen, h - carried, u_turn,
        (p_policy->>'inputBytes')::int)
      RETURNING * INTO t;
    IF p_kind NOT IN ('jury','jury_adopt','voice') THEN UPDATE runtime_sessions SET active_turn_id = t.id WHERE id = s.id; END IF;
  END IF;

  -- 5. The visible history, newest N in order.
  SELECT coalesce(jsonb_agg(jsonb_build_object('seq', m.seq, 'role', m.role, 'content', m.content, 'contentHash', m.content_hash)
    ORDER BY m.seq), '[]'::jsonb) INTO history
  FROM (SELECT seq, role, content, content_hash FROM session_messages
        WHERE session_id = p_session_id AND visible AND deleted_at IS NULL
        ORDER BY seq DESC LIMIT (t.policy->>'historyItems')::int) m;
  -- 6. What the turn's prompt needs from the account, read here instead of in more round trips: the reply language and, for a
  -- free chat, the positioning gate (confirmed positioning; refusals in 24 hours, counted on the turns refused for it).
  RETURN jsonb_build_object('turnId', t.id, 'state', t.state, 'replay', existing.id IS NOT NULL,
    'reservedCredits', t.reserved_credits, 'reservedUsd', t.reserved_usd, 'history', history, 'resumeOf', t.resume_of,
    'replyLanguage', prof.reply_language,
    'positioning', CASE WHEN p_kind = 'chat' THEN jsonb_build_object(
      'positioned', public.turn_positioned(p_actor_id),
      'refusals24h', (SELECT count(*) FROM turns r WHERE r.actor_id = p_actor_id AND r.failure_code = 'positioning_required'
        AND r.closed_at > now() - interval '24 hours')) END,
    -- Per-kind context for the prompt (2.7). Each kind reads its input from p_policy->'<kind>' and adds its own branch here
    -- (CASE p_kind WHEN '<kind>' THEN public.turn_<kind>_context(...) END); no kind has one yet.
    'kindContext', CASE p_kind WHEN 'mentor' THEN public.turn_mentor_context(p_actor_id, p_session_id, p_policy->'mentor')
      WHEN 'plan' THEN public.turn_plan_context(p_actor_id, p_session_id, p_policy)
      WHEN 'voice' THEN public.turn_voice_context(p_actor_id, p_policy) END);
END $function$;
-- A direct work keeps its original provenance when it is later attached to an open slot.
CREATE OR REPLACE FUNCTION public.growth_plan_direct(a uuid,p jsonb)
 RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE w uuid:=(p->>'workItemId')::uuid; b uuid:=(p->>'businessId')::uuid; sl growth_plan_slots; done jsonb;
 o growth_work_origins; trial growth_tries; plat text; g growth_goals; t growth_work_targets; refs uuid[]:='{}';
BEGIN
 IF p-ARRAY['businessId','requestId','workItemId','manifestRevision','slotId','slotRevision','planRevision','targets','trial']<>'{}'
  OR jsonb_typeof(p->'targets') IS DISTINCT FROM 'object' OR NOT p?'trial' THEN PERFORM growth_refuse('GROWTH_INPUT_INVALID'); END IF;
 done:=growth_work_begin(a,p,'plan_direct');
 IF done IS NOT NULL THEN
  IF NOT EXISTS(SELECT FROM growth_plan_slots ps WHERE ps.actor_id=a AND ps.business_id=b AND ps.work_item_id=w
    AND ps.state='taken' AND ps.id=(done->>'slotId')::uuid) THEN PERFORM growth_refuse('GROWTH_NOT_FOUND'); END IF;
  RETURN done;
 END IF;
 SELECT * INTO o FROM growth_work_origins WHERE actor_id=a AND business_id=b AND work_item_id=w AND source_kind='direct';
 IF NOT FOUND THEN PERFORM growth_refuse('GROWTH_NOT_FOUND'); END IF;
 SELECT ps.* INTO sl FROM growth_plan_slots ps JOIN growth_stages st ON st.id=ps.stage_id AND st.actor_id=a
  WHERE ps.actor_id=a AND ps.business_id=b AND ps.id=(p->>'slotId')::uuid AND ps.state='open'
   AND ps.revision=(p->>'slotRevision')::int AND st.plan_revision=(p->>'planRevision')::int FOR UPDATE OF ps;
 IF NOT FOUND OR EXISTS(SELECT FROM growth_plan_slots WHERE work_item_id=w) THEN PERFORM growth_refuse('GROWTH_VERSION_CONFLICT'); END IF;
 IF NOT (o.platform=ANY(sl.platforms)) OR NOT ((p->'targets')?&sl.platforms) OR (p->'targets')-sl.platforms<>'{}'
  THEN PERFORM growth_refuse('GROWTH_PLATFORM_MISMATCH'); END IF;
 FOREACH plat IN ARRAY sl.platforms LOOP
  SELECT * INTO g FROM growth_goals WHERE actor_id=a AND business_id=b AND stage_id=sl.stage_id AND platform=plat ORDER BY version DESC LIMIT 1;
  SELECT * INTO t FROM growth_work_targets WHERE actor_id=a AND business_id=b AND work_item_id=w AND active AND platform=plat;
  IF NOT FOUND OR g.id IS NULL OR g.id IS DISTINCT FROM (p->'targets'->plat->>'goalId')::uuid
   OR g.binding_id IS DISTINCT FROM t.binding_id OR g.weeks=ARRAY[0,0,0,0] OR g.positioning_version_id<>o.brand_version_id
   THEN PERFORM growth_refuse('GROWTH_VERSION_CONFLICT'); END IF;
  PERFORM growth_review_target(a,b,w,plat,(p->'targets'->plat)-'goalId');
  refs:=refs||t.account_project_id;
 END LOOP;
 IF (SELECT count(*) FROM growth_tries WHERE actor_id=a AND state='accepted' AND (target_work_item_id=w OR target_slot_id=sl.id))>1
  THEN PERFORM growth_refuse('GROWTH_TARGET_TAKEN'); END IF;
 SELECT * INTO trial FROM growth_tries WHERE actor_id=a AND state='accepted' AND (target_work_item_id=w OR target_slot_id=sl.id) FOR UPDATE;
 IF p->'trial' IS DISTINCT FROM (CASE WHEN trial.id IS NULL THEN 'null'::jsonb ELSE jsonb_build_object('id',trial.id,'revision',trial.revision) END)
  OR (trial.id IS NOT NULL AND (NOT (trial.platform=ANY(sl.platforms)) OR EXISTS(
   SELECT FROM growth_publications WHERE id=trial.publication_id AND work_item_id=w)))
  THEN PERFORM growth_refuse('GROWTH_VERSION_CONFLICT'); END IF;
 UPDATE growth_plan_slots SET state='taken',work_item_id=w,revision=revision+1,updated_at=clock_timestamp() WHERE id=sl.id;
 UPDATE growth_tries SET target_work_item_id=w,target_slot_id=sl.id,revision=revision+1,updated_at=clock_timestamp() WHERE id=trial.id;
 UPDATE growth_work_origins SET revision=revision+1 WHERE work_item_id=w;
 RETURN growth_work_finish(a,p,'plan_direct',jsonb_build_object('slotId',sl.id,'revision',sl.revision+1,'workItemId',w),
  refs||ARRAY[sl.id,o.brand_version_id]);
END $$;
REVOKE ALL ON FUNCTION public.growth_plan_direct FROM PUBLIC,anon,authenticated,service_role;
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
   WHERE b.account_project_id=root_p.id AND b.actor_id=a AND d.actor_id=a AND p.actor_id=a
    AND (b.ownership='revision' OR (b.ownership='unresolved' AND EXISTS(
      SELECT FROM opc_accounts ac JOIN opc_businesses o ON o.id=ac.business_id AND o.actor_id=a
      JOIN opc_draft_businesses m ON m.draft_id=d.draft_id AND m.business_id=o.id
      JOIN artifact_versions v ON v.id=b.root_source_version_id AND v.project_id<>d.project_id
      JOIN opc_drafts origin ON origin.project_id=v.project_id AND origin.actor_id=a
      JOIN opc_draft_businesses om ON om.draft_id=origin.draft_id AND om.business_id=o.id
      WHERE ac.project_id=b.account_project_id AND ac.actor_id=a
       AND NOT EXISTS(SELECT FROM artifact_versions cv WHERE cv.project_id=d.project_id AND cv.id=o.current_source_version_id)
       AND EXISTS(SELECT FROM artifact_requests h WHERE h.project_id=d.project_id AND h.action='opc_account_inherit' AND h.erased_at IS NOT NULL)
       AND NOT EXISTS(SELECT FROM artifact_requests h WHERE h.project_id=d.project_id AND h.action='report_account' AND h.erased_at IS NULL AND h.response->>'destinationId' IS DISTINCT FROM b.account_project_id::text)
    ))));
  versions:=ARRAY(SELECT id FROM artifact_versions WHERE project_id=ANY(projects) ORDER BY id);
  sessions:=ARRAY(SELECT w.session_id FROM opc_topic_workspaces w WHERE w.actor_id=a AND w.source_version_id=ANY(versions));
  content_ids:=ARRAY(SELECT id FROM opc_content_versions WHERE actor_id=a AND work_item_id=ANY(projects) ORDER BY id);
 ELSIF k='content' THEN
  SELECT * INTO root_c FROM opc_content_versions WHERE id=target AND actor_id=a;
  IF NOT FOUND THEN RAISE EXCEPTION 'CONTENT_NOT_FOUND' USING ERRCODE='42501'; END IF;
  content_ids:=ARRAY(SELECT id FROM opc_content_versions WHERE actor_id=a AND work_item_id=root_c.work_item_id AND kind=root_c.kind);
  deleted:=NOT EXISTS(SELECT 1 FROM opc_content_versions WHERE id=ANY(content_ids) AND erased_at IS NULL);
 ELSE RAISE EXCEPTION 'CONTENT_TARGET_INVALID' USING ERRCODE='22023'; END IF;
 -- Include the exact sessions before discovering turns, raw responses and frozen materials.
 IF k='artifact' THEN
  -- Explicitly approved derivatives are tied to the selected account. Erase only their actual descendants.
  content_ids:=content_ids||ARRAY(
   WITH RECURSIVE linked(id) AS (
    SELECT c.id FROM opc_content_versions c JOIN growth_platform_versions v ON v.id=c.derived_platform_id
    JOIN growth_strategy_bindings l ON l.actor_id=a AND l.id=v.binding_id
    WHERE c.actor_id=a AND v.actor_id=a AND (v.account_project_id=ANY(projects) OR l.effective_version_id=ANY(versions)
     OR l.brand_version_id=ANY(versions) OR l.base_version_id=ANY(versions) OR l.root_version_id=ANY(versions))
    UNION SELECT c.id FROM opc_content_versions c WHERE c.actor_id=a AND c.shared_brand_id=ANY(versions)
    UNION
    SELECT c.id FROM opc_content_versions c JOIN linked ON linked.id=c.source_content_id
     WHERE c.actor_id=a AND c.shared_brand_id IS NOT NULL
   ) SELECT id FROM linked);
  sessions:=sessions||ARRAY(
   SELECT o.shared_session_id FROM growth_work_origins o JOIN growth_strategy_bindings l ON l.id=o.binding_id
   WHERE o.actor_id=a AND (o.work_item_id=ANY(projects) OR o.account_project_id=ANY(projects)
    OR o.brand_version_id=ANY(versions) OR o.working_brand_id=ANY(versions) OR l.effective_version_id=ANY(versions)
    OR EXISTS(SELECT FROM artifact_versions v JOIN opc_drafts d ON d.project_id=v.project_id
      WHERE v.id IN (o.brand_version_id,l.effective_version_id) AND d.actor_id=a AND d.session_id=ANY(sessions)))
   UNION
   SELECT t.target_session_id FROM growth_work_targets t JOIN growth_work_origins o USING(work_item_id)
   JOIN growth_strategy_bindings l ON l.id=t.binding_id JOIN growth_strategy_bindings m ON m.id=o.binding_id
   WHERE t.actor_id=a AND (o.work_item_id=ANY(projects) OR o.account_project_id=ANY(projects)
    OR t.account_project_id=ANY(projects) OR o.brand_version_id=ANY(versions) OR l.effective_version_id=ANY(versions)
    OR m.effective_version_id=ANY(versions) OR EXISTS(SELECT FROM artifact_versions v JOIN opc_drafts d ON d.project_id=v.project_id
      WHERE v.id IN (o.brand_version_id,l.effective_version_id,m.effective_version_id) AND d.actor_id=a AND d.session_id=ANY(sessions)))
  );
 END IF;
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
  UNION SELECT 'work_item',i.work_item_id FROM opc_items i WHERE i.account_project_id=target AND k='artifact'
  UNION SELECT 'work_item',t.work_item_id FROM growth_work_targets t JOIN growth_strategy_bindings l ON l.id=t.binding_id
   WHERE t.actor_id=a AND (t.account_project_id=ANY(projects) OR l.effective_version_id=ANY(versions) OR l.brand_version_id=ANY(versions))
  UNION SELECT 'reference',d.project_id FROM opc_account_strategy_drafts l JOIN opc_drafts d USING(draft_id)
   WHERE k='artifact' AND l.actor_id=a AND d.actor_id=a AND l.account_project_id=target
   AND l.ownership='unresolved' AND NOT d.project_id=ANY(projects)
  UNION SELECT 'reference',r.project_id FROM artifact_work_references r JOIN artifact_projects p ON p.id=r.project_id
   WHERE p.actor_id=a AND r.source_version_id=ANY(versions)
  UNION SELECT 'content',c.id FROM opc_content_versions c WHERE c.actor_id=a AND NOT c.id=ANY(content_ids)
   AND (c.execution_id=ANY(executions) OR c.turn_id=ANY(turn_ids) OR c.id=ANY(refs))
 ) affected;
 -- Use the same field-level provenance for preview and erasure. Keep these details in the confirmation hash.
 IF k IN ('content','artifact') THEN
  WITH removed AS (
   SELECT t.id,t.work_item_id,t.platform FROM growth_work_targets t
   JOIN growth_work_origins o ON o.work_item_id=t.work_item_id
   JOIN growth_strategy_bindings l ON l.id IN (o.binding_id,t.binding_id)
   WHERE t.actor_id=a AND (t.account_project_id=ANY(projects) OR t.work_item_id=ANY(projects)
    OR o.account_project_id=ANY(projects) OR l.brand_version_id=ANY(versions) OR l.effective_version_id=ANY(versions)
    OR l.root_version_id=ANY(versions) OR l.base_version_id=ANY(versions))
  ), lost AS (
   SELECT id FROM growth_strategy_bindings WHERE actor_id=a AND
    (brand_version_id=ANY(versions) OR effective_version_id=ANY(versions)
      OR root_version_id=ANY(versions) OR base_version_id=ANY(versions))
  ), affected AS (
   SELECT v.id,jsonb_build_object('kind','platform_version','id',v.id,'workItemId',v.work_item_id,
    'platform',v.platform,'version',v.version,'published',EXISTS(
     SELECT FROM growth_target_snapshots snap JOIN growth_publications g ON g.id=snap.publication_id
      WHERE snap.platform_version_id=v.id AND g.state='published')) AS item
   FROM growth_platform_versions v WHERE v.actor_id=a AND v.erased_at IS NULL
    AND (v.target_id IN (SELECT id FROM removed) OR v.binding_id IN (SELECT id FROM lost) OR EXISTS(
     SELECT FROM jsonb_each_text(v.dependencies->'sources') d WHERE d.value::uuid=ANY(content_ids)))
   UNION ALL
   SELECT v.id,jsonb_build_object('kind',CASE WHEN carry.kept THEN 'retained_basis'
     WHEN v.dependencies->'priorBindings' ?| ARRAY(SELECT id::text FROM lost) THEN 'retained_revision' ELSE 'retained_rewrite' END,'id',v.id,'workItemId',v.work_item_id,
    'platform',v.platform,'version',v.version)
   FROM growth_platform_versions v
   CROSS JOIN LATERAL (SELECT EXISTS(
    SELECT FROM growth_platform_versions old WHERE old.actor_id=a AND old.target_id=v.target_id AND old.version<v.version
     AND old.binding_id IN (SELECT id FROM lost) AND old.erased_at IS NULL
     AND (old.body=v.body OR (old.description<>'' AND old.description=v.description)
       OR (old.title=v.title AND 'title'=ANY(old.manual)))) AS kept) carry
   WHERE v.actor_id=a AND v.erased_at IS NULL
    AND NOT EXISTS(SELECT FROM removed WHERE id=v.target_id) AND v.binding_id NOT IN (SELECT id FROM lost)
    AND (carry.kept OR v.dependencies->'priorBindings' ?| ARRAY(SELECT id::text FROM lost)
      OR EXISTS(SELECT FROM jsonb_array_elements_text(v.dependencies->'rewritten') d WHERE d::uuid=ANY(content_ids)))
    AND NOT EXISTS(SELECT FROM jsonb_each_text(v.dependencies->'sources') d WHERE d.value::uuid=ANY(content_ids))
   UNION ALL
   SELECT c.id,jsonb_build_object('kind','shared_version','id',c.id,'workItemId',c.work_item_id,
     'part',c.kind,'version',c.version)
   FROM opc_content_versions c WHERE k='artifact' AND c.actor_id=a AND c.erased_at IS NULL
    AND c.shared_brand_id IS NOT NULL AND c.id=ANY(content_ids)
   UNION ALL
   SELECT tr.id,jsonb_build_object('kind','trial','id',tr.id,'workItemId',tr.target_work_item_id,
    'platform',tr.platform,'revision',tr.revision) FROM growth_tries tr
    WHERE tr.actor_id=a AND tr.state='accepted' AND EXISTS(
     SELECT FROM removed t WHERE t.work_item_id=tr.target_work_item_id AND t.platform=tr.platform)
  ) SELECT dependents||coalesce(jsonb_agg(affected.item||CASE WHEN title.value IS NULL THEN '{}'::jsonb
     ELSE jsonb_build_object('workTitle',title.value) END ORDER BY affected.id),'[]'::jsonb)
    INTO dependents FROM affected LEFT JOIN LATERAL (
     SELECT nullif(btrim(coalesce(e.title,pr.work_title)),'') AS value
     FROM artifact_projects pr JOIN opc_items i ON i.work_item_id=pr.id
     LEFT JOIN opc_item_edits e ON e.work_item_id=pr.id
     WHERE pr.id=(affected.item->>'workItemId')::uuid AND pr.actor_id=a AND pr.erased_at IS NULL
      AND pr.content_deleted_at IS NULL AND i.erased_at IS NULL AND opc_source_allowed(a,i.source_version_id)
      AND NOT EXISTS(SELECT FROM opc_work_ui ui WHERE ui.actor_id=a AND ui.work_item_id=pr.id AND ui.deleted)
    ) title ON true;
 END IF;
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

-- Clear copied text without removing version identities, allowing the original lock to survive.
CREATE OR REPLACE FUNCTION public.growth_scrub_derived_versions()
 RETURNS trigger LANGUAGE plpgsql SET search_path=public,pg_temp AS $$
DECLARE redacted uuid[];
BEGIN
 WITH cleared AS (
  UPDATE growth_platform_versions v SET title=NULL,body=NULL,description=NULL,assets=NULL,dependencies=NULL,manual=NULL,binding_id=NULL,erased_at=NEW.erased_at
   WHERE v.actor_id=NEW.actor_id AND v.work_item_id=NEW.work_item_id AND v.erased_at IS NULL
    AND EXISTS(SELECT FROM jsonb_each_text(v.dependencies->'sources') d WHERE d.value=NEW.id::text) RETURNING id
 ) SELECT coalesce(array_agg(id),'{}') INTO redacted FROM cleared;
 UPDATE growth_requests SET deleted=true,business_id=NULL,command=NULL,input_hash=NULL,result=NULL,object_ids='{}',created_at=NULL
 WHERE actor_id=NEW.actor_id AND durable AND NOT deleted AND object_ids && (redacted||NEW.id);
 RETURN NULL;
END $$;
REVOKE ALL ON FUNCTION public.growth_scrub_derived_versions FROM PUBLIC,anon,authenticated,service_role;
CREATE OR REPLACE TRIGGER growth_scrub_derived_versions AFTER UPDATE OF erased_at ON public.opc_content_versions
 FOR EACH ROW WHEN (OLD.shared_brand_id IS NOT NULL AND OLD.erased_at IS NULL AND NEW.erased_at IS NOT NULL)
 EXECUTE FUNCTION public.growth_scrub_derived_versions();

-- Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved.
-- Internal read model only. No writes, billing, network calls or reservation of a batch.
-- Append material in the same audience. No existing turn, stamp or request may be reused.
CREATE OR REPLACE FUNCTION public.growth_refresh_material(a uuid,sid uuid)
 RETURNS void LANGUAGE plpgsql SET search_path=public,pg_temp AS $$
DECLARE s runtime_sessions; n bigint; stamp jsonb; sources uuid[]; req uuid:=gen_random_uuid();
BEGIN
 SELECT * INTO s FROM runtime_sessions WHERE id=sid AND actor_id=a AND active_turn_id IS NULL
  AND erased_at IS NULL AND content_deleted_at IS NULL AND work_material_stamp IS NOT NULL FOR UPDATE;
 -- The old report may be gone. Authorize the exact session against the newly confirmed basis.
 IF NOT FOUND OR NOT EXISTS(SELECT FROM growth_session_basis(a,s.scope) x WHERE x.sid=s.id)
  OR NOT coalesce(bill2_scope_allowed(a,s.scope),false)
 THEN PERFORM growth_refuse('GROWTH_VERSION_CONFLICT'); END IF;
 n:=(s.work_material_stamp->>'revision')::bigint;
 IF NOT EXISTS(SELECT FROM runtime_scope_material m WHERE m.session_id=sid AND m.revision=n AND NOT m.revoked
  AND m.erased_at IS NULL AND m.content_hash=s.work_material_stamp->>'hash')
 THEN PERFORM growth_refuse('GROWTH_NOT_FOUND'); END IF;
 PERFORM set_config('graylum.material_refresh',req::text,true);
 stamp:=runtime_material(a,sid,'save',req,n,growth_session_material(a,s.scope));
 PERFORM set_config('graylum.material_refresh','',true);
 SELECT array_agg(DISTINCT d.session_id ORDER BY d.session_id) INTO sources
 FROM growth_session_basis(a,s.scope) x JOIN growth_work_origins o ON o.actor_id=a AND o.work_item_id::text=s.scope->>'workItemId'
 JOIN opc_items i ON i.work_item_id=o.work_item_id
 JOIN artifact_versions v ON v.id IN (x.source_id,o.brand_version_id,i.source_version_id)
 JOIN opc_drafts d ON d.project_id=v.project_id AND d.actor_id=a;
 IF coalesce(cardinality(sources),0) NOT BETWEEN 1 AND 3 THEN PERFORM growth_refuse('GROWTH_NOT_FOUND'); END IF;
 UPDATE runtime_sessions SET work_basis_sessions=sources,
  work_material_stamp=jsonb_build_object('revision',stamp->'revision','hash',stamp->'hash')
 WHERE actor_id=a AND id=sid;
END $$;
REVOKE ALL ON FUNCTION public.growth_refresh_material FROM PUBLIC,anon,authenticated,service_role;

-- NULL means the session is neither usable nor an owned, explicitly deleted conversation.
CREATE OR REPLACE FUNCTION public.growth_basis_reopen(a uuid,sid uuid,sc jsonb)
 RETURNS boolean LANGUAGE sql STABLE SET search_path=public,pg_temp AS $$
 SELECT CASE WHEN s.scope IS NULL AND s.erased_at IS NOT NULL AND s.content_deleted_at IS NOT NULL
    AND s.active_turn_id IS NULL THEN true
   WHEN s.scope=sc AND s.erased_at IS NULL AND s.content_deleted_at IS NULL AND s.work_material_stamp IS NOT NULL THEN false END
 FROM runtime_sessions s WHERE s.actor_id=a AND s.id=sid
$$;
REVOKE ALL ON FUNCTION public.growth_basis_reopen FROM PUBLIC,anon,authenticated,service_role;

-- Called only after recomputing the review under the work lock and changing the binding.
CREATE OR REPLACE FUNCTION public.growth_resume_basis(a uuid,w uuid,sid uuid,basis jsonb)
 RETURNS uuid LANGUAGE plpgsql SET search_path=public,pg_temp AS $$
DECLARE sc jsonb; fresh uuid:=gen_random_uuid(); t growth_work_targets;
BEGIN
 IF basis->'reopen'='false' THEN
  PERFORM growth_refresh_material(a,sid);
  RETURN sid;
 END IF;
 IF growth_basis_reopen(a,sid,NULL) IS NOT TRUE THEN PERFORM growth_refuse('GROWTH_VERSION_CONFLICT'); END IF;
 SELECT jsonb_build_object('kind','work_item','projectId',account_project_id,'workItemId',w)
  INTO STRICT sc FROM growth_work_origins WHERE actor_id=a AND work_item_id=w;
 IF basis?'targetId' THEN
  UPDATE growth_work_targets SET target_session_id=fresh WHERE actor_id=a AND work_item_id=w
   AND id=(basis->>'targetId')::uuid AND target_session_id=sid AND active RETURNING * INTO STRICT t;
  sc:=sc||jsonb_build_object('audience','target','accountProjectId',t.account_project_id,'platform',t.platform);
 ELSE
  UPDATE growth_work_origins SET shared_session_id=fresh WHERE actor_id=a AND work_item_id=w AND shared_session_id=sid;
  IF NOT FOUND THEN PERFORM growth_refuse('GROWTH_VERSION_CONFLICT'); END IF;
  sc:=sc||jsonb_build_object('audience','shared');
 END IF;
 RETURN growth_open_session(a,sc);
END $$;
REVOKE ALL ON FUNCTION public.growth_resume_basis FROM PUBLIC,anon,authenticated,service_role;

CREATE OR REPLACE FUNCTION public.growth_basis_fields(prev uuid,cur uuid)
 RETURNS jsonb LANGUAGE sql STABLE SET search_path=public,pg_temp AS $$
 SELECT coalesce(jsonb_agg(coalesce(y->>'title',x->>'title',y->>'field',x->>'field')
  ORDER BY coalesce(y->>'step',x->>'step'),coalesce(y->>'field',x->>'field')),'[]')
 FROM jsonb_array_elements(growth_position_fields(prev)) x FULL JOIN jsonb_array_elements(growth_position_fields(cur)) y
 ON x->>'step'=y->>'step' AND x->>'field'=y->>'field'
 WHERE x->'value' IS DISTINCT FROM y->'value' OR x->'schema' IS DISTINCT FROM y->'schema'
$$;
REVOKE ALL ON FUNCTION public.growth_basis_fields FROM PUBLIC,anon,authenticated,service_role;

CREATE OR REPLACE FUNCTION public.growth_target_preparation(a uuid,b uuid,w uuid)
 RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE o growth_work_origins; t growth_work_targets; v growth_platform_versions; g growth_publications;
 shared jsonb; proposed uuid; basis jsonb; reason text; state text; refs jsonb; rows jsonb:='[]'; src uuid; sc jsonb; reopen boolean; old_ok boolean;
BEGIN
 SELECT x.* INTO o FROM growth_work_origins x
 JOIN opc_items i ON i.work_item_id=x.work_item_id AND i.account_project_id=x.account_project_id
 JOIN opc_accounts ac ON ac.project_id=x.account_project_id AND ac.actor_id=a AND ac.business_id=b
 JOIN opc_businesses biz ON biz.id=b AND biz.actor_id=a
 JOIN artifact_projects pr ON pr.id=w AND pr.actor_id=a
 WHERE x.actor_id=a AND x.business_id=b AND x.work_item_id=w
  AND biz.archived_at IS NULL AND biz.erased_at IS NULL AND ac.erased_at IS NULL AND i.erased_at IS NULL
  AND pr.erased_at IS NULL AND pr.content_deleted_at IS NULL AND opc_source_allowed(a,i.source_version_id)
  AND growth_position_source(a,b,x.brand_version_id) AND publish_monitor_actor_open(a)
  AND NOT EXISTS(SELECT FROM opc_work_ui ui WHERE ui.actor_id=a AND ui.work_item_id=w AND ui.deleted);
 IF NOT FOUND THEN PERFORM growth_refuse('GROWTH_NOT_FOUND'); END IF;
 SELECT current_source_version_id INTO proposed FROM opc_businesses WHERE id=b AND actor_id=a;
 sc:=jsonb_build_object('kind','work_item','projectId',o.account_project_id,'workItemId',w);
 reopen:=growth_basis_reopen(a,o.shared_session_id,sc||jsonb_build_object('audience','shared'));
 old_ok:=growth_position_source(a,b,coalesce(o.working_brand_id,o.brand_version_id))
   AND growth_session_read_source(a,o.shared_session_id) IS NOT NULL;
 IF proposed<>coalesce(o.working_brand_id,o.brand_version_id) AND growth_position_source(a,b,proposed)
   AND reopen IS NOT NULL THEN
  shared:=jsonb_build_object('workItemId',w,'manifestRevision',o.revision,'sessionId',o.shared_session_id,
   'currentId',coalesce(o.working_brand_id,o.brand_version_id),'proposedId',proposed,
   'reopen',reopen,'oldAvailable',old_ok,
   'changedFields',growth_basis_fields(CASE WHEN old_ok THEN coalesce(o.working_brand_id,o.brand_version_id) END,proposed),
   'versions',(SELECT jsonb_object_agg(kind,latest) FROM (SELECT kind,max(version) latest FROM opc_content_versions
     WHERE actor_id=a AND work_item_id=w AND erased_at IS NULL GROUP BY kind) q));
  shared:=shared||jsonb_build_object('previewHash',encode(sha256(convert_to(shared::text,'UTF8')),'hex'));
 END IF;
 FOR t IN SELECT * FROM growth_work_targets WHERE actor_id=a AND business_id=b AND work_item_id=w AND active ORDER BY platform,id LOOP
  -- Only a live reference to this account may disclose even the revision or lock metadata.
  SELECT growth_session_read_source(a,s.id) INTO src FROM runtime_sessions s
   WHERE s.actor_id=a AND s.id=t.target_session_id AND bill2_scope_allowed(a,s.scope);
  reopen:=growth_basis_reopen(a,t.target_session_id,sc||jsonb_build_object(
    'audience','target','platform',t.platform,'accountProjectId',t.account_project_id));
  -- Without a readable session show only recovery for the same owned account with a valid replacement.
  IF src IS NULL AND (reopen IS NULL OR NOT EXISTS(SELECT FROM growth_strategy_bindings cur
    WHERE cur.actor_id=a AND cur.business_id=b AND cur.account_project_id=t.account_project_id
     AND cur.platform=t.platform AND cur.current AND (cur.id<>t.binding_id OR reopen) AND growth_position_valid(a,b,t.account_project_id,cur.id)))
   THEN CONTINUE; END IF;
  SELECT p.* INTO g FROM growth_target_snapshots snap JOIN growth_publications p ON p.id=snap.publication_id
   WHERE snap.actor_id=a AND snap.business_id=b AND snap.work_item_id=w AND snap.target_id=t.id AND snap.batch=t.batch;
  reason:=CASE WHEN g.state IN ('pending','unknown') AND g.cancel_requested_at IS NOT NULL THEN 'cancelling'
    WHEN g.state IN ('published','pending','unknown') THEN g.state
    WHEN growth_target_locked(w,t.platform) THEN 'historical' END;
  SELECT * INTO v FROM growth_platform_versions
   WHERE actor_id=a AND business_id=b AND work_item_id=w AND target_id=t.id AND id=t.selected_id;
  state:=CASE
   WHEN reason IS NOT NULL THEN 'locked'
   WHEN reopen OR NOT growth_position_valid(a,b,t.account_project_id,t.binding_id) THEN 'position'
   WHEN v.id IS NULL THEN CASE WHEN t.form='video' THEN 'script' ELSE 'draft' END
   WHEN growth_platform_allowed(a,v.id) IS NOT TRUE OR v.binding_id<>t.binding_id OR v.form<>t.form THEN 'unavailable'
   WHEN v.status<>'final' OR cardinality(growth_review_fields(v))>0 THEN 'draft'
   WHEN growth_media_allowed(t,v.assets) IS NOT TRUE THEN 'media'
   ELSE 'ready' END;
  basis:=NULL;
  IF state='position' OR (reason='published' AND growth_fork_published(w,t.id,t.selected_id)
    AND (reopen OR NOT growth_position_valid(a,b,t.account_project_id,t.binding_id))) THEN
   old_ok:=src IS NOT NULL AND EXISTS(SELECT FROM growth_strategy_bindings l WHERE l.id=t.binding_id
     AND growth_position_source(a,b,l.effective_version_id) AND growth_position_source(a,b,l.brand_version_id));
   -- Only include identifiers and modes, never another platform's independent material.
   SELECT jsonb_build_object('accountId',t.account_project_id,'targetId',t.id,'manifestRevision',o.revision,
    'targetRevision',t.revision,'selectedId',t.selected_id,'batch',t.batch,
    'workItemId',w,'sessionId',t.target_session_id,'form',t.form,'reason',reason,
    'reopen',reopen,'oldAvailable',old_ok,
    'version',v.version,'available',old_ok AND coalesce(growth_platform_text_allowed(a,v.id),false),
    'changedFields',CASE WHEN cur.id IS NOT NULL THEN growth_basis_fields(CASE WHEN old_ok THEN prev.effective_version_id END,cur.effective_version_id) END,
    'current',jsonb_build_object('bindingId',prev.id,'mode',prev.mode,'brandId',prev.brand_version_id,
      'effectiveId',prev.effective_version_id,'revision',prev.seq),
    'proposed',CASE WHEN cur.id IS NOT NULL THEN jsonb_build_object('bindingId',cur.id,'mode',cur.mode,
      'brandId',cur.brand_version_id,'effectiveId',cur.effective_version_id,'revision',cur.seq) END)
    INTO basis FROM growth_strategy_bindings prev
    LEFT JOIN growth_strategy_bindings cur ON cur.business_id=b AND cur.actor_id=a AND cur.account_project_id=t.account_project_id
      AND cur.platform=t.platform AND cur.current AND growth_position_valid(a,b,t.account_project_id,cur.id)
    WHERE prev.id=t.binding_id AND prev.actor_id=a AND prev.business_id=b AND prev.account_project_id=t.account_project_id
      AND prev.platform=t.platform AND reopen IS NOT NULL;
   IF basis IS NOT NULL THEN
    basis:=basis||jsonb_build_object('previewHash',encode(sha256(convert_to(basis::text,'UTF8')),'hex'));
   END IF;
  END IF;
  refs:=CASE WHEN state='ready' THEN jsonb_build_object('businessId',b,'workItemId',w,'manifestRevision',o.revision,
    'targetId',t.id,'targetRevision',t.revision,'selectedId',v.id,'batch',t.batch) END;
  rows:=rows||jsonb_build_array(jsonb_build_object('platform',t.platform,'form',t.form,'accountId',t.account_project_id,
   'targetId',t.id,'state',state,'reason',reason,'confirmation',refs,'version',v.version,
   'publicationId',g.id,'basisReview',basis));
 END LOOP;
 RETURN jsonb_build_object('version',1,'workItemId',w,'manifestRevision',o.revision,'targets',rows,'sharedReview',shared);
END $$;
REVOKE ALL ON FUNCTION public.growth_target_preparation FROM PUBLIC,anon,authenticated,service_role;
-- A revoked source prevents drafting but does not conceal pending attempts from their owner.
-- List only the attempt keys. The receipt independently authorizes every disclosure of content.
CREATE OR REPLACE FUNCTION public.growth_attempts(a uuid,b uuid,w uuid,prior uuid DEFAULT NULL)
 RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE cutoff timestamptz; result_data jsonb;
BEGIN
 IF NOT publish_monitor_actor_open(a) OR NOT EXISTS(
  SELECT FROM growth_work_origins o JOIN opc_businesses biz ON biz.id=o.business_id AND biz.actor_id=o.actor_id
   WHERE o.actor_id=a AND o.business_id=b AND o.work_item_id=w AND biz.archived_at IS NULL AND biz.erased_at IS NULL)
 THEN PERFORM growth_refuse('GROWTH_NOT_FOUND'); END IF;
 IF prior IS NOT NULL THEN
  SELECT confirmed_at INTO cutoff FROM growth_target_snapshots WHERE actor_id=a AND business_id=b AND work_item_id=w AND publication_id=prior;
  IF NOT FOUND THEN PERFORM growth_refuse('GROWTH_NOT_FOUND'); END IF;
 END IF;
 WITH page AS (
  SELECT s.publication_id,s.confirmed_at,s.platform,s.batch,s.kind,s.scheduled_at,g.state,g.cancel_requested_at,g.outcome_at
   FROM growth_target_snapshots s JOIN growth_publications g ON g.id=s.publication_id
   WHERE s.actor_id=a AND s.business_id=b AND s.work_item_id=w
     AND (prior IS NULL OR (s.confirmed_at,s.publication_id)<(cutoff,prior))
   ORDER BY s.confirmed_at DESC,s.publication_id DESC LIMIT 51
 ), ranked AS (
  SELECT *,row_number() OVER(ORDER BY confirmed_at DESC,publication_id DESC) AS rn FROM page
 )
 SELECT jsonb_build_object('attempts',coalesce(jsonb_agg(jsonb_build_object('publicationId',publication_id,
  'platform',platform,'batch',batch,'simulated',true,'kind',kind,'confirmedAt',confirmed_at,
  'scheduledAt',scheduled_at,'state',state,'cancelRequestedAt',cancel_requested_at,'resolvedAt',outcome_at)
  ORDER BY rn) FILTER(WHERE rn<=50),'[]'::jsonb),'more',count(*)>50) INTO result_data FROM ranked;
 RETURN result_data;
END $$;
REVOKE ALL ON FUNCTION public.growth_attempts FROM PUBLIC,anon,authenticated,service_role;
CREATE OR REPLACE FUNCTION public.growth_shared_basis(a uuid,p jsonb)
 RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE w uuid:=(p->>'workItemId')::uuid; b uuid:=(p->>'businessId')::uuid; done jsonb; basis jsonb;
 sid uuid; brand uuid; r int;
BEGIN
 IF p-ARRAY['businessId','workItemId','requestId','manifestRevision','previewHash','confirmed']<>'{}'
   OR p->'confirmed' IS DISTINCT FROM 'true'::jsonb OR coalesce(p->>'previewHash','')!~'^[0-9a-f]{64}$'
 THEN PERFORM growth_refuse('GROWTH_INPUT_INVALID'); END IF;
 done:=growth_work_begin(a,p,'shared_basis');
 IF done IS NOT NULL THEN
  IF growth_session_read_source(a,(done->>'sessionId')::uuid) IS NULL THEN PERFORM growth_refuse('GROWTH_NOT_FOUND'); END IF;
  RETURN done;
 END IF;
 basis:=growth_target_preparation(a,b,w)->'sharedReview';
 IF basis->>'previewHash' IS DISTINCT FROM p->>'previewHash' THEN PERFORM growth_refuse('GROWTH_VERSION_CONFLICT'); END IF;
 brand:=(basis->>'proposedId')::uuid;
 UPDATE growth_work_origins SET working_brand_id=brand,revision=revision+1 WHERE work_item_id=w
  RETURNING shared_session_id,revision INTO sid,r;
 sid:=growth_resume_basis(a,w,sid,basis);
 RETURN growth_work_finish(a,p,'shared_basis',jsonb_build_object('manifestRevision',r,'sessionId',sid),
  CASE WHEN basis->'oldAvailable'='true' THEN ARRAY[brand,sid,(basis->>'currentId')::uuid] ELSE ARRAY[brand,sid] END);
END $$;
REVOKE ALL ON FUNCTION public.growth_shared_basis FROM PUBLIC,anon,authenticated,service_role;

-- The user may only request cancellation. Evidence of a result is accepted by the private processor alone.
CREATE OR REPLACE FUNCTION public.growth_request_cancel(a uuid,p jsonb)
 RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
BEGIN
 IF p-ARRAY['businessId','workItemId','requestId','publicationId','revision']<>'{}'
 THEN PERFORM growth_refuse('GROWTH_INPUT_INVALID'); END IF;
 RETURN growth_resolve_target(a,p||jsonb_build_object('event','cancel'));
END $$;
REVOKE ALL ON FUNCTION public.growth_request_cancel FROM PUBLIC,anon,authenticated,service_role;

-- Erasing an earlier binding must not cascade through a later draft's previous_id.
-- Keep a tombstone for a historical version whose target has since adopted another binding.
CREATE OR REPLACE FUNCTION public.growth_scrub_old_binding()
 RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
BEGIN
 UPDATE growth_platform_versions v SET title=NULL,body=NULL,description=NULL,assets=NULL,dependencies=NULL,manual=NULL,
   binding_id=NULL,erased_at=clock_timestamp()
 WHERE v.actor_id=OLD.actor_id AND v.binding_id=OLD.id AND v.erased_at IS NULL
  AND EXISTS(SELECT FROM growth_work_targets t WHERE t.id=v.target_id AND t.binding_id<>OLD.id);
 RETURN OLD;
END $$;
REVOKE ALL ON FUNCTION public.growth_scrub_old_binding FROM PUBLIC,anon,authenticated,service_role;
CREATE OR REPLACE TRIGGER growth_scrub_old_binding BEFORE DELETE ON public.growth_strategy_bindings
 FOR EACH ROW EXECUTE FUNCTION public.growth_scrub_old_binding();
-- Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved.
-- A new work holds only a provenance pointer. No message, script proof, schedule or plan slot travels with it.
CREATE UNIQUE INDEX IF NOT EXISTS growth_parent_version_owner
 ON public.growth_platform_versions(actor_id,business_id,work_item_id,id);
ALTER TABLE public.growth_work_origins ADD COLUMN IF NOT EXISTS parent_work_id uuid,
 ADD COLUMN IF NOT EXISTS parent_version_id uuid,ADD COLUMN IF NOT EXISTS derivation text;
DO $$ BEGIN
 IF NOT EXISTS(SELECT FROM pg_constraint WHERE conrelid='public.growth_work_origins'::regclass AND conname='growth_parent_version') THEN
  ALTER TABLE public.growth_work_origins ADD CONSTRAINT growth_parent_version
   FOREIGN KEY(actor_id,business_id,parent_work_id,parent_version_id)
   REFERENCES public.growth_platform_versions(actor_id,business_id,work_item_id,id) ON DELETE SET NULL (parent_work_id,parent_version_id),
   ADD CONSTRAINT growth_parent_shape CHECK((parent_work_id IS NULL)=(parent_version_id IS NULL)
    AND (parent_work_id IS NULL OR (derivation IS NOT NULL AND parent_work_id<>work_item_id))
    AND (derivation IS NULL OR (derivation IN ('copy','angle','split') AND source_kind='direct')));
 END IF;
END $$;

CREATE OR REPLACE FUNCTION public.growth_derive_work(a uuid,p jsonb)
 RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE w uuid:=(p->>'workItemId')::uuid; b uuid:=(p->>'businessId')::uuid; v growth_platform_versions;
 t growth_work_targets; child growth_work_origins; done jsonb; req uuid:=gen_random_uuid(); cmd jsonb:=p->'child';
BEGIN
 IF p-ARRAY['requestId','businessId','workItemId','manifestRevision','targetId','targetRevision','versionId','action','child']<>'{}'
  OR coalesce(p->>'action','') NOT IN ('copy','angle','split') OR jsonb_typeof(cmd) IS DISTINCT FROM 'object'
  OR cmd-ARRAY['primary','title','forms','previewHash']<>'{}' OR octet_length(p::text)>8192
 THEN PERFORM growth_refuse('GROWTH_INPUT_INVALID'); END IF;
 done:=growth_work_begin(a,p,'derive_work');
 IF done IS NOT NULL THEN
  SELECT * INTO child FROM growth_work_origins WHERE actor_id=a AND business_id=b
   AND work_item_id=(done->>'workItemId')::uuid AND parent_work_id=w AND parent_version_id=(p->>'versionId')::uuid;
  IF NOT FOUND OR NOT coalesce(bill2_scope_allowed(a,growth_default_scope(a,child.account_project_id,child.work_item_id)),false)
   OR growth_platform_allowed(a,child.parent_version_id) IS NOT TRUE THEN PERFORM growth_refuse('GROWTH_NOT_FOUND'); END IF;
  RETURN done;
 END IF;
 SELECT * INTO t FROM growth_work_targets WHERE actor_id=a AND business_id=b AND work_item_id=w AND id=(p->>'targetId')::uuid FOR UPDATE;
 IF NOT FOUND THEN PERFORM growth_refuse('GROWTH_NOT_FOUND'); END IF;
 IF t.revision IS DISTINCT FROM (p->>'targetRevision')::int THEN PERFORM growth_refuse('GROWTH_VERSION_CONFLICT'); END IF;
 SELECT * INTO v FROM growth_platform_versions WHERE id=(p->>'versionId')::uuid AND target_id=t.id AND actor_id=a AND business_id=b;
 IF NOT FOUND OR growth_platform_allowed(a,v.id) IS NOT TRUE THEN PERFORM growth_refuse('GROWTH_NOT_FOUND'); END IF;
 done:=growth_work_create(a,cmd||jsonb_build_object('businessId',b,'requestId',req));
 UPDATE growth_work_origins SET parent_work_id=w,parent_version_id=v.id,derivation=p->>'action'
  WHERE actor_id=a AND business_id=b AND request_id=req AND work_item_id=(done->>'workItemId')::uuid RETURNING * INTO STRICT child;
 RETURN growth_work_finish(a,p,'derive_work',done,ARRAY[v.id,t.account_project_id,child.work_item_id,child.account_project_id,child.brand_version_id]);
END $$;
REVOKE ALL ON FUNCTION public.growth_derive_work FROM PUBLIC,anon,authenticated,service_role;
-- Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved.
-- Internal, no grants. Only a never-used direct item is mapped by this first path.
-- Other histories retain their contract and locks until their specific evidence is resolved.
ALTER TABLE public.growth_work_origins ADD COLUMN IF NOT EXISTS legacy_plan_id uuid,
 ADD COLUMN IF NOT EXISTS legacy_item_key uuid;
CREATE OR REPLACE FUNCTION public.growth_legacy_preview(a uuid,b uuid,w uuid)
 RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE i opc_items; ac opc_accounts; bind growth_strategy_bindings; form text; old_title text; reason text;
 profile uuid; result jsonb; legacy_id uuid;
BEGIN
 SELECT wi.* INTO i FROM opc_items wi JOIN artifact_projects pr ON pr.id=wi.work_item_id AND pr.actor_id=a
 JOIN opc_accounts acct ON acct.project_id=wi.account_project_id AND acct.actor_id=a AND acct.business_id=b
 JOIN opc_businesses biz ON biz.actor_id=a AND biz.id=b
 WHERE wi.work_item_id=w AND pr.source_project_id=acct.project_id AND pr.erased_at IS NULL AND pr.content_deleted_at IS NULL
  AND wi.erased_at IS NULL AND acct.erased_at IS NULL AND biz.archived_at IS NULL AND biz.erased_at IS NULL
  AND NOT EXISTS(SELECT FROM opc_work_ui ui WHERE ui.work_item_id=w AND ui.actor_id=a AND ui.deleted)
  AND opc_source_allowed(a,wi.source_version_id) AND publish_monitor_actor_open(a);
 IF NOT FOUND THEN PERFORM growth_refuse('GROWTH_NOT_FOUND'); END IF;
 IF EXISTS(SELECT FROM growth_work_origins WHERE work_item_id=w) THEN PERFORM growth_refuse('GROWTH_VERSION_CONFLICT'); END IF;
 SELECT * INTO STRICT ac FROM opc_accounts WHERE actor_id=a AND business_id=b AND project_id=i.account_project_id;
 SELECT * INTO bind FROM growth_strategy_bindings WHERE actor_id=a AND business_id=b AND account_project_id=ac.project_id AND current;
 SELECT id INTO profile FROM growth_account_profile_versions WHERE actor_id=a AND business_id=b AND account_project_id=ac.project_id
  ORDER BY seq DESC LIMIT 1;
 form:=opc_item_content_type(w);
 -- The original entry, never the current editable work title.
 SELECT nullif(btrim(entry->>'title'),'') INTO old_title FROM opc_plans p
  JOIN opc_drafts d ON d.draft_id=p.draft_id AND d.actor_id=a JOIN opc_draft_businesses m ON m.draft_id=d.draft_id AND m.business_id=b
  CROSS JOIN LATERAL jsonb_array_elements(p.body) entry
  WHERE p.id=i.plan_id AND entry->>'id'=i.item_key::text AND entry->>'platform'=ac.platform AND entry->>'account'=ac.account_key;
 SELECT s.id INTO legacy_id FROM runtime_sessions s WHERE s.actor_id=a AND s.start_request_id=w AND s.erased_at IS NULL
  AND s.content_deleted_at IS NULL AND s.active_turn_id IS NULL AND NOT s.work_mapping_closed AND s.scope=jsonb_build_object('kind','work_item','workItemId',w,'projectId',ac.project_id);
 reason:=CASE
  WHEN ac.platform NOT IN ('youtube','instagram','tiktok','x') THEN 'legacy-platform'
  WHEN EXISTS(SELECT FROM social_posts WHERE work_item_id=w) OR EXISTS(SELECT FROM social_publish_jobs WHERE work_item_id=w)
    OR EXISTS(SELECT FROM growth_publications WHERE work_item_id=w)
   THEN 'history-locked'
  WHEN EXISTS(SELECT FROM growth_plan_slots WHERE work_item_id=w) OR EXISTS(SELECT FROM growth_tries WHERE target_work_item_id=w)
   THEN 'plan-history'
  WHEN bind.id IS NULL OR NOT growth_position_valid(a,b,ac.project_id,bind.id) OR i.source_version_id IS DISTINCT FROM bind.effective_version_id
   THEN 'source-changed'
  WHEN old_title IS NULL OR length(old_title)>200 THEN 'unknown-title'
  WHEN form IS NULL OR form NOT IN ('article','image_text','video') OR (ac.platform IN ('youtube','tiktok') AND form<>'video')
   OR (ac.platform='instagram' AND form='article') THEN 'unknown-form'
  WHEN EXISTS(SELECT FROM opc_content_versions WHERE work_item_id=w) THEN 'content-history'
  WHEN legacy_id IS NULL OR EXISTS(SELECT FROM runtime_sessions s WHERE s.actor_id=a AND s.scope->>'workItemId'=w::text AND s.id<>legacy_id)
    OR EXISTS(SELECT FROM session_messages WHERE session_id=legacy_id) OR EXISTS(SELECT FROM turns WHERE session_id=legacy_id)
    OR EXISTS(SELECT FROM opc_item_edits WHERE work_item_id=w) THEN 'conversation-history'
 END;
 result:=jsonb_build_object('workItemId',w,'businessId',b,'accountId',ac.project_id,'accountRevision',ac.revision,
   'bindingId',bind.id,'sourceId',i.source_version_id,'brandId',bind.brand_version_id,'profileId',profile,'platform',ac.platform,
   'audience',CASE WHEN bind.mode='follow' THEN 'shared' ELSE 'target' END,'form',form,'originalTitle',old_title,
   'legacySession',legacy_id,'plannedDate',(SELECT planned_date FROM opc_publication_ui WHERE actor_id=a AND work_item_id=w),
   'planId',i.plan_id,'itemKey',i.item_key,'reason',reason);
 RETURN result||jsonb_build_object('previewHash',encode(sha256(convert_to(result::text,'utf8')),'hex'));
END $$;
REVOKE ALL ON FUNCTION public.growth_legacy_preview FROM PUBLIC,anon,authenticated,service_role;
CREATE OR REPLACE FUNCTION public.growth_map_direct(a uuid,p jsonb)
 RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE w uuid:=(p->>'workItemId')::uuid; b uuid:=(p->>'businessId')::uuid;
 done jsonb; inv jsonb; c uuid; sc jsonb; o growth_work_origins;
BEGIN
 IF p->'confirmed' IS DISTINCT FROM 'true'::jsonb OR p-ARRAY['requestId','businessId','workItemId','previewHash','confirmed']<>'{}' OR jsonb_typeof(p->'previewHash') IS DISTINCT FROM 'string'
  THEN PERFORM growth_refuse('GROWTH_INPUT_INVALID'); END IF;
 PERFORM 1 FROM opc_items i JOIN opc_accounts ac ON ac.project_id=i.account_project_id AND ac.business_id=b AND ac.actor_id=a
  WHERE i.work_item_id=w FOR NO KEY UPDATE OF i;
 IF NOT FOUND THEN PERFORM growth_refuse('GROWTH_NOT_FOUND'); END IF;
 PERFORM growth_position_lock(a,b);
 done:=growth_begin(a,p,'map_direct');
 PERFORM growth_copy_access(a,b,w);
 IF done IS NOT NULL THEN
  SELECT * INTO o FROM growth_work_origins WHERE work_item_id=w AND actor_id=a AND business_id=b AND request_id=(p->>'requestId')::uuid;
  IF NOT FOUND OR NOT coalesce(bill2_scope_allowed(a,growth_default_scope(a,o.account_project_id,w)),false)
   THEN PERFORM growth_refuse('GROWTH_NOT_FOUND'); END IF;
  RETURN done;
 END IF;
 PERFORM report_membership_check(a);
 inv:=growth_legacy_preview(a,b,w);
 IF inv->>'reason' IS NOT NULL OR inv->>'previewHash' IS DISTINCT FROM p->>'previewHash'
  THEN PERFORM growth_refuse('GROWTH_VERSION_CONFLICT'); END IF;
 c:=(inv->>'accountId')::uuid;
 UPDATE runtime_sessions SET work_mapping_closed=true WHERE id=(inv->>'legacySession')::uuid
  AND actor_id=a AND active_turn_id IS NULL AND content_deleted_at IS NULL AND erased_at IS NULL AND NOT work_mapping_closed;
 IF NOT FOUND THEN PERFORM growth_refuse('GROWTH_VERSION_CONFLICT'); END IF;
 INSERT INTO growth_work_origins(actor_id,business_id,work_item_id,account_project_id,platform,brand_version_id,binding_id,
  profile_id,form,audience,shared_session_id,request_id,source_kind,original_title,legacy_plan_id,legacy_item_key)
 VALUES(a,b,w,c,inv->>'platform',(inv->>'brandId')::uuid,(inv->>'bindingId')::uuid,(inv->>'profileId')::uuid,
  inv->>'form',inv->>'audience',gen_random_uuid(),(p->>'requestId')::uuid,'direct',inv->>'originalTitle',
  (inv->>'planId')::uuid,(inv->>'itemKey')::uuid);
 INSERT INTO growth_work_targets(actor_id,business_id,work_item_id,account_project_id,platform,form,binding_id,target_session_id)
 VALUES(a,b,w,c,inv->>'platform',inv->>'form',(inv->>'bindingId')::uuid,gen_random_uuid());
 sc:=jsonb_build_object('kind','work_item','projectId',c,'workItemId',w);
 PERFORM growth_open_session(a,sc||jsonb_build_object('audience','shared'));
 PERFORM growth_open_session(a,sc||jsonb_build_object('audience','target','accountProjectId',c,'platform',inv->>'platform'));
 RETURN growth_work_finish(a,p,'map_direct',jsonb_build_object('workItemId',w),
  ARRAY[c,(inv->>'sourceId')::uuid,(inv->>'brandId')::uuid]);
END $$;
REVOKE ALL ON FUNCTION public.growth_map_direct FROM PUBLIC,anon,authenticated,service_role;

-- Only the explicitly selected, still-authorized audience may return private positioning text.
CREATE OR REPLACE FUNCTION public.growth_basis_detail(a uuid,p jsonb)
 RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE b uuid:=(p->>'businessId')::uuid; w uuid:=(p->>'workItemId')::uuid;
 view_data jsonb; basis jsonb; old_id uuid; new_id uuid; differences jsonb;
BEGIN
 IF jsonb_typeof(p) IS DISTINCT FROM 'object' OR p-ARRAY['businessId','workItemId','targetId','previewHash']<>'{}'
  OR NOT p?'targetId' OR coalesce(p->>'previewHash','')!~'^[0-9a-f]{64}$'
 THEN PERFORM growth_refuse('GROWTH_INPUT_INVALID'); END IF;
 view_data:=growth_target_preparation(a,b,w);
 IF p->'targetId'='null'::jsonb THEN
  basis:=view_data->'sharedReview';
  old_id:=(basis->>'currentId')::uuid;
  new_id:=(basis->>'proposedId')::uuid;
 ELSE
  SELECT row_data->'basisReview' INTO basis FROM jsonb_array_elements(view_data->'targets') row_data
    WHERE row_data->'targetId'=p->'targetId';
  old_id:=(basis#>>'{current,effectiveId}')::uuid;
  new_id:=(basis#>>'{proposed,effectiveId}')::uuid;
 END IF;
 IF basis->'oldAvailable'='false' THEN old_id:=NULL; END IF;
 IF basis->>'previewHash' IS DISTINCT FROM p->>'previewHash' OR (old_id IS NOT NULL AND NOT growth_position_source(a,b,old_id))
   OR NOT growth_position_source(a,b,new_id)
 THEN PERFORM growth_refuse('GROWTH_VERSION_CONFLICT'); END IF;
 SELECT coalesce(jsonb_agg(jsonb_build_object('field',coalesce(y->>'title',x->>'title',y->>'field',x->>'field'),
    'before',x->>'value','after',y->>'value') ORDER BY coalesce(y->>'step',x->>'step'),coalesce(y->>'field',x->>'field')),'[]')
 INTO differences FROM jsonb_array_elements(growth_position_fields(old_id)) x
 FULL JOIN jsonb_array_elements(growth_position_fields(new_id)) y ON x->>'step'=y->>'step' AND x->>'field'=y->>'field'
 WHERE x->'value' IS DISTINCT FROM y->'value' OR x->'schema' IS DISTINCT FROM y->'schema';
 RETURN jsonb_build_object('workItemId',w,'targetId',p->'targetId','previewHash',basis->'previewHash','changes',differences);
END $$;
REVOKE ALL ON FUNCTION public.growth_basis_detail FROM PUBLIC,anon,authenticated,service_role;

-- Read just one selected platform version, including when locked. Authorize anew on every request.
CREATE OR REPLACE FUNCTION public.growth_platform_history(a uuid,p jsonb)
 RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE b uuid:=(p->>'businessId')::uuid; w uuid:=(p->>'workItemId')::uuid; tid uuid:=(p->>'targetId')::uuid;
 v growth_platform_versions; readable boolean; n int:=(p->>'version')::int;
BEGIN
 IF p-ARRAY['businessId','workItemId','targetId','version']<>'{}' OR tid IS NULL OR n IS NULL OR n<1
 THEN PERFORM growth_refuse('GROWTH_INPUT_INVALID'); END IF;
 IF NOT EXISTS(SELECT FROM jsonb_array_elements(growth_target_preparation(a,b,w)->'targets') row_data
    WHERE row_data->>'targetId'=tid::text AND (row_data->>'version')::int>=n)
 THEN PERFORM growth_refuse('GROWTH_NOT_FOUND'); END IF;
 SELECT * INTO v FROM growth_platform_versions WHERE actor_id=a AND business_id=b AND work_item_id=w AND target_id=tid AND version=n;
 IF NOT FOUND THEN PERFORM growth_refuse('GROWTH_NOT_FOUND'); END IF;
 readable:=growth_platform_allowed(a,v.id) IS TRUE;
 RETURN jsonb_build_object('workItemId',w,'targetId',tid,'version',v.version,
   'content',CASE WHEN readable THEN jsonb_build_object('title',v.title,'body',v.body,'description',v.description,
    'status',v.status,'simulated',v.simulated) ||
    CASE WHEN EXISTS(SELECT FROM growth_work_targets t WHERE t.id=tid AND t.binding_id=v.binding_id AND t.form=v.form)
      THEN jsonb_build_object('versionId',v.id) ELSE '{}'::jsonb END END);
END $$;
REVOKE ALL ON FUNCTION public.growth_platform_history FROM PUBLIC,anon,authenticated,service_role;

-- Manual changes on the shared branch are not a promotion. Retain the parent chain,
-- exact video root and simulation marker, and never import a platform attachment.
CREATE OR REPLACE FUNCTION public.growth_edit_shared(a uuid,p jsonb)
 RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE w uuid:=(p->>'workItemId')::uuid; b uuid:=(p->>'businessId')::uuid; req uuid:=(p->>'requestId')::uuid;
 done jsonb; base jsonb; patch jsonb:=p->'fields'; parent opc_content_versions; body_id uuid; copy_id uuid;
 ttl text; msg text; brand uuid; saved jsonb;
BEGIN
 IF p-ARRAY['businessId','workItemId','requestId','manifestRevision','previewHash','fields']<>'{}'
   OR jsonb_typeof(patch) IS DISTINCT FROM 'object' OR patch='{}' OR patch-ARRAY['title','description','body']<>'{}'
   OR EXISTS(SELECT FROM jsonb_each(patch) f WHERE jsonb_typeof(f.value)<>'string')
 THEN PERFORM growth_refuse('GROWTH_INPUT_INVALID'); END IF;
 done:=growth_work_begin(a,p,'edit_shared');
 IF done IS NOT NULL THEN
  IF EXISTS(SELECT FROM jsonb_each_text(done) e WHERE e.value IS NOT NULL AND opc_content_allowed(a,e.value::uuid) IS NOT TRUE)
   THEN PERFORM growth_refuse('GROWTH_NOT_FOUND'); END IF;
  RETURN done;
 END IF;
 base:=growth_share_preview(a,jsonb_build_object('businessId',b,'workItemId',w,'targetId',NULL));
 IF base->>'previewHash' IS DISTINCT FROM p->>'previewHash' THEN PERFORM growth_refuse('GROWTH_VERSION_CONFLICT'); END IF;
 brand:=(base->>'brandId')::uuid;
 IF patch?'body' THEN
  IF base->'needsRoot'='true' THEN PERFORM growth_refuse('GROWTH_SCRIPT_REQUIRED'); END IF;
  IF length(btrim(patch->>'body')) NOT BETWEEN 1 AND 20000 THEN PERFORM growth_refuse('GROWTH_INPUT_INVALID'); END IF;
  SELECT work_title INTO STRICT ttl FROM artifact_projects WHERE id=w;
  PERFORM set_config('graylum.shared_save',req::text,true);
  PERFORM set_config('graylum.shared_authored',req::text,true);
  saved:=opc_content_manual_save(a,w,req,(base->>'bodyVersion')::bigint,(base->>'bodyId')::uuid,
    base->>'kind','draft',ttl,patch->>'body');
  PERFORM set_config('graylum.shared_authored','',true);
  PERFORM set_config('graylum.shared_save','',true);
  body_id:=(saved->>'id')::uuid;
 END IF;
 IF patch?|ARRAY['title','description'] THEN
  SELECT * INTO parent FROM opc_content_versions WHERE id=(base->>'copyId')::uuid;
  ttl:=btrim(coalesce(patch->>'title',parent.title));
  msg:=btrim(coalesce(patch->>'description',parent.body,''));
  IF length(ttl) NOT BETWEEN 1 AND 160 OR length(msg)>5000 OR (ttl IS NULL AND msg='')
   THEN PERFORM growth_refuse('GROWTH_INPUT_INVALID'); END IF;
  INSERT INTO opc_content_versions(actor_id,work_item_id,kind,version,status,title,body,source_content_id,request_id,
    shared_brand_id,shared_simulated)
   VALUES(a,w,'copy',(base->>'copyVersion')::int+1,'draft',ttl,msg,parent.id,req,brand,coalesce(parent.shared_simulated,false))
   RETURNING id INTO copy_id;
 END IF;
 RETURN growth_work_finish(a,p,'edit_shared',jsonb_build_object('bodyId',body_id,'copyId',copy_id),
  array_remove(ARRAY[brand,body_id,copy_id,(base->>'sessionId')::uuid],NULL));
END $$;
REVOKE ALL ON FUNCTION public.growth_edit_shared FROM PUBLIC,anon,authenticated,service_role;

-- One statement snapshot. Visibility comes from the same preparation and per-version
-- checks as history, including unavailable/deleted inputs and the original work scope.
CREATE OR REPLACE FUNCTION public.growth_work_canvas(a uuid,b uuid,w uuid)
 RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE prep jsonb:=growth_target_preparation(a,b,w); o growth_work_origins; t growth_work_targets; v growth_platform_versions;
 l growth_strategy_bindings; g growth_goals; body opc_content_versions; cp opc_content_versions;
 item jsonb; info jsonb; shared jsonb; offer jsonb; media jsonb; fields jsonb; details jsonb:='[]'; choices jsonb:='[]';
 live boolean; reopen boolean; same_brand boolean; args jsonb:=jsonb_build_object('businessId',b,'workItemId',w);
BEGIN
 SELECT * INTO STRICT o FROM growth_work_origins WHERE actor_id=a AND business_id=b AND work_item_id=w;
 SELECT current_source_version_id=coalesce(o.working_brand_id,o.brand_version_id) INTO same_brand FROM opc_businesses WHERE id=b;
 reopen:=same_brand AND growth_basis_reopen(a,o.shared_session_id,jsonb_build_object(
   'kind','work_item','projectId',o.account_project_id,'workItemId',w,'audience','shared'));
 IF same_brand AND growth_session_read_source(a,o.shared_session_id) IS NOT NULL THEN
  info:=growth_share_preview(a,args||jsonb_build_object('targetId',NULL));
  SELECT * INTO body FROM opc_content_versions WHERE id=(info->>'bodyId')::uuid;
  SELECT * INTO cp FROM opc_content_versions WHERE id=(info->>'copyId')::uuid;
  shared:=jsonb_build_object('bodyId',body.id,'copyId',cp.id,'bodyVersion',body.version,'copyVersion',cp.version,
    'title',cp.title,'description',cp.body,'body',body.body,'needsRoot',info->'needsRoot','previewHash',info->'previewHash',
    'simulated',coalesce(body.shared_simulated,false) OR coalesce(cp.shared_simulated,false));
 END IF;
 FOR item IN SELECT value FROM jsonb_array_elements(prep->'targets') LOOP
  SELECT * INTO STRICT t FROM growth_work_targets WHERE id=(item->>'targetId')::uuid AND work_item_id=w AND actor_id=a;
  SELECT * INTO v FROM growth_platform_versions WHERE id=t.selected_id AND target_id=t.id AND actor_id=a AND work_item_id=w;
  live:=v.id IS NOT NULL AND growth_platform_allowed(a,v.id) IS TRUE;
  fields:=NULL; offer:=NULL; media:='[]';
  IF live THEN
   fields:=jsonb_build_object('title',v.title,'description',v.description,'body',v.body,'status',v.status,
     'manual',v.manual,'assets',v.assets,'simulated',v.simulated,'outdated',growth_review_fields(v),
     'inherited',ARRAY(SELECT jsonb_object_keys(v.dependencies->'sources')));
   IF shared IS NOT NULL AND growth_position_valid(a,b,t.account_project_id,t.binding_id) THEN
    info:=growth_share_preview(a,args||jsonb_build_object('targetId',t.id));
    offer:=jsonb_build_object('previewHash',info->'previewHash','eligible',info->'eligible');
   END IF;
  END IF;
  IF t.form<>'article' AND growth_session_read_source(a,t.target_session_id) IS NOT NULL
    AND growth_position_valid(a,b,t.account_project_id,t.binding_id) THEN
   SELECT coalesce(jsonb_agg(jsonb_build_object('asset',candidate.ref,'name',candidate.filename)
     ORDER BY candidate.created_at DESC,candidate.id),'[]') INTO media FROM (
    SELECT d.id,d.created_at,d.filename,ref FROM library_documents d
     JOIN library_item_scopes x ON x.document_id=d.id AND x.actor_id=a AND x.business_id=b
     CROSS JOIN LATERAL (SELECT jsonb_build_object('id',d.id,'version',d.content_version,'accessRevision',x.access_revision,
      'order',1,'usage',CASE WHEN t.form='video' THEN 'finished_video' ELSE 'slide' END,'source','library',
      'accountId',t.account_project_id,'platform',t.platform) AS ref) r
    WHERE d.actor_id=a AND growth_media_allowed(t,jsonb_build_array(ref))
    ORDER BY (v.assets @> jsonb_build_array(jsonb_build_object('id',d.id))) DESC,d.created_at DESC,d.id LIMIT 50
   ) candidate;
  END IF;
  details:=details||jsonb_build_array(jsonb_build_object('targetId',t.id,'targetRevision',t.revision,'selectedId',t.selected_id,
    'bindingId',t.binding_id,'goalId',t.goal_id,'content',fields,'offer',offer,'media',media,
    'canFork',growth_fork_published(w,t.id,t.selected_id),
    'canReplaceMedia',NOT live AND growth_platform_text_allowed(a,v.id) IS TRUE,
    'final',coalesce(v.status='final',false),
    'withdraw',(SELECT jsonb_build_object('tryId',id,'revision',revision) FROM growth_tries
     WHERE actor_id=a AND business_id=b AND target_work_item_id=w AND platform=t.platform AND state='accepted')));
 END LOOP;
 FOR l IN SELECT * FROM growth_strategy_bindings WHERE actor_id=a AND business_id=b AND current
   AND platform IN ('instagram','youtube','tiktok','x') AND growth_position_valid(a,b,account_project_id,id) ORDER BY platform LOOP
  SELECT * INTO t FROM growth_work_targets WHERE work_item_id=w AND actor_id=a AND platform=l.platform;
  IF t.active OR t.account_project_id<>l.account_project_id THEN CONTINUE; END IF;
  SELECT * INTO g FROM growth_goals WHERE actor_id=a AND business_id=b AND platform=l.platform
   AND stage_id=coalesce(o.stage_id,(SELECT stage_id FROM growth_plan_slots WHERE work_item_id=w AND state='taken'))
   ORDER BY version DESC LIMIT 1;
  choices:=choices||jsonb_build_array(jsonb_build_object('platform',l.platform,'bindingId',l.id,'goalId',g.id,'form',t.form,
   'targetRevision',coalesce(t.revision,0),'mode',l.mode,'allowed',same_brand AND NOT growth_target_locked(w,l.platform)
    AND (g.id IS NULL OR (g.binding_id IS NOT DISTINCT FROM l.id AND g.weeks<>ARRAY[0,0,0,0]))));
 END LOOP;
 RETURN args||jsonb_build_object('view',prep,'originalTitle',o.original_title,
  'title',(SELECT work_title FROM artifact_projects WHERE id=w),'primary',o.platform,'form',o.form,'direction',o.direction,
  'shared',shared,'reopenShared',CASE WHEN reopen THEN o.shared_session_id END,'details',details,'choices',choices,
  'receipts',growth_attempts(a,b,w));
END $$;
REVOKE ALL ON FUNCTION public.growth_work_canvas FROM PUBLIC,anon,authenticated,service_role;
COMMIT;
