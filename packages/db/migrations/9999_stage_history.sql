-- Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved.
-- F5a: additive reads only. No changes to growth_summary, existing callers, writes or stored data.
-- Repeatable (replace + explicit grants). Roll back by disabling callers, revoking the four grants
-- and dropping the entry points before their private helpers. No data rollback required.
BEGIN;

-- Only the list can omit the stage (first page). Its cursor is a stage of the same actor and brand.
CREATE OR REPLACE FUNCTION public.stage_history_scope(a uuid,b uuid,sid uuid,first_page boolean DEFAULT false)
RETURNS public.growth_stages LANGUAGE plpgsql STABLE SET search_path=pg_catalog,pg_temp AS $$
DECLARE s public.growth_stages;
BEGIN
 IF NOT public.publish_monitor_actor_open(a) OR NOT EXISTS (
   SELECT FROM public.opc_businesses WHERE actor_id=a AND id=b AND archived_at IS NULL AND erased_at IS NULL
 ) THEN PERFORM public.growth_refuse('GROWTH_NOT_FOUND'); END IF;
 IF first_page AND sid IS NULL THEN RETURN NULL; END IF;
 SELECT * INTO s FROM public.growth_stages WHERE actor_id=a AND business_id=b AND id=sid;
 IF NOT FOUND THEN PERFORM public.growth_refuse('GROWTH_NOT_FOUND'); END IF;
 RETURN s;
END $$;

CREATE OR REPLACE FUNCTION public.stage_history_header(s public.growth_stages)
RETURNS jsonb LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT jsonb_build_object('id',s.id,'number',s.number,'revision',s.revision,'planRevision',s.plan_revision,
  'startsOn',s.starts_on,'endExclusive',s.starts_on+28,'timeZone',s.time_zone,
  'today',d,'ended',d>=s.starts_on+28)
 FROM (SELECT (statement_timestamp() AT TIME ZONE s.time_zone)::date d) local_day
$$;

CREATE OR REPLACE FUNCTION public.stage_history_list(a uuid,b uuid,p_cursor uuid DEFAULT NULL,p_limit integer DEFAULT 20)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE cursor_stage public.growth_stages:=public.stage_history_scope(a,b,p_cursor,true);
BEGIN
 IF p_limit IS NULL OR p_limit NOT BETWEEN 1 AND 100 THEN PERFORM public.growth_refuse('GROWTH_INPUT_INVALID'); END IF;
 RETURN (WITH page AS (
   SELECT s,row_number() OVER (ORDER BY s.number DESC) n FROM public.growth_stages s
   WHERE s.actor_id=a AND s.business_id=b AND (p_cursor IS NULL OR s.number<cursor_stage.number)
   ORDER BY s.number DESC LIMIT p_limit+1
  )
  SELECT jsonb_build_object('businessId',b,'asOf',statement_timestamp(),
   'rows',coalesce(jsonb_agg(public.stage_history_header(s) ORDER BY n) FILTER (WHERE n<=p_limit),'[]'),
   'nextCursor',CASE WHEN count(*)>p_limit THEN (array_agg((s).id ORDER BY n))[p_limit] END)
  FROM page);
END $$;

-- Both lookups include the original versions even when the receipt was purged.
-- No historical actual is inferred from today's readings.
CREATE OR REPLACE FUNCTION public.stage_history_goals(s public.growth_stages)
RETURNS jsonb LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT coalesce(jsonb_agg(jsonb_build_object('id',g.id,'platform',g.platform,'version',g.version,
  'weeks',g.weeks,'source',g.source,'confirmedAt',g.confirmed_at,'positioningVersionId',g.positioning_version_id,
  'rates',g.engagement_rates,'current',g.latest) ORDER BY platform,version DESC),'[]')
 FROM (SELECT *,version=max(version) OVER (PARTITION BY platform) latest FROM public.growth_goals
  WHERE actor_id=s.actor_id AND business_id=s.business_id AND stage_id=s.id) g
$$;

