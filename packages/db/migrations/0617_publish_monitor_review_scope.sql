-- Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved.
-- Read projections only. Preserve history, lessons, grants and all signatures.
-- Roll back with the preceding eight function definitions, no data restoration needed.
BEGIN;
SET LOCAL lock_timeout='5s';

CREATE OR REPLACE FUNCTION public.posts_turn_read(p_actor_id uuid, p_session_id uuid, p_window_days integer, p_review boolean, p_benchmarks boolean)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE work_brand uuid; since timestamptz; since_day date; today date := (clock_timestamp() AT TIME ZONE 'UTC')::date; data jsonb; review jsonb; brands jsonb;
BEGIN
 IF p_actor_id IS NULL OR p_session_id IS NULL OR p_window_days IS NULL OR p_window_days NOT BETWEEN 1 AND 90
   OR p_review IS NULL OR p_benchmarks IS NULL THEN
  RAISE EXCEPTION 'POSTS_TURN_READ_INVALID' USING ERRCODE='22023';
 END IF;
 IF NOT EXISTS (SELECT 1 FROM runtime_sessions s WHERE s.id = p_session_id AND s.actor_id = p_actor_id
     AND s.content_deleted_at IS NULL AND s.erased_at IS NULL)
   OR EXISTS (SELECT 1 FROM account_erasure_requests r WHERE r.profile_id = p_actor_id) THEN
  RETURN jsonb_build_object('kind', 'unavailable', 'reason', 'source_deleted');
 END IF;
 -- Resolve legacy, shared and platform work sessions again, including revoked positioning sources.
 IF EXISTS (SELECT FROM runtime_sessions s WHERE s.id=p_session_id AND s.actor_id=p_actor_id
   AND s.scope->>'kind'='work_item') THEN
  SELECT t.business_id INTO work_brand FROM library_turn_scope(p_actor_id,p_session_id) t
   WHERE t.mode IN ('legacy','shared','target');
  IF work_brand IS NULL THEN
   RETURN jsonb_build_object('kind','unavailable','reason','source_deleted');
  END IF;
 END IF;
 since := clock_timestamp() - make_interval(days => p_window_days);
 since_day := (since AT TIME ZONE 'UTC')::date;
 -- The shape of publish_monitor_data, every table by the owner.
 SELECT jsonb_build_object('windowDays', p_window_days,
  'connections', coalesce((SELECT jsonb_agg(jsonb_build_object('id', c.id, 'platform', c.platform, 'status', c.status,
    'lastSuccessAt', c.last_success_at, 'refreshDay', c.refresh_day, 'refreshState', c.refresh_state,
    'refreshError', c.refresh_error, 'autoTrack', c.consent_auto_track,
    'delayed', c.status = 'connected' AND c.consent_auto_track AND (c.last_success_at IS NULL
     OR c.last_success_at < clock_timestamp() - interval '2 days') AND (c.refresh_day IS NULL OR c.refresh_day < today - 1),
    'manualRefreshAt', c.manual_refresh_at) ORDER BY c.created_at, c.id)
   FROM social_connections c WHERE c.actor_id = p_actor_id AND c.role = 'own' AND (work_brand IS NULL OR c.business_id=work_brand)
    AND c.status NOT IN ('deleting', 'pending_selection')), '[]'::jsonb),
  'posts', coalesce((SELECT jsonb_agg(jsonb_build_object('id', p.id, 'connectionId', p.connection_id, 'source', p.source,
    'url', p.post_url, 'postedAt', p.posted_at, 'postedAtSource', p.posted_at_source, 'firstSeenAt', p.created_at,
    'titleExcerpt', p.title_excerpt, 'workItemId', p.work_item_id,
    'latest', (SELECT jsonb_build_object('capturedOn', s.captured_on, 'metrics', s.metrics, 'missingFields', to_jsonb(s.missing_fields),
      'breakdowns', s.breakdowns)
     FROM social_metric_snapshots s WHERE s.actor_id = p_actor_id AND s.post_id = p.id AND s.captured_on >= since_day
     ORDER BY s.captured_on DESC LIMIT 1)) ORDER BY coalesce(p.posted_at, p.created_at) DESC, p.id)
   FROM (SELECT q.* FROM social_posts q JOIN social_connections c ON c.id = q.connection_id AND c.actor_id = p_actor_id
    WHERE q.actor_id = p_actor_id AND NOT q.work_erased
     AND NOT EXISTS (SELECT FROM growth_publications gp WHERE gp.actor_id=p_actor_id AND gp.post_id=q.id AND gp.simulated)
     AND c.role = 'own' AND (work_brand IS NULL OR c.business_id=work_brand)
    AND c.status NOT IN ('deleting', 'pending_selection')
     AND coalesce(q.posted_at, q.created_at) >= since
    ORDER BY coalesce(q.posted_at, q.created_at) DESC, q.id LIMIT 500) p), '[]'::jsonb)) INTO data;
 -- Keep data and review compatible with strict clients during a database-first rollout.
 SELECT coalesce(jsonb_object_agg(c.id,jsonb_build_object('businessId',c.business_id,'name',
   (SELECT b.name FROM opc_businesses b WHERE b.actor_id=p_actor_id AND b.id=c.business_id
      AND b.erased_at IS NULL AND b.archived_at IS NULL))),'{}') INTO brands
 FROM social_connections c WHERE c.actor_id=p_actor_id AND (work_brand IS NULL OR c.business_id=work_brand)
  AND ((c.role='own' AND c.status NOT IN ('deleting','pending_selection'))
    OR (p_review AND p_benchmarks AND c.role='benchmark' AND c.status='connected' AND c.consent_read));
 IF NOT p_review THEN RETURN jsonb_build_object('kind', 'posts', 'brands', brands, 'data', data); END IF;
 -- The review's history in this one read: the 30 newest own posts, and the benchmark supplement of a plan that has it.
 WITH accounts AS (SELECT c.id, c.platform FROM social_connections c WHERE c.actor_id = p_actor_id AND c.role = 'benchmark' AND (work_brand IS NULL OR c.business_id=work_brand)
   AND c.status = 'connected' AND c.consent_read AND p_benchmarks),
 own AS (SELECT q.id FROM social_posts q JOIN social_connections c ON c.id = q.connection_id AND c.actor_id = p_actor_id
   WHERE q.actor_id = p_actor_id AND NOT q.work_erased
     AND NOT EXISTS (SELECT FROM growth_publications gp WHERE gp.actor_id=p_actor_id AND gp.post_id=q.id AND gp.simulated)
     AND c.role = 'own' AND (work_brand IS NULL OR c.business_id=work_brand)
    AND c.status NOT IN ('deleting', 'pending_selection')
    AND q.posted_at >= since AND q.posted_at <= clock_timestamp() ORDER BY q.posted_at DESC, q.id LIMIT 30),
 benchmark AS (SELECT q.* FROM social_posts q JOIN accounts c ON c.id = q.connection_id
   WHERE q.actor_id = p_actor_id AND NOT q.work_erased
     AND NOT EXISTS (SELECT FROM growth_publications gp WHERE gp.actor_id=p_actor_id AND gp.post_id=q.id AND gp.simulated)
     AND q.posted_at >= since AND q.posted_at <= clock_timestamp() ORDER BY q.posted_at DESC, q.id LIMIT 30)
 SELECT jsonb_build_object(
  'histories', coalesce((SELECT jsonb_agg(jsonb_build_object('postId', o.id, 'snapshots', coalesce((SELECT jsonb_agg(
    jsonb_build_object('capturedOn', s.captured_on, 'metrics', s.metrics, 'missingFields', to_jsonb(s.missing_fields), 'source', s.source)
    ORDER BY s.captured_on) FROM social_metric_snapshots s WHERE s.actor_id = p_actor_id AND s.post_id = o.id AND s.captured_on >= since_day), '[]')))
    FROM own o), '[]'),
  'connections', coalesce((SELECT jsonb_agg(jsonb_build_object('id', a.id, 'platform', a.platform)) FROM accounts a), '[]'),
  'posts', coalesce((SELECT jsonb_agg(jsonb_build_object('id', b.id, 'connectionId', b.connection_id, 'postedAt', b.posted_at,
    'source', b.source, 'titleExcerpt', b.title_excerpt)) FROM benchmark b), '[]'),
  'benchmarkHistories', coalesce((SELECT jsonb_agg(jsonb_build_object('postId', b.id, 'snapshots', coalesce((SELECT jsonb_agg(
    jsonb_build_object('capturedOn', s.captured_on, 'metrics', s.metrics, 'missingFields', to_jsonb(s.missing_fields), 'source', s.source)
    ORDER BY s.captured_on) FROM social_metric_snapshots s WHERE s.actor_id = p_actor_id AND s.post_id = b.id AND s.captured_on >= since_day), '[]')))
    FROM benchmark b), '[]'),
  'followers', coalesce((SELECT jsonb_agg(jsonb_build_object('connectionId', c.id, 'platform', c.platform, 'source', c.source,
    'current', (SELECT jsonb_build_object('date', s.captured_on, 'value', s.metrics->'followers') FROM social_metric_snapshots s
     WHERE s.actor_id = p_actor_id AND s.connection_id = c.id AND s.post_id IS NULL AND s.metrics ? 'followers'
      AND NOT ('followers' = ANY(s.missing_fields)) ORDER BY s.captured_on DESC LIMIT 1),
    'previous', (SELECT jsonb_build_object('date', s.captured_on, 'value', s.metrics->'followers') FROM social_metric_snapshots s
     WHERE s.actor_id = p_actor_id AND s.connection_id = c.id AND s.post_id IS NULL AND s.metrics ? 'followers'
      AND NOT ('followers' = ANY(s.missing_fields)) AND s.captured_on = today - 7 LIMIT 1),
    'note', CASE WHEN c.source = 'postforme' THEN '平台不提供' ELSE '未取到时不比较' END))
   FROM social_connections c WHERE c.actor_id = p_actor_id AND c.role = 'own' AND (work_brand IS NULL OR c.business_id=work_brand)
    AND c.status = 'connected'), '[]')) INTO review;
 RETURN jsonb_build_object('kind', 'posts', 'brands', brands, 'data', data, 'review', review);
