-- Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved.
-- PUBLISH-MONITOR: requires the growth loop's social_posts.provider_publish_id and existing matching guards.
-- Old callers omit providerPublishId and ignore the additional fact source. RPC signatures and grants stay unchanged.
-- Recovery: restore the three preceding function definitions, retaining recorded IDs, posts and snapshots.
CREATE OR REPLACE FUNCTION public.publish_monitor_refresh_page(p_connection_id uuid, p_lease uuid, p_refresh_id uuid, p_posts jsonb, p_cursor text, p_save_cursor boolean)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE c social_connections; item jsonb; today date:=(clock_timestamp() AT TIME ZONE 'UTC')::date; pid uuid;
 inserted integer:=0; existing integer:=0; is_new boolean; posted timestamptz; src text;
BEGIN
 IF jsonb_typeof(p_posts) IS DISTINCT FROM 'array' OR jsonb_array_length(p_posts)>100 OR p_save_cursor IS NULL
  OR char_length(p_cursor)>2048 THEN
  RAISE EXCEPTION 'PUBLISH_MONITOR_INPUT_INVALID' USING ERRCODE='22023'; END IF;
 c:=publish_monitor_refresh_current(p_connection_id,p_lease,p_refresh_id);
 IF c.id IS NULL THEN RETURN jsonb_build_object('stale',true); END IF;
 FOR item IN SELECT * FROM jsonb_array_elements(p_posts) LOOP
  IF jsonb_typeof(item->'metrics') IS DISTINCT FROM 'object' OR jsonb_typeof(item->'breakdowns') IS DISTINCT FROM 'object'
   OR jsonb_typeof(item->'missingFields') IS DISTINCT FROM 'array' THEN
   RAISE EXCEPTION 'PUBLISH_MONITOR_INPUT_INVALID' USING ERRCODE='22023'; END IF;
  posted:=(item->>'postedAt')::timestamptz;
  src:=CASE WHEN posted IS NULL THEN NULL ELSE item->>'postedAtSource' END;
  INSERT INTO social_posts AS p(actor_id,connection_id,source,platform_post_id,post_url,posted_at,posted_at_source,
   title_excerpt,snapshot_day,provider_publish_id)
  VALUES(c.actor_id,c.id,'postforme',item->>'platformPostId',item->>'url',posted,src,item->>'titleExcerpt',today,
   CASE WHEN jsonb_typeof(item->'providerPublishId')='string' AND item->>'providerPublishId' ~ '^[A-Za-z0-9_-]{1,128}$'
    THEN item->>'providerPublishId' END)
  ON CONFLICT(connection_id,source,platform_post_id) DO UPDATE SET post_url=COALESCE(EXCLUDED.post_url,p.post_url),
   -- Feed refreshes can omit the task ID or supply it late. Never re-bind a known post on a conflicting receipt.
   provider_publish_id=COALESCE(p.provider_publish_id,EXCLUDED.provider_publish_id),
   -- A provider date replaces a derived one; an absent date never erases a known one.
   posted_at=COALESCE(EXCLUDED.posted_at,p.posted_at),posted_at_source=CASE WHEN EXCLUDED.posted_at IS NULL
    THEN p.posted_at_source ELSE EXCLUDED.posted_at_source END,
   title_excerpt=COALESCE(EXCLUDED.title_excerpt,p.title_excerpt),snapshot_day=today,updated_at=clock_timestamp()
  RETURNING p.id,(xmax=0) INTO pid,is_new;
  IF is_new THEN inserted:=inserted+1; ELSE existing:=existing+1; END IF;
  INSERT INTO social_metric_snapshots AS s(actor_id,connection_id,post_id,captured_on,source,metrics,missing_fields,
   breakdowns,evidence_ref)
  VALUES(c.actor_id,c.id,pid,today,'postforme',item->'metrics',
   ARRAY(SELECT jsonb_array_elements_text(item->'missingFields')),item->'breakdowns','refresh:'||p_refresh_id)
  ON CONFLICT(post_id,captured_on) WHERE post_id IS NOT NULL DO UPDATE SET captured_at=clock_timestamp(),
   metrics=EXCLUDED.metrics,missing_fields=EXCLUDED.missing_fields,breakdowns=EXCLUDED.breakdowns,
   evidence_ref=EXCLUDED.evidence_ref;
 END LOOP;
 -- Discovery ends at the first page holding a known post: its next cursor is not kept, so a refresh finished later
 -- (or settled partial by the due-post phase) starts tomorrow's discovery from the newest page again.
 UPDATE social_connections SET refresh_cursor=CASE WHEN NOT p_save_cursor THEN refresh_cursor WHEN existing>0 THEN NULL
   ELSE p_cursor END,
  pages_used=CASE WHEN pages_day=today THEN LEAST(pages_used+1,1000) ELSE 1 END,pages_day=today,
  updated_at=clock_timestamp()
 WHERE id=c.id;
 RETURN jsonb_build_object('stale',false,'inserted',inserted,'existing',existing);
