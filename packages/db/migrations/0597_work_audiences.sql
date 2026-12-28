-- Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved.
-- G-2a. Internal only until dual readers, versioning and simulation have shipped.
-- No legacy backfill. On rollback leave the two relations and fences in place.
-- Repeatable. Existing readers keep their legacy paths. Roll back the app with new writes off, retaining data.
BEGIN;
SET LOCAL lock_timeout='5s';

CREATE UNIQUE INDEX IF NOT EXISTS growth_binding_account_key
 ON public.growth_strategy_bindings(actor_id,business_id,account_project_id,platform,id);
CREATE UNIQUE INDEX IF NOT EXISTS growth_profile_account_key
 ON public.growth_account_profile_versions(actor_id,business_id,account_project_id,platform,id);
CREATE UNIQUE INDEX IF NOT EXISTS growth_work_account_key ON public.opc_items(work_item_id,account_project_id);
CREATE UNIQUE INDEX IF NOT EXISTS growth_goal_account_key ON public.growth_goals(actor_id,business_id,platform,id);
CREATE TABLE IF NOT EXISTS public.growth_work_origins(
 actor_id uuid NOT NULL,business_id uuid NOT NULL,work_item_id uuid PRIMARY KEY,
 account_project_id uuid NOT NULL,platform text NOT NULL,brand_version_id uuid NOT NULL,binding_id uuid NOT NULL,
 profile_id uuid,form text NOT NULL CHECK(form IN ('video','article','image_text')),
 audience text NOT NULL CHECK(audience IN ('shared','target')),
 shared_session_id uuid NOT NULL UNIQUE,request_id uuid NOT NULL,
 source_kind text NOT NULL CHECK(source_kind IN ('slot','direct')),
 stage_id uuid,slot_id uuid UNIQUE,slot_revision int,plan_revision int,direction text,
 original_title text NOT NULL CHECK(length(original_title) BETWEEN 1 AND 200),
 promised text[],try_id uuid,try_revision int,
 revision int NOT NULL DEFAULT 1 CHECK(revision>0),created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 UNIQUE(actor_id,business_id,work_item_id),UNIQUE(actor_id,request_id),
 CHECK((try_id IS NULL)=(try_revision IS NULL)),
 CHECK(CASE WHEN source_kind='slot' THEN num_nonnulls(stage_id,slot_id,slot_revision,plan_revision,promised)=5
   AND platform=ANY(promised) ELSE num_nonnulls(stage_id,slot_id,slot_revision,plan_revision,promised,direction,try_id)=0 END),
 FOREIGN KEY(work_item_id,account_project_id) REFERENCES public.opc_items(work_item_id,account_project_id) ON DELETE CASCADE,
 FOREIGN KEY(actor_id,business_id,account_project_id,platform,binding_id)
  REFERENCES public.growth_strategy_bindings(actor_id,business_id,account_project_id,platform,id) ON DELETE CASCADE,
 FOREIGN KEY(actor_id,business_id,account_project_id,platform,profile_id)
  REFERENCES public.growth_account_profile_versions(actor_id,business_id,account_project_id,platform,id) ON DELETE SET NULL (profile_id),
 FOREIGN KEY(shared_session_id) REFERENCES public.runtime_sessions(id) ON DELETE CASCADE DEFERRABLE INITIALLY DEFERRED
);
CREATE TABLE IF NOT EXISTS public.growth_work_targets(
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),actor_id uuid NOT NULL,business_id uuid NOT NULL,work_item_id uuid NOT NULL,
 account_project_id uuid NOT NULL,platform text NOT NULL CHECK(platform IN ('youtube','instagram','tiktok','x')),
 form text NOT NULL CHECK(form IN ('video','article','image_text')),binding_id uuid NOT NULL,goal_id uuid,
 target_session_id uuid NOT NULL UNIQUE,active boolean NOT NULL DEFAULT true,
 revision int NOT NULL DEFAULT 1 CHECK(revision>0),batch int NOT NULL DEFAULT 1 CHECK(batch>0),
 UNIQUE(actor_id,business_id,work_item_id,account_project_id,platform),
 UNIQUE(actor_id,business_id,work_item_id,account_project_id,platform,id),
 FOREIGN KEY(actor_id,business_id,work_item_id)
  REFERENCES public.growth_work_origins(actor_id,business_id,work_item_id) ON DELETE CASCADE,
 FOREIGN KEY(actor_id,business_id,account_project_id,platform,binding_id)
  REFERENCES public.growth_strategy_bindings(actor_id,business_id,account_project_id,platform,id) ON DELETE CASCADE,
 FOREIGN KEY(actor_id,business_id,platform,goal_id) REFERENCES public.growth_goals(actor_id,business_id,platform,id) ON DELETE SET NULL (goal_id),
 FOREIGN KEY(target_session_id) REFERENCES public.runtime_sessions(id) ON DELETE CASCADE DEFERRABLE INITIALLY DEFERRED
);
CREATE UNIQUE INDEX IF NOT EXISTS growth_target_active ON public.growth_work_targets(work_item_id,platform) WHERE active;
ALTER TABLE public.growth_work_origins ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.growth_work_targets ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.growth_work_origins,public.growth_work_targets FROM PUBLIC,anon,authenticated,service_role;

-- Use the session primary key. Another runtime_sessions index would increase locks on every ordinary turn.
-- Handoff writes the pointers before runtime_start, so check the final pair of rows at commit.
CREATE OR REPLACE FUNCTION public.growth_check_session_owner()
 RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE sid uuid; expected jsonb; primary_account uuid;
BEGIN
 SELECT o.account_project_id INTO primary_account FROM growth_work_origins o WHERE o.actor_id=NEW.actor_id
  AND o.work_item_id=NEW.work_item_id;
 IF NOT FOUND THEN RETURN NULL; END IF;
 expected:=jsonb_build_object('kind','work_item','projectId',primary_account,'workItemId',NEW.work_item_id);
 IF TG_TABLE_NAME='growth_work_origins' THEN
  sid:=NEW.shared_session_id;
  IF NOT EXISTS(SELECT FROM growth_work_origins WHERE work_item_id=NEW.work_item_id AND shared_session_id=sid)
   THEN RETURN NULL; END IF;
  expected:=expected||jsonb_build_object('audience','shared');
 ELSE
  sid:=NEW.target_session_id;
  IF NOT EXISTS(SELECT FROM growth_work_targets WHERE id=NEW.id AND target_session_id=sid)
   THEN RETURN NULL; END IF;
  expected:=expected||jsonb_build_object('audience','target','accountProjectId',NEW.account_project_id,'platform',NEW.platform);
 END IF;
 IF NOT EXISTS(SELECT FROM runtime_sessions s WHERE s.id=sid AND s.actor_id=NEW.actor_id AND s.scope=expected
   AND s.content_deleted_at IS NULL AND s.erased_at IS NULL)
  THEN RAISE EXCEPTION 'GROWTH_SESSION_MISMATCH' USING ERRCODE='23503'; END IF;
 RETURN NULL;
END $$;
REVOKE ALL ON FUNCTION public.growth_check_session_owner FROM PUBLIC,anon,authenticated,service_role;
DO $$ BEGIN
 IF NOT EXISTS(SELECT FROM pg_trigger WHERE tgrelid='growth_work_origins'::regclass AND tgname='growth_shared_owner') THEN
  CREATE CONSTRAINT TRIGGER growth_shared_owner AFTER INSERT OR UPDATE OF shared_session_id,actor_id,work_item_id,account_project_id
   ON public.growth_work_origins DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION public.growth_check_session_owner();
 END IF;
 IF NOT EXISTS(SELECT FROM pg_trigger WHERE tgrelid='growth_work_targets'::regclass AND tgname='growth_target_owner') THEN
  CREATE CONSTRAINT TRIGGER growth_target_owner AFTER INSERT OR UPDATE OF target_session_id,actor_id,work_item_id,account_project_id,platform
   ON public.growth_work_targets DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION public.growth_check_session_owner();
 END IF;
END $$;
CREATE OR REPLACE FUNCTION public.growth_preserve_session_owner()
 RETURNS trigger LANGUAGE plpgsql SET search_path=public,pg_temp AS $$
BEGIN
 IF OLD.scope?'audience' AND NEW.actor_id IS DISTINCT FROM OLD.actor_id
  THEN RAISE EXCEPTION 'GROWTH_SESSION_MISMATCH' USING ERRCODE='23503'; END IF;
 RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION public.growth_preserve_session_owner FROM PUBLIC,anon,authenticated,service_role;
CREATE OR REPLACE TRIGGER growth_session_owner_immutable BEFORE UPDATE OF actor_id ON public.runtime_sessions
 FOR EACH ROW EXECUTE FUNCTION public.growth_preserve_session_owner();

ALTER TABLE public.growth_work_origins ADD COLUMN IF NOT EXISTS working_brand_id uuid;

-- Only exact, server-reserved sessions match. A missing/deleted session cannot be recreated.
CREATE OR REPLACE FUNCTION public.growth_session_basis(a uuid, sc jsonb)
 RETURNS TABLE(sid uuid,source_id uuid,form text) LANGUAGE sql STABLE SET search_path=public,pg_temp AS $$
 SELECT x.sid,x.source_id,x.form FROM growth_work_origins o
 JOIN opc_items i USING(work_item_id)
 JOIN artifact_projects ap ON ap.id=o.work_item_id AND ap.actor_id=a
 JOIN opc_businesses b ON b.id=o.business_id AND b.actor_id=a
 JOIN opc_accounts ac ON ac.project_id=o.account_project_id
 CROSS JOIN LATERAL (
  SELECT o.shared_session_id sid,coalesce(o.working_brand_id,o.brand_version_id) source_id,o.form,
   jsonb_build_object('audience','shared') suffix
  UNION ALL
  SELECT t.target_session_id,l.effective_version_id,t.form,
   jsonb_build_object('audience','target','accountProjectId',t.account_project_id,'platform',t.platform)
  FROM growth_work_targets t JOIN growth_strategy_bindings l ON l.id=t.binding_id
  JOIN opc_accounts tc ON tc.project_id=t.account_project_id
  JOIN artifact_projects tp ON tp.id=t.account_project_id
  WHERE t.work_item_id=o.work_item_id AND tc.erased_at IS NULL AND tp.erased_at IS NULL AND tp.content_deleted_at IS NULL
 ) x
 WHERE o.actor_id=a AND o.work_item_id::text=sc->>'workItemId' AND b.erased_at IS NULL AND ac.erased_at IS NULL
  AND ap.erased_at IS NULL AND ap.content_deleted_at IS NULL AND i.erased_at IS NULL
  AND sc=jsonb_build_object('kind','work_item','projectId',o.account_project_id,'workItemId',o.work_item_id)||x.suffix
  AND NOT EXISTS(SELECT FROM opc_work_ui ui WHERE ui.work_item_id=o.work_item_id AND ui.deleted)
  AND growth_position_source(a,b.id,x.source_id) AND growth_position_source(a,b.id,o.brand_version_id)
  AND opc_source_allowed(a,i.source_version_id)
$$;

CREATE OR REPLACE FUNCTION public.growth_session_material(a uuid, sc jsonb)
 RETURNS jsonb LANGUAGE sql STABLE SET search_path=public,pg_temp AS $$
 SELECT jsonb_build_object('brief',q.brief,'material',opc_source_material(x.source_id,q.brief),'roundId',NULL)
 FROM growth_session_basis(a,sc) x JOIN growth_work_origins o ON o.work_item_id::text=sc->>'workItemId' AND o.actor_id=a
 CROSS JOIN LATERAL (SELECT '内容类型：'||x.form||E'\n题目：'||o.original_title
   ||coalesce(E'\n简报：'||nullif(btrim(o.direction),''),'') AS brief) q
$$;

CREATE OR REPLACE FUNCTION public.growth_open_session(a uuid, sc jsonb)
 RETURNS uuid LANGUAGE plpgsql SET search_path=public,pg_temp AS $$
DECLARE sid uuid; req uuid:=gen_random_uuid();
BEGIN
 SELECT x.sid INTO STRICT sid FROM growth_session_basis(a,sc) x;
 PERFORM set_config('graylum.work_session',req::text,true);
 PERFORM runtime_start(a,req,jsonb_build_object('scope',sc));
 PERFORM set_config('graylum.work_session','',true);
 PERFORM runtime_material(a,sid,'save',gen_random_uuid(),0,growth_session_material(a,sc));
 RETURN sid;
END $$;

CREATE OR REPLACE FUNCTION public.growth_default_scope(a uuid,c uuid,w uuid)
 RETURNS jsonb LANGUAGE sql STABLE SET search_path=public,pg_temp AS $$
 SELECT jsonb_build_object('kind','work_item','projectId',c,'workItemId',w)||
  coalesce((SELECT CASE WHEN o.audience='shared' THEN jsonb_build_object('audience','shared')
   ELSE jsonb_build_object('audience','target','accountProjectId',c,'platform',o.platform) END
   FROM growth_work_origins o WHERE o.actor_id=a AND o.account_project_id=c AND o.work_item_id=w),'{}'::jsonb)
$$;

-- No grant to service_role yet. Only the future gated endpoint can submit this preview.
CREATE OR REPLACE FUNCTION public.growth_work_preview(a uuid,p jsonb)
 RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE b uuid:=(p->>'businessId')::uuid; sl growth_plan_slots; st growth_stages; tr growth_tries;
 l growth_strategy_bindings; pr growth_account_profile_versions; g growth_goals; plat text;
 forms jsonb:=p->'forms'; targets jsonb:='[]'; result jsonb; main text:=p->>'primary'; title text:=btrim(p->>'title');
 designated text; n int:=0; brand uuid;
