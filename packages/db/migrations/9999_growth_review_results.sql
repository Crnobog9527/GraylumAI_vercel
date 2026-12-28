-- Single publication review. Additive, read-only. Roll back by disabling the reader.
CREATE OR REPLACE FUNCTION public.growth_review_results(a uuid,b uuid,p_ids uuid[])
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE result jsonb;
BEGIN
 IF cardinality(p_ids) IS NULL OR cardinality(p_ids) NOT BETWEEN 1 AND 200
  THEN PERFORM growth_refuse('GROWTH_INPUT_INVALID'); END IF;
 IF NOT publish_monitor_actor_open(a) OR NOT EXISTS(SELECT 1 FROM opc_businesses WHERE id=b AND actor_id=a)
  THEN PERFORM growth_refuse('GROWTH_NOT_FOUND'); END IF;

 WITH requested AS (
  SELECT g.* FROM growth_publications g WHERE g.actor_id=a AND g.business_id=b AND g.id=ANY(p_ids)
    AND NOT g.simulated AND g.state='published'
 ), eligible AS (
  SELECT c.platform,p.id,p.platform_post_id,p.posted_at,p.source,p.updated_at,p.connection_id,
   coalesce(p.post_url,p.platform_post_id) AS link
  FROM social_connections c JOIN social_posts p ON p.connection_id=c.id AND p.actor_id=a
  WHERE c.actor_id=a AND c.business_id=b AND c.role='own' AND c.status IN ('connected','reauth_required','quarantined')
   AND c.platform IN (SELECT platform FROM requested) AND NOT p.work_erased
   AND NOT EXISTS(SELECT 1 FROM growth_publications g WHERE g.post_id=p.id AND g.simulated)
 ), own AS (
  SELECT DISTINCT ON (platform,platform_post_id) * FROM eligible
  ORDER BY platform,platform_post_id,source='manual',updated_at DESC,id
 ), needed AS (
  -- Ranking uses settled facts. Only expand snapshots for requested links or to break duplicate-link ties.
  SELECT o.platform,o.link FROM requested g
  JOIN eligible e ON e.id=g.post_id AND e.platform=g.platform AND e.connection_id=g.connection_id
  JOIN own o ON o.platform=e.platform AND o.platform_post_id=e.platform_post_id
  UNION
  SELECT platform,link FROM own GROUP BY platform,link HAVING count(*)>1
 ), counts AS (
  SELECT o.*,m.values,
   CASE WHEN o.platform='x' THEN m.values->'impressions' ELSE m.values->'views' END AS reach,
   CASE WHEN o.platform='x' THEN coalesce(f.day7->'public_metrics.impression_count',f.day7->'impressions',f.day7->'views')
    WHEN o.platform='tiktok' THEN coalesce(f.day7->'view_count',f.day7->'views') ELSE f.day7->'views' END AS settled
  FROM own o LEFT JOIN social_post_facts f ON f.post_id=o.id AND f.actor_id=a AND f.business_id=b
   AND f.platform=o.platform AND f.connection_id=o.connection_id AND o.posted_at<=now()-interval '7 days'
   AND f.day7_on<=(now() AT TIME ZONE 'UTC')::date
  LEFT JOIN needed n ON n.platform=o.platform AND n.link=o.link
  CROSS JOIN LATERAL (
   SELECT jsonb_object_agg(CASE WHEN o.platform='x' AND k='views' THEN 'impressions' ELSE k END,
     v ORDER BY s.captured_on,k='impressions') AS values FROM social_metric_snapshots s
   CROSS JOIN LATERAL jsonb_each(s.metrics) AS kv(k,v)
   WHERE n.link IS NOT NULL AND s.post_id=o.id AND s.actor_id=a AND s.captured_at<=now() AND NOT (k=ANY(s.missing_fields))
    AND NOT (o.platform='x' AND k='views' AND 'impressions'=ANY(s.missing_fields))
    AND k IN ('views','impressions','likes','comments','shares','saves')
    AND jsonb_typeof(v)='number' AND v>='0'::jsonb
  ) m
 ), posts AS (
  SELECT DISTINCT ON (platform,link) * FROM counts
  ORDER BY platform,link,source='manual',reach DESC NULLS LAST,id
 ), ranked AS (
  SELECT id,rank() OVER(PARTITION BY platform ORDER BY settled DESC) AS place,
   count(*) OVER(PARTITION BY platform) AS samples
  FROM posts WHERE jsonb_typeof(settled)='number' AND settled>='0'::jsonb
 ), adopted AS (
  SELECT t.* FROM growth_tries t JOIN growth_publications src ON src.id=t.publication_id
  WHERE t.actor_id=a AND t.business_id=b AND t.state IN ('accepted','settled') AND NOT t.source_deleted
   AND src.actor_id=a AND src.business_id=b AND src.platform=t.platform AND NOT src.simulated AND src.state='published'
   AND t.target_work_item_id IS NOT NULL AND t.carried_out IS NOT FALSE
 )
 SELECT coalesce(jsonb_agg(jsonb_build_object(
  'id',g.id,'revision',g.revision,'platform',g.platform,'metrics',coalesce(p.values,'{}'::jsonb),
  'manual',coalesce(p.source='manual',false),'day7',CASE WHEN r.id IS NOT NULL THEN p.settled END,
  'place',CASE WHEN r.samples>=5 THEN r.place END,'samples',coalesce(r.samples,0),
  'attempt',(SELECT jsonb_build_object('variable',t.variable,'metric',t.metric,'adopted',
    (SELECT count(DISTINCT x.target_work_item_id) FROM adopted x WHERE x.platform=t.platform AND x.variable=t.variable
      AND x.change=t.change AND x.metric=t.metric))
   FROM adopted t WHERE t.target_work_item_id=g.work_item_id AND t.platform=g.platform
    AND (t.result_publication_id=g.id OR (t.state='accepted' AND t.decided_at<=g.published_at))
   ORDER BY t.decided_at DESC,t.id LIMIT 1)
 ) ORDER BY g.id),'[]') INTO result
 FROM requested g LEFT JOIN eligible e ON e.id=g.post_id AND e.platform=g.platform AND e.connection_id=g.connection_id
 LEFT JOIN own o ON o.platform=e.platform AND o.platform_post_id=e.platform_post_id
 LEFT JOIN posts p ON p.platform=o.platform AND p.link=o.link
 LEFT JOIN ranked r ON r.id=p.id;
 RETURN result;
END $$;
REVOKE ALL ON FUNCTION public.growth_review_results(uuid,uuid,uuid[]) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.growth_review_results(uuid,uuid,uuid[]) TO service_role;
