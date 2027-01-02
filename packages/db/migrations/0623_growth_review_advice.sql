-- T-674. Server-only overloads. The original signatures and trial snapshots stay intact.
-- Rollback: turn off WORKSPACE_REVIEW_ADVICE, retain the undo guard for saved direction and rehearsal trials.
-- No table changes. After draining new clients the two overloads can be dropped independently.
-- Apply before deployment. Compatible with old and new clients, safe to repeat.
BEGIN;
SET LOCAL lock_timeout = '5s';

CREATE OR REPLACE FUNCTION public.growth_review_results(a uuid,b uuid,p_ids uuid[],p_advice boolean)
 RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO 'public','pg_temp'
AS $function$
DECLARE old_rows jsonb:=growth_review_results(a,b,p_ids); result jsonb;
BEGIN
 IF p_advice IS NOT TRUE THEN RETURN old_rows; END IF;
 WITH requested AS (
  SELECT g.*,v AS original FROM jsonb_array_elements(old_rows) v JOIN growth_publications g ON g.id=(v->>'id')::uuid
  WHERE g.actor_id=a AND g.business_id=b AND NOT EXISTS(
   SELECT FROM opc_work_ui u WHERE u.actor_id=a AND u.work_item_id=g.work_item_id AND u.deleted)
 ), eligible AS (
  SELECT p.id,p.platform_post_id,p.posted_at,p.connection_id,p.source,p.updated_at,c.platform,coalesce(p.post_url,p.platform_post_id) link
  FROM social_posts p JOIN social_connections c ON c.id=p.connection_id AND c.actor_id=a AND c.business_id=b
  WHERE p.actor_id=a AND c.role='own' AND c.status IN ('connected','reauth_required','quarantined')
    AND c.id IN (SELECT connection_id FROM requested) AND NOT p.work_erased AND p.posted_at<=now()
    AND NOT EXISTS(SELECT FROM growth_publications x LEFT JOIN opc_work_ui u ON u.actor_id=a AND u.work_item_id=x.work_item_id
      WHERE x.actor_id=a AND x.post_id=p.id AND (x.simulated OR u.deleted))
 ), canonical AS (
  SELECT DISTINCT ON(connection_id,platform_post_id) * FROM eligible
  ORDER BY connection_id,platform_post_id,source='manual',updated_at DESC,id
 ), requested_links AS MATERIALIZED (
  -- Resolve only requested publications before matching by link, not every canonical post against the entire account.
  SELECT g.*,o.link FROM requested g
   LEFT JOIN eligible e ON e.id=g.post_id AND e.connection_id=g.connection_id AND e.platform=g.platform
   LEFT JOIN canonical o ON o.connection_id=e.connection_id AND o.platform_post_id=e.platform_post_id
 ), posts AS (
  SELECT DISTINCT ON(connection_id,link) * FROM canonical ORDER BY connection_id,link,source='manual',updated_at DESC,id
 ), raw AS (
  SELECT p.*,f.day7 m FROM posts p JOIN social_post_facts f ON f.post_id=p.id AND f.actor_id=a AND f.business_id=b
   AND f.connection_id=p.connection_id AND f.platform=p.platform AND f.posted_at=p.posted_at
  WHERE f.day7_on<=(now() AT TIME ZONE 'UTC')::date AND p.posted_at<=now()-interval '7 days'
 ), normalized AS (
  SELECT id,connection_id,posted_at,source,platform,
   CASE WHEN platform='x' THEN coalesce(m->'public_metrics.impression_count',m->'impressions',m->'views')
    WHEN platform='tiktok' THEN coalesce(m->'view_count',m->'views') ELSE m->'views' END reach,
   CASE platform WHEN 'x' THEN coalesce(m->'public_metrics.like_count',m->'likes')
    WHEN 'tiktok' THEN coalesce(m->'like_count',m->'likes') ELSE m->'likes' END likes,
   CASE platform WHEN 'x' THEN coalesce(m->'public_metrics.reply_count',m->'comments')
    WHEN 'tiktok' THEN coalesce(m->'comment_count',m->'comments') ELSE m->'comments' END comments,
   CASE platform WHEN 'x' THEN coalesce(m->'public_metrics.retweet_count',m->'shares')
    WHEN 'tiktok' THEN coalesce(m->'share_count',m->'shares') ELSE m->'shares' END shares,
   CASE platform WHEN 'x' THEN coalesce(m->'public_metrics.bookmark_count',m->'saves')
    WHEN 'instagram' THEN coalesce(m->'saved',m->'saves') ELSE m->'saves' END saves
  FROM raw
 ), numbers AS MATERIALIZED (
  SELECT id,connection_id,posted_at,source,platform,reach::numeric n,
   CASE WHEN jsonb_typeof(likes)='number' AND likes>='0'::jsonb THEN likes::numeric END l,
   CASE WHEN jsonb_typeof(comments)='number' AND comments>='0'::jsonb THEN comments::numeric END c,
   CASE WHEN jsonb_typeof(shares)='number' AND shares>='0'::jsonb THEN shares::numeric END s,
   CASE WHEN jsonb_typeof(saves)='number' AND saves>='0'::jsonb THEN saves::numeric END saved
  FROM normalized WHERE jsonb_typeof(reach)='number' AND reach>='0'::jsonb
 ), rates AS MATERIALIZED (
  SELECT id,connection_id,posted_at,source,platform,n,(saved IS NOT NULL) has_saves,
    (l+c+s+coalesce(saved,0))/nullif(n,0) engagement,c/nullif(n,0) comments,
    s/nullif(n,0) shares,saved/nullif(n,0) saves
  FROM numbers
 ), peers AS MATERIALIZED (
  -- percentile_cont takes doubles. Convert each historical value once, keeping exact current values for the snapshot.
  SELECT connection_id,posted_at,has_saves,n::float8 n,engagement::float8 engagement,
    comments::float8 comments,shares::float8 shares,saves::float8 saves FROM rates
 ), shots AS (
  SELECT DISTINCT ON(p.id) p.id,p.posted_at,p.connection_id,jsonb_build_object('id',d.id,'postId',p.id,'platform',d.platform,
    'source',d.source,'rates',d.rates,'openingText',null,'videoSeconds',d.video_seconds,'dropSecond',d.drop_second,
    'capturedOn',d.captured_on,'reviewRunId',null) shot
  FROM posts p JOIN social_post_diagnostics d ON d.actor_id=a AND d.business_id=b AND d.post_id=p.id AND d.platform=p.platform
  WHERE d.source='screenshot' AND d.captured_on<=(now() AT TIME ZONE 'UTC')::date ORDER BY p.id,d.captured_on DESC,d.id
 ), enriched AS MATERIALIZED (
  SELECT g.id,g.original || jsonb_build_object(
   'mature',coalesce(p.posted_at,g.published_at)<=now()-interval '7 days','direction',src.direction,
   -- One history scan per requested post for all five metrics. Keep each sample count independent.
   'dayFacts',coalesce((SELECT jsonb_agg(jsonb_build_object('name',f.k,'value',f.val,'median',f.mid,'count',f.n,
    'source',CASE WHEN x.source='manual' THEN 'user' ELSE 'computed' END) ORDER BY f.k)
    FROM rates x CROSS JOIN LATERAL (
     SELECT percentile_cont(0.5) WITHIN GROUP (ORDER BY y.n) reach,count(*) nr,
      percentile_cont(0.5) WITHIN GROUP (ORDER BY y.engagement) FILTER(WHERE y.has_saves=x.has_saves) engagement,
      count(y.engagement) FILTER(WHERE y.has_saves=x.has_saves) ne,
      percentile_cont(0.5) WITHIN GROUP (ORDER BY y.comments) comments,count(y.comments) nc,
      percentile_cont(0.5) WITHIN GROUP (ORDER BY y.shares) shares,count(y.shares) ns,
      percentile_cont(0.5) WITHIN GROUP (ORDER BY y.saves) saves,count(y.saves) nv
     FROM peers y WHERE y.connection_id=x.connection_id AND y.posted_at<x.posted_at
    ) peer CROSS JOIN LATERAL (VALUES
      (CASE WHEN x.platform='x' THEN 'impressions' ELSE 'views' END,x.n,peer.reach,peer.nr),
      ('engage_rate',x.engagement,peer.engagement,peer.ne),('comment_rate',x.comments,peer.comments,peer.nc),
      ('share_rate',x.shares,peer.shares,peer.ns),('save_rate',x.saves,peer.saves,peer.nv)
    ) f(k,val,mid,n) WHERE x.id=p.id AND f.val IS NOT NULL),'[]'),
   'shot',(SELECT shot FROM shots WHERE id=p.id),
   'history',coalesce((SELECT jsonb_agg(shot ORDER BY posted_at DESC,id) FROM (
    SELECT * FROM shots s WHERE s.connection_id=p.connection_id AND s.posted_at<p.posted_at AND s.id<>p.id
    ORDER BY s.posted_at DESC,s.id LIMIT 10) h),'[]'),
   'next',(SELECT jsonb_build_object('id',s.id,'direction',s.direction,'phase',CASE WHEN s.direction IS NOT NULL AND
      (s.planned_on<st.starts_on+14 OR NOT EXISTS(SELECT FROM growth_plan_slots earlier WHERE earlier.stage_id=s.stage_id
        AND earlier.direction=s.direction AND earlier.planned_on<s.planned_on AND earlier.state IN ('open','taken') AND NOT earlier.undone_add))
      THEN 'direction' WHEN s.planned_on<st.starts_on+21 THEN 'opening' ELSE 'length' END)
     FROM growth_plan_slots s JOIN growth_stages st ON st.id=s.stage_id
     WHERE s.stage_id=src.stage_id AND s.actor_id=a AND s.business_id=b AND s.state='open' AND NOT s.undone_add AND s.reminder_enabled
       AND s.work_item_id IS NULL AND g.platform=ANY(s.platforms) AND s.planned_on>=src.planned_on
       AND NOT EXISTS(SELECT FROM growth_tries t WHERE t.target_slot_id=s.id AND t.state='accepted')
     ORDER BY s.planned_on,s.id LIMIT 1),
   'saved',(SELECT jsonb_build_object('tryId',t.id,'item',t.basis->'advice') FROM growth_tries t
     WHERE t.actor_id=a AND t.business_id=b AND t.publication_id=g.id AND t.platform=g.platform AND NOT t.source_deleted
      AND t.state='accepted' AND jsonb_typeof(t.basis->'advice')='object' ORDER BY t.decided_at DESC,t.id LIMIT 1),
   'tried',coalesce((SELECT jsonb_agg(x.statement ORDER BY x.statement) FROM (
     SELECT l.statement FROM growth_lessons l WHERE l.business_id=b AND l.actor_id=a
       AND (l.platform IS NULL OR l.platform=g.platform) AND l.choice='off'
     UNION
     SELECT t.change FROM growth_tries t JOIN growth_publications src_pub ON src_pub.id=t.publication_id
       AND src_pub.actor_id=a AND src_pub.business_id=b AND src_pub.platform=g.platform AND NOT src_pub.simulated
       AND src_pub.state='published'
      WHERE t.actor_id=a AND t.business_id=b AND t.platform=g.platform AND NOT t.source_deleted
       AND (t.state='accepted' OR (t.state='settled' AND t.carried_out IS TRUE))
   ) x),'[]'),
   'current',(SELECT jsonb_build_object('variable',t.variable,'metric',t.metric,'change',t.change,
       'lessonId',l.id,'results',l.better+l.same+l.worse)
     FROM growth_tries t JOIN growth_lessons l ON l.id=t.lesson_id AND l.actor_id=a AND l.business_id=b
     JOIN growth_publications orig ON orig.id=t.publication_id AND NOT orig.simulated AND orig.state='published'
     WHERE t.actor_id=a AND t.business_id=b AND t.target_work_item_id=g.work_item_id AND t.platform=g.platform
      AND NOT t.source_deleted AND NOT l.source_deleted AND l.choice<>'off' AND l.statement=t.change
      AND t.carried_out IS NOT FALSE AND ((t.state='settled' AND t.result_publication_id=g.id)
       OR (t.state='accepted' AND t.decided_at<=g.published_at)) ORDER BY t.decided_at DESC,t.id LIMIT 1)
  ) body
  FROM requested_links g LEFT JOIN growth_plan_slots src ON src.work_item_id=g.work_item_id AND src.actor_id=a AND src.business_id=b
   LEFT JOIN posts p ON p.connection_id=g.connection_id AND p.link=g.link
 )
 SELECT coalesce(jsonb_agg(body || jsonb_build_object('snapshot',encode(sha256(convert_to(body::text,'utf8')),'hex')) ORDER BY id),'[]')
 INTO result FROM enriched;
 RETURN result;