BEGIN
 IF jsonb_typeof(p) IS DISTINCT FROM 'object' OR p-ARRAY['businessId','slotId','primary','title','forms']<>'{}'
  OR jsonb_typeof(forms) IS DISTINCT FROM 'object' OR octet_length(p::text)>4096
  OR jsonb_typeof(p->'title') IS DISTINCT FROM 'string' OR length(title) NOT BETWEEN 1 AND 160
  OR NOT (forms?main) OR main IS NULL OR forms-ARRAY['youtube','instagram','tiktok','x']<>'{}'
  OR EXISTS(SELECT FROM jsonb_each_text(forms) f WHERE f.value IS NULL OR f.value NOT IN ('video','article','image_text')
   OR (f.key IN ('youtube','tiktok') AND f.value<>'video') OR (f.key='instagram' AND f.value='article'))
 THEN PERFORM growth_refuse('GROWTH_INPUT_INVALID'); END IF;
 SELECT current_source_version_id INTO brand FROM opc_businesses WHERE actor_id=a AND id=b AND archived_at IS NULL
  AND erased_at IS NULL AND strategy_version=1;
 IF brand IS NULL OR NOT publish_monitor_actor_open(a) THEN PERFORM growth_refuse('GROWTH_NOT_FOUND'); END IF;
 IF p?'slotId' THEN
  SELECT * INTO sl FROM growth_plan_slots WHERE id=(p->>'slotId')::uuid AND business_id=b AND actor_id=a;
  IF NOT FOUND THEN PERFORM growth_refuse('GROWTH_NOT_FOUND'); END IF;
  IF sl.state<>'open' THEN PERFORM growth_refuse('GROWTH_VERSION_CONFLICT'); END IF;
  IF NOT (forms?&sl.platforms) OR forms-sl.platforms<>'{}' THEN PERFORM growth_refuse('GROWTH_PLATFORM_MISMATCH'); END IF;
  SELECT * INTO STRICT st FROM growth_stages WHERE actor_id=a AND business_id=b AND id=sl.stage_id;
  SELECT * INTO tr FROM growth_tries WHERE actor_id=a AND business_id=b AND target_slot_id=sl.id AND state='accepted';
  IF tr.id IS NOT NULL AND NOT (forms?tr.platform) THEN PERFORM growth_refuse('GROWTH_PLATFORM_MISMATCH'); END IF;
 END IF;
 FOR plat IN SELECT jsonb_object_keys(forms) ORDER BY 1 LOOP
  SELECT * INTO l FROM growth_strategy_bindings WHERE actor_id=a AND business_id=b AND platform=plat AND current;
  IF NOT FOUND OR NOT growth_position_valid(a,b,l.account_project_id,l.id) THEN PERFORM growth_refuse('GROWTH_POSITIONING_REQUIRED'); END IF;
  SELECT * INTO pr FROM growth_account_profile_versions WHERE actor_id=a AND business_id=b AND account_project_id=l.account_project_id
   ORDER BY seq DESC LIMIT 1;
  IF pr.assignment='primary' THEN n:=n+1; designated:=plat; END IF;
  IF sl.id IS NOT NULL THEN
   SELECT * INTO g FROM growth_goals WHERE actor_id=a AND business_id=b AND stage_id=st.id AND platform=plat ORDER BY version DESC LIMIT 1;
   IF g.binding_id IS DISTINCT FROM l.id OR g.positioning_version_id IS DISTINCT FROM brand OR g.weeks=ARRAY[0,0,0,0]
    THEN PERFORM growth_refuse('GROWTH_POSITIONING_REQUIRED'); END IF;
  END IF;
  targets:=targets||jsonb_build_array(jsonb_build_object('platform',plat,'accountId',l.account_project_id,'form',forms->>plat,
   'bindingId',l.id,'mode',l.mode,'sourceId',l.effective_version_id,'profileId',pr.id,'assignment',pr.assignment,
   'goalId',g.id,'goalVersion',g.version,'accountRevision',(SELECT revision FROM opc_accounts WHERE project_id=l.account_project_id)));
 END LOOP;
 IF sl.id IS NOT NULL AND n=1 AND designated<>main THEN PERFORM growth_refuse('GROWTH_PLATFORM_MISMATCH'); END IF;
 result:=jsonb_build_object('businessId',b,'slotId',sl.id,'stageId',st.id,'stageRevision',st.revision,
  'planRevision',st.plan_revision,'slotRevision',sl.revision,'plannedOn',sl.planned_on,'direction',sl.direction,
  'title',title,'originalTitle',coalesce(sl.title,title),'promised',sl.platforms,'primary',main,'brandId',brand,
  'tryId',tr.id,'tryRevision',tr.revision,'targets',targets);
 RETURN result||jsonb_build_object('previewHash',encode(sha256(convert_to(result::text,'utf8')),'hex'));
END $$;

CREATE OR REPLACE FUNCTION public.growth_work_create(a uuid,p jsonb)
 RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE b uuid:=(p->>'businessId')::uuid; req uuid:=(p->>'requestId')::uuid; inv jsonb; main jsonb; x jsonb;
 ac opc_accounts; draft uuid; n bigint; plan jsonb; made jsonb; w uuid; sl growth_plan_slots;
 sc jsonb; sid uuid; done jsonb; refs uuid[]; audience text; entry_id uuid:=gen_random_uuid();