END $function$;

CREATE OR REPLACE FUNCTION public.publish_monitor_review_pack_rows(a uuid, p_business_id uuid, p_weeks integer)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE since timestamptz;
BEGIN
 IF p_business_id IS NULL OR p_weeks IS NULL OR p_weeks NOT BETWEEN 1 AND 104 THEN
  RAISE EXCEPTION 'PUBLISH_MONITOR_INPUT_INVALID' USING ERRCODE='22023'; END IF;
 IF NOT publish_monitor_actor_open(a) THEN RAISE EXCEPTION 'PUBLISH_MONITOR_ACCOUNT_CLOSED' USING ERRCODE='42501'; END IF;
 IF NOT EXISTS(SELECT 1 FROM opc_businesses WHERE id=p_business_id AND actor_id=a AND erased_at IS NULL) THEN
  RAISE EXCEPTION 'PUBLISH_MONITOR_BUSINESS_NOT_FOUND' USING ERRCODE='42501'; END IF;
 since:=clock_timestamp()-make_interval(weeks=>p_weeks);
 -- Long-run memory is not cut to the plan's data window (Owner 2026-10-27); counts are bounded instead.
 RETURN jsonb_build_object(
  'profile',(SELECT jsonb_build_object('strategyVersionId',p.strategy_version_id,'pillars',p.pillars,
    'pillarsSource',p.pillars_source,'pillarMixTarget',p.pillar_mix_target,'strategyCheckedAt',p.strategy_checked_at)
   FROM social_coach_profiles p WHERE p.actor_id=a AND p.business_id=p_business_id),
  -- The confirmed report's strategy fields (same structure opc_strategy_data validates); the host trims them.
  'strategy',(SELECT jsonb_object_agg(k,d->k) FROM social_coach_profiles p JOIN artifact_versions v ON v.id=p.strategy_version_id
    CROSS JOIN LATERAL (SELECT opc_strategy_data(v.id)->'data' d) x
    CROSS JOIN unnest(ARRAY['summary','goal','positioning','audience','accountKit','content','roadmap','funnel']) k
   WHERE p.actor_id=a AND p.business_id=p_business_id AND x.d ? k),
  'accounts',coalesce((SELECT jsonb_agg(jsonb_build_object('projectId',o.project_id,'platform',o.platform,'stage',o.stage)
    ORDER BY o.platform) FROM opc_accounts o WHERE o.actor_id=a AND o.business_id=p_business_id AND o.erased_at IS NULL),'[]'),
  -- Account-level follower snapshots (TikHub profiles only) inside the 100-day retention, for stage signals.
  'followers',coalesce((SELECT jsonb_agg(jsonb_build_object('connectionId',c.id,'platform',c.platform,'source',c.source,
    'points',(SELECT coalesce(jsonb_agg(jsonb_build_object('date',s.captured_on,'value',s.metrics->'followers') ORDER BY s.captured_on),'[]')
     FROM social_metric_snapshots s WHERE s.connection_id=c.id AND s.post_id IS NULL AND s.metrics ? 'followers'
      AND NOT ('followers'=ANY(s.missing_fields)))) ORDER BY c.platform)
   FROM social_connections c WHERE c.actor_id=a AND c.business_id=p_business_id AND c.role='own'
    AND c.status IN ('connected','reauth_required','quarantined')),'[]'),
  'facts',coalesce((SELECT jsonb_agg(jsonb_build_object('postId',f.post_id,'platform',f.platform,'postedAt',f.posted_at,
    'source',sp.source,'title',sp.title_excerpt,'url',sp.post_url,'pillarKey',f.pillar_key,'pillarSource',f.pillar_source,'formatTags',f.format_tags,
    'basis',f.settled_basis,'day7',f.day7,'day7On',f.day7_on,'day30',f.day30,'day30On',f.day30_on,
    'importCumulative',f.import_cumulative,'importOn',f.import_on,'missing',f.missing_fields) ORDER BY f.posted_at DESC)
   FROM (SELECT * FROM social_post_facts WHERE actor_id=a AND business_id=p_business_id AND posted_at>=since
    ORDER BY posted_at DESC LIMIT 1500) f JOIN social_posts sp ON sp.id=f.post_id),'[]'),
  -- Own posts of the last 14 days not settled yet: counted and listed as too new, never judged.
  'recent',coalesce((SELECT jsonb_agg(jsonb_build_object('postId',sp.id,'platform',c.platform,'postedAt',sp.posted_at,
    'title',sp.title_excerpt,'pillarKey',f.pillar_key) ORDER BY sp.posted_at DESC)
   FROM social_posts sp JOIN social_connections c ON c.id=sp.connection_id AND c.role='own' AND c.business_id=p_business_id
   LEFT JOIN social_post_facts f ON f.post_id=sp.id
   WHERE sp.actor_id=a AND sp.posted_at>=clock_timestamp()-interval '14 days' AND (f.post_id IS NULL OR f.day7 IS NULL)
    AND (f.post_id IS NULL OR f.import_cumulative IS NULL)),'[]'),
  'experiments',coalesce((SELECT jsonb_agg(to_jsonb(e)-'actor_id'-'business_id' ORDER BY e.created_at DESC)
   FROM (SELECT * FROM social_review_experiments WHERE actor_id=a AND business_id=p_business_id
    ORDER BY created_at DESC LIMIT 100) e),'[]'),
  'diagnostics',coalesce((SELECT jsonb_agg(jsonb_build_object('id',d.id,'postId',d.post_id,'platform',d.platform,
    'source',d.source,'rates',d.rates,'openingText',d.opening_text,'videoSeconds',d.video_seconds,'dropSecond',d.drop_second,
    'capturedOn',d.captured_on,'reviewRunId',d.review_run_id) ORDER BY d.captured_on DESC)
   FROM (SELECT * FROM social_post_diagnostics WHERE actor_id=a AND business_id=p_business_id
    AND captured_on>=(since AT TIME ZONE 'UTC')::date ORDER BY captured_on DESC LIMIT 30) d),'[]'));
