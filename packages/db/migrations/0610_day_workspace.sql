-- Today's tasks, local workspace only. Repeatable, no grants or backfill.
-- Disable writes first on rollback. Retain task evidence and durable receipts.
BEGIN;
SET LOCAL lock_timeout = '5s';

CREATE OR REPLACE FUNCTION public.growth_position_erasure(a uuid, projects uuid[], versions uuid[])
 RETURNS void
 LANGUAGE plpgsql
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE link record;
BEGIN
 -- Sync receipts carry no work refs. Retire them with their active brand source.
 PERFORM public.growth_day_erase(a,o.id,NULL) FROM public.opc_businesses o
 WHERE o.actor_id=a AND o.current_source_version_id=ANY(versions);
 -- The source may be withdrawn before its binding is deleted. Keep other
 -- platforms even if the shared operation receipt becomes a tombstone.
 UPDATE growth_stages SET transition_basis='{"unavailable":true}'
 WHERE actor_id=a AND (transition_basis->>'brandVersionId')::uuid=ANY(versions);
 FOR link IN SELECT business_id,platform,id FROM growth_strategy_bindings
   WHERE actor_id=a AND (account_project_id=ANY(projects) OR effective_version_id=ANY(versions)
    OR root_version_id=ANY(versions) OR base_version_id=ANY(versions))
   -- A paused platform awaiting positioning review has no current binding.
   -- Match such rows only on actual account removal, not on a version change.
   UNION ALL SELECT business_id,platform,NULL::uuid FROM opc_accounts
    WHERE actor_id=a AND project_id=ANY(projects)
 LOOP
  UPDATE growth_stages SET transition_basis=jsonb_set(transition_basis,ARRAY['rows',link.platform],'{"unavailable":true}')
   WHERE actor_id=a AND business_id=link.business_id
    AND transition_basis->'rows'->link.platform->'bindingId'=coalesce(to_jsonb(link.id),'null'::jsonb);
 END LOOP;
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

CREATE OR REPLACE FUNCTION public.growth_day_before_loss()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'pg_temp'
AS $function$
DECLARE source uuid; b uuid;
BEGIN
 IF TG_TABLE_NAME='social_connections' THEN
  -- Keep evidence on closed days. Never replay a manual override for a disconnected account.
  IF OLD.business_id IS NOT NULL AND (TG_OP='DELETE' OR NEW.status IN ('deleting','disconnected')
     OR NEW.business_id IS DISTINCT FROM OLD.business_id OR NEW.account_project_id IS DISTINCT FROM OLD.account_project_id) THEN
   UPDATE public.growth_requests SET deleted=true,business_id=NULL,command=NULL,input_hash=NULL,result=NULL,
    object_ids='{}',created_at=NULL WHERE actor_id=OLD.actor_id AND business_id=OLD.business_id
    AND command='day_priority' AND OLD.id=ANY(object_ids);
   DELETE FROM public.growth_day_tasks WHERE actor_id=OLD.actor_id AND business_id=OLD.business_id
    AND day_end>statement_timestamp() AND OLD.id=ANY(refs);
  END IF;
 ELSIF TG_TABLE_NAME='growth_strategy_bindings' THEN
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
END $function$;

CREATE OR REPLACE TRIGGER day_connection BEFORE DELETE OR UPDATE OF status,business_id,account_project_id
 ON public.social_connections FOR EACH ROW EXECUTE FUNCTION public.growth_day_before_loss();

-- Only offer review tasks for publications accepted by growth_decide_review.
CREATE OR REPLACE FUNCTION public.growth_day_facts(a uuid, b uuid, sid uuid, tz text)
 RETURNS TABLE(task_key text, stage_id uuid, slot_id uuid, work_id uuid, publication_id uuid, platforms text[], node text, source_id uuid, source_version bigint, refs uuid[], simulated boolean, due_on date, remaining integer, status text, event_id uuid, event_version bigint, occurred_at timestamp with time zone)
 LANGUAGE sql
 STABLE
 SET jit TO 'off'
 SET search_path TO 'pg_catalog', 'pg_temp'
AS $function$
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
  i.base,i.src,v.id,(SELECT s.version FROM public.growth_platform_versions s WHERE s.id=t.selected_id AND s.target_id=t.id),v.status,v.created_at,t.id::text||'/'||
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
 SELECT i.*,p.id pub,p.created_at,p.platform,p.simulated,p.revision,p.state,p.simulation_batch,p.content_version_id content,coalesce(p.job_id,snap.id) job,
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
FROM finals i JOIN public.growth_platform_versions v ON v.target_id=i.target AND v.status='final' AND v.version<i.ver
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
-- Canvas snapshots have receipts but growth_decide_review cannot accept a decision for them.
FROM pubs p WHERE p.state='published' AND p.simulation_batch IS NULL
$function$;

-- Materialize the authorized rows once per list. Each page keeps its original size and snapshot.
CREATE OR REPLACE FUNCTION public.growth_day_pages(a uuid, b uuid, platform_filter text DEFAULT NULL::text, history date DEFAULT NULL::date, page_offset integer DEFAULT NULL)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET jit TO 'off'
 SET search_path TO 'pg_catalog', 'pg_temp'
