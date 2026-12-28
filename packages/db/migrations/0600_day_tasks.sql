-- Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved.
-- Repeatable, additive. Keep existing callers and leave day commands disabled.
BEGIN;
SET LOCAL lock_timeout='5s';
-- No grants or old entry point changes. Stop commands first on rollback. Keep evidence and receipts.
CREATE TABLE IF NOT EXISTS public.growth_day_tasks (
 task_id uuid UNIQUE NOT NULL DEFAULT gen_random_uuid(),
 actor_id uuid NOT NULL, business_id uuid NOT NULL, local_day date NOT NULL, task_key text NOT NULL,
 zone text NOT NULL, day_start timestamptz NOT NULL, day_end timestamptz NOT NULL CHECK(day_end>day_start),
 stage_id uuid, slot_id uuid, work_id uuid, publication_id uuid,
 platforms text[] NOT NULL CHECK(cardinality(platforms) BETWEEN 1 AND 4
   AND platforms <@ ARRAY['instagram','youtube','x','tiktok']),
 node text NOT NULL CHECK(node IN ('start','final','schedule','publish','review')),
 source_id uuid NOT NULL, source_version bigint NOT NULL CHECK(source_version>0),
 refs uuid[] NOT NULL, simulated boolean NOT NULL,
 due_on date, remaining int NOT NULL CHECK(remaining>0),
 auto_level text NOT NULL CHECK(auto_level IN ('P0','P1','P2')),
 reason text NOT NULL CHECK(reason IN ('no_date','imminent','steps','soon','later')),
 manual_level text CHECK(manual_level IN ('P0','P1','P2')),
 revision bigint NOT NULL DEFAULT 1 CHECK(revision>0), included_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 status text NOT NULL CHECK(status IN ('open','failed','paused','unknown','time_pending','await_review','done','withdrawn','replaced')),
 event_id uuid, event_version bigint, occurred_at timestamptz,
 CHECK(CASE WHEN status='done' THEN event_id IS NOT NULL AND event_version IS NOT NULL AND event_version>0
  AND occurred_at IS NOT NULL AND occurred_at>=day_start AND occurred_at<day_end
  ELSE event_id IS NULL AND event_version IS NULL AND occurred_at IS NULL END),
 PRIMARY KEY(actor_id,business_id,local_day,task_key),
 FOREIGN KEY(actor_id,business_id) REFERENCES public.opc_businesses(actor_id,id) ON DELETE CASCADE,
 FOREIGN KEY(stage_id,business_id) REFERENCES public.growth_stages(id,business_id) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS growth_day_stage ON public.growth_day_tasks(actor_id,business_id,stage_id,local_day);
CREATE INDEX IF NOT EXISTS growth_day_source ON public.growth_day_tasks(source_id);
CREATE INDEX IF NOT EXISTS growth_day_refs ON public.growth_day_tasks USING gin(refs);
CREATE INDEX IF NOT EXISTS growth_day_previous ON public.growth_day_tasks(actor_id,business_id,task_key,local_day DESC);
ALTER TABLE public.growth_day_tasks ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.growth_day_tasks FROM PUBLIC,anon,authenticated,service_role;

CREATE OR REPLACE FUNCTION public.growth_day_priority(d integer,steps integer)
RETURNS TABLE(level text,why text) LANGUAGE sql IMMUTABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT CASE WHEN r IN ('imminent','steps') THEN 'P0' WHEN r='soon' THEN 'P1' ELSE 'P2' END,r
 FROM (SELECT CASE WHEN d IS NULL THEN 'no_date' WHEN d<=1 THEN 'imminent'
  WHEN steps>2::bigint*d THEN 'steps' WHEN d<=3 THEN 'soon' ELSE 'later' END r) x
$$;

CREATE OR REPLACE FUNCTION public.growth_day_scope(a uuid,b uuid,at_time timestamptz)
RETURNS TABLE(sid uuid,tz text,day date) LANGUAGE plpgsql STABLE SET search_path=pg_catalog,pg_temp AS $$
DECLARE cfg jsonb; last_day public.growth_day_tasks;
BEGIN
 BEGIN
  SELECT value::jsonb INTO cfg FROM public.system_settings WHERE key='workspace_v3';
  IF jsonb_typeof(cfg)='string' THEN cfg:=(cfg#>>'{}')::jsonb; END IF;
  IF cfg->'enabled' IS DISTINCT FROM 'true' OR cfg->'version' IS DISTINCT FROM '1'
    OR cfg-ARRAY['version','enabled','userIds']<>'{}' OR jsonb_typeof(cfg->'userIds') IS DISTINCT FROM 'array'
    OR jsonb_array_length(cfg->'userIds')>50 OR NOT EXISTS(SELECT FROM jsonb_array_elements_text(cfg->'userIds') u WHERE lower(u)=a::text)
    OR EXISTS(SELECT FROM jsonb_array_elements_text(cfg->'userIds') u WHERE u IS NULL OR lower(u)<>u::uuid::text)
   THEN PERFORM public.growth_refuse('GROWTH_OFF'); END IF;
 EXCEPTION WHEN data_exception THEN PERFORM public.growth_refuse('GROWTH_OFF'); END;
 IF NOT public.publish_monitor_actor_open(a) OR NOT EXISTS(
  SELECT FROM public.opc_businesses o WHERE o.id=b AND o.actor_id=a AND o.archived_at IS NULL AND o.erased_at IS NULL
   AND o.strategy_version=1 AND public.growth_position_source(a,b,o.current_source_version_id))
  THEN PERFORM public.growth_refuse('GROWTH_NOT_FOUND'); END IF;
 -- Same local-day choice as growth_summary. Explicitly keep UTC when no stage exists.
 SELECT x.id,x.time_zone INTO sid,tz FROM (
  SELECT g.*,(at_time AT TIME ZONE g.time_zone)::date t FROM public.growth_stages g WHERE g.actor_id=a AND g.business_id=b
 ) x ORDER BY CASE WHEN x.t BETWEEN x.starts_on AND x.starts_on+27 THEN 0 WHEN x.t<x.starts_on THEN 1 ELSE 2 END,
   CASE WHEN x.t<x.starts_on THEN x.number ELSE -x.number END LIMIT 1;
 tz:=coalesce(tz,'UTC'); day:=(at_time AT TIME ZONE tz)::date;
 -- A new stage may switch zones mid-day. Do not split an already opened day or reuse its date.
 SELECT * INTO last_day FROM public.growth_day_tasks t WHERE t.actor_id=a AND t.business_id=b
   AND t.day_start<=at_time ORDER BY t.local_day DESC LIMIT 1;
 IF FOUND THEN
  IF at_time<last_day.day_end THEN tz:=last_day.zone; day:=last_day.local_day;
  ELSIF day<=last_day.local_day THEN day:=last_day.local_day+1;
  END IF;
 END IF;
 RETURN NEXT;
END $$;

-- The schedule row's updated_at also changes on polling. Capture only the actual acceptance
-- transition, never backfill old jobs. No task writes, queries or additional locks on this path.
ALTER TABLE public.social_publish_jobs ADD COLUMN IF NOT EXISTS schedule_confirmed_at timestamptz;
CREATE OR REPLACE FUNCTION public.growth_day_schedule_stamp()
RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 IF NEW.business_id IS NULL OR NEW.work_item_id IS NULL OR NEW.state='released' THEN NEW.schedule_confirmed_at:=NULL;
 ELSIF OLD.state IN ('dispatching','unknown') AND NEW.state='scheduled'
   AND NEW.provider_post_id IS NOT NULL AND NEW.scheduled_at IS NOT NULL THEN
  NEW.schedule_confirmed_at:=coalesce(OLD.schedule_confirmed_at,clock_timestamp());
 END IF;
 RETURN NEW;
END $$;
CREATE OR REPLACE TRIGGER growth_day_stamp BEFORE UPDATE OF state,business_id,work_item_id ON public.social_publish_jobs
 FOR EACH ROW EXECUTE FUNCTION public.growth_day_schedule_stamp();

-- A take_slot retry can create another receipt, and a reminder edit rewrites updated_at.
-- Preserve the original transition on the slot, including takes after any number of edits.
ALTER TABLE public.growth_plan_slots ADD COLUMN IF NOT EXISTS taken_at timestamptz;
CREATE OR REPLACE FUNCTION public.growth_day_take_stamp()
RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 IF NEW.state<>'taken' OR NEW.work_item_id IS NULL THEN NEW.taken_at:=NULL;
 ELSIF OLD.state='open' AND OLD.work_item_id IS NULL THEN NEW.taken_at:=clock_timestamp();
 END IF;
 RETURN NEW;
END $$;
CREATE OR REPLACE TRIGGER growth_day_take BEFORE UPDATE OF state,work_item_id ON public.growth_plan_slots
 FOR EACH ROW EXECUTE FUNCTION public.growth_day_take_stamp();

-- Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved.
-- The application supplies no events, due dates, platform lists or task keys. Read them in one snapshot.
CREATE OR REPLACE FUNCTION public.growth_day_facts(a uuid,b uuid,sid uuid,tz text)
RETURNS TABLE(task_key text,stage_id uuid,slot_id uuid,work_id uuid,publication_id uuid,platforms text[],
 node text,source_id uuid,source_version bigint,refs uuid[],simulated boolean,due_on date,remaining int,
 status text,event_id uuid,event_version bigint,occurred_at timestamptz)
LANGUAGE sql STABLE SET jit=off SET search_path=pg_catalog,pg_temp AS $$
WITH closed_days AS MATERIALIZED (
 SELECT DISTINCT day_start,day_end FROM public.growth_day_tasks
 WHERE actor_id=a AND business_id=b AND day_end<=statement_timestamp()
), bindings AS MATERIALIZED (
 SELECT l.*,public.growth_position_valid(a,b,l.account_project_id,l.id) ready
 FROM public.growth_strategy_bindings l
 JOIN public.opc_accounts ac ON ac.project_id=l.account_project_id AND ac.actor_id=a AND ac.business_id=b
   AND ac.platform=l.platform AND ac.erased_at IS NULL
 JOIN public.artifact_projects ap ON ap.id=ac.project_id AND ap.actor_id=a AND ap.erased_at IS NULL AND ap.content_deleted_at IS NULL
 WHERE l.actor_id=a AND l.business_id=b AND l.current AND l.platform IN ('youtube','instagram','tiktok','x')
), goals AS (
 SELECT DISTINCT ON (g.stage_id,g.platform) g.* FROM public.growth_goals g
 WHERE g.actor_id=a AND g.business_id=b ORDER BY g.stage_id,g.platform,g.version DESC
), slots AS MATERIALIZED (
 SELECT s.id slot,s.stage_id stage,s.work_item_id w,s.revision rev,
   CASE WHEN coalesce((to_jsonb(s)->>'reminder_enabled')::boolean,true) THEN s.planned_on END due,
   array_agg(l.platform ORDER BY l.platform) plats,
   array_agg(l.account_project_id ORDER BY l.platform)||array_agg(l.id ORDER BY l.platform)||
   array_agg(l.brand_version_id ORDER BY l.platform)||array_agg(l.effective_version_id ORDER BY l.platform) deps
 FROM public.growth_plan_slots s JOIN bindings l ON l.platform=ANY(s.platforms)
 LEFT JOIN goals g ON g.stage_id=s.stage_id AND g.platform=l.platform
 -- A renewed strategy gates new starts, not an owned work or a delivery that still needs attention.
 WHERE s.actor_id=a AND s.business_id=b AND (s.state='taken' AND s.work_item_id IS NOT NULL OR s.state='open'
   AND l.ready AND l.id=g.binding_id AND g.positioning_version_id=l.brand_version_id AND s.stage_id=sid AND EXISTS(SELECT FROM public.growth_stages gs WHERE gs.id=sid
    AND (statement_timestamp() AT TIME ZONE gs.time_zone)::date<gs.starts_on+28))
 GROUP BY s.id
), works AS MATERIALIZED (
 SELECT i.work_item_id w,i.source_version_id src,l.platform plat,l.account_project_id acct,l.id binding,
  (to_jsonb(ui)->>'reminder_on')::date reminder,coalesce((to_jsonb(ui)->>'reminder_revision')::bigint,1) reminder_rev,
  c.id body,c.version ver,c.status final,c.created_at saved,
  -- Changing a draft keeps its task. Starting again after a final opens a different batch.
  (SELECT count(*) FROM public.opc_content_versions v WHERE v.work_item_id=i.work_item_id AND v.actor_id=a
   AND v.kind=c.kind AND v.status='final' AND v.version<c.version) batch
 FROM public.opc_items i JOIN bindings l ON l.account_project_id=i.account_project_id
 JOIN public.artifact_projects ap ON ap.id=i.work_item_id AND ap.actor_id=a
 LEFT JOIN public.opc_work_ui ui ON ui.actor_id=a AND ui.work_item_id=i.work_item_id
 LEFT JOIN LATERAL (SELECT v.* FROM public.opc_content_versions v WHERE v.actor_id=a AND v.work_item_id=i.work_item_id
   AND v.kind=CASE public.opc_item_content_type(i.work_item_id) WHEN 'video' THEN 'script' ELSE 'brief' END
   ORDER BY v.version DESC LIMIT 1) c ON true
 WHERE ap.erased_at IS NULL AND ap.content_deleted_at IS NULL AND i.erased_at IS NULL AND NOT coalesce(ui.deleted OR ui.archived,false)
  AND public.opc_source_allowed(a,i.source_version_id) AND (c.id IS NULL OR public.opc_content_allowed(a,c.id)
   -- A deleted shared text cannot invalidate an independently authored platform version.
   OR EXISTS(SELECT FROM public.growth_work_origins o WHERE o.actor_id=a AND o.business_id=b AND o.work_item_id=i.work_item_id))
), planned AS MATERIALIZED (
 SELECT s.stage,s.slot,s.w,s.rev::bigint,s.due,s.plats,s.deps,
   coalesce(s.stage,w.w)::text||'/'||s.slot::text base,w.body,w.ver,w.final,w.saved,w.batch,w.src
 FROM slots s LEFT JOIN works w USING(w) WHERE s.w IS NULL OR w.w IS NOT NULL
 UNION ALL
 SELECT NULL,NULL,w.w,w.reminder_rev,w.reminder,ARRAY[w.plat],ARRAY[w.acct,w.binding],w.w::text,w.body,w.ver,w.final,w.saved,w.batch,w.src
 FROM works w WHERE NOT EXISTS(SELECT FROM public.growth_plan_slots s WHERE s.work_item_id=w.w)
), active_targets AS MATERIALIZED (
 SELECT t.work_item_id w,array_agg(t.platform ORDER BY t.platform) plats,
  array_agg(t.account_project_id ORDER BY t.platform)||array_agg(l.id ORDER BY t.platform)||
  array_agg(l.brand_version_id ORDER BY t.platform)||array_agg(l.effective_version_id ORDER BY t.platform) deps
 FROM public.growth_work_targets t JOIN bindings l ON l.account_project_id=t.account_project_id AND l.platform=t.platform
 WHERE t.actor_id=a AND t.business_id=b AND t.active GROUP BY t.work_item_id
), items AS MATERIALIZED (
 -- Use the live target set, including extra accounts added after taking a slot. A legacy work has no origin row.
 SELECT i.stage,i.slot,i.w,i.rev,i.due,coalesce(t.plats,i.plats) plats,coalesce(t.deps,i.deps) deps,
  i.base,i.body,i.ver,i.final,i.saved,i.batch,i.src,t.w IS NOT NULL targeted
 FROM planned i LEFT JOIN active_targets t USING(w)
 WHERE t.w IS NOT NULL OR NOT EXISTS(SELECT FROM public.growth_work_origins o
   WHERE o.actor_id=a AND o.business_id=b AND o.work_item_id=i.w)
), finals AS MATERIALIZED (
 -- Classic works have one common final. The canvas requires an independent final per live target.
 SELECT i.stage,i.slot,i.w,i.due,i.plats,i.deps,i.base,i.src,i.body,i.ver,i.final,i.saved,
  i.batch::text batch,false simulated,NULL::uuid target,true ready
 FROM items i WHERE i.w IS NOT NULL AND NOT i.targeted
 UNION ALL
 SELECT i.stage,i.slot,i.w,i.due,ARRAY[t.platform],array_remove(ARRAY[t.account_project_id,l.id,l.brand_version_id,l.effective_version_id,t.id,v.binding_id,v.brand_version_id],NULL),
  i.base,i.src,v.id,v.version,v.status,v.created_at,t.id::text||'/'||
    CASE WHEN t.form='video' AND v.id IS NULL THEN 'real'
         WHEN v.simulated THEN t.batch||'/sim' ELSE t.batch::text END,
  coalesce(v.simulated,false),t.id,
  v.id IS NULL OR v.binding_id=l.id AND v.brand_version_id=l.brand_version_id AND public.growth_platform_allowed(a,v.id)
 FROM items i JOIN public.growth_work_targets t ON t.actor_id=a AND t.business_id=b AND t.work_item_id=i.w AND t.active
 JOIN bindings l ON l.account_project_id=t.account_project_id AND l.platform=t.platform
 -- An erased version leaves the active target open, without retaining its content or completion.
 LEFT JOIN public.growth_platform_versions v ON v.id=t.selected_id AND v.target_id=t.id AND v.erased_at IS NULL
 WHERE i.targeted
 UNION ALL
 -- A simulated draft is listed apart. The real final of that target stays open.
 SELECT i.stage,i.slot,i.w,i.due,ARRAY[t.platform],ARRAY[t.account_project_id,l.id,l.brand_version_id,l.effective_version_id,t.id],
  i.base,i.src,NULL,NULL,NULL,NULL,t.id::text||'/real',false,t.id,false
 FROM items i JOIN public.growth_work_targets t ON t.actor_id=a AND t.business_id=b AND t.work_item_id=i.w AND t.active
 JOIN bindings l ON l.account_project_id=t.account_project_id AND l.platform=t.platform
 JOIN public.growth_platform_versions v ON v.id=t.selected_id AND v.target_id=t.id AND v.simulated AND v.erased_at IS NULL
 WHERE i.targeted
), pubs AS MATERIALIZED (
 SELECT i.*,p.id pub,p.created_at,p.platform,p.simulated,p.revision,p.state,p.content_version_id content,coalesce(p.job_id,snap.id) job,
  coalesce(j.scheduled_at,snap.scheduled_at) scheduled_at,
  coalesce(j.schedule_confirmed_at,CASE WHEN snap.kind='schedule' THEN snap.confirmed_at END) schedule_confirmed_at,j.state job_state,
  -- growth_sync_job can fall back to scheduled_at or dispatch time. Neither proves when the post went live.
  CASE WHEN p.state='published' THEN CASE WHEN p.source='manual' THEN coalesce(post.posted_at,p.published_at) ELSE post.posted_at END END sent,
  t.id decision,t.decided_at,t.revision trial_rev,
  i.base||'/'||p.platform||'/'||p.id::text||CASE WHEN p.simulated THEN '/sim' ELSE '/real' END prefix,
  array_remove(ARRAY[l.account_project_id,l.id,l.brand_version_id,l.effective_version_id,i.stage,i.slot,i.w,i.src,
    p.id,p.content_version_id,p.copy_version_id,p.job_id,p.connection_id,p.post_id,snap.id,snap.platform_version_id],NULL) links
 FROM items i JOIN public.growth_publications p ON p.actor_id=a AND p.business_id=b AND p.work_item_id=i.w
 JOIN bindings l ON l.platform=p.platform AND l.platform=ANY(i.plats)
 LEFT JOIN public.growth_target_snapshots snap ON snap.actor_id=a AND snap.business_id=b AND snap.publication_id=p.id
  AND snap.work_item_id=i.w AND snap.platform=p.platform AND snap.account_project_id=l.account_project_id AND snap.batch=p.simulation_batch
 LEFT JOIN public.social_publish_jobs j ON j.id=p.job_id AND j.actor_id=a AND j.business_id=b AND j.work_item_id=i.w
 LEFT JOIN public.social_connections conn ON conn.id=p.connection_id AND conn.actor_id=a AND conn.business_id=b
   AND conn.account_project_id=l.account_project_id AND conn.platform=p.platform AND conn.role='own'
   AND conn.status IN ('connected','reauth_required','quarantined')
 LEFT JOIN public.social_posts post ON post.id=p.post_id AND post.actor_id=a AND post.connection_id=conn.id AND NOT post.work_erased
 LEFT JOIN LATERAL (SELECT tr.* FROM public.growth_tries tr WHERE tr.actor_id=a AND tr.business_id=b AND tr.publication_id=p.id
    AND tr.platform=p.platform AND NOT tr.source_deleted AND tr.state<>'withdrawn' ORDER BY tr.decided_at,tr.id LIMIT 1) t ON true
 WHERE p.state<>'cancelled' AND (p.simulated OR conn.id IS NOT NULL)
  AND (p.simulation_batch IS NULL OR snap.id IS NOT NULL AND public.growth_platform_allowed(a,snap.platform_version_id))
  AND (p.source='manual' OR j.id IS NOT NULL AND EXISTS(
    SELECT FROM jsonb_array_elements(j.targets) target WHERE target->>'platform'=p.platform
     AND target->>'connectionId'=p.connection_id::text))
  AND (p.post_id IS NULL OR post.id IS NOT NULL)
  AND NOT EXISTS(SELECT FROM unnest(ARRAY[p.content_version_id,p.copy_version_id]) ref WHERE ref IS NOT NULL AND
   NOT EXISTS(SELECT FROM public.opc_content_versions v WHERE v.id=ref AND v.actor_id=a AND v.work_item_id=i.w
    AND public.opc_content_allowed(a,v.id)))
)
SELECT i.base||'/start',i.stage,i.slot,i.w,NULL::uuid,i.plats,'start',i.slot,i.rev,
 array_remove(i.deps||ARRAY[i.stage,i.slot,i.w,i.src],NULL),false,i.due,2+3*cardinality(i.plats),
 CASE WHEN i.w IS NULL THEN 'open' ELSE 'done' END,i.w,1::bigint,coalesce(sl.taken_at,r.taken)
FROM items i JOIN public.growth_plan_slots sl ON sl.id=i.slot LEFT JOIN LATERAL (
 SELECT min(req.created_at) taken FROM public.growth_requests req WHERE req.actor_id=a AND req.business_id=b
  AND req.result->>'workItemId'=i.w::text AND req.command='start_work'
) r ON true WHERE i.slot IS NOT NULL AND (i.w IS NULL OR sl.taken_at IS NOT NULL OR r.taken IS NOT NULL)
UNION ALL
SELECT i.base||'/final/'||i.w||'/'||i.batch,i.stage,i.slot,i.w,NULL,i.plats,'final',coalesce(i.body,i.w),coalesce(i.ver,1),
 array_remove(i.deps||ARRAY[i.stage,i.slot,i.w,i.src,i.body],NULL),i.simulated,i.due,1+3*cardinality(i.plats),
 CASE WHEN i.final='final' THEN 'done' ELSE 'open' END,i.body,i.ver,i.saved
FROM finals i
UNION ALL
-- A final saved after the last sync still belongs to that day even if the next draft is already open.
-- Use the same batch index as the current final. Never reintroduce an older batch on today's list.
SELECT i.base||'/final/'||i.w||'/'||v.batch,i.stage,i.slot,i.w,NULL,i.plats,'final',v.id,v.version,
 array_remove(i.deps||ARRAY[i.stage,i.slot,i.w,i.src,v.id],NULL),false,i.due,1+3*cardinality(i.plats),
 'done',v.id,v.version,v.created_at
FROM items i CROSS JOIN LATERAL (
 SELECT c.id,c.version,c.created_at,row_number() OVER (ORDER BY c.version)-1 batch
 FROM public.opc_content_versions c WHERE c.actor_id=a AND c.work_item_id=i.w AND c.status='final'
  AND c.kind=CASE public.opc_item_content_type(i.w) WHEN 'video' THEN 'script' ELSE 'brief' END AND c.version<i.ver
) v
WHERE NOT i.targeted AND i.batch>0 AND public.opc_content_allowed(a,v.id) AND EXISTS(
 SELECT FROM closed_days t WHERE v.created_at>=t.day_start AND v.created_at<t.day_end)
UNION ALL
-- Backfill only recorded days. Later drafts must never be completed by an older version.
SELECT i.base||'/final/'||i.w||'/'||i.target||'/history/'||v.version,i.stage,i.slot,i.w,NULL,i.plats,'final',v.id,v.version,
 array_remove(i.deps||ARRAY[i.stage,i.slot,i.w,i.src,v.id],NULL),v.simulated,i.due,4,'done',v.id,v.version,v.created_at
FROM finals i JOIN public.growth_platform_versions v ON v.target_id=i.target AND v.status='final'
 -- If the selected draft was erased, use retained finals. Skip the extra pending row for simulated video.
 AND (v.version<i.ver OR (i.ver IS NULL AND i.ready))
WHERE v.erased_at IS NULL AND EXISTS(
 SELECT FROM closed_days t WHERE v.created_at>=t.day_start AND v.created_at<t.day_end)
UNION ALL
-- No unconfirmed draft, missing connection, or simulated receipt can finish the real preparation step.
SELECT i.base||'/'||l.platform||'/'||i.body||'/prepare',i.stage,i.slot,i.w,NULL,ARRAY[l.platform],
 'schedule',i.body,i.ver,array_remove(ARRAY[i.stage,i.slot,i.w,i.src,i.body,l.id,l.account_project_id],NULL),
 false,i.due,3,'open',NULL,NULL,NULL
FROM finals i JOIN bindings l ON l.platform=ANY(i.plats)
WHERE i.ready AND NOT i.simulated AND i.final='final' AND EXISTS(SELECT FROM public.social_connections c WHERE c.actor_id=a AND c.business_id=b
  AND c.platform=l.platform AND c.account_project_id=l.account_project_id AND c.role='own'
  AND c.status='connected' AND c.consent_publish AND c.provider_can_publish)
 AND NOT EXISTS(SELECT FROM pubs p WHERE p.w=i.w AND p.platform=l.platform AND NOT p.simulated
  AND (p.content=i.body OR p.content IS NULL OR p.job_state='scheduled'))
UNION ALL
SELECT p.prefix||'/schedule',p.stage,p.slot,p.w,p.pub,ARRAY[p.platform],'schedule',p.job,1,p.links,p.simulated,
 (p.scheduled_at AT TIME ZONE tz)::date,3,'done',p.job,1,p.schedule_confirmed_at
FROM pubs p WHERE p.schedule_confirmed_at IS NOT NULL AND p.scheduled_at IS NOT NULL
UNION ALL
SELECT p.prefix||'/publish',p.stage,p.slot,p.w,p.pub,ARRAY[p.platform],'publish',p.pub,p.revision,p.links,p.simulated,
 CASE WHEN p.state<>'published' OR p.sent IS NOT NULL THEN coalesce((p.scheduled_at AT TIME ZONE tz)::date,p.due) END,2,
 CASE WHEN p.state='published' AND p.sent IS NOT NULL THEN 'done'
  WHEN p.state='failed' THEN 'failed' WHEN p.state='unknown' THEN 'unknown' WHEN p.state='published' THEN 'time_pending'
  WHEN p.job_state='scheduled' AND p.content IS NOT NULL AND p.content IS DISTINCT FROM p.body THEN 'paused'
  ELSE 'open' END,p.pub,p.revision,p.sent
FROM pubs p
-- Retry identity is the work, platform and real/simulated lane, even after redrafting. An unknown
-- outcome is never retired by a later attempt. A backdated manual entry is not a retry.
WHERE p.state<>'failed' OR NOT EXISTS(SELECT FROM pubs later WHERE later.w=p.w AND later.platform=p.platform
 AND later.simulated=p.simulated
 AND later.created_at>p.created_at AND (later.sent IS NULL OR later.sent>=p.created_at))
UNION ALL
SELECT p.prefix||'/review',p.stage,p.slot,p.w,p.pub,ARRAY[p.platform],'review',p.pub,p.revision,
 array_remove(p.links||p.decision,NULL),p.simulated,p.due,1,
 CASE WHEN p.decision IS NULL THEN 'await_review' ELSE 'done' END,p.decision,p.trial_rev,p.decided_at
FROM pubs p WHERE p.state='published'
$$;

-- Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved.
-- Reconciliation is separate from the business transaction. A late completion may update an
-- existing past task. It must never insert a day that the user did not open.
CREATE OR REPLACE FUNCTION public.growth_day_reconcile(a uuid,b uuid,sid uuid,tz text,d date,ts timestamptz)
RETURNS void LANGUAGE plpgsql SET jit=off SET search_path=pg_catalog,pg_temp AS $$
DECLARE lo timestamptz:=d::timestamp AT TIME ZONE tz; hi timestamptz:=(d+1)::timestamp AT TIME ZONE tz;
BEGIN
 -- Reuse the exact half-open interval. Clamp the first day in the new zone to the last
 -- boundary if the two natural days overlap or the new local date would repeat.
 SELECT t.day_start,t.day_end INTO lo,hi FROM public.growth_day_tasks t WHERE t.actor_id=a AND t.business_id=b
   AND t.local_day=d LIMIT 1;
 IF NOT FOUND THEN
  lo:=d::timestamp AT TIME ZONE tz;
  hi:=(d+1)::timestamp AT TIME ZONE tz;
  SELECT coalesce(max(t.day_end),lo) INTO lo FROM public.growth_day_tasks t
   WHERE t.actor_id=a AND t.business_id=b AND t.local_day<d AND t.day_end<=ts
     AND (t.day_end>lo OR t.local_day=d-1);
 END IF;
 IF ts<lo OR ts>=hi THEN PERFORM public.growth_refuse('GROWTH_VERSION_CONFLICT'); END IF;
 WITH facts AS MATERIALIZED (SELECT * FROM public.growth_day_facts(a,b,sid,tz)),
 windows AS (
  SELECT DISTINCT local_day,zone,day_start,day_end FROM public.growth_day_tasks
   WHERE actor_id=a AND business_id=b AND local_day<d
  UNION ALL SELECT d,tz,lo,hi
 ), candidates AS (
  -- Only one final per work and target per recorded day, even if several versions arrived between syncs.
  SELECT DISTINCT ON (w.local_day,f.node,f.simulated,CASE WHEN f.node='final' THEN f.work_id::text||'/'||coalesce(substring(f.task_key from '/final/[^/]+/([^/]+)/'),'shared') ELSE f.task_key END)
    f.*,w.* FROM windows w JOIN facts f ON
   (f.status='done' AND f.occurred_at>=w.day_start AND f.occurred_at<w.day_end AND f.occurred_at<=ts)
   OR (w.local_day=d AND f.status<>'done')
  ORDER BY w.local_day,f.node,f.simulated,CASE WHEN f.node='final' THEN f.work_id::text||'/'||coalesce(substring(f.task_key from '/final/[^/]+/([^/]+)/'),'shared') ELSE f.task_key END,
    f.source_version DESC,f.task_key
 ), active AS MATERIALIZED (
  -- Joining a plan changes the key, not an earlier day's evidence. Reuse that day's row
  -- for corrections, and never let an older final close a newer draft.
  SELECT f.*,coalesce(old.task_key,f.task_key) day_key,p.*
  FROM candidates f
  LEFT JOIN LATERAL (
   SELECT h.task_key,h.source_version FROM public.growth_day_tasks h
   WHERE f.local_day<d AND h.actor_id=a AND h.business_id=b AND h.local_day=f.local_day
    AND h.node=f.node AND h.simulated=f.simulated AND h.status NOT IN ('withdrawn','replaced')
    AND (h.task_key=f.task_key OR (h.work_id=f.work_id AND
       ((f.node='final' AND substring(h.task_key from '/final/[^/]+/([^/]+)/') IS NOT DISTINCT FROM
          substring(f.task_key from '/final/[^/]+/([^/]+)/')) OR h.publication_id=f.publication_id OR (f.node='start' AND h.event_id=f.event_id))))
   ORDER BY (h.task_key=f.task_key) DESC,h.source_version DESC,h.task_key LIMIT 1
  ) old ON true
  CROSS JOIN LATERAL public.growth_day_priority(f.due_on-f.local_day,f.remaining) p
  WHERE f.node<>'final' OR old.source_version IS NULL OR f.source_version>=old.source_version
 ), retire AS (
  UPDATE public.growth_day_tasks t SET
   status=CASE WHEN EXISTS(SELECT FROM facts f WHERE f.work_id=t.work_id AND (f.node=t.node OR t.node='schedule' AND f.node='publish' AND f.status='done')
     AND f.platforms && t.platforms AND f.simulated=t.simulated)
     AND NOT EXISTS(SELECT FROM public.growth_publications pub WHERE pub.id=t.publication_id AND pub.state='cancelled')
     THEN 'replaced' ELSE 'withdrawn' END,
   manual_level=NULL,event_id=NULL,event_version=NULL,occurred_at=NULL,revision=t.revision+1
  WHERE t.actor_id=a AND t.business_id=b AND t.status NOT IN ('withdrawn','replaced')
   AND NOT EXISTS(SELECT FROM active f WHERE f.day_key=t.task_key AND f.local_day=t.local_day)
   AND (t.local_day=d
    OR (t.node='schedule' AND t.status='open' AND EXISTS(SELECT FROM active f
      WHERE f.local_day=t.local_day AND f.node IN ('schedule','publish') AND f.status='done' AND NOT f.simulated AND f.work_id=t.work_id
        AND f.platforms=t.platforms AND (t.source_id=ANY(f.refs) OR EXISTS(
          SELECT FROM public.growth_publications g WHERE g.id=f.publication_id AND g.source='manual' AND g.content_version_id IS NULL))))
    OR (t.node='publish' AND t.status='done' AND EXISTS(SELECT FROM facts f WHERE f.node='publish' AND f.publication_id=t.publication_id
      AND f.status='done' AND f.occurred_at<=ts AND (f.occurred_at<t.day_start OR f.occurred_at>=t.day_end))))
 )
 INSERT INTO public.growth_day_tasks AS t(actor_id,business_id,local_day,zone,day_start,day_end,task_key,stage_id,slot_id,work_id,
  publication_id,platforms,node,source_id,source_version,refs,simulated,due_on,remaining,auto_level,reason,manual_level,
  status,event_id,event_version,occurred_at)
 SELECT a,b,f.local_day,f.zone,f.day_start,f.day_end,f.day_key,f.stage_id,f.slot_id,f.work_id,f.publication_id,f.platforms,f.node,
  f.source_id,f.source_version,f.refs,f.simulated,f.due_on,f.remaining,f.level,f.why,
  CASE WHEN f.status<>'done' AND prev.status NOT IN ('done','withdrawn','replaced') THEN prev.manual_level END,
  f.status,CASE WHEN f.status='done' THEN f.event_id END,CASE WHEN f.status='done' THEN f.event_version END,
  CASE WHEN f.status='done' THEN f.occurred_at END
 FROM active f LEFT JOIN LATERAL (
  SELECT h.manual_level,h.status FROM public.growth_day_tasks h WHERE h.actor_id=a AND h.business_id=b
   AND h.local_day<f.local_day AND h.task_key=f.day_key ORDER BY h.local_day DESC LIMIT 1
 ) prev ON true
 ON CONFLICT(actor_id,business_id,local_day,task_key) DO UPDATE SET
  work_id=excluded.work_id,publication_id=excluded.publication_id,platforms=CASE WHEN t.local_day=d THEN excluded.platforms ELSE t.platforms END,source_id=excluded.source_id,source_version=excluded.source_version,
  refs=CASE WHEN t.local_day=d THEN excluded.refs
    ELSE ARRAY(SELECT DISTINCT ref FROM unnest(t.refs||excluded.refs) ref ORDER BY ref) END,
  due_on=CASE WHEN t.local_day=d THEN excluded.due_on ELSE t.due_on END,
  remaining=CASE WHEN t.local_day=d THEN excluded.remaining ELSE t.remaining END,
  auto_level=CASE WHEN t.local_day=d THEN excluded.auto_level ELSE t.auto_level END,
  reason=CASE WHEN t.local_day=d THEN excluded.reason ELSE t.reason END,
  manual_level=CASE WHEN excluded.status<>'done' THEN t.manual_level END,revision=t.revision+1,
  status=excluded.status,event_id=excluded.event_id,event_version=excluded.event_version,occurred_at=excluded.occurred_at
 WHERE (t.local_day=d OR (t.status NOT IN ('withdrawn','replaced') AND
     (t.status,t.event_id,t.occurred_at) IS DISTINCT FROM (excluded.status,excluded.event_id,excluded.occurred_at)))
 AND (t.work_id,t.publication_id,t.platforms,t.source_id,t.source_version,t.refs,t.due_on,t.remaining,t.auto_level,t.reason,
        t.status,t.event_id,t.event_version,t.occurred_at) IS DISTINCT FROM
       (excluded.work_id,excluded.publication_id,excluded.platforms,excluded.source_id,excluded.source_version,excluded.refs,excluded.due_on,
        excluded.remaining,excluded.auto_level,excluded.reason,excluded.status,excluded.event_id,excluded.event_version,excluded.occurred_at);
END $$;

CREATE OR REPLACE FUNCTION public.growth_day_apply(a uuid,p jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE b uuid; req uuid; cmd text; edit boolean; ctx record; ts timestamptz; result jsonb;
 t public.growth_day_tasks; dependencies uuid[]:='{}'; expected bigint;
BEGIN
 IF jsonb_typeof(p) IS DISTINCT FROM 'object' OR octet_length(p::text)>200000
   OR NOT p ?& ARRAY['businessId','requestId','day','zone','op'] OR p->>'op' IS NULL
   OR p->>'op' NOT IN ('sync','priority') OR jsonb_typeof(p->'day') IS DISTINCT FROM 'string'
   OR jsonb_typeof(p->'zone') IS DISTINCT FROM 'string' THEN PERFORM public.growth_refuse('GROWTH_INPUT_INVALID'); END IF;
 edit:=p->>'op'='priority'; cmd:='day_'||(p->>'op');
 b:=(p->>'businessId')::uuid; req:=(p->>'requestId')::uuid;
 IF b IS NULL OR req IS NULL OR p->>'businessId'<>b::text OR p->>'requestId'<>req::text OR
  (p-ARRAY['businessId','requestId','day','zone','op']) IS DISTINCT FROM
   (CASE WHEN edit THEN jsonb_build_object('taskKey',p->'taskKey','revision',p->'revision','level',p->'level') ELSE '{}' END)
  OR edit AND (jsonb_typeof(p->'taskKey') IS DISTINCT FROM 'string' OR length(p->>'taskKey') NOT BETWEEN 1 AND 256
   OR jsonb_typeof(p->'revision') IS DISTINCT FROM 'number' OR p->>'revision' !~ '^[1-9][0-9]{0,14}$'
   OR p->>'level' IS NOT NULL AND p->>'level' NOT IN ('P0','P1','P2'))
  THEN PERFORM public.growth_refuse('GROWTH_INPUT_INVALID'); END IF;
 -- No writes or row locks on works, publications or jobs. Check them again from the snapshot after the actor lock.
 PERFORM public.growth_position_lock(a,b);
 PERFORM public.report_membership_check(a);
 ts:=clock_timestamp();
 SELECT * INTO ctx FROM public.growth_day_scope(a,b,ts);
 result:=public.growth_begin(a,p,cmd);
 IF edit THEN
  SELECT * INTO t FROM public.growth_day_tasks WHERE actor_id=a AND business_id=b AND local_day::text=p->>'day' AND task_key=p->>'taskKey';
  IF NOT FOUND OR NOT EXISTS(SELECT FROM public.growth_day_facts(a,b,coalesce(t.stage_id,ctx.sid),t.zone) f WHERE f.task_key=t.task_key)
   THEN PERFORM public.growth_refuse('GROWTH_NOT_FOUND'); END IF;
 END IF;
 IF result IS NOT NULL THEN RETURN result; END IF;
 IF (ctx.day::text,ctx.tz) IS DISTINCT FROM (p->>'day',p->>'zone')
  THEN PERFORM public.growth_refuse('GROWTH_VERSION_CONFLICT'); END IF;
 PERFORM public.growth_day_reconcile(a,b,ctx.sid,ctx.tz,ctx.day,ts);
 result:=jsonb_build_object('day',ctx.day,'op',p->>'op');
 IF edit THEN
  expected:=(p->>'revision')::bigint;
  UPDATE public.growth_day_tasks SET manual_level=p->>'level',revision=revision+1
   WHERE actor_id=a AND business_id=b AND local_day=ctx.day AND task_key=p->>'taskKey'
    AND revision=expected AND status NOT IN ('withdrawn','replaced','done') RETURNING * INTO t;
  IF NOT FOUND THEN PERFORM public.growth_refuse('GROWTH_VERSION_CONFLICT'); END IF;
  dependencies:=array_prepend(t.task_id,t.refs); result:=result||jsonb_build_object('revision',t.revision);
 END IF;
 PERFORM public.growth_done(a,p,cmd,result);
 UPDATE public.growth_requests SET durable=true,object_ids=dependencies WHERE actor_id=a AND request_id=req;
 RETURN result;
END $$;

-- History is a snapshot, not a join to the latest draft, target list or stage.
-- Recheck ownership and deletion without inferring that a new version revoked an old one.
CREATE OR REPLACE FUNCTION public.growth_day_history_allowed(t public.growth_day_tasks)
RETURNS boolean LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT (t.slot_id IS NULL OR EXISTS(SELECT FROM public.growth_plan_slots s
    WHERE s.actor_id=t.actor_id AND s.business_id=t.business_id AND s.id=t.slot_id AND s.stage_id=t.stage_id
      AND NOT (s.state='removed' AND s.title IS NULL AND s.direction IS NULL)))
 AND (t.work_id IS NULL OR EXISTS(
    SELECT FROM public.opc_items i JOIN public.opc_accounts ac ON ac.project_id=i.account_project_id
     JOIN public.artifact_projects ap ON ap.id=i.work_item_id
    WHERE i.work_item_id=t.work_id AND ap.actor_id=t.actor_id AND ac.actor_id=t.actor_id AND ac.business_id=t.business_id
     AND i.erased_at IS NULL AND ap.content_deleted_at IS NULL AND ap.erased_at IS NULL AND ac.erased_at IS NULL
     AND public.opc_source_allowed(t.actor_id,i.source_version_id)
     AND NOT EXISTS(SELECT FROM public.opc_work_ui u WHERE u.actor_id=t.actor_id AND u.work_item_id=t.work_id AND u.deleted)))
 AND NOT EXISTS(SELECT FROM unnest(t.platforms) pl WHERE NOT EXISTS(
    SELECT FROM public.opc_accounts ac JOIN public.artifact_projects ap ON ap.id=ac.project_id AND ap.actor_id=t.actor_id
    WHERE ac.actor_id=t.actor_id AND ac.business_id=t.business_id AND ac.platform=pl AND ac.project_id=ANY(t.refs)
     AND ac.erased_at IS NULL AND ap.erased_at IS NULL AND ap.content_deleted_at IS NULL))
 AND (t.publication_id IS NULL OR EXISTS(SELECT FROM public.growth_publications p
    WHERE p.id=t.publication_id AND p.actor_id=t.actor_id AND p.business_id=t.business_id AND p.work_item_id=t.work_id
      AND p.platform=ANY(t.platforms) AND p.simulated=t.simulated))
 AND (t.node<>'final' OR t.source_id=t.work_id OR public.opc_content_allowed(t.actor_id,t.source_id)
  OR EXISTS(SELECT FROM public.growth_platform_versions v WHERE v.id=t.source_id AND v.work_item_id=t.work_id
    AND v.actor_id=t.actor_id AND v.business_id=t.business_id AND v.target_id=ANY(t.refs) AND v.platform=ANY(t.platforms)
    AND v.erased_at IS NULL))
 AND NOT EXISTS(SELECT FROM public.opc_content_versions v WHERE v.id=ANY(t.refs)
   AND (v.actor_id<>t.actor_id OR v.work_item_id IS DISTINCT FROM t.work_id OR NOT public.opc_content_allowed(t.actor_id,v.id)))
$$;

-- Reading never initialises a day. Filter against current permissions even during a write outage.
CREATE OR REPLACE FUNCTION public.growth_day_read(a uuid,b uuid,platform_filter text DEFAULT NULL,history date DEFAULT NULL,page_offset integer DEFAULT 0)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET jit=off SET search_path=pg_catalog,pg_temp AS $$
DECLARE ctx record; d date; result jsonb;
BEGIN
 SELECT * INTO ctx FROM public.growth_day_scope(a,b,statement_timestamp());
 d:=coalesce(history,ctx.day);
 IF page_offset IS NULL OR page_offset<0 OR page_offset%80<>0 OR platform_filter NOT IN ('youtube','instagram','tiktok','x') OR d>ctx.day THEN PERFORM public.growth_refuse('GROWTH_INPUT_INVALID'); END IF;
 WITH visible AS MATERIALIZED (
  SELECT t.*,left(coalesce(
   (SELECT ap.work_title FROM public.artifact_projects ap WHERE ap.actor_id=a AND ap.id=t.work_id),
   (SELECT sl.title FROM public.growth_plan_slots sl WHERE sl.id=t.slot_id AND sl.actor_id=a AND sl.business_id=b)),200) label,
   platform_filter IS NULL OR platform_filter=ANY(t.platforms) matches
  FROM public.growth_day_tasks t
  LEFT JOIN public.growth_day_facts(a,b,ctx.sid,ctx.tz) f ON d=ctx.day AND f.task_key=t.task_key
  WHERE t.actor_id=a AND t.business_id=b AND t.local_day=d AND t.status NOT IN ('withdrawn','replaced')
   AND CASE WHEN d<ctx.day THEN public.growth_day_history_allowed(t)
     ELSE t.platforms=f.platforms AND (t.status<>'done' OR f.status='done' AND t.event_id=f.event_id
      AND t.occurred_at=f.occurred_at) END
 ), page AS (
  SELECT *,row_number() OVER (ORDER BY (status IN ('failed','paused')) DESC,status='done',
    coalesce(manual_level,auto_level),due_on NULLS LAST,task_key COLLATE "C") AS pos
  FROM visible WHERE matches ORDER BY pos LIMIT 80 OFFSET page_offset
 ), counts AS (
  SELECT encode(sha256(convert_to(coalesce(string_agg(task_id::text||':'||revision::text,',' ORDER BY task_id),''),'utf8')),'hex') snapshot,
   count(*) FILTER(WHERE NOT simulated) total,count(*) FILTER(WHERE NOT simulated AND status='done') done,
   count(*) FILTER(WHERE NOT simulated AND matches) selected,count(*) FILTER(WHERE NOT simulated AND matches AND status='done') completed,
   count(*) FILTER(WHERE simulated AND matches) sims,count(*) FILTER(WHERE simulated AND matches AND status='done') simulated_done
  FROM visible
 )
 SELECT jsonb_build_object('businessId',b,'day',d,'zone',coalesce((SELECT zone FROM visible LIMIT 1),ctx.tz),
  'recorded',EXISTS(SELECT FROM visible),'global',jsonb_build_array(total,done),'selected',jsonb_build_array(selected,completed),
  'snapshot',snapshot,'nextOffset',CASE WHEN selected+sims>page_offset::bigint+80 THEN page_offset+80 END,
  'simulated',jsonb_build_array(sims,simulated_done),'tasks',coalesce((
    SELECT jsonb_agg(jsonb_build_object('taskKey',task_key,'label',label,'node',node,'platforms',platforms,'revision',revision,
      'slotId',slot_id,'workId',work_id,'publicationId',publication_id,'stageId',stage_id,
      'dueOn',due_on,'auto',auto_level,'manual',manual_level,'reason',reason,'remaining',remaining,
      'status',status,'simulated',simulated,'occurredAt',occurred_at)
      ORDER BY pos)
    FROM page),'[]')) INTO result FROM counts;
 IF octet_length(result::text)>200000 THEN PERFORM public.growth_refuse('GROWTH_INPUT_INVALID'); END IF;
 RETURN result;
END $$;

CREATE OR REPLACE FUNCTION public.growth_day_receipt(a uuid,b uuid,req uuid)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE r public.growth_requests; ctx record;
BEGIN
 SELECT * INTO ctx FROM public.growth_day_scope(a,b,statement_timestamp());
 SELECT * INTO r FROM public.growth_requests WHERE actor_id=a AND request_id=req;
 IF NOT FOUND THEN RETURN NULL; END IF;
 IF r.deleted OR r.business_id<>b OR NOT r.durable OR r.command NOT IN ('day_sync','day_priority')
   OR (r.command='day_priority' AND NOT EXISTS(SELECT FROM public.growth_day_tasks t
     JOIN public.growth_day_facts(a,b,ctx.sid,ctx.tz) f ON f.task_key=t.task_key AND f.platforms=t.platforms
     WHERE t.actor_id=a AND t.business_id=b AND t.task_id=r.object_ids[1]))
  THEN PERFORM public.growth_refuse('GROWTH_NOT_FOUND'); END IF;
 RETURN r.result;
END $$;

-- Scrub request payloads while task references can still be resolved.
CREATE OR REPLACE FUNCTION public.growth_day_erase(a uuid,b uuid,objects uuid[])
RETURNS void LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 UPDATE public.growth_requests SET deleted=true,business_id=NULL,command=NULL,input_hash=NULL,result=NULL,object_ids='{}',created_at=NULL
 WHERE actor_id=a AND business_id=b AND command IN ('day_sync','day_priority') AND (objects IS NULL OR object_ids && objects
   OR EXISTS(SELECT FROM public.growth_day_tasks t WHERE t.actor_id=a AND t.business_id=b AND t.refs && objects
    AND t.task_id=ANY(object_ids)));
 DELETE FROM public.growth_day_tasks WHERE actor_id=a AND business_id=b AND (objects IS NULL OR refs && objects);
END $$;
REVOKE ALL ON FUNCTION public.growth_day_history_allowed(public.growth_day_tasks),public.growth_day_take_stamp(),public.growth_day_receipt(uuid,uuid,uuid),
 public.growth_day_priority(integer,integer),public.growth_day_scope(uuid,uuid,timestamptz),
 public.growth_day_schedule_stamp(),public.growth_day_facts(uuid,uuid,uuid,text),public.growth_day_reconcile(uuid,uuid,uuid,text,date,timestamptz),
 public.growth_day_apply(uuid,jsonb),public.growth_day_read(uuid,uuid,text,date,integer),public.growth_day_erase(uuid,uuid,uuid[])
 FROM PUBLIC,anon,authenticated,service_role;


CREATE OR REPLACE FUNCTION public.growth_day_detach(a uuid,b uuid,w uuid,pl text,link uuid)
RETURNS void LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $$
DECLARE row_task public.growth_day_tasks; keep text[];
BEGIN
 FOR row_task IN SELECT * FROM public.growth_day_tasks t WHERE actor_id=a AND business_id=b
    AND pl=ANY(platforms) AND ((w IS NULL AND link=ANY(refs)) OR work_id=w)
    ORDER BY task_id FOR UPDATE
 LOOP
  UPDATE public.growth_requests SET deleted=true,business_id=NULL,command=NULL,input_hash=NULL,result=NULL,
    object_ids='{}',created_at=NULL WHERE actor_id=a AND business_id=b AND command='day_priority' AND row_task.task_id=ANY(object_ids);
  keep:=array_remove(row_task.platforms,pl);
  IF cardinality(keep)=0 OR row_task.node NOT IN ('start','final') THEN
   DELETE FROM public.growth_day_tasks WHERE task_id=row_task.task_id;
  ELSE
   UPDATE public.growth_day_tasks SET platforms=keep,manual_level=NULL,revision=revision+1,
    remaining=remaining-3,
    refs=ARRAY(SELECT DISTINCT x FROM unnest(row_task.refs) x WHERE x=ANY(
     array_remove(ARRAY[row_task.work_id,row_task.slot_id,row_task.stage_id,row_task.source_id,row_task.event_id,
     (SELECT source_version_id FROM public.opc_items WHERE work_item_id=row_task.work_id)],NULL))
     OR EXISTS(SELECT FROM public.growth_strategy_bindings l WHERE l.actor_id=a AND l.business_id=b AND l.platform=ANY(keep)
       AND l.id=ANY(row_task.refs) AND x IN (l.id,l.account_project_id,l.brand_version_id,l.effective_version_id)))
    WHERE task_id=row_task.task_id;
  END IF;
 END LOOP;
END $$;

CREATE OR REPLACE FUNCTION public.growth_day_before_loss()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE source uuid; b uuid;
BEGIN
 IF TG_TABLE_NAME='growth_strategy_bindings' THEN
  PERFORM public.growth_day_detach(OLD.actor_id,OLD.business_id,NULL,OLD.platform,OLD.id);
 ELSIF TG_TABLE_NAME='growth_work_targets' THEN
  PERFORM public.growth_day_detach(OLD.actor_id,OLD.business_id,OLD.work_item_id,OLD.platform,OLD.id);
 ELSIF TG_TABLE_NAME='growth_target_snapshots' THEN
  PERFORM public.growth_day_erase(OLD.actor_id,OLD.business_id,ARRAY[OLD.publication_id,OLD.id]);
 ELSE
  IF TG_TABLE_NAME='opc_work_ui' THEN source:=OLD.work_item_id;
  ELSE source:=OLD.id;
  END IF;
  FOR b IN SELECT DISTINCT business_id FROM public.growth_day_tasks WHERE actor_id=OLD.actor_id AND source=ANY(refs)
   UNION SELECT business_id FROM public.growth_requests WHERE actor_id=OLD.actor_id AND command='day_priority' AND source=ANY(object_ids)
  LOOP
   PERFORM public.growth_day_erase(OLD.actor_id,b,ARRAY[source]);
  END LOOP;
 END IF;
 IF TG_OP='DELETE' THEN RETURN OLD; END IF;
 RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION public.growth_day_before_loss(),public.growth_day_detach(uuid,uuid,uuid,text,uuid)
 FROM PUBLIC,anon,authenticated,service_role;
CREATE OR REPLACE TRIGGER day_binding BEFORE DELETE ON public.growth_strategy_bindings
 FOR EACH ROW EXECUTE FUNCTION public.growth_day_before_loss();
CREATE OR REPLACE TRIGGER day_target BEFORE DELETE ON public.growth_work_targets
 FOR EACH ROW EXECUTE FUNCTION public.growth_day_before_loss();
CREATE OR REPLACE TRIGGER day_snapshot BEFORE DELETE ON public.growth_target_snapshots
 FOR EACH ROW EXECUTE FUNCTION public.growth_day_before_loss();
CREATE OR REPLACE TRIGGER day_work BEFORE UPDATE OF deleted ON public.opc_work_ui
 FOR EACH ROW WHEN (NEW.deleted AND NOT OLD.deleted) EXECUTE FUNCTION public.growth_day_before_loss();
CREATE OR REPLACE TRIGGER day_content BEFORE UPDATE OF erased_at ON public.opc_content_versions
 FOR EACH ROW WHEN (NEW.erased_at IS NOT NULL AND OLD.erased_at IS NULL) EXECUTE FUNCTION public.growth_day_before_loss();
CREATE OR REPLACE TRIGGER day_version BEFORE UPDATE OF erased_at ON public.growth_platform_versions
 FOR EACH ROW WHEN (NEW.erased_at IS NOT NULL AND OLD.erased_at IS NULL) EXECUTE FUNCTION public.growth_day_before_loss();
CREATE OR REPLACE TRIGGER day_stage BEFORE DELETE ON public.growth_stages
 FOR EACH ROW EXECUTE FUNCTION public.growth_day_before_loss();
CREATE OR REPLACE TRIGGER day_publication BEFORE DELETE ON public.growth_publications
 FOR EACH ROW EXECUTE FUNCTION public.growth_day_before_loss();

CREATE OR REPLACE FUNCTION public.growth_position_erasure(a uuid, projects uuid[], versions uuid[])
 RETURNS void
 LANGUAGE plpgsql
 SET search_path TO 'public', 'pg_temp'
AS $function$
BEGIN
 PERFORM public.growth_day_detach(a,l.business_id,NULL,l.platform,l.id)
 FROM public.growth_strategy_bindings l WHERE l.actor_id=a AND (l.account_project_id=ANY(projects)
  OR l.brand_version_id=ANY(versions) OR l.effective_version_id=ANY(versions) OR l.root_version_id=ANY(versions)
  OR l.base_version_id=ANY(versions));
 PERFORM public.growth_day_erase(a,owner.id,ARRAY(SELECT x FROM unnest(projects||versions) x
  WHERE NOT EXISTS (SELECT FROM opc_accounts ac WHERE ac.project_id=x AND ac.actor_id=a)))
 FROM opc_businesses owner WHERE owner.actor_id=a;

 -- Capture links before any cascades or automatic trial withdrawals.
 PERFORM growth_plan_erase(a,growth_plan_sources(a,projects,versions));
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
CREATE OR REPLACE FUNCTION public.account_erasure_body_remaining(p_profile_id uuid)
 RETURNS bigint
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
-- 0338 account results proof

-- 0232 account name proof

-- R9 account proof

DECLARE entry record; n bigint; total bigint:=(SELECT count(*) FROM growth_day_tasks WHERE actor_id=p_profile_id)+(SELECT count(*) FROM growth_plan_changes WHERE actor_id=p_profile_id)
  +(SELECT count(*) FROM opc_work_ui WHERE actor_id=p_profile_id AND reminder_on IS NOT NULL)
  +(SELECT count(*) FROM growth_target_snapshots WHERE actor_id=p_profile_id)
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
CREATE OR REPLACE FUNCTION public.publish_monitor_erasure_remaining(a uuid)
 RETURNS bigint
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
 SELECT (SELECT count(*) FROM growth_plan_changes WHERE actor_id=a)+(SELECT count(*) FROM growth_day_tasks WHERE actor_id=a)
  +(SELECT count(*) FROM growth_target_snapshots WHERE actor_id=a)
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
 FOREACH t IN ARRAY ARRAY['growth_day_tasks','growth_plan_changes','growth_target_snapshots','growth_platform_versions','growth_work_targets','growth_work_origins','growth_tries','growth_lessons','growth_publications','growth_plan_slots','growth_goals','growth_stages',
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

 PERFORM growth_plan_erase(p_profile_id,NULL);
 DELETE FROM growth_target_snapshots WHERE actor_id=p_profile_id;
 DELETE FROM growth_day_tasks WHERE actor_id=p_profile_id;
 DELETE FROM growth_requests WHERE actor_id=p_profile_id AND command IN ('day_sync','day_priority');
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
COMMIT;