-- A missing receipt is unknown, including for an in-flight command. Never match by value.
-- With no local request id return saved results for this stage only. Whitelist result identifiers,
-- and resolve each one against the actual immutable goal, not the latest version.
CREATE OR REPLACE FUNCTION public.stage_history_receipts(a uuid,b uuid,sid uuid,p_request uuid DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE s public.growth_stages:=public.stage_history_scope(a,b,sid);
BEGIN
 RETURN jsonb_build_object('businessId',b,'stage',public.stage_history_header(s),'asOf',statement_timestamp(),
  'goals',public.stage_history_goals(s),'receipts',(
   SELECT coalesce(jsonb_agg(jsonb_build_object('requestId',r.request_id,'stageId',s.id,
    'revision',r.result->'revision','goals',matched.ids) ORDER BY r.created_at DESC,r.request_id),'[]')
   FROM public.growth_requests r CROSS JOIN LATERAL (
    SELECT jsonb_agg(jsonb_build_object('id',g.id,'platform',g.platform,'version',g.version) ORDER BY g.platform) ids
    FROM public.growth_goals g
    WHERE g.actor_id=a AND g.business_id=b AND g.stage_id=s.id
     AND (r.result->'goals') @> jsonb_build_array(jsonb_build_object('id',g.id,'platform',g.platform,'version',g.version))
   ) matched
   WHERE r.actor_id=a AND r.business_id=b AND r.command='accept_goals' AND r.result->>'stageId'=s.id::text
    AND (p_request IS NULL OR r.request_id=p_request) AND jsonb_typeof(r.result->'revision')='number'
    AND matched.ids IS NOT NULL AND jsonb_array_length(matched.ids)=jsonb_array_length(r.result->'goals')));
END $$;

-- Match growth_post_counts' two identity passes. Use internal ids only, never links, excerpts
-- or provider keys. Cut off observations individually: a later partial capture cannot erase a 0.
CREATE OR REPLACE FUNCTION public.stage_history_samples(s public.growth_stages,cutoff timestamptz)
RETURNS TABLE(post_id uuid,connection_id uuid,account_project_id uuid,platform text,posted_at timestamptz,
 metric text,reach numeric,likes numeric,comments numeric,shares numeric,observed_at jsonb,has_snapshot boolean)
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 WITH own AS (
  SELECT DISTINCT ON (c.platform,p.platform_post_id) p.id,c.id cid,c.account_project_id,c.platform,p.posted_at,
   coalesce(p.post_url,p.platform_post_id) link,p.source,CASE WHEN c.platform='x' THEN 'impressions' ELSE 'views' END k
  FROM public.social_connections c JOIN public.social_posts p ON p.connection_id=c.id AND p.actor_id=c.actor_id
  WHERE c.actor_id=s.actor_id AND c.business_id=s.business_id AND c.role='own' AND c.platform IN ('instagram','tiktok','youtube','x')
   AND NOT p.work_erased
   AND NOT EXISTS(SELECT FROM public.growth_publications g WHERE g.post_id=p.id AND g.simulated)
  ORDER BY c.platform,p.platform_post_id,p.source='manual',p.updated_at DESC,p.id
 ), candidates AS (
  -- Prune whole link groups only. An out-of-window platform row must still beat a
  -- manual duplicate in the window, and a dated row can defeat an undated one.
  SELECT o.*,o.posted_at IS NULL OR (o.posted_at<=cutoff AND
    (o.posted_at AT TIME ZONE s.time_zone)::date BETWEEN s.starts_on AND s.starts_on+27) relevant
  FROM own o
 ), counts AS (
  SELECT o.*,(m.vals->>o.k)::numeric n,(m.vals->>'likes')::numeric l,(m.vals->>'comments')::numeric cm,
   (m.vals->>'shares')::numeric sh,coalesce(m.times,'{}') times,m.seen
  FROM (SELECT c.*,bool_or(c.relevant) OVER (PARTITION BY c.platform,c.link) needed FROM candidates c) o
  CROSS JOIN LATERAL (
   SELECT jsonb_object_agg(kv.key,kv.value ORDER BY snap.captured_on) FILTER (WHERE kv.key IS NOT NULL) vals,
    jsonb_object_agg(kv.key,snap.captured_at ORDER BY snap.captured_on) FILTER (WHERE kv.key IS NOT NULL) times,
    count(*)>0 seen
   FROM public.social_metric_snapshots snap LEFT JOIN LATERAL jsonb_each(snap.metrics) kv
    ON kv.key IN (o.k,'likes','comments','shares') AND jsonb_typeof(kv.value)='number' AND kv.value>='0'::jsonb
   WHERE snap.post_id=o.id AND snap.actor_id=s.actor_id AND snap.captured_at<=cutoff
  ) m WHERE o.needed
 ), unique_posts AS (
  SELECT DISTINCT ON (q.platform,q.link) q.* FROM counts q
  ORDER BY q.platform,q.link,q.source='manual',q.n DESC NULLS LAST,q.id
 )
 SELECT u.id,u.cid,u.account_project_id,u.platform,u.posted_at,u.k,u.n,u.l,u.cm,u.sh,u.times,u.seen
 FROM unique_posts u WHERE u.relevant
$$;

CREATE OR REPLACE FUNCTION public.stage_history_posts(a uuid,b uuid,sid uuid,p_cutoff timestamptz DEFAULT NULL)
RETURNS TABLE(post_id uuid,connection_id uuid,account_project_id uuid,platform text,posted_at timestamptz,
 metric text,reach numeric,likes numeric,comments numeric,shares numeric,observed_at jsonb,has_snapshot boolean)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE s public.growth_stages:=public.stage_history_scope(a,b,sid);
BEGIN
 RETURN QUERY SELECT p.* FROM public.stage_history_samples(s,least(p_cutoff,statement_timestamp())) p
 WHERE p.posted_at IS NOT NULL ORDER BY p.posted_at,p.post_id;
END $$;

-- The daily series is an input to the existing platformActual/goalProgress calculations.
-- Keep the underlying posts for same-day comparisons. Unplaceable evidence is uncertainty,
-- not a completion. Today's task history is unavailable on the legacy schema.
CREATE OR REPLACE FUNCTION public.stage_history_detail(a uuid,b uuid,sid uuid)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE s public.growth_stages:=public.stage_history_scope(a,b,sid);
BEGIN
 RETURN (WITH samples AS MATERIALIZED (
   SELECT * FROM public.stage_history_samples(s,statement_timestamp())
  ), posts AS (
   SELECT p.*,(p.posted_at AT TIME ZONE s.time_zone)::date AS day FROM samples p WHERE p.posted_at IS NOT NULL
  ), days AS (
   SELECT platform,metric,day,count(*) n,count(*)-count(reach) unread,sum(reach) value
   FROM posts GROUP BY platform,metric,day
  ), connections AS (
   SELECT c.id,c.platform,c.account_project_id,c.status,c.last_success_at,c.consent_read,
    CASE WHEN c.refresh_cursor IS NULL THEN (c.last_success_at AT TIME ZONE s.time_zone)::date-1 END read_through
   FROM public.social_connections c WHERE c.business_id=b AND c.actor_id=a AND c.role='own'
    AND c.status<>'deleting' AND c.platform IN ('instagram','tiktok','youtube','x')
  ), slots AS (
   SELECT * FROM public.growth_plan_slots WHERE actor_id=a AND business_id=b
  ), publications AS (
   SELECT g.id,g.platform,g.work_item_id,g.post_id,g.state,g.simulated,g.revision,g.source,
    -- Unknown is not an actual. Bound it by the job's intended send time. If the
    -- job is gone there is no evidence to rule this stage out.
    g.state='unknown' AND NOT g.simulated AND g.post_id IS NULL AND (j.id IS NULL OR
     (coalesce(j.scheduled_at,j.dispatched_at,j.created_at) AT TIME ZONE s.time_zone)::date
       BETWEEN s.starts_on AND s.starts_on+27) unresolved,
    l.stage_id planned,coalesce(p.posted_at,g.published_at) published,
    CASE WHEN g.state='published' AND NOT g.simulated AND coalesce(p.posted_at,g.published_at)<=statement_timestamp()
     THEN (SELECT x.id FROM public.growth_stages x
      WHERE x.actor_id=a AND x.business_id=b AND (coalesce(p.posted_at,g.published_at) AT TIME ZONE x.time_zone)::date
       BETWEEN x.starts_on AND x.starts_on+27 ORDER BY x.number DESC LIMIT 1) END actual
   FROM public.growth_publications g LEFT JOIN slots l ON l.work_item_id=g.work_item_id
   LEFT JOIN public.social_publish_jobs j ON j.id=g.job_id AND j.actor_id=a AND j.business_id=b AND g.state='unknown'
   LEFT JOIN public.social_posts p ON p.id=g.post_id AND p.actor_id=a AND NOT p.work_erased
   WHERE g.actor_id=a AND g.business_id=b
  ), waiting AS (
   SELECT platform,CASE WHEN actual=sid THEN (published AT TIME ZONE s.time_zone)::date END AS day,count(*) n
   FROM publications WHERE unresolved OR (actual=sid AND post_id IS NULL)
   GROUP BY 1,2
  ), trials AS (
   SELECT t.*,src.simulated simulated_source,res.simulated simulated_result
   FROM public.growth_tries t LEFT JOIN publications src ON src.id=t.publication_id
   LEFT JOIN publications res ON res.id=t.result_publication_id
   WHERE t.actor_id=a AND t.business_id=b AND (src.planned=sid OR src.actual=sid OR EXISTS (
    SELECT FROM slots l WHERE l.stage_id=sid AND (l.id=t.target_slot_id OR l.work_item_id=t.target_work_item_id)))
  )
  SELECT jsonb_build_object('businessId',b,'asOf',statement_timestamp(),'stage',public.stage_history_header(s),
   'today',(statement_timestamp() AT TIME ZONE s.time_zone)::date,'daysFrom',s.starts_on,'dailyTasks',NULL,
   'goals',public.stage_history_goals(s),
   'slots',coalesce((SELECT jsonb_agg(jsonb_build_object('id',l.id,'revision',l.revision,'platforms',l.platforms,
    'plannedOn',l.planned_on,'direction',l.direction,'title',l.title,'state',l.state,'workItemId',l.work_item_id)
    ORDER BY l.planned_on,l.id) FROM slots l WHERE l.stage_id=sid),'[]'),
   'posts',coalesce((SELECT jsonb_agg(jsonb_build_object('id',post_id,'connectionId',connection_id,
    'accountProjectId',account_project_id,'platform',platform,'postedAt',posted_at,'metric',metric,'reach',reach,
    'likes',likes,'comments',comments,'shares',shares,'observedAt',observed_at,'hasSnapshot',has_snapshot)
    ORDER BY posted_at,post_id) FROM posts),'[]'),
   'days',coalesce((SELECT jsonb_agg(jsonb_build_object('platform',platform,'metric',metric,'on',day,'posts',n,
    'unread',unread,'value',value) ORDER BY day,platform) FROM days),'[]'),
   'connections',coalesce((SELECT jsonb_agg(jsonb_build_object('id',id,'platform',platform,'accountProjectId',account_project_id,
    'status',status,'consentRead',consent_read,'lastSuccessAt',last_success_at,'readThrough',read_through)
    ORDER BY platform,id) FROM connections),'[]'),
   'undated',coalesce((SELECT jsonb_agg(jsonb_build_object('platform',platform,'posts',n) ORDER BY platform)
    FROM (SELECT platform,count(*) n FROM samples WHERE posted_at IS NULL GROUP BY platform) u),'[]'),
   'waiting',coalesce((SELECT jsonb_agg(jsonb_build_object('platform',platform,'on',day,'publications',n)
    ORDER BY platform,day) FROM waiting),'[]'),
   'publications',coalesce((SELECT jsonb_agg(jsonb_build_object('id',id,'revision',revision,'platform',platform,
    'workItemId',work_item_id,'source',source,'state',state,'simulated',simulated,'postId',post_id,
    'publishedAt',published,'plannedStageId',planned,'actualStageId',actual)
    ORDER BY published,id) FROM publications WHERE planned=sid OR actual=sid OR unresolved),'[]'),
   'tries',coalesce((SELECT jsonb_agg(jsonb_build_object('id',t.id,'revision',t.revision,'platform',t.platform,
    'variable',t.variable,'change',t.change,'metric',t.metric,'state',t.state,'sourceDeleted',t.source_deleted,
    'publicationId',t.publication_id,'targetSlotId',t.target_slot_id,'targetWorkItemId',t.target_work_item_id,
    'lessonId',t.lesson_id,'outcome',t.outcome,'carriedOut',t.carried_out,'resultPublicationId',t.result_publication_id,
    'decidedAt',t.decided_at,'simulatedSource',t.simulated_source,'simulatedResult',t.simulated_result,
    'basis',CASE WHEN NOT t.source_deleted AND t.basis<>'{}' THEN jsonb_build_object('asOf',t.basis->'asOf',
     'comparedPosts',t.basis->'comparedPosts','watchedVideo',t.basis->'watchedVideo','facts',t.basis->'facts') END)
    ORDER BY t.decided_at,t.id) FROM trials t),'[]')));
END $$;

REVOKE ALL ON FUNCTION public.stage_history_scope(uuid,uuid,uuid,boolean),
 public.stage_history_samples(public.growth_stages,timestamptz),public.stage_history_goals(public.growth_stages),public.stage_history_header(public.growth_stages),
 public.stage_history_list(uuid,uuid,uuid,integer),public.stage_history_receipts(uuid,uuid,uuid,uuid),
 public.stage_history_posts(uuid,uuid,uuid,timestamptz),public.stage_history_detail(uuid,uuid,uuid)
 FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.stage_history_list(uuid,uuid,uuid,integer),public.stage_history_receipts(uuid,uuid,uuid,uuid),
 public.stage_history_posts(uuid,uuid,uuid,timestamptz),public.stage_history_detail(uuid,uuid,uuid)
 TO service_role;
COMMIT;