BEGIN
 IF req IS NULL OR b IS NULL THEN PERFORM growth_refuse('GROWTH_INPUT_INVALID'); END IF;
 PERFORM growth_position_lock(a,b);
 done:=growth_begin(a,p,'work_create');
 IF done IS NOT NULL THEN
  IF NOT EXISTS(SELECT FROM growth_work_origins o WHERE o.actor_id=a AND o.request_id=req AND o.business_id=b
    AND bill2_scope_allowed(a,growth_default_scope(a,o.account_project_id,o.work_item_id)))
   THEN PERFORM growth_refuse('GROWTH_NOT_FOUND'); END IF;
  RETURN done;
 END IF;
 PERFORM report_membership_check(a);
 IF p?'slotId' THEN
  SELECT * INTO sl FROM growth_plan_slots WHERE id=(p->>'slotId')::uuid AND actor_id=a AND business_id=b FOR UPDATE;
  PERFORM 1 FROM growth_tries WHERE target_slot_id=sl.id AND state='accepted' FOR UPDATE;
 END IF;
 inv:=growth_work_preview(a,p-ARRAY['requestId','previewHash']);
 IF p->>'previewHash' IS DISTINCT FROM inv->>'previewHash' THEN PERFORM growth_refuse('GROWTH_VERSION_CONFLICT'); END IF;
 SELECT value INTO STRICT main FROM jsonb_array_elements(inv->'targets') WHERE value->>'platform'=p->>'primary';
 SELECT * INTO STRICT ac FROM opc_accounts WHERE actor_id=a AND business_id=b AND project_id=(main->>'accountId')::uuid;
 SELECT d.draft_id INTO STRICT draft FROM artifact_versions v JOIN opc_drafts d ON d.project_id=v.project_id
  JOIN opc_draft_businesses m USING(draft_id) WHERE v.id=ac.source_version_id AND d.actor_id=a AND m.business_id=b;
 SELECT coalesce(max(version),0) INTO n FROM opc_plans WHERE draft_id=draft;
 plan:=opc_save_plan(a,draft,gen_random_uuid(),n,ac.source_version_id,jsonb_build_array(jsonb_build_object(
  'id',coalesce(sl.id,req),'title',inv->>'title','brief',coalesce(sl.direction,inv->>'originalTitle'),'day',coalesce(sl.planned_on,current_date),
  'platform',ac.platform,'account',ac.account_key,'contentType',main->>'form')));
 -- Defer first material until all audience pointers exist. Only this transaction knows the new plan ID.
 PERFORM set_config('graylum.work_entry',entry_id::text,true);
 PERFORM set_config('graylum.work_plan',plan->>'planId',true);
 made:=opc_handoff_b1(a,draft,gen_random_uuid(),(plan->>'planId')::uuid,jsonb_build_array(jsonb_build_object(
  'platform',ac.platform,'account',ac.account_key,'expectedRevision',ac.revision)));
 PERFORM set_config('graylum.work_plan','',true);
 PERFORM set_config('graylum.work_entry','',true);
 w:=(made#>>'{0,workItemId}')::uuid;
 IF w IS NULL OR (made#>>'{0,projectId}')::uuid IS DISTINCT FROM ac.project_id THEN PERFORM growth_refuse('GROWTH_NOT_FOUND'); END IF;
 audience:=CASE WHEN jsonb_array_length(inv->'targets')=1 AND main->>'mode'<>'follow' THEN 'target' ELSE 'shared' END;
 INSERT INTO growth_work_origins(actor_id,business_id,work_item_id,account_project_id,platform,brand_version_id,binding_id,
  profile_id,form,audience,shared_session_id,request_id,source_kind,stage_id,slot_id,slot_revision,plan_revision,direction,
  original_title,promised,try_id,try_revision)
 VALUES(a,b,w,ac.project_id,ac.platform,(inv->>'brandId')::uuid,(main->>'bindingId')::uuid,(main->>'profileId')::uuid,main->>'form',
  audience,CASE WHEN audience='shared' THEN entry_id ELSE gen_random_uuid() END,req,CASE WHEN sl.id IS NULL THEN 'direct' ELSE 'slot' END,sl.stage_id,sl.id,sl.revision,
  (inv->>'planRevision')::int,sl.direction,inv->>'originalTitle',sl.platforms,(inv->>'tryId')::uuid,(inv->>'tryRevision')::int);
 sc:=jsonb_build_object('kind','work_item','projectId',ac.project_id,'workItemId',w);
 refs:=ARRAY[w,(inv->>'brandId')::uuid];
 FOR x IN SELECT value FROM jsonb_array_elements(inv->'targets') LOOP
  INSERT INTO growth_work_targets(actor_id,business_id,work_item_id,account_project_id,platform,form,binding_id,goal_id,target_session_id)
   VALUES(a,b,w,(x->>'accountId')::uuid,x->>'platform',x->>'form',(x->>'bindingId')::uuid,(x->>'goalId')::uuid,CASE WHEN audience='target' THEN entry_id ELSE gen_random_uuid() END);
  refs:=refs||ARRAY[(x->>'accountId')::uuid,(x->>'sourceId')::uuid];
 END LOOP;
 sid:=growth_open_session(a,sc||jsonb_build_object('audience','shared'));
 FOR x IN SELECT value FROM jsonb_array_elements(inv->'targets') LOOP
  sid:=growth_open_session(a,sc||jsonb_build_object('audience','target','accountProjectId',x->>'accountId','platform',x->>'platform'));
 END LOOP;
 IF sl.id IS NOT NULL THEN
  UPDATE growth_plan_slots SET title=inv->>'originalTitle' WHERE id=sl.id AND title IS NULL;
  PERFORM growth_take_slot(a,jsonb_build_object('businessId',b,'requestId',gen_random_uuid(),'slotId',sl.id,
   'expectedRevision',sl.revision,'workItemId',w));
 END IF;
 done:=growth_done(a,p,'work_create',jsonb_build_object('workItemId',w));
 UPDATE growth_requests SET durable=true,object_ids=refs WHERE actor_id=a AND request_id=req;
 RETURN done;
END $$;

CREATE OR REPLACE FUNCTION public.bill2_scope_allowed_before_opc(a uuid, s jsonb)
 RETURNS boolean
 LANGUAGE plpgsql
 STABLE
 SET search_path TO 'public', 'pg_temp'
AS $function$
BEGIN
 RETURN (
 SELECT CASE WHEN s->>'kind'='positioning_draft' THEN
   NOT(s ? 'projectId' OR s ? 'workItemId') AND EXISTS(SELECT 1 FROM bill2_drafts WHERE id=(s->>'draftId')::uuid AND actor_id=a AND NOT revoked)
 WHEN s->>'kind'='work_item' THEN s-ARRAY['kind','projectId','workItemId']='{}'
   AND NOT EXISTS(SELECT FROM growth_work_origins o WHERE o.actor_id=a AND o.work_item_id::text=s->>'workItemId') AND EXISTS(
   SELECT 1 FROM artifact_projects w JOIN artifact_projects p ON p.id=w.source_project_id
   WHERE w.id=(s->>'workItemId')::uuid AND p.id=(s->>'projectId')::uuid
   AND w.actor_id=a AND p.actor_id=a AND w.work_kind='script' AND p.work_kind='legacy'
   AND (p.account IS NULL OR EXISTS(SELECT 1 FROM artifact_work_references ref WHERE ref.project_id=w.id AND artifact_reference_available(ref.evidence_id))))
 ELSE false END
 );
END $function$;

CREATE OR REPLACE FUNCTION public.bill2_scope_allowed_before_topic(a uuid, s jsonb)
 RETURNS boolean
 LANGUAGE plpgsql
 STABLE
 SET search_path TO 'public', 'pg_temp'
AS $function$
BEGIN
 IF s->>'kind'='work_item' THEN
  IF s?'audience' THEN
   RETURN EXISTS(SELECT FROM growth_session_basis(a,s) x JOIN runtime_sessions rs ON rs.id=x.sid AND rs.actor_id=a
    WHERE rs.scope=s AND rs.content_deleted_at IS NULL AND rs.erased_at IS NULL);
  END IF;
  IF s-ARRAY['kind','projectId','workItemId']<>'{}' OR
   EXISTS(SELECT FROM growth_work_origins o WHERE o.actor_id=a AND o.work_item_id::text=s->>'workItemId')
   THEN RETURN false; END IF;
 END IF;
 RETURN (
 SELECT bill2_scope_allowed_before_opc(a,s) OR (s->>'kind'='work_item' AND NOT(s?'draftId') AND EXISTS(
 SELECT 1 FROM opc_items i JOIN artifact_projects w ON w.id=i.work_item_id JOIN opc_accounts ac ON ac.project_id=i.account_project_id
 WHERE w.id=(s->>'workItemId')::uuid AND ac.project_id=(s->>'projectId')::uuid AND w.source_project_id=ac.project_id
 AND w.actor_id=a AND ac.actor_id=a AND opc_source_allowed(a,i.source_version_id)))
 );
END $function$;

CREATE OR REPLACE FUNCTION public.runtime_start(p_actor_id uuid, p_request_id uuid, p_payload jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE s runtime_sessions;sc jsonb;d uuid;
BEGIN
 -- 0324 archived business guard
 IF true THEN PERFORM opc_assert_business_writable(p_actor_id,p_payload->'scope'); END IF;

 -- D7 read boundary
 IF EXISTS(SELECT 1 FROM runtime_sessions WHERE actor_id=p_actor_id AND start_request_id=p_request_id AND (erased_at IS NOT NULL OR content_deleted_at IS NOT NULL)) THEN RAISE EXCEPTION 'CONTENT_ERASED' USING ERRCODE='42501'; END IF;
 PERFORM bill2_actor(p_actor_id);
 IF p_request_id IS NULL OR jsonb_typeof(p_payload) IS DISTINCT FROM 'object' THEN RAISE EXCEPTION 'RUNTIME_INVALID_START';END IF;
 PERFORM pg_advisory_xact_lock(hashtextextended(p_actor_id::text||p_request_id::text,106));
 SELECT * INTO s FROM runtime_sessions WHERE actor_id=p_actor_id AND start_request_id=p_request_id;
 IF s.id IS NOT NULL THEN
  IF s.start_payload IS DISTINCT FROM p_payload THEN RAISE EXCEPTION 'RUNTIME_REQUEST_CONFLICT';END IF;
  IF NOT coalesce(bill2_scope_allowed(p_actor_id,s.scope),false) THEN RAISE EXCEPTION 'RUNTIME_SCOPE_DENIED';END IF;
  RETURN jsonb_build_object('sessionId',s.id,'scope',s.scope);
 END IF;
 sc:=p_payload->'scope';
 IF sc->>'kind'='work_item' AND sc?'audience' THEN
  IF current_setting('graylum.work_session',true) IS DISTINCT FROM p_request_id::text OR p_payload-'scope'<>'{}'
   THEN RAISE EXCEPTION 'RUNTIME_SCOPE_DENIED'; END IF;
  SELECT x.sid INTO STRICT d FROM growth_session_basis(p_actor_id,sc) x;
  INSERT INTO runtime_sessions(id,actor_id,scope,start_request_id,start_payload)
   VALUES(d,p_actor_id,sc,p_request_id,p_payload) RETURNING * INTO s;
  IF NOT coalesce(bill2_scope_allowed(p_actor_id,sc),false) THEN RAISE EXCEPTION 'RUNTIME_SCOPE_DENIED'; END IF;
  RETURN jsonb_build_object('sessionId',s.id,'scope',s.scope);
 END IF;
 IF sc=jsonb_build_object('kind','positioning_draft') THEN
  d:=bill2_create_draft(p_actor_id);sc:=sc||jsonb_build_object('draftId',d);
 END IF;
 IF NOT coalesce(bill2_scope_allowed(p_actor_id,sc),false) THEN RAISE EXCEPTION 'RUNTIME_SCOPE_DENIED';END IF;
 INSERT INTO runtime_sessions(actor_id,scope,start_request_id,start_payload) VALUES(p_actor_id,sc,p_request_id,p_payload)
 ON CONFLICT(actor_id,scope) DO NOTHING RETURNING * INTO s;
 IF s.id IS NULL THEN RAISE EXCEPTION 'RUNTIME_SCOPE_ALREADY_BOUND';END IF;
 RETURN jsonb_build_object('sessionId',s.id,'scope',s.scope);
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
  IF s.scope?'audience' AND (n<>0 OR p_payload IS DISTINCT FROM growth_session_material(p_actor_id,s.scope))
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
 ELSE RAISE EXCEPTION 'RUNTIME_MATERIAL_ACTION';END IF;
 RETURN jsonb_build_object('sessionId',m.session_id,'revision',m.revision,'hash',m.content_hash,'revoked',m.revoked);
END $function$;

CREATE OR REPLACE FUNCTION public.opc_handoff(p_actor_id uuid, p_draft_id uuid, p_request_id uuid, p_plan_id uuid, p_accounts jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE d opc_drafts;p opc_plans;h opc_handoffs;ac opc_accounts;v artifact_versions;src artifact_projects;item jsonb;target jsonb;req jsonb;result jsonb:='[]';wid uuid;binding jsonb;olditem opc_items; managed uuid;
BEGIN
 PERFORM growth_position_fence(p_actor_id,NULL,p_draft_id,NULL);
 -- 0324 archived business guard
 IF true THEN PERFORM opc_assert_business_writable(p_actor_id,jsonb_build_object('draftId',p_draft_id)); END IF;

 IF opc_draft_readonly(p_actor_id,p_draft_id) THEN RAISE EXCEPTION 'CONTENT_ERASED' USING ERRCODE='42501'; END IF; -- 0249 read-only
 PERFORM bill2_actor(p_actor_id);
 PERFORM pg_advisory_xact_lock(hashtextextended(p_actor_id::text,107));
 req:=jsonb_build_object('draftId',p_draft_id,'planId',p_plan_id,'accounts',p_accounts);
 SELECT * INTO h FROM opc_handoffs WHERE actor_id=p_actor_id AND request_id=p_request_id;
 IF FOUND THEN IF h.payload<>req THEN RAISE EXCEPTION 'OPC_REQUEST_CONFLICT';END IF;RETURN h.result;END IF;
 SELECT * INTO d FROM opc_drafts WHERE draft_id=p_draft_id AND actor_id=p_actor_id;
 IF d.draft_id IS NULL OR p_request_id IS NULL THEN RAISE EXCEPTION 'OPC_DENIED';END IF;
 SELECT o.id INTO managed FROM opc_draft_businesses m JOIN opc_businesses o ON o.id=m.business_id
  WHERE m.draft_id=p_draft_id AND o.actor_id=p_actor_id AND o.strategy_version=1;
 IF managed IS NOT NULL THEN PERFORM report_membership_check(p_actor_id); END IF;
 SELECT * INTO src FROM artifact_projects WHERE id=d.project_id FOR UPDATE;
 SELECT * INTO p FROM opc_plans WHERE id=p_plan_id AND draft_id=d.draft_id;
 SELECT * INTO v FROM artifact_versions WHERE id=p.source_version_id AND project_id=d.project_id;
 IF p.id IS NULL OR NOT opc_source_allowed(p_actor_id,v.id) OR (v.version<>src.current_version AND managed IS NULL)
  OR p.version<>(SELECT max(version) FROM opc_plans WHERE draft_id=d.draft_id) THEN RAISE EXCEPTION 'OPC_VERSION_CONFLICT';END IF;
 IF jsonb_typeof(p_accounts) IS DISTINCT FROM 'array' OR jsonb_array_length(p_accounts) NOT BETWEEN 1 AND 8 THEN RAISE EXCEPTION 'OPC_ACCOUNTS_INVALID';END IF;
 IF jsonb_array_length(p_accounts)<>(SELECT count(DISTINCT (x->>'platform',x->>'account')) FROM jsonb_array_elements(p_accounts) x)
 OR EXISTS(SELECT 1 FROM jsonb_array_elements(p.body) x WHERE NOT EXISTS(SELECT 1 FROM jsonb_array_elements(p_accounts) t WHERE t->>'platform'=x->>'platform' AND t->>'account'=x->>'account')) THEN RAISE EXCEPTION 'OPC_ACCOUNTS_INVALID';END IF;
 FOR target IN SELECT * FROM jsonb_array_elements(p_accounts) ORDER BY value->>'platform',value->>'account' LOOP
  IF target-ARRAY['platform','account','expectedRevision']<>'{}' OR NOT EXISTS(SELECT 1 FROM jsonb_array_elements(p.body) x WHERE x->>'platform'=target->>'platform' AND x->>'account'=target->>'account') THEN RAISE EXCEPTION 'OPC_ACCOUNTS_INVALID';END IF;
  SELECT * INTO ac FROM opc_accounts WHERE actor_id=p_actor_id AND platform=target->>'platform' AND account_key=target->>'account' FOR UPDATE;
  IF (managed IS NOT NULL OR EXISTS(SELECT FROM opc_businesses WHERE id=ac.business_id AND strategy_version=1))
   AND NOT EXISTS(SELECT FROM growth_strategy_bindings l WHERE l.account_project_id=ac.project_id AND l.business_id=managed
    AND l.effective_version_id=v.id AND growth_position_valid(p_actor_id,managed,ac.project_id,l.id))
  THEN RAISE EXCEPTION 'OPC_VERSION_CONFLICT'; END IF;
  IF ac.project_id IS NULL THEN
   IF target->>'expectedRevision' IS NOT NULL THEN RAISE EXCEPTION 'OPC_ACCOUNT_CONFLICT';END IF;
   INSERT INTO artifact_projects(id,actor_id,module_id,skill_id,work_kind,work_title) VALUES(gen_random_uuid(),p_actor_id,src.module_id,src.skill_id,'account',target->>'account') RETURNING id INTO ac.project_id;
   INSERT INTO opc_accounts(project_id,actor_id,platform,account_key,source_version_id) VALUES(ac.project_id,p_actor_id,target->>'platform',target->>'account',v.id) RETURNING * INTO ac;
  ELSE
   IF ac.revision IS DISTINCT FROM (target->>'expectedRevision')::bigint THEN RAISE EXCEPTION 'OPC_ACCOUNT_CONFLICT';END IF;
   IF managed IS NULL THEN
    UPDATE opc_accounts SET source_version_id=v.id,revision=revision+1 WHERE project_id=ac.project_id RETURNING * INTO ac;
   END IF;
  END IF;
  FOR item IN SELECT * FROM jsonb_array_elements(p.body) x WHERE x->>'platform'=ac.platform AND x->>'account'=ac.account_key LOOP
   SELECT * INTO olditem FROM opc_items WHERE plan_id=p.id AND item_key=(item->>'id')::uuid;
   IF olditem.work_item_id IS NULL THEN
    wid:=gen_random_uuid();
    INSERT INTO artifact_projects(id,actor_id,module_id,skill_id,work_kind,source_project_id,work_title) VALUES(wid,p_actor_id,src.module_id,src.skill_id,'script',ac.project_id,item->>'title');
    INSERT INTO opc_items VALUES(wid,p.id,(item->>'id')::uuid,ac.project_id,v.id,item->>'brief',(item->>'day')::date);
    IF current_setting('graylum.work_plan',true)=p.id::text THEN
     binding:=jsonb_build_object('sessionId',current_setting('graylum.work_entry')::uuid);
    ELSE
     binding:=runtime_start(p_actor_id,wid,jsonb_build_object('scope',jsonb_build_object('kind','work_item','projectId',ac.project_id,'workItemId',wid)));
    PERFORM runtime_material(p_actor_id,(binding->>'sessionId')::uuid,'save',wid,0,opc_work_material_payload(wid));
    END IF;
   ELSE
    wid:=olditem.work_item_id;
    SELECT jsonb_build_object('sessionId',id) INTO binding FROM runtime_sessions WHERE actor_id=p_actor_id AND scope=growth_default_scope(p_actor_id,ac.project_id,wid);
   END IF;
   result:=result||jsonb_build_array(jsonb_build_object('projectId',ac.project_id,'workItemId',wid,'sessionId',binding->>'sessionId','itemId',item->>'id'));
  END LOOP;
 END LOOP;
 INSERT INTO opc_handoffs VALUES(p_actor_id,p_request_id,d.draft_id,req,result);
 RETURN result;
END $function$;

CREATE OR REPLACE FUNCTION public.opc_library_before_workspace_ui(p_actor_id uuid, p_search text DEFAULT ''::text, p_from date DEFAULT NULL::date, p_to date DEFAULT NULL::date)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE q text:='%'||lower(trim(coalesce(p_search,'')))||'%';
BEGIN
 PERFORM bill2_actor(p_actor_id);
 RETURN jsonb_build_object('businesses',coalesce((SELECT jsonb_agg(jsonb_build_object(
  'businessId',b.id,'name',b.name,'revision',b.revision,'sourceVersionId',b.current_source_version_id,
  'sourceAvailable',CASE WHEN b.current_source_version_id IS NULL THEN false ELSE opc_source_allowed(p_actor_id,b.current_source_version_id) END,
  'accounts',coalesce((SELECT jsonb_agg(jsonb_build_object('projectId',a.project_id,'platform',a.platform,'account',a.account_key,'stage',a.stage,'revision',a.revision,
   'strategyDraftId',(SELECT d.draft_id FROM artifact_versions v JOIN opc_drafts d ON d.project_id=v.project_id AND d.actor_id=p_actor_id
    WHERE v.id=a.source_version_id AND opc_source_allowed(p_actor_id,v.id)
     AND NOT EXISTS(SELECT 1 FROM bill2_drafts retired WHERE retired.id=d.draft_id AND retired.revoked)
    LIMIT 1),
   'items',coalesce((SELECT jsonb_agg(jsonb_build_object('workItemId',i.work_item_id,'sourceVersionId',i.source_version_id,'title',coalesce(ed.title,p.work_title),'brief',CASE WHEN opc_source_allowed(p_actor_id,i.source_version_id) THEN coalesce(ed.brief,i.brief) ELSE NULL END,'day',coalesce(ed.day,i.day),'revision',coalesce(ed.revision,1),'contentType',opc_item_content_type(i.work_item_id),'sessionId',s.id,'sourceAvailable',opc_source_allowed(p_actor_id,i.source_version_id),
    'lastActivityAt',coalesce((SELECT max(c.created_at) FROM opc_content_versions c WHERE c.work_item_id=i.work_item_id AND c.kind<>'copy'),p.created_at),
    'content',coalesce((WITH source_checks AS MATERIALIZED (
     SELECT version.*,opc_content_allowed(p_actor_id,version.id) AS source_allowed
     FROM opc_content_versions version WHERE version.work_item_id=i.work_item_id AND version.erased_at IS NULL AND version.kind<>'copy'
    ), checked AS MATERIALIZED (
     SELECT v.*,CASE WHEN v.source_allowed THEN true ELSE content_erasure_saved_fallback(p_actor_id,v.id) END AS allowed
     FROM source_checks v) SELECT jsonb_agg(jsonb_build_object('id',c.id,'kind',c.kind,'version',c.version,'status',c.status,'title',CASE WHEN c.allowed THEN c.title ELSE NULL END,'body',CASE WHEN c.allowed THEN c.body ELSE NULL END,'contentAvailable',c.allowed,'sourceAvailable',c.source_allowed,'sourceContentId',c.source_content_id,'executionId',c.execution_id,'turnId',c.turn_id,'requestId',c.request_id,'createdAt',c.created_at) ORDER BY c.created_at) FROM checked c),'[]'::jsonb)) ORDER BY i.day,p.work_title)
    FROM opc_items i JOIN artifact_projects p ON p.id=i.work_item_id LEFT JOIN opc_item_edits ed ON ed.work_item_id=i.work_item_id LEFT JOIN runtime_sessions s ON s.actor_id=p_actor_id AND s.scope=growth_default_scope(p_actor_id,a.project_id,i.work_item_id)
    WHERE i.erased_at IS NULL AND p.erased_at IS NULL AND p.content_deleted_at IS NULL
 -- D7 library roots
 AND i.account_project_id=a.project_id AND (p_from IS NULL OR coalesce(ed.day,i.day)>=p_from) AND (p_to IS NULL OR coalesce(ed.day,i.day)<=p_to)
     AND (q='%%' OR lower(coalesce(ed.title,p.work_title)) LIKE q OR (opc_source_allowed(p_actor_id,i.source_version_id) AND lower(coalesce(ed.brief,i.brief)) LIKE q))),'[]'::jsonb)) ORDER BY a.platform,a.account_key)
   FROM opc_accounts a WHERE a.erased_at IS NULL AND a.actor_id=p_actor_id AND a.business_id=b.id),'[]'::jsonb)) ORDER BY b.created_at)
  FROM opc_businesses b WHERE b.actor_id=p_actor_id),'[]'::jsonb));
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
    'items',(SELECT coalesce(jsonb_agg(jsonb_build_object('workItemId',i.work_item_id,'title',w.work_title,'day',i.day,'brief',CASE WHEN opc_source_allowed(p_actor_id,i.source_version_id) THEN i.brief ELSE NULL END,'sessionId',ss.id)),'[]') FROM opc_items i JOIN artifact_projects w ON w.id=i.work_item_id JOIN runtime_sessions ss ON ss.actor_id=p_actor_id AND ss.scope=growth_default_scope(p_actor_id,ac.project_id,i.work_item_id) WHERE i.account_project_id=ac.project_id))),'[]') FROM opc_accounts ac WHERE actor_id=p_actor_id));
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
  IF work IS NULL OR m.session_id IS NULL OR m.content-'work' IS DISTINCT FROM growth_session_material(p_actor_id,s.scope)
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

CREATE OR REPLACE FUNCTION public.opc_work_source(p_actor_id uuid, p_session_id uuid, p_kind text)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE s runtime_sessions;
BEGIN
 SELECT * INTO s FROM runtime_sessions WHERE id=p_session_id AND actor_id=p_actor_id;
 IF s.id IS NULL OR s.scope->>'kind' IS DISTINCT FROM 'work_item' THEN RETURN jsonb_build_object('status','none'); END IF;
 IF s.scope?'audience' THEN RETURN jsonb_build_object('status','none'); END IF;
 RETURN opc_content_source_pick(p_actor_id,(s.scope->>'workItemId')::uuid,p_kind,NULL,false);
END $function$;