END $function$;

CREATE OR REPLACE FUNCTION public.coach_pack_turn_read(p_actor_id uuid, p_session_id uuid, p_business_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE work_brand uuid; since timestamptz := clock_timestamp() - make_interval(weeks => 52); brands jsonb; biz uuid := p_business_id;
BEGIN
 IF p_actor_id IS NULL OR p_session_id IS NULL THEN RAISE EXCEPTION 'COACH_PACK_TURN_READ_INVALID' USING ERRCODE='22023'; END IF;
 IF NOT EXISTS (SELECT 1 FROM runtime_sessions s WHERE s.id = p_session_id AND s.actor_id = p_actor_id
     AND s.content_deleted_at IS NULL AND s.erased_at IS NULL)
   OR EXISTS (SELECT 1 FROM account_erasure_requests r WHERE r.profile_id = p_actor_id) THEN
  RETURN jsonb_build_object('kind', 'unavailable', 'reason', 'source_deleted');
 END IF;
 -- Resolve legacy, shared and platform work sessions again, including revoked positioning sources.
 IF EXISTS (SELECT FROM runtime_sessions s WHERE s.id=p_session_id AND s.actor_id=p_actor_id
   AND s.scope->>'kind'='work_item') THEN
  SELECT t.business_id INTO work_brand FROM library_turn_scope(p_actor_id,p_session_id) t
   WHERE t.mode IN ('legacy','shared','target');
  IF work_brand IS NULL THEN
   RETURN jsonb_build_object('kind','unavailable','reason','source_deleted');
  END IF;
  IF biz IS NOT NULL AND biz<>work_brand THEN
   RETURN jsonb_build_object('kind','unavailable','reason','brand_not_found');
  END IF;
  biz:=work_brand;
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
 RETURN jsonb_build_object('kind', 'coach_rows', 'businessId', biz,
  'businessName', (SELECT b.name FROM opc_businesses b WHERE b.actor_id=p_actor_id AND b.id=biz),
  'rows', jsonb_build_object(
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
   FROM (SELECT * FROM social_post_facts q WHERE q.actor_id = p_actor_id AND q.business_id = biz
    AND EXISTS (SELECT FROM social_posts p JOIN social_connections c ON c.id=p.connection_id AND c.actor_id=p_actor_id
     WHERE p.actor_id=p_actor_id AND p.id=q.post_id AND c.business_id=biz AND c.role='own' AND NOT p.work_erased
     AND NOT EXISTS (SELECT FROM growth_publications gp WHERE gp.actor_id=p_actor_id AND gp.post_id=p.id AND gp.simulated))
    AND q.posted_at >= since
    ORDER BY q.posted_at DESC LIMIT 1500) f JOIN social_posts sp ON sp.id = f.post_id AND sp.actor_id = p_actor_id), '[]'),
  'recent', coalesce((SELECT jsonb_agg(jsonb_build_object('postId', sp.id, 'platform', c.platform, 'postedAt', sp.posted_at,
    'title', sp.title_excerpt,
    'pillarKey', (SELECT f.pillar_key FROM social_post_facts f WHERE f.actor_id = p_actor_id AND f.post_id = sp.id))
    ORDER BY sp.posted_at DESC)
   FROM social_posts sp JOIN social_connections c ON c.id = sp.connection_id AND c.actor_id = p_actor_id AND c.role = 'own'
    AND c.business_id = biz
   -- pack_rows' LEFT JOIN, spelled as subselects (an outer join's ON does not hold the owner key for the free-read scan).
   WHERE sp.actor_id = p_actor_id AND NOT sp.work_erased
     AND NOT EXISTS (SELECT FROM growth_publications gp WHERE gp.actor_id=p_actor_id AND gp.post_id=sp.id AND gp.simulated)
    AND sp.posted_at >= clock_timestamp() - interval '14 days'
    AND NOT EXISTS (SELECT 1 FROM social_post_facts f WHERE f.actor_id = p_actor_id AND f.post_id = sp.id
     AND (f.day7 IS NOT NULL OR f.import_cumulative IS NOT NULL))), '[]'),
  'experiments', coalesce((SELECT jsonb_agg(to_jsonb(e) - 'actor_id' - 'business_id' || jsonb_build_object(
    'erasedMatch',e.status IN ('proposed','running','extended') AND EXISTS (
     SELECT FROM social_post_facts f JOIN social_posts p ON p.id=f.post_id AND p.actor_id=p_actor_id
      JOIN social_connections c ON c.id=p.connection_id AND c.actor_id=p_actor_id AND c.role='own' AND c.business_id=biz
     WHERE f.actor_id=p_actor_id AND f.business_id=biz AND p.work_erased
      AND NOT EXISTS (SELECT FROM growth_publications gp WHERE gp.actor_id=p_actor_id AND gp.post_id=p.id AND gp.simulated)
      AND f.posted_at >= (e.period_start::timestamp AT TIME ZONE 'UTC')
      AND f.posted_at < ((e.period_end+1)::timestamp AT TIME ZONE 'UTC')
      AND f.pillar_key=e.match->>'pillar_key'
      AND (e.match->>'platform' IS NULL OR f.platform=e.match->>'platform')
      AND to_jsonb(f.format_tags) @> coalesce(e.match->'format_tags','[]'::jsonb))) ORDER BY e.created_at DESC)
   FROM (SELECT * FROM social_review_experiments q WHERE q.actor_id = p_actor_id AND q.business_id = biz
    ORDER BY q.created_at DESC LIMIT 100) e), '[]'),
  'diagnostics', coalesce((SELECT jsonb_agg(jsonb_build_object('id', d.id, 'postId', d.post_id, 'platform', d.platform,
    'source', d.source, 'rates', d.rates, 'openingText', d.opening_text, 'videoSeconds', d.video_seconds, 'dropSecond', d.drop_second,
    'capturedOn', d.captured_on, 'reviewRunId', d.review_run_id) ORDER BY d.captured_on DESC)
   FROM (SELECT * FROM social_post_diagnostics q WHERE q.actor_id = p_actor_id AND q.business_id = biz
    AND EXISTS (SELECT FROM social_posts p JOIN social_connections c ON c.id=p.connection_id AND c.actor_id=p_actor_id
     WHERE p.actor_id=p_actor_id AND p.id=q.post_id AND c.business_id=biz AND c.role='own' AND NOT p.work_erased
     AND NOT EXISTS (SELECT FROM growth_publications gp WHERE gp.actor_id=p_actor_id AND gp.post_id=p.id AND gp.simulated))
    AND q.captured_on >= (since AT TIME ZONE 'UTC')::date ORDER BY q.captured_on DESC LIMIT 30) d), '[]')));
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
   FROM (SELECT * FROM social_post_facts q WHERE q.actor_id=a AND q.business_id=p_business_id
    AND EXISTS (SELECT FROM social_posts p JOIN social_connections c ON c.id=p.connection_id AND c.actor_id=a
     WHERE p.actor_id=a AND p.id=q.post_id AND c.business_id=p_business_id AND c.role='own' AND NOT p.work_erased
     AND NOT EXISTS (SELECT FROM growth_publications gp WHERE gp.actor_id=a AND gp.post_id=p.id AND gp.simulated))
    AND posted_at>=since
    ORDER BY posted_at DESC LIMIT 1500) f JOIN social_posts sp ON sp.id=f.post_id),'[]'),
  -- Own posts of the last 14 days not settled yet: counted and listed as too new, never judged.
  'recent',coalesce((SELECT jsonb_agg(jsonb_build_object('postId',sp.id,'platform',c.platform,'postedAt',sp.posted_at,
    'title',sp.title_excerpt,'pillarKey',f.pillar_key) ORDER BY sp.posted_at DESC)
   FROM social_posts sp JOIN social_connections c ON c.id=sp.connection_id AND c.role='own' AND c.business_id=p_business_id
   LEFT JOIN social_post_facts f ON f.post_id=sp.id
   WHERE sp.actor_id=a AND c.actor_id=a AND NOT sp.work_erased
     AND NOT EXISTS (SELECT FROM growth_publications gp WHERE gp.actor_id=a AND gp.post_id=sp.id AND gp.simulated)
    AND sp.posted_at>=clock_timestamp()-interval '14 days' AND (f.post_id IS NULL OR f.day7 IS NULL)
    AND (f.post_id IS NULL OR f.import_cumulative IS NULL)),'[]'),
  'experiments',coalesce((SELECT jsonb_agg(to_jsonb(e)-'actor_id'-'business_id' || jsonb_build_object(
    'erasedMatch',e.status IN ('proposed','running','extended') AND EXISTS (
     SELECT FROM social_post_facts f JOIN social_posts p ON p.id=f.post_id AND p.actor_id=a
      JOIN social_connections c ON c.id=p.connection_id AND c.actor_id=a AND c.role='own' AND c.business_id=p_business_id
     WHERE f.actor_id=a AND f.business_id=p_business_id AND p.work_erased
      AND NOT EXISTS (SELECT FROM growth_publications gp WHERE gp.actor_id=a AND gp.post_id=p.id AND gp.simulated)
      AND f.posted_at >= (e.period_start::timestamp AT TIME ZONE 'UTC')
      AND f.posted_at < ((e.period_end+1)::timestamp AT TIME ZONE 'UTC')
      AND f.pillar_key=e.match->>'pillar_key'
      AND (e.match->>'platform' IS NULL OR f.platform=e.match->>'platform')
      AND to_jsonb(f.format_tags) @> coalesce(e.match->'format_tags','[]'::jsonb))) ORDER BY e.created_at DESC)
   FROM (SELECT * FROM social_review_experiments WHERE actor_id=a AND business_id=p_business_id
    ORDER BY created_at DESC LIMIT 100) e),'[]'),
  'diagnostics',coalesce((SELECT jsonb_agg(jsonb_build_object('id',d.id,'postId',d.post_id,'platform',d.platform,
    'source',d.source,'rates',d.rates,'openingText',d.opening_text,'videoSeconds',d.video_seconds,'dropSecond',d.drop_second,
    'capturedOn',d.captured_on,'reviewRunId',d.review_run_id) ORDER BY d.captured_on DESC)
   FROM (SELECT * FROM social_post_diagnostics q WHERE q.actor_id=a AND q.business_id=p_business_id
    AND EXISTS (SELECT FROM social_posts p JOIN social_connections c ON c.id=p.connection_id AND c.actor_id=a
     WHERE p.actor_id=a AND p.id=q.post_id AND c.business_id=p_business_id AND c.role='own' AND NOT p.work_erased
     AND NOT EXISTS (SELECT FROM growth_publications gp WHERE gp.actor_id=a AND gp.post_id=p.id AND gp.simulated))
    AND captured_on>=(since AT TIME ZONE 'UTC')::date ORDER BY captured_on DESC LIMIT 30) d),'[]'));
