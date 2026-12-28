-- T-504. The summary stays v1. Old review writes without the source or target snapshot
-- fail closed (successful request IDs still replay). Keep review off until clients have updated.
-- Repeatable: replaces functions only. To roll back, keep review disabled, restore the four
-- prior definitions from the parent revision, then drop growth_has_figures(text). No row rewrite.
CREATE OR REPLACE FUNCTION public.growth_has_figures(value text)
 RETURNS boolean
 LANGUAGE sql IMMUTABLE STRICT
 SET search_path TO 'public', 'pg_temp'
AS $function$
 -- Normalize full-width, circled and superscript forms. Keep ordinary wording like 一个问题.
 -- Non-ASCII Unicode decimal ranges (Nd). PG17 [:digit:] only recognizes ASCII in the local database.
 SELECT normalize(value, NFKC) COLLATE "C" ~*
  ('[0-9' ||
   U&'\0660-\0669\06f0-\06f9\07c0-\07c9\0966-\096f\09e6-\09ef\0a66-\0a6f\0ae6-\0aef\0b66-\0b6f' ||
   U&'\0be6-\0bef\0c66-\0c6f\0ce6-\0cef\0d66-\0d6f\0de6-\0def\0e50-\0e59\0ed0-\0ed9\0f20-\0f29' ||
   U&'\1040-\1049\1090-\1099\17e0-\17e9\1810-\1819\1946-\194f\19d0-\19d9\1a80-\1a89\1a90-\1a99' ||
   U&'\1b50-\1b59\1bb0-\1bb9\1c40-\1c49\1c50-\1c59\a620-\a629\a8d0-\a8d9\a900-\a909\a9d0-\a9d9' ||
   U&'\a9f0-\a9f9\aa50-\aa59\abf0-\abf9\ff10-\ff19\+0104a0-\+0104a9\+010d30-\+010d39\+010d40-\+010d49\+011066-\+01106f' ||
   U&'\+0110f0-\+0110f9\+011136-\+01113f\+0111d0-\+0111d9\+0112f0-\+0112f9\+011450-\+011459\+0114d0-\+0114d9\+011650-\+011659\+0116c0-\+0116c9' ||
   U&'\+0116d0-\+0116e3\+011730-\+011739\+0118e0-\+0118e9\+011950-\+011959\+011bf0-\+011bf9\+011c50-\+011c59\+011d50-\+011d59\+011da0-\+011da9' ||
   U&'\+011de0-\+011de9\+011f50-\+011f59\+016130-\+016139\+016a60-\+016a69\+016ac0-\+016ac9\+016b50-\+016b59\+016d70-\+016d79\+01ccf0-\+01ccf9' ||
   U&'\+01d7ce-\+01d7ff\+01e140-\+01e149\+01e2f0-\+01e2f9\+01e4f0-\+01e4f9\+01e5f1-\+01e5fa\+01e950-\+01e959\+01fbf0-\+01fbf9' ||
   ']|(?!千万别|万一)[零〇一二两兩三四五六七八九十百千万萬亿億壹贰貳叁參肆伍陆陸柒捌玖拾佰仟]{2,}|' ||
   '[百千万萬亿億]分之|[破超达達][百千万萬亿億]|[零〇一二两兩三四五六七八九十百千万萬亿億](%|倍|播放|评论|点赞|转发|展示)|[零〇二两兩三四五六七八九十百千万萬亿億](次|条|條)|' ||
   '\m(zero|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|thirteen|fourteen|fifteen|sixteen|seventeen|eighteen|nineteen|twenty|thirty|forty|fifty|sixty|seventy|eighty|ninety|hundred|thousand|million|billion)[\s-]+(hundred|thousand|million|billion|percent|views?|likes?|comments?|shares?|impressions?|plays?|followers?)\M')
