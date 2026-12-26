-- Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved.
-- WORKSPACE-V3: one read for the new workspace's frame (left column, platform cards, this month's numbers) over all of the user's brands.
-- Read only: names, the latest follower number and what went out this calendar month. The rules that decide which posts count and which number a
-- post has are the ones of growth_summary (0579); packages/db/tests/growth-loop/workspace-local.mjs holds the two together.
-- Compatibility: a new function only; nothing existing changes and old code never calls it.
-- Repeatable: CREATE OR REPLACE plus REVOKE/GRANT. Recovery: DROP FUNCTION public.workspace_v3_summary(uuid). No data is written.
BEGIN;
SET LOCAL lock_timeout='5s';

CREATE OR REPLACE FUNCTION public.workspace_v3_summary(a uuid) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE result jsonb;
BEGIN
 IF NOT publish_monitor_actor_open(a) THEN RAISE EXCEPTION 'WORKSPACE_V3_ACCOUNT_CLOSED' USING ERRCODE='42501'; END IF;
 WITH brands AS MATERIALIZED (
  SELECT b.id,b.name,b.created_at,z.tz,(now() AT TIME ZONE z.tz)::date AS today,date_trunc('month',now() AT TIME ZONE z.tz)::date AS month
  FROM opc_businesses b CROSS JOIN LATERAL (
   -- The time zone the brand's stage is counted in, chosen as growth_summary does: the stage of today, else the next one, else the last one.
   SELECT coalesce((SELECT x.time_zone FROM (SELECT g.*,(now() AT TIME ZONE g.time_zone)::date AS t FROM growth_stages g WHERE g.business_id=b.id) x
    ORDER BY CASE WHEN x.t BETWEEN x.starts_on AND x.starts_on+27 THEN 0 WHEN x.t<x.starts_on THEN 1 ELSE 2 END,
     CASE WHEN x.t<x.starts_on THEN x.number ELSE -x.number END LIMIT 1),'UTC') AS tz) z
  WHERE b.actor_id=a AND b.erased_at IS NULL AND b.archived_at IS NULL
   AND (b.current_source_version_id IS NOT NULL OR EXISTS(SELECT 1 FROM opc_accounts o WHERE o.business_id=b.id AND o.actor_id=a AND o.erased_at IS NULL))
 ), accounts AS (
  -- One card per platform: the connected account when a brand has several there, else the first by name.
  SELECT DISTINCT ON (o.business_id,o.platform) o.business_id,o.platform,o.account_key,ui.display_name,c.id AS connection_id
  FROM brands b JOIN opc_accounts o ON o.business_id=b.id AND o.actor_id=a AND o.erased_at IS NULL AND o.platform IN ('instagram','tiktok','youtube','x')
  LEFT JOIN opc_account_ui ui ON ui.actor_id=a AND ui.account_project_id=o.project_id
  LEFT JOIN social_connections c ON c.account_project_id=o.project_id AND c.actor_id=a AND c.role='own'
   AND c.status IN ('connected','reauth_required','quarantined')
  ORDER BY o.business_id,o.platform,(c.id IS NULL),o.account_key
 ), reads AS (
  -- The day the platform's accounts were last read to their end. None while one of them was never read, or older posts are still being read:
  -- then no posts means "not known", not "none".
  SELECT c.business_id,c.platform,CASE WHEN bool_and(c.last_success_at IS NOT NULL AND c.refresh_cursor IS NULL)
   THEN min((c.last_success_at AT TIME ZONE b.tz)::date) END AS read_on
  FROM brands b JOIN social_connections c ON c.business_id=b.id AND c.actor_id=a AND c.role='own' AND c.status<>'deleting' GROUP BY 1,2
 ), fans AS (
  -- The newest follower number of the last 31 days, and the last one before this week began (Monday, looking back one week at most).
  SELECT x.business_id,x.platform,now_.value AS fans,CASE WHEN now_.captured_on>=wk.monday THEN now_.value-old_.value END AS week_new
  FROM accounts x JOIN brands b ON b.id=x.business_id CROSS JOIN LATERAL (SELECT date_trunc('week',b.today)::date AS monday) wk
  LEFT JOIN LATERAL (SELECT s.captured_on,(s.metrics->>'followers')::numeric AS value FROM social_metric_snapshots s
   WHERE s.connection_id=x.connection_id AND s.post_id IS NULL AND jsonb_typeof(s.metrics->'followers')='number' AND NOT 'followers'=ANY(s.missing_fields)
    AND s.captured_on>b.today-31 ORDER BY s.captured_on DESC LIMIT 1) now_ ON true
  LEFT JOIN LATERAL (SELECT (s.metrics->>'followers')::numeric AS value FROM social_metric_snapshots s
   WHERE s.connection_id=x.connection_id AND s.post_id IS NULL AND jsonb_typeof(s.metrics->'followers')='number' AND NOT 'followers'=ANY(s.missing_fields)
    AND s.captured_on<wk.monday AND s.captured_on>=wk.monday-7 ORDER BY s.captured_on DESC LIMIT 1) old_ ON true
 ), own AS (
  SELECT DISTINCT ON (c.business_id,c.platform,p.platform_post_id) c.business_id,c.platform,p.id,p.source,coalesce(p.post_url,p.platform_post_id) AS link,
   (p.posted_at AT TIME ZONE b.tz)::date AS on_day,
   (SELECT m.metrics->>CASE WHEN c.platform='x' THEN 'impressions' ELSE 'views' END FROM social_metric_snapshots m WHERE m.post_id=p.id
     AND m.metrics ? CASE WHEN c.platform='x' THEN 'impressions' ELSE 'views' END ORDER BY m.captured_on DESC LIMIT 1)::numeric AS reach,
   (SELECT m.metrics->>'likes' FROM social_metric_snapshots m WHERE m.post_id=p.id AND m.metrics ? 'likes' ORDER BY m.captured_on DESC LIMIT 1)::numeric AS likes,
   coalesce((SELECT g.work_item_id FROM growth_publications g WHERE g.post_id=p.id),p.work_item_id) AS work
  FROM brands b JOIN social_connections c ON c.business_id=b.id AND c.actor_id=a AND c.role='own' AND c.platform IN ('instagram','tiktok','youtube','x')
  JOIN social_posts p ON p.connection_id=c.id AND NOT p.work_erased AND p.posted_at>=(b.month-1)::timestamp AT TIME ZONE 'UTC'
  WHERE NOT EXISTS(SELECT 1 FROM growth_publications g WHERE g.post_id=p.id AND g.simulated)
  ORDER BY c.business_id,c.platform,p.platform_post_id,p.source='manual',p.updated_at DESC
 ), posts AS (
  SELECT DISTINCT ON (business_id,platform,link) business_id,platform,on_day,reach,likes,coalesce(work,id) AS work FROM own
  ORDER BY business_id,platform,link,source='manual',reach DESC NULLS LAST
 ), sent AS (
  SELECT s.* FROM posts s JOIN brands b ON b.id=s.business_id WHERE s.on_day BETWEEN b.month AND b.today
  UNION ALL
  -- Sent, but its numbers have not been found yet: it went out this month, and nothing is known about it.
  SELECT g.business_id,g.platform,(g.published_at AT TIME ZONE b.tz)::date,NULL,NULL,g.work_item_id FROM growth_publications g JOIN brands b ON b.id=g.business_id
  WHERE g.state='published' AND NOT g.simulated AND g.post_id IS NULL AND (g.published_at AT TIME ZONE b.tz)::date BETWEEN b.month AND b.today
 )
 SELECT coalesce(jsonb_agg(jsonb_build_object('id',b.id,'name',b.name,'asOf',b.today,
  'platforms',(SELECT coalesce(jsonb_agg(jsonb_build_object('platform',x.platform,'name',coalesce(x.display_name,x.account_key),
    'handle',CASE WHEN x.display_name IS NOT NULL AND x.display_name<>x.account_key THEN x.account_key END,'fans',f.fans,'weekNewFans',f.week_new,'readOn',r.read_on)
    ORDER BY array_position(ARRAY['instagram','tiktok','youtube','x'],x.platform)),'[]')
   FROM accounts x JOIN fans f USING(business_id,platform) LEFT JOIN reads r USING(business_id,platform) WHERE x.business_id=b.id),
  'sent',(SELECT coalesce(jsonb_agg(jsonb_build_object('work',s.work,'platform',s.platform,'on',s.on_day,'reach',s.reach,'likes',s.likes)
    ORDER BY s.on_day,s.platform,s.work),'[]') FROM sent s WHERE s.business_id=b.id)) ORDER BY b.created_at,b.id),'[]') INTO result FROM brands b;
 RETURN jsonb_build_object('brands',result);
END $$;

REVOKE ALL ON FUNCTION public.workspace_v3_summary(uuid) FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.workspace_v3_summary(uuid) TO service_role;
COMMIT;
