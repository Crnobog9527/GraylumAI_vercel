/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
-- F-1. Additive, opt-in per brand. Existing RPC response shapes stay unchanged.
-- Replay-safe. Keep the protected functions and new rows on rollback, disable new
-- writes in the host and retain receipt lookup. Never reset a published pointer.
-- Before enablement compare the read-only inventory with a verified backup.
BEGIN;
SET LOCAL lock_timeout = '5s';
ALTER TABLE public.opc_account_strategy_drafts
 ADD COLUMN IF NOT EXISTS ownership text NOT NULL DEFAULT 'unresolved'
 CHECK(ownership IN ('revision','delivery','unresolved')),
 ADD COLUMN IF NOT EXISTS adaptation_basis_version_id uuid;

-- Only the private, cross-project origin proves an account revision. Losing
-- access later cannot change its ownership or turn it back into a brand draft.
CREATE OR REPLACE FUNCTION public.growth_strategy_origin(a uuid,b uuid,did uuid)
RETURNS uuid LANGUAGE sql STABLE SET search_path=public,pg_temp AS $$
 SELECT v.id FROM opc_drafts d JOIN opc_draft_businesses m USING(draft_id)
 JOIN artifact_requests h ON h.project_id=d.project_id AND h.action='opc_account_inherit' AND h.erased_at IS NULL
 JOIN artifact_evidence e ON e.id::text=h.response->>'evidenceId' AND e.project_id=d.project_id
  AND e.kind='revision' AND e.payload=h.payload AND e.content_hash=artifact_hash(h.payload) AND e.erased_at IS NULL
 JOIN artifact_versions v ON v.id::text=h.payload->>'sourceVersionId' AND v.round_id::text=h.payload->>'sourceRoundId'
 JOIN opc_drafts s ON s.project_id=v.project_id AND s.actor_id=a
 JOIN opc_draft_businesses sm ON sm.draft_id=s.draft_id AND sm.business_id=b
 WHERE d.actor_id=a AND d.draft_id=did AND m.business_id=b AND v.project_id<>d.project_id
 AND (SELECT count(*) FROM artifact_requests x WHERE x.project_id=d.project_id AND x.action='opc_account_inherit')=1
$$;

ALTER TABLE public.opc_businesses ADD COLUMN IF NOT EXISTS strategy_version smallint CHECK(strategy_version=1);
CREATE UNIQUE INDEX IF NOT EXISTS opc_accounts_strategy_identity ON public.opc_accounts(actor_id,business_id,project_id,platform);

CREATE TABLE IF NOT EXISTS public.growth_strategy_bindings(
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(), actor_id uuid NOT NULL, business_id uuid NOT NULL,
 account_project_id uuid NOT NULL, platform text NOT NULL, seq int NOT NULL CHECK(seq>0), current boolean NOT NULL DEFAULT true,
 mode text NOT NULL CHECK(mode IN ('follow','adapt','independent')),
 brand_version_id uuid NOT NULL,effective_version_id uuid NOT NULL,root_version_id uuid NOT NULL,base_version_id uuid NOT NULL,
 draft_id uuid, overrides jsonb NOT NULL DEFAULT '{}', structure_version int NOT NULL DEFAULT 1,
 previous_id uuid, origin text NOT NULL, request_id uuid NOT NULL, created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 UNIQUE(actor_id,business_id,account_project_id,seq), UNIQUE(actor_id,business_id,platform,id),
 FOREIGN KEY(actor_id,business_id) REFERENCES public.opc_businesses(actor_id,id) ON DELETE CASCADE,
 FOREIGN KEY(actor_id,business_id,account_project_id,platform)
  REFERENCES public.opc_accounts(actor_id,business_id,project_id,platform) ON DELETE CASCADE,
 CHECK(jsonb_typeof(overrides)='object' AND (mode='adapt' OR overrides='{}')),
 CHECK(CASE WHEN mode='follow' THEN brand_version_id=effective_version_id AND draft_id IS NULL ELSE draft_id IS NOT NULL END)
);
CREATE UNIQUE INDEX IF NOT EXISTS growth_strategy_current ON public.growth_strategy_bindings(actor_id,business_id,account_project_id) WHERE current;
CREATE INDEX IF NOT EXISTS growth_strategy_brand ON public.growth_strategy_bindings(actor_id,business_id,brand_version_id,platform);
CREATE TABLE IF NOT EXISTS public.growth_account_profile_versions(
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),actor_id uuid NOT NULL,business_id uuid NOT NULL,
 account_project_id uuid NOT NULL,platform text NOT NULL,seq int NOT NULL CHECK(seq>0),previous_id uuid,
 display_name text NOT NULL CHECK(length(display_name) BETWEEN 1 AND 120),bio text NOT NULL CHECK(length(bio)<=500),
 assignment text NOT NULL CHECK(assignment IN ('primary','secondary','unset')),directions text[] NOT NULL,
 sources jsonb NOT NULL,request_id uuid NOT NULL,created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 UNIQUE(actor_id,business_id,account_project_id,seq),
 FOREIGN KEY(actor_id,business_id) REFERENCES public.opc_businesses(actor_id,id) ON DELETE CASCADE,
 FOREIGN KEY(actor_id,business_id,account_project_id,platform)
  REFERENCES public.opc_accounts(actor_id,business_id,project_id,platform) ON DELETE CASCADE
);
ALTER TABLE public.growth_strategy_bindings ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.growth_account_profile_versions ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.growth_strategy_bindings,public.growth_account_profile_versions FROM PUBLIC,anon,authenticated,service_role;
ALTER TABLE public.growth_goals ADD COLUMN IF NOT EXISTS binding_id uuid;
DO $$ BEGIN
 IF NOT EXISTS(SELECT FROM pg_constraint WHERE conrelid='growth_goals'::regclass AND conname='growth_goal_binding') THEN
  ALTER TABLE public.growth_goals ADD CONSTRAINT growth_goal_binding FOREIGN KEY(actor_id,business_id,platform,binding_id)
   REFERENCES public.growth_strategy_bindings(actor_id,business_id,platform,id) ON DELETE SET NULL (binding_id);
 END IF;
END $$;
ALTER TABLE public.growth_requests
 ADD COLUMN IF NOT EXISTS durable boolean NOT NULL DEFAULT false,
 ADD COLUMN IF NOT EXISTS object_ids uuid[] NOT NULL DEFAULT '{}',
 ADD COLUMN IF NOT EXISTS deleted boolean NOT NULL DEFAULT false,
 ALTER COLUMN business_id DROP NOT NULL, ALTER COLUMN command DROP NOT NULL,
 ALTER COLUMN input_hash DROP NOT NULL, ALTER COLUMN result DROP NOT NULL, ALTER COLUMN created_at DROP NOT NULL;
DO $$ BEGIN
 IF NOT EXISTS(SELECT FROM pg_constraint WHERE conrelid='growth_requests'::regclass AND conname='growth_receipt_shape') THEN
  ALTER TABLE public.growth_requests ADD CONSTRAINT growth_receipt_shape CHECK(
   CASE WHEN deleted THEN durable AND business_id IS NULL AND command IS NULL AND input_hash IS NULL
    AND result IS NULL AND created_at IS NULL AND object_ids='{}'
   ELSE business_id IS NOT NULL AND command IS NOT NULL AND input_hash IS NOT NULL AND result IS NOT NULL AND created_at IS NOT NULL END);
 END IF;
END $$;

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
   AND binding.ownership<>'delivery' AND (binding.ownership='unresolved' OR NOT opc_source_allowed(a,binding.base_source_version_id) OR NOT artifact_evidence_allowed(d.project_id,'[]')))
 );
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

CREATE OR REPLACE FUNCTION public.opc_account_refresh_confirmations(actor uuid, project uuid, round uuid, skip_step text DEFAULT NULL::text)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE binding opc_account_strategy_drafts;r artifact_rounds;source_r artifact_rounds;p artifact_projects;account_row opc_accounts;
 step jsonb;st jsonb;k text;pass integer;canonical text;
BEGIN
 SELECT b.* INTO binding FROM (SELECT * FROM opc_account_strategy_drafts WHERE ownership='revision') b JOIN opc_drafts d ON d.draft_id=b.draft_id
  WHERE d.project_id=project AND d.round_id=round AND b.actor_id=actor;
 IF binding.draft_id IS NULL THEN RETURN;END IF;
 PERFORM bill2_actor(actor);
 -- Match the established account -> project lock order, including publication.
 SELECT * INTO account_row FROM opc_accounts WHERE project_id=binding.account_project_id AND actor_id=actor FOR UPDATE;
 SELECT b.* INTO binding FROM (SELECT * FROM opc_account_strategy_drafts WHERE ownership='revision') b WHERE b.draft_id=binding.draft_id FOR UPDATE;
 IF NOT binding.current OR account_row.project_id IS NULL OR account_row.source_version_id IS DISTINCT FROM binding.base_source_version_id OR account_row.revision IS DISTINCT FROM binding.base_account_revision THEN RAISE EXCEPTION 'OPC_VERSION_CONFLICT';END IF;
 SELECT * INTO p FROM artifact_projects WHERE id=project AND actor_id=actor FOR UPDATE;
 IF p.id IS NULL OR NOT bill2_scope_allowed(actor,jsonb_build_object('kind','positioning_draft','draftId',binding.draft_id))
  OR NOT artifact_evidence_allowed(project,'[]') THEN RAISE EXCEPTION 'OPC_SOURCE_DENIED';END IF;
 SELECT * INTO r FROM artifact_rounds WHERE id=round AND project_id=project;
 IF r.state<>'draft' THEN RETURN;END IF;
 SELECT src.* INTO source_r FROM artifact_versions v JOIN artifact_rounds src ON src.id=v.round_id WHERE v.id=coalesce(binding.adaptation_basis_version_id,binding.base_source_version_id);
 FOR pass IN 1..jsonb_array_length(r.workflow->'steps') LOOP
  FOR step IN SELECT x FROM jsonb_array_elements(r.workflow->'steps') x LOOP
   k:=step->>'id';SELECT * INTO r FROM artifact_rounds WHERE id=round AND project_id=project;st:=r.steps->k;
   IF k=skip_step OR coalesce((st->>'valid')::boolean,false) OR EXISTS(SELECT 1 FROM jsonb_array_elements_text(step->'dependsOn') dep WHERE NOT coalesce((r.steps->dep->>'valid')::boolean,false)) THEN CONTINUE;END IF;
   -- A confirmation of this exact content version proves no local edit. An
   -- upstream reviewVersion change alone does not revoke the owner's answer.
   IF NOT EXISTS(SELECT 1 FROM artifact_confirmations c WHERE c.round_id=round AND c.step_id=k
    AND c.id=(st->>'confirmationId')::uuid AND c.version=(st->>'version')::int AND c.body=st->>'body'
    AND c.review_version<(st->>'reviewVersion')::int AND artifact_evidence_allowed(project,c.evidence_ids))
    AND NOT coalesce((r.workflow=source_r.workflow AND r.revision_id=source_r.revision_id
     AND st->'information'=source_r.steps->k->'information' AND st->>'body'=source_r.steps->k->>'body'
     AND coalesce((source_r.steps->k->>'valid')::boolean,false)
     AND NOT EXISTS(SELECT 1 FROM artifact_requests h WHERE h.project_id=project AND h.round_id=round AND h.payload->>'stepId'=k AND h.action IN ('save','confirm'))
     AND (st->>'version')::int=1+coalesce((SELECT max((h.response->>'version')::int) FROM artifact_requests h WHERE h.project_id=project AND h.round_id=round AND h.action='opc_information' AND h.payload->>'stepId'=k),0)
     AND EXISTS(SELECT 1 FROM artifact_requests h WHERE h.project_id=project AND h.round_id=round
      AND h.action='opc_account_inherit' AND h.payload->>'sourceVersionId'=coalesce(binding.adaptation_basis_version_id,binding.base_source_version_id)::text
      AND st->'evidenceIds'=jsonb_build_array(h.response->>'evidenceId'))),false) THEN
    -- For a changed step, require the immutable explicit information write and
    -- its immediately following canonical save, never a guessed summary or a
    -- body-only edit. Provisional changed fields cannot become accepted here.
    IF EXISTS(SELECT 1 FROM jsonb_array_elements(step->'information') f
     WHERE coalesce(st->'information'->(f->>'id')->>'status','unknown') NOT IN ('confirmed','deferred')
      AND ((f->>'required')::boolean OR r.workflow IS DISTINCT FROM source_r.workflow OR r.revision_id IS DISTINCT FROM source_r.revision_id OR st->'information'->(f->>'id') IS DISTINCT FROM source_r.steps->k->'information'->(f->>'id'))) THEN CONTINUE;END IF;
    SELECT string_agg((f->>'title')||E'\n'||CASE WHEN st->'information'->(f->>'id')->>'status'='deferred' THEN '（暂缓确认）' ELSE '' END||(st->'information'->(f->>'id')->>'value'),E'\n\n' ORDER BY ord)
     INTO canonical FROM jsonb_array_elements(step->'information') WITH ORDINALITY fields(f,ord)
     WHERE coalesce(st->'information'->(f->>'id')->>'value','')<>'';
    IF st->>'body' IS DISTINCT FROM canonical OR NOT EXISTS(SELECT 1 FROM artifact_requests h
     WHERE h.project_id=project AND h.round_id=round AND h.action='opc_information' AND h.payload->>'stepId'=k
      AND h.payload->'values'=st->'information' AND (h.response->>'version')::int=(st->>'version')::int-1)
     OR NOT EXISTS(SELECT 1 FROM artifact_requests h WHERE h.project_id=project AND h.round_id=round AND h.action='save'
      AND h.payload->>'stepId'=k AND h.payload->>'body'=canonical AND (h.response->>'version')::int=(st->>'version')::int
      AND (h.payload->>'expectedVersion')::int=(st->>'version')::int-1) THEN CONTINUE;END IF;
   END IF;
   PERFORM artifact_transition_before_account_strategy(actor,p.module_id,p.skill_id,'confirm',project,round,gen_random_uuid(),
    jsonb_build_object('stepId',k,'expectedVersion',st->'version','expectedReviewVersion',st->'reviewVersion'));
  END LOOP;
 END LOOP;
END $function$;