END $function$;

CREATE OR REPLACE FUNCTION public.growth_decide_review(a uuid, p jsonb, p_server jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE choice jsonb:=p; live jsonb; done jsonb; b uuid:=(p->>'businessId')::uuid; g growth_publications; sl growth_plan_slots; w uuid; l uuid;
 accepted boolean:=p->>'decision'='accepted'; said text; t growth_tries; target uuid:=(p#>>'{target,id}')::uuid;
 locked_work uuid; body_id uuid; copy_id uuid;
BEGIN
 -- A receipt-only probe never recomputes the advice or creates a new request.
 IF p_server IS NULL THEN RETURN growth_begin(a,choice,'decide_review'); END IF;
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
 IF g.simulated THEN
  IF choice?'adviceKey' THEN PERFORM growth_refuse('GROWTH_INPUT_INVALID'); END IF;
  p:=p||jsonb_build_object('lessonId',null,'basis',jsonb_build_object('watchedVideo',false,'simulated',true,
     'asOf',now(),'facts','[]'::jsonb,'comparedPosts',0));
 ELSE
  live:=growth_review_results(a,b,ARRAY[g.id],true)->0;
  IF live IS NULL OR live->>'snapshot' IS DISTINCT FROM p_server->>'snapshot'
   THEN PERFORM growth_refuse('GROWTH_VERSION_CONFLICT'); END IF;
  IF choice?'adviceKey' AND accepted AND (p#>>'{target,kind}' IS DISTINCT FROM 'slot' OR locked_work IS NOT NULL
     OR (p_server->>'variable'='direction' AND target IS DISTINCT FROM (live#>>'{next,id}')::uuid))
   THEN PERFORM growth_refuse('GROWTH_VERSION_CONFLICT'); END IF;
  p:=p||jsonb_build_object('variable',p_server->'variable','change',p_server->'change','metric',p_server->'metric',
     'basis',p_server->'basis','lessonId',p_server->'lessonId');
 END IF;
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
  IF g.simulated OR p->>'variable'='direction' THEN
   l:=NULL;
  ELSIF l IS NULL THEN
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
 RETURN growth_done(a,choice,'decide_review',jsonb_build_object('tryId',t.id,'revision',t.revision,'lessonId',l,'targetSlotId',sl.id,'targetWorkItemId',w));
END $function$;

CREATE OR REPLACE FUNCTION public.growth_plan_preview(a uuid, p jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE b uuid:=(p->>'businessId')::uuid; sid uuid:=(p->>'stageId')::uuid; direct uuid:=(p->>'workId')::uuid;
 c growth_plan_changes; ids uuid[]:='{}'; s growth_stages; ctx jsonb; result jsonb; x jsonb; k text; r jsonb;
 today date; tz text; additions int:=0; targets jsonb:='{}'; goals jsonb:='[]'; affected uuid[]:='{}'; reminder date;
 slots_used int; prior jsonb; t jsonb; plat text; changes jsonb:=p->'changes';
BEGIN
 IF jsonb_typeof(p) IS DISTINCT FROM 'object' OR b IS NULL OR octet_length(p::text)>200000
  THEN PERFORM growth_refuse('GROWTH_INPUT_INVALID'); END IF;
 IF NOT publish_monitor_actor_open(a) OR NOT EXISTS(SELECT FROM opc_businesses WHERE actor_id=a AND id=b
    AND strategy_version=1 AND archived_at IS NULL AND erased_at IS NULL)
 THEN PERFORM growth_refuse('GROWTH_NOT_FOUND'); END IF;
 IF p?'undoOf' THEN
  IF p-ARRAY['businessId','undoOf']<>'{}' THEN PERFORM growth_refuse('GROWTH_INPUT_INVALID'); END IF;
  SELECT * INTO c FROM growth_plan_changes WHERE actor_id=a AND business_id=b AND change_id=(p->>'undoOf')::uuid AND undo_of IS NULL;
  IF NOT FOUND THEN PERFORM growth_refuse('GROWTH_NOT_FOUND'); END IF;
  IF EXISTS(SELECT FROM growth_plan_changes WHERE undo_of=c.change_id) THEN PERFORM growth_refuse('GROWTH_ALREADY_UNDONE'); END IF;
  ids:=c.slots; sid:=c.stage_id; direct:=c.direct_work; prior:=c.before_state;
  SELECT jsonb_agg(jsonb_build_object('slotId',id) ORDER BY id) INTO changes FROM unnest(ids) id;
 ELSIF direct IS NOT NULL THEN
  IF p-ARRAY['businessId','workId','revision','reminderOn']<>'{}' OR NOT p?'reminderOn'
   OR (p->>'reminderOn' IS NOT NULL AND (p->>'reminderOn' !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$'
      OR NOT pg_input_is_valid(p->>'reminderOn','date')))
  THEN PERFORM growth_refuse('GROWTH_INPUT_INVALID'); END IF;
 ELSE
  IF p-ARRAY['businessId','stageId','planRevision','revision','changes','goals']<>'{}'
    OR jsonb_typeof(changes) IS DISTINCT FROM 'array' OR jsonb_array_length(changes) NOT BETWEEN 1 AND 100
   THEN PERFORM growth_refuse('GROWTH_INPUT_INVALID'); END IF;
  ids:=ARRAY(SELECT DISTINCT (v->>'slotId')::uuid FROM jsonb_array_elements(changes) v ORDER BY 1);
  IF cardinality(ids)<>jsonb_array_length(changes) OR array_position(ids,NULL) IS NOT NULL
   THEN PERFORM growth_refuse('GROWTH_INPUT_INVALID'); END IF;
 END IF;
 ctx:=growth_plan_snapshot(a,b,sid,ids,direct);
 IF octet_length(ctx::text)>1000000 THEN PERFORM growth_refuse('GROWTH_INPUT_INVALID'); END IF;
 IF prior IS NOT NULL AND direct IS NULL THEN
  ctx:=growth_plan_scope(ctx,ARRAY(SELECT jsonb_object_keys(c.after_state->'bindings')
    UNION SELECT jsonb_object_keys(c.after_state->'goals')));
 END IF;
 IF prior IS NOT NULL AND ctx IS DISTINCT FROM c.after_state THEN PERFORM growth_refuse('GROWTH_VERSION_CONFLICT'); END IF;
 IF EXISTS(SELECT FROM jsonb_array_elements(ctx->'works') w WHERE w->'locked'='true')
 THEN PERFORM growth_refuse('GROWTH_TARGET_PUBLISHED'); END IF;
 IF direct IS NOT NULL THEN
  tz:=growth_plan_zone(a,b);
  today:=(statement_timestamp() AT TIME ZONE tz)::date;
  IF prior IS NOT NULL THEN reminder:=(prior#>>'{works,0,reminder}')::date;
  ELSE
   IF p->'revision' IS DISTINCT FROM ctx#>'{works,0,revision}' THEN PERFORM growth_refuse('GROWTH_VERSION_CONFLICT'); END IF;
   reminder:=(p->>'reminderOn')::date;
  END IF;
  IF (prior IS NULL AND reminder<today) OR reminder IS NOT DISTINCT FROM (ctx#>>'{works,0,reminder}')::date
   THEN PERFORM growth_refuse('GROWTH_INPUT_INVALID'); END IF;
 ELSE
  SELECT * INTO s FROM growth_stages WHERE id=sid AND actor_id=a AND business_id=b;
  tz:=s.time_zone; today:=(statement_timestamp() AT TIME ZONE tz)::date;
  IF today>=s.starts_on+28 THEN PERFORM growth_refuse('GROWTH_STAGE_ENDED'); END IF;
  IF prior IS NULL AND (p->'revision' IS DISTINCT FROM ctx->'revision' OR p->'planRevision' IS DISTINCT FROM ctx->'planRevision')
   THEN PERFORM growth_refuse('GROWTH_VERSION_CONFLICT'); END IF;
  goals:=growth_plan_goals(s,ctx,coalesce(p->'goals','[]'),prior,today);
  FOR x IN SELECT * FROM jsonb_array_elements(changes) LOOP
   k:=x->>'slotId';
   IF NOT (ctx->'slots'?k) THEN PERFORM growth_refuse('GROWTH_INPUT_INVALID'); END IF;
   IF ctx->'slots'->k='null' THEN
    IF EXISTS(SELECT FROM growth_plan_slots WHERE id=k::uuid) THEN PERFORM growth_refuse('GROWTH_NOT_FOUND'); END IF;
    additions:=additions+1;
   END IF;
   r:=growth_plan_item(x,ctx->'slots'->k,prior->'slots'->k);
   IF r->>'state'='taken' AND r->>'work_item_id' IS NULL THEN PERFORM growth_refuse('GROWTH_NOT_FOUND'); END IF;
   IF (r->>'planned_on')::date NOT BETWEEN s.starts_on AND s.starts_on+27 OR
     (prior IS NULL AND (r->>'planned_on')::date<today AND r->>'planned_on' IS DISTINCT FROM ctx->'slots'->k->>'planned_on')
   THEN PERFORM growth_refuse('GROWTH_INPUT_INVALID'); END IF;
   IF r->'undone_add'='true' AND EXISTS(SELECT FROM growth_tries WHERE target_slot_id=k::uuid)
    THEN PERFORM growth_refuse('GROWTH_TARGET_TAKEN'); END IF;
   targets:=targets||jsonb_build_object(k,r||jsonb_build_object('revision',coalesce((ctx->'slots'->k->>'revision')::int,0)+1));
  END LOOP;
  SELECT count(*) INTO slots_used FROM growth_plan_slots WHERE stage_id=sid AND NOT undone_add;
  IF slots_used+additions>200 THEN PERFORM growth_refuse('GROWTH_INPUT_INVALID'); END IF;
  -- A removed account must not prevent dropping its platform or skipping the slot.
  -- Reopening or undoing the removal revalidates every platform in the restored commitment.
  FOR plat IN SELECT DISTINCT v FROM jsonb_each(targets) y
   CROSS JOIN LATERAL jsonb_array_elements_text(y.value->'platforms') v
   WHERE y.value->>'state'='open'
  LOOP
   IF NOT (ctx->'bindings'?plat) OR (NOT EXISTS(SELECT FROM jsonb_array_elements(goals) g WHERE g->>'platform'=plat)
     AND (ctx->'goals'->plat->'binding' IS DISTINCT FROM ctx->'bindings'->plat->'id'
     OR ctx->'goals'->plat->'position' IS DISTINCT FROM ctx->'position'))
   THEN PERFORM growth_refuse('GROWTH_POSITIONING_REQUIRED'); END IF;
  END LOOP;
  IF prior IS NULL THEN
   affected:=ARRAY(SELECT (v->>'id')::uuid FROM jsonb_array_elements(ctx->'trials') v
     WHERE v->>'state'='accepted' AND ctx->'slots'->(v->>'slot')->>'state'='open' AND
     (targets->(v->>'slot')->>'state'='skipped' OR NOT (targets->(v->>'slot')->'platforms'?(v->>'platform'))) ORDER BY 1);
  ELSE
   affected:=c.withdrawn;
   FOR t IN SELECT v FROM jsonb_array_elements(ctx->'trials') v WHERE (v->>'id')::uuid=ANY(affected) LOOP
    r:=targets->(t->>'slot');
    IF (t->>'state'='withdrawn' AND t->'published'='true' AND t->'executed'='false'
      AND (t->'lessonLive'='true' OR (t->'lesson'='null'::jsonb AND (t->>'variable'='direction' OR EXISTS(
        SELECT FROM growth_publications gp WHERE gp.id=(t->>'publication')::uuid AND gp.actor_id=a AND gp.business_id=b AND gp.simulated))))
      AND r->>'state'='open' AND r->'platforms'?(t->>'platform') AND t->'work'=r->'work_item_id'
      AND t->>'sourceWork' IS DISTINCT FROM r->>'work_item_id'
      AND EXISTS(SELECT FROM jsonb_array_elements(prior->'trials') v WHERE v->'id'=t->'id' AND v->>'state'='accepted'
        AND (v->>'revision')::int+1=(t->>'revision')::int)
      AND NOT EXISTS(SELECT FROM growth_tries other WHERE other.state='accepted' AND
       (other.target_slot_id=(t->>'slot')::uuid OR other.target_work_item_id=(t->>'work')::uuid OR
        (other.publication_id=(t->>'publication')::uuid AND other.variable=t->>'variable')))) IS NOT TRUE
     THEN PERFORM growth_refuse('GROWTH_TARGET_TAKEN'); END IF;
   END LOOP;
  END IF;
 END IF;
 IF direct IS NULL AND prior IS NULL THEN
  ctx:=growth_plan_scope(ctx,ARRAY(
   SELECT jsonb_array_elements_text(value->'platforms') FROM jsonb_each(ctx->'slots')
   UNION SELECT jsonb_array_elements_text(value->'platforms') FROM jsonb_each(targets)
   UNION SELECT v->>'platform' FROM jsonb_array_elements(goals) v
   UNION SELECT v->>'platform' FROM jsonb_array_elements(ctx->'trials') v
   UNION SELECT v->>'platform' FROM jsonb_array_elements(ctx->'works') v
   UNION SELECT wt->>'platform' FROM jsonb_array_elements(ctx->'works') v CROSS JOIN LATERAL jsonb_array_elements(v->'targets') wt));
 END IF;
 result:=jsonb_build_object('basis',ctx,'targets',targets,'trialIds',affected,'goals',goals,'today',today,'zone',tz,
   'used',slots_used,'reminderOn',reminder,'undoOf',c.change_id);
 RETURN result||jsonb_build_object('previewHash',encode(sha256(convert_to(jsonb_build_array(a,p,result)::text,'utf8')),'hex'));
END $function$;

REVOKE ALL ON FUNCTION public.growth_review_results(uuid,uuid,uuid[],boolean),
 public.growth_decide_review(uuid,jsonb,jsonb) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.growth_review_results(uuid,uuid,uuid[],boolean),
 public.growth_decide_review(uuid,jsonb,jsonb) TO service_role;

COMMIT;