AS $function$
DECLARE ctx record; d date; result jsonb;
BEGIN
 SELECT * INTO ctx FROM public.growth_day_scope(a,b,statement_timestamp());
 d:=coalesce(history,ctx.day);
 IF page_offset<0 OR page_offset%80<>0 OR platform_filter NOT IN ('youtube','instagram','tiktok','x') OR d>ctx.day THEN PERFORM public.growth_refuse('GROWTH_INPUT_INVALID'); END IF;
 WITH current_facts AS MATERIALIZED (
  SELECT * FROM public.growth_day_facts(a,b,ctx.sid,ctx.tz) WHERE d=ctx.day
 ), visible AS MATERIALIZED (
  SELECT t.*,left(coalesce(
   (SELECT ap.work_title FROM public.artifact_projects ap WHERE ap.actor_id=a AND ap.id=t.work_id),
   (SELECT sl.title FROM public.growth_plan_slots sl WHERE sl.id=t.slot_id AND sl.actor_id=a AND sl.business_id=b)),200) label,
   platform_filter IS NULL OR platform_filter=ANY(t.platforms) matches
  FROM public.growth_day_tasks t
  LEFT JOIN current_facts f ON f.task_key=t.task_key
  WHERE t.actor_id=a AND t.business_id=b AND t.local_day=d AND t.status NOT IN ('withdrawn','replaced')
   AND CASE WHEN d<ctx.day THEN public.growth_day_history_allowed(t)
     ELSE t.platforms=f.platforms AND (t.status<>'done' OR f.status='done' AND t.event_id=f.event_id
      AND t.occurred_at=f.occurred_at) END
 ), ranked AS MATERIALIZED (
  SELECT *,row_number() OVER (ORDER BY (status IN ('failed','paused')) DESC,status='done',
    coalesce(manual_level,auto_level),due_on NULLS LAST,task_key COLLATE "C") AS pos
  FROM visible WHERE matches
 ), counts AS (
  SELECT encode(sha256(convert_to(coalesce(string_agg(task_id::text||':'||revision::text,',' ORDER BY task_id),''),'utf8')),'hex') snapshot,
   count(*) FILTER(WHERE NOT simulated) total,count(*) FILTER(WHERE NOT simulated AND status='done') done,
   count(*) FILTER(WHERE NOT simulated AND matches) selected,count(*) FILTER(WHERE NOT simulated AND matches AND status='done') completed,
   count(*) FILTER(WHERE simulated AND matches) sims,count(*) FILTER(WHERE simulated AND matches AND status='done') simulated_done
  FROM visible
 )
 SELECT jsonb_agg(jsonb_build_object('businessId',b,'day',d,'zone',coalesce((SELECT zone FROM visible LIMIT 1),ctx.tz),
  'recorded',EXISTS(SELECT FROM visible),'global',jsonb_build_array(total,done),'selected',jsonb_build_array(selected,completed),
  'snapshot',snapshot,'nextOffset',CASE WHEN selected+sims>off+80 THEN off+80 END,
  'simulated',jsonb_build_array(sims,simulated_done),'tasks',coalesce((
    SELECT jsonb_agg(jsonb_build_object('taskKey',task_key,'label',label,'node',node,'platforms',platforms,'revision',revision,
      'slotId',slot_id,'workId',work_id,'publicationId',publication_id,'stageId',stage_id,
      'dueOn',due_on,'auto',auto_level,'manual',manual_level,'reason',reason,'remaining',remaining,
      'status',status,'simulated',simulated,'occurredAt',occurred_at,
      'canvasReceipt',simulated AND node IN ('publish','schedule') AND EXISTS(
        SELECT FROM public.growth_target_snapshots s WHERE s.actor_id=a AND s.business_id=b
         AND s.publication_id=ranked.publication_id AND s.work_item_id=ranked.work_id))
      ORDER BY pos)
    FROM ranked WHERE pos>off AND pos<=off+80),'[]')) ORDER BY off) INTO result
 FROM counts CROSS JOIN LATERAL generate_series(coalesce(page_offset,0)::bigint,
   coalesce(page_offset,greatest(selected+sims-1,0)),80) off;
 IF EXISTS(SELECT FROM jsonb_array_elements(result) part WHERE octet_length(part::text)>200000) THEN PERFORM public.growth_refuse('GROWTH_INPUT_INVALID'); END IF;
 RETURN result;
END $function$;

CREATE OR REPLACE FUNCTION public.growth_day_read(a uuid, b uuid, platform_filter text DEFAULT NULL::text, history date DEFAULT NULL::date, page_offset integer DEFAULT 0)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET jit TO 'off'
 SET search_path TO 'pg_catalog', 'pg_temp'
AS $function$
BEGIN
 IF page_offset IS NULL THEN PERFORM public.growth_refuse('GROWTH_INPUT_INVALID'); END IF;
 RETURN public.growth_day_pages(a,b,platform_filter,history,page_offset)->0;
END $function$;

REVOKE ALL ON FUNCTION public.growth_day_pages(uuid,uuid,text,date,integer) FROM PUBLIC,anon,authenticated,service_role;
COMMIT;