CREATE OR REPLACE FUNCTION public.runtime_admit_source_check(p_actor_id uuid, s runtime_sessions, p_payload jsonb)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE frozen jsonb:=p_payload->'sourceContent';picked jsonb;
BEGIN
 IF frozen IS NULL THEN RETURN;END IF;
 IF jsonb_typeof(frozen) IS DISTINCT FROM 'object' OR coalesce(frozen->>'kind','') NOT IN ('script','storyboard')
  OR coalesce(frozen->>'contentId','') !~ '^[0-9a-f-]{36}$' OR s.scope->>'kind' IS DISTINCT FROM 'work_item' THEN
  RAISE EXCEPTION 'RUNTIME_CONTENT_SOURCE_MISSING';END IF;
 IF s.scope?'audience' THEN RAISE EXCEPTION 'OPC_CONTENT_BINDING'; END IF;
 picked:=opc_content_source_pick(p_actor_id,(s.scope->>'workItemId')::uuid,frozen->>'kind',(frozen->>'contentId')::uuid,true);
 IF picked->>'status'<>'ready' THEN RAISE EXCEPTION '%',picked->>'code';END IF;
END $function$;

CREATE OR REPLACE FUNCTION public.growth_take_slot(a uuid, p jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE done jsonb; b uuid:=(p->>'businessId')::uuid; sl growth_plan_slots; w uuid;
BEGIN
 PERFORM 1 FROM opc_items i JOIN opc_accounts ac ON ac.project_id=i.account_project_id WHERE ac.actor_id=a
  AND ac.business_id=b AND i.work_item_id=(p->>'workItemId')::uuid FOR NO KEY UPDATE OF i;
 IF EXISTS(SELECT FROM opc_businesses WHERE actor_id=a AND id=b AND strategy_version=1) THEN PERFORM growth_position_lock(a,b); END IF;
 done:=growth_begin(a,p,'take_slot');
 IF done IS NOT NULL THEN RETURN done; END IF;
 w:=growth_work(a,b,(p->>'workItemId')::uuid);
 IF EXISTS(SELECT FROM opc_businesses WHERE id=b AND actor_id=a AND strategy_version=1) THEN
  PERFORM report_membership_check(a);
  IF NOT EXISTS(SELECT FROM opc_items i JOIN growth_strategy_bindings l ON l.account_project_id=i.account_project_id
   JOIN growth_plan_slots slot ON slot.id=(p->>'slotId')::uuid AND slot.business_id=b
   WHERE i.work_item_id=w AND i.source_version_id=l.effective_version_id AND l.platform=ANY(slot.platforms)
    AND l.id=(SELECT g.binding_id FROM growth_goals g WHERE g.stage_id=slot.stage_id AND g.platform=l.platform ORDER BY g.version DESC LIMIT 1)
    AND growth_position_valid(a,b,i.account_project_id,l.id))
  THEN PERFORM growth_refuse('GROWTH_POSITIONING_REQUIRED'); END IF;
 END IF;
 SELECT * INTO sl FROM growth_plan_slots WHERE id=(p->>'slotId')::uuid AND business_id=b FOR UPDATE;
 IF sl.id IS NULL THEN PERFORM growth_refuse('GROWTH_NOT_FOUND'); END IF;
 IF EXISTS(SELECT FROM growth_work_origins o WHERE o.work_item_id=w AND (o.slot_id IS DISTINCT FROM sl.id
  OR EXISTS(SELECT FROM growth_tries tr WHERE tr.target_slot_id=sl.id AND tr.state='accepted' AND NOT EXISTS(
   SELECT FROM growth_work_targets t WHERE t.work_item_id=w AND t.platform=tr.platform AND t.active))))
 THEN PERFORM growth_refuse('GROWTH_PLATFORM_MISMATCH'); END IF;
 IF sl.state='taken' AND sl.work_item_id=w THEN NULL;
 ELSE
  IF sl.state='taken' THEN PERFORM growth_refuse('GROWTH_SLOT_TAKEN'); END IF;
  IF sl.state<>'open' OR sl.revision IS DISTINCT FROM (p->>'expectedRevision')::int THEN PERFORM growth_refuse('GROWTH_VERSION_CONFLICT'); END IF;
  IF EXISTS(SELECT 1 FROM growth_plan_slots WHERE work_item_id=w) THEN PERFORM growth_refuse('GROWTH_WORK_PLANNED'); END IF;
  IF EXISTS(SELECT 1 FROM growth_tries WHERE target_slot_id=sl.id AND state='accepted')
   AND EXISTS(SELECT 1 FROM growth_tries WHERE target_work_item_id=w AND state='accepted') THEN PERFORM growth_refuse('GROWTH_TARGET_TAKEN'); END IF;
  -- The same rule as when advice is accepted: the reviewed work itself, or one already out there, cannot be the next step.
  IF EXISTS(SELECT 1 FROM growth_tries t JOIN growth_publications g ON g.work_item_id=w AND g.platform=t.platform AND g.state IN ('published','unknown')
    WHERE t.target_slot_id=sl.id AND t.state='accepted') THEN PERFORM growth_refuse('GROWTH_TARGET_PUBLISHED'); END IF;
  UPDATE growth_plan_slots SET state='taken',work_item_id=w,revision=revision+1,updated_at=clock_timestamp() WHERE id=sl.id RETURNING * INTO sl;
  -- The change planned for this step goes with the work that takes it, and the other way round.
  UPDATE growth_tries SET target_work_item_id=w,target_slot_id=sl.id,revision=revision+1,updated_at=clock_timestamp()
   WHERE state='accepted' AND (target_slot_id=sl.id OR target_work_item_id=w);
 END IF;
 RETURN growth_done(a,p,'take_slot',jsonb_build_object('slotId',sl.id,'revision',sl.revision,'workItemId',w));
END $function$;

CREATE OR REPLACE FUNCTION public.opc_library_edit(p_actor_id uuid, p_request_id uuid, p_target text, p_target_id uuid, p_expected_revision bigint, p_patch jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE saved opc_library_requests;payload jsonb;result jsonb;i opc_items;ed opc_item_edits;a opc_accounts;b opc_businesses;s runtime_sessions;n bigint;title text;current_revision bigint;
BEGIN
 IF p_target='item' AND EXISTS(SELECT FROM growth_work_origins o WHERE o.actor_id=p_actor_id AND o.work_item_id=p_target_id)
  THEN RAISE EXCEPTION 'OPC_CONTENT_BINDING' USING ERRCODE='42501'; END IF;
 -- 0324 archived business guard
 IF true THEN PERFORM opc_assert_business_writable(p_actor_id,jsonb_build_object(CASE WHEN p_target='business' THEN 'businessId' ELSE 'projectId' END,p_target_id)); END IF;

 PERFORM bill2_actor(p_actor_id);
 PERFORM pg_advisory_xact_lock(hashtextextended(p_actor_id::text||p_request_id::text,116));
 payload:=jsonb_build_object('target',p_target,'targetId',p_target_id,'expectedRevision',p_expected_revision,'patch',p_patch);
 SELECT * INTO saved FROM opc_library_requests WHERE actor_id=p_actor_id AND request_id=p_request_id;
 IF FOUND THEN IF saved.payload<>payload THEN RAISE EXCEPTION 'OPC_REQUEST_CONFLICT';END IF;RETURN saved.result;END IF;
 IF p_target='business' THEN
  IF p_patch-ARRAY['name']<>'{}' OR char_length(trim(coalesce(p_patch->>'name',''))) NOT BETWEEN 1 AND 120 THEN RAISE EXCEPTION 'OPC_LIBRARY_INVALID';END IF;
  PERFORM 1 FROM profiles WHERE id=p_actor_id FOR KEY SHARE;
  UPDATE opc_businesses SET name=trim(p_patch->>'name'),revision=revision+1 WHERE id=p_target_id AND actor_id=p_actor_id AND revision=p_expected_revision RETURNING * INTO b;
  IF b.id IS NULL THEN RAISE EXCEPTION 'OPC_VERSION_CONFLICT';END IF;result:=jsonb_build_object('revision',b.revision);
 ELSIF p_target='account' THEN
  IF p_patch-ARRAY['stage']<>'{}' OR coalesce(p_patch->>'stage','') NOT IN ('unknown','starting','growing','mature') THEN RAISE EXCEPTION 'OPC_LIBRARY_INVALID';END IF;
  PERFORM 1 FROM profiles WHERE id=p_actor_id FOR KEY SHARE;
  UPDATE opc_accounts SET stage=p_patch->>'stage',revision=revision+1 WHERE project_id=p_target_id AND actor_id=p_actor_id AND revision=p_expected_revision RETURNING * INTO a;
  IF a.project_id IS NULL THEN RAISE EXCEPTION 'OPC_VERSION_CONFLICT';END IF;result:=jsonb_build_object('revision',a.revision);
 ELSIF p_target='item' THEN
  IF (p_patch ? 'contentType' AND coalesce(p_patch->>'contentType','') NOT IN ('article','image_text','video','unknown')) OR p_patch-ARRAY['title','brief','day','contentType']<>'{}' OR char_length(trim(coalesce(p_patch->>'title',''))) NOT BETWEEN 1 AND 160
   OR char_length(trim(coalesce(p_patch->>'brief',''))) NOT BETWEEN 1 AND 2000 OR coalesce(p_patch->>'day','')!~'^\d{4}-\d{2}-\d{2}$' THEN RAISE EXCEPTION 'OPC_LIBRARY_INVALID';END IF;
  SELECT wi.* INTO i FROM opc_items wi JOIN artifact_projects p ON p.id=wi.work_item_id WHERE wi.work_item_id=p_target_id AND p.actor_id=p_actor_id AND opc_source_allowed(p_actor_id,wi.source_version_id) FOR NO KEY UPDATE OF wi;
  IF i.work_item_id IS NULL THEN RAISE EXCEPTION 'OPC_DENIED';END IF;
  SELECT * INTO ed FROM opc_item_edits WHERE work_item_id=i.work_item_id FOR UPDATE;
  current_revision:=coalesce(ed.revision,1);
  IF current_revision<>p_expected_revision THEN RAISE EXCEPTION 'OPC_VERSION_CONFLICT';END IF;
  title:=trim(p_patch->>'title');
  INSERT INTO opc_item_edits(work_item_id,revision,title,brief,day,content_type) VALUES(i.work_item_id,current_revision+1,title,trim(p_patch->>'brief'),(p_patch->>'day')::date,coalesce(p_patch->>'contentType',opc_item_content_type(i.work_item_id)))
   ON CONFLICT(work_item_id) DO UPDATE SET revision=excluded.revision,title=excluded.title,brief=excluded.brief,day=excluded.day,content_type=excluded.content_type RETURNING * INTO ed;
  PERFORM 1 FROM profiles WHERE id=p_actor_id FOR KEY SHARE;
  UPDATE artifact_projects SET work_title=title WHERE id=i.work_item_id;
  SELECT * INTO s FROM runtime_sessions WHERE actor_id=p_actor_id AND scope=jsonb_build_object('kind','work_item','projectId',i.account_project_id,'workItemId',i.work_item_id);
  SELECT coalesce(max(revision),0) INTO n FROM runtime_scope_material WHERE session_id=s.id;
  PERFORM runtime_material(p_actor_id,s.id,'save',p_request_id,n,opc_work_material_payload(i.work_item_id));
  result:=jsonb_build_object('revision',ed.revision);
 ELSE RAISE EXCEPTION 'OPC_LIBRARY_INVALID';END IF;
 INSERT INTO opc_library_requests(actor_id,request_id,payload,result) VALUES(p_actor_id,p_request_id,payload,result);RETURN result;
END $function$;

CREATE OR REPLACE FUNCTION public.opc_work_ui_change(p_actor_id uuid, p_request_id uuid, p_work_item_id uuid, p_expected_revision bigint, p_action text, p_name text DEFAULT NULL::text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE saved opc_library_requests;payload jsonb;state opc_work_ui;result jsonb;item opc_items;ed opc_item_edits;s runtime_sessions;n bigint;
BEGIN
 IF p_action='rename' AND EXISTS(SELECT FROM growth_work_origins o WHERE o.actor_id=p_actor_id AND o.work_item_id=p_work_item_id)
  THEN RAISE EXCEPTION 'OPC_CONTENT_BINDING' USING ERRCODE='42501'; END IF;
 -- 0324 archived business guard
 IF true THEN PERFORM opc_assert_business_writable(p_actor_id,jsonb_build_object('workItemId',p_work_item_id)); END IF;

 PERFORM bill2_actor(p_actor_id);
 IF p_request_id IS NULL OR p_work_item_id IS NULL OR p_expected_revision IS NULL OR p_expected_revision<1 OR
    p_action NOT IN ('rename','pin','unpin','archive','restore','delete') OR
    (p_action='rename' AND char_length(trim(coalesce(p_name,''))) NOT BETWEEN 1 AND 160) OR
    (p_action<>'rename' AND p_name IS NOT NULL) THEN RAISE EXCEPTION 'OPC_LIBRARY_INVALID';END IF;
 PERFORM pg_advisory_xact_lock(hashtextextended(p_actor_id::text||p_request_id::text,116));
 payload:=jsonb_build_object('target','work_ui','workItemId',p_work_item_id,'expectedRevision',p_expected_revision,'action',p_action,'name',p_name);
 SELECT * INTO saved FROM opc_library_requests WHERE actor_id=p_actor_id AND request_id=p_request_id;
 IF FOUND THEN IF saved.payload<>payload THEN RAISE EXCEPTION 'OPC_REQUEST_CONFLICT';END IF;RETURN saved.result;END IF;
 SELECT i.* INTO item FROM opc_items i JOIN artifact_projects p ON p.id=i.work_item_id
  WHERE i.work_item_id=p_work_item_id AND p.actor_id=p_actor_id AND opc_source_allowed(p_actor_id,i.source_version_id) FOR NO KEY UPDATE OF i;
 IF NOT FOUND THEN RAISE EXCEPTION 'OPC_DENIED';END IF;
 SELECT * INTO state FROM opc_work_ui WHERE actor_id=p_actor_id AND work_item_id=p_work_item_id FOR UPDATE;
 IF FOUND THEN
  IF state.revision<>p_expected_revision THEN RAISE EXCEPTION 'OPC_VERSION_CONFLICT';END IF;
  IF state.deleted THEN RAISE EXCEPTION 'OPC_DENIED';END IF;
 ELSE
  IF p_expected_revision<>1 THEN RAISE EXCEPTION 'OPC_VERSION_CONFLICT';END IF;
  INSERT INTO opc_work_ui(actor_id,work_item_id) VALUES(p_actor_id,p_work_item_id) RETURNING * INTO state;
 END IF;
 UPDATE opc_work_ui SET
  display_name=CASE WHEN p_action='rename' THEN trim(p_name) ELSE display_name END,
  pinned=CASE WHEN p_action='pin' THEN true WHEN p_action IN ('unpin','archive','delete') THEN false ELSE pinned END,
  archived=CASE WHEN p_action='archive' THEN true WHEN p_action='restore' THEN false ELSE archived END,
  deleted=CASE WHEN p_action='delete' THEN true ELSE deleted END,
  revision=revision+1
 WHERE actor_id=p_actor_id AND work_item_id=p_work_item_id RETURNING * INTO state;
 IF p_action='rename' THEN
  SELECT * INTO ed FROM opc_item_edits WHERE work_item_id=p_work_item_id FOR UPDATE;
  IF FOUND THEN
   UPDATE opc_item_edits SET title=trim(p_name),revision=revision+1 WHERE work_item_id=p_work_item_id RETURNING * INTO ed;
  ELSE
   INSERT INTO opc_item_edits(work_item_id,revision,title,brief,day,content_type)
   VALUES(p_work_item_id,2,trim(p_name),item.brief,item.day,opc_item_content_type(p_work_item_id)) RETURNING * INTO ed;
  END IF;
  PERFORM 1 FROM profiles WHERE id=p_actor_id FOR KEY SHARE;
  UPDATE artifact_projects SET work_title=trim(p_name) WHERE id=p_work_item_id AND actor_id=p_actor_id;
  SELECT * INTO s FROM runtime_sessions WHERE actor_id=p_actor_id AND scope=jsonb_build_object('kind','work_item','projectId',item.account_project_id,'workItemId',item.work_item_id);
  SELECT coalesce(max(revision),0) INTO n FROM runtime_scope_material WHERE session_id=s.id;
  PERFORM runtime_material(p_actor_id,s.id,'save',p_request_id,n,jsonb_build_object('brief','内容类型：'||ed.content_type||E'\n标题：'||ed.title||E'\n简报：'||ed.brief,'material',coalesce(opc_profile(item.source_version_id)::text,''),'roundId',NULL));
 END IF;
 result:=jsonb_build_object('revision',state.revision,'displayName',state.display_name,'pinned',state.pinned,'archived',state.archived,'deleted',state.deleted);
 INSERT INTO opc_library_requests(actor_id,request_id,payload,result) VALUES(p_actor_id,p_request_id,payload,result);
 RETURN result;
END $function$;

CREATE OR REPLACE FUNCTION public.opc_content_manual_save(p_actor_id uuid, p_work_item_id uuid, p_request_id uuid, p_expected_version bigint, p_source_content_id uuid, p_kind text, p_status text, p_title text, p_body text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE i opc_items;s runtime_sessions;c opc_content_versions;previous opc_content_versions;
 n bigint;material_revision bigint;clean_title text:=trim(coalesce(p_title,''));
 clean_body text:=trim(coalesce(p_body,''));
BEGIN
 IF EXISTS(SELECT FROM growth_work_origins o WHERE o.actor_id=p_actor_id AND o.work_item_id=p_work_item_id)
  THEN RAISE EXCEPTION 'OPC_CONTENT_BINDING' USING ERRCODE='42501'; END IF;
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
  AND scope=jsonb_build_object('kind','work_item','projectId',i.account_project_id,'workItemId',i.work_item_id);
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
  IF n>0 THEN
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
   source_content_id,execution_id,request_id)
   VALUES(p_actor_id,p_work_item_id,p_kind,n+1,p_status,clean_title,clean_body,
    p_source_content_id,NULL,p_request_id) RETURNING * INTO c;
  -- A1 saved bodies stay out of scope material; injection is per derived turn (A2).
 END IF;
 RETURN jsonb_build_object('id',c.id,'kind',c.kind,'version',c.version,
  'status',c.status,'title',c.title,'body',c.body);
END $function$;

CREATE OR REPLACE FUNCTION public.opc_content_from_turn(p_actor_id uuid, p_work_item_id uuid, p_request_id uuid, p_expected_version bigint, p_kind text, p_status text, p_turn_id bigint, p_source_content_id uuid DEFAULT NULL::uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE i opc_items;s runtime_sessions;t turns;c opc_content_versions;n bigint;source opc_content_versions;body text;frozen uuid;
  head turns;step turns;chain bigint[];k integer;
BEGIN
 IF EXISTS(SELECT FROM growth_work_origins o WHERE o.actor_id=p_actor_id AND o.work_item_id=p_work_item_id)
  THEN RAISE EXCEPTION 'OPC_CONTENT_BINDING' USING ERRCODE='42501'; END IF;
 PERFORM opc_assert_business_writable(p_actor_id,jsonb_build_object('workItemId',p_work_item_id));
 IF EXISTS(SELECT 1 FROM opc_content_versions WHERE actor_id=p_actor_id AND request_id=p_request_id AND kind=p_kind AND erased_at IS NOT NULL) THEN RAISE EXCEPTION 'CONTENT_ERASED' USING ERRCODE='42501'; END IF;
 PERFORM bill2_actor(p_actor_id);
 SELECT wi.* INTO i FROM opc_items wi JOIN artifact_projects p ON p.id=wi.work_item_id WHERE wi.work_item_id=p_work_item_id AND p.actor_id=p_actor_id;
 -- The session first, then the turn (turn_open's order): a delete that marked this conversation is seen below, one that waits
 -- sees the version committed and cleans it (opc_work_result_turn).
 SELECT * INTO s FROM runtime_sessions WHERE actor_id=p_actor_id AND scope=jsonb_build_object('kind','work_item','projectId',i.account_project_id,'workItemId',i.work_item_id) FOR SHARE;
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
  INSERT INTO opc_content_versions(actor_id,work_item_id,kind,version,status,body,source_content_id,turn_actor_id,turn_id,request_id)
   VALUES(p_actor_id,p_work_item_id,p_kind,n+1,p_status,body,p_source_content_id,p_actor_id,p_turn_id,p_request_id) RETURNING * INTO c;
 END IF;
 RETURN jsonb_build_object('id',c.id,'kind',c.kind,'version',c.version,'status',c.status,'body',c.body);
END $function$;

CREATE OR REPLACE FUNCTION public.opc_video_material_prepare(p_actor_id uuid, p_work_item_id uuid, p_request_id uuid, p_source_script_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE i opc_items;s runtime_sessions;script opc_content_versions;binding opc_video_material_bindings;m runtime_scope_material;result jsonb;n bigint;material_request uuid:=gen_random_uuid();
BEGIN
 IF EXISTS(SELECT FROM growth_work_origins o WHERE o.actor_id=p_actor_id AND o.work_item_id=p_work_item_id)
  THEN RAISE EXCEPTION 'OPC_CONTENT_BINDING' USING ERRCODE='42501'; END IF;
 -- 0324 archived business guard
 IF true THEN PERFORM opc_assert_business_writable(p_actor_id,jsonb_build_object('workItemId',p_work_item_id)); END IF;

 PERFORM bill2_actor(p_actor_id);
 SELECT wi.* INTO i FROM opc_items wi JOIN artifact_projects p ON p.id=wi.work_item_id
  WHERE wi.work_item_id=p_work_item_id AND p.actor_id=p_actor_id AND opc_source_allowed(p_actor_id,wi.source_version_id);
 SELECT * INTO s FROM runtime_sessions WHERE actor_id=p_actor_id AND scope=jsonb_build_object('kind','work_item','projectId',i.account_project_id,'workItemId',i.work_item_id) FOR UPDATE;
 SELECT * INTO script FROM opc_content_versions WHERE id=p_source_script_id AND actor_id=p_actor_id AND work_item_id=p_work_item_id AND kind='script' AND status='final';
 IF i.work_item_id IS NULL OR s.id IS NULL OR script.id IS NULL OR NOT opc_content_allowed(p_actor_id,script.id) THEN RAISE EXCEPTION 'OPC_CONTENT_BINDING';END IF;
 SELECT * INTO binding FROM opc_video_material_bindings WHERE actor_id=p_actor_id AND request_id=p_request_id;
 IF binding.request_id IS NOT NULL THEN
  IF binding.work_item_id<>p_work_item_id OR binding.source_script_id<>p_source_script_id OR binding.session_id<>s.id THEN RAISE EXCEPTION 'OPC_REQUEST_CONFLICT';END IF;
  SELECT * INTO m FROM runtime_scope_material WHERE session_id=binding.session_id AND revision=binding.material_revision;
  IF m.session_id IS NULL OR m.revoked THEN RAISE EXCEPTION 'OPC_CONTENT_BINDING';END IF;
  RETURN jsonb_build_object('sessionId',m.session_id,'revision',m.revision,'hash',m.content_hash);
 END IF;
 SELECT coalesce(max(revision),0) INTO n FROM runtime_scope_material WHERE session_id=s.id;
 result:=runtime_material(p_actor_id,s.id,'save',material_request,n,jsonb_build_object('brief','已定稿口播稿：'||script.body,'material',coalesce(opc_profile(i.source_version_id)::text,''),'roundId',NULL));
 INSERT INTO opc_video_material_bindings(actor_id,request_id,work_item_id,source_script_id,session_id,material_revision)
  VALUES(p_actor_id,p_request_id,p_work_item_id,p_source_script_id,s.id,(result->>'revision')::bigint);
 RETURN result;
END $function$;

-- opc_video_material_prepare(uuid,uuid,uuid,uuid,boolean,boolean,bigint,bigint)
CREATE OR REPLACE FUNCTION public.opc_video_material_prepare(p_actor_id uuid, p_work_item_id uuid, p_request_id uuid, p_source_script_id uuid, p_storyboard boolean, p_editing boolean, p_expected_storyboard_version bigint, p_expected_editing_version bigint)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE i opc_items;s runtime_sessions;script opc_content_versions;source_story opc_content_versions;binding opc_video_material_bindings;m runtime_scope_material;result jsonb;n bigint;material_request uuid:=gen_random_uuid();conflict record;package jsonb;want_story boolean;want_edit boolean;
BEGIN
 IF EXISTS(SELECT FROM growth_work_origins o WHERE o.actor_id=p_actor_id AND o.work_item_id=p_work_item_id)
  THEN RAISE EXCEPTION 'OPC_CONTENT_BINDING' USING ERRCODE='42501'; END IF;
 -- 0324 archived business guard
 IF true THEN PERFORM opc_assert_business_writable(p_actor_id,jsonb_build_object('workItemId',p_work_item_id)); END IF;

 PERFORM bill2_actor(p_actor_id);
 -- The all-false form is the terminal action for a material claim whose
 -- Runtime admission is now proven absent. It reuses the existing immutable
 -- request identity and material revocation; no second claim ledger exists.
 PERFORM pg_advisory_xact_lock(hashtextextended(p_actor_id::text||p_request_id::text,107));
 IF NOT coalesce(p_storyboard,false) AND NOT coalesce(p_editing,false) THEN
  SELECT * INTO binding FROM opc_video_material_bindings WHERE actor_id=p_actor_id AND request_id=p_request_id;
  IF binding.request_id IS NULL OR binding.work_item_id<>p_work_item_id OR binding.source_script_id<>p_source_script_id
   OR (binding.expected_storyboard_version IS NOT NULL AND binding.expected_storyboard_version<>p_expected_storyboard_version)
   OR (binding.expected_editing_version IS NOT NULL AND binding.expected_editing_version<>p_expected_editing_version)
   THEN RAISE EXCEPTION 'OPC_CONTENT_PENDING';END IF;
  -- Runtime admission uses the same request-then-session lock order. Once this
  -- lock is held, either an execution already froze this exact material and
  -- the claim stays recoverable, or a later admission observes the revocation.
  PERFORM 1 FROM runtime_sessions WHERE id=binding.session_id AND actor_id=p_actor_id FOR UPDATE;
  SELECT * INTO m FROM runtime_scope_material WHERE session_id=binding.session_id AND revision=binding.material_revision;
  IF m.session_id IS NULL OR EXISTS(SELECT 1 FROM turns t WHERE t.actor_id=p_actor_id AND t.request_id=p_request_id)
  THEN RAISE EXCEPTION 'OPC_CONTENT_PENDING';END IF;
  result:=runtime_material(p_actor_id,binding.session_id,'revoke',NULL,binding.material_revision,NULL);
  RETURN result||jsonb_build_object('abandoned',true);
 END IF;
 PERFORM pg_advisory_xact_lock(hashtextextended(p_actor_id::text||p_work_item_id::text,119));
 SELECT wi.* INTO i FROM opc_items wi JOIN artifact_projects p ON p.id=wi.work_item_id
  WHERE wi.work_item_id=p_work_item_id AND p.actor_id=p_actor_id AND opc_source_allowed(p_actor_id,wi.source_version_id);
 SELECT * INTO s FROM runtime_sessions WHERE actor_id=p_actor_id AND scope=jsonb_build_object('kind','work_item','projectId',i.account_project_id,'workItemId',i.work_item_id) FOR UPDATE;
 SELECT * INTO script FROM opc_content_versions WHERE id=p_source_script_id AND actor_id=p_actor_id AND work_item_id=p_work_item_id AND kind='script' AND status='final';
 IF i.work_item_id IS NULL OR s.id IS NULL OR script.id IS NULL OR NOT opc_content_allowed(p_actor_id,script.id) THEN RAISE EXCEPTION 'OPC_CONTENT_BINDING';END IF;
 SELECT * INTO binding FROM opc_video_material_bindings WHERE actor_id=p_actor_id AND request_id=p_request_id;
 IF binding.request_id IS NOT NULL THEN
  IF binding.work_item_id<>p_work_item_id OR binding.source_script_id<>p_source_script_id OR binding.session_id<>s.id
   OR (binding.storyboard IS NOT NULL AND binding.storyboard IS DISTINCT FROM p_storyboard)
   OR (binding.editing IS NOT NULL AND binding.editing IS DISTINCT FROM p_editing)
   OR (binding.expected_storyboard_version IS NOT NULL AND binding.expected_storyboard_version<>p_expected_storyboard_version)
   OR (binding.expected_editing_version IS NOT NULL AND binding.expected_editing_version<>p_expected_editing_version)
   THEN RAISE EXCEPTION 'OPC_REQUEST_CONFLICT';END IF;
  SELECT * INTO m FROM runtime_scope_material WHERE session_id=binding.session_id AND revision=binding.material_revision;
  IF m.session_id IS NULL OR m.revoked THEN RAISE EXCEPTION 'OPC_CONTENT_BINDING';END IF;
  RETURN jsonb_build_object('sessionId',m.session_id,'revision',m.revision,'hash',m.content_hash);
 END IF;
 IF opc_item_content_type(p_work_item_id)<>'video' THEN RAISE EXCEPTION 'OPC_VIDEO_TYPE_REQUIRED';END IF;
 -- A new editing-only request must freeze the actual matching storyboard.
 -- The existing binding replay above intentionally retains old paid requests.
 IF p_editing AND NOT p_storyboard THEN
  SELECT * INTO source_story FROM opc_content_versions WHERE actor_id=p_actor_id AND work_item_id=p_work_item_id AND kind='storyboard' AND status='final' AND source_content_id=script.id ORDER BY version DESC LIMIT 1;
  IF source_story.id IS NULL OR NOT opc_content_allowed(p_actor_id,source_story.id) THEN RAISE EXCEPTION 'OPC_STORYBOARD_REQUIRED';END IF;
  IF source_story.version<>p_expected_storyboard_version THEN RAISE EXCEPTION 'OPC_VERSION_CONFLICT';END IF;
 END IF;
 IF EXISTS(SELECT 1 FROM opc_content_versions c WHERE c.actor_id=p_actor_id AND c.work_item_id=p_work_item_id AND c.source_content_id=script.id
  AND ((p_storyboard AND c.kind='storyboard') OR (p_editing AND c.kind='editing'))) THEN RAISE EXCEPTION 'OPC_CONTENT_ALREADY_GENERATED';END IF;
 IF p_storyboard THEN SELECT coalesce(max(version),0) INTO n FROM opc_content_versions WHERE work_item_id=p_work_item_id AND kind='storyboard';IF n<>p_expected_storyboard_version THEN RAISE EXCEPTION 'OPC_VERSION_CONFLICT';END IF;END IF;
 IF p_editing THEN SELECT coalesce(max(version),0) INTO n FROM opc_content_versions WHERE work_item_id=p_work_item_id AND kind='editing';IF n<>p_expected_editing_version THEN RAISE EXCEPTION 'OPC_VERSION_CONFLICT';END IF;END IF;
 -- A completed and saved binding no longer occupies the global kind/version
 -- slot. Cancelled or structurally invalid terminal output may be retried only
 -- under a new explicit request. Every other overlap is still recoverable and
 -- therefore blocks a second paid dispatch.
 FOR conflict IN
  -- The claimed request ran on the old path or as a turn: a turn that closed any other way than completed retries like a cancelled execution.
  SELECT b.*,t.id::text execution_id,
   CASE WHEN t.close_kind='completed' THEN 'completed' WHEN t.close_kind IS NOT NULL THEN 'cancelled' WHEN t.id IS NOT NULL THEN 'running' END execution_state,
   (SELECT string_agg(sm.content,E'\n\n' ORDER BY sm.seq) FROM session_messages sm WHERE sm.session_id=t.session_id AND sm.turn_id=t.id AND sm.role='assistant' AND sm.visible) raw,
   material_row.revoked material_revoked
  FROM opc_video_material_bindings b
  LEFT JOIN LATERAL opc_turn_latest(b.actor_id,b.request_id) t ON true
  LEFT JOIN runtime_scope_material material_row ON material_row.session_id=b.session_id AND material_row.revision=b.material_revision
  WHERE b.actor_id=p_actor_id AND b.work_item_id=p_work_item_id AND b.request_id<>p_request_id
   AND ((p_storyboard AND coalesce(b.storyboard,true)) OR (p_editing AND coalesce(b.editing,true)))
 LOOP
  IF coalesce(conflict.material_revoked,false) THEN CONTINUE;END IF;
  -- A claim whose request never opened (no execution, no turn) and is older than the window is abandoned: the page that made it opens
  -- the request at once, and nobody else can release it (another browser, cleared storage). Its material is revoked here, in this
  -- transaction under the session lock: the old request can no longer open (opc_work_check, and opc_work_verify after an open that
  -- raced this), so it cannot pay for what the new claim is about to make.
  IF conflict.execution_id IS NULL AND conflict.created_at < now() - interval '10 minutes' THEN
   PERFORM runtime_material(p_actor_id,conflict.session_id,'revoke',NULL,conflict.material_revision,NULL);CONTINUE;
  END IF;
  package:=NULL;
  IF conflict.execution_state='completed' THEN BEGIN package:=conflict.raw::jsonb;EXCEPTION WHEN others THEN package:=NULL;END;END IF;
  -- 0118 rows predate explicit choice columns. Infer only a structurally valid
  -- completed package; an unknown/nonterminal legacy row remains conservative.
  want_story:=coalesce(conflict.storyboard,true);want_edit:=coalesce(conflict.editing,true);
  IF conflict.storyboard IS NULL AND conflict.editing IS NULL THEN
   want_story:=jsonb_typeof(package)='object' AND package-ARRAY['storyboard']='{}'::jsonb
    AND jsonb_typeof(package->'storyboard')='string' AND char_length(package->>'storyboard') BETWEEN 1 AND 20000;
   want_edit:=jsonb_typeof(package)='object' AND package-ARRAY['editing']='{}'::jsonb
    AND jsonb_typeof(package->'editing')='string' AND char_length(package->>'editing') BETWEEN 1 AND 20000;
   IF jsonb_typeof(package)='object' AND package-ARRAY['storyboard','editing']='{}'::jsonb
    AND jsonb_typeof(package->'storyboard')='string' AND char_length(package->>'storyboard') BETWEEN 1 AND 20000
    AND jsonb_typeof(package->'editing')='string' AND char_length(package->>'editing') BETWEEN 1 AND 20000
   THEN want_story:=true;want_edit:=true;END IF;
   IF NOT want_story AND NOT want_edit THEN want_story:=true;want_edit:=true;END IF;
  END IF;
  -- A recovered legacy single-kind request releases only the kind proven by
  -- its exact terminal package and saved artifact. It must not reserve both
  -- kinds forever or block the same kind for a newly finalized script.
  IF (NOT want_story OR EXISTS(SELECT 1 FROM opc_content_versions c WHERE c.actor_id=conflict.actor_id AND c.request_id=conflict.request_id AND c.kind='storyboard' AND c.source_content_id=conflict.source_script_id))
   AND (NOT want_edit OR EXISTS(SELECT 1 FROM opc_content_versions c WHERE c.actor_id=conflict.actor_id AND c.request_id=conflict.request_id AND c.kind='editing' AND c.source_content_id=conflict.source_script_id))
  THEN CONTINUE;END IF;
  IF NOT ((p_storyboard AND want_story) OR (p_editing AND want_edit)) THEN CONTINUE;END IF;
  IF conflict.execution_id IS NULL OR conflict.execution_state NOT IN ('cancelled','completed') THEN RAISE EXCEPTION 'OPC_CONTENT_ALREADY_GENERATED';END IF;
  IF conflict.execution_state='cancelled' THEN CONTINUE;END IF;
  IF jsonb_typeof(package)='object'
   AND ((want_story AND want_edit AND package-ARRAY['storyboard','editing']='{}'::jsonb)
    OR (want_story AND NOT want_edit AND package-ARRAY['storyboard']='{}'::jsonb)
    OR (want_edit AND NOT want_story AND package-ARRAY['editing']='{}'::jsonb))
   AND (NOT want_story OR (jsonb_typeof(package->'storyboard')='string' AND char_length(package->>'storyboard') BETWEEN 1 AND 20000))
   AND (NOT want_edit OR (jsonb_typeof(package->'editing')='string' AND char_length(package->>'editing') BETWEEN 1 AND 20000))
   THEN RAISE EXCEPTION 'OPC_CONTENT_ALREADY_GENERATED';END IF;
 END LOOP;
 SELECT coalesce(max(revision),0) INTO n FROM runtime_scope_material WHERE session_id=s.id;
 result:=runtime_material(p_actor_id,s.id,'save',material_request,n,jsonb_build_object('brief','已定稿口播稿：'||script.body,'material',CASE WHEN source_story.id IS NULL THEN coalesce(opc_profile(i.source_version_id)::text,'') ELSE jsonb_build_object('positioning',opc_profile(i.source_version_id),'sourceStoryboardId',source_story.id,'storyboardVersion',source_story.version,'storyboard',source_story.body)::text END,'roundId',NULL));
 INSERT INTO opc_video_material_bindings(actor_id,request_id,work_item_id,source_script_id,session_id,material_revision,storyboard,editing,expected_storyboard_version,expected_editing_version)
  VALUES(p_actor_id,p_request_id,p_work_item_id,p_source_script_id,s.id,(result->>'revision')::bigint,p_storyboard,p_editing,p_expected_storyboard_version,p_expected_editing_version);
 RETURN result;
END $function$;

CREATE OR REPLACE FUNCTION public.opc_video_results_from_turn(p_actor_id uuid, p_work_item_id uuid, p_request_id uuid, p_turn_id bigint, p_source_script_id uuid, p_expected_storyboard_version bigint, p_expected_editing_version bigint, p_storyboard boolean, p_editing boolean)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE i opc_items;s runtime_sessions;t turns;script opc_content_versions;binding opc_video_material_bindings;raw text;package jsonb;story opc_content_versions;editing_result opc_content_versions;n bigint;result jsonb:='{}';
BEGIN
 IF EXISTS(SELECT FROM growth_work_origins o WHERE o.actor_id=p_actor_id AND o.work_item_id=p_work_item_id)
  THEN RAISE EXCEPTION 'OPC_CONTENT_BINDING' USING ERRCODE='42501'; END IF;
 -- 0324 archived business guard
 IF true THEN PERFORM opc_assert_business_writable(p_actor_id,jsonb_build_object('workItemId',p_work_item_id)); END IF;

 PERFORM bill2_actor(p_actor_id);
 IF NOT coalesce(p_storyboard,false) AND NOT coalesce(p_editing,false) THEN RAISE EXCEPTION 'OPC_CONTENT_CHOICE_INVALID';END IF;
 SELECT b.* INTO binding FROM opc_video_material_bindings b
  WHERE b.actor_id=p_actor_id AND b.request_id=p_request_id AND b.request_id=opc_turn_root_request(p_actor_id,p_turn_id);
 IF binding.request_id IS NULL OR binding.work_item_id<>p_work_item_id OR binding.source_script_id<>p_source_script_id
  OR (binding.storyboard IS NOT NULL AND binding.storyboard IS DISTINCT FROM p_storyboard)
  OR (binding.editing IS NOT NULL AND binding.editing IS DISTINCT FROM p_editing)
  OR (binding.expected_storyboard_version IS NOT NULL AND binding.expected_storyboard_version<>p_expected_storyboard_version)
  OR (binding.expected_editing_version IS NOT NULL AND binding.expected_editing_version<>p_expected_editing_version)
  THEN RAISE EXCEPTION 'OPC_REQUEST_CONFLICT';END IF;
 PERFORM opc_video_turn_check(p_actor_id,p_work_item_id,p_turn_id,p_source_script_id);
 SELECT wi.* INTO i FROM opc_items wi JOIN artifact_projects p ON p.id=wi.work_item_id WHERE wi.work_item_id=p_work_item_id AND p.actor_id=p_actor_id;
 -- The session, then the turn (opc_content_from_turn).
 SELECT * INTO s FROM runtime_sessions WHERE actor_id=p_actor_id AND scope=jsonb_build_object('kind','work_item','projectId',i.account_project_id,'workItemId',i.work_item_id) FOR SHARE;
 SELECT * INTO t FROM turns WHERE id=p_turn_id AND actor_id=p_actor_id AND session_id=s.id FOR UPDATE;
 SELECT * INTO script FROM opc_content_versions WHERE id=p_source_script_id AND actor_id=p_actor_id AND work_item_id=p_work_item_id AND kind='script' AND status='final';
 IF i.work_item_id IS NULL OR t.id IS NULL OR t.close_kind IS DISTINCT FROM 'completed' OR script.id IS NULL OR NOT opc_content_turn_available(p_actor_id,p_turn_id) THEN RAISE EXCEPTION 'OPC_CONTENT_DENIED';END IF;
 SELECT * INTO story FROM opc_content_versions WHERE actor_id=p_actor_id AND request_id=p_request_id AND kind='storyboard';
 SELECT * INTO editing_result FROM opc_content_versions WHERE actor_id=p_actor_id AND request_id=p_request_id AND kind='editing';
 IF story.id IS NOT NULL OR editing_result.id IS NOT NULL THEN
  IF (p_storyboard IS DISTINCT FROM (story.id IS NOT NULL)) OR (p_editing IS DISTINCT FROM (editing_result.id IS NOT NULL))
   OR (story.id IS NOT NULL AND (story.turn_id IS DISTINCT FROM p_turn_id OR story.source_content_id<>script.id))
   OR (editing_result.id IS NOT NULL AND (editing_result.turn_id IS DISTINCT FROM p_turn_id OR editing_result.source_content_id<>script.id)) THEN RAISE EXCEPTION 'OPC_REQUEST_CONFLICT';END IF;
  IF story.id IS NOT NULL THEN result:=result||jsonb_build_object('storyboard',jsonb_build_object('id',story.id,'version',story.version));END IF;
  IF editing_result.id IS NOT NULL THEN result:=result||jsonb_build_object('editing',jsonb_build_object('id',editing_result.id,'version',editing_result.version));END IF;
  RETURN result;
 END IF;
 IF EXISTS(SELECT 1 FROM opc_content_versions c WHERE c.actor_id=p_actor_id AND c.work_item_id=p_work_item_id AND c.source_content_id=script.id AND ((p_storyboard AND c.kind='storyboard') OR (p_editing AND c.kind='editing'))) THEN
  RAISE EXCEPTION 'OPC_CONTENT_ALREADY_GENERATED';
 END IF;
 SELECT string_agg(m.content,E'\n\n' ORDER BY m.seq) INTO raw FROM session_messages m
  WHERE m.session_id=s.id AND m.turn_id=p_turn_id AND m.role='assistant' AND m.visible;
 BEGIN package:=raw::jsonb;EXCEPTION WHEN others THEN RAISE EXCEPTION 'OPC_CONTENT_RESPONSE_INVALID';END;
 IF jsonb_typeof(package) IS DISTINCT FROM 'object'
  OR (p_storyboard AND p_editing AND package-ARRAY['storyboard','editing'] IS DISTINCT FROM '{}'::jsonb)
  OR (p_storyboard AND NOT p_editing AND package-ARRAY['storyboard'] IS DISTINCT FROM '{}'::jsonb)
  OR (p_editing AND NOT p_storyboard AND package-ARRAY['editing'] IS DISTINCT FROM '{}'::jsonb)
  OR (p_storyboard AND (jsonb_typeof(package->'storyboard') IS DISTINCT FROM 'string' OR coalesce(char_length(package->>'storyboard'),0) NOT BETWEEN 1 AND 20000))
  OR (p_editing AND (jsonb_typeof(package->'editing') IS DISTINCT FROM 'string' OR coalesce(char_length(package->>'editing'),0) NOT BETWEEN 1 AND 20000))
  THEN RAISE EXCEPTION 'OPC_CONTENT_RESPONSE_INVALID';END IF;
 IF p_storyboard THEN
  SELECT coalesce(max(version),0) INTO n FROM opc_content_versions WHERE work_item_id=p_work_item_id AND kind='storyboard';IF n<>p_expected_storyboard_version THEN RAISE EXCEPTION 'OPC_VERSION_CONFLICT';END IF;
  INSERT INTO opc_content_versions(actor_id,work_item_id,kind,version,status,body,source_content_id,turn_actor_id,turn_id,request_id) VALUES(p_actor_id,p_work_item_id,'storyboard',n+1,'final',package->>'storyboard',script.id,p_actor_id,p_turn_id,p_request_id) RETURNING * INTO story;
  result:=result||jsonb_build_object('storyboard',jsonb_build_object('id',story.id,'version',story.version));
 END IF;
 IF p_editing THEN
  SELECT coalesce(max(version),0) INTO n FROM opc_content_versions WHERE work_item_id=p_work_item_id AND kind='editing';IF n<>p_expected_editing_version THEN RAISE EXCEPTION 'OPC_VERSION_CONFLICT';END IF;
  INSERT INTO opc_content_versions(actor_id,work_item_id,kind,version,status,body,source_content_id,turn_actor_id,turn_id,request_id) VALUES(p_actor_id,p_work_item_id,'editing',n+1,'final',package->>'editing',script.id,p_actor_id,p_turn_id,p_request_id) RETURNING * INTO editing_result;
  result:=result||jsonb_build_object('editing',jsonb_build_object('id',editing_result.id,'version',editing_result.version));
 END IF;
 RETURN result;
END $function$;

CREATE OR REPLACE FUNCTION public.opc_video_turn_check(p_actor_id uuid, p_work_item_id uuid, p_turn_id bigint, p_source_script_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE i opc_items;s runtime_sessions;t turns;script opc_content_versions;m runtime_scope_material;
 ancestor opc_content_versions;current_id uuid;seen uuid[]:='{}';admitted boolean:=false;
BEGIN
 IF EXISTS(SELECT FROM growth_work_origins o WHERE o.actor_id=p_actor_id AND o.work_item_id=p_work_item_id)
  THEN RAISE EXCEPTION 'OPC_CONTENT_BINDING' USING ERRCODE='42501'; END IF;
 PERFORM bill2_actor(p_actor_id);
 SELECT wi.* INTO i FROM opc_items wi JOIN artifact_projects p ON p.id=wi.work_item_id
  WHERE wi.work_item_id=p_work_item_id AND p.actor_id=p_actor_id AND opc_source_allowed(p_actor_id,wi.source_version_id);
 SELECT * INTO s FROM runtime_sessions WHERE actor_id=p_actor_id AND scope=jsonb_build_object('kind','work_item','projectId',i.account_project_id,'workItemId',i.work_item_id);
 SELECT * INTO t FROM turns WHERE id=p_turn_id AND actor_id=p_actor_id AND session_id=s.id;
 SELECT * INTO script FROM opc_content_versions WHERE id=p_source_script_id AND actor_id=p_actor_id AND work_item_id=p_work_item_id AND kind='script' AND status='final';
 SELECT * INTO m FROM runtime_scope_material WHERE session_id=s.id AND revision=(t.policy#>>'{workMaterial,revision}')::bigint AND NOT revoked;
 IF i.work_item_id IS NULL OR t.id IS NULL OR script.id IS NULL OR NOT opc_content_allowed(p_actor_id,script.id)
  OR m.session_id IS NULL OR t.policy#>>'{workMaterial,hash}' IS DISTINCT FROM m.content_hash
  OR m.content->>'brief' IS DISTINCT FROM '已定稿口播稿：'||script.body
  OR NOT (m.request_id=script.request_id OR EXISTS(SELECT 1 FROM opc_video_material_bindings b WHERE b.actor_id=p_actor_id AND b.session_id=m.session_id AND b.material_revision=m.revision AND b.source_script_id=script.id))
  THEN RAISE EXCEPTION 'OPC_CONTENT_BINDING';END IF;
 -- Manual revisions deliberately have no execution_id. Validate every source
 -- edge in this work item's script chain, then require an available admitted
 -- execution. Do not accept a valid prefix of a broken or cyclic chain.
 current_id:=script.id;
 WHILE current_id IS NOT NULL LOOP
  IF current_id=ANY(seen) THEN RAISE EXCEPTION 'OPC_CONTENT_BINDING';END IF;
  SELECT * INTO ancestor FROM opc_content_versions WHERE id=current_id
   AND actor_id=p_actor_id AND work_item_id=p_work_item_id AND kind='script';
  IF NOT FOUND THEN RAISE EXCEPTION 'OPC_CONTENT_BINDING';END IF;
  IF ancestor.turn_id IS NOT NULL THEN
   IF NOT EXISTS(SELECT 1 FROM turns original WHERE id=ancestor.turn_id AND actor_id=p_actor_id AND session_id=s.id AND close_kind='completed')
    OR NOT opc_content_turn_available(p_actor_id,ancestor.turn_id)
    THEN RAISE EXCEPTION 'OPC_CONTENT_BINDING';END IF;
   admitted:=true;
  END IF;
  IF ancestor.execution_id IS NOT NULL THEN RAISE EXCEPTION 'OPC_CONTENT_BINDING';END IF;
  seen:=array_append(seen,current_id);current_id:=ancestor.source_content_id;
 END LOOP;
 IF NOT admitted THEN RAISE EXCEPTION 'OPC_CONTENT_BINDING';END IF;
 RETURN jsonb_build_object('valid',true,'materialRevision',m.revision);
END $function$;

CREATE OR REPLACE FUNCTION public.growth_simulate_script(a uuid, p jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE done jsonb; b uuid:=(p->>'businessId')::uuid; w uuid:=(p->>'workItemId')::uuid;
 sid uuid; topic text; opened jsonb; closed jsonb; saved jsonb; template text; config jsonb; tid bigint;
BEGIN
 IF EXISTS(SELECT FROM growth_work_origins o WHERE o.actor_id=a AND o.work_item_id=w)
  THEN RAISE EXCEPTION 'OPC_CONTENT_BINDING' USING ERRCODE='42501'; END IF;
 PERFORM 1 FROM opc_items i JOIN artifact_projects ap ON ap.id=i.work_item_id AND ap.actor_id=a
  WHERE i.work_item_id=w FOR NO KEY UPDATE OF i;
 IF NOT FOUND THEN PERFORM growth_refuse('GROWTH_NOT_FOUND'); END IF;
 done:=growth_begin(a,p,'simulate_script');
 PERFORM growth_copy_access(a,b,w);
 SELECT sl.title,s.id INTO topic,sid FROM growth_plan_slots sl
  JOIN opc_items i ON i.work_item_id=sl.work_item_id
  JOIN runtime_sessions s ON s.actor_id=a AND s.scope=jsonb_build_object('kind','work_item','projectId',i.account_project_id,'workItemId',w)
  WHERE sl.id=(p->>'slotId')::uuid AND sl.actor_id=a AND sl.business_id=b AND sl.work_item_id=w
   AND sl.state='taken' AND 'youtube'=ANY(sl.platforms) AND s.content_deleted_at IS NULL AND s.erased_at IS NULL;
 IF topic IS NULL OR opc_item_content_type(w) IS DISTINCT FROM 'video' THEN PERFORM growth_refuse('GROWTH_PLATFORM_MISMATCH'); END IF;
 IF done IS NOT NULL THEN
  IF opc_content_allowed(a,(done->>'id')::uuid) IS NOT TRUE THEN PERFORM growth_refuse('GROWTH_NOT_FOUND'); END IF;
  RETURN done;
 END IF;
 IF EXISTS(SELECT 1 FROM opc_content_versions WHERE work_item_id=w AND kind='script')
  OR EXISTS(SELECT 1 FROM growth_publications WHERE work_item_id=w AND state IN ('pending','unknown','published'))
  THEN PERFORM growth_refuse('GROWTH_VERSION_CONFLICT'); END IF;
 SELECT value::jsonb INTO config FROM system_settings WHERE key='core_path_v2';
 IF config->'enabled' IS DISTINCT FROM 'true'::jsonb OR jsonb_typeof(config->'stopLoss') IS DISTINCT FROM 'object'
  THEN PERFORM growth_refuse('GROWTH_OFF'); END IF;
 template:=E'【模拟脚本】\n今天我们聊聊「'||topic||E'」。我会用一个亲身经历的例子，讲清楚最容易忽略的一步。\n'
  ||E'先看我第一次尝试时遇到的问题，再对比调整之后的效果。轮到你时，可以先从这一步试起。\n你最想看哪一步的细节？';
 opened:=turn_open(a,sid,gen_random_uuid(),'chat',jsonb_build_object(
  'simulation','youtube-script-v1','q',1,'uTurnUsd',0,'gCredits',0,'minCredits',0,'historyItems',0,'inputBytes',octet_length(topic),
  'limits',jsonb_build_object('model',1,'paidTools',0,'freeTools',0,'decisions',0),'stopLoss',config->'stopLoss'));
 tid:=(opened->>'turnId')::bigint;
 IF tid IS NULL OR opened->>'replay'<>'false' OR (opened->>'reservedCredits')::int IS DISTINCT FROM 0
  THEN PERFORM growth_refuse('GROWTH_UNAVAILABLE'); END IF;
 closed:=turn_close(a,tid,'completed',jsonb_build_array(
  jsonb_build_object('role','user','content','生成模拟口播首稿 · '||topic),
  jsonb_build_object('role','assistant','content',template)),true);
 IF (closed->>'chargedCredits')::int IS DISTINCT FROM 0 OR closed->>'settlement' IS DISTINCT FROM 'done'
  THEN PERFORM growth_refuse('GROWTH_UNAVAILABLE'); END IF;
 saved:=opc_content_from_turn(a,w,(p->>'requestId')::uuid,0,'script','draft',tid,NULL);
 RETURN growth_done(a,p,'simulate_script',jsonb_build_object('id',saved->'id','version',saved->'version'));
END $function$;

CREATE OR REPLACE FUNCTION public.growth_simulate_publication(a uuid, p jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE done jsonb; b uuid:=(p->>'businessId')::uuid; w uuid:=(p->>'workItemId')::uuid;
 plat text:=p->>'platform'; body opc_content_versions; cp opc_content_versions;
 pub uuid;
BEGIN
 IF EXISTS(SELECT FROM growth_work_origins o WHERE o.actor_id=a AND o.work_item_id=w)
  THEN RAISE EXCEPTION 'OPC_CONTENT_BINDING' USING ERRCODE='42501'; END IF;
 PERFORM 1 FROM opc_items i JOIN artifact_projects ap ON ap.id=i.work_item_id AND ap.actor_id=a
  WHERE i.work_item_id=w FOR NO KEY UPDATE OF i;
 IF NOT FOUND THEN PERFORM growth_refuse('GROWTH_NOT_FOUND'); END IF;
 done:=growth_begin(a,p,'simulate_publication');
 PERFORM growth_copy_access(a,b,w);
 IF done IS NOT NULL THEN RETURN done; END IF;
 IF plat='youtube' AND opc_item_content_type(w) IS DISTINCT FROM 'video' THEN PERFORM growth_refuse('GROWTH_PLATFORM_MISMATCH'); END IF;
 IF NOT EXISTS(SELECT 1 FROM growth_plan_slots WHERE id=(p->>'slotId')::uuid AND business_id=b AND actor_id=a
   AND state='taken' AND work_item_id=w AND plat=ANY(platforms))
  THEN PERFORM growth_refuse('GROWTH_PLATFORM_MISMATCH'); END IF;
 SELECT * INTO body FROM opc_content_versions WHERE actor_id=a AND work_item_id=w
  AND kind=CASE WHEN opc_item_content_type(w)='video' THEN 'script' ELSE 'brief' END ORDER BY version DESC LIMIT 1;
 SELECT * INTO cp FROM opc_content_versions WHERE actor_id=a AND work_item_id=w AND kind='copy' ORDER BY version DESC LIMIT 1;
 IF body.id IS NULL OR cp.id IS NULL OR body.id IS DISTINCT FROM (p->>'contentVersionId')::uuid
  OR cp.id IS DISTINCT FROM (p->>'copyVersionId')::uuid OR body.status<>'final' OR cp.title IS NULL
  OR opc_content_allowed(a,body.id) IS NOT TRUE OR opc_content_allowed(a,cp.id) IS NOT TRUE
  THEN PERFORM growth_refuse('GROWTH_VERSION_CONFLICT'); END IF;
 SELECT id INTO pub FROM growth_publications WHERE work_item_id=w AND platform=plat
  AND simulated AND state='published' AND content_version_id=body.id AND copy_version_id=cp.id;
 IF pub IS NULL THEN
  IF EXISTS(SELECT 1 FROM growth_publications WHERE work_item_id=w AND platform=plat AND state IN ('pending','unknown','published'))
   THEN PERFORM growth_refuse('GROWTH_TARGET_PUBLISHED'); END IF;
  INSERT INTO growth_publications(actor_id,business_id,work_item_id,platform,content_version_id,copy_version_id,source,simulated,state,auto_match)
   VALUES(a,b,w,plat,body.id,cp.id,'manual',true,'pending',false) RETURNING id INTO pub;
  UPDATE growth_publications SET state='published',published_at=clock_timestamp(),revision=revision+1 WHERE id=pub;
 END IF;
 RETURN growth_done(a,p,'simulate_publication',jsonb_build_object('publicationId',pub));
END $function$;

CREATE OR REPLACE FUNCTION public.growth_save_copy(a uuid, p jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE done jsonb; w uuid:=(p->>'workItemId')::uuid;
 req uuid:=(p->>'requestId')::uuid; expected bigint:=(p->>'expectedVersion')::bigint;
 t text:=nullif(btrim(p->>'title'),''); d text:=btrim(p->>'description');
 prev opc_content_versions; saved opc_content_versions;
BEGIN
 IF EXISTS(SELECT FROM growth_work_origins o WHERE o.actor_id=a AND o.work_item_id=w)
  THEN RAISE EXCEPTION 'OPC_CONTENT_BINDING' USING ERRCODE='42501'; END IF;
 -- Match manual edits: item before actor. Allow the publication FK's key-share lock while waiting for the actor.
 PERFORM 1 FROM opc_items i JOIN artifact_projects ap ON ap.id=i.work_item_id AND ap.actor_id=a
  WHERE i.work_item_id=w FOR NO KEY UPDATE OF i;
 IF NOT FOUND THEN PERFORM growth_refuse('GROWTH_NOT_FOUND'); END IF;
 done:=growth_begin(a,p,'save_copy');
 PERFORM growth_copy_access(a,(p->>'businessId')::uuid,w);
 IF expected IS NULL OR expected<0 OR NOT (p ? 'title' OR p ? 'description')
  OR (p ? 'title' AND jsonb_typeof(p->'title') IS DISTINCT FROM 'string')
  OR (p ? 'description' AND jsonb_typeof(p->'description') IS DISTINCT FROM 'string')
  OR char_length(t)>160 OR char_length(d)>5000
 THEN PERFORM growth_refuse('GROWTH_INPUT_INVALID'); END IF;
 -- The receipt cache expires. The immutable version still identifies the original request.
 SELECT * INTO saved FROM opc_content_versions WHERE actor_id=a AND request_id=req AND kind='copy';
 IF FOUND THEN
  IF saved.work_item_id<>w OR NOT opc_content_allowed(a,saved.id) THEN PERFORM growth_refuse('GROWTH_NOT_FOUND'); END IF;
  IF done IS NOT NULL THEN RETURN done; END IF;
  -- A replay after receipt expiry inherits from its original base, never from today's latest version.
  SELECT * INTO prev FROM opc_content_versions WHERE actor_id=a AND work_item_id=w AND kind='copy' AND version=saved.version-1;
 ELSE
  IF done IS NOT NULL THEN PERFORM growth_refuse('GROWTH_NOT_FOUND'); END IF;
  SELECT * INTO prev FROM opc_content_versions WHERE actor_id=a AND work_item_id=w AND kind='copy' ORDER BY version DESC LIMIT 1;
  IF coalesce(prev.version,0)<>expected THEN PERFORM growth_refuse('GROWTH_VERSION_CONFLICT'); END IF;
  IF prev.id IS NOT NULL AND NOT opc_content_allowed(a,prev.id) THEN PERFORM growth_refuse('GROWTH_NOT_FOUND'); END IF;
 END IF;
 -- Missing means unchanged. Explicit empty strings clear just that field.
 IF NOT p ? 'title' THEN t:=prev.title; END IF;
 IF NOT p ? 'description' THEN d:=coalesce(prev.body,''); END IF;
 IF saved.id IS NOT NULL THEN
  IF saved.version-1<>expected OR saved.title IS DISTINCT FROM t OR saved.body IS DISTINCT FROM d
  THEN PERFORM growth_refuse('GROWTH_REQUEST_REUSED'); END IF;
  RETURN jsonb_build_object('id',saved.id,'version',saved.version);
 END IF;
 IF t IS NULL AND d='' THEN PERFORM growth_refuse('GROWTH_INPUT_INVALID'); END IF;
 -- Independent snapshots have no generated manuscript provenance. Do not traverse an edit chain on every save.
 INSERT INTO opc_content_versions(actor_id,work_item_id,kind,version,status,title,body,request_id)
 VALUES(a,w,'copy',expected+1,'draft',t,d,req) RETURNING * INTO saved;
 RETURN growth_done(a,p,'save_copy',jsonb_build_object('id',saved.id,'version',saved.version));
END $function$;

CREATE OR REPLACE FUNCTION public.growth_position_erasure(a uuid, projects uuid[], versions uuid[])
 RETURNS void
 LANGUAGE plpgsql
 SET search_path TO 'public', 'pg_temp'
AS $function$
BEGIN
 DELETE FROM growth_work_origins WHERE actor_id=a AND work_item_id=ANY(projects);
 UPDATE growth_account_profile_versions SET bio='',sources=sources-'bio'||
  jsonb_build_object('bio',jsonb_build_object('kind','inherited','ref',account_project_id,'at',created_at))
 WHERE actor_id=a AND sources#>>'{bio,kind}'='simulated' AND (sources#>>'{bio,ref}')::uuid=ANY(versions);
 UPDATE growth_requests SET deleted=true,business_id=NULL,command=NULL,input_hash=NULL,result=NULL,object_ids='{}',created_at=NULL
 WHERE actor_id=a AND durable AND NOT deleted AND object_ids && (projects||versions);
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

CREATE OR REPLACE FUNCTION public.account_erasure_body_remaining(p_profile_id uuid)
 RETURNS bigint
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
-- 0338 account results proof

-- 0232 account name proof

-- R9 account proof

DECLARE entry record; n bigint; total bigint:=(SELECT count(*) FROM growth_work_origins WHERE actor_id=p_profile_id)+(SELECT count(*) FROM growth_account_profile_versions WHERE actor_id=p_profile_id)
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
 FOREACH t IN ARRAY ARRAY['growth_work_targets','growth_work_origins','growth_tries','growth_lessons','growth_publications','growth_plan_slots','growth_goals','growth_stages',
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

CREATE OR REPLACE FUNCTION public.publish_monitor_erasure_remaining(a uuid)
 RETURNS bigint
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
 SELECT (SELECT count(*) FROM growth_work_origins WHERE actor_id=a)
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
  sessions:=sessions||ARRAY(
   SELECT o.shared_session_id FROM growth_work_origins o JOIN growth_strategy_bindings l ON l.id=o.binding_id
   WHERE o.actor_id=a AND (o.work_item_id=ANY(projects) OR o.account_project_id=ANY(projects)
    OR o.brand_version_id=ANY(versions) OR l.effective_version_id=ANY(versions)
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
 IF g.id IS NULL THEN PERFORM growth_refuse('GROWTH_NOT_FOUND'); END IF;
 IF g.state<>'published' THEN PERFORM growth_refuse('GROWTH_NOT_PUBLISHED'); END IF;
 -- The advice outlives the work, so it must not carry the work's title.
 IF EXISTS(SELECT 1 FROM (SELECT title FROM opc_item_edits WHERE work_item_id=g.work_item_id UNION SELECT work_title FROM artifact_projects
  WHERE id=g.work_item_id
   UNION SELECT original_title FROM growth_work_origins WHERE work_item_id=g.work_item_id
   UNION SELECT title FROM growth_plan_slots WHERE work_item_id=g.work_item_id) x WHERE char_length(title)>=4 AND position(title IN p->>'change')>0) THEN
  PERFORM growth_refuse('GROWTH_TEXT_NAMES_WORK'); END IF;
 IF accepted THEN
  IF p#>>'{target,kind}'='slot' THEN
   SELECT * INTO sl FROM growth_plan_slots WHERE id=target AND business_id=b FOR UPDATE;
   IF sl.id IS NULL THEN PERFORM growth_refuse('GROWTH_NOT_FOUND'); END IF;
   IF sl.state NOT IN ('open','taken') OR sl.work_item_id IS DISTINCT FROM locked_work
    OR sl.revision IS DISTINCT FROM (p#>>'{target,expectedRevision}')::int THEN PERFORM growth_refuse('GROWTH_VERSION_CONFLICT'); END IF;
   IF g.platform<>ALL(sl.platforms) THEN PERFORM growth_refuse('GROWTH_PLATFORM_MISMATCH'); END IF;
   w:=sl.work_item_id;
   IF w IS NOT NULL THEN
    PERFORM growth_copy_access(a,b,w);
    SELECT id INTO body_id FROM opc_content_versions WHERE actor_id=a AND work_item_id=w
     AND kind=CASE WHEN opc_item_content_type(w)='video' THEN 'script' ELSE 'brief' END ORDER BY version DESC LIMIT 1;
    SELECT id INTO copy_id FROM opc_content_versions WHERE actor_id=a AND work_item_id=w AND kind='copy' ORDER BY version DESC LIMIT 1;
   END IF;
   -- Null is a snapshot of a missing version; omitting either field is not a snapshot.
   IF NOT ((p->'target') ?& ARRAY['contentVersionId','copyVersionId'])
    OR body_id IS DISTINCT FROM (p#>>'{target,contentVersionId}')::uuid
    OR copy_id IS DISTINCT FROM (p#>>'{target,copyVersionId}')::uuid THEN PERFORM growth_refuse('GROWTH_VERSION_CONFLICT'); END IF;
  ELSE
   w:=growth_work(a,b,target);
   SELECT * INTO sl FROM growth_plan_slots WHERE work_item_id=w FOR UPDATE;
  END IF;
  -- A legacy recommendation cannot prove which target revision the user reviewed.
  IF EXISTS(SELECT FROM growth_work_origins o WHERE o.work_item_id=w) THEN
   IF NOT EXISTS(SELECT FROM growth_work_targets wt WHERE wt.work_item_id=w AND wt.active AND wt.platform=g.platform)
    THEN PERFORM growth_refuse('GROWTH_PLATFORM_MISMATCH'); END IF;
   PERFORM growth_refuse('GROWTH_VERSION_CONFLICT');
  END IF;
  IF w=g.work_item_id THEN PERFORM growth_refuse('GROWTH_INPUT_INVALID'); END IF;
  -- Advice can only be carried out by something that is not out yet.
  IF EXISTS(SELECT 1 FROM growth_publications WHERE work_item_id=w AND platform=g.platform AND state IN ('published','unknown','pending'))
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

CREATE OR REPLACE FUNCTION public.growth_start_work(a uuid, p jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE done jsonb; managed boolean; b uuid:=(p->>'businessId')::uuid;
 sl growth_plan_slots; ac opc_accounts; draft uuid; src uuid; n bigint; plan jsonb; made jsonb;
 plat text:=p->>'platform'; title text:=btrim(p->>'title'); w uuid;
BEGIN
 IF p?'forms' OR p?'previewHash' THEN
  -- Refuse a newer command on the old RPC rather than silently discarding its account choices.
  PERFORM growth_refuse('GROWTH_INPUT_INVALID');
 END IF;
 IF EXISTS(SELECT FROM opc_businesses WHERE id=b AND actor_id=a AND strategy_version=1) THEN
  PERFORM growth_position_lock(a,b);
  managed:=true;
 ELSE
  PERFORM publish_monitor_actor(a);
  PERFORM pg_advisory_xact_lock(hashtextextended(a::text,107));
  SELECT strategy_version IS NOT NULL INTO managed FROM opc_businesses WHERE id=b AND actor_id=a;
  IF managed THEN PERFORM growth_position_lock(a,b); END IF;
 END IF;
 done:=growth_begin(a,p,'start_work');
 IF managed AND done IS NULL THEN PERFORM report_membership_check(a); END IF;
 IF done IS NOT NULL THEN RETURN done; END IF;
 PERFORM pg_advisory_xact_lock(hashtextextended(a::text,107));
 SELECT * INTO sl FROM growth_plan_slots WHERE id=(p->>'slotId')::uuid AND business_id=b AND actor_id=a FOR UPDATE;
 IF sl.id IS NULL THEN PERFORM growth_refuse('GROWTH_NOT_FOUND'); END IF;
 IF sl.state<>'open' OR sl.revision IS DISTINCT FROM (p->>'expectedRevision')::int THEN PERFORM growth_refuse('GROWTH_VERSION_CONFLICT'); END IF;
 IF plat IS NULL OR plat<>ALL(sl.platforms) THEN PERFORM growth_refuse('GROWTH_PLATFORM_MISMATCH'); END IF;
 IF title IS NULL OR char_length(title) NOT BETWEEN 1 AND 160 THEN PERFORM growth_refuse('GROWTH_INPUT_INVALID'); END IF;
 SELECT o.current_source_version_id,d.draft_id INTO src,draft FROM opc_businesses o
  JOIN artifact_versions v ON v.id=o.current_source_version_id
  JOIN opc_drafts d ON d.project_id=v.project_id AND d.actor_id=a
  JOIN opc_draft_businesses db ON db.draft_id=d.draft_id AND db.business_id=o.id
  WHERE o.id=b AND o.actor_id=a AND o.erased_at IS NULL;
 IF draft IS NULL OR src IS DISTINCT FROM (SELECT g.positioning_version_id FROM growth_goals g
   WHERE g.stage_id=sl.stage_id AND g.platform=plat ORDER BY g.version DESC LIMIT 1) OR opc_source_allowed(a,src) IS NOT TRUE
  THEN PERFORM growth_refuse('GROWTH_POSITIONING_REQUIRED'); END IF;
 IF (SELECT count(*) FROM opc_accounts WHERE business_id=b AND actor_id=a AND platform=plat AND erased_at IS NULL)<>1
  THEN PERFORM growth_refuse('GROWTH_PLATFORM_MISMATCH'); END IF;
 SELECT * INTO ac FROM opc_accounts WHERE business_id=b AND actor_id=a AND platform=plat AND erased_at IS NULL
  FOR UPDATE;
 IF ac.project_id IS NULL THEN PERFORM growth_refuse('GROWTH_NOT_FOUND'); END IF;
 -- The brand goal is still tied to the brand's approved version. A platform can
 -- have its own newer final revision, but only on the same bound strategy.
 IF managed THEN
  IF NOT growth_position_valid(a,b,ac.project_id,(p->>'bindingId')::uuid) OR p->>'bindingId' IS DISTINCT FROM
    (SELECT g.binding_id::text FROM growth_goals g WHERE g.stage_id=sl.stage_id AND g.platform=plat ORDER BY g.version DESC LIMIT 1)
   THEN PERFORM growth_refuse('GROWTH_POSITIONING_REQUIRED'); END IF;
  SELECT d.draft_id INTO draft FROM artifact_versions v JOIN opc_drafts d ON d.project_id=v.project_id
   JOIN opc_draft_businesses m USING(draft_id) WHERE v.id=ac.source_version_id AND d.actor_id=a AND m.business_id=b;
  src:=ac.source_version_id;
 ELSIF p?'bindingId' THEN PERFORM growth_refuse('GROWTH_POSITIONING_REQUIRED');
 ELSIF ac.source_version_id IS DISTINCT FROM src THEN
  SELECT d.draft_id INTO draft FROM (SELECT * FROM opc_account_strategy_drafts WHERE ownership='revision') link
   JOIN opc_drafts d ON d.draft_id=link.draft_id AND d.actor_id=a
   JOIN artifact_versions v ON v.project_id=d.project_id AND v.id=ac.source_version_id
   JOIN opc_draft_businesses db ON db.draft_id=d.draft_id AND db.business_id=b
   WHERE link.account_project_id=ac.project_id AND link.actor_id=a AND link.current AND (link.root_source_version_id=src
    OR EXISTS(SELECT 1 FROM (SELECT * FROM opc_account_strategy_drafts WHERE ownership='revision') h JOIN opc_drafts hd ON hd.draft_id=h.draft_id AND hd.actor_id=a
     JOIN artifact_versions bv ON bv.project_id=hd.project_id AND bv.id=src WHERE h.account_project_id=ac.project_id AND h.actor_id=a));
  IF draft IS NULL OR opc_source_allowed(a,ac.source_version_id) IS NOT TRUE THEN PERFORM growth_refuse('GROWTH_POSITIONING_REQUIRED'); END IF;
  src:=ac.source_version_id;
 END IF;
 SELECT coalesce(max(version),0) INTO n FROM opc_plans WHERE draft_id=draft;
 plan:=opc_save_plan(a,draft,gen_random_uuid(),n,src,jsonb_build_array(jsonb_build_object(
   'id',sl.id,'title',title,'brief',coalesce(sl.direction,title),'day',sl.planned_on,
   'platform',plat,'account',ac.account_key,'contentType',
   CASE WHEN 'youtube'=ANY(sl.platforms) THEN 'video' ELSE 'image_text' END)));
 made:=opc_handoff_b1(a,draft,gen_random_uuid(),(plan->>'planId')::uuid,jsonb_build_array(jsonb_build_object(
   'platform',plat,'account',ac.account_key,'expectedRevision',ac.revision)));
 w:=(made#>>'{0,workItemId}')::uuid;
 IF w IS NULL OR (made#>>'{0,projectId}')::uuid IS DISTINCT FROM ac.project_id THEN PERFORM growth_refuse('GROWTH_NOT_FOUND'); END IF;
 -- Handoff re-saves the same positioning. Preserve the revision held by an
 -- in-progress account strategy under the account row lock.
 UPDATE opc_accounts SET revision=ac.revision WHERE project_id=ac.project_id AND source_version_id=src;
 IF NOT FOUND THEN PERFORM growth_refuse('GROWTH_POSITIONING_REQUIRED'); END IF;
 -- Use the topic the user actually confirmed on all pages, independent of later copy edits.
 UPDATE growth_plan_slots SET title=btrim(p->>'title') WHERE id=sl.id;
 PERFORM growth_take_slot(a,p||jsonb_build_object('requestId',gen_random_uuid(),'workItemId',w));
 RETURN growth_done(a,p,'start_work',jsonb_build_object('workItemId',w));
END $function$;

REVOKE ALL ON FUNCTION public.growth_session_basis FROM PUBLIC,anon,authenticated,service_role;
REVOKE ALL ON FUNCTION public.growth_session_material FROM PUBLIC,anon,authenticated,service_role;
REVOKE ALL ON FUNCTION public.growth_open_session FROM PUBLIC,anon,authenticated,service_role;
REVOKE ALL ON FUNCTION public.growth_default_scope FROM PUBLIC,anon,authenticated,service_role;
REVOKE ALL ON FUNCTION public.growth_work_preview FROM PUBLIC,anon,authenticated,service_role;
REVOKE ALL ON FUNCTION public.growth_work_create FROM PUBLIC,anon,authenticated,service_role;
COMMIT;