END $function$;

CREATE OR REPLACE FUNCTION public.publish_monitor_review_supplement(a uuid, p_window_days integer)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE gold boolean;since timestamptz;out jsonb;days integer;
BEGIN
 days:=publish_monitor_post_window(a);
 IF p_window_days NOT BETWEEN 1 AND 90 THEN RAISE EXCEPTION 'PUBLISH_MONITOR_INPUT_INVALID';END IF;
 SELECT coalesce(bool_or(mp.allow_benchmark_monitor),false) AND p.membership_level='gold' INTO gold
  FROM profiles p JOIN membership_plans mp ON mp.level=p.membership_level WHERE p.id=a GROUP BY p.membership_level;
 IF p_window_days>days THEN RAISE EXCEPTION 'PUBLISH_MONITOR_ENTITLEMENT_REQUIRED';END IF;
 since:=clock_timestamp()-make_interval(days=>p_window_days);
 WITH accounts AS (SELECT c.id,c.platform,c.business_id FROM social_connections c WHERE c.actor_id=a AND c.role='benchmark'
  AND c.status='connected' AND c.consent_read AND gold),
 posts AS (SELECT p.*,c.business_id AS review_brand FROM social_posts p JOIN accounts c ON c.id=p.connection_id
  WHERE p.actor_id=a AND NOT p.work_erased
     AND NOT EXISTS (SELECT FROM growth_publications gp WHERE gp.actor_id=a AND gp.post_id=p.id AND gp.simulated)
    AND p.posted_at>=since AND p.posted_at<=clock_timestamp() ORDER BY p.posted_at DESC,p.id LIMIT 30)
 SELECT jsonb_build_object(
 'ownPosts',coalesce((SELECT jsonb_agg(jsonb_build_object('id',q.id,'businessId',q.business_id)) FROM (
   SELECT p.id,c.business_id FROM social_posts p JOIN social_connections c ON c.id=p.connection_id AND c.actor_id=a
   WHERE p.actor_id=a AND c.role='own' AND c.status NOT IN ('deleting','pending_selection')
     AND coalesce(p.posted_at,p.created_at)>=since AND NOT p.work_erased
     AND NOT EXISTS (SELECT FROM growth_publications gp WHERE gp.actor_id=a AND gp.post_id=p.id AND gp.simulated)
   ORDER BY coalesce(p.posted_at,p.created_at) DESC,p.id LIMIT 500
 ) q),'[]'),
 'connections',coalesce((SELECT jsonb_agg(jsonb_build_object('id',id,'platform',platform)) FROM accounts),'[]'),
 'posts',coalesce((SELECT jsonb_agg(jsonb_build_object('id',p.id,'businessId',p.review_brand,'connectionId',p.connection_id,'postedAt',p.posted_at,
  'source',p.source,'titleExcerpt',p.title_excerpt)) FROM posts p),'[]'),
 'histories',coalesce((SELECT jsonb_agg(jsonb_build_object('postId',p.id,'snapshots',coalesce((SELECT jsonb_agg(
  jsonb_build_object('capturedOn',s.captured_on,'metrics',s.metrics,'missingFields',to_jsonb(s.missing_fields),'source',s.source)
  ORDER BY s.captured_on) FROM social_metric_snapshots s WHERE s.post_id=p.id AND s.actor_id=a
   AND s.captured_on>=(since AT TIME ZONE 'UTC')::date),'[]'))) FROM posts p),'[]'),
 'followers',coalesce((SELECT jsonb_agg(jsonb_build_object('connectionId',c.id,'businessId',c.business_id,'platform',c.platform,'source',c.source,
  'current',(SELECT jsonb_build_object('date',s.captured_on,'value',s.metrics->'followers') FROM social_metric_snapshots s
   WHERE s.connection_id=c.id AND s.post_id IS NULL AND s.actor_id=a AND s.metrics ? 'followers'
    AND NOT ('followers'=ANY(s.missing_fields)) ORDER BY s.captured_on DESC LIMIT 1),
  'previous',(SELECT jsonb_build_object('date',s.captured_on,'value',s.metrics->'followers') FROM social_metric_snapshots s
   WHERE s.connection_id=c.id AND s.post_id IS NULL AND s.actor_id=a AND s.metrics ? 'followers'
    AND NOT ('followers'=ANY(s.missing_fields)) AND s.captured_on=(clock_timestamp() AT TIME ZONE 'UTC')::date-7 LIMIT 1),
  'note',CASE WHEN c.source='postforme' THEN '平台不提供' ELSE '未取到时不比较' END))
  FROM social_connections c WHERE c.actor_id=a AND c.role='own' AND c.status='connected'),'[]')) INTO out;
 RETURN out;
