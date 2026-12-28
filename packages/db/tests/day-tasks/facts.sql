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
  AND public.opc_source_allowed(a,i.source_version_id) AND (c.id IS NULL OR public.opc_content_allowed(a,c.id))
), items AS MATERIALIZED (
 SELECT s.stage,s.slot,s.w,s.rev::bigint,s.due,s.plats,s.deps,
   coalesce(s.stage,w.w)::text||'/'||s.slot::text base,w.body,w.ver,w.final,w.saved,w.batch,w.src
 FROM slots s LEFT JOIN works w USING(w) WHERE s.w IS NULL OR w.w IS NOT NULL
 UNION ALL
 SELECT NULL,NULL,w.w,w.reminder_rev,w.reminder,ARRAY[w.plat],ARRAY[w.acct,w.binding],w.w::text,w.body,w.ver,w.final,w.saved,w.batch,w.src
 FROM works w WHERE NOT EXISTS(SELECT FROM public.growth_plan_slots s WHERE s.work_item_id=w.w)
), pubs AS MATERIALIZED (
 SELECT i.*,p.id pub,p.created_at,p.platform,p.simulated,p.revision,p.state,p.content_version_id content,p.job_id job,
  j.scheduled_at,j.schedule_confirmed_at,j.state job_state,
  -- growth_sync_job can fall back to scheduled_at or dispatch time. Neither proves when the post went live.
  CASE WHEN p.state='published' THEN CASE WHEN p.source='manual' THEN coalesce(post.posted_at,p.published_at) ELSE post.posted_at END END sent,
  t.id decision,t.decided_at,t.revision trial_rev,
  i.base||'/'||p.platform||'/'||p.id::text||CASE WHEN p.simulated THEN '/sim' ELSE '/real' END prefix,
  array_remove(ARRAY[l.account_project_id,l.id,l.brand_version_id,l.effective_version_id,i.stage,i.slot,i.w,i.src,
    p.id,p.content_version_id,p.copy_version_id,p.job_id,p.connection_id,p.post_id],NULL) links
 FROM items i JOIN public.growth_publications p ON p.actor_id=a AND p.business_id=b AND p.work_item_id=i.w
 JOIN bindings l ON l.platform=p.platform AND l.platform=ANY(i.plats)
 LEFT JOIN public.social_publish_jobs j ON j.id=p.job_id AND j.actor_id=a AND j.business_id=b AND j.work_item_id=i.w
 LEFT JOIN public.social_connections conn ON conn.id=p.connection_id AND conn.actor_id=a AND conn.business_id=b
   AND conn.account_project_id=l.account_project_id AND conn.platform=p.platform AND conn.role='own'
   AND conn.status IN ('connected','reauth_required','quarantined')
 LEFT JOIN public.social_posts post ON post.id=p.post_id AND post.actor_id=a AND post.connection_id=conn.id AND NOT post.work_erased
 LEFT JOIN LATERAL (SELECT tr.* FROM public.growth_tries tr WHERE tr.actor_id=a AND tr.business_id=b AND tr.publication_id=p.id
    AND tr.platform=p.platform AND NOT tr.source_deleted AND tr.state<>'withdrawn' ORDER BY tr.decided_at,tr.id LIMIT 1) t ON true
 WHERE p.state<>'cancelled' AND (p.simulated OR conn.id IS NOT NULL)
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
 array_remove(i.deps||ARRAY[i.stage,i.slot,i.w,i.src,i.body],NULL),false,i.due,1+3*cardinality(i.plats),
 CASE WHEN i.final='final' THEN 'done' ELSE 'open' END,i.body,i.ver,i.saved
FROM items i WHERE i.w IS NOT NULL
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
WHERE i.batch>0 AND public.opc_content_allowed(a,v.id) AND EXISTS(
 SELECT FROM closed_days t WHERE v.created_at>=t.day_start AND v.created_at<t.day_end)
UNION ALL
-- No unconfirmed draft, missing connection, or simulated receipt can finish the real preparation step.
SELECT i.base||'/'||l.platform||'/'||i.body||'/prepare',i.stage,i.slot,i.w,NULL,ARRAY[l.platform],
 'schedule',i.body,i.ver,array_remove(ARRAY[i.stage,i.slot,i.w,i.src,i.body,l.id,l.account_project_id],NULL),
 false,i.due,3,'open',NULL,NULL,NULL
FROM items i JOIN bindings l ON l.platform=ANY(i.plats)
WHERE i.final='final' AND EXISTS(SELECT FROM public.social_connections c WHERE c.actor_id=a AND c.business_id=b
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