END $function$;

CREATE OR REPLACE FUNCTION public.coach_pack_turn_read(p_actor_id uuid, p_session_id uuid, p_business_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE since timestamptz := clock_timestamp() - make_interval(weeks => 52); brands jsonb; biz uuid := p_business_id;
BEGIN
 IF p_actor_id IS NULL OR p_session_id IS NULL THEN RAISE EXCEPTION 'COACH_PACK_TURN_READ_INVALID' USING ERRCODE='22023'; END IF;
 IF NOT EXISTS (SELECT 1 FROM runtime_sessions s WHERE s.id = p_session_id AND s.actor_id = p_actor_id
     AND s.content_deleted_at IS NULL AND s.erased_at IS NULL)
   OR EXISTS (SELECT 1 FROM account_erasure_requests r WHERE r.profile_id = p_actor_id) THEN
  RETURN jsonb_build_object('kind', 'unavailable', 'reason', 'source_deleted');
 END IF;
 -- The brands a review can cover: the scheduled coach's (an own connection, the brand neither erased nor archived).
 IF biz IS NULL THEN
  SELECT coalesce(jsonb_agg(jsonb_build_object('id', x.id, 'name', x.name) ORDER BY x.id), '[]') INTO brands FROM (
   SELECT DISTINCT b.id, b.name FROM opc_businesses b JOIN social_connections c ON c.business_id = b.id AND c.actor_id = p_actor_id
    AND c.role = 'own' AND c.status IN ('connected', 'reauth_required', 'quarantined')
   WHERE b.actor_id = p_actor_id AND b.erased_at IS NULL AND b.archived_at IS NULL ORDER BY b.id LIMIT 20) x;
  IF jsonb_array_length(brands) = 0 THEN RETURN jsonb_build_object('kind', 'coach_review', 'status', 'no_brand'); END IF;
  IF jsonb_array_length(brands) > 1 THEN RETURN jsonb_build_object('kind', 'coach_brands', 'brands', brands); END IF;
  biz := (brands->0->>'id')::uuid;
 -- A named brand is checked on its own, so one beyond the listed twenty can still be read.
 ELSIF NOT EXISTS (SELECT 1 FROM opc_businesses b JOIN social_connections c ON c.business_id = b.id AND c.actor_id = p_actor_id
    AND c.role = 'own' AND c.status IN ('connected', 'reauth_required', 'quarantined')
   WHERE b.id = biz AND b.actor_id = p_actor_id AND b.erased_at IS NULL AND b.archived_at IS NULL) THEN
  RETURN jsonb_build_object('kind', 'unavailable', 'reason', 'brand_not_found');
 END IF;
 -- The rows of publish_monitor_review_pack_rows(actor, brand, 52), each table by the owner.
 RETURN jsonb_build_object('kind', 'coach_rows', 'businessId', biz, 'rows', jsonb_build_object(
  'profile', (SELECT jsonb_build_object('strategyVersionId', p.strategy_version_id, 'pillars', p.pillars,
    'pillarsSource', p.pillars_source, 'pillarMixTarget', p.pillar_mix_target, 'strategyCheckedAt', p.strategy_checked_at)
   FROM social_coach_profiles p WHERE p.actor_id = p_actor_id AND p.business_id = biz),
  'strategy', (SELECT jsonb_object_agg(k, d->k) FROM social_coach_profiles p JOIN artifact_versions v ON v.id = p.strategy_version_id
    CROSS JOIN LATERAL (SELECT opc_strategy_data(v.id)->'data' d) x
    CROSS JOIN unnest(ARRAY['summary','goal','positioning','audience','accountKit','content','roadmap','funnel']) k
   WHERE p.actor_id = p_actor_id AND p.business_id = biz AND x.d ? k),
  'accounts', coalesce((SELECT jsonb_agg(jsonb_build_object('projectId', o.project_id, 'platform', o.platform, 'stage', o.stage)
    ORDER BY o.platform) FROM opc_accounts o WHERE o.actor_id = p_actor_id AND o.business_id = biz AND o.erased_at IS NULL), '[]'),
  'followers', coalesce((SELECT jsonb_agg(jsonb_build_object('connectionId', c.id, 'platform', c.platform, 'source', c.source,
    'points', (SELECT coalesce(jsonb_agg(jsonb_build_object('date', s.captured_on, 'value', s.metrics->'followers') ORDER BY s.captured_on), '[]')
     FROM social_metric_snapshots s WHERE s.actor_id = p_actor_id AND s.connection_id = c.id AND s.post_id IS NULL
      AND s.metrics ? 'followers' AND NOT ('followers' = ANY(s.missing_fields)))) ORDER BY c.platform)
   FROM social_connections c WHERE c.actor_id = p_actor_id AND c.business_id = biz AND c.role = 'own'
    AND c.status IN ('connected', 'reauth_required', 'quarantined')), '[]'),
  'facts', coalesce((SELECT jsonb_agg(jsonb_build_object('postId', f.post_id, 'platform', f.platform, 'postedAt', f.posted_at,
    'source', sp.source, 'title', sp.title_excerpt, 'url', sp.post_url, 'pillarKey', f.pillar_key, 'pillarSource', f.pillar_source, 'formatTags', f.format_tags,
    'basis', f.settled_basis, 'day7', f.day7, 'day7On', f.day7_on, 'day30', f.day30, 'day30On', f.day30_on,
    'importCumulative', f.import_cumulative, 'importOn', f.import_on, 'missing', f.missing_fields) ORDER BY f.posted_at DESC)
   FROM (SELECT * FROM social_post_facts q WHERE q.actor_id = p_actor_id AND q.business_id = biz AND q.posted_at >= since
    ORDER BY q.posted_at DESC LIMIT 1500) f JOIN social_posts sp ON sp.id = f.post_id AND sp.actor_id = p_actor_id), '[]'),
  'recent', coalesce((SELECT jsonb_agg(jsonb_build_object('postId', sp.id, 'platform', c.platform, 'postedAt', sp.posted_at,
    'title', sp.title_excerpt,
    'pillarKey', (SELECT f.pillar_key FROM social_post_facts f WHERE f.actor_id = p_actor_id AND f.post_id = sp.id))
    ORDER BY sp.posted_at DESC)
   FROM social_posts sp JOIN social_connections c ON c.id = sp.connection_id AND c.actor_id = p_actor_id AND c.role = 'own'
    AND c.business_id = biz
   -- pack_rows' LEFT JOIN, spelled as subselects (an outer join's ON does not hold the owner key for the free-read scan).
   WHERE sp.actor_id = p_actor_id AND sp.posted_at >= clock_timestamp() - interval '14 days'
    AND NOT EXISTS (SELECT 1 FROM social_post_facts f WHERE f.actor_id = p_actor_id AND f.post_id = sp.id
     AND (f.day7 IS NOT NULL OR f.import_cumulative IS NOT NULL))), '[]'),
  'experiments', coalesce((SELECT jsonb_agg(to_jsonb(e) - 'actor_id' - 'business_id' ORDER BY e.created_at DESC)
   FROM (SELECT * FROM social_review_experiments q WHERE q.actor_id = p_actor_id AND q.business_id = biz
    ORDER BY q.created_at DESC LIMIT 100) e), '[]'),
  'diagnostics', coalesce((SELECT jsonb_agg(jsonb_build_object('id', d.id, 'postId', d.post_id, 'platform', d.platform,
    'source', d.source, 'rates', d.rates, 'openingText', d.opening_text, 'videoSeconds', d.video_seconds, 'dropSecond', d.drop_second,
    'capturedOn', d.captured_on, 'reviewRunId', d.review_run_id) ORDER BY d.captured_on DESC)
   FROM (SELECT * FROM social_post_diagnostics q WHERE q.actor_id = p_actor_id AND q.business_id = biz
    AND q.captured_on >= (since AT TIME ZONE 'UTC')::date ORDER BY q.captured_on DESC LIMIT 30) d), '[]')));
END $function$;