CREATE OR REPLACE FUNCTION public.opc_account_strategy_begin(p_actor_id uuid, p_account_project_id uuid, p_request_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE a opc_accounts;binding opc_account_strategy_drafts;d opc_drafts;source_d opc_drafts;
 source_v artifact_versions;source_r artifact_rounds;r artifact_rounds;project uuid;round uuid;session jsonb;
 states jsonb;st jsonb;original jsonb;seed jsonb;values_now jsonb;field jsonb;k text;changed text[]:='{}';
 existing boolean:=false;untouched boolean;pass integer;ev uuid:=gen_random_uuid();payload jsonb;descriptor jsonb;
BEGIN
 PERFORM growth_position_fence(p_actor_id,NULL,NULL,p_account_project_id);
 -- 0324 archived business guard
 IF true THEN PERFORM opc_assert_business_writable(p_actor_id,jsonb_build_object('projectId',p_account_project_id)); END IF;

 -- D7 account strategy boundary
 PERFORM 1 FROM artifact_projects WHERE id=p_account_project_id AND actor_id=p_actor_id FOR SHARE;
 IF EXISTS(SELECT 1 FROM artifact_projects WHERE id=p_account_project_id AND actor_id=p_actor_id
  AND (erased_at IS NOT NULL OR content_deleted_at IS NOT NULL))
 THEN RAISE EXCEPTION 'CONTENT_ERASED' USING ERRCODE='42501'; END IF;

 PERFORM bill2_actor(p_actor_id);
 IF p_request_id IS NULL OR p_account_project_id IS NULL THEN RAISE EXCEPTION 'OPC_INPUT';END IF;
 PERFORM pg_advisory_xact_lock(hashtextextended(p_actor_id::text||p_account_project_id::text,125));
 IF EXISTS(SELECT FROM opc_account_strategy_drafts x WHERE x.actor_id=p_actor_id AND x.account_project_id=p_account_project_id AND x.ownership='unresolved') THEN RAISE EXCEPTION 'OPC_VERSION_CONFLICT'; END IF;
 IF EXISTS(SELECT FROM opc_accounts ac JOIN opc_businesses o ON o.id=ac.business_id WHERE ac.actor_id=p_actor_id
  AND ac.project_id=p_account_project_id AND o.strategy_version=1) THEN RAISE EXCEPTION 'OPC_VERSION_CONFLICT'; END IF;
 SELECT * INTO a FROM opc_accounts WHERE project_id=p_account_project_id AND actor_id=p_actor_id FOR UPDATE;
 IF a.project_id IS NULL OR NOT opc_source_allowed(p_actor_id,a.source_version_id) THEN RAISE EXCEPTION 'OPC_DENIED';END IF;
 SELECT * INTO d FROM opc_drafts WHERE actor_id=p_actor_id AND request_id=p_request_id;
 IF d.draft_id IS NOT NULL THEN
  IF NOT EXISTS(SELECT 1 FROM opc_account_strategy_drafts WHERE ownership='revision' AND draft_id=d.draft_id AND account_project_id=p_account_project_id)
   THEN RAISE EXCEPTION 'OPC_REQUEST_CONFLICT';END IF;
  RETURN jsonb_build_object('draftId',d.draft_id,'roundId',d.round_id);
 END IF;
 SELECT * INTO binding FROM opc_account_strategy_drafts WHERE ownership='revision' AND account_project_id=p_account_project_id AND current FOR UPDATE;
 IF binding.draft_id IS NOT NULL THEN
  SELECT * INTO d FROM opc_drafts WHERE draft_id=binding.draft_id AND actor_id=p_actor_id;
  PERFORM 1 FROM artifact_projects WHERE id=d.project_id FOR UPDATE;
  SELECT * INTO r FROM artifact_rounds WHERE id=d.round_id;
  IF r.state='draft' THEN
   IF EXISTS(SELECT 1 FROM artifact_requests h WHERE h.project_id=d.project_id AND h.round_id=r.id AND (h.action='opc_account_inherit' OR (h.action='opc_revision' AND h.payload->>'fromRoundId'=(SELECT round_id::text FROM artifact_versions WHERE id=binding.base_source_version_id)))) THEN
    RETURN jsonb_build_object('draftId',d.draft_id,'roundId',d.round_id);
   END IF;
   existing:=true;
  ELSIF r.state<>'published' THEN RAISE EXCEPTION 'OPC_VERSION_CONFLICT';END IF;
 END IF;
 SELECT * INTO source_v FROM artifact_versions WHERE id=CASE WHEN existing THEN binding.base_source_version_id ELSE a.source_version_id END;
 IF NOT opc_source_allowed(p_actor_id,source_v.id) THEN RAISE EXCEPTION 'OPC_SOURCE_DENIED';END IF;
 SELECT * INTO source_r FROM artifact_rounds WHERE id=source_v.round_id;
 SELECT * INTO source_d FROM opc_drafts WHERE project_id=source_v.project_id AND actor_id=p_actor_id;
 IF source_d.draft_id IS NULL OR a.business_id IS NULL THEN RAISE EXCEPTION 'OPC_SOURCE_DENIED';END IF;
 IF existing AND (r.workflow IS DISTINCT FROM source_r.workflow OR r.revision_id IS DISTINCT FROM source_r.revision_id) THEN
  -- Never rewrite a pinned method or guess a cross-method field mapping.
  RETURN jsonb_build_object('draftId',d.draft_id,'roundId',d.round_id);
 END IF;
 IF NOT existing THEN
  descriptor:=read_skill_package(p_actor_id,(SELECT module_id FROM artifact_projects WHERE id=source_v.project_id),
   (SELECT skill_id FROM artifact_projects WHERE id=source_v.project_id),source_r.revision_id,source_r.package_hash,NULL);
  PERFORM artifact_validate_workflow(source_r.workflow,descriptor);PERFORM opc_information_schema(source_r.workflow);
  project:=gen_random_uuid();round:=gen_random_uuid();
  session:=runtime_start(p_actor_id,p_request_id,jsonb_build_object('scope',jsonb_build_object('kind','positioning_draft')));
  INSERT INTO artifact_projects(id,actor_id,module_id,skill_id,work_kind)
   SELECT project,p_actor_id,module_id,skill_id,'positioning' FROM artifact_projects WHERE id=source_v.project_id;
  INSERT INTO opc_drafts VALUES((session->'scope'->>'draftId')::uuid,p_actor_id,project,round,(session->>'sessionId')::uuid,p_request_id,source_d.registration,'mentor') RETURNING * INTO d;
  INSERT INTO opc_draft_businesses VALUES(d.draft_id,a.business_id);
  INSERT INTO artifact_rounds(id,project_id,revision_id,package_hash,workflow,workflow_hash,template_hash,steps)
   VALUES(round,project,source_r.revision_id,source_r.package_hash,source_r.workflow,source_r.workflow_hash,source_r.template_hash,'{}') RETURNING * INTO r;
  IF binding.draft_id IS NOT NULL THEN UPDATE opc_account_strategy_drafts SET current=false WHERE draft_id=binding.draft_id;END IF;
  INSERT INTO opc_account_strategy_drafts(ownership,account_project_id,draft_id,actor_id,root_source_version_id,base_source_version_id,base_account_revision)
   VALUES('revision',a.project_id,d.draft_id,p_actor_id,coalesce(binding.root_source_version_id,source_v.id),source_v.id,a.revision);
 END IF;
 IF source_v.project_id=d.project_id THEN RAISE EXCEPTION 'OPC_SOURCE_DENIED';END IF;
 -- One local revision evidence references the exact immutable source. The
 -- normal evidence/scope checks below recheck that source on every use.
 payload:=jsonb_build_object('sourceVersionId',source_v.id,'sourceRoundId',source_r.id);
 INSERT INTO artifact_evidence(id,project_id,kind,payload,content_hash) VALUES(ev,d.project_id,'revision',payload,artifact_hash(payload));
 INSERT INTO artifact_evidence_restrictions(evidence_id) VALUES(ev);
 INSERT INTO artifact_requests VALUES(d.project_id,gen_random_uuid(),r.id,'opc_account_inherit',payload,jsonb_build_object('evidenceId',ev));
 states:='{}';
 FOR k,original IN SELECT * FROM jsonb_each(source_r.steps) LOOP
  st:=r.steps->k;values_now:=original->'information';untouched:=true;
  IF existing THEN
   -- Only the original legacy seed (version zero) proves which fields were
   -- mechanically projected. Any later distinct user value/status is retained.
   SELECT h.payload->'values' INTO seed FROM artifact_requests h
    WHERE h.project_id=d.project_id AND h.round_id=r.id AND h.action='opc_information'
     AND h.payload->>'stepId'=k AND h.payload->>'expectedVersion'='0';
   IF seed IS NULL THEN values_now:=st->'information';untouched:=false;
   ELSE
    FOR field IN SELECT x FROM jsonb_array_elements((SELECT x FROM jsonb_array_elements(r.workflow->'steps') x WHERE x->>'id'=k)->'information') x LOOP
     IF EXISTS(SELECT 1 FROM artifact_requests h WHERE h.project_id=d.project_id AND h.round_id=r.id AND h.action='opc_information'
      AND h.payload->>'stepId'=k AND (h.payload->>'expectedVersion')::int>0
      AND h.payload->'values'->(field->>'id') IS DISTINCT FROM seed->(field->>'id')) THEN
      values_now:=jsonb_set(values_now,ARRAY[field->>'id'],st->'information'->(field->>'id'));untouched:=false;
     END IF;
    END LOOP;
   END IF;
   IF EXISTS(SELECT 1 FROM artifact_requests h WHERE h.project_id=d.project_id AND h.round_id=r.id AND h.action IN ('save','confirm') AND h.payload->>'stepId'=k) THEN untouched:=false;END IF;
  END IF;
  IF untouched THEN
   st:=original||jsonb_build_object('information',values_now,'version',coalesce((st->>'version')::int,0)+1,'reviewVersion',coalesce((st->>'reviewVersion')::int,0)+1,
    'evidenceIds',jsonb_build_array(ev),'provenanceIds',jsonb_build_array(ev),'confirmationId',NULL,'valid',false);
  ELSE
   st:=st||jsonb_build_object('information',values_now,'version',(st->>'version')::int+1,'confirmationId',NULL,'valid',false);
   changed:=array_append(changed,k);
  END IF;
  states:=jsonb_set(states,ARRAY[k],st);
 END LOOP;
 FOREACH k IN ARRAY changed LOOP states:=artifact_invalidate(r.workflow,states,k);END LOOP;
 UPDATE artifact_rounds SET steps=states WHERE id=r.id;
 -- Rebind unchanged published confirmations via the existing validation path;
 -- dependencies, required information, evidence and body rules still apply.
 -- Workflow display order need not be dependency order. Each pass confirms
 -- only ready steps; the validated acyclic workflow has at most 32 steps.
 FOR pass IN 1..jsonb_array_length(r.workflow->'steps') LOOP
  FOR field IN SELECT x FROM jsonb_array_elements(r.workflow->'steps') x LOOP
   k:=field->>'id';
   SELECT steps INTO states FROM artifact_rounds WHERE id=r.id;st:=states->k;
   IF k=ANY(changed) OR coalesce((st->>'valid')::boolean,false)
    OR NOT coalesce((source_r.steps->k->>'valid')::boolean,false)
    OR EXISTS(SELECT 1 FROM jsonb_array_elements_text(field->'dependsOn') dep WHERE NOT coalesce((states->dep->>'valid')::boolean,false)) THEN CONTINUE;END IF;
   PERFORM artifact_transition(p_actor_id,(SELECT module_id FROM artifact_projects WHERE id=d.project_id),(SELECT skill_id FROM artifact_projects WHERE id=d.project_id),
    'confirm',d.project_id,r.id,gen_random_uuid(),jsonb_build_object('stepId',k,'expectedVersion',st->'version','expectedReviewVersion',st->'reviewVersion'));
  END LOOP;
 END LOOP;
 RETURN jsonb_build_object('draftId',d.draft_id,'roundId',d.round_id);
END $function$;

CREATE OR REPLACE FUNCTION public.opc_account_strategy_save(p_actor_id uuid, p_account_project_id uuid, p_request_id uuid, p_expected_source_version_id uuid, p_expected_pending_draft_id uuid, p_edits jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE a opc_accounts;binding opc_account_strategy_drafts;d opc_drafts;r artifact_rounds;
 saved opc_library_requests;payload jsonb;result jsonb;step_edit record;field_edit record;
 step jsonb;field jsonb;current_values jsonb;next_values jsonb;prior jsonb;new_value text;
BEGIN
 PERFORM growth_position_fence(p_actor_id,NULL,NULL,p_account_project_id);
 -- D7 account strategy boundary
 PERFORM 1 FROM artifact_projects WHERE id=p_account_project_id AND actor_id=p_actor_id FOR SHARE;
 IF EXISTS(SELECT 1 FROM artifact_projects WHERE id=p_account_project_id AND actor_id=p_actor_id
  AND (erased_at IS NOT NULL OR content_deleted_at IS NOT NULL))
 THEN RAISE EXCEPTION 'CONTENT_ERASED' USING ERRCODE='42501'; END IF;

 PERFORM bill2_actor(p_actor_id);
 IF p_request_id IS NULL OR p_expected_source_version_id IS NULL OR jsonb_typeof(p_edits)<>'object' OR
  p_edits='{}'::jsonb OR octet_length(p_edits::text)>20000 THEN RAISE EXCEPTION 'OPC_INFORMATION_INVALID';END IF;
 payload:=jsonb_build_object('target','account_strategy','accountProjectId',p_account_project_id,
  'expectedSourceVersionId',p_expected_source_version_id,'expectedPendingDraftId',p_expected_pending_draft_id,'edits',p_edits);
 PERFORM pg_advisory_xact_lock(hashtextextended(p_actor_id::text||p_request_id::text,125));
 SELECT * INTO saved FROM opc_library_requests WHERE actor_id=p_actor_id AND request_id=p_request_id;
 IF FOUND THEN IF saved.payload<>payload THEN RAISE EXCEPTION 'OPC_REQUEST_CONFLICT';END IF;RETURN saved.result;END IF;
 PERFORM pg_advisory_xact_lock(hashtextextended(p_actor_id::text||p_account_project_id::text,125));
 SELECT * INTO a FROM opc_accounts WHERE project_id=p_account_project_id AND actor_id=p_actor_id FOR UPDATE;
 IF a.project_id IS NULL OR NOT opc_source_allowed(p_actor_id,a.source_version_id) THEN RAISE EXCEPTION 'OPC_DENIED';END IF;
 IF a.source_version_id IS DISTINCT FROM p_expected_source_version_id THEN RAISE EXCEPTION 'OPC_VERSION_CONFLICT';END IF;
 SELECT * INTO binding FROM opc_account_strategy_drafts WHERE ownership='revision' AND account_project_id=a.project_id AND current;
 IF binding.draft_id IS NOT NULL THEN
  SELECT * INTO d FROM opc_drafts WHERE draft_id=binding.draft_id;
  SELECT * INTO r FROM artifact_rounds WHERE id=d.round_id;
  IF r.state='draft' AND d.draft_id IS DISTINCT FROM p_expected_pending_draft_id OR
     r.state<>'draft' AND p_expected_pending_draft_id IS NOT NULL THEN RAISE EXCEPTION 'OPC_VERSION_CONFLICT';END IF;
 ELSIF p_expected_pending_draft_id IS NOT NULL THEN RAISE EXCEPTION 'OPC_VERSION_CONFLICT';END IF;
 result:=opc_account_strategy_begin(p_actor_id,p_account_project_id,p_request_id);
 SELECT * INTO d FROM opc_drafts WHERE draft_id=(result->>'draftId')::uuid;
 SELECT * INTO r FROM artifact_rounds WHERE id=d.round_id;
 FOR step_edit IN SELECT x.key,x.value FROM jsonb_each(p_edits) x LOOP
  SELECT x.value INTO step FROM jsonb_array_elements(r.workflow->'steps') x WHERE x.value->>'id'=step_edit.key;
  IF step IS NULL OR jsonb_typeof(step_edit.value)<>'object' OR step_edit.value='{}'::jsonb THEN RAISE EXCEPTION 'OPC_INFORMATION_INVALID';END IF;
  current_values:=r.steps->step_edit.key->'information';
  IF jsonb_typeof(current_values)<>'object' THEN RAISE EXCEPTION 'OPC_INFORMATION_INVALID';END IF;
  next_values:=current_values;
  FOR field_edit IN SELECT x.key,x.value FROM jsonb_each(step_edit.value) x LOOP
   SELECT x.value INTO field FROM jsonb_array_elements(step->'information') x WHERE x.value->>'id'=field_edit.key;
   IF field IS NULL OR jsonb_typeof(field_edit.value)<>'string' THEN RAISE EXCEPTION 'OPC_INFORMATION_INVALID';END IF;
   new_value:=field_edit.value #>> '{}';
   IF char_length(new_value)>400 THEN RAISE EXCEPTION 'OPC_INFORMATION_INVALID';END IF;
   prior:=next_values->field_edit.key;
   next_values:=jsonb_set(next_values,ARRAY[field_edit.key],jsonb_build_object(
    'value',new_value,'status',CASE WHEN btrim(new_value)='' THEN 'unknown' ELSE 'provisional' END,
    'nature',coalesce(prior->>'nature','unknown')));
  END LOOP;
  PERFORM opc_information(p_actor_id,d.draft_id,step_edit.key,gen_random_uuid(),(r.steps->step_edit.key->>'version')::integer,next_values);
  SELECT * INTO r FROM artifact_rounds WHERE id=d.round_id;
 END LOOP;
 result:=jsonb_build_object('draftId',d.draft_id,'roundId',d.round_id,'status','draft');
 INSERT INTO opc_library_requests(actor_id,request_id,payload,result) VALUES(p_actor_id,p_request_id,payload,result);
 RETURN result;
END $function$;

CREATE OR REPLACE FUNCTION public.opc_account_strategy_schema(p_actor_id uuid, p_account_project_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE a opc_accounts;d opc_drafts;r artifact_rounds;
BEGIN
 -- D7 account strategy boundary
 PERFORM 1 FROM artifact_projects WHERE id=p_account_project_id AND actor_id=p_actor_id FOR SHARE;
 IF EXISTS(SELECT 1 FROM artifact_projects WHERE id=p_account_project_id AND actor_id=p_actor_id
  AND (erased_at IS NOT NULL OR content_deleted_at IS NOT NULL))
 THEN RAISE EXCEPTION 'CONTENT_ERASED' USING ERRCODE='42501'; END IF;

 PERFORM bill2_actor(p_actor_id);
 SELECT * INTO a FROM opc_accounts WHERE project_id=p_account_project_id AND actor_id=p_actor_id;
 IF a.project_id IS NULL OR NOT opc_source_allowed(p_actor_id,a.source_version_id) THEN RAISE EXCEPTION 'OPC_DENIED';END IF;
 SELECT draft.* INTO d FROM (SELECT * FROM opc_account_strategy_drafts WHERE ownership='revision') b JOIN opc_drafts draft ON draft.draft_id=b.draft_id JOIN artifact_rounds round ON round.id=draft.round_id
  WHERE b.account_project_id=a.project_id AND b.current AND round.state='draft';
 IF d.draft_id IS NOT NULL THEN SELECT * INTO r FROM artifact_rounds WHERE id=d.round_id;
 ELSE
  SELECT round.* INTO r FROM artifact_versions v JOIN artifact_rounds round ON round.id=v.round_id WHERE v.id=a.source_version_id;
  SELECT * INTO d FROM opc_drafts WHERE project_id=r.project_id AND actor_id=p_actor_id;
 END IF;
 IF d.draft_id IS NULL OR NOT artifact_evidence_allowed(d.project_id,'[]') THEN RAISE EXCEPTION 'OPC_SOURCE_DENIED';END IF;
 RETURN jsonb_build_object('registrationId',d.registration,'workflow',r.workflow,'information',
  (SELECT jsonb_object_agg(step->>'id',jsonb_build_object('schema',step->'information','values',r.steps->(step->>'id')->'information')) FROM jsonb_array_elements(r.workflow->'steps') step));
END $function$;

CREATE OR REPLACE FUNCTION public.opc_account_strategy_versions(p_actor_id uuid, p_account_project_id uuid)
 RETURNS TABLE(version_id uuid, source_version integer, version_created_at timestamp with time zone, version_source text, ordinal integer)
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE a opc_accounts;binding opc_account_strategy_drafts;root artifact_versions;
BEGIN
 -- D7 account strategy boundary
 PERFORM 1 FROM artifact_projects WHERE id=p_account_project_id AND actor_id=p_actor_id FOR SHARE;
 IF EXISTS(SELECT 1 FROM artifact_projects WHERE id=p_account_project_id AND actor_id=p_actor_id
  AND (erased_at IS NOT NULL OR content_deleted_at IS NOT NULL))
 THEN RAISE EXCEPTION 'CONTENT_ERASED' USING ERRCODE='42501'; END IF;

 PERFORM bill2_actor(p_actor_id);
 SELECT * INTO a FROM opc_accounts WHERE project_id=p_account_project_id AND actor_id=p_actor_id;
 IF a.project_id IS NULL OR NOT opc_source_allowed(p_actor_id,a.source_version_id) THEN RAISE EXCEPTION 'OPC_DENIED';END IF;
 SELECT * INTO binding FROM opc_account_strategy_drafts WHERE ownership='revision' AND account_project_id=a.project_id AND current;
 SELECT * INTO root FROM artifact_versions WHERE id=coalesce(binding.root_source_version_id,a.source_version_id);
 RETURN QUERY
  SELECT v.id,v.version,v.created_at,CASE WHEN v.project_id=root.project_id THEN 'shared' ELSE 'account' END,
   (row_number() OVER (ORDER BY v.created_at,v.id))::integer
  FROM (SELECT v.* FROM artifact_versions v WHERE
   (v.project_id=root.project_id AND v.version<=root.version OR
    EXISTS(SELECT 1 FROM artifact_requests receipt WHERE receipt.project_id=v.project_id AND receipt.round_id=v.round_id
     AND receipt.action='report_account' AND receipt.erased_at IS NULL AND receipt.response->>'destinationId'=a.project_id::text) OR
    v.project_id IN (SELECT d.project_id FROM (SELECT * FROM opc_account_strategy_drafts WHERE ownership='revision') h JOIN opc_drafts d ON d.draft_id=h.draft_id
      WHERE h.account_project_id=a.project_id AND h.actor_id=p_actor_id)) OFFSET 0) v WHERE opc_source_allowed(p_actor_id,v.id);
END $function$;

CREATE OR REPLACE FUNCTION public.opc_business_context_before_memo(p_actor_id uuid, p_session_id uuid, p_round_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE b opc_businesses;
BEGIN
 SELECT business.* INTO b FROM opc_drafts d
 JOIN opc_draft_businesses binding ON binding.draft_id=d.draft_id
 JOIN opc_businesses business ON business.id=binding.business_id AND business.actor_id=d.actor_id
 JOIN artifact_rounds r ON r.id=p_round_id AND r.project_id=d.project_id
 WHERE d.session_id=p_session_id AND d.actor_id=p_actor_id;
 IF b.id IS NULL THEN RETURN NULL;END IF;
 RETURN jsonb_build_object('version','opc-business-context.v1','businessId',b.id,
  'name',CASE WHEN b.name='未命名业务' THEN NULL ELSE b.name END,
  -- Account-bound revisions already inherit their own immutable source through
  -- 0134's steps/provenance. A shared business profile must not override it.
  'source',CASE WHEN b.current_source_version_id IS NULL OR EXISTS(
   SELECT 1 FROM opc_drafts d JOIN (SELECT * FROM opc_account_strategy_drafts WHERE ownership='revision') a ON a.draft_id=d.draft_id AND a.actor_id=p_actor_id
   WHERE d.session_id=p_session_id AND d.actor_id=p_actor_id) THEN NULL ELSE
   jsonb_build_object('versionId',b.current_source_version_id,'profile',
    CASE WHEN EXISTS(SELECT 1 FROM artifact_versions v JOIN opc_drafts source_d ON source_d.project_id=v.project_id AND source_d.actor_id=p_actor_id
      JOIN opc_draft_businesses source_binding ON source_binding.draft_id=source_d.draft_id AND source_binding.business_id=b.id
      WHERE v.id=b.current_source_version_id AND NOT EXISTS(SELECT 1 FROM (SELECT * FROM opc_account_strategy_drafts WHERE ownership='revision') a WHERE a.draft_id=source_d.draft_id)) AND opc_source_allowed(p_actor_id,b.current_source_version_id)
     THEN opc_profile(b.current_source_version_id) ELSE NULL END) END);
END $function$;

CREATE OR REPLACE FUNCTION public.opc_chat_plan(a uuid, account_id uuid, draft uuid, source_id uuid, sid uuid, request uuid, prompt text)
 RETURNS uuid
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE d opc_drafts; v artifact_versions; r artifact_rounds; ap artifact_projects; s runtime_sessions;
 w opc_topic_workspaces; ac opc_accounts; mat jsonb; n bigint; brief text;
BEGIN
 PERFORM bill2_actor(a);
 IF request IS NULL OR coalesce(length(trim(prompt)),0) NOT BETWEEN 1 AND 8000 THEN RAISE EXCEPTION 'OPC_TOPIC_INPUT'; END IF;
 PERFORM opc_assert_business_writable(a,jsonb_build_object('projectId',account_id));
 PERFORM pg_advisory_xact_lock(hashtextextended(draft::text,113));
 SELECT * INTO ac FROM opc_accounts WHERE project_id=account_id AND actor_id=a AND erased_at IS NULL FOR SHARE;
 SELECT * INTO d FROM opc_drafts WHERE actor_id=a AND draft_id=draft;
 SELECT * INTO v FROM artifact_versions WHERE id=source_id AND project_id=d.project_id;
 SELECT * INTO ap FROM artifact_projects WHERE id=d.project_id AND actor_id=a FOR SHARE;
 SELECT * INTO r FROM artifact_rounds WHERE id=v.round_id AND project_id=ap.id;
 IF ac.project_id IS NULL OR d.draft_id IS NULL OR v.id IS NULL OR ap.id IS NULL OR r.id IS NULL
  OR ac.source_version_id IS DISTINCT FROM source_id OR (CASE WHEN EXISTS(SELECT FROM opc_businesses o WHERE o.id=ac.business_id AND o.strategy_version=1)
   THEN NOT EXISTS(SELECT FROM growth_strategy_bindings l WHERE l.account_project_id=account_id AND l.effective_version_id=source_id
    AND growth_position_valid(a,ac.business_id,account_id,l.id)) ELSE ap.current_version IS DISTINCT FROM v.version END)
  OR r.state<>'published' OR opc_draft_readonly(a,draft) OR NOT opc_source_allowed(a,source_id)
  OR NOT EXISTS(SELECT FROM opc_draft_businesses b WHERE b.draft_id=draft AND b.business_id=ac.business_id)
  OR EXISTS(SELECT FROM (SELECT * FROM opc_account_strategy_drafts WHERE ownership='revision') b WHERE b.account_project_id=account_id AND b.current AND b.draft_id<>draft)
  THEN RAISE EXCEPTION 'OPC_TOPIC_SOURCE_CHANGED'; END IF;
 IF jsonb_typeof(r.workflow->'planResources') IS DISTINCT FROM 'array' OR jsonb_array_length(r.workflow->'planResources')=0
  THEN RAISE EXCEPTION 'OPC_TOPIC_SKILL_MISSING'; END IF;
 IF sid IS NULL THEN sid:=(opc_account_chat_start(a,request,account_id)->>'sessionId')::uuid; END IF;
 SELECT * INTO s FROM runtime_sessions WHERE id=sid AND actor_id=a FOR UPDATE;
 IF s.id IS NULL OR s.content_deleted_at IS NOT NULL OR s.erased_at IS NOT NULL OR s.scope->>'kind' IS DISTINCT FROM 'positioning_draft' OR s.scope?'workItemId'
  OR (s.chat_account_id IS NOT NULL AND s.chat_account_id<>account_id)
  OR EXISTS(SELECT FROM opc_drafts WHERE session_id=sid)
  OR NOT coalesce(bill2_scope_allowed(a,s.scope),false) THEN RAISE EXCEPTION 'OPC_DENIED'; END IF;
 SELECT * INTO w FROM opc_topic_workspaces WHERE session_id=sid;
 IF FOUND THEN
  IF w.actor_id=a AND w.draft_id=draft AND w.request_id=request AND w.source_version_id=source_id AND w.erased_at IS NULL
   AND EXISTS(SELECT FROM opc_topic_openings o WHERE o.session_id=sid AND o.input=prompt AND o.erased_at IS NULL)
   THEN RETURN sid; END IF;
  RAISE EXCEPTION 'OPC_REQUEST_CONFLICT';
 END IF;
 IF s.active_turn_id IS NOT NULL THEN RAISE EXCEPTION 'OPC_TOPIC_TURN_ACTIVE'; END IF;
 UPDATE runtime_sessions SET chat_account_id=account_id WHERE id=sid AND chat_account_id IS NULL;
 SELECT coalesce(max(revision),0) INTO n FROM runtime_scope_material WHERE session_id=sid;
 brief:='Plan for this account only: '||jsonb_build_object('platform',ac.platform,'account',ac.account_key)::text;
 mat:=runtime_material(a,sid,'save',request,n,jsonb_build_object('brief',brief,
    'material',opc_source_material(v.id,brief),'roundId',NULL));
 INSERT INTO opc_topic_workspaces(draft_id,actor_id,request_id,source_version_id,source_hash,module_id,skill_id,
  revision_id,package_hash,session_id,material_revision)
 VALUES(draft,a,request,v.id,coalesce(v.report_hash,''),ap.module_id,ap.skill_id,r.revision_id,r.package_hash,sid,(mat->>'revision')::bigint);
 INSERT INTO opc_topic_openings(session_id,draft_id,input) VALUES(sid,draft,prompt);
 RETURN sid;
END $function$;

CREATE OR REPLACE FUNCTION public.opc_home(p_actor_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE accounts jsonb; drafts jsonb; memo_opened boolean;
BEGIN
 memo_opened:=runtime_check_memo_open();
 PERFORM bill2_actor(p_actor_id);
 SELECT coalesce(jsonb_agg(jsonb_build_object('projectId',a.project_id,'strategyDraftId',
   CASE WHEN binding.draft_id IS NOT NULL THEN (SELECT d.draft_id FROM opc_drafts d WHERE d.draft_id=binding.draft_id)
   ELSE (SELECT d.draft_id FROM artifact_versions v JOIN opc_drafts d ON d.project_id=v.project_id AND d.actor_id=p_actor_id
    WHERE v.id=a.source_version_id AND opc_source_allowed(p_actor_id,v.id)
     AND NOT EXISTS(SELECT 1 FROM bill2_drafts retired WHERE retired.id=d.draft_id AND retired.revoked)
    LIMIT 1) END)
  ORDER BY b.created_at,a.platform,a.account_key),'[]'::jsonb)
 INTO accounts
 FROM opc_businesses b
 JOIN opc_accounts a ON a.business_id=b.id AND a.actor_id=p_actor_id AND a.erased_at IS NULL
 LEFT JOIN LATERAL (SELECT s.draft_id FROM (SELECT * FROM opc_account_strategy_drafts WHERE ownership='revision') s
  WHERE s.account_project_id=a.project_id AND s.actor_id=p_actor_id AND s.current LIMIT 1) binding ON true
 WHERE b.actor_id=p_actor_id;
 drafts:=opc_query(p_actor_id);
 PERFORM runtime_check_memo_close(memo_opened);
 RETURN jsonb_build_object('accounts',accounts,'drafts',drafts);
EXCEPTION WHEN OTHERS THEN
 PERFORM runtime_check_memo_close(memo_opened);
 RAISE;
END $function$;

CREATE OR REPLACE FUNCTION public.opc_library(p_actor_id uuid, p_search text DEFAULT ''::text, p_from date DEFAULT NULL::date, p_to date DEFAULT NULL::date)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE source jsonb;business jsonb;account jsonb;businesses jsonb:='[]';accounts jsonb;binding opc_account_strategy_drafts;d opc_drafts;r artifact_rounds;version_count integer;memo_opened boolean;
BEGIN
 memo_opened:=runtime_check_memo_open();
 source:=opc_library_before_account_strategy(p_actor_id,p_search,p_from,p_to);
 FOR business IN SELECT x.value FROM jsonb_array_elements(source->'businesses') x LOOP
  accounts:='[]';
  FOR account IN SELECT x.value FROM jsonb_array_elements(business->'accounts') x LOOP
   SELECT * INTO binding FROM opc_account_strategy_drafts WHERE ownership='revision' AND account_project_id=(account->>'projectId')::uuid AND actor_id=p_actor_id AND current;
   -- The library remains readable with redacted content after a source is
   -- withdrawn. Direct strategy-history reads still require a live source.
   -- Only the number of versions is shown here: count the history's visible set without building its details.
   IF account->>'sourceVersionId' IS NOT NULL THEN
    SELECT count(*)::integer INTO version_count FROM opc_account_strategy_versions(p_actor_id,(account->>'projectId')::uuid);
   ELSE
    version_count:=0;
   END IF;
   account:=account||jsonb_build_object('sourceVersion',version_count,'pendingStrategyDraftId',NULL);
   IF binding.draft_id IS NOT NULL THEN
    SELECT * INTO d FROM opc_drafts WHERE draft_id=binding.draft_id;
    SELECT * INTO r FROM artifact_rounds WHERE id=d.round_id;
    account:=account||jsonb_build_object('strategyDraftId',d.draft_id,
     'pendingStrategyDraftId',CASE WHEN r.state='draft' THEN d.draft_id ELSE NULL END);
   END IF;
   accounts:=accounts||account;
  END LOOP;
  businesses:=businesses||jsonb_set(business,'{accounts}',accounts);
 END LOOP;
 PERFORM runtime_check_memo_close(memo_opened);
 RETURN jsonb_set(source,'{businesses}',businesses);
EXCEPTION WHEN OTHERS THEN
 PERFORM runtime_check_memo_close(memo_opened);
 RAISE;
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

CREATE OR REPLACE FUNCTION public.opc_revise(p_actor_id uuid, p_draft_id uuid, p_request_id uuid, p_expected_round_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE d opc_drafts;binding opc_account_strategy_drafts;
BEGIN
 PERFORM growth_position_fence(p_actor_id,NULL,p_draft_id,NULL);
 IF EXISTS(SELECT FROM opc_account_strategy_drafts x WHERE x.actor_id=p_actor_id AND x.draft_id=p_draft_id AND x.ownership='unresolved') THEN RAISE EXCEPTION 'OPC_VERSION_CONFLICT'; END IF;
 -- 0324 archived business guard
 IF true THEN PERFORM opc_assert_business_writable(p_actor_id,jsonb_build_object('draftId',p_draft_id)); END IF;

 IF opc_draft_readonly(p_actor_id,p_draft_id) THEN RAISE EXCEPTION 'CONTENT_ERASED' USING ERRCODE='42501'; END IF; -- 0249 read-only
 PERFORM bill2_actor(p_actor_id);
 SELECT * INTO d FROM opc_drafts WHERE draft_id=p_draft_id AND actor_id=p_actor_id;
 IF d.draft_id IS NULL THEN RAISE EXCEPTION 'OPC_DENIED';END IF;
 PERFORM 1 FROM opc_accounts a JOIN (SELECT * FROM opc_account_strategy_drafts WHERE ownership='revision') asd ON asd.account_project_id=a.project_id
  WHERE asd.draft_id=p_draft_id AND asd.actor_id=p_actor_id AND a.actor_id=p_actor_id FOR UPDATE OF a;
 SELECT * INTO binding FROM opc_account_strategy_drafts WHERE ownership='revision' AND draft_id=p_draft_id AND actor_id=p_actor_id FOR UPDATE;
 IF binding.draft_id IS NOT NULL AND EXISTS(SELECT FROM opc_accounts ac JOIN opc_businesses o ON o.id=ac.business_id
  WHERE ac.project_id=binding.account_project_id AND o.strategy_version=1) THEN RAISE EXCEPTION 'OPC_VERSION_CONFLICT'; END IF;
 IF binding.draft_id IS NOT NULL AND NOT binding.current AND NOT EXISTS(
  SELECT 1 FROM artifact_requests WHERE project_id=d.project_id AND request_id=p_request_id
   AND action='opc_revision' AND payload->>'fromRoundId'=p_expected_round_id::text
 ) THEN RAISE EXCEPTION 'OPC_VERSION_CONFLICT';END IF;
 RETURN opc_revise_before_account_strategy(p_actor_id,p_draft_id,p_request_id,p_expected_round_id);
END $function$;

CREATE OR REPLACE FUNCTION public.artifact_evidence_allowed_before_memo(project uuid, ids jsonb)
 RETURNS boolean
 LANGUAGE sql
 SET search_path TO 'public', 'pg_temp'
AS $function$
 -- D7 source tombstones
 SELECT NOT EXISTS(SELECT 1 FROM artifact_projects WHERE id=project AND erased_at IS NOT NULL)
 AND NOT EXISTS(SELECT 1 FROM artifact_evidence WHERE ids ? id::text AND erased_at IS NOT NULL)
 AND artifact_evidence_allowed_before_opc(project,ids) AND NOT EXISTS(SELECT 1 FROM opc_result_links l WHERE ids ? l.evidence_id::text AND NOT opc_result_link_available(l))
 AND NOT EXISTS(SELECT 1 FROM (SELECT * FROM opc_account_strategy_drafts WHERE ownership='revision') binding JOIN opc_drafts d ON d.draft_id=binding.draft_id
  WHERE d.project_id=project AND NOT opc_source_allowed(d.actor_id,binding.root_source_version_id))
 AND NOT EXISTS(SELECT 1 FROM artifact_requests h JOIN artifact_projects p ON p.id=h.project_id
  WHERE h.project_id=project AND h.action='opc_account_inherit' AND
   (NOT opc_source_allowed(p.actor_id,(h.payload->>'sourceVersionId')::uuid)
    OR NOT artifact_evidence_allowed_before_opc(project,jsonb_build_array(h.response->>'evidenceId'))))
$function$;

CREATE OR REPLACE FUNCTION public.artifact_publish_current(p_actor_id uuid, p_module_id uuid, p_skill_id uuid, p_project_id uuid, p_round_id uuid, p_request_id uuid, p_expected_steps jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE snapshot jsonb; actual jsonb; payload jsonb:=jsonb_build_object('expectedSteps',p_expected_steps);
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
 RETURN artifact_transition(p_actor_id,p_module_id,p_skill_id,'publish',p_project_id,p_round_id,p_request_id,payload);
END $function$;

CREATE OR REPLACE FUNCTION public.artifact_query(p_actor_id uuid, p_action text, p_project_id uuid DEFAULT NULL::uuid, p_round_id uuid DEFAULT NULL::uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE result jsonb;
BEGIN
 -- D7 project read
 IF EXISTS(SELECT 1 FROM artifact_projects WHERE id=p_project_id AND actor_id=p_actor_id AND erased_at IS NOT NULL)
 THEN RAISE EXCEPTION 'CONTENT_ERASED' USING ERRCODE='42501'; END IF;

 IF EXISTS(SELECT 1 FROM (SELECT * FROM opc_account_strategy_drafts WHERE ownership='revision') b JOIN opc_drafts d ON d.draft_id=b.draft_id WHERE d.project_id=p_project_id)
  AND NOT artifact_evidence_allowed(p_project_id,'[]') THEN RAISE EXCEPTION 'OPC_SOURCE_DENIED' USING ERRCODE='42501';END IF;
 IF p_action='resolve' AND EXISTS(SELECT 1 FROM artifact_projects WHERE id=p_project_id AND work_kind='result') THEN RAISE EXCEPTION 'artifact result is immutable' USING ERRCODE='42501';END IF;
 result:=artifact_query_before_opc(p_actor_id,p_action,p_project_id,p_round_id);
 IF p_action='read' AND EXISTS(SELECT 1 FROM artifact_projects WHERE id=p_project_id AND work_kind='result') THEN result:=jsonb_set(result,'{workflow,steps}','[]');END IF;
 IF p_action='projects' THEN
  SELECT coalesce(jsonb_agg(x),'[]') INTO result FROM jsonb_array_elements(result) x
  WHERE NOT EXISTS(SELECT 1 FROM artifact_projects p WHERE p.id=(x->>'projectId')::uuid AND (p.work_kind IN ('positioning','account','result') OR EXISTS(SELECT 1 FROM opc_items i WHERE i.work_item_id=p.id)));
 END IF;
 RETURN result;
END $function$;

CREATE OR REPLACE FUNCTION public.artifact_transition(p_actor_id uuid, p_module_id uuid, p_skill_id uuid, p_action text, p_project_id uuid DEFAULT NULL::uuid, p_round_id uuid DEFAULT NULL::uuid, p_request_id uuid DEFAULT NULL::uuid, p_payload jsonb DEFAULT '{}'::jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE binding opc_account_strategy_drafts;a opc_accounts;b opc_businesses;result jsonb;replay boolean;
BEGIN
 IF p_action='publish' AND NOT EXISTS(SELECT FROM artifact_requests WHERE project_id=p_project_id AND request_id=p_request_id) THEN
  PERFORM growth_position_fence(p_actor_id,p_project_id,NULL,NULL);
  IF EXISTS(SELECT FROM opc_drafts d JOIN opc_draft_businesses m USING(draft_id) JOIN opc_businesses o ON o.id=m.business_id
   WHERE d.project_id=p_project_id AND d.actor_id=p_actor_id AND o.strategy_version=1)
   AND current_setting('graylum.position_round',true) IS DISTINCT FROM p_round_id::text THEN
    RAISE EXCEPTION 'OPC_VERSION_CONFLICT'; END IF;
 END IF;
 IF p_action NOT IN ('read','report') AND EXISTS(SELECT FROM opc_account_strategy_drafts x JOIN opc_drafts d USING(draft_id)
  WHERE x.actor_id=p_actor_id AND d.project_id=p_project_id AND x.ownership='unresolved') THEN RAISE EXCEPTION 'OPC_VERSION_CONFLICT'; END IF;
 -- 0324 archived business guard
 IF p_action NOT IN ('read','report') THEN PERFORM opc_assert_business_writable(p_actor_id,jsonb_build_object('projectId',p_project_id)); END IF;
 -- V2-5: a positioning draft's session row before anything else (accounts, project): the serialization point every writer of its
 -- checklist shares with a mentor turn's close, which holds it. Lock order: session, account, project.
 IF p_action NOT IN ('read','report') THEN
  PERFORM 1 FROM runtime_sessions s JOIN opc_drafts d ON d.session_id=s.id
   WHERE d.project_id=p_project_id AND d.actor_id=p_actor_id AND s.actor_id=p_actor_id FOR UPDATE OF s;
 END IF;

 -- D7 saved report read
 IF EXISTS(SELECT 1 FROM artifact_projects WHERE id=p_project_id AND actor_id=p_actor_id AND erased_at IS NOT NULL)
 THEN RAISE EXCEPTION 'CONTENT_ERASED' USING ERRCODE='42501'; END IF;
 IF p_action='report' AND EXISTS(SELECT 1 FROM artifact_versions v JOIN artifact_projects p ON p.id=v.project_id
  WHERE v.round_id=p_round_id AND p.id=p_project_id AND p.actor_id=p_actor_id
   AND p.module_id=p_module_id AND p.skill_id=p_skill_id AND content_erasure_artifact_readable(p_actor_id,v.id)) THEN
  RETURN (SELECT jsonb_build_object('available',true,'sourceAvailable',artifact_evidence_allowed(v.project_id,v.evidence_ids),
   'version',v.version,'id',v.id,'report',v.report,'hash',v.report_hash) FROM artifact_versions v WHERE v.round_id=p_round_id AND v.project_id=p_project_id);
 END IF;

 IF p_action='confirm' AND EXISTS(SELECT 1 FROM opc_drafts d JOIN (SELECT * FROM opc_account_strategy_drafts WHERE ownership='revision') draft_binding ON draft_binding.draft_id=d.draft_id WHERE d.project_id=p_project_id AND d.round_id=p_round_id AND d.actor_id=p_actor_id) THEN
  PERFORM 1 FROM opc_accounts acct JOIN (SELECT * FROM opc_account_strategy_drafts WHERE ownership='revision') draft_binding ON draft_binding.account_project_id=acct.project_id JOIN opc_drafts d ON d.draft_id=draft_binding.draft_id
   WHERE d.project_id=p_project_id AND d.round_id=p_round_id AND acct.actor_id=p_actor_id FOR UPDATE OF acct;
  PERFORM 1 FROM artifact_projects WHERE id=p_project_id AND actor_id=p_actor_id FOR UPDATE;
  IF NOT EXISTS(SELECT 1 FROM artifact_requests WHERE project_id=p_project_id AND request_id=p_request_id) THEN
   PERFORM opc_account_refresh_confirmations(p_actor_id,p_project_id,p_round_id,p_payload->>'stepId');
  END IF;
 END IF;
 IF p_action<>'publish' THEN
  RETURN artifact_transition_before_account_strategy(p_actor_id,p_module_id,p_skill_id,p_action,p_project_id,p_round_id,p_request_id,p_payload);
 END IF;
 SELECT asd.* INTO binding FROM (SELECT * FROM opc_account_strategy_drafts WHERE ownership='revision') asd
  JOIN opc_drafts d ON d.draft_id=asd.draft_id
  WHERE d.project_id=p_project_id AND d.round_id=p_round_id AND asd.actor_id=p_actor_id;
 IF binding.draft_id IS NULL THEN
  RETURN artifact_transition_before_account_strategy(p_actor_id,p_module_id,p_skill_id,p_action,p_project_id,p_round_id,p_request_id,p_payload);
 END IF;
 SELECT EXISTS(SELECT 1 FROM artifact_requests WHERE project_id=p_project_id AND request_id=p_request_id) INTO replay;
 IF replay THEN RETURN artifact_transition_before_account_strategy(p_actor_id,p_module_id,p_skill_id,p_action,p_project_id,p_round_id,p_request_id,p_payload);END IF;
 IF NOT binding.current THEN RAISE EXCEPTION 'OPC_VERSION_CONFLICT';END IF;
 SELECT * INTO a FROM opc_accounts WHERE project_id=binding.account_project_id AND actor_id=p_actor_id FOR UPDATE;
 IF EXISTS(SELECT 1 FROM artifact_requests WHERE project_id=p_project_id AND request_id=p_request_id) THEN RETURN artifact_transition_before_account_strategy(p_actor_id,p_module_id,p_skill_id,p_action,p_project_id,p_round_id,p_request_id,p_payload);END IF;
 SELECT * INTO binding FROM opc_account_strategy_drafts WHERE ownership='revision' AND draft_id=binding.draft_id AND actor_id=p_actor_id FOR UPDATE;
 IF NOT binding.current THEN RAISE EXCEPTION 'OPC_VERSION_CONFLICT';END IF;
 IF a.project_id IS NULL OR a.source_version_id IS DISTINCT FROM binding.base_source_version_id OR
  a.revision IS DISTINCT FROM binding.base_account_revision THEN RAISE EXCEPTION 'OPC_VERSION_CONFLICT';END IF;
 SELECT * INTO b FROM opc_businesses WHERE id=a.business_id AND actor_id=p_actor_id FOR NO KEY UPDATE;
 IF b.id IS NULL THEN RAISE EXCEPTION 'OPC_BUSINESS_DENIED';END IF;
 PERFORM opc_account_refresh_confirmations(p_actor_id,p_project_id,p_round_id);
 result:=artifact_transition_before_account_strategy(p_actor_id,p_module_id,p_skill_id,p_action,p_project_id,p_round_id,p_request_id,p_payload);
 IF result->>'versionId' IS NULL THEN RAISE EXCEPTION 'OPC_VERSION_CONFLICT';END IF;
 -- The older common-business wrapper selected this version temporarily in
 -- this transaction. Restore its exact prior source and revision.
 UPDATE opc_businesses SET current_source_version_id=b.current_source_version_id,revision=b.revision WHERE id=b.id;
 UPDATE opc_accounts SET source_version_id=(result->>'versionId')::uuid,revision=revision+1 WHERE project_id=a.project_id;
 UPDATE opc_account_strategy_drafts SET base_source_version_id=(result->>'versionId')::uuid,base_account_revision=a.revision+1
  WHERE draft_id=binding.draft_id;
 RETURN result;
END $function$;

CREATE OR REPLACE FUNCTION public.mentor_source_check(p_actor_id uuid, p_session_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE d opc_drafts;
BEGIN
  SELECT * INTO d FROM opc_drafts WHERE actor_id = p_actor_id AND session_id = p_session_id;
  IF d.draft_id IS NULL OR NOT coalesce(bill2_scope_allowed(p_actor_id, jsonb_build_object('kind','positioning_draft','draftId',d.draft_id)), false)
  THEN RETURN jsonb_build_object('allowed', false); END IF;
  -- The source drafts behind an account-strategy draft: turn_open refuses them if revoked since this read (same table as its own check).
  RETURN jsonb_build_object('allowed', true, 'businessContext', opc_business_context(p_actor_id, p_session_id, d.round_id),
    'sourceDrafts', (SELECT coalesce(jsonb_agg(DISTINCT sd.draft_id), '[]'::jsonb) FROM (SELECT * FROM opc_account_strategy_drafts WHERE ownership='revision') a
      JOIN artifact_versions v ON v.id IN (a.base_source_version_id, a.root_source_version_id)
      JOIN opc_drafts sd ON sd.project_id = v.project_id WHERE a.draft_id = d.draft_id));
END $function$;

CREATE OR REPLACE FUNCTION public.mentor_turn_prepare(p_actor_id uuid, p_session_id uuid, p_research boolean, p_refresh uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE a uuid := p_actor_id; s uuid := p_session_id; d opc_drafts; source jsonb;
BEGIN
  SELECT * INTO d FROM opc_drafts WHERE actor_id = a AND session_id = s;
  IF d.draft_id IS NULL THEN RETURN jsonb_build_object('source', jsonb_build_object('allowed', false)); END IF;
  -- Only a draft with a source pays for the whole chain, as turn_open requires.
  IF EXISTS (SELECT 1 FROM opc_account_strategy_drafts WHERE ownership<>'delivery' AND draft_id = d.draft_id)
    OR EXISTS (SELECT 1 FROM opc_draft_businesses db JOIN opc_businesses b ON b.id = db.business_id
      WHERE db.draft_id = d.draft_id AND b.current_source_version_id IS NOT NULL) THEN
    source := mentor_source_check(a, s);
  END IF;
  IF NOT p_research OR source->'allowed' = 'false'::jsonb THEN RETURN jsonb_build_object('source', source); END IF;
  RETURN jsonb_build_object('source', source, 'cards', research_user_cards(a, s),
    -- The user's Refresh of one account: null when it is not theirs, is used, or its answer was deleted.
    'refresh', CASE WHEN p_refresh IS NULL THEN NULL ELSE research_runtime_read(a, s, NULL, 'refresh', p_refresh) END,
    'cardDiscoveries', (SELECT coalesce(jsonb_object_agg(c.id, c.discovery_id), '{}'::jsonb) FROM research_selection_cards c
      WHERE c.actor_id = a AND c.session_id = s AND c.discovery_id IS NOT NULL), 'benchmarks', research_benchmark_rows(a, s),
    'shortfall', research_user_shortfall(a, s),
    'fetches', (SELECT coalesce(jsonb_agg(jsonb_build_object('id', f.id, 'attempt', f.attempt, 'platform', f.platform, 'account', f.account,
        'state', f.state, 'evidence', f.last_success)), '[]'::jsonb) FROM research_account_fetches f WHERE f.actor_id = a AND f.session_id = s AND f.account IS NOT NULL),
    -- What a deleted answer left of a charged or unknown fetch: no account, only its digest, so the same account is not paid for again.
    'fetchGuards', (SELECT coalesce(jsonb_agg(jsonb_build_object('id', f.id, 'platform', f.platform, 'accountKey', f.account_key, 'state', f.state)), '[]'::jsonb)
      FROM research_account_fetches f WHERE f.actor_id = a AND f.session_id = s AND f.account IS NULL),
    -- Every round of the session: a follow-up card reads a finished round's candidates, and a finished round is never run again.
    'discoveries', (SELECT coalesce(jsonb_agg(jsonb_build_object('discoveryId', x.id, 'keywords', x.keywords, 'platforms', to_jsonb(x.platforms),
        'cursor', x.cursor, 'state', x.state, 'keywordConfirmationId', x.keyword_confirmation_id)), '[]'::jsonb)
      FROM research_discoveries x WHERE x.actor_id = a AND x.session_id = s),
    -- turn_open refuses this read if a turn of the session closed after it: what is below would be stale, and could pay twice.
    'preparedAt', (SELECT coalesce(max(t.closed_at), 'epoch'::timestamptz) FROM turns t WHERE t.actor_id = a AND t.session_id = s),
    'operations', (SELECT coalesce(jsonb_agg(jsonb_build_object('id', o.id, 'identityHash', o.identity_hash, 'state', o.state, 'result', o.result)), '[]'::jsonb)
      FROM research_operations o JOIN research_plans p ON p.id = o.plan_id
      WHERE p.actor_id = a AND p.session_id = s AND o.erased_at IS NULL AND p.erased_at IS NULL
        AND p.discovery_id IN (SELECT x.id FROM research_discoveries x WHERE x.actor_id = a AND x.session_id = s AND x.state = 'running')),
    -- Receipts of a turn that ended before it could apply them (a crash): their lookups are paid, so they are reused, not resent.
    'unapplied', (SELECT coalesce(jsonb_agg(r.body::jsonb), '[]'::jsonb) FROM turns t JOIN turn_calls c ON c.turn_id = t.id AND c.call_kind = 'tool'
      JOIN turn_call_raw r ON r.turn_id = c.turn_id AND r.seq = c.seq
      WHERE t.actor_id = a AND t.session_id = s AND t.kind = 'mentor' AND t.opened_at > clock_timestamp() - interval '1 day'
        AND NOT EXISTS (SELECT 1 FROM research_plans p WHERE p.actor_id = a AND p.turn_id = t.id)));
END $function$;

CREATE OR REPLACE FUNCTION public.report_account_choices(p_actor_id uuid, p_draft_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE business uuid; bound uuid; choices jsonb; taken jsonb;
BEGIN
 PERFORM bill2_actor(p_actor_id);
 SELECT b.id INTO business FROM opc_drafts d JOIN opc_draft_businesses m USING(draft_id)
 JOIN opc_businesses b ON b.id=m.business_id AND b.actor_id=d.actor_id
 WHERE d.draft_id=p_draft_id AND d.actor_id=p_actor_id AND b.erased_at IS NULL AND b.archived_at IS NULL;
 IF business IS NULL OR opc_draft_readonly(p_actor_id,p_draft_id) THEN RETURN NULL; END IF;
 SELECT account_project_id INTO bound FROM opc_account_strategy_drafts WHERE ownership='revision' AND draft_id=p_draft_id AND actor_id=p_actor_id;
 SELECT coalesce(jsonb_agg(jsonb_build_object('projectId',a.project_id,'platform',a.platform,'name',coalesce(u.display_name,a.account_key),
  'revision',a.revision,'uiRevision',coalesce(u.revision,1)) ORDER BY a.platform,a.account_key),'[]') INTO choices
 FROM opc_accounts a JOIN artifact_projects p ON p.id=a.project_id AND p.actor_id=a.actor_id
 LEFT JOIN opc_account_ui u ON u.account_project_id=a.project_id AND u.actor_id=a.actor_id
 WHERE a.business_id=business AND a.actor_id=p_actor_id AND a.erased_at IS NULL
 AND p.content_deleted_at IS NULL AND p.erased_at IS NULL AND opc_source_allowed(p_actor_id,a.source_version_id)
 AND (bound IS NULL OR bound=a.project_id)
 AND NOT EXISTS(SELECT 1 FROM (SELECT * FROM opc_account_strategy_drafts WHERE ownership='revision') h JOIN opc_drafts d USING(draft_id)
  JOIN artifact_rounds r ON r.id=d.round_id WHERE h.account_project_id=a.project_id AND h.current
  AND h.draft_id<>p_draft_id AND r.state='draft');
 SELECT coalesce(jsonb_agg(platform),'[]') INTO taken FROM opc_accounts
 WHERE actor_id=p_actor_id AND business_id=business AND erased_at IS NULL;
 RETURN jsonb_build_object('accounts',choices,'bound',bound,'taken',taken)||
  CASE WHEN bound IS NULL AND EXISTS(SELECT FROM opc_businesses WHERE id=business AND strategy_version=1)
   THEN jsonb_build_object('positionBusinessId',business) ELSE '{}'::jsonb END;
END $function$;

CREATE OR REPLACE FUNCTION public.report_account_finalize(p_actor_id uuid, p_execution_id uuid, p_request_id uuid, p_expected_revision bigint, p_expected_body_hash text, p_report_data jsonb, p_target jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE src jsonb; doc jsonb; did uuid; pid uuid; chosen uuid; vid uuid; business uuid; receipt jsonb;
 ac opc_accounts; binding opc_account_strategy_drafts; result jsonb;
 receipt_id uuid:=md5('report-account:'||p_request_id::text)::uuid;
BEGIN
 -- Same actor and handoff fences as publish_monitor_account_add. Never upgrade a shared profile lock.
 PERFORM publish_monitor_actor(p_actor_id);
 PERFORM pg_advisory_xact_lock(hashtextextended(p_actor_id::text,107));
 PERFORM growth_position_fence(p_actor_id,NULL,(SELECT d.draft_id FROM opc_drafts d WHERE d.actor_id=p_actor_id
  AND d.session_id=(report_turn_source(p_actor_id,p_execution_id)->>'sessionId')::uuid),NULL);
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
 WHERE m.draft_id=did AND b.actor_id=p_actor_id AND b.archived_at IS NULL AND b.erased_at IS NULL FOR NO KEY UPDATE OF b FOR UPDATE OF m;
 IF business IS NULL THEN RAISE EXCEPTION 'REPORT_ACCOUNT_CONFLICT'; END IF;
 IF EXISTS(SELECT FROM opc_account_strategy_drafts x WHERE x.actor_id=p_actor_id AND x.draft_id=did AND x.ownership='unresolved') THEN RAISE EXCEPTION 'OPC_VERSION_CONFLICT'; END IF;
 IF EXISTS(SELECT FROM opc_businesses WHERE id=business AND strategy_version=1)
 THEN RAISE EXCEPTION 'REPORT_ACCOUNT_CONFLICT'; END IF;
 SELECT * INTO binding FROM opc_account_strategy_drafts WHERE ownership='revision' AND draft_id=did AND actor_id=p_actor_id;
 IF p_target->>'kind'='existing' THEN
  chosen:=(p_target->>'projectId')::uuid;
  SELECT * INTO ac FROM opc_accounts WHERE project_id=chosen AND actor_id=p_actor_id AND business_id=business AND erased_at IS NULL FOR UPDATE;
  IF ac.project_id IS NULL OR ac.revision IS DISTINCT FROM (p_target->>'revision')::bigint OR
   (binding.draft_id IS NOT NULL AND (NOT binding.current OR binding.account_project_id<>chosen)) THEN
   RAISE EXCEPTION 'REPORT_ACCOUNT_CONFLICT'; END IF;
  IF NOT EXISTS(SELECT 1 FROM jsonb_array_elements(report_account_choices(p_actor_id,did)->'accounts') x
   WHERE x->>'projectId'=chosen::text AND x->>'uiRevision'=p_target->>'uiRevision') THEN RAISE EXCEPTION 'REPORT_ACCOUNT_CONFLICT'; END IF;
  IF EXISTS(SELECT FROM opc_account_strategy_drafts x WHERE x.actor_id=p_actor_id AND x.account_project_id=chosen AND x.ownership='unresolved') THEN RAISE EXCEPTION 'OPC_VERSION_CONFLICT'; END IF;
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
  UPDATE opc_account_strategy_drafts SET current=false WHERE ownership='revision' AND account_project_id=chosen AND actor_id=p_actor_id AND current;
  UPDATE opc_accounts SET source_version_id=vid,revision=revision+1 WHERE project_id=chosen AND actor_id=p_actor_id RETURNING * INTO ac;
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
END $function$;

CREATE OR REPLACE FUNCTION public.report_revision(p_actor_id uuid, p_draft_id uuid, p_action text, p_request_id uuid DEFAULT NULL::uuid, p_revision_id uuid DEFAULT NULL::uuid, p_source_version_id uuid DEFAULT NULL::uuid, p_body text DEFAULT NULL::text, p_fields jsonb DEFAULT NULL::jsonb, p_expected_diff_hash text DEFAULT NULL::text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE d opc_drafts;p artifact_projects;r artifact_rounds;v artifact_versions;rv artifact_requests;prior artifact_requests;
 request jsonb;diff jsonb;applied jsonb;
BEGIN
 IF p_action='apply' THEN PERFORM growth_position_fence(p_actor_id,NULL,p_draft_id,NULL); END IF;
 -- 0324 archived business guard
 IF p_action NOT IN ('read','latest') THEN PERFORM opc_assert_business_writable(p_actor_id,jsonb_build_object('draftId',p_draft_id)); END IF;

 IF p_action IS NULL OR p_action NOT IN ('propose','read','latest','apply','decline') THEN RAISE EXCEPTION 'REPORT_REVISION_INVALID'; END IF;
 PERFORM bill2_actor(p_actor_id);
 PERFORM id FROM profiles WHERE id=p_actor_id FOR SHARE;
 SELECT * INTO d FROM opc_drafts WHERE draft_id=p_draft_id AND actor_id=p_actor_id;
 IF d.draft_id IS NULL THEN RAISE EXCEPTION 'REPORT_REVISION_DENIED'; END IF;
 IF EXISTS(SELECT 1 FROM artifact_projects WHERE id=d.project_id AND (erased_at IS NOT NULL OR content_deleted_at IS NOT NULL)) THEN
  RAISE EXCEPTION 'CONTENT_ERASED'; END IF;
 IF NOT bill2_scope_allowed(p_actor_id,jsonb_build_object('kind','positioning_draft','draftId',p_draft_id)) THEN
  RAISE EXCEPTION 'REPORT_REVISION_DENIED'; END IF;
 -- Account strategy drafts keep their own edit flow and lock order (0135).
 IF EXISTS(SELECT 1 FROM opc_account_strategy_drafts WHERE ownership='revision' AND draft_id=d.draft_id) THEN RAISE EXCEPTION 'REPORT_REVISION_UNSUPPORTED'; END IF;
 SELECT * INTO p FROM artifact_projects WHERE id=d.project_id AND actor_id=p_actor_id FOR UPDATE;
 IF p.id IS NULL THEN RAISE EXCEPTION 'REPORT_REVISION_DENIED'; END IF;
 IF p.erased_at IS NOT NULL OR p.content_deleted_at IS NOT NULL THEN RAISE EXCEPTION 'CONTENT_ERASED'; END IF;
 SELECT * INTO d FROM opc_drafts WHERE draft_id=p_draft_id;
 SELECT * INTO r FROM artifact_rounds WHERE id=d.round_id AND project_id=p.id;

 IF p_action='latest' THEN
  SELECT * INTO rv FROM artifact_requests WHERE project_id=p.id AND action='report_revision' AND erased_at IS NULL
   AND payload->>'sourceVersionId'=p_source_version_id::text AND payload->>'draftId'=d.draft_id::text
   ORDER BY payload->>'proposedAt' DESC LIMIT 1;
  IF rv.request_id IS NULL THEN RETURN NULL; END IF;
  IF NOT report_revision_readable(p_actor_id,p.id,rv) THEN RAISE EXCEPTION 'REPORT_SOURCE_CONFLICT'; END IF;
  RETURN report_revision_state(p.id,rv);
 END IF;

 IF p_action='propose' THEN
  request:=jsonb_build_object('draftId',d.draft_id,'sourceVersionId',p_source_version_id,'body',p_body,'fields',p_fields);
  SELECT * INTO prior FROM artifact_requests WHERE project_id=p.id AND request_id=p_request_id;
  IF FOUND THEN
   IF prior.erased_at IS NOT NULL THEN RAISE EXCEPTION 'CONTENT_ERASED'; END IF;
   IF prior.action<>'report_revision' OR prior.payload-'proposedAt'-'roundId' IS DISTINCT FROM request THEN
    RAISE EXCEPTION 'REPORT_REQUEST_CONFLICT'; END IF;
   IF NOT report_revision_readable(p_actor_id,p.id,prior) THEN RAISE EXCEPTION 'REPORT_SOURCE_CONFLICT'; END IF;
   RETURN report_revision_state(p.id,prior);
  END IF;
  IF p_request_id IS NULL THEN RAISE EXCEPTION 'REPORT_REVISION_INVALID'; END IF;
  SELECT * INTO v FROM artifact_versions WHERE round_id=r.id AND project_id=p.id AND erased_at IS NULL;
  -- Only the current formal version, finalized from a generated report, can be revised.
  IF r.state IS DISTINCT FROM 'published' OR v.id IS DISTINCT FROM p_source_version_id OR v.version IS DISTINCT FROM p.current_version
   OR NOT coalesce(v.report ? 'generatedReport',false) OR NOT content_erasure_artifact_readable(p_actor_id,v.id) THEN
   RAISE EXCEPTION 'REPORT_REVISION_STALE'; END IF;
  IF p_body IS NULL OR NOT report_body_complete(p_body,r.workflow->'reportGeneration') THEN RAISE EXCEPTION 'REPORT_NOT_COMPLETE'; END IF;
  diff:=report_revision_diff(r,p_fields);
  INSERT INTO artifact_requests(project_id,request_id,round_id,action,payload,response)
   VALUES(p.id,p_request_id,r.id,'report_revision',request||jsonb_build_object('roundId',r.id,'proposedAt',clock_timestamp()),
    jsonb_build_object('diff',diff,'diffHash',artifact_hash(diff),'bodyHash',encode(sha256(convert_to(p_body,'utf8')),'hex')));
  SELECT * INTO rv FROM artifact_requests WHERE project_id=p.id AND request_id=p_request_id;
  RETURN report_revision_state(p.id,rv);
 END IF;

 SELECT * INTO rv FROM artifact_requests WHERE project_id=p.id AND request_id=p_revision_id AND action='report_revision';
 IF rv.request_id IS NULL OR rv.payload->>'draftId' IS DISTINCT FROM d.draft_id::text THEN RAISE EXCEPTION 'REPORT_REVISION_REQUIRED'; END IF;
 IF rv.erased_at IS NOT NULL THEN RAISE EXCEPTION 'CONTENT_ERASED'; END IF;
 IF NOT report_revision_readable(p_actor_id,p.id,rv) THEN RAISE EXCEPTION 'REPORT_SOURCE_CONFLICT'; END IF;
 IF p_action='read' THEN RETURN report_revision_state(p.id,rv); END IF;

 IF p_request_id IS NULL THEN RAISE EXCEPTION 'REPORT_REVISION_INVALID'; END IF;
 request:=jsonb_build_object('revisionId',rv.request_id,'draftId',d.draft_id)
  ||CASE WHEN p_action='apply' THEN jsonb_build_object('expectedDiffHash',p_expected_diff_hash) ELSE '{}' END;
 SELECT * INTO prior FROM artifact_requests WHERE project_id=p.id AND request_id=p_request_id;
 IF FOUND THEN
  IF prior.erased_at IS NOT NULL THEN RAISE EXCEPTION 'CONTENT_ERASED'; END IF;
  IF prior.action<>'report_revision_'||p_action OR prior.payload IS DISTINCT FROM request THEN RAISE EXCEPTION 'REPORT_REQUEST_CONFLICT'; END IF;
  RETURN report_revision_state(p.id,rv);
 END IF;
 IF EXISTS(SELECT 1 FROM artifact_requests WHERE project_id=p.id AND action IN ('report_revision_apply','report_revision_decline')
  AND payload->>'revisionId'=rv.request_id::text) THEN RAISE EXCEPTION 'REPORT_REVISION_DECIDED'; END IF;

 IF p_action='decline' THEN
  -- Text only: fields, the formal version and the business's current positioning stay unchanged.
  INSERT INTO artifact_requests(project_id,request_id,round_id,action,payload,response)
   VALUES(p.id,p_request_id,rv.round_id,'report_revision_decline',request,jsonb_build_object('declinedAt',clock_timestamp()));
  RETURN report_revision_state(p.id,rv);
 END IF;

 SELECT * INTO v FROM artifact_versions WHERE round_id=r.id AND project_id=p.id AND erased_at IS NULL;
 IF r.id IS DISTINCT FROM rv.round_id OR r.state IS DISTINCT FROM 'published' OR v.version IS DISTINCT FROM p.current_version
  OR v.id::text IS DISTINCT FROM rv.payload->>'sourceVersionId' OR NOT content_erasure_artifact_readable(p_actor_id,v.id) THEN
  RAISE EXCEPTION 'REPORT_REVISION_STALE'; END IF;
 diff:=report_revision_diff(r,rv.payload->'fields');
 IF artifact_hash(diff) IS DISTINCT FROM rv.response->>'diffHash' OR p_expected_diff_hash IS DISTINCT FROM rv.response->>'diffHash' THEN
  RAISE EXCEPTION 'REPORT_REVISION_STALE'; END IF;
 IF NOT report_body_complete(rv.payload->>'body',r.workflow->'reportGeneration') THEN RAISE EXCEPTION 'REPORT_NOT_COMPLETE'; END IF;
 IF EXISTS(SELECT FROM opc_draft_businesses m JOIN opc_businesses o ON o.id=m.business_id
  WHERE m.draft_id=p_draft_id AND o.strategy_version=1)
  AND current_setting('graylum.position_review',true) IS DISTINCT FROM rv.request_id::text
 THEN RAISE EXCEPTION 'REPORT_POSITION_PREVIEW_REQUIRED'; END IF;
 applied:=report_revision_apply_core(p_actor_id,d,p,r,rv);
 INSERT INTO artifact_requests(project_id,request_id,round_id,action,payload,response)
  VALUES(p.id,p_request_id,(applied->>'roundId')::uuid,'report_revision_apply',request,applied);
 RETURN report_revision_state(p.id,rv);
END $function$;

CREATE OR REPLACE FUNCTION public.runtime_material_allowed_before_b1(p_actor_id uuid, p_material jsonb)
 RETURNS void
 LANGUAGE plpgsql
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE m runtime_scope_material;current_work jsonb;frozen_work jsonb;st jsonb;context jsonb;binding uuid;source_id uuid;draft_record opc_drafts;round_record artifact_rounds;
BEGIN
 IF p_material IS NULL OR p_material='null'::jsonb THEN RETURN;END IF;
 SELECT v.* INTO m FROM runtime_scope_material v JOIN runtime_sessions s ON s.id=v.session_id
 WHERE s.actor_id=p_actor_id AND v.session_id=(p_material->>'sessionId')::uuid AND v.revision=(p_material->>'revision')::bigint FOR SHARE OF v;
 IF m.session_id IS NULL OR m.revoked OR m.content_hash IS DISTINCT FROM p_material->>'hash' OR m.content IS DISTINCT FROM p_material->'content'
 THEN RAISE EXCEPTION 'RUNTIME_MATERIAL_UNAVAILABLE';END IF;
 -- History checks compare only material identity, never the mutable steps.
 -- Keep the pre-capture OPC identity/authorization path without computing field protection.
 SELECT * INTO draft_record FROM opc_drafts WHERE actor_id=p_actor_id AND session_id=m.session_id
  AND project_id=(SELECT project_id FROM artifact_rounds WHERE id=(m.content->>'roundId')::uuid);
 IF FOUND THEN
  IF NOT bill2_scope_allowed(p_actor_id,jsonb_build_object('kind','positioning_draft','draftId',draft_record.draft_id))
  THEN RAISE EXCEPTION 'RUNTIME_SCOPE_DENIED';END IF;
  SELECT * INTO round_record FROM artifact_rounds WHERE id=(m.content->>'roundId')::uuid;
  current_work:=jsonb_build_object('projectId',draft_record.project_id,'roundId',round_record.id,'revisionId',round_record.revision_id,'packageHash',round_record.package_hash,'source',NULL);
  context:=opc_business_context(p_actor_id,m.session_id,round_record.id);
  IF context IS NOT NULL THEN current_work:=current_work||jsonb_build_object('businessContext',context);END IF;
 ELSE
  current_work:=coalesce(runtime_work_projection_before_opc(p_actor_id,m.session_id,(m.content->>'roundId')::uuid),'null'::jsonb);
 END IF;
 frozen_work:=m.content->'work';
 -- The current projection is server-authored. A business addition must not
 -- invalidate a pre-0139 frozen request that did not inherit that source.
 IF current_work ? 'businessContext' THEN
  IF current_work->'businessContext' IS DISTINCT FROM opc_business_context(p_actor_id,m.session_id,(m.content->>'roundId')::uuid)
  THEN RAISE EXCEPTION 'RUNTIME_MATERIAL_UNAVAILABLE';END IF;
  current_work:=current_work-'businessContext';
 END IF;
 IF frozen_work ? 'businessContext' THEN
  context:=frozen_work->'businessContext';
  IF jsonb_typeof(context) IS DISTINCT FROM 'object' OR context->>'version' IS DISTINCT FROM 'opc-business-context.v1'
   OR context-ARRAY['version','businessId','name','source']<>'{}'::jsonb
   OR NOT (context ?& ARRAY['version','businessId','name','source'])
   OR (context->'name'<>'null'::jsonb AND (jsonb_typeof(context->'name') IS DISTINCT FROM 'string' OR char_length(context->>'name') NOT BETWEEN 1 AND 120))
  THEN RAISE EXCEPTION 'RUNTIME_MATERIAL_UNAVAILABLE';END IF;
  SELECT business.id INTO binding FROM opc_drafts d
   JOIN opc_draft_businesses db ON db.draft_id=d.draft_id
   JOIN opc_businesses business ON business.id=db.business_id AND business.actor_id=p_actor_id
   JOIN artifact_rounds r ON r.id=(m.content->>'roundId')::uuid AND r.project_id=d.project_id
   WHERE d.actor_id=p_actor_id AND d.session_id=m.session_id AND business.id::text=context->>'businessId';
  IF binding IS NULL THEN RAISE EXCEPTION 'RUNTIME_MATERIAL_UNAVAILABLE';END IF;
  IF context->'source'<>'null'::jsonb THEN
   IF EXISTS(SELECT 1 FROM opc_drafts d JOIN (SELECT * FROM opc_account_strategy_drafts WHERE ownership='revision') a ON a.draft_id=d.draft_id AND a.actor_id=p_actor_id
    WHERE d.session_id=m.session_id AND d.actor_id=p_actor_id) THEN RAISE EXCEPTION 'RUNTIME_MATERIAL_UNAVAILABLE';END IF;
   IF jsonb_typeof(context->'source') IS DISTINCT FROM 'object'
    OR (context->'source')-ARRAY['versionId','profile']<>'{}'::jsonb
    OR NOT (context->'source' ?& ARRAY['versionId','profile'])
   THEN RAISE EXCEPTION 'RUNTIME_MATERIAL_UNAVAILABLE';END IF;
   -- A later publication or rename must not rewrite the frozen source. Its
   -- original version must still belong to this business and remain allowed.
   SELECT v.id INTO source_id FROM artifact_versions v
    JOIN opc_drafts source_d ON source_d.project_id=v.project_id AND source_d.actor_id=p_actor_id
    JOIN bill2_drafts source_draft ON source_draft.id=source_d.draft_id AND source_draft.actor_id=p_actor_id
    JOIN artifact_projects source_project ON source_project.id=v.project_id AND source_project.actor_id=p_actor_id
    JOIN opc_draft_businesses db ON db.draft_id=source_d.draft_id AND db.business_id=binding
    WHERE v.id::text=context->'source'->>'versionId'
     AND NOT EXISTS(SELECT 1 FROM (SELECT * FROM opc_account_strategy_drafts WHERE ownership='revision') a WHERE a.draft_id=source_d.draft_id) FOR SHARE OF source_draft,source_project;
   PERFORM module.id FROM artifact_versions v JOIN artifact_projects p ON p.id=v.project_id
    JOIN artifact_rounds r ON r.id=v.round_id JOIN modules module ON module.id=p.module_id
    JOIN skills skill ON skill.id=p.skill_id JOIN skill_revisions revision ON revision.id=r.revision_id AND revision.skill_id=skill.id
    WHERE v.id=source_id FOR SHARE OF module,skill,revision;
   IF source_id IS NULL OR NOT opc_source_allowed(p_actor_id,source_id)
    OR context->'source'->'profile' IS DISTINCT FROM opc_profile(source_id)
   THEN RAISE EXCEPTION 'RUNTIME_MATERIAL_UNAVAILABLE';END IF;
  END IF;
  frozen_work:=frozen_work-'businessContext';
 END IF;
 -- Only steps may have ordinary mutable edits. Every other pre-existing
 -- package/source/round identity field retains the original exact comparison.
 IF (CASE WHEN jsonb_typeof(frozen_work)='object' THEN frozen_work-'steps' ELSE frozen_work END)
  IS DISTINCT FROM (CASE WHEN jsonb_typeof(current_work)='object' THEN current_work-'steps' ELSE current_work END)
 THEN RAISE EXCEPTION 'RUNTIME_MATERIAL_UNAVAILABLE';END IF;
 FOR st IN SELECT value FROM jsonb_each(coalesce(m.content->'work'->'steps','{}')) LOOP
  IF NOT artifact_evidence_allowed((m.content->'work'->>'projectId')::uuid,coalesce(st->'evidenceIds','[]')||coalesce(st->'provenanceIds','[]'))
  THEN RAISE EXCEPTION 'RUNTIME_MATERIAL_UNAVAILABLE';END IF;
 END LOOP;
END $function$;

CREATE OR REPLACE FUNCTION public.turn_mentor_context(p_actor_id uuid, p_session_id uuid, p_mentor jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE d opc_drafts; p artifact_projects; r artifact_rounds; spec jsonb; v_step text := p_mentor->>'stepId';
  b opc_businesses; st jsonb; step_id text; field_id text; metas jsonb; steps jsonb; suggestions jsonb := '{}';
  suggestion jsonb;
BEGIN
  SELECT * INTO d FROM opc_drafts WHERE actor_id = p_actor_id AND session_id = p_session_id;
  IF d.draft_id IS NULL THEN RAISE EXCEPTION 'TURN_MENTOR_DENIED' USING ERRCODE='42501'; END IF;
  -- The draft's own scope, narrow: revoked or tombstoned is refused here. What needs the whole source and evidence chain (an
  -- account-strategy draft, a business with a source) is mentor_source_check, which Node calls before this turn opens; a draft that needs it is refused unless it ran.
  IF NOT turn_mentor_draft_allowed(p_actor_id, d.draft_id) THEN RAISE EXCEPTION 'TURN_MENTOR_DENIED' USING ERRCODE='42501'; END IF;
  IF EXISTS (SELECT 1 FROM bill2_drafts WHERE actor_id = p_actor_id AND revoked
      AND id IN (SELECT value::uuid FROM jsonb_array_elements_text(coalesce(p_mentor->'sourceDrafts', '[]')))) THEN
    RAISE EXCEPTION 'TURN_MENTOR_DENIED' USING ERRCODE='42501';
  END IF;
  -- An archived business is read-only (as opc_assert_business_writable, without its row lock).
  SELECT x.* INTO b FROM opc_draft_businesses db JOIN opc_businesses x ON x.id = db.business_id AND x.actor_id = p_actor_id
   WHERE db.draft_id = d.draft_id;
  IF b.archived_at IS NOT NULL THEN RAISE EXCEPTION 'TURN_MENTOR_ARCHIVED' USING ERRCODE='42501'; END IF;
  IF p_mentor->'sourceChecked' IS DISTINCT FROM 'true'::jsonb AND (b.current_source_version_id IS NOT NULL
      OR EXISTS (SELECT 1 FROM opc_account_strategy_drafts WHERE ownership<>'delivery' AND draft_id = d.draft_id)) THEN
    RAISE EXCEPTION 'TURN_SOURCE_CHECK_REQUIRED' USING ERRCODE='42501';
  END IF;
  SELECT * INTO p FROM artifact_projects WHERE id = d.project_id AND actor_id = p_actor_id;
  SELECT * INTO r FROM artifact_rounds WHERE id = d.round_id AND project_id = p.id;
  IF p.id IS NULL OR r.id IS NULL OR p.erased_at IS NOT NULL OR p.content_deleted_at IS NOT NULL THEN
    RAISE EXCEPTION 'TURN_MENTOR_DENIED' USING ERRCODE='42501';
  END IF;
  -- The turn was quoted for this module's model: any other module is refused.
  IF p.module_id::text IS DISTINCT FROM p_mentor->>'moduleId' THEN RAISE EXCEPTION 'TURN_MENTOR_DENIED' USING ERRCODE='42501'; END IF;
  SELECT x INTO spec FROM jsonb_array_elements(r.workflow->'steps') x WHERE x->>'id' = v_step;
  IF r.state <> 'draft' OR spec IS NULL OR NOT (r.steps ? v_step) THEN RAISE EXCEPTION 'TURN_MENTOR_STEP_DENIED' USING ERRCODE='42501'; END IF;
  IF EXISTS (SELECT 1 FROM jsonb_array_elements_text(coalesce(spec->'dependsOn', '[]')) dep
             WHERE (r.steps->dep->>'valid')::boolean IS DISTINCT FROM true) THEN
    RAISE EXCEPTION 'TURN_MENTOR_DEPENDENCIES_UNCONFIRMED' USING ERRCODE='42501';
  END IF;
  -- The Skill revision of the round is mentor_skill_available, read through the Skill catalog cache before any model call.
  -- The work projection the mentor sees: runtime_work_projection's per-field provenance and protection, computed here without
  -- its runtime_executions/opc_turns join (V2-12 drops those): a pending suggestion is one the field still carries.
  steps := r.steps;
  FOR step_id, st IN SELECT key, value FROM jsonb_each(r.steps) LOOP
    metas := '{}';
    FOR field_id IN SELECT f->>'id' FROM jsonb_array_elements(r.workflow->'steps') s, jsonb_array_elements(s->'information') f
                    WHERE s->>'id' = step_id LOOP
      -- The organizer sees a pending suggestion's content (to keep or withdraw it, captureFrozenInformation); the mentor sees
      -- only that one exists. Kept apart from the work projection, which goes to the mentor.
      suggestion := st#>ARRAY['fieldMeta',field_id,'suggestion'];
      IF jsonb_typeof(suggestion) = 'object' AND jsonb_typeof(suggestion->'value') = 'string' AND btrim(suggestion->>'value') <> '' THEN
        suggestions := jsonb_set(suggestions, ARRAY[step_id], coalesce(suggestions->step_id, '{}') || jsonb_build_object(field_id,
          jsonb_build_object('value', suggestion->'value', 'nature', suggestion->'nature', 'basis', suggestion->'basis')));
      END IF;
      metas := metas || jsonb_build_object(field_id, jsonb_build_object(
        'source', coalesce(st#>>ARRAY['fieldMeta',field_id,'source'], 'unknown'),
        'basis', coalesce(st#>>ARRAY['fieldMeta',field_id,'basis'], 'unknown'),
        'executionId', st#>ARRAY['fieldMeta',field_id,'executionId'],
        'origin', st#>ARRAY['fieldMeta',field_id,'origin'], 'createdAt', st#>ARRAY['fieldMeta',field_id,'createdAt'],
        'hasPendingSuggestion', jsonb_typeof(st#>ARRAY['fieldMeta',field_id,'suggestion']) = 'object',
        'protected', NOT coalesce(NOT coalesce((st->>'valid')::boolean,false)
 AND coalesce(st->'information'->(field_id)->>'status','unknown') NOT IN ('confirmed','deferred') AND (
  (st->'fieldMeta'->(field_id)->>'source'='capture' AND st->'fieldMeta'->(field_id)->>'fp'=artifact_hash(st->'information'->(field_id))
   AND EXISTS(SELECT 1 FROM artifact_requests cap WHERE cap.project_id=d.project_id AND cap.round_id=r.id
    AND cap.request_id=overlay(md5('opc_capture:'||(st->'fieldMeta'->(field_id)->>'executionId')) placing 'f' from 13 for 1)::uuid
    AND cap.action='opc_capture' AND cap.payload->>'executionId'=st->'fieldMeta'->(field_id)->>'executionId'
    AND cap.response->'versions' ? (step_id)
    AND NOT EXISTS(SELECT 1 FROM artifact_requests manual WHERE manual.project_id=d.project_id AND manual.round_id=r.id
     AND manual.action='opc_information' AND manual.payload->>'stepId'=(step_id)
     AND (manual.payload->>'expectedVersion')::integer >= (cap.response->'versions'->>(step_id))::integer
     AND artifact_hash(manual.payload->'values'->(field_id)) IS DISTINCT FROM st->'fieldMeta'->(field_id)->>'fp')))
  OR (st->'fieldMeta'->(field_id)->>'source' IS NULL AND coalesce(st->'information'->(field_id)->>'value','')='' AND coalesce(st->'information'->(field_id)->>'status','unknown')='unknown'
   AND NOT EXISTS(SELECT 1 FROM artifact_requests history WHERE history.project_id=d.project_id AND history.round_id=r.id
    AND ((history.action='opc_information' AND history.payload->>'stepId'=(step_id)
      AND coalesce(history.payload->'values'->(field_id)->>'value','')<>'')
     OR (history.action='opc_capture' AND history.response->'fields'->(step_id) ? (field_id)))))
 ),false)));
    END LOOP;
    steps := jsonb_set(steps, ARRAY[step_id], st || jsonb_build_object('fieldMeta', metas));
  END LOOP;
  RETURN jsonb_build_object('draftId', d.draft_id, 'projectId', p.id, 'roundId', r.id, 'mode', d.mode, 'moduleId', p.module_id,
    'skillId', p.skill_id, 'revisionId', r.revision_id, 'packageHash', r.package_hash, 'steps', r.workflow->'steps',
    'suggestions', suggestions,
    -- Fallback B (Owner 10-20, 10-27): at least one qualified benchmark and two confirmed search rounds; turn_close keeps the counts.
    'fallbackEligible', d.research_qualified >= 1 AND d.research_rounds >= 2,
    'work', jsonb_build_object('projectId', p.id, 'roundId', r.id, 'revisionId', r.revision_id, 'packageHash', r.package_hash,
      'steps', steps, 'source', NULL) || CASE WHEN b.id IS NULL THEN '{}'::jsonb ELSE jsonb_build_object('businessContext',
      jsonb_build_object('version', 'opc-business-context.v1', 'businessId', b.id,
        'name', CASE WHEN b.name = '未命名业务' THEN NULL ELSE b.name END, 'source', NULL)) END);
END $function$;

CREATE OR REPLACE FUNCTION public.turn_mentor_source_live(p_draft_id uuid)
 RETURNS boolean
 LANGUAGE sql
 STABLE
 SET search_path TO 'public', 'pg_temp'
AS $function$
  SELECT NOT EXISTS(SELECT FROM opc_account_strategy_drafts WHERE draft_id=p_draft_id AND ownership='unresolved')
   AND NOT EXISTS (SELECT 1 FROM (SELECT * FROM opc_account_strategy_drafts WHERE ownership='revision') a
    JOIN artifact_versions v ON v.id IN (a.base_source_version_id, a.root_source_version_id)
    JOIN opc_drafts sd ON sd.project_id = v.project_id JOIN bill2_drafts b ON b.id = sd.draft_id
    WHERE a.draft_id = p_draft_id AND (b.revoked OR v.erased_at IS NOT NULL))
$function$;

CREATE OR REPLACE FUNCTION public.opc_source_allowed(a uuid, v_id uuid)
 RETURNS boolean
 LANGUAGE plpgsql
 STABLE
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE k text:=md5('opc_source_allowed|'||coalesce(a::text,'')||'|'||coalesce(v_id::text,''));hit text;result boolean;
 path text:=coalesce(current_setting('graylum.source_path',true),'');
BEGIN
 IF v_id IS NULL OR v_id::text=ANY(string_to_array(path,',')) OR length(path)>37*64 THEN RETURN false; END IF;
 hit:=runtime_check_memo_get(k);
 IF hit IS NOT NULL THEN RETURN CASE hit WHEN 'n' THEN NULL ELSE hit::boolean END; END IF;
 PERFORM set_config('graylum.source_path',path||v_id::text||',',true);
 result:=opc_source_allowed_before_memo(a,v_id);
 PERFORM set_config('graylum.source_path',path,true);
 PERFORM runtime_check_memo_put(k,coalesce(result::text,'n'));
 RETURN result;
END $function$;

CREATE OR REPLACE FUNCTION public.report_final_snapshot(a uuid, pid uuid, rid uuid, payload jsonb, snapshot jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE source jsonb;r artifact_rounds;ev uuid;eid uuid;tid bigint;l opc_result_links;
BEGIN
 SELECT * INTO r FROM artifact_rounds WHERE id=rid AND project_id=pid;
 IF payload?'positionTicket' AND r.workflow?'reportGeneration' THEN RETURN growth_position_snapshot(a,pid,rid,payload,snapshot); END IF;
 IF NOT(r.workflow ? 'reportGeneration') THEN RETURN snapshot; END IF;
 -- R14 review revision
 IF payload ? 'reviewRevisionId' THEN RETURN report_revision_snapshot(a,pid,rid,payload,snapshot); END IF;
 IF payload->>'reportExecutionId' IS NULL THEN RAISE EXCEPTION 'REPORT_EXECUTION_REQUIRED'; END IF;
 source:=report_document_source(a,(payload->>'reportExecutionId')::uuid);
 IF source->>'projectId' IS DISTINCT FROM pid::text OR source->>'roundId' IS DISTINCT FROM rid::text THEN
  RAISE EXCEPTION 'REPORT_SOURCE_CONFLICT'; END IF;
 IF source->>'candidate' IS DISTINCT FROM 'true' THEN RAISE EXCEPTION 'REPORT_NOT_COMPLETE'; END IF;
 IF source->'revision' IS DISTINCT FROM payload->'reportRevision'
  OR source->>'bodyHash' IS DISTINCT FROM payload->>'reportBodyHash' THEN RAISE EXCEPTION 'REPORT_VERSION_CONFLICT'; END IF;
 eid:=(source->>'executionId')::uuid;
 -- CORE-PATH-V2 V2-12: a report is generated on the turn path; its link names the turn.
 SELECT id INTO tid FROM turns WHERE actor_id=a AND request_id=eid AND kind='report' AND state='closed';
 IF tid IS NULL THEN l.execution_id:=eid; ELSE l.turn_actor_id:=a; l.turn_id:=tid; END IF;
 IF NOT opc_result_link_available(l) THEN RAISE EXCEPTION 'REPORT_SOURCE_CONFLICT'; END IF;
 SELECT evidence_id INTO ev FROM opc_result_links WHERE round_id=rid AND step_id='report-final'
  AND (execution_id=eid OR (turn_actor_id=a AND turn_id=tid));
 IF ev IS NULL THEN
  IF (SELECT count(*) FROM artifact_evidence WHERE project_id=pid)>=128 THEN
   RAISE EXCEPTION 'REPORT_EVIDENCE_CAPACITY'; END IF;
  ev:=gen_random_uuid();
  INSERT INTO artifact_evidence(id,project_id,kind,payload,content_hash)
   VALUES(ev,pid,'user',jsonb_strip_nulls(jsonb_build_object('executionId',eid,'turnId',tid)),source->>'bodyHash');
  INSERT INTO artifact_evidence_restrictions(evidence_id) VALUES(ev);
  INSERT INTO opc_result_links(evidence_id,execution_id,turn_actor_id,turn_id,round_id,step_id)
   VALUES(ev,l.execution_id,l.turn_actor_id,l.turn_id,rid,'report-final');
 END IF;
 RETURN snapshot||jsonb_build_object('sources',(snapshot->'sources')||jsonb_build_array(
  jsonb_build_object('id',ev,'kind','report','executionId',eid)),
  'generatedReport',jsonb_build_object('executionId',source->'executionId','evidenceId',ev,
  'revision',source->'revision','body',source->'body','bodyHash',source->'bodyHash','manuallyEdited',source->'manuallyEdited')||report_final_data(source),
  'limitations','Report text may be manually edited; downstream positioning uses the confirmed field snapshot.');
END $function$;

CREATE OR REPLACE FUNCTION public.opc_handoff_b1(p_actor_id uuid, p_draft_id uuid, p_request_id uuid, p_plan_id uuid, p_accounts jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE business uuid;result jsonb;target jsonb;ac opc_accounts;
BEGIN
 PERFORM growth_position_fence(p_actor_id,NULL,p_draft_id,NULL);
 -- 0324 archived business guard
 IF true THEN PERFORM opc_assert_business_writable(p_actor_id,jsonb_build_object('draftId',p_draft_id)); END IF;

 IF opc_draft_readonly(p_actor_id,p_draft_id) THEN RAISE EXCEPTION 'CONTENT_ERASED' USING ERRCODE='42501'; END IF; -- 0249 read-only
 PERFORM bill2_actor(p_actor_id);
 PERFORM pg_advisory_xact_lock(hashtextextended(p_actor_id::text,107));
 SELECT db.business_id INTO business FROM opc_drafts d JOIN opc_draft_businesses db ON db.draft_id=d.draft_id
  WHERE d.draft_id=p_draft_id AND d.actor_id=p_actor_id;
 IF business IS NULL THEN RAISE EXCEPTION 'OPC_BUSINESS_DENIED';END IF;
 IF jsonb_typeof(p_accounts) IS DISTINCT FROM 'array' THEN RAISE EXCEPTION 'OPC_ACCOUNTS_INVALID';END IF;
 FOR target IN SELECT value FROM jsonb_array_elements(p_accounts) LOOP
  SELECT * INTO ac FROM opc_accounts WHERE actor_id=p_actor_id AND platform=target->>'platform' AND account_key=target->>'account';
  IF ac.project_id IS NOT NULL AND ac.business_id IS NOT NULL AND ac.business_id IS DISTINCT FROM business THEN RAISE EXCEPTION 'OPC_BUSINESS_CONFLICT';END IF;
 END LOOP;
 result:=opc_handoff(p_actor_id,p_draft_id,p_request_id,p_plan_id,p_accounts);
 UPDATE opc_accounts a SET business_id=business
 WHERE a.actor_id=p_actor_id AND EXISTS(SELECT 1 FROM jsonb_array_elements(result) r WHERE (r->>'projectId')::uuid=a.project_id)
  AND a.business_id IS NULL;
 RETURN result;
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
    binding:=runtime_start(p_actor_id,wid,jsonb_build_object('scope',jsonb_build_object('kind','work_item','projectId',ac.project_id,'workItemId',wid)));
    PERFORM runtime_material(p_actor_id,(binding->>'sessionId')::uuid,'save',wid,0,opc_work_material_payload(wid));
   ELSE
    wid:=olditem.work_item_id;
    SELECT jsonb_build_object('sessionId',id) INTO binding FROM runtime_sessions WHERE actor_id=p_actor_id AND scope=jsonb_build_object('kind','work_item','projectId',ac.project_id,'workItemId',wid);
   END IF;
   result:=result||jsonb_build_array(jsonb_build_object('projectId',ac.project_id,'workItemId',wid,'sessionId',binding->>'sessionId','itemId',item->>'id'));
  END LOOP;
 END LOOP;
 INSERT INTO opc_handoffs VALUES(p_actor_id,p_request_id,d.draft_id,req,result);
 RETURN result;
END $function$;

CREATE OR REPLACE FUNCTION public.opc_account_strategy_save_checked(p_actor_id uuid, p_account_project_id uuid, p_request_id uuid, p_expected_source_version_id uuid, p_expected_pending_draft_id uuid, p_expected_registration_id text, p_edits jsonb, p_expected_step_versions jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE schema_now jsonb;result jsonb;saved_registration text;basis opc_account_strategy_request_bases;
 pending opc_drafts;round_now artifact_rounds;step_edit record;
BEGIN
 PERFORM growth_position_fence(p_actor_id,NULL,NULL,p_account_project_id);
 -- 0324 archived business guard
 IF true THEN PERFORM opc_assert_business_writable(p_actor_id,jsonb_build_object('projectId',p_account_project_id)); END IF;

 -- D7 account strategy boundary
 PERFORM 1 FROM artifact_projects WHERE id=p_account_project_id AND actor_id=p_actor_id FOR SHARE;
 IF EXISTS(SELECT 1 FROM artifact_projects WHERE id=p_account_project_id AND actor_id=p_actor_id
  AND (erased_at IS NOT NULL OR content_deleted_at IS NOT NULL))
 THEN RAISE EXCEPTION 'CONTENT_ERASED' USING ERRCODE='42501'; END IF;

 PERFORM bill2_actor(p_actor_id);
 PERFORM pg_advisory_xact_lock(hashtextextended(p_actor_id::text||p_request_id::text,125));
 -- A replay must be checked against the original payload by the existing RPC,
 -- even when a newer Skill was published after the original save.
 IF EXISTS(SELECT 1 FROM opc_library_requests WHERE actor_id=p_actor_id AND request_id=p_request_id) THEN
  result:=opc_account_strategy_save(p_actor_id,p_account_project_id,p_request_id,
   p_expected_source_version_id,p_expected_pending_draft_id,p_edits);
  SELECT * INTO basis FROM opc_account_strategy_request_bases
   WHERE actor_id=p_actor_id AND request_id=p_request_id;
  IF basis.request_id IS NULL AND p_expected_step_versions IS NOT NULL THEN
   RAISE EXCEPTION 'OPC_REQUEST_CONFLICT';
  END IF;
  IF basis.request_id IS NOT NULL AND
   (basis.registration_id IS DISTINCT FROM p_expected_registration_id OR
    basis.step_versions IS DISTINCT FROM p_expected_step_versions) THEN
   RAISE EXCEPTION 'OPC_REQUEST_CONFLICT';
  END IF;
  SELECT registration INTO saved_registration FROM opc_drafts
   WHERE draft_id=(result->>'draftId')::uuid AND actor_id=p_actor_id;
  IF p_expected_registration_id IS NOT NULL AND saved_registration IS DISTINCT FROM p_expected_registration_id THEN
   RAISE EXCEPTION 'OPC_REQUEST_CONFLICT';
  END IF;
  RETURN result;
 END IF;
 IF p_expected_registration_id IS NULL THEN RAISE EXCEPTION 'OPC_VERSION_CONFLICT';END IF;
 PERFORM pg_advisory_xact_lock(hashtextextended(p_actor_id::text||p_account_project_id::text,125));
 schema_now:=opc_account_strategy_schema(p_actor_id,p_account_project_id);
 IF schema_now->>'registrationId' IS DISTINCT FROM p_expected_registration_id THEN
  RAISE EXCEPTION 'OPC_VERSION_CONFLICT';
 END IF;
 IF p_expected_pending_draft_id IS NOT NULL THEN
  SELECT * INTO pending FROM opc_drafts WHERE draft_id=p_expected_pending_draft_id AND actor_id=p_actor_id;
  IF pending.draft_id IS NULL THEN RAISE EXCEPTION 'OPC_VERSION_CONFLICT';END IF;
  -- Positioning-page edits lock this project too. Check the exact versions the
  -- library dialog displayed while holding that same lock until save commits.
  PERFORM 1 FROM artifact_projects WHERE id=pending.project_id FOR UPDATE;
  SELECT * INTO round_now FROM artifact_rounds WHERE id=pending.round_id;
  IF round_now.state<>'draft' OR jsonb_typeof(p_expected_step_versions) IS DISTINCT FROM 'object'
   THEN RAISE EXCEPTION 'OPC_VERSION_CONFLICT';END IF;
  FOR step_edit IN SELECT x.key FROM jsonb_each(p_edits) x LOOP
   IF jsonb_typeof(p_expected_step_versions->step_edit.key) IS DISTINCT FROM 'number' OR
    (round_now.steps->step_edit.key->>'version')::integer IS DISTINCT FROM
     (p_expected_step_versions->>step_edit.key)::integer THEN
    RAISE EXCEPTION 'OPC_VERSION_CONFLICT';
   END IF;
  END LOOP;
 ELSIF p_expected_step_versions IS NOT NULL THEN
  RAISE EXCEPTION 'OPC_VERSION_CONFLICT';
 END IF;
 result:=opc_account_strategy_save(p_actor_id,p_account_project_id,p_request_id,
  p_expected_source_version_id,p_expected_pending_draft_id,p_edits);
 -- Publication does not lock this account. If it committed between the
 -- preview check and the inner begin, roll the entire save back atomically.
 SELECT registration INTO saved_registration FROM opc_drafts
  WHERE draft_id=(result->>'draftId')::uuid AND actor_id=p_actor_id;
 IF saved_registration IS DISTINCT FROM p_expected_registration_id THEN
  RAISE EXCEPTION 'OPC_VERSION_CONFLICT';
 END IF;
 INSERT INTO opc_account_strategy_request_bases(actor_id,request_id,registration_id,step_versions)
 VALUES(p_actor_id,p_request_id,p_expected_registration_id,p_expected_step_versions);
 RETURN result;
END $function$;

CREATE OR REPLACE FUNCTION public.opc_account_ui_change(p_actor_id uuid, p_request_id uuid, p_account_project_id uuid, p_expected_revision bigint, p_name text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE saved opc_library_requests;payload jsonb;state opc_account_ui;result jsonb;
BEGIN
 PERFORM growth_position_fence(p_actor_id,NULL,NULL,p_account_project_id);
 -- 0324 archived business guard
 IF true THEN PERFORM opc_assert_business_writable(p_actor_id,jsonb_build_object('projectId',p_account_project_id)); END IF;

 PERFORM bill2_actor(p_actor_id);
 IF p_request_id IS NULL OR p_account_project_id IS NULL OR p_expected_revision IS NULL OR p_expected_revision<1 OR
  char_length(trim(coalesce(p_name,''))) NOT BETWEEN 1 AND 120 THEN RAISE EXCEPTION 'OPC_LIBRARY_INVALID';END IF;
 PERFORM pg_advisory_xact_lock(hashtextextended(p_actor_id::text||p_request_id::text,116));
 payload:=jsonb_build_object('target','account_ui','accountProjectId',p_account_project_id,'expectedRevision',p_expected_revision,'name',trim(p_name));
 SELECT * INTO saved FROM opc_library_requests WHERE actor_id=p_actor_id AND request_id=p_request_id;
 IF FOUND THEN IF saved.payload<>payload THEN RAISE EXCEPTION 'OPC_REQUEST_CONFLICT';END IF;RETURN saved.result;END IF;
 PERFORM 1 FROM opc_accounts a WHERE a.project_id=p_account_project_id AND a.actor_id=p_actor_id
  AND opc_source_allowed(p_actor_id,a.source_version_id) FOR UPDATE OF a;
 IF NOT FOUND THEN RAISE EXCEPTION 'OPC_DENIED';END IF;
 SELECT * INTO state FROM opc_account_ui WHERE actor_id=p_actor_id AND account_project_id=p_account_project_id FOR UPDATE;
 IF EXISTS(SELECT FROM opc_accounts ac JOIN opc_businesses o ON o.id=ac.business_id WHERE ac.project_id=p_account_project_id AND o.strategy_version=1) THEN
  IF coalesce(state.revision,1)<>p_expected_revision THEN RAISE EXCEPTION 'OPC_VERSION_CONFLICT'; END IF;
  PERFORM growth_save_profile(p_actor_id,(SELECT business_id FROM opc_accounts WHERE project_id=p_account_project_id),
   p_account_project_id,p_request_id,jsonb_build_object('name',trim(p_name)));
  SELECT * INTO state FROM opc_account_ui WHERE actor_id=p_actor_id AND account_project_id=p_account_project_id;
 ELSIF state.account_project_id IS NOT NULL THEN
  IF state.revision<>p_expected_revision THEN RAISE EXCEPTION 'OPC_VERSION_CONFLICT';END IF;
  UPDATE opc_account_ui SET display_name=trim(p_name),revision=revision+1
   WHERE actor_id=p_actor_id AND account_project_id=p_account_project_id RETURNING * INTO state;
 ELSE
  IF p_expected_revision<>1 THEN RAISE EXCEPTION 'OPC_VERSION_CONFLICT';END IF;
  INSERT INTO opc_account_ui(actor_id,account_project_id,display_name,revision)
   VALUES(p_actor_id,p_account_project_id,trim(p_name),2) RETURNING * INTO state;
 END IF;
 result:=jsonb_build_object('revision',state.revision,'displayName',state.display_name);
 INSERT INTO opc_library_requests(actor_id,request_id,payload,result) VALUES(p_actor_id,p_request_id,payload,result);
 RETURN result;
END $function$;

CREATE OR REPLACE FUNCTION public.publish_monitor_account_add(a uuid, p_business uuid, p_platform text, p_account text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE b opc_businesses;ac opc_accounts;v artifact_versions;src artifact_projects;
 plat text:=btrim(coalesce(p_platform,''));acct text:=lower(btrim(coalesce(p_account,'')));created boolean:=false;
BEGIN
 PERFORM publish_monitor_actor(a);
 -- Same lock opc_handoff takes, so a concurrent topic adoption and this function never create the same account twice.
 PERFORM pg_advisory_xact_lock(hashtextextended(a::text,107));
 IF p_business IS NULL OR plat !~ '^[a-z0-9_-]{1,32}$' OR acct !~ '^[a-z0-9][a-z0-9._:-]{0,127}$' THEN
  RAISE EXCEPTION 'PUBLISH_MONITOR_INPUT_INVALID' USING ERRCODE='22023';
 END IF;
 SELECT * INTO b FROM opc_businesses WHERE id=p_business AND actor_id=a AND erased_at IS NULL AND archived_at IS NULL FOR SHARE;
 IF b.id IS NULL THEN RAISE EXCEPTION 'PUBLISH_MONITOR_BUSINESS_NOT_FOUND' USING ERRCODE='42501'; END IF;
 -- A replay (or a topic adoption that already made it) returns the existing account.
 SELECT * INTO ac FROM opc_accounts WHERE actor_id=a AND platform=plat AND account_key=acct AND erased_at IS NULL;
 IF ac.project_id IS NOT NULL THEN
  IF ac.business_id IS DISTINCT FROM b.id THEN RAISE EXCEPTION 'PUBLISH_MONITOR_ACCOUNT_EXISTS_ELSEWHERE' USING ERRCODE='23505'; END IF;
 ELSE
  IF b.strategy_version=1 AND current_setting('graylum.position_add',true) IS DISTINCT FROM b.id::text
   THEN RAISE EXCEPTION 'OPC_VERSION_CONFLICT'; END IF;
  IF EXISTS(SELECT 1 FROM opc_accounts WHERE actor_id=a AND business_id=b.id AND platform=plat AND erased_at IS NULL) THEN
   RAISE EXCEPTION 'PUBLISH_MONITOR_PLATFORM_HAS_ACCOUNT' USING ERRCODE='23505';
  END IF;
  -- opc_accounts.source_version_id is required: the business's current confirmed positioning.
  SELECT * INTO v FROM artifact_versions WHERE id=b.current_source_version_id;
  IF v.id IS NULL THEN RAISE EXCEPTION 'PUBLISH_MONITOR_BUSINESS_NOT_READY' USING ERRCODE='55000'; END IF;
  SELECT * INTO src FROM artifact_projects WHERE id=v.project_id;
  INSERT INTO artifact_projects(id,actor_id,module_id,skill_id,work_kind,work_title)
   VALUES(gen_random_uuid(),a,src.module_id,src.skill_id,'account',acct) RETURNING id INTO ac.project_id;
  INSERT INTO opc_accounts(project_id,actor_id,platform,account_key,source_version_id,business_id)
   VALUES(ac.project_id,a,plat,acct,v.id,b.id) RETURNING * INTO ac;
  created:=true;
 END IF;
 RETURN jsonb_build_object('accountProjectId',ac.project_id,'businessId',ac.business_id,'platform',ac.platform,
  'account',ac.account_key,'created',created);
END $function$;

CREATE OR REPLACE FUNCTION public.growth_begin(a uuid, p jsonb, p_command text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE r growth_requests;
BEGIN
 IF jsonb_typeof(p) IS DISTINCT FROM 'object' OR p->>'requestId' IS NULL OR p->>'businessId' IS NULL OR octet_length(p::text)>200000 THEN
  PERFORM growth_refuse('GROWTH_INPUT_INVALID'); END IF;
 PERFORM publish_monitor_actor(a);
 SELECT * INTO r FROM growth_requests WHERE actor_id=a AND request_id=(p->>'requestId')::uuid;
 IF r.actor_id IS NOT NULL THEN
  IF r.deleted THEN PERFORM growth_refuse('GROWTH_NOT_FOUND'); END IF;
  IF r.command<>p_command OR r.input_hash<>encode(sha256(convert_to(p::text,'utf8')),'hex') THEN
   PERFORM growth_refuse('GROWTH_REQUEST_REUSED'); END IF;
  IF r.durable THEN
   IF NOT EXISTS(SELECT FROM opc_businesses o WHERE o.id=r.business_id AND o.actor_id=a AND o.erased_at IS NULL)
    OR EXISTS(SELECT FROM artifact_versions v WHERE v.id=ANY(r.object_ids) AND NOT growth_position_source(a,r.business_id,v.id))
    THEN PERFORM growth_refuse('GROWTH_NOT_FOUND'); END IF;
   IF p_command='start_work' THEN PERFORM growth_work(a,r.business_id,(r.result->>'workItemId')::uuid); END IF;
  END IF;
  RETURN r.result;
 END IF;
 PERFORM 1 FROM opc_businesses WHERE id=(p->>'businessId')::uuid AND actor_id=a AND archived_at IS NULL FOR SHARE;
 IF NOT FOUND THEN PERFORM growth_refuse('GROWTH_NOT_FOUND'); END IF;
 RETURN NULL;
END $function$;

CREATE OR REPLACE FUNCTION public.growth_done(a uuid, p jsonb, p_command text, p_result jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
BEGIN
 DELETE FROM growth_requests WHERE actor_id=a AND NOT durable AND created_at<clock_timestamp()-interval '30 days';
 INSERT INTO growth_requests(actor_id,request_id,business_id,command,input_hash,result)
 VALUES(a,(p->>'requestId')::uuid,(p->>'businessId')::uuid,p_command,encode(sha256(convert_to(p::text,'utf8')),'hex'),p_result);
 IF p_command IN ('start_work','accept_goals') AND EXISTS(SELECT FROM opc_businesses WHERE id=(p->>'businessId')::uuid AND strategy_version=1) THEN
  UPDATE growth_requests SET durable=true,object_ids=ARRAY(
    SELECT unnest(ARRAY[l.account_project_id,l.brand_version_id,l.effective_version_id]) FROM growth_strategy_bindings l
    WHERE l.actor_id=a AND l.business_id=(p->>'businessId')::uuid AND (l.id::text=p->>'bindingId' OR EXISTS(
     SELECT FROM jsonb_array_elements(p->'goals') g WHERE g->>'bindingId'=l.id::text))
    UNION SELECT (p_result->>'workItemId')::uuid WHERE p_result?'workItemId')
  WHERE actor_id=a AND request_id=(p->>'requestId')::uuid;
 END IF;
 RETURN p_result;
END $function$;

CREATE OR REPLACE FUNCTION public.growth_accept_goals(a uuid, p jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE done jsonb; managed boolean; b uuid:=(p->>'businessId')::uuid; st jsonb:=p->'stage'; s growth_stages; today date;
 starts date:=(st->>'startsOn')::date; tz text:=st->>'timeZone'; open_week integer; g jsonb; old growth_goals; w integer[]; positioning uuid; made jsonb:='[]';
BEGIN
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
 IF starts IS NULL OR tz IS NULL OR jsonb_typeof(p->'goals') IS DISTINCT FROM 'array' OR jsonb_array_length(p->'goals') NOT BETWEEN 1 AND 4 THEN
  PERFORM growth_refuse('GROWTH_INPUT_INVALID'); END IF;
 BEGIN today:=(clock_timestamp() AT TIME ZONE tz)::date;
 EXCEPTION WHEN invalid_parameter_value THEN PERFORM growth_refuse('GROWTH_INPUT_INVALID'); END;
 SELECT * INTO s FROM growth_stages WHERE business_id=b AND number=(st->>'number')::int FOR UPDATE;
 IF coalesce(s.revision,0) IS DISTINCT FROM (st->>'expectedRevision')::int THEN PERFORM growth_refuse('GROWTH_VERSION_CONFLICT'); END IF;
 IF s.id IS NULL OR (s.starts_on,s.time_zone) IS DISTINCT FROM (starts,tz) THEN
  -- A stage is set up from today on; once its first day has come its days are fixed, because finished weeks are counted from them.
  IF s.id IS NOT NULL AND (clock_timestamp() AT TIME ZONE s.time_zone)::date>=s.starts_on THEN PERFORM growth_refuse('GROWTH_PAST_WEEK_CHANGED'); END IF;
  IF starts NOT BETWEEN today-1 AND today+60 THEN PERFORM growth_refuse('GROWTH_INPUT_INVALID'); END IF;
  IF s.id IS NULL AND (st->>'number')::int<>(SELECT coalesce(max(number),0)+1 FROM growth_stages WHERE business_id=b) THEN
   PERFORM growth_refuse('GROWTH_INPUT_INVALID'); END IF;
  IF EXISTS(SELECT 1 FROM growth_stages o WHERE o.business_id=b AND o.id IS DISTINCT FROM s.id AND
    CASE WHEN o.number<(st->>'number')::int THEN o.starts_on+28>starts ELSE starts+28>o.starts_on END)
   OR EXISTS(SELECT 1 FROM growth_plan_slots WHERE stage_id=s.id AND state<>'removed' AND planned_on NOT BETWEEN starts AND starts+27) THEN
   PERFORM growth_refuse('GROWTH_STAGE_OVERLAP'); END IF;
 END IF;
 open_week:=CASE WHEN today<starts THEN 1 ELSE LEAST(5,(today-starts)/7+1) END;
 IF open_week>4 THEN PERFORM growth_refuse('GROWTH_STAGE_ENDED'); END IF;
 IF s.id IS NULL THEN
  INSERT INTO growth_stages(actor_id,business_id,number,starts_on,time_zone) VALUES(a,b,(st->>'number')::int,starts,tz) RETURNING * INTO s;
 ELSE
  UPDATE growth_stages SET starts_on=starts,time_zone=tz,revision=revision+1,updated_at=clock_timestamp() WHERE id=s.id RETURNING * INTO s;
 END IF;
 FOR g IN SELECT * FROM jsonb_array_elements(p->'goals') LOOP
  SELECT * INTO old FROM growth_goals WHERE stage_id=s.id AND platform=g->>'platform' ORDER BY version DESC LIMIT 1;
  IF coalesce(old.version,0) IS DISTINCT FROM (g->>'expectedVersion')::int THEN PERFORM growth_refuse('GROWTH_VERSION_CONFLICT'); END IF;
  w:=ARRAY(SELECT x::integer FROM jsonb_array_elements_text(g->'weeks') WITH ORDINALITY t(x,n) ORDER BY n);
  IF cardinality(w)<>4 OR 0>ANY(w) OR (old.id IS NULL AND 0=ALL(w)) THEN PERFORM growth_refuse('GROWTH_GOAL_INVALID'); END IF;
  FOR i IN 1..open_week-1 LOOP
   IF w[i]<>coalesce(old.weeks[i],0) THEN PERFORM growth_refuse('GROWTH_PAST_WEEK_CHANGED'); END IF;
  END LOOP;
  positioning:=(g->>'positioningVersionId')::uuid;
  -- growth_begin holds this brand FOR SHARE until commit. A linked draft alone may be obsolete.
  IF positioning IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM artifact_versions v JOIN artifact_projects ap ON ap.id=v.project_id
    WHERE v.id=positioning AND ap.actor_id=a
  ) THEN PERFORM growth_refuse('GROWTH_NOT_FOUND'); END IF;
  IF positioning IS NULL OR NOT EXISTS (
    SELECT 1 FROM opc_businesses o WHERE o.id=b AND o.actor_id=a AND o.erased_at IS NULL
      AND o.current_source_version_id=positioning
  ) OR opc_source_allowed(a,positioning) IS NOT TRUE THEN
    PERFORM growth_refuse('GROWTH_POSITIONING_REQUIRED');
  END IF;
  IF managed THEN
   IF NOT EXISTS(SELECT FROM growth_strategy_bindings l WHERE l.id::text=g->>'bindingId' AND l.platform=g->>'platform'
    AND growth_position_valid(a,b,l.account_project_id,l.id))
    OR (old.id IS NOT NULL AND old.binding_id IS DISTINCT FROM (g->>'bindingId')::uuid AND g->'reconfirm' IS DISTINCT FROM 'true')
   THEN PERFORM growth_refuse('GROWTH_POSITIONING_REQUIRED'); END IF;
  ELSIF g?'bindingId' THEN PERFORM growth_refuse('GROWTH_POSITIONING_REQUIRED'); END IF;
  INSERT INTO growth_goals(actor_id,business_id,stage_id,platform,version,weeks,source,positioning_version_id,binding_id)
  VALUES(a,b,s.id,g->>'platform',coalesce(old.version,0)+1,w,g->>'source',positioning,(g->>'bindingId')::uuid) RETURNING * INTO old;
  made:=made||jsonb_build_object('id',old.id,'platform',old.platform,'version',old.version);
 END LOOP;
 RETURN growth_done(a,p,'accept_goals',jsonb_build_object('stageId',s.id,'revision',s.revision,'goals',made));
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
 PERFORM growth_position_erasure(a,projects,versions||ARRAY(
  SELECT v.id FROM artifact_versions v JOIN opc_drafts d ON d.project_id=v.project_id WHERE d.actor_id=a AND d.session_id=ANY(sessions)));
 DELETE FROM growth_account_profile_versions WHERE actor_id=a AND account_project_id=ANY(projects);
 DELETE FROM growth_strategy_bindings WHERE actor_id=a AND (account_project_id=ANY(projects)
  OR brand_version_id=ANY(versions) OR effective_version_id=ANY(versions) OR root_version_id=ANY(versions) OR base_version_id=ANY(versions));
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

DECLARE entry record; n bigint; total bigint:=(SELECT count(*) FROM growth_account_profile_versions WHERE actor_id=p_profile_id)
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
 FOREACH t IN ARRAY ARRAY['growth_tries','growth_lessons','growth_publications','growth_plan_slots','growth_goals','growth_stages',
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
 SELECT (SELECT count(*) FROM growth_account_profile_versions WHERE actor_id=a)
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

CREATE OR REPLACE FUNCTION public.growth_summary(a uuid, b uuid, p_from date DEFAULT NULL::date)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE s growth_stages; tz text; today date; since date; days jsonb; undated jsonb;
BEGIN
 IF NOT publish_monitor_actor_open(a) OR NOT EXISTS(SELECT 1 FROM opc_businesses WHERE id=b AND actor_id=a)
  THEN PERFORM growth_refuse('GROWTH_NOT_FOUND'); END IF;
 -- The stage of today; else the next one; else the last one.
 SELECT x.* INTO s FROM (SELECT g.*,(now() AT TIME ZONE g.time_zone)::date AS t FROM growth_stages g WHERE g.business_id=b) x
 ORDER BY CASE WHEN x.t BETWEEN x.starts_on AND x.starts_on+27 THEN 0 WHEN x.t<x.starts_on THEN 1 ELSE 2 END,
  CASE WHEN x.t<x.starts_on THEN x.number ELSE -x.number END LIMIT 1;
 tz:=coalesce(s.time_zone,'UTC');today:=(now() AT TIME ZONE tz)::date;
 since:=GREATEST(coalesce(p_from,LEAST(s.starts_on,date_trunc('month',today)::date),date_trunc('month',today)::date),today-400);
 WITH own AS (
  SELECT DISTINCT ON (c.platform,p.platform_post_id) c.platform,coalesce(p.post_url,p.platform_post_id) AS link,(p.posted_at AT TIME ZONE tz)::date AS on_day,
   (SELECT m.metrics->>CASE WHEN c.platform='x' THEN 'impressions' ELSE 'views' END FROM social_metric_snapshots m WHERE m.post_id=p.id
     AND m.metrics ? CASE WHEN c.platform='x' THEN 'impressions' ELSE 'views' END ORDER BY m.captured_on DESC LIMIT 1)::numeric AS value,p.source
  FROM social_connections c JOIN social_posts p ON p.connection_id=c.id
  WHERE c.business_id=b AND c.actor_id=a AND c.role='own' AND c.platform IN ('instagram','tiktok','youtube','x') AND NOT p.work_erased
   AND (p.posted_at IS NULL OR p.posted_at>=(since-1)::timestamp AT TIME ZONE 'UTC')
   -- A pretend publish of a test site is never an actual.
   AND NOT EXISTS(SELECT 1 FROM growth_publications g WHERE g.post_id=p.id AND g.simulated)
  ORDER BY c.platform,p.platform_post_id,p.source='manual',p.updated_at DESC
 ), posts AS (SELECT DISTINCT ON (platform,link) * FROM own ORDER BY platform,link,source='manual',value DESC NULLS LAST)
 SELECT (SELECT coalesce(jsonb_agg(jsonb_build_object('platform',platform,'metric',CASE WHEN platform='x' THEN 'impressions' ELSE 'views' END,'on',on_day,
    'posts',n,'unread',unread,'value',total) ORDER BY on_day,platform),'[]')
   FROM (SELECT platform,on_day,count(*) AS n,count(*) FILTER (WHERE value IS NULL) AS unread,sum(value) AS total FROM posts
    WHERE on_day>=since GROUP BY platform,on_day) d),
  (SELECT coalesce(jsonb_agg(jsonb_build_object('platform',platform,'posts',n) ORDER BY platform),'[]')
   FROM (SELECT platform,count(*) AS n FROM posts WHERE on_day IS NULL GROUP BY platform) u)
 INTO days,undated;
 RETURN jsonb_build_object('contractVersion',1,'businessId',b,'asOf',now(),'today',today,
  'stage',CASE WHEN s.id IS NOT NULL THEN jsonb_build_object('id',s.id,'number',s.number,'startsOn',s.starts_on,'timeZone',s.time_zone,
   'revision',s.revision,'planRevision',s.plan_revision) END,
  'goals',(SELECT coalesce(jsonb_agg(jsonb_build_object('id',g.id,'platform',g.platform,'version',g.version,'weeks',to_jsonb(g.weeks),'source',g.source,
    'positioningVersionId',g.positioning_version_id,'confirmedAt',g.confirmed_at) ||
     CASE WHEN g.binding_id IS NULL THEN '{}'::jsonb ELSE jsonb_build_object('bindingId',g.binding_id) END ORDER BY g.platform),'[]')
   FROM (SELECT DISTINCT ON (platform) * FROM growth_goals WHERE stage_id=s.id ORDER BY platform,version DESC) g),
  'slots',(SELECT coalesce(jsonb_agg(jsonb_build_object('id',l.id,'revision',l.revision,'platforms',to_jsonb(l.platforms),'plannedOn',l.planned_on,
    'direction',l.direction,'title',l.title,'state',l.state,'workItemId',l.work_item_id) ORDER BY l.planned_on,l.id),'[]')
   FROM growth_plan_slots l WHERE l.stage_id=s.id),
  'days',days,'daysFrom',since,'undated',undated,
  'connections',(SELECT coalesce(jsonb_agg(jsonb_build_object('id',c.id,'platform',c.platform,'status',c.status,'lastSuccessAt',c.last_success_at,
    -- The last day that was over when the account was read to its end. None while older posts are still being read page by page.
    'readThrough',CASE WHEN c.refresh_cursor IS NULL THEN (c.last_success_at AT TIME ZONE tz)::date-1 END)
    ORDER BY c.platform,c.id),'[]') FROM social_connections c WHERE c.business_id=b AND c.actor_id=a AND c.role='own' AND c.status<>'deleting'
    AND c.platform IN ('instagram','tiktok','youtube','x')),
  'publications',(SELECT coalesce(jsonb_agg(growth_publication_view(x) ORDER BY x.created_at DESC,x.id DESC),'[]')
   FROM (SELECT * FROM growth_publications g WHERE g.business_id=b ORDER BY g.created_at DESC,g.id DESC LIMIT 200) x),
  -- Sent (or perhaps sent) without numbers yet: over all publications, not only the newest ones above. "on" is null while nobody can confirm it.
  'waiting',(SELECT coalesce(jsonb_agg(jsonb_build_object('platform',platform,'on',on_day,'publications',n) ORDER BY platform,on_day),'[]')
   FROM (SELECT platform,CASE WHEN state='published' THEN (published_at AT TIME ZONE tz)::date END AS on_day,count(*) AS n FROM growth_publications
    WHERE business_id=b AND NOT simulated AND post_id IS NULL AND (state='unknown' OR (state='published' AND published_at>=since::timestamp AT TIME ZONE tz))
    GROUP BY 1,2) w),
  'tries',(SELECT coalesce(jsonb_agg(jsonb_build_object('id',t.id,'revision',t.revision,'platform',t.platform,'variable',t.variable,'change',t.change,
    'metric',t.metric,'state',t.state,'sourceDeleted',t.source_deleted,'publicationId',t.publication_id,'targetSlotId',t.target_slot_id,
    'targetWorkItemId',t.target_work_item_id,'lessonId',t.lesson_id,'outcome',t.outcome,'decidedAt',t.decided_at) ORDER BY t.decided_at DESC,t.id),'[]')
   FROM (SELECT * FROM growth_tries WHERE business_id=b ORDER BY state='accepted' DESC,decided_at DESC,id LIMIT 100) t),
  'lessons',(SELECT coalesce(jsonb_agg(jsonb_build_object('id',l.id,'revision',l.revision,'platform',l.platform,'statement',l.statement,'origin',l.origin,
    'choice',l.choice,'better',l.better,'same',l.same,'worse',l.worse,'sourceDeleted',l.source_deleted) ORDER BY l.updated_at DESC,l.id),'[]')
   FROM (SELECT * FROM growth_lessons WHERE business_id=b ORDER BY updated_at DESC,id LIMIT 200) l));
END $function$;

-- growth_summary(uuid,uuid,date,boolean)
CREATE OR REPLACE FUNCTION public.growth_summary(a uuid, b uuid, p_from date, p_engagement boolean)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE result jsonb:=growth_summary(a,b,p_from); s growth_stages;
BEGIN
 IF EXISTS(SELECT FROM opc_businesses WHERE id=b AND actor_id=a AND strategy_version=1 AND erased_at IS NULL) THEN
  result:=result||jsonb_build_object('bindings',(SELECT coalesce(jsonb_object_agg(l.platform,l.id),'{}')
   FROM growth_strategy_bindings l WHERE l.actor_id=a AND l.business_id=b AND l.current
   AND growth_position_valid(a,b,l.account_project_id,l.id)),
   'primaryPlatform',(SELECT CASE WHEN count(*)=1 THEN min(platform) END FROM
    (SELECT DISTINCT ON (account_project_id) platform,assignment FROM growth_account_profile_versions
     WHERE actor_id=a AND business_id=b ORDER BY account_project_id,seq DESC) profile WHERE assignment='primary'));
 END IF;
 IF NOT p_engagement THEN RETURN result; END IF;
 SELECT * INTO s FROM growth_stages WHERE id=(result#>>'{stage,id}')::uuid;
 IF NOT FOUND THEN RETURN result || '{"engagement":[]}'::jsonb; END IF;
 RETURN result || jsonb_build_object('engagement',(
  SELECT coalesce(jsonb_agg(jsonb_build_object('platform',g.platform,'rates',g.engagement_rates,
   'likes',x.likes,'comments',x.comments,'shares',x.shares) ORDER BY g.platform),'[]')
  FROM growth_goals g LEFT JOIN (
   SELECT platform,CASE WHEN count(likes)=count(*) THEN sum(likes) END likes,
    CASE WHEN count(comments)=count(*) THEN sum(comments) END comments,
    CASE WHEN count(shares)=count(*) THEN sum(shares) END shares
   FROM growth_post_counts(a,b,s.starts_on::timestamp AT TIME ZONE s.time_zone,(s.starts_on+28)::timestamp AT TIME ZONE s.time_zone)
   GROUP BY platform
  ) x USING(platform)
  WHERE g.id IN (SELECT (goal->>'id')::uuid FROM jsonb_array_elements(result->'goals') goal)
 ));
END $function$;

CREATE OR REPLACE FUNCTION public.growth_work_deleted()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE b uuid; r record; pubs uuid[];
BEGIN
 PERFORM growth_position_erasure(NEW.actor_id,ARRAY[NEW.id],ARRAY[]::uuid[]);
 SELECT ac.business_id INTO b FROM opc_items i JOIN opc_accounts ac ON ac.project_id=i.account_project_id WHERE i.work_item_id=NEW.id;
 IF b IS NULL THEN RETURN NULL; END IF;
 FOR r IN SELECT s.platform_post_id,s.post_url,s.provider_publish_id,c.platform FROM social_posts s JOIN social_connections c ON c.id=s.connection_id
  WHERE s.actor_id=NEW.actor_id AND (s.work_item_id=NEW.id OR s.id IN (SELECT post_id FROM growth_publications WHERE work_item_id=NEW.id)) LOOP
  PERFORM growth_erase_ref(NEW.actor_id,b,'post',r.platform,r.platform_post_id);
  PERFORM growth_erase_ref(NEW.actor_id,b,'publish',NULL,r.provider_publish_id);
  PERFORM growth_erase_ref(NEW.actor_id,b,'url',NULL,r.post_url);
 END LOOP;
 FOR r IN SELECT provider_post_id AS ref,'publish' AS kind FROM social_publish_jobs WHERE actor_id=NEW.actor_id AND work_item_id=NEW.id
  UNION SELECT e.value->>'url','url' FROM social_publish_jobs j,jsonb_each(j.results) e WHERE j.actor_id=NEW.actor_id AND j.work_item_id=NEW.id
  UNION SELECT url,'url' FROM growth_publications WHERE work_item_id=NEW.id LOOP
  PERFORM growth_erase_ref(NEW.actor_id,b,r.kind,NULL,r.ref);
 END LOOP;
 pubs:=ARRAY(SELECT id FROM growth_publications WHERE work_item_id=NEW.id ORDER BY id FOR UPDATE);
 UPDATE growth_lessons SET source_deleted=true,revision=revision+1,updated_at=clock_timestamp()
  WHERE id IN (SELECT lesson_id FROM growth_tries WHERE publication_id=ANY(pubs)) AND NOT source_deleted;
 UPDATE growth_tries SET source_deleted=true,basis='{}',revision=revision+1,updated_at=clock_timestamp() WHERE publication_id=ANY(pubs);
 -- The next step itself is gone: the change was never tried there and can be planned again.
 UPDATE growth_tries SET state='withdrawn',revision=revision+1,updated_at=clock_timestamp()
  WHERE state='accepted' AND (target_work_item_id=NEW.id OR target_slot_id IN (SELECT id FROM growth_plan_slots WHERE work_item_id=NEW.id));
 UPDATE growth_tries SET target_work_item_id=NULL WHERE target_work_item_id=NEW.id;
 UPDATE growth_plan_slots SET state='removed',work_item_id=NULL,title=NULL,revision=revision+1,updated_at=clock_timestamp() WHERE work_item_id=NEW.id;
 DELETE FROM growth_publications WHERE id=ANY(pubs);
 RETURN NULL;
END $function$;

CREATE OR REPLACE FUNCTION public.report_document(p_actor_id uuid, p_execution_id uuid, p_action text, p_request_id uuid DEFAULT NULL::uuid, p_expected_revision bigint DEFAULT NULL::bigint, p_body text DEFAULT NULL::text, p_expected_body_hash text DEFAULT NULL::text, p_report_data jsonb DEFAULT NULL::jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE source jsonb;request jsonb;prior artifact_requests;result jsonb;pid uuid;rid uuid;spec jsonb;generated text;parts jsonb;
BEGIN
 IF p_action='finalize' THEN PERFORM growth_position_fence(p_actor_id,NULL,(SELECT d.draft_id FROM opc_drafts d WHERE d.actor_id=p_actor_id
  AND d.session_id=(report_turn_source(p_actor_id,p_execution_id)->>'sessionId')::uuid),NULL); END IF;
 -- 0324 archived business guard
 -- CORE-PATH-V2 V2-12 B6: p_execution_id is the report turn's request id; its conversation names the business.
 IF p_action IS DISTINCT FROM 'read' THEN PERFORM opc_assert_business_writable(p_actor_id,
  jsonb_build_object('sessionId',report_turn_source(p_actor_id,p_execution_id)->>'sessionId')); END IF;

 IF p_action IS NULL OR p_action NOT IN ('read','save','finalize') THEN RAISE EXCEPTION 'REPORT_BODY_INVALID'; END IF;
 source:=report_document_source(p_actor_id,p_execution_id);
 pid:=(source->>'projectId')::uuid;rid:=(source->>'roundId')::uuid;
 IF p_action='read' THEN RETURN source; END IF;
 IF p_request_id IS NULL OR p_expected_revision IS NULL OR p_expected_revision<0 THEN
  RAISE EXCEPTION 'REPORT_BODY_INVALID'; END IF;
 IF p_action='save' THEN
  request:=jsonb_build_object('executionId',p_execution_id,'expectedRevision',p_expected_revision,'body',p_body);
  SELECT * INTO prior FROM artifact_requests WHERE project_id=pid AND request_id=p_request_id;
  IF FOUND THEN
   IF prior.erased_at IS NOT NULL THEN RAISE EXCEPTION 'CONTENT_ERASED'; END IF;
   IF prior.round_id IS DISTINCT FROM rid OR prior.action<>'report_edit' OR prior.payload IS DISTINCT FROM request THEN
    RAISE EXCEPTION 'REPORT_REQUEST_CONFLICT'; END IF;
   -- Return the current document, never a stale body paired with a newer revision.
   RETURN source;
  END IF;
  IF source->>'finalized'='true' OR source->>'state'<>'draft' THEN RAISE EXCEPTION 'REPORT_ALREADY_FINALIZED'; END IF;
  IF (source->>'revision')::bigint<>p_expected_revision THEN RAISE EXCEPTION 'REPORT_VERSION_CONFLICT'; END IF;
  -- The report turn of that request id (report_document_source has already proved it is the actor's).
  SELECT n->'spec',n->>'body' INTO spec,generated FROM report_turn_source(p_actor_id,p_execution_id) n;
  parts:=report_body_parts(p_body);
  IF p_body IS NULL OR btrim(parts->>'text')='' OR char_length(parts->>'text')>(spec->>'maxCharacters')::integer
   OR parts->>'block' IS DISTINCT FROM report_body_parts(generated)->>'block' THEN
   RAISE EXCEPTION 'REPORT_BODY_INVALID'; END IF;
  INSERT INTO artifact_requests(project_id,request_id,round_id,action,payload,response)
   VALUES(pid,p_request_id,rid,'report_edit',request,jsonb_build_object('revision',p_expected_revision+1));
 ELSE
  request:=jsonb_build_object('reportExecutionId',p_execution_id,'reportRevision',p_expected_revision,'reportBodyHash',p_expected_body_hash);
  SELECT * INTO prior FROM artifact_requests WHERE project_id=pid AND request_id=p_request_id;
  IF FOUND THEN
   IF prior.erased_at IS NOT NULL THEN RAISE EXCEPTION 'CONTENT_ERASED'; END IF;
   IF prior.round_id IS DISTINCT FROM rid OR prior.action<>'publish' OR prior.payload IS DISTINCT FROM request THEN
    RAISE EXCEPTION 'REPORT_REQUEST_CONFLICT'; END IF;
   RETURN source;
  END IF;
  IF source->>'finalized'='true' OR source->>'state'<>'draft' THEN RAISE EXCEPTION 'REPORT_ALREADY_FINALIZED'; END IF;
  IF source->>'candidate' IS DISTINCT FROM 'true' THEN RAISE EXCEPTION 'REPORT_NOT_COMPLETE'; END IF;
  IF (source->>'revision')::bigint<>p_expected_revision OR source->>'bodyHash' IS DISTINCT FROM p_expected_body_hash THEN
   RAISE EXCEPTION 'REPORT_VERSION_CONFLICT'; END IF;
  PERFORM set_config('graylum.report_data',coalesce(p_report_data::text,''),true);
  result:=artifact_transition(p_actor_id,(source->>'moduleId')::uuid,(source->>'skillId')::uuid,
   'publish',pid,rid,p_request_id,request);
  PERFORM set_config('graylum.report_data','',true);
 END IF;
 RETURN report_document_source(p_actor_id,p_execution_id);
END $function$;

CREATE OR REPLACE FUNCTION public.opc_adopt_topics_with_source_session(p_actor_id uuid, p_draft_id uuid, p_request_id uuid, p_expected_version bigint, p_source_version_id uuid, p_body jsonb, p_accounts jsonb, p_sources jsonb, p_source_draft_version_id uuid, p_session_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE item jsonb;original jsonb;eid uuid;ids uuid[];project uuid;result jsonb;bound jsonb:='[]';prior opc_data_events;
BEGIN
 PERFORM growth_position_fence(p_actor_id,NULL,p_draft_id,NULL);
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

CREATE OR REPLACE FUNCTION public.opc_adopt_topics_session(p_actor_id uuid, p_draft_id uuid, p_request_id uuid, p_expected_version bigint, p_source_version_id uuid, p_body jsonb, p_accounts jsonb, p_session_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE d opc_drafts;business uuid;plan jsonb;result jsonb;target jsonb;ac opc_accounts;replay boolean;
BEGIN
 PERFORM growth_position_fence(p_actor_id,NULL,p_draft_id,NULL);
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

CREATE OR REPLACE FUNCTION public.report_revision_apply_core(a uuid, d opc_drafts, p artifact_projects, r artifact_rounds, rv artifact_requests)
 RETURNS jsonb
 LANGUAGE plpgsql
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE nr uuid:=gen_random_uuid();cur artifact_rounds;step jsonb;f jsonb;k text;st jsonb;vals jsonb;body text;
 fields jsonb:=rv.payload->'fields';pass integer;result jsonb;
BEGIN
 PERFORM opc_revise(a,d.draft_id,nr,r.id);
 FOR step IN SELECT x FROM jsonb_array_elements(r.workflow->'steps') x LOOP
  k:=step->>'id';
  IF NOT EXISTS(SELECT 1 FROM jsonb_array_elements(rv.response#>'{diff,changes}') c WHERE c->>'stepId'=k) THEN CONTINUE; END IF;
  SELECT * INTO cur FROM artifact_rounds WHERE id=nr;st:=cur.steps->k;
  vals:=report_revision_values(step,st,coalesce(fields->k,'{}'));
  PERFORM opc_information(a,d.draft_id,k,gen_random_uuid(),(st->>'version')::integer,vals);
  body:=report_revision_body(step,vals);
  SELECT * INTO cur FROM artifact_rounds WHERE id=nr;st:=cur.steps->k;
  PERFORM artifact_transition(a,p.module_id,p.skill_id,'save',p.id,nr,gen_random_uuid(),
   jsonb_build_object('stepId',k,'body',body,'evidenceIds',coalesce(st->'evidenceIds','[]'),'expectedVersion',st->'version'));
  -- Record where the changed values came from (the information write marks them as the user's).
  SELECT * INTO cur FROM artifact_rounds WHERE id=nr;st:=cur.steps->k;
  FOR f IN SELECT c FROM jsonb_array_elements(rv.response#>'{diff,changes}') c WHERE c->>'stepId'=k LOOP
   st:=jsonb_set(st,ARRAY['fieldMeta',f->>'fieldId'],coalesce(st->'fieldMeta'->(f->>'fieldId'),'{}')||'{"source":"revision"}');
  END LOOP;
  UPDATE artifact_rounds SET steps=jsonb_set(steps,ARRAY[k],st) WHERE id=nr;
 END LOOP;
 -- The user confirmed the whole revision, so the steps it invalidated are confirmed with it.
 FOR pass IN 1..greatest(jsonb_array_length(r.workflow->'steps'),1) LOOP
  FOR step IN SELECT x FROM jsonb_array_elements(r.workflow->'steps') x LOOP
   k:=step->>'id';SELECT * INTO cur FROM artifact_rounds WHERE id=nr;st:=cur.steps->k;
   IF coalesce((st->>'valid')::boolean,false) OR EXISTS(SELECT 1 FROM jsonb_array_elements_text(step->'dependsOn') dep
    WHERE NOT coalesce((cur.steps->dep->>'valid')::boolean,false)) THEN CONTINUE; END IF;
   PERFORM artifact_transition(a,p.module_id,p.skill_id,'confirm',p.id,nr,gen_random_uuid(),
    jsonb_build_object('stepId',k,'expectedVersion',st->'version','expectedReviewVersion',st->'reviewVersion'));
  END LOOP;
 END LOOP;
 PERFORM set_config('graylum.report_revision',rv.request_id::text,true);
 IF current_setting('graylum.position_review',true)=rv.request_id::text THEN
  PERFORM set_config('graylum.position_round',nr::text,true);
 END IF;
 result:=artifact_transition(a,p.module_id,p.skill_id,'publish',p.id,nr,gen_random_uuid(),
  jsonb_build_object('reviewRevisionId',rv.request_id));
 PERFORM set_config('graylum.report_revision','',true);
 IF result->>'versionId' IS NULL THEN RAISE EXCEPTION 'REPORT_SOURCE_CONFLICT'; END IF;
 RETURN jsonb_build_object('roundId',nr,'versionId',result->'versionId','version',result->'version');
EXCEPTION WHEN raise_exception THEN
 -- Lower-level confirmation and evidence failures mean the source changed under the revision.
 IF SQLERRM LIKE 'REPORT\_%' OR SQLERRM='CONTENT_ERASED' THEN RAISE; END IF;
 RAISE EXCEPTION 'REPORT_SOURCE_CONFLICT';
END $function$;

CREATE OR REPLACE FUNCTION public.report_revision_state(pid uuid, rv artifact_requests)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE dec artifact_requests;v artifact_versions;draft uuid;
BEGIN
 SELECT * INTO dec FROM artifact_requests WHERE project_id=pid AND action IN ('report_revision_apply','report_revision_decline')
  AND payload->>'revisionId'=rv.request_id::text AND erased_at IS NULL;
 IF dec.action='report_revision_apply' THEN
  SELECT * INTO v FROM artifact_versions WHERE id=(dec.response->>'versionId')::uuid AND erased_at IS NULL;
 END IF;
 draft:=(rv.payload->>'draftId')::uuid;
 RETURN jsonb_build_object('revisionId',rv.request_id,'draftId',draft,'sourceVersionId',rv.payload->'sourceVersionId',
  'body',rv.payload->'body','bodyHash',rv.response->'bodyHash','diff',rv.response->'diff','diffHash',rv.response->'diffHash',
  'decision',CASE dec.action WHEN 'report_revision_apply' THEN 'applied' WHEN 'report_revision_decline' THEN 'declined' END,
  'fieldsSynced',CASE dec.action WHEN 'report_revision_apply' THEN true WHEN 'report_revision_decline' THEN false END,
  'versionId',v.id,'version',v.version,
  'next',CASE WHEN v.id IS NOT NULL THEN jsonb_build_object('kind','first_week_topics','draftId',draft,'sourceVersionId',v.id) END)||
  coalesce((SELECT jsonb_build_object('positionBusinessId',o.id) FROM opc_drafts d JOIN opc_draft_businesses m USING(draft_id)
    JOIN opc_businesses o ON o.id=m.business_id AND o.actor_id=d.actor_id WHERE d.project_id=pid AND d.draft_id=draft AND o.strategy_version=1),'{}');
END $function$;

CREATE OR REPLACE FUNCTION public.content_erasure_mark_session(a uuid, target uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE s runtime_sessions; deleted boolean; scope jsonb; ids uuid[]; refs uuid[]; local boolean; stamp timestamptz; unbound boolean;
BEGIN
 PERFORM bill2_actor(a);
 -- Same order as content_erasure_confirm (profile, then session). A short wait instead of
 -- NOWAIT lets a reply commit that holds this session for a moment finish first.
 PERFORM set_config('lock_timeout','2000',true);
 PERFORM id FROM profiles WHERE id=a FOR SHARE;
 PERFORM bill2_actor(a);
 SELECT * INTO s FROM runtime_sessions WHERE id=target AND actor_id=a FOR UPDATE;
 IF NOT FOUND THEN RAISE EXCEPTION 'CONTENT_NOT_FOUND' USING ERRCODE='42501'; END IF;
 deleted:=s.content_deleted_at IS NOT NULL OR s.erased_at IS NOT NULL;
 IF deleted THEN
  RETURN jsonb_build_object('kind','session','id',target,'status','deleted','alreadyDeleted',true,
   'preservedSavedVersions',0,'financialReviewCount',0);
 END IF;
 -- Read-only scope (no account-wide locks). The marker alone is enough only when nothing outside
 -- this conversation holds a copy: a free conversation (no work, draft or topic binding), every scoped
 -- execution in it, no saved content, work, data event, result link, captured field, library
 -- request or other conversation's frozen material referencing it. Anything else, or any doubt,
 -- runs the full cleanup now so no derived copy stays readable after this call returns.
 -- ERASE-SPEED bound first: a conversation bound to a draft or a topic workspace (the same two conditions as
 -- below) is never cleaned by the marker alone; only for it is the scope not computed here.
 unbound:=NOT EXISTS(SELECT 1 FROM opc_drafts d WHERE d.session_id=target)
  AND NOT EXISTS(SELECT 1 FROM opc_topic_workspaces t WHERE t.session_id=target);
 IF unbound THEN
  scope:=content_erasure_scope(a,'session',target);
  SELECT coalesce(array_agg(v::uuid),'{}') INTO ids FROM jsonb_array_elements_text(scope->'executions') v;
  refs:=ids||target;
 END IF;
 local:=unbound AND s.scope->>'kind'='positioning_draft' AND s.scope->>'workItemId' IS NULL
  AND NOT EXISTS(SELECT 1 FROM opc_drafts d WHERE d.session_id=target)
  AND NOT EXISTS(SELECT 1 FROM opc_topic_workspaces t WHERE t.session_id=target)
  AND NOT EXISTS(SELECT 1 FROM fusion_compares fcmp WHERE fcmp.session_id=target)
  AND jsonb_array_length(scope->'projects')=0 AND jsonb_array_length(scope->'versions')=0
  AND jsonb_array_length(scope->'contents')=0 AND jsonb_array_length(scope->'affectedSources')=0
  AND NOT EXISTS(SELECT 1 FROM opc_content_versions c WHERE c.actor_id=a AND c.execution_id=ANY(ids))
  AND NOT EXISTS(SELECT 1 FROM opc_content_versions c JOIN turns t ON t.actor_id=c.turn_actor_id AND t.id=c.turn_id WHERE t.actor_id=a AND t.session_id=target)
  AND NOT EXISTS(SELECT 1 FROM opc_data_events d WHERE d.actor_id=a AND d.execution_id=ANY(ids))
  AND NOT EXISTS(SELECT 1 FROM opc_data_events d JOIN turns t ON t.actor_id=d.turn_actor_id AND t.id=d.turn_id WHERE t.actor_id=a AND t.session_id=target)
  AND NOT EXISTS(SELECT 1 FROM opc_result_links l WHERE l.execution_id=ANY(ids))
  AND NOT EXISTS(SELECT 1 FROM opc_result_links l JOIN turns t ON t.actor_id=l.turn_actor_id AND t.id=l.turn_id WHERE t.actor_id=a AND t.session_id=target)
  AND NOT EXISTS(SELECT 1 FROM artifact_rounds r JOIN artifact_projects p ON p.id=r.project_id
   WHERE p.actor_id=a AND r.erased_at IS NULL AND content_erasure_references(r.steps,refs))
  AND NOT EXISTS(SELECT 1 FROM opc_library_requests q WHERE q.actor_id=a AND q.erased_at IS NULL
   AND (content_erasure_references(q.payload,refs) OR content_erasure_references(q.result,refs)))
  AND NOT EXISTS(SELECT 1 FROM runtime_scope_material m JOIN runtime_sessions o ON o.id=m.session_id
   WHERE o.actor_id=a AND m.session_id<>target AND m.erased_at IS NULL
    AND (content_erasure_references(m.request,refs) OR content_erasure_references(m.content,refs)));
 PERFORM growth_position_erasure(a,ARRAY[]::uuid[],ARRAY(
  SELECT v.id FROM artifact_versions v JOIN opc_drafts d ON d.project_id=v.project_id WHERE d.actor_id=a AND d.session_id=target));
 UPDATE runtime_sessions SET content_deleted_at=clock_timestamp() WHERE id=target RETURNING content_deleted_at INTO stamp;
 -- CORE-PATH-V2: the conversation's messages leave the visible history now (one indexed update, still under the session
 -- lock turn_close appends under); their text is cleared with the rest of the conversation by content_erasure_confirm.
 UPDATE session_messages SET visible=false,deleted_at=stamp WHERE session_id=target AND (visible OR deleted_at IS NULL);
 -- Off-database erasure manifest (0227): recorded at the marker's time, in the same transaction;
 -- the later cleanup's own note keeps this first time.
 PERFORM erasure_manifest_note('session',target,a,stamp);
 IF NOT local THEN
  -- Same transaction: the marked-session cleanup locks only rows in scope. If it is busy the
  -- marker rolls back with it and the caller reports the conversation as not deleted.
  RETURN content_erasure_confirm(a,'session',target,NULL)||jsonb_build_object('alreadyDeleted',false);
 END IF;
 -- Content is unreadable from here on. Money facts stay on their original runs; the
 -- background cleanup reports any financial review.
 RETURN jsonb_build_object('kind','session','id',target,'status','deleted','alreadyDeleted',false,
  'preservedSavedVersions',0,'financialReviewCount',0);
EXCEPTION WHEN lock_not_available OR deadlock_detected THEN
 RAISE EXCEPTION 'CONTENT_ERASURE_BUSY' USING ERRCODE='55P03';
END $function$;

-- Classify only after all readers and erasure paths understand ownership.
-- Do not update tombstones (the parent guard intentionally blocks those).
WITH classified AS (
 SELECT l.draft_id, CASE
 WHEN growth_strategy_origin(l.actor_id,m.business_id,l.draft_id) IS NOT NULL
  AND NOT EXISTS(SELECT FROM artifact_versions v WHERE v.id=b.current_source_version_id AND v.project_id=d.project_id)
 THEN 'revision'
 WHEN NOT EXISTS(SELECT FROM artifact_requests h WHERE h.project_id=d.project_id AND h.action='opc_account_inherit')
 AND EXISTS(SELECT FROM artifact_requests h JOIN artifact_versions v ON v.project_id=h.project_id AND v.round_id=h.round_id
   WHERE h.project_id=d.project_id AND h.action='report_account' AND h.erased_at IS NULL
    AND h.response->>'destinationId'=l.account_project_id::text)
 THEN 'delivery' ELSE 'unresolved' END AS kind
 FROM opc_account_strategy_drafts l JOIN opc_drafts d USING(draft_id)
 JOIN opc_draft_businesses m USING(draft_id)
 JOIN opc_accounts c ON c.project_id=l.account_project_id AND c.actor_id=l.actor_id AND c.business_id=m.business_id
 JOIN opc_businesses b ON b.id=m.business_id AND b.actor_id=l.actor_id
 JOIN artifact_projects ap ON ap.id=c.project_id AND ap.actor_id=c.actor_id
 WHERE d.actor_id=l.actor_id AND l.ownership='unresolved' AND ap.erased_at IS NULL AND ap.content_deleted_at IS NULL
)
UPDATE opc_account_strategy_drafts l SET ownership=x.kind,current=l.current AND x.kind<>'delivery'
 FROM classified x WHERE x.draft_id=l.draft_id AND x.kind<>'unresolved';

-- Scope and lineage. A receipt alone cannot make a private revision.
CREATE OR REPLACE FUNCTION public.growth_position_source(a uuid,b uuid,v uuid)
RETURNS boolean LANGUAGE sql STABLE SET search_path=public,pg_temp AS $$
 SELECT EXISTS(SELECT FROM artifact_versions x JOIN opc_drafts d ON d.project_id=x.project_id
  JOIN opc_draft_businesses m USING(draft_id) JOIN artifact_projects ap ON ap.id=d.project_id
  JOIN runtime_sessions s ON s.id=d.session_id AND s.actor_id=a
  WHERE x.id=v AND m.business_id=b AND d.actor_id=a AND ap.actor_id=a AND ap.erased_at IS NULL
   AND ap.content_deleted_at IS NULL AND s.content_deleted_at IS NULL AND s.erased_at IS NULL AND opc_source_allowed(a,v))
$$;

CREATE OR REPLACE FUNCTION public.growth_revision_root(a uuid,b uuid,c uuid,v uuid)
RETURNS uuid LANGUAGE plpgsql STABLE SET search_path=public,pg_temp AS $$
DECLARE x artifact_versions;d opc_drafts; seen uuid[]:='{}'; prior uuid; rid uuid; origin uuid; first_link boolean:=true;
BEGIN
 LOOP
  IF v IS NULL OR v=ANY(seen) OR NOT growth_position_source(a,b,v) THEN RETURN NULL; END IF;
  seen:=array_append(seen,v);
  SELECT * INTO x FROM artifact_versions WHERE id=v;
  SELECT * INTO d FROM opc_drafts WHERE project_id=x.project_id AND actor_id=a;
  IF NOT EXISTS(SELECT FROM opc_account_strategy_drafts WHERE draft_id=d.draft_id) THEN
   RETURN CASE WHEN NOT first_link AND NOT EXISTS(SELECT FROM artifact_requests h
    WHERE h.project_id=d.project_id AND h.action='opc_account_inherit') THEN v END;
  END IF;
  IF EXISTS(SELECT FROM opc_account_strategy_drafts WHERE draft_id=d.draft_id AND ownership='delivery') THEN
   RETURN CASE WHEN NOT first_link THEN v END;
  END IF;
  IF NOT EXISTS(SELECT FROM opc_account_strategy_drafts l WHERE l.draft_id=d.draft_id AND l.actor_id=a
   AND l.account_project_id=c AND l.ownership='revision' AND (NOT first_link OR
    (l.current AND l.base_source_version_id=v AND d.round_id=x.round_id))) THEN RETURN NULL; END IF;
  origin:=growth_strategy_origin(a,b,d.draft_id);
  IF origin IS NULL THEN RETURN NULL; END IF;
  rid:=x.round_id;
  LOOP
   EXIT WHEN EXISTS(SELECT FROM artifact_requests h WHERE h.project_id=d.project_id AND h.action='opc_account_inherit'
    AND h.round_id=rid AND h.erased_at IS NULL AND h.payload->>'sourceVersionId'=origin::text);
   SELECT z.id INTO prior FROM artifact_requests h JOIN artifact_versions z
    ON z.project_id=h.project_id AND z.round_id::text=h.payload->>'fromRoundId'
    WHERE h.project_id=d.project_id AND h.action='opc_revision' AND h.request_id=rid AND h.round_id=rid AND h.erased_at IS NULL;
   IF prior IS NULL OR prior=ANY(seen) OR NOT growth_position_source(a,b,prior) THEN RETURN NULL; END IF;
   seen:=array_append(seen,prior);
   SELECT round_id INTO rid FROM artifact_versions WHERE id=prior;
  END LOOP;
  v:=origin;first_link:=false;
 END LOOP;
END $$;

CREATE OR REPLACE FUNCTION public.growth_position_lock(a uuid,b uuid)
RETURNS void LANGUAGE plpgsql SET search_path=public,pg_temp AS $$
BEGIN
 PERFORM publish_monitor_actor(a);
 PERFORM pg_advisory_xact_lock(hashtextextended(a::text,107));
 PERFORM s.id FROM runtime_sessions s JOIN opc_drafts d ON d.session_id=s.id
  JOIN opc_draft_businesses m USING(draft_id)
  WHERE d.actor_id=a AND s.actor_id=a AND m.business_id=b ORDER BY s.id FOR UPDATE OF s;
 -- Legacy edits already hold KEY SHARE here before locking the profile and sessions.
 PERFORM 1 FROM opc_businesses WHERE id=b AND actor_id=a AND archived_at IS NULL AND erased_at IS NULL FOR NO KEY UPDATE;
 IF NOT FOUND THEN PERFORM growth_refuse('GROWTH_NOT_FOUND'); END IF;
 PERFORM project_id FROM opc_accounts WHERE business_id=b AND actor_id=a ORDER BY project_id FOR UPDATE;
 PERFORM id FROM artifact_projects WHERE actor_id=a AND (id IN (SELECT project_id FROM opc_accounts WHERE business_id=b AND actor_id=a)
  OR id IN (SELECT d.project_id FROM opc_drafts d JOIN opc_draft_businesses m USING(draft_id) WHERE d.actor_id=a AND m.business_id=b))
  ORDER BY id FOR UPDATE;
END $$;

CREATE OR REPLACE FUNCTION public.growth_position_valid(a uuid,b uuid,c uuid,bid uuid)
RETURNS boolean LANGUAGE sql STABLE SET search_path=public,pg_temp AS $$
 SELECT EXISTS(SELECT FROM growth_strategy_bindings l JOIN opc_accounts ac ON ac.project_id=l.account_project_id
  JOIN opc_businesses o ON o.id=l.business_id JOIN artifact_projects ap ON ap.id=ac.project_id
  WHERE l.id=bid AND l.actor_id=a AND l.business_id=b AND ac.project_id=c AND ac.actor_id=a AND ac.business_id=b
  AND l.current AND o.strategy_version=1 AND o.actor_id=a AND o.archived_at IS NULL AND o.erased_at IS NULL
  AND ap.actor_id=a AND ap.erased_at IS NULL AND ap.content_deleted_at IS NULL AND ac.erased_at IS NULL
  AND l.brand_version_id=o.current_source_version_id AND l.effective_version_id=ac.source_version_id
  AND (SELECT count(*) FROM opc_accounts n WHERE n.actor_id=a AND n.business_id=b AND n.platform=l.platform AND n.erased_at IS NULL)=1
  AND growth_position_source(a,b,l.brand_version_id) AND growth_position_source(a,b,l.effective_version_id)
  AND (l.mode='follow' OR growth_revision_root(a,b,c,l.effective_version_id)=l.root_version_id)
  AND NOT EXISTS(SELECT FROM opc_account_strategy_drafts q JOIN opc_drafts d USING(draft_id)
    JOIN artifact_rounds r ON r.id=d.round_id WHERE q.account_project_id=c AND r.erased_at IS NULL AND
    (q.ownership='unresolved' OR q.ownership='revision' AND q.current AND r.state='draft')))
$$;
CREATE OR REPLACE FUNCTION public.growth_position_fence(a uuid,pid uuid,did uuid,c uuid)
RETURNS void LANGUAGE plpgsql SET search_path=public,pg_temp AS $$
DECLARE b uuid;
BEGIN
 IF c IS NOT NULL THEN SELECT business_id INTO b FROM opc_accounts WHERE project_id=c AND actor_id=a AND erased_at IS NULL;
 ELSE SELECT m.business_id INTO b FROM opc_drafts d JOIN opc_draft_businesses m USING(draft_id)
  WHERE d.actor_id=a AND (d.project_id=pid OR d.draft_id=did); END IF;
 IF b IS NOT NULL AND EXISTS(SELECT FROM opc_businesses WHERE id=b AND actor_id=a AND archived_at IS NULL AND erased_at IS NULL) THEN PERFORM growth_position_lock(a,b); END IF;
END $$;

CREATE OR REPLACE FUNCTION public.growth_position_erasure(a uuid,projects uuid[],versions uuid[])
RETURNS void LANGUAGE plpgsql SET search_path=public,pg_temp AS $$
BEGIN
 UPDATE growth_account_profile_versions SET bio='',sources=sources-'bio'||
  jsonb_build_object('bio',jsonb_build_object('kind','inherited','ref',account_project_id,'at',created_at))
 WHERE actor_id=a AND sources#>>'{bio,kind}'='simulated' AND (sources#>>'{bio,ref}')::uuid=ANY(versions);
 UPDATE growth_requests SET deleted=true,business_id=NULL,command=NULL,input_hash=NULL,result=NULL,object_ids='{}',created_at=NULL
 WHERE actor_id=a AND durable AND NOT deleted AND object_ids && (projects||versions);
END $$;

CREATE OR REPLACE FUNCTION public.growth_business_tombstone()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
BEGIN
 UPDATE growth_requests SET deleted=true,business_id=NULL,command=NULL,input_hash=NULL,result=NULL,object_ids='{}',created_at=NULL
 WHERE actor_id=OLD.actor_id AND business_id=OLD.id AND durable;
 RETURN OLD;
END $$;
CREATE OR REPLACE TRIGGER growth_business_receipts BEFORE DELETE ON public.opc_businesses
 FOR EACH ROW EXECUTE FUNCTION public.growth_business_tombstone();

CREATE OR REPLACE FUNCTION public.growth_position_fields(v uuid)
RETURNS jsonb LANGUAGE sql STABLE SET search_path=public,pg_temp AS $$
 SELECT coalesce(jsonb_agg(jsonb_build_object('step',s->>'id','field',f->>'id','title',f->>'title',
  'profileKey',f->>'profileKey','required',coalesce(f->'required','false'),'schema',artifact_hash(f),
  'value',coalesce(r.steps#>>ARRAY[s->>'id','information',f->>'id','value'],''))
  ORDER BY si,fi),'[]')
 FROM artifact_versions x JOIN artifact_rounds r ON r.id=x.round_id,
 LATERAL jsonb_array_elements(r.workflow->'steps') WITH ORDINALITY ss(s,si),
 LATERAL jsonb_array_elements(s->'information') WITH ORDINALITY ff(f,fi) WHERE x.id=v
$$;

-- No extra state for unrecognised accounts. Recompute from evidence even when
-- a previous preview found a matching version number.
CREATE OR REPLACE FUNCTION public.growth_position_bio(pr growth_account_profile_versions)
RETURNS text LANGUAGE sql STABLE SET search_path=public,pg_temp AS $$
 SELECT CASE WHEN pr.sources#>>'{bio,kind}'='simulated' AND
   NOT growth_position_source(pr.actor_id,pr.business_id,(pr.sources#>>'{bio,ref}')::uuid) THEN '' ELSE coalesce(pr.bio,'') END
$$;

CREATE OR REPLACE FUNCTION public.growth_position_inventory(a uuid,b uuid)
RETURNS jsonb LANGUAGE plpgsql STABLE SET search_path=public,pg_temp AS $$
DECLARE o opc_businesses; ac opc_accounts; l growth_strategy_bindings; u opc_account_ui;
 h growth_account_profile_versions; result jsonb:='[]'; pending uuid; reason text; root uuid; kind text;
 auth social_connections; current_ok boolean; brand uuid; src uuid; readable boolean; history jsonb; goals jsonb;
BEGIN
 SELECT * INTO o FROM opc_businesses WHERE id=b AND actor_id=a AND archived_at IS NULL AND erased_at IS NULL;
 IF o.id IS NULL OR NOT publish_monitor_actor_open(a) THEN PERFORM growth_refuse('GROWTH_NOT_FOUND'); END IF;
 brand:=o.current_source_version_id;
 IF brand IS NULL OR (o.strategy_version IS NULL AND NOT growth_position_source(a,b,brand)) THEN PERFORM growth_refuse('GROWTH_POSITIONING_REQUIRED'); END IF;
 FOR ac IN SELECT x.* FROM opc_accounts x JOIN artifact_projects ap ON ap.id=x.project_id
  WHERE x.actor_id=a AND x.business_id=b AND x.erased_at IS NULL AND ap.actor_id=a AND ap.erased_at IS NULL
   AND ap.content_deleted_at IS NULL ORDER BY x.project_id LOOP
  SELECT * INTO auth FROM social_connections sc WHERE sc.actor_id=a AND sc.business_id=b AND sc.account_project_id=ac.project_id
   AND sc.platform=ac.platform AND sc.role='own' AND sc.status='connected' AND sc.consent_read AND btrim(sc.display_hint)<>''
   ORDER BY sc.created_at DESC,sc.id LIMIT 1;
  SELECT * INTO l FROM growth_strategy_bindings WHERE actor_id=a AND business_id=b AND account_project_id=ac.project_id AND current;
  SELECT * INTO u FROM opc_account_ui WHERE actor_id=a AND account_project_id=ac.project_id;
  SELECT * INTO h FROM growth_account_profile_versions WHERE actor_id=a AND business_id=b AND account_project_id=ac.project_id ORDER BY seq DESC LIMIT 1;
  SELECT d.draft_id INTO pending FROM opc_account_strategy_drafts q JOIN opc_drafts d USING(draft_id)
   JOIN artifact_rounds r ON r.id=d.round_id WHERE q.account_project_id=ac.project_id AND q.actor_id=a
    AND q.ownership='revision' AND q.current AND r.state='draft' AND r.erased_at IS NULL
    AND EXISTS(SELECT FROM artifact_projects ap WHERE ap.id=d.project_id AND ap.erased_at IS NULL AND ap.content_deleted_at IS NULL);
  src:=ac.source_version_id;
  readable:=growth_position_source(a,b,src);
  current_ok:=growth_position_valid(a,b,ac.project_id,l.id);
  root:=NULL;kind:=NULL;reason:=NULL;
  IF pending IS NOT NULL THEN reason:='draft';
  ELSIF NOT readable THEN reason:='unavailable';
  ELSIF (SELECT count(*) FROM opc_accounts x WHERE x.actor_id=a AND x.business_id=b AND x.platform=ac.platform AND x.erased_at IS NULL)<>1
   THEN reason:='multiple';
  ELSIF EXISTS(SELECT FROM opc_account_strategy_drafts q WHERE q.account_project_id=ac.project_id AND q.ownership='unresolved')
   THEN reason:='unresolved';
  ELSIF l.id IS NOT NULL THEN
   kind:=l.mode; root:=l.root_version_id;
   IF NOT current_ok THEN reason:=CASE WHEN l.effective_version_id=src AND l.brand_version_id<>brand THEN 'reconfirm' ELSE 'conflict' END; END IF;
  ELSIF src=brand THEN kind:='follow';root:=brand;
  ELSE
   root:=growth_revision_root(a,b,ac.project_id,src);
   IF root IS NOT NULL THEN kind:='independent';IF root<>brand THEN reason:='reconfirm'; END IF;
   ELSE reason:='unknown'; END IF;
  END IF;
  IF o.strategy_version IS NOT NULL AND l.id IS NULL AND reason IS NULL THEN reason:='unbound'; END IF;
  result:=result||jsonb_build_object('id',ac.project_id,'platform',ac.platform,'revision',ac.revision,
   'uiRevision',coalesce(u.revision,1),'name',coalesce(u.display_name,ac.account_key),
   'authorizedName',CASE WHEN readable THEN btrim(auth.display_hint) END,'connectionId',auth.id,
   'profileId',h.id,'profileSeq',coalesce(h.seq,0),'bio',CASE WHEN readable THEN growth_position_bio(h) ELSE '' END,'assignment',coalesce(h.assignment,'unset'),
   'directions',coalesce(to_jsonb(h.directions),'[]'),'sources',coalesce(h.sources,'{}'),
   'bindingId',l.id,'bindingSeq',coalesce(l.seq,0),'mode',kind,'active',current_ok,'reason',reason,'pendingDraftId',pending,
   'sourceId',CASE WHEN readable THEN src END,'rootId',CASE WHEN readable THEN root END,'basisId',l.brand_version_id,
   'overrides',CASE WHEN readable THEN coalesce(l.overrides,'{}') ELSE '{}' END,
   'body',CASE WHEN readable AND kind='independent' THEN (SELECT report_body_parts(v.report#>>'{generatedReport,body}')->>'text'
    FROM artifact_versions v WHERE v.id=src) END,
   'canReplace',NOT readable AND pending IS NULL AND EXISTS(
     SELECT FROM artifact_versions v JOIN opc_drafts d ON d.project_id=v.project_id JOIN opc_draft_businesses m USING(draft_id)
     JOIN runtime_sessions rs ON rs.id=d.session_id WHERE v.id=src AND m.business_id=b AND d.actor_id=a
      AND (v.erased_at IS NOT NULL OR rs.erased_at IS NOT NULL OR rs.content_deleted_at IS NOT NULL
       OR EXISTS(SELECT FROM opc_account_strategy_drafts q JOIN artifact_versions root_v ON root_v.id=q.root_source_version_id
        JOIN opc_drafts root_d ON root_d.project_id=root_v.project_id JOIN runtime_sessions root_s ON root_s.id=root_d.session_id
        WHERE q.draft_id=d.draft_id AND q.ownership='revision' AND q.account_project_id=ac.project_id
         AND (root_v.erased_at IS NOT NULL OR root_s.content_deleted_at IS NOT NULL OR root_s.erased_at IS NOT NULL)))),
   'fields',CASE WHEN readable THEN growth_position_fields(src) ELSE '[]' END,
   'profileHistory',(SELECT coalesce(jsonb_agg(jsonb_build_object('id',pr.id,'seq',pr.seq,'name',pr.display_name,
    'bio',growth_position_bio(pr),'assignment',pr.assignment,'directions',pr.directions,'sources',pr.sources,'at',pr.created_at) ORDER BY pr.seq DESC),'[]')
    FROM growth_account_profile_versions pr WHERE pr.actor_id=a AND pr.business_id=b AND pr.account_project_id=ac.project_id AND readable),
   'previousProfileId',h.previous_id,'previousBindingId',(SELECT z.id FROM growth_strategy_bindings z WHERE z.id=l.previous_id AND z.business_id=b
    AND z.account_project_id=ac.project_id AND z.actor_id=a AND z.brand_version_id=brand AND current_ok
    AND growth_position_source(a,b,z.effective_version_id)));
 END LOOP;
 SELECT coalesce(jsonb_agg(jsonb_build_object('id',v.id,'version',v.version,'draftId',d.draft_id,
   'createdAt',v.created_at,'body',report_body_parts(v.report#>>'{generatedReport,body}')->>'text','fields',growth_position_fields(v.id)) ORDER BY v.created_at DESC,v.id),'[]')
 INTO history FROM artifact_versions v JOIN opc_drafts d ON d.project_id=v.project_id JOIN opc_draft_businesses m USING(draft_id)
 WHERE d.actor_id=a AND m.business_id=b AND growth_position_source(a,b,v.id)
  AND NOT EXISTS(SELECT FROM opc_account_strategy_drafts q WHERE q.draft_id=d.draft_id AND q.ownership<>'delivery')
  AND NOT EXISTS(SELECT FROM artifact_requests h0 WHERE h0.project_id=d.project_id AND h0.action='opc_account_inherit');
 IF growth_position_source(a,b,brand) AND NOT EXISTS(SELECT FROM jsonb_array_elements(history) x WHERE x->>'id'=brand::text) THEN PERFORM growth_refuse('GROWTH_POSITIONING_REQUIRED'); END IF;
 SELECT coalesce(jsonb_agg(jsonb_build_object('id',g.id,'platform',g.platform,'version',g.version,'bindingId',g.binding_id,
  'stageId',g.stage_id,'brandId',g.positioning_version_id) ORDER BY g.stage_id,g.platform),'[]') INTO goals
 FROM (SELECT DISTINCT ON (stage_id,platform) * FROM growth_goals WHERE actor_id=a AND business_id=b ORDER BY stage_id,platform,version DESC) g;
 RETURN jsonb_build_object('businessId',b,'enabled',o.strategy_version IS NOT NULL,'revision',o.revision,
  'brandId',brand,'accounts',result,'history',history,'goals',goals,
  'brandUnavailable',NOT growth_position_source(a,b,brand),
  'fields',CASE WHEN growth_position_source(a,b,brand) THEN growth_position_fields(brand) ELSE '[]' END,
  'drafts',(SELECT coalesce(jsonb_agg(jsonb_build_object('id',d.draft_id,'roundId',r.id,'hash',artifact_hash(r.steps)) ORDER BY d.draft_id),'[]')
    FROM opc_drafts d JOIN opc_draft_businesses m USING(draft_id) JOIN artifact_rounds r ON r.id=d.round_id
    WHERE d.actor_id=a AND m.business_id=b AND r.state='draft' AND r.erased_at IS NULL
     AND EXISTS(SELECT FROM artifact_projects ap WHERE ap.id=d.project_id AND ap.erased_at IS NULL AND ap.content_deleted_at IS NULL)));
END $$;

CREATE OR REPLACE FUNCTION public.growth_bind_position(a uuid,b uuid,c uuid,kind text,changes jsonb,req uuid,why text)
RETURNS uuid LANGUAGE plpgsql SET search_path=public,pg_temp AS $$
DECLARE old growth_strategy_bindings; ac opc_accounts; brand uuid; root uuid; did uuid; base uuid; made uuid;
BEGIN
 SELECT current_source_version_id INTO brand FROM opc_businesses WHERE actor_id=a AND id=b AND strategy_version=1;
 SELECT * INTO ac FROM opc_accounts WHERE business_id=b AND project_id=c AND actor_id=a AND erased_at IS NULL FOR UPDATE;
 IF ac.project_id IS NULL OR NOT growth_position_source(a,b,brand) OR (NOT growth_position_source(a,b,ac.source_version_id) AND NOT (kind='follow' AND why='bind'))
 OR EXISTS(SELECT FROM opc_account_strategy_drafts q JOIN opc_drafts d USING(draft_id) JOIN artifact_rounds r ON r.id=d.round_id
   WHERE q.account_project_id=c AND r.erased_at IS NULL AND (q.ownership='unresolved' OR q.ownership='revision' AND q.current AND r.state='draft'))
 THEN PERFORM growth_refuse('GROWTH_POSITIONING_REQUIRED'); END IF;
 SELECT * INTO old FROM growth_strategy_bindings WHERE actor_id=a AND business_id=b AND account_project_id=c AND current;
 IF kind='follow' THEN
  UPDATE opc_account_strategy_drafts SET current=false WHERE account_project_id=c AND actor_id=a AND ownership='revision' AND current;
  UPDATE opc_accounts SET source_version_id=brand,revision=revision+1 WHERE project_id=c AND source_version_id IS DISTINCT FROM brand;
  ac.source_version_id:=brand;root:=brand;base:=brand;
 ELSE
  root:=growth_revision_root(a,b,c,ac.source_version_id);
  SELECT draft_id,coalesce(adaptation_basis_version_id,root_source_version_id) INTO did,base
   FROM opc_account_strategy_drafts WHERE actor_id=a AND account_project_id=c AND ownership='revision' AND current;
  IF root IS NULL OR did IS NULL OR (kind='adapt' AND base<>brand) THEN PERFORM growth_refuse('GROWTH_POSITIONING_REQUIRED'); END IF;
 END IF;
 UPDATE growth_strategy_bindings SET current=false WHERE id=old.id;
 INSERT INTO growth_strategy_bindings(actor_id,business_id,account_project_id,platform,seq,mode,brand_version_id,
  effective_version_id,root_version_id,base_version_id,draft_id,overrides,previous_id,origin,request_id)
 VALUES(a,b,c,ac.platform,
  (SELECT coalesce(max(seq),0)+1 FROM growth_strategy_bindings WHERE actor_id=a AND account_project_id=c),kind,brand,ac.source_version_id,root,base,did,changes,old.id,why,req) RETURNING id INTO made;
 IF NOT growth_position_valid(a,b,c,made) THEN PERFORM growth_refuse('GROWTH_POSITIONING_REQUIRED'); END IF;
 RETURN made;
END $$;

CREATE OR REPLACE FUNCTION public.growth_save_profile(a uuid,b uuid,c uuid,req uuid,patch jsonb)
RETURNS uuid LANGUAGE plpgsql SET search_path=public,pg_temp AS $$
DECLARE ac opc_accounts; u opc_account_ui; prev growth_account_profile_versions; made uuid; src jsonb;
 connection uuid; pref text; bio_text text; label text; dirs text[]; k text; stamp timestamptz:=clock_timestamp(); brand uuid; other record;
BEGIN
 SELECT * INTO ac FROM opc_accounts WHERE actor_id=a AND business_id=b AND project_id=c AND erased_at IS NULL;
 SELECT current_source_version_id INTO brand FROM opc_businesses WHERE actor_id=a AND id=b;
 SELECT * INTO prev FROM growth_account_profile_versions WHERE actor_id=a AND account_project_id=c ORDER BY seq DESC LIMIT 1;
 SELECT * INTO u FROM opc_account_ui WHERE actor_id=a AND account_project_id=c;
 IF ac.project_id IS NULL OR NOT growth_position_source(a,b,ac.source_version_id)
  OR jsonb_typeof(patch)<>'object' OR patch-ARRAY['name','bio','assignment','directions','suggest','readName']<>'{}'
  OR patch='{}' OR EXISTS(SELECT FROM jsonb_each(patch) x WHERE jsonb_typeof(x.value)<>
    CASE x.key WHEN 'directions' THEN 'array' WHEN 'suggest' THEN 'boolean' WHEN 'readName' THEN 'boolean' ELSE 'string' END)
 THEN PERFORM growth_refuse('GROWTH_INPUT_INVALID'); END IF;
 label:=btrim(coalesce(patch->>'name',u.display_name,ac.account_key));
 bio_text:=coalesce(patch->>'bio',growth_position_bio(prev));
 pref:=coalesce(patch->>'assignment',prev.assignment,'unset');
 IF patch?'readName' THEN
  SELECT sc.id,btrim(sc.display_hint) INTO connection,label FROM social_connections sc WHERE sc.actor_id=a AND sc.business_id=b
   AND sc.account_project_id=c AND sc.platform=ac.platform AND sc.role='own' AND sc.status='connected' AND sc.consent_read
   AND btrim(sc.display_hint)<>'' ORDER BY sc.created_at DESC,sc.id LIMIT 1 FOR SHARE;
  IF connection IS NULL OR patch<>'{"readName":true}' THEN PERFORM growth_refuse('GROWTH_VERSION_CONFLICT'); END IF;
 ELSIF patch->'suggest'='true' THEN
  IF patch ?|ARRAY['bio','name'] THEN PERFORM growth_refuse('GROWTH_INPUT_INVALID'); END IF;
  label:=left((SELECT name FROM opc_businesses WHERE id=b)||' · '||ac.platform,120);
  bio_text:=left(coalesce((SELECT x->>'value' FROM jsonb_array_elements(growth_position_fields(ac.source_version_id)) x
   WHERE x->>'value'<>'' LIMIT 1),label),500);
 END IF;
 dirs:=ARRAY(SELECT jsonb_array_elements_text(coalesce(patch->'directions',to_jsonb(prev.directions),'[]')));
 IF length(label) NOT BETWEEN 1 AND 120 OR length(bio_text)>500 OR pref NOT IN ('primary','secondary','unset') OR
  cardinality(dirs)>24 OR cardinality(dirs)<>(SELECT count(DISTINCT x) FROM unnest(dirs) x)
  OR (patch?'directions' AND EXISTS(SELECT FROM unnest(dirs) x WHERE NOT EXISTS(
   SELECT FROM jsonb_array_elements(growth_position_fields(brand)) f WHERE f->>'step'||'.'||(f->>'field')=x)))
 THEN PERFORM growth_refuse('GROWTH_INPUT_INVALID'); END IF;
 IF pref='primary' THEN
  FOR other IN SELECT * FROM (SELECT DISTINCT ON (account_project_id) account_project_id,assignment
    FROM growth_account_profile_versions WHERE actor_id=a AND business_id=b AND account_project_id<>c
    ORDER BY account_project_id,seq DESC) latest WHERE assignment='primary' LOOP
   PERFORM growth_save_profile(a,b,other.account_project_id,req,'{"assignment":"secondary"}');
  END LOOP;
 END IF;
 IF prev.id IS NULL THEN
  INSERT INTO growth_account_profile_versions(actor_id,business_id,account_project_id,platform,seq,display_name,bio,assignment,directions,sources,request_id)
   VALUES(a,b,c,ac.platform,1,coalesce(u.display_name,ac.account_key),'','unset','{}',
    (SELECT jsonb_object_agg(n,jsonb_build_object('kind','inherited','at',stamp,'ref',c)) FROM unnest(ARRAY['name','bio','directions','assignment']) n),req)
   RETURNING * INTO prev;
 END IF;
 src:=coalesce(prev.sources,'{}');
 FOREACH k IN ARRAY ARRAY['name','bio','assignment','directions'] LOOP
  IF patch?k OR (k='name' AND connection IS NOT NULL) OR NOT src?k OR (k IN ('name','bio') AND patch->'suggest'='true') THEN
   src:=src||jsonb_build_object(k,jsonb_build_object('at',stamp,'ref',CASE WHEN k='name' THEN coalesce(connection,req)
    WHEN k='bio' AND patch->'suggest'='true' THEN ac.source_version_id ELSE req END,'kind',CASE
    WHEN k='name' AND connection IS NOT NULL THEN 'authorized'
    WHEN k IN ('name','bio') AND patch->'suggest'='true' THEN 'simulated'
    WHEN patch?k THEN 'manual' ELSE 'inherited' END));
  END IF;
 END LOOP;
 INSERT INTO opc_account_ui(actor_id,account_project_id,display_name,revision) VALUES(a,c,label,coalesce(u.revision,1)+1)
  ON CONFLICT(actor_id,account_project_id) DO UPDATE SET display_name=excluded.display_name,revision=excluded.revision;
 INSERT INTO growth_account_profile_versions(actor_id,business_id,account_project_id,platform,seq,previous_id,display_name,
  bio,assignment,directions,sources,request_id) VALUES(a,b,c,ac.platform,coalesce(prev.seq,0)+1,prev.id,label,bio_text,pref,dirs,src,req)
 RETURNING id INTO made;
 RETURN made;
END $$;

-- One projection for preview and publication. Missing keys inherit. An empty
-- string explicitly clears an optional field. Stable IDs and schema pins are
-- checked on every rebase, including a brand restored from history.
CREATE OR REPLACE FUNCTION public.growth_project_position(v uuid,patch jsonb,base jsonb DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql STABLE SET search_path=public,pg_temp AS $$
DECLARE r artifact_rounds; doc jsonb; data jsonb; fields jsonb; states jsonb; f jsonb; x jsonb;
 key text; sid text; fid text; pk text; txt text; before_text text; body text; block text;
 -- Profile keys label approved answers. Composite report values cannot be replaced by an answer string.
 links jsonb:='{"profile_kit":["accountKit"],"cadence":["content"],"offer":["funnel","upgrades","income"],
  "difference":["positioning"],"feasibility":["goal"],"resources":["situation"],"assets":["situation"],
  "track":["positioning"],"platform_choice":["platforms"],"benchmark_findings":["benchmarks"],
  "first_month":["plan30","routine","thisWeek"],"roles":["platforms"],"reference":["benchmarks"],
  "time":["situation"],"product":["funnel"],"formats":["content"],"pillars":["content"],"style":["content"]}';
 review_needed boolean:=false;
 changed text[]:='{}'; edited text[]:='{}'; mapped text[]:='{}'; touched text[]:='{}'; heading text;
 -- The same chapter keys as REPORT_DATA_CHAPTER. Only the edited section needs review.
 chapters jsonb:='{"summary":"一句话结论", "thisWeek":"一句话结论", "situation":"现状盘点", "goal":"目标和可行性", "audience":"受众", "platforms":"平台选择", "benchmarks":"对标账号分析", "positioning":"账号定位", "accountKit":"账号三件套", "content":"内容规划", "topics":"内容规划", "roadmap":"运营手册", "plan30":"运营手册", "routine":"运营手册", "adjustments":"运营手册", "redLines":"运营手册", "funnel":"变现路径", "upgrades":"变现路径", "income":"变现路径", "compliance":"合规提醒", "assumptions":"待验证的假设"}'; step jsonb; merged jsonb; line text; check_data jsonb:='{}';
BEGIN
 SELECT ar.* INTO r FROM artifact_versions av JOIN artifact_rounds ar ON ar.id=av.round_id WHERE av.id=v;
 SELECT report->'generatedReport' INTO doc FROM artifact_versions WHERE id=v;
 IF r.id IS NULL OR r.state<>'published' OR jsonb_typeof(patch) IS DISTINCT FROM 'object' OR
  patch-ARRAY['fields','paragraphs']<>'{}' OR jsonb_typeof(coalesce(patch->'fields','[]'))<>'array'
  OR jsonb_typeof(coalesce(patch->'paragraphs','[]'))<>'array' OR octet_length(patch::text)>40000
  OR jsonb_array_length(coalesce(patch->'fields','[]'))>64 OR jsonb_array_length(coalesce(patch->'paragraphs','[]'))>16
  OR (r.workflow?'reportGeneration' AND doc->>'body' IS NULL) THEN PERFORM growth_refuse('GROWTH_INPUT_INVALID'); END IF;
 fields:=growth_position_fields(v); states:=r.steps; data:=opc_strategy_data(v);
 IF base IS NOT NULL THEN
  fields:=base->'fields'; states:=base->'steps';doc:=base->'report';data:=doc->'data';
 END IF;
 body:=report_body_parts(doc->>'body')->>'text';
 FOR x IN SELECT * FROM jsonb_array_elements(patch->'fields') LOOP
  sid:=x->>'step';fid:=x->>'field';key:=sid||'.'||fid;txt:=x->>'value';
  SELECT j INTO f FROM jsonb_array_elements(fields) j WHERE j->>'step'=sid AND j->>'field'=fid;
  IF f IS NULL OR f->>'schema' IS DISTINCT FROM x->>'schema' OR key=ANY(changed) OR
   x-ARRAY['step','field','schema','value']<>'{}' OR jsonb_typeof(x->'value') IS DISTINCT FROM 'string'
   OR length(txt)>400 OR (btrim(txt)='' AND f->'required'='true') THEN PERFORM growth_refuse('GROWTH_POSITIONING_REQUIRED'); END IF;
  changed:=array_append(changed,key);
  states:=jsonb_set(states,ARRAY[sid,'information',fid],jsonb_build_object('status',CASE WHEN btrim(txt)='' THEN 'unknown' ELSE 'confirmed' END,
   'value',txt,'nature','decision'));
  states:=jsonb_set(states,ARRAY[sid,'fieldMeta'],coalesce(states#>ARRAY[sid,'fieldMeta'],'{}')||
    jsonb_build_object(fid,jsonb_build_object('source','user','basis','user_statement','fp',artifact_hash(x))));
  pk:=f->>'profileKey';
  IF txt IS DISTINCT FROM f->>'value' THEN
   IF links?pk THEN
    touched:=touched||ARRAY(SELECT jsonb_array_elements_text(links->pk));
   ELSIF chapters?pk OR data->'data'?pk THEN
    touched:=array_append(touched,pk);
   ELSE
    -- Unknown keys need explicit review, without invalidating unrelated plan data.
    review_needed:=true;
   END IF;
  END IF;
  IF pk IS NOT NULL AND jsonb_typeof(data#>ARRAY['data',pk])='string' AND data#>>ARRAY['data',pk]=f->>'value'
     AND length(btrim(txt)) BETWEEN 1 AND 120 THEN
   data:=jsonb_set(data,ARRAY['data',pk],to_jsonb(txt));mapped:=array_append(mapped,pk);
  END IF;
 END LOOP;
 FOR step IN SELECT * FROM jsonb_array_elements(r.workflow->'steps') LOOP
  sid:=step->>'id';
  IF states#>ARRAY[sid,'information'] IS DISTINCT FROM r.steps#>ARRAY[sid,'information'] THEN
   SELECT string_agg((field->>'title')||E'\n'||coalesce(states#>>ARRAY[sid,'information',field->>'id','value'],''),E'\n\n' ORDER BY n)
   INTO txt FROM jsonb_array_elements(step->'information') WITH ORDINALITY ff(field,n);
   IF artifact_text_length(txt) NOT BETWEEN (step->>'minLength')::int AND (step->>'maxLength')::int THEN
    PERFORM growth_refuse('GROWTH_INPUT_INVALID'); END IF;
   states:=jsonb_set(states,ARRAY[sid,'body'],to_jsonb(txt));
  END IF;
 END LOOP;
 FOR x IN SELECT * FROM jsonb_array_elements(patch->'paragraphs') LOOP
  before_text:=x->>'before';txt:=x->>'after';
  IF body IS NULL OR x-ARRAY['before','after']<>'{}' OR jsonb_typeof(x->'before') IS DISTINCT FROM 'string'
   OR jsonb_typeof(x->'after') IS DISTINCT FROM 'string' OR btrim(before_text)='' OR btrim(txt)=''
   OR length(txt)>4000 OR txt LIKE '%```graylum-report-data%' OR before_text LIKE '## %'
   OR (SELECT count(*) FROM unnest(string_to_array(body,E'\n')) t WHERE t=before_text)<>1
   OR txt LIKE E'%\n%' THEN PERFORM growth_refuse('GROWTH_POSITIONING_REQUIRED'); END IF;
  IF before_text<>txt THEN
   SELECT l INTO heading FROM unnest(string_to_array(body,E'\n')) WITH ORDINALITY t(l,n)
    WHERE n<array_position(string_to_array(body,E'\n'),before_text) AND l LIKE '## %' ORDER BY n DESC LIMIT 1;
   touched:=touched||ARRAY(SELECT k FROM jsonb_object_keys(data->'data') k WHERE
    position((chapters->>k) IN heading)>0 OR (k='goal' AND heading ~ '你真正想要的结果|这条路能不能走通')
    OR (length(data#>>ARRAY['data',k])>1 AND position((data#>>ARRAY['data',k]) IN before_text)>0));
  END IF;
  body:=array_to_string(array_replace(string_to_array(body,E'\n'),before_text,txt),E'\n');
 END LOOP;
 IF doc IS NOT NULL AND patch<>'{}' AND (cardinality(changed)>0 OR jsonb_array_length(patch->'paragraphs')>0) THEN
  IF data IS NOT NULL THEN
   edited:=ARRAY(SELECT DISTINCT k FROM (SELECT jsonb_array_elements_text(data->'textEdited') k
    UNION ALL (SELECT key_name FROM unnest(touched) key_name WHERE data->'data'?key_name EXCEPT SELECT unnest(mapped))) q ORDER BY k);
   data:=jsonb_set(data,'{textEdited}',to_jsonb(edited));
   SELECT E'```graylum-report-data\n'||string_agg(jsonb_build_object('v',1,'field',j.key,'value',j.value)::text,E'\n' ORDER BY j.key)||E'\n```'
    INTO block FROM jsonb_each(data->'data') j;
   IF block IS NOT NULL THEN
    body:=body||E'\n\n'||block;
    IF report_body_parts(body)->>'block' IS DISTINCT FROM block THEN PERFORM growth_refuse('GROWTH_INPUT_INVALID'); END IF;
    FOREACH line IN ARRAY string_to_array(block,E'\n') LOOP
     IF left(line,1)='{' THEN check_data:=check_data||jsonb_build_object(line::jsonb->>'field',line::jsonb->'value'); END IF;
    END LOOP;
    IF check_data IS DISTINCT FROM data->'data' THEN PERFORM growth_refuse('GROWTH_INPUT_INVALID'); END IF;
   END IF;
   doc:=jsonb_set(doc,'{data}',data);
  ELSIF report_body_parts(doc->>'body')->>'block' IS NOT NULL THEN
   PERFORM growth_refuse('GROWTH_POSITIONING_REQUIRED');
  END IF;
  IF char_length(body)>(r.workflow#>>'{reportGeneration,maxCharacters}')::int THEN PERFORM growth_refuse('GROWTH_INPUT_INVALID'); END IF;
  doc:=doc||jsonb_build_object('body',body,'bodyHash',encode(sha256(convert_to(body,'utf8')),'hex'),'manuallyEdited',true);
 END IF;
 SELECT coalesce(jsonb_agg(j||jsonb_build_object('value',coalesce(states#>>ARRAY[j->>'step','information',j->>'field','value'],'')) ORDER BY n),'[]')
  INTO merged FROM jsonb_array_elements(fields) WITH ORDINALITY fs(j,n);
 RETURN jsonb_build_object('needsReview',review_needed,'fields',merged,'steps',states,'report',doc);
END $$;

-- The ticket never crosses the RPC boundary. It is persisted as hashes and
-- identities, consumed in this transaction and only for this exact round.
CREATE OR REPLACE FUNCTION public.growth_position_snapshot(a uuid,pid uuid,rid uuid,p_payload jsonb,snapshot jsonb)
RETURNS jsonb LANGUAGE plpgsql SET search_path=public,pg_temp AS $$
DECLARE ticket artifact_requests; ctx jsonb; doc jsonb; src uuid; b uuid;
BEGIN
 ctx:=nullif(current_setting('graylum.position_ticket',true),'')::jsonb;
 SELECT * INTO ticket FROM artifact_requests WHERE project_id=pid AND round_id=rid AND action='position_derive'
  AND request_id::text=p_payload->>'positionTicket' AND erased_at IS NULL;
 src:=(ticket.payload->>'sourceVersionId')::uuid;b:=(ticket.payload->>'businessId')::uuid;
 doc:=ctx->'report';
 IF ctx IS NULL OR ticket.request_id IS NULL OR ctx->>'ticket' IS DISTINCT FROM ticket.request_id::text
  OR ticket.payload->>'actorId' IS DISTINCT FROM a::text OR ticket.payload->>'tx' IS DISTINCT FROM pg_current_xact_id()::text
  OR ticket.payload->>'reportHash' IS DISTINCT FROM artifact_hash(doc) OR doc->>'body' IS NULL
  OR ticket.payload->>'sourceHash' IS DISTINCT FROM (SELECT report_hash FROM artifact_versions WHERE id=src)
  OR NOT growth_position_source(a,b,src) OR NOT EXISTS(SELECT FROM artifact_rounds ar JOIN opc_drafts d ON d.project_id=ar.project_id
    JOIN opc_draft_businesses m USING(draft_id) WHERE d.actor_id=a AND m.business_id=b AND ar.id=rid AND ar.project_id=pid
    AND d.round_id=rid AND ar.workflow_hash=ticket.payload->>'workflowHash' AND artifact_hash(ar.steps)=ticket.payload->>'stepsHash')
 THEN RAISE EXCEPTION 'REPORT_EXECUTION_REQUIRED'; END IF;
 PERFORM set_config('graylum.position_ticket','',true);
 RETURN snapshot||jsonb_build_object('generatedReport',(doc-ARRAY['executionId','evidenceId','revisionId'])||
   jsonb_build_object('source',ticket.payload->>'kind','sourceVersionId',src,'derivationId',ticket.request_id));
END $$;

CREATE OR REPLACE FUNCTION public.growth_derive_position(a uuid,b uuid,c uuid,v uuid,patch jsonb,req uuid,preview text)
RETURNS uuid LANGUAGE plpgsql SET search_path=public,pg_temp AS $$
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
  OR r.workflow->>'id'='sim-blank-seven' OR src.report_hash IS DISTINCT FROM artifact_hash(src.report)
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
END $$;

CREATE OR REPLACE FUNCTION public.growth_position_preview(a uuid,p jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE b uuid:=(p->>'businessId')::uuid; ch jsonb:=p->'change'; op text:=ch->>'action';
 candidate artifact_rounds; project artifact_projects; draft opc_drafts; rv artifact_requests;
 inv jsonb; row_data jsonb; src uuid; account_id uuid; mode text; projected jsonb; patch jsonb;
 affected jsonb:='[]'; selected jsonb:=coalesce(ch->'include','[]'); conflict boolean; report jsonb;
 previous growth_strategy_bindings; old growth_account_profile_versions; action_data jsonb; reason text; fields jsonb; base jsonb;
BEGIN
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
  WHERE v.id::text=inv->>'brandId' AND r.workflow->>'id'='sim-blank-seven') THEN PERFORM growth_refuse('GROWTH_POSITIONING_REQUIRED'); END IF;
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
  IF candidate.id IS NULL OR candidate.workflow->>'id'='sim-blank-seven' THEN PERFORM growth_refuse('GROWTH_NOT_FOUND'); END IF;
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
END $$;

CREATE OR REPLACE FUNCTION public.growth_position_receipt(a uuid,b uuid,req uuid)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE r growth_requests;
BEGIN
 IF NOT publish_monitor_actor_open(a) OR NOT EXISTS(SELECT FROM opc_businesses WHERE id=b AND actor_id=a AND erased_at IS NULL)
  THEN PERFORM growth_refuse('GROWTH_NOT_FOUND'); END IF;
 SELECT * INTO r FROM growth_requests WHERE actor_id=a AND request_id=req;
 IF NOT FOUND THEN RETURN NULL; END IF;
 IF r.deleted OR r.business_id<>b OR r.command<>'position' OR NOT r.durable OR EXISTS(
   SELECT FROM unnest(r.object_ids) obj WHERE
    EXISTS(SELECT FROM artifact_versions v WHERE v.id=obj AND NOT growth_position_source(a,b,v.id))
    OR EXISTS(SELECT FROM artifact_projects ap WHERE ap.id=obj AND (ap.actor_id<>a OR ap.erased_at IS NOT NULL OR ap.content_deleted_at IS NOT NULL)))
 THEN PERFORM growth_refuse('GROWTH_NOT_FOUND'); END IF;
 RETURN r.result;
END $$;

CREATE OR REPLACE FUNCTION public.growth_position_confirm(a uuid,p jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE b uuid:=(p->>'businessId')::uuid; req uuid:=(p->>'requestId')::uuid; ch jsonb:=p->'change'; op text:=ch->>'action';
 previous growth_strategy_bindings; checked jsonb:=p->'checkedReport'; prior jsonb; inv jsonb; x jsonb; mode text; c uuid; src uuid; patch jsonb; proposal jsonb; bid uuid;
 v uuid; saved jsonb; counts int:=0; refs uuid[]:='{}'; rev jsonb; done jsonb; before_count int; preview text:=p->>'previewHash';
BEGIN
 -- Strategy metadata is calculated server-side. Its validation time is not part of the client request.
 IF op='publish' THEN p:=p-'checkedReport';

 END IF;
 IF req IS NULL OR b IS NULL OR op='read' OR p-ARRAY['businessId','requestId','previewHash','change']<>'{}' THEN
  PERFORM growth_refuse('GROWTH_INPUT_INVALID'); END IF;
 PERFORM growth_position_lock(a,b);
 prior:=growth_begin(a,p,'position');
 IF prior IS NOT NULL THEN RETURN growth_position_receipt(a,b,req); END IF;
 IF op NOT IN ('review','workflow') AND (op<>'publish' OR ch->'include' IS DISTINCT FROM '[]') THEN PERFORM report_membership_check(a); END IF;
 inv:=growth_position_preview(a,p-ARRAY['requestId','previewHash']);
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
 RETURN done;
END $$;

REVOKE ALL ON FUNCTION public.growth_strategy_origin FROM PUBLIC,anon,authenticated,service_role;
REVOKE ALL ON FUNCTION public.growth_position_source FROM PUBLIC,anon,authenticated,service_role;
REVOKE ALL ON FUNCTION public.growth_revision_root FROM PUBLIC,anon,authenticated,service_role;
REVOKE ALL ON FUNCTION public.growth_position_lock FROM PUBLIC,anon,authenticated,service_role;
REVOKE ALL ON FUNCTION public.growth_position_valid FROM PUBLIC,anon,authenticated,service_role;
REVOKE ALL ON FUNCTION public.growth_position_fence FROM PUBLIC,anon,authenticated,service_role;
REVOKE ALL ON FUNCTION public.growth_position_erasure FROM PUBLIC,anon,authenticated,service_role;
REVOKE ALL ON FUNCTION public.growth_business_tombstone FROM PUBLIC,anon,authenticated,service_role;
REVOKE ALL ON FUNCTION public.growth_position_fields FROM PUBLIC,anon,authenticated,service_role;
REVOKE ALL ON FUNCTION public.growth_position_bio FROM PUBLIC,anon,authenticated,service_role;
REVOKE ALL ON FUNCTION public.growth_position_inventory FROM PUBLIC,anon,authenticated,service_role;
REVOKE ALL ON FUNCTION public.growth_bind_position FROM PUBLIC,anon,authenticated,service_role;
REVOKE ALL ON FUNCTION public.growth_save_profile FROM PUBLIC,anon,authenticated,service_role;
REVOKE ALL ON FUNCTION public.growth_project_position FROM PUBLIC,anon,authenticated,service_role;
REVOKE ALL ON FUNCTION public.growth_position_snapshot FROM PUBLIC,anon,authenticated,service_role;
REVOKE ALL ON FUNCTION public.growth_derive_position FROM PUBLIC,anon,authenticated,service_role;
REVOKE ALL ON FUNCTION public.growth_position_preview FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.growth_position_preview TO service_role;
REVOKE ALL ON FUNCTION public.growth_position_receipt FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.growth_position_receipt TO service_role;
REVOKE ALL ON FUNCTION public.growth_position_confirm FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.growth_position_confirm TO service_role;
COMMIT;