$function$;
REVOKE ALL ON FUNCTION public.growth_has_figures(text) FROM PUBLIC, anon, authenticated, service_role;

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
 IF accepted AND EXISTS(SELECT FROM opc_businesses WHERE actor_id=a AND id=b AND strategy_version=1) THEN
  PERFORM growth_position_lock(a,b);
 END IF;
 done:=growth_begin(a,p,'decide_review');
 IF done IS NOT NULL THEN RETURN done; END IF;
 IF accepted AND EXISTS(SELECT FROM opc_businesses WHERE actor_id=a AND id=b AND strategy_version=1) THEN
  PERFORM report_membership_check(a);
 END IF;
 IF accepted IS NULL OR accepted<>(target IS NOT NULL) OR (NOT accepted AND p->>'lessonId' IS NOT NULL)
  THEN PERFORM growth_refuse('GROWTH_INPUT_INVALID'); END IF;
 SELECT * INTO g FROM growth_publications WHERE id=(p->>'publicationId')::uuid AND business_id=b FOR UPDATE;
 -- Legacy first-loop simulations can still seed a rehearsal. New snapshots cannot seed evidence.
 IF g.id IS NULL OR g.simulation_batch IS NOT NULL OR EXISTS(
   SELECT FROM opc_work_ui WHERE actor_id=a AND work_item_id=g.work_item_id AND deleted) THEN PERFORM growth_refuse('GROWTH_NOT_FOUND'); END IF;
 IF g.state<>'published' THEN PERFORM growth_refuse('GROWTH_NOT_PUBLISHED'); END IF;
 IF g.revision IS DISTINCT FROM (p->>'expectedPublicationRevision')::int THEN
  PERFORM growth_refuse('GROWTH_VERSION_CONFLICT'); END IF;
 -- No provider watch receipt exists yet. Observations belong in erasable basis, not permanent text.
 IF p#>'{basis,watchedVideo}' IS DISTINCT FROM 'false'::jsonb OR growth_has_figures(p->>'change')
    OR growth_has_figures(p->>'metric') THEN PERFORM growth_refuse('GROWTH_INPUT_INVALID'); END IF;
 -- The advice outlives the work, so it must not carry the work's title.
 IF EXISTS(SELECT 1 FROM (SELECT title FROM opc_item_edits WHERE work_item_id=g.work_item_id UNION SELECT work_title FROM artifact_projects
  WHERE id=g.work_item_id
   UNION SELECT title FROM growth_platform_versions WHERE work_item_id=g.work_item_id
   UNION SELECT title FROM opc_content_versions WHERE work_item_id=g.work_item_id
   UNION SELECT original_title FROM growth_work_origins WHERE work_item_id=g.work_item_id
   UNION SELECT title FROM growth_plan_slots WHERE work_item_id=g.work_item_id) x WHERE char_length(title)>=4 AND position(title IN p->>'change')>0) THEN
  PERFORM growth_refuse('GROWTH_TEXT_NAMES_WORK'); END IF;
 IF accepted THEN
  IF p#>>'{target,kind}'='slot' THEN
   SELECT * INTO sl FROM growth_plan_slots WHERE id=target AND business_id=b FOR UPDATE;
   IF sl.id IS NULL THEN PERFORM growth_refuse('GROWTH_NOT_FOUND'); END IF;
   IF sl.state NOT IN ('open','taken')
    OR sl.revision IS DISTINCT FROM (p#>>'{target,expectedRevision}')::int THEN PERFORM growth_refuse('GROWTH_VERSION_CONFLICT'); END IF;
   IF NOT EXISTS(SELECT FROM growth_work_origins WHERE work_item_id=sl.work_item_id) AND g.platform<>ALL(sl.platforms) THEN PERFORM growth_refuse('GROWTH_PLATFORM_MISMATCH'); END IF;
   w:=sl.work_item_id;
  ELSIF p#>>'{target,kind}'='work' THEN
   w:=growth_work(a,b,target);
   SELECT * INTO sl FROM growth_plan_slots WHERE work_item_id=w FOR UPDATE;
  ELSE PERFORM growth_refuse('GROWTH_INPUT_INVALID');
  END IF;
  IF w IS DISTINCT FROM locked_work THEN PERFORM growth_refuse('GROWTH_VERSION_CONFLICT'); END IF;
  IF w IS NOT NULL AND EXISTS(SELECT FROM opc_work_ui WHERE actor_id=a AND work_item_id=w AND (deleted OR archived))
   THEN PERFORM growth_refuse('GROWTH_NOT_FOUND'); END IF;
  IF EXISTS(SELECT FROM growth_work_origins o WHERE o.work_item_id=w) THEN
   PERFORM growth_review_target(a,b,w,g.platform,p#>'{target,proof}');
  ELSE
   -- Both direct work and slot adoption need the exact versions shown. Missing is not null.
   IF w IS NOT NULL THEN
    PERFORM growth_copy_access(a,b,w);
    SELECT id INTO body_id FROM opc_content_versions WHERE actor_id=a AND work_item_id=w
     AND kind=CASE WHEN opc_item_content_type(w)='video' THEN 'script' ELSE 'brief' END ORDER BY version DESC LIMIT 1;
    SELECT id INTO copy_id FROM opc_content_versions WHERE actor_id=a AND work_item_id=w AND kind='copy' ORDER BY version DESC LIMIT 1;
   END IF;
   IF NOT ((p->'target') ?& ARRAY['contentVersionId','copyVersionId'])
    OR body_id IS DISTINCT FROM (p#>>'{target,contentVersionId}')::uuid
    OR copy_id IS DISTINCT FROM (p#>>'{target,copyVersionId}')::uuid THEN PERFORM growth_refuse('GROWTH_VERSION_CONFLICT'); END IF;
  END IF;
  IF w=g.work_item_id THEN PERFORM growth_refuse('GROWTH_INPUT_INVALID'); END IF;
  -- Advice can only be carried out by something that is not out yet.
  IF w IS NOT NULL AND NOT EXISTS(SELECT FROM growth_work_origins WHERE work_item_id=w) AND growth_target_locked(w,g.platform)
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

CREATE OR REPLACE FUNCTION public.growth_save_lesson(a uuid, p jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE done jsonb:=growth_begin(a,p,
 'save_lesson'); b uuid:=(p->>'businessId')::uuid; x jsonb:=p->'change'; k uuid:=(p#>>'{change,lessonId}')::uuid; l growth_lessons;
BEGIN
 IF done IS NOT NULL THEN RETURN done; END IF;
 IF x->>'op' IN ('add','edit') AND growth_has_figures(x->>'statement') THEN PERFORM growth_refuse('GROWTH_INPUT_INVALID'); END IF;
 SELECT * INTO l FROM growth_lessons WHERE id=k FOR UPDATE;
 IF x->>'op'='add' THEN
  IF k IS NULL OR l.id IS NOT NULL OR (SELECT count(*) FROM growth_lessons WHERE business_id=b)>=200 THEN PERFORM growth_refuse('GROWTH_INPUT_INVALID'); END IF;
  INSERT INTO growth_lessons(id,actor_id,business_id,platform,statement,origin,choice) VALUES(k,a,b,x->>'platform',x->>'statement','user',
   'on') RETURNING * INTO l;
 ELSE
  IF l.id IS NULL OR l.business_id<>b THEN PERFORM growth_refuse('GROWTH_NOT_FOUND'); END IF;
  IF l.revision IS DISTINCT FROM (x->>'expectedRevision')::int THEN PERFORM growth_refuse('GROWTH_VERSION_CONFLICT'); END IF;
  -- What was tested is this very sentence: another sentence starts its own count as another lesson.
  IF x->>'op'='edit' AND l.statement IS DISTINCT FROM x->>'statement' AND (l.better+l.same+l.worse>0
    OR EXISTS(SELECT 1 FROM growth_tries WHERE lesson_id=k AND state IN ('accepted','settled'))) THEN PERFORM growth_refuse('GROWTH_LESSON_TESTED'); END IF;
  IF x->>'op'='edit' THEN UPDATE growth_lessons SET statement=x->>'statement',revision=revision+1,updated_at=clock_timestamp() WHERE id=k RETURNING * INTO l;
  ELSIF x->>'op'='choose' THEN UPDATE growth_lessons SET choice=x->>'choice',revision=revision+1,updated_at=clock_timestamp() WHERE id=k RETURNING * INTO l;
  ELSIF x->>'op'='remove' THEN DELETE FROM growth_lessons WHERE id=k;
  ELSE PERFORM growth_refuse('GROWTH_INPUT_INVALID'); END IF;
 END IF;
 RETURN growth_done(a,p,'save_lesson',jsonb_build_object('lessonId',k,'revision',l.revision));
END $function$;

CREATE OR REPLACE FUNCTION public.growth_settle_try(a uuid, p jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE done jsonb:=growth_begin(a,p,
 'settle_try'); b uuid:=(p->>'businessId')::uuid; t growth_tries; g growth_publications; r jsonb:=p->'result'; o text:=p#>>'{result,outcome}';
 source_value numeric; result_value numeric;
BEGIN
 IF done IS NOT NULL THEN RETURN done; END IF;
 SELECT * INTO t FROM growth_tries WHERE id=(p->>'tryId')::uuid AND business_id=b FOR UPDATE;
 IF t.id IS NULL THEN PERFORM growth_refuse('GROWTH_NOT_FOUND'); END IF;
 IF t.state<>'accepted' THEN PERFORM growth_refuse('GROWTH_TRY_CLOSED'); END IF;
 IF t.revision IS DISTINCT FROM (p->>'expectedRevision')::int THEN PERFORM growth_refuse('GROWTH_VERSION_CONFLICT'); END IF;
 IF r->>'kind'='withdrawn' THEN
  UPDATE growth_tries SET state='withdrawn',revision=revision+1,updated_at=clock_timestamp() WHERE id=t.id RETURNING * INTO t;
 ELSE
  IF r->>'kind' IS DISTINCT FROM 'settled' OR o IS NULL OR (r->>'carriedOut')::boolean IS NULL OR (o<>'insufficient' AND NOT (r->>'carriedOut')::boolean) THEN
   PERFORM growth_refuse('GROWTH_INPUT_INVALID'); END IF;
  IF r->>'publicationId' IS NOT NULL THEN
   SELECT * INTO g FROM growth_publications WHERE id=(r->>'publicationId')::uuid AND business_id=b FOR UPDATE;
   IF g.id IS NULL OR g.work_item_id IS DISTINCT FROM t.target_work_item_id THEN PERFORM growth_refuse('GROWTH_NOT_FOUND'); END IF;
   IF g.platform<>t.platform THEN PERFORM growth_refuse('GROWTH_PLATFORM_MISMATCH'); END IF;
  END IF;
  IF o<>'insufficient' THEN
   -- Compare the same observation window and metric on two distinct platform posts.
   -- Never take numbers from the request, a simulation, a manually entered post or a different account.
   -- Day-seven facts are frozen. Live snapshots may be refreshed that day or expire later.
   WITH evidence AS (
    SELECT pub.id,sp.platform_post_id,sp.posted_at,sp.post_url,f.day7->t.metric AS val
    FROM growth_publications pub
    JOIN social_connections c ON c.id=pub.connection_id AND c.role='own' AND c.actor_id=a AND c.business_id=b AND c.platform=t.platform
    JOIN social_posts sp ON sp.id=pub.post_id AND sp.actor_id=a AND sp.connection_id=c.id AND NOT sp.work_erased AND sp.source<>'manual'
    JOIN social_post_facts f ON f.post_id=sp.id AND f.connection_id=c.id AND f.actor_id=a AND f.business_id=b AND f.platform=t.platform
    WHERE pub.id IN (t.publication_id,g.id) AND pub.actor_id=a AND pub.business_id=b AND pub.platform=t.platform
     AND NOT t.source_deleted AND pub.connection_id=g.connection_id AND pub.state='published' AND NOT pub.simulated
     AND f.posted_at=sp.posted_at AND sp.posted_at<=now()-interval '7 days' AND f.day7_on<=(now() AT TIME ZONE 'UTC')::date
     AND jsonb_typeof(f.day7->t.metric)='number' AND f.day7->t.metric>='0'::jsonb
     AND t.metric IN ('comments',CASE WHEN t.platform='x' THEN 'impressions' ELSE 'views' END)
   )
   SELECT src.val::numeric,dst.val::numeric INTO source_value,result_value FROM evidence src CROSS JOIN evidence dst
    WHERE src.id=t.publication_id AND dst.id=g.id AND src.platform_post_id<>dst.platform_post_id
     AND (src.post_url IS NULL OR dst.post_url IS DISTINCT FROM src.post_url) AND src.posted_at<dst.posted_at
     AND dst.posted_at>=t.decided_at;
   IF source_value IS NULL OR result_value IS NULL THEN PERFORM growth_refuse('GROWTH_NO_DATA'); END IF;
   IF o<> (CASE WHEN result_value>source_value THEN 'better' WHEN result_value<source_value THEN 'worse' ELSE 'same' END)
    THEN PERFORM growth_refuse('GROWTH_INPUT_INVALID'); END IF;
  END IF;
  -- One real publication is one sample, however many decisions name it.
  IF o<>'insufficient' AND EXISTS(SELECT 1 FROM growth_tries WHERE result_publication_id=g.id AND state='settled' AND outcome<>'insufficient')
   THEN PERFORM growth_refuse('GROWTH_RESULT_COUNTED'); END IF;
  UPDATE growth_tries SET state='settled',outcome=o,carried_out=(r->>'carriedOut')::boolean,result_publication_id=g.id,revision=revision+1,
   updated_at=clock_timestamp() WHERE id=t.id RETURNING * INTO t;
  UPDATE growth_lessons SET better=better+(o='better')::int,same=same+(o='same')::int,worse=worse+(o='worse')::int,revision=revision+1,
   updated_at=clock_timestamp() WHERE id=t.lesson_id AND o<>'insufficient';
 END IF;
 RETURN growth_done(a,p,'settle_try',jsonb_build_object('tryId',t.id,'revision',t.revision,'state',t.state,'lessonId',t.lesson_id));
END $function$;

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
   FROM growth_plan_slots l WHERE l.stage_id=s.id AND NOT l.undone_add AND l.reminder_enabled),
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
   FROM ((SELECT * FROM growth_tries WHERE business_id=b ORDER BY state='accepted' DESC,decided_at DESC,id LIMIT 100)
    UNION SELECT x.* FROM growth_tries x JOIN growth_plan_slots sl ON sl.stage_id=s.id
     AND (x.target_slot_id=sl.id OR x.target_work_item_id=sl.work_item_id)
     WHERE x.business_id=b AND x.state='accepted') t),
  'lessons',(SELECT coalesce(jsonb_agg(jsonb_build_object('id',l.id,'revision',l.revision,'platform',l.platform,'statement',l.statement,'origin',l.origin,
    'choice',l.choice,'better',l.better,'same',l.same,'worse',l.worse,'sourceDeleted',l.source_deleted) ORDER BY l.updated_at DESC,l.id),'[]')
   FROM ((SELECT * FROM growth_lessons WHERE business_id=b ORDER BY updated_at DESC,id LIMIT 200)
    UNION SELECT * FROM growth_lessons WHERE business_id=b AND choice='on') l));
END $function$;