END $function$;

CREATE OR REPLACE FUNCTION public.publish_monitor_data(a uuid, p_window_days integer, p_connection_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE since timestamptz; today date:=(clock_timestamp() AT TIME ZONE 'UTC')::date; out jsonb;
BEGIN
 IF p_window_days IS NULL OR p_window_days NOT BETWEEN 1 AND 365 THEN
  RAISE EXCEPTION 'PUBLISH_MONITOR_INPUT_INVALID' USING ERRCODE='22023'; END IF;
 IF NOT publish_monitor_actor_open(a) THEN RAISE EXCEPTION 'PUBLISH_MONITOR_ACCOUNT_CLOSED' USING ERRCODE='42501'; END IF;
 since:=clock_timestamp()-make_interval(days=>p_window_days);
 SELECT jsonb_build_object('windowDays',p_window_days,
  'connections',COALESCE((SELECT jsonb_agg(jsonb_build_object('id',c.id,'platform',c.platform,'status',c.status,
    'lastSuccessAt',c.last_success_at,'refreshDay',c.refresh_day,'refreshState',c.refresh_state,
    'refreshError',c.refresh_error,'autoTrack',c.consent_auto_track,
    -- Two missed daily turns: show "data update delayed" (plan §8 backlog protection).
    'delayed',c.status='connected' AND c.consent_auto_track AND (c.last_success_at IS NULL
     OR c.last_success_at<clock_timestamp()-interval '2 days') AND (c.refresh_day IS NULL OR c.refresh_day<today-1),
    'manualRefreshAt',c.manual_refresh_at) ORDER BY c.created_at,c.id)
   FROM social_connections c WHERE c.actor_id=a AND c.role='own' AND c.status NOT IN ('deleting','pending_selection')
    AND (p_connection_id IS NULL OR c.id=p_connection_id)),'[]'::jsonb),
  'posts',COALESCE((SELECT jsonb_agg(jsonb_build_object('id',p.id,'connectionId',p.connection_id,'source',p.source,
    'url',p.post_url,'postedAt',p.posted_at,'postedAtSource',p.posted_at_source,'firstSeenAt',p.created_at,
    'titleExcerpt',p.title_excerpt,'workItemId',p.work_item_id,
    'latest',(SELECT jsonb_build_object('capturedOn',s.captured_on,'metrics',s.metrics,'missingFields',to_jsonb(s.missing_fields),
      'breakdowns',s.breakdowns)
     FROM social_metric_snapshots s WHERE s.post_id=p.id AND s.captured_on>=(since AT TIME ZONE 'UTC')::date
     ORDER BY s.captured_on DESC LIMIT 1)) ORDER BY COALESCE(p.posted_at,p.created_at) DESC,p.id)
   FROM (SELECT p.* FROM social_posts p JOIN social_connections c ON c.id=p.connection_id
    WHERE p.actor_id=a AND c.actor_id=a AND NOT p.work_erased
     AND NOT EXISTS (SELECT FROM growth_publications gp WHERE gp.actor_id=a AND gp.post_id=p.id AND gp.simulated)
     AND c.role='own' AND c.status NOT IN ('deleting','pending_selection')
     AND (p_connection_id IS NULL OR p.connection_id=p_connection_id)
     AND COALESCE(p.posted_at,p.created_at)>=since
    ORDER BY COALESCE(p.posted_at,p.created_at) DESC,p.id LIMIT 500) p),'[]'::jsonb)) INTO out;
 RETURN out;
END $function$;

CREATE OR REPLACE FUNCTION public.publish_monitor_trend_series(a uuid, p_window_days integer)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE since timestamptz;
BEGIN
 IF p_window_days IS NULL OR p_window_days NOT BETWEEN 1 AND 365 THEN
  RAISE EXCEPTION 'PUBLISH_MONITOR_INPUT_INVALID' USING ERRCODE='22023'; END IF;
 IF NOT publish_monitor_actor_open(a) THEN RAISE EXCEPTION 'PUBLISH_MONITOR_ACCOUNT_CLOSED' USING ERRCODE='42501'; END IF;
 since:=clock_timestamp()-make_interval(days=>p_window_days);
 RETURN jsonb_build_object('windowDays',p_window_days,
  'connections',coalesce((SELECT jsonb_agg(jsonb_build_object('id',c.id,'platform',c.platform,'source',c.source,
    'businessId',c.business_id,'businessName',b.name,'connectedAt',c.created_at,
    -- Account-level follower snapshots (TikHub profiles and imports); Post for Me accounts have none.
    'followers',(SELECT coalesce(jsonb_agg(jsonb_build_object('date',s.captured_on,'value',s.metrics->'followers')
      ORDER BY s.captured_on),'[]') FROM social_metric_snapshots s
     WHERE s.connection_id=c.id AND s.actor_id=a AND s.post_id IS NULL AND s.metrics ? 'followers'
      AND NOT ('followers'=ANY(s.missing_fields)) AND s.captured_on>=(since AT TIME ZONE 'UTC')::date),
    -- Posts with a known publish time; day7 is the settled day-7 numbers (null until settled, or when day 7 was missed).
    'posts',(SELECT coalesce(jsonb_agg(jsonb_build_object('postedAt',x.posted_at,'day7',x.day7) ORDER BY x.posted_at),'[]')
     FROM (SELECT sp.posted_at,f.day7 FROM social_posts sp LEFT JOIN social_post_facts f ON f.post_id=sp.id AND f.actor_id=a
      WHERE sp.connection_id=c.id AND sp.actor_id=a AND sp.posted_at IS NOT NULL AND sp.posted_at>=since
       AND NOT sp.work_erased
       AND NOT EXISTS (SELECT FROM growth_publications gp WHERE gp.actor_id=a AND gp.post_id=sp.id AND gp.simulated)
      ORDER BY sp.posted_at DESC LIMIT 1000) x)) ORDER BY c.created_at,c.id)
   FROM social_connections c LEFT JOIN opc_businesses b ON b.id=c.business_id AND b.actor_id=a
   WHERE c.actor_id=a AND c.role='own' AND c.status NOT IN ('deleting','pending_selection')),'[]'::jsonb));
END $function$;

CREATE OR REPLACE FUNCTION public.publish_monitor_post_history(a uuid, p_post_id uuid, p_window_days integer)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE p social_posts; since date;
BEGIN
 IF p_post_id IS NULL OR p_window_days IS NULL OR p_window_days NOT BETWEEN 1 AND 365 THEN
  RAISE EXCEPTION 'PUBLISH_MONITOR_INPUT_INVALID' USING ERRCODE='22023'; END IF;
 IF NOT publish_monitor_actor_open(a) THEN RAISE EXCEPTION 'PUBLISH_MONITOR_ACCOUNT_CLOSED' USING ERRCODE='42501'; END IF;
 since:=(clock_timestamp() AT TIME ZONE 'UTC')::date-p_window_days;
 SELECT q.* INTO p FROM social_posts q JOIN social_connections c ON c.id=q.connection_id
 WHERE q.id=p_post_id AND q.actor_id=a AND c.role='own' AND c.status NOT IN ('deleting','pending_selection') AND c.actor_id=a
  AND NOT q.work_erased
  AND NOT EXISTS (SELECT FROM growth_publications gp WHERE gp.actor_id=a AND gp.post_id=q.id AND gp.simulated)
  AND COALESCE(q.posted_at,q.created_at)>=clock_timestamp()-make_interval(days=>p_window_days);
 IF p.id IS NULL THEN RAISE EXCEPTION 'PUBLISH_MONITOR_POST_NOT_FOUND' USING ERRCODE='P0002'; END IF;
 RETURN jsonb_build_object('postId',p.id,'snapshots',COALESCE((SELECT jsonb_agg(jsonb_build_object('capturedOn',s.captured_on,
   'metrics',s.metrics,'missingFields',to_jsonb(s.missing_fields),'source',s.source) ORDER BY s.captured_on)
  FROM social_metric_snapshots s WHERE s.post_id=p.id AND s.captured_on>=since),'[]'::jsonb));
END $function$;

CREATE OR REPLACE FUNCTION public.publish_monitor_connections(a uuid)
 RETURNS jsonb
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
 SELECT COALESCE(jsonb_agg(jsonb_build_object('id',c.id,'businessId',c.business_id,
  'accountProjectId',c.account_project_id,'role',c.role,'source',c.source,'platform',c.platform,
  'displayHint',c.display_hint,'status',c.status,'consentRead',c.consent_read,
  'consentAutoTrack',c.consent_auto_track,'consentPublish',c.consent_publish,
  'lastSuccessAt',c.last_success_at,'postCount',(SELECT count(*) FROM social_posts p WHERE p.connection_id=c.id AND p.actor_id=a
    AND NOT p.work_erased
    AND NOT EXISTS (SELECT FROM growth_publications gp WHERE gp.actor_id=a AND gp.post_id=p.id AND gp.simulated)))
  ORDER BY c.created_at,c.id),'[]'::jsonb)
 FROM social_connections c WHERE c.actor_id=a AND c.status NOT IN ('deleting','pending_selection')
$function$;

COMMIT;
