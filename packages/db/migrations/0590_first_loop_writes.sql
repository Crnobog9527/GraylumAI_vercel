-- Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved.
-- Repeatable; on rollback remove the entry points after reverting the client.
-- Preserve saved works, receipts and the nullable snapshot reference.
BEGIN;
SET LOCAL lock_timeout='5s';
ALTER TABLE public.growth_publications ADD COLUMN IF NOT EXISTS copy_version_id uuid;

-- A confirmed plan slot becomes a normal editable work. Reuse all of the existing
-- plan, handoff, source, session and lesson checks in the same transaction.
CREATE OR REPLACE FUNCTION public.growth_start_work(a uuid,p jsonb) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE done jsonb:=growth_begin(a,p,'start_work'); b uuid:=(p->>'businessId')::uuid;
 sl growth_plan_slots; ac opc_accounts; draft uuid; src uuid; n bigint; plan jsonb; made jsonb;
 plat text:=p->>'platform'; title text:=btrim(p->>'title'); w uuid;
BEGIN
 IF done IS NOT NULL THEN RETURN done; END IF;
 PERFORM pg_advisory_xact_lock(hashtextextended(a::text,107));
 SELECT * INTO sl FROM growth_plan_slots WHERE id=(p->>'slotId')::uuid AND business_id=b AND actor_id=a FOR UPDATE;
 IF sl.id IS NULL THEN PERFORM growth_refuse('GROWTH_NOT_FOUND'); END IF;
 IF sl.state<>'open' OR sl.revision IS DISTINCT FROM (p->>'expectedRevision')::int THEN PERFORM growth_refuse('GROWTH_VERSION_CONFLICT'); END IF;
 IF plat IS NULL OR plat<>ALL(sl.platforms) THEN PERFORM growth_refuse('GROWTH_PLATFORM_MISMATCH'); END IF;
 IF title IS NULL OR char_length(title) NOT BETWEEN 1 AND 160 THEN PERFORM growth_refuse('GROWTH_INPUT_INVALID'); END IF;
 SELECT o.current_source_version_id,d.draft_id INTO src,draft FROM opc_businesses o
  JOIN artifact_versions v ON v.id=o.current_source_version_id
  JOIN opc_drafts d ON d.project_id=v.project_id AND d.actor_id=a
  JOIN opc_draft_businesses db ON db.draft_id=d.draft_id AND db.business_id=o.id
  WHERE o.id=b AND o.actor_id=a AND o.erased_at IS NULL;
 IF draft IS NULL OR src IS DISTINCT FROM (SELECT g.positioning_version_id FROM growth_goals g
   WHERE g.stage_id=sl.stage_id AND g.platform=plat ORDER BY g.version DESC LIMIT 1) OR opc_source_allowed(a,src) IS NOT TRUE
  THEN PERFORM growth_refuse('GROWTH_POSITIONING_REQUIRED'); END IF;
 IF (SELECT count(*) FROM opc_accounts WHERE business_id=b AND actor_id=a AND platform=plat AND erased_at IS NULL)<>1
  THEN PERFORM growth_refuse('GROWTH_PLATFORM_MISMATCH'); END IF;
 SELECT * INTO ac FROM opc_accounts WHERE business_id=b AND actor_id=a AND platform=plat AND erased_at IS NULL
  FOR UPDATE;
 IF ac.project_id IS NULL THEN PERFORM growth_refuse('GROWTH_NOT_FOUND'); END IF;
 -- The brand goal is still tied to the brand's approved version. A platform can
 -- have its own newer final revision, but only on the same bound strategy.
 IF ac.source_version_id IS DISTINCT FROM src THEN
  SELECT d.draft_id INTO draft FROM opc_account_strategy_drafts link
   JOIN opc_drafts d ON d.draft_id=link.draft_id AND d.actor_id=a
   JOIN artifact_versions v ON v.project_id=d.project_id AND v.id=ac.source_version_id
   JOIN opc_draft_businesses db ON db.draft_id=d.draft_id AND db.business_id=b
   WHERE link.account_project_id=ac.project_id AND link.actor_id=a AND link.current AND (link.root_source_version_id=src
    OR EXISTS(SELECT 1 FROM opc_account_strategy_drafts h JOIN opc_drafts hd ON hd.draft_id=h.draft_id AND hd.actor_id=a
     JOIN artifact_versions bv ON bv.project_id=hd.project_id AND bv.id=src WHERE h.account_project_id=ac.project_id AND h.actor_id=a));
  IF draft IS NULL OR opc_source_allowed(a,ac.source_version_id) IS NOT TRUE THEN PERFORM growth_refuse('GROWTH_POSITIONING_REQUIRED'); END IF;
  src:=ac.source_version_id;
 END IF;
 SELECT coalesce(max(version),0) INTO n FROM opc_plans WHERE draft_id=draft;
 plan:=opc_save_plan(a,draft,gen_random_uuid(),n,src,jsonb_build_array(jsonb_build_object(
   'id',sl.id,'title',title,'brief',coalesce(sl.direction,title),'day',sl.planned_on,
   'platform',plat,'account',ac.account_key,'contentType',
   CASE WHEN 'youtube'=ANY(sl.platforms) THEN 'video' ELSE 'image_text' END)));
 made:=opc_handoff_b1(a,draft,gen_random_uuid(),(plan->>'planId')::uuid,jsonb_build_array(jsonb_build_object(
   'platform',plat,'account',ac.account_key,'expectedRevision',ac.revision)));
 w:=(made#>>'{0,workItemId}')::uuid;
 IF w IS NULL OR (made#>>'{0,projectId}')::uuid IS DISTINCT FROM ac.project_id THEN PERFORM growth_refuse('GROWTH_NOT_FOUND'); END IF;
 -- Handoff re-saves the same positioning. Preserve the revision held by an
 -- in-progress account strategy under the account row lock.
 UPDATE opc_accounts SET revision=ac.revision WHERE project_id=ac.project_id AND source_version_id=src;
 IF NOT FOUND THEN PERFORM growth_refuse('GROWTH_POSITIONING_REQUIRED'); END IF;
 -- Use the topic the user actually confirmed on all pages, independent of later copy edits.
 UPDATE growth_plan_slots SET title=btrim(p->>'title') WHERE id=sl.id;
 PERFORM growth_take_slot(a,p||jsonb_build_object('requestId',gen_random_uuid(),'workItemId',w));
 RETURN growth_done(a,p,'start_work',jsonb_build_object('workItemId',w));
END $$;

-- Staging simulation only. No external account, delivery worker or paid reservation.
-- Bind both immutable versions
-- before completing the receipt, so editing later cannot change what was sent.
CREATE OR REPLACE FUNCTION public.growth_simulate_publication(a uuid,p jsonb) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE done jsonb; b uuid:=(p->>'businessId')::uuid; w uuid:=(p->>'workItemId')::uuid;
 plat text:=p->>'platform'; body opc_content_versions; cp opc_content_versions;
 pub uuid;
BEGIN
 PERFORM 1 FROM opc_items i JOIN artifact_projects ap ON ap.id=i.work_item_id AND ap.actor_id=a
  WHERE i.work_item_id=w FOR NO KEY UPDATE OF i;
 IF NOT FOUND THEN PERFORM growth_refuse('GROWTH_NOT_FOUND'); END IF;
 done:=growth_begin(a,p,'simulate_publication');
 PERFORM growth_copy_access(a,b,w);
 IF done IS NOT NULL THEN RETURN done; END IF;
 IF plat='youtube' AND opc_item_content_type(w) IS DISTINCT FROM 'video' THEN PERFORM growth_refuse('GROWTH_PLATFORM_MISMATCH'); END IF;
 IF NOT EXISTS(SELECT 1 FROM growth_plan_slots WHERE id=(p->>'slotId')::uuid AND business_id=b AND actor_id=a
   AND state='taken' AND work_item_id=w AND plat=ANY(platforms))
  THEN PERFORM growth_refuse('GROWTH_PLATFORM_MISMATCH'); END IF;
 SELECT * INTO body FROM opc_content_versions WHERE actor_id=a AND work_item_id=w
  AND kind=CASE WHEN opc_item_content_type(w)='video' THEN 'script' ELSE 'brief' END ORDER BY version DESC LIMIT 1;
 SELECT * INTO cp FROM opc_content_versions WHERE actor_id=a AND work_item_id=w AND kind='copy' ORDER BY version DESC LIMIT 1;
 IF body.id IS NULL OR cp.id IS NULL OR body.id IS DISTINCT FROM (p->>'contentVersionId')::uuid
  OR cp.id IS DISTINCT FROM (p->>'copyVersionId')::uuid OR body.status<>'final' OR cp.title IS NULL
  OR opc_content_allowed(a,body.id) IS NOT TRUE OR opc_content_allowed(a,cp.id) IS NOT TRUE
  THEN PERFORM growth_refuse('GROWTH_VERSION_CONFLICT'); END IF;
 SELECT id INTO pub FROM growth_publications WHERE work_item_id=w AND platform=plat
  AND simulated AND state='published' AND content_version_id=body.id AND copy_version_id=cp.id;
 IF pub IS NULL THEN
  IF EXISTS(SELECT 1 FROM growth_publications WHERE work_item_id=w AND platform=plat AND state IN ('pending','unknown','published'))
   THEN PERFORM growth_refuse('GROWTH_TARGET_PUBLISHED'); END IF;
  INSERT INTO growth_publications(actor_id,business_id,work_item_id,platform,content_version_id,copy_version_id,source,simulated,state,auto_match)
   VALUES(a,b,w,plat,body.id,cp.id,'manual',true,'pending',false) RETURNING id INTO pub;
  UPDATE growth_publications SET state='published',published_at=clock_timestamp(),revision=revision+1 WHERE id=pub;
 END IF;
 RETURN growth_done(a,p,'simulate_publication',jsonb_build_object('publicationId',pub));
END $$;

-- Separate read keeps the existing strict publication summary compatible.
CREATE OR REPLACE FUNCTION public.growth_simulation_receipt(a uuid,b uuid,p_id uuid) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE pub growth_publications; receipt jsonb;
BEGIN
 IF NOT publish_monitor_actor_open(a) THEN RAISE EXCEPTION 'PUBLISH_MONITOR_ACCOUNT_CLOSED' USING ERRCODE='42501'; END IF;
 SELECT * INTO pub FROM growth_publications
  WHERE id=p_id AND actor_id=a AND business_id=b AND simulated AND state='published';
 IF NOT FOUND THEN PERFORM growth_refuse('GROWTH_NOT_FOUND'); END IF;
 PERFORM 1 FROM opc_items i JOIN artifact_projects ap ON ap.id=i.work_item_id AND ap.actor_id=a
  JOIN opc_accounts ac ON ac.project_id=i.account_project_id AND ac.actor_id=a AND ac.business_id=b
  JOIN opc_businesses biz ON biz.id=b AND biz.actor_id=a
  WHERE i.work_item_id=pub.work_item_id AND biz.archived_at IS NULL AND ac.erased_at IS NULL
   AND ap.content_deleted_at IS NULL AND ap.erased_at IS NULL AND i.erased_at IS NULL AND opc_source_allowed(a,i.source_version_id)
   AND NOT EXISTS(SELECT 1 FROM opc_work_ui ui WHERE ui.actor_id=a AND ui.work_item_id=i.work_item_id AND ui.deleted);
 IF NOT FOUND THEN PERFORM growth_refuse('GROWTH_NOT_FOUND'); END IF;
 SELECT jsonb_build_object('contentVersion',body.version,'copyVersion',cp.version) INTO receipt
  FROM opc_content_versions body JOIN opc_content_versions cp ON cp.work_item_id=body.work_item_id
  WHERE body.id=pub.content_version_id AND cp.id=pub.copy_version_id AND body.work_item_id=pub.work_item_id
   AND body.actor_id=a AND cp.actor_id=a AND body.kind IN ('script','brief') AND cp.kind='copy'
   AND opc_content_allowed(a,body.id) AND opc_content_allowed(a,cp.id);
 IF NOT FOUND THEN PERFORM growth_refuse('GROWTH_NOT_FOUND'); END IF;
 RETURN receipt;
END $$;

-- A deterministic, explicitly simulated response in the work's own session.
-- Open and close atomically with no provider calls. Use the normal script save
-- and revision ancestry, never a synthetic execution or a manual root.
CREATE OR REPLACE FUNCTION public.growth_simulate_script(a uuid,p jsonb) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE done jsonb; b uuid:=(p->>'businessId')::uuid; w uuid:=(p->>'workItemId')::uuid;
 sid uuid; topic text; opened jsonb; closed jsonb; saved jsonb; template text; config jsonb; tid bigint;
BEGIN
 PERFORM 1 FROM opc_items i JOIN artifact_projects ap ON ap.id=i.work_item_id AND ap.actor_id=a
  WHERE i.work_item_id=w FOR NO KEY UPDATE OF i;
 IF NOT FOUND THEN PERFORM growth_refuse('GROWTH_NOT_FOUND'); END IF;
 done:=growth_begin(a,p,'simulate_script');
 PERFORM growth_copy_access(a,b,w);
 SELECT sl.title,s.id INTO topic,sid FROM growth_plan_slots sl
  JOIN opc_items i ON i.work_item_id=sl.work_item_id
  JOIN runtime_sessions s ON s.actor_id=a AND s.scope=jsonb_build_object('kind','work_item','projectId',i.account_project_id,'workItemId',w)
  WHERE sl.id=(p->>'slotId')::uuid AND sl.actor_id=a AND sl.business_id=b AND sl.work_item_id=w
   AND sl.state='taken' AND 'youtube'=ANY(sl.platforms) AND s.content_deleted_at IS NULL AND s.erased_at IS NULL;
 IF topic IS NULL OR opc_item_content_type(w) IS DISTINCT FROM 'video' THEN PERFORM growth_refuse('GROWTH_PLATFORM_MISMATCH'); END IF;
 IF done IS NOT NULL THEN
  IF opc_content_allowed(a,(done->>'id')::uuid) IS NOT TRUE THEN PERFORM growth_refuse('GROWTH_NOT_FOUND'); END IF;
  RETURN done;
 END IF;
 IF EXISTS(SELECT 1 FROM opc_content_versions WHERE work_item_id=w AND kind='script')
  OR EXISTS(SELECT 1 FROM growth_publications WHERE work_item_id=w AND state IN ('pending','unknown','published'))
  THEN PERFORM growth_refuse('GROWTH_VERSION_CONFLICT'); END IF;
 SELECT value::jsonb INTO config FROM system_settings WHERE key='core_path_v2';
 IF config->'enabled' IS DISTINCT FROM 'true'::jsonb OR jsonb_typeof(config->'stopLoss') IS DISTINCT FROM 'object'
  THEN PERFORM growth_refuse('GROWTH_OFF'); END IF;
 template:=E'【模拟脚本】\n今天我们聊聊「'||topic||E'」。我会用一个亲身经历的例子，讲清楚最容易忽略的一步。\n'
  ||E'先看我第一次尝试时遇到的问题，再对比调整之后的效果。轮到你时，可以先从这一步试起。\n你最想看哪一步的细节？';
 opened:=turn_open(a,sid,gen_random_uuid(),'chat',jsonb_build_object(
  'simulation','youtube-script-v1','q',1,'uTurnUsd',0,'gCredits',0,'minCredits',0,'historyItems',0,'inputBytes',octet_length(topic),
  'limits',jsonb_build_object('model',1,'paidTools',0,'freeTools',0,'decisions',0),'stopLoss',config->'stopLoss'));
 tid:=(opened->>'turnId')::bigint;
 IF tid IS NULL OR opened->>'replay'<>'false' OR (opened->>'reservedCredits')::int IS DISTINCT FROM 0
  THEN PERFORM growth_refuse('GROWTH_UNAVAILABLE'); END IF;
 closed:=turn_close(a,tid,'completed',jsonb_build_array(
  jsonb_build_object('role','user','content','生成模拟口播首稿 · '||topic),
  jsonb_build_object('role','assistant','content',template)),true);
 IF (closed->>'chargedCredits')::int IS DISTINCT FROM 0 OR closed->>'settlement' IS DISTINCT FROM 'done'
  THEN PERFORM growth_refuse('GROWTH_UNAVAILABLE'); END IF;
 saved:=opc_content_from_turn(a,w,(p->>'requestId')::uuid,0,'script','draft',tid,NULL);
 RETURN growth_done(a,p,'simulate_script',jsonb_build_object('id',saved->'id','version',saved->'version'));
END $$;

REVOKE ALL ON FUNCTION public.growth_simulation_receipt(uuid,uuid,uuid),public.growth_simulate_script(uuid,jsonb),
 public.growth_start_work(uuid,jsonb),public.growth_simulate_publication(uuid,jsonb)
 FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.growth_simulation_receipt(uuid,uuid,uuid),public.growth_simulate_script(uuid,jsonb),
 public.growth_start_work(uuid,jsonb),public.growth_simulate_publication(uuid,jsonb) TO service_role;
-- Freeze the reference at first confirmation, even if the stage is later amended.
ALTER TABLE public.growth_goals ADD COLUMN IF NOT EXISTS engagement_rates numeric[];

-- Same ownership, post identity and simulation exclusions as the reach summary.
CREATE OR REPLACE FUNCTION public.growth_post_counts(a uuid,b uuid,lo timestamptz,hi timestamptz)
RETURNS TABLE(platform text,posted_at timestamptz,reach numeric,likes numeric,comments numeric,shares numeric)
LANGUAGE sql STABLE SET search_path=public,pg_temp AS $$
 WITH own AS (
   SELECT DISTINCT ON (c.platform,p.platform_post_id) c.platform,p.id,p.posted_at,
    coalesce(p.post_url,p.platform_post_id) AS link,p.source
   FROM social_connections c JOIN social_posts p ON p.connection_id=c.id
   WHERE c.business_id=b AND c.actor_id=a AND c.role='own' AND NOT p.work_erased
    AND p.posted_at>=lo AND p.posted_at<hi
    AND NOT EXISTS(SELECT 1 FROM growth_publications g WHERE g.post_id=p.id AND g.simulated)
   ORDER BY c.platform,p.platform_post_id,p.source='manual',p.updated_at DESC
 ), counts AS (
   SELECT o.*, (m.n->>CASE WHEN o.platform='x' THEN 'impressions' ELSE 'views' END)::numeric AS reach,
    (m.n->>'likes')::numeric AS likes,(m.n->>'comments')::numeric AS comments,(m.n->>'shares')::numeric AS shares
   FROM own o CROSS JOIN LATERAL (
    SELECT jsonb_object_agg(k,v ORDER BY captured_on) n FROM social_metric_snapshots snap
    CROSS JOIN LATERAL jsonb_each(snap.metrics) AS kv(k,v)
    WHERE snap.post_id=o.id AND snap.actor_id=a AND k IN ('views','impressions','likes','comments','shares')
     AND jsonb_typeof(v)='number' AND v>='0'::jsonb
   ) m
 )
 SELECT DISTINCT ON (platform,link) platform,posted_at,reach,likes,comments,shares FROM counts
 ORDER BY platform,link,source='manual',reach DESC NULLS LAST,id
$$;

CREATE OR REPLACE FUNCTION public.growth_goal_rates() RETURNS trigger
LANGUAGE plpgsql SET search_path=public,pg_temp AS $$
DECLARE s growth_stages;
BEGIN
 SELECT * INTO s FROM growth_stages WHERE id=NEW.stage_id;
 IF NEW.version>1 THEN
  SELECT engagement_rates INTO NEW.engagement_rates FROM growth_goals
   WHERE stage_id=NEW.stage_id AND platform=NEW.platform AND version=1;
 ELSIF s.number>1 THEN
  SELECT ARRAY[avg(likes/reach),avg(comments/reach),avg(shares/reach)] INTO NEW.engagement_rates FROM (
    SELECT * FROM growth_post_counts(NEW.actor_id,NEW.business_id,'-infinity',s.starts_on::timestamp AT TIME ZONE s.time_zone)
    WHERE platform=NEW.platform AND reach>0 AND likes IS NOT NULL AND comments IS NOT NULL AND shares IS NOT NULL
    ORDER BY posted_at DESC LIMIT 5
  ) recent HAVING count(*)=5;
 END IF;
 RETURN NEW;
END $$;
CREATE OR REPLACE TRIGGER growth_goal_rates BEFORE INSERT ON public.growth_goals
 FOR EACH ROW EXECUTE FUNCTION public.growth_goal_rates();

-- Keep the three-argument response unchanged for previously deployed strict clients.
CREATE OR REPLACE FUNCTION public.growth_summary(a uuid,b uuid,p_from date,p_engagement boolean)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE result jsonb:=growth_summary(a,b,p_from); s growth_stages;
BEGIN
 IF NOT p_engagement THEN RETURN result; END IF;
 SELECT * INTO s FROM growth_stages WHERE id=(result#>>'{stage,id}')::uuid;
 IF NOT FOUND THEN RETURN result || '{"engagement":[]}'::jsonb; END IF;
 RETURN result || jsonb_build_object('engagement',(
  SELECT coalesce(jsonb_agg(jsonb_build_object('platform',g.platform,'rates',g.engagement_rates,
   'likes',x.likes,'comments',x.comments,'shares',x.shares) ORDER BY g.platform),'[]')
  FROM growth_goals g LEFT JOIN (
   SELECT platform,CASE WHEN count(likes)=count(*) THEN sum(likes) END likes,
    CASE WHEN count(comments)=count(*) THEN sum(comments) END comments,
    CASE WHEN count(shares)=count(*) THEN sum(shares) END shares
   FROM growth_post_counts(a,b,s.starts_on::timestamp AT TIME ZONE s.time_zone,(s.starts_on+28)::timestamp AT TIME ZONE s.time_zone)
   GROUP BY platform
  ) x USING(platform)
  WHERE g.id IN (SELECT (goal->>'id')::uuid FROM jsonb_array_elements(result->'goals') goal)
 ));
END $$;
REVOKE ALL ON FUNCTION public.growth_post_counts(uuid,uuid,timestamptz,timestamptz),public.growth_goal_rates(),
 public.growth_summary(uuid,uuid,date,boolean) FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.growth_summary(uuid,uuid,date,boolean) TO service_role;
-- A stale or concurrent handoff must not rebind an existing account or replace
-- another final report. Check the immutable round, not a client-supplied flag.
CREATE OR REPLACE FUNCTION public.growth_protect_positioning() RETURNS trigger
LANGUAGE plpgsql SET search_path=public,pg_temp AS $$
DECLARE src uuid; previous uuid;
BEGIN
 IF TG_TABLE_NAME='opc_businesses' THEN
  src:=NEW.current_source_version_id; previous:=OLD.current_source_version_id;
 ELSE
  src:=NEW.source_version_id; previous:=OLD.source_version_id;
 END IF;
 IF src IS DISTINCT FROM previous AND EXISTS (
  SELECT 1 FROM artifact_versions v JOIN artifact_rounds r ON r.id=v.round_id
   WHERE v.id=src AND r.workflow->>'id'='sim-blank-seven'
 ) AND (TG_TABLE_NAME='opc_accounts' OR previous IS NOT NULL OR
    EXISTS(SELECT 1 FROM opc_accounts ac WHERE ac.business_id=(to_jsonb(NEW)->>'id')::uuid)) THEN
  RAISE EXCEPTION 'OPC_VERSION_CONFLICT';
 END IF;
 RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION public.growth_protect_positioning() FROM PUBLIC,anon,authenticated,service_role;
CREATE OR REPLACE TRIGGER growth_keep_brand_source BEFORE UPDATE OF current_source_version_id ON public.opc_businesses
 FOR EACH ROW WHEN (NEW.current_source_version_id IS DISTINCT FROM OLD.current_source_version_id)
 EXECUTE FUNCTION public.growth_protect_positioning();
CREATE OR REPLACE TRIGGER growth_keep_account_source BEFORE UPDATE OF source_version_id ON public.opc_accounts
 FOR EACH ROW WHEN (NEW.source_version_id IS DISTINCT FROM OLD.source_version_id)
 EXECUTE FUNCTION public.growth_protect_positioning();

-- Carry advice only to the schedule and draft that the user previewed.
CREATE OR REPLACE FUNCTION public.growth_decide_review(a uuid,p jsonb) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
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
 done:=growth_begin(a,p,'decide_review');
 IF done IS NOT NULL THEN RETURN done; END IF;
 IF accepted IS NULL OR accepted<>(target IS NOT NULL) OR (NOT accepted AND p->>'lessonId' IS NOT NULL)
  THEN PERFORM growth_refuse('GROWTH_INPUT_INVALID'); END IF;
 SELECT * INTO g FROM growth_publications WHERE id=(p->>'publicationId')::uuid AND business_id=b FOR UPDATE;
 IF g.id IS NULL THEN PERFORM growth_refuse('GROWTH_NOT_FOUND'); END IF;
 IF g.state<>'published' THEN PERFORM growth_refuse('GROWTH_NOT_PUBLISHED'); END IF;
 -- The advice outlives the work, so it must not carry the work's title.
 IF EXISTS(SELECT 1 FROM (SELECT title FROM opc_item_edits WHERE work_item_id=g.work_item_id UNION SELECT work_title FROM artifact_projects
  WHERE id=g.work_item_id
   UNION SELECT title FROM growth_plan_slots WHERE work_item_id=g.work_item_id) x WHERE char_length(title)>=4 AND position(title IN p->>'change')>0) THEN
  PERFORM growth_refuse('GROWTH_TEXT_NAMES_WORK'); END IF;
 IF accepted THEN
  IF p#>>'{target,kind}'='slot' THEN
   SELECT * INTO sl FROM growth_plan_slots WHERE id=target AND business_id=b FOR UPDATE;
   IF sl.id IS NULL THEN PERFORM growth_refuse('GROWTH_NOT_FOUND'); END IF;
   IF sl.state NOT IN ('open','taken') OR sl.work_item_id IS DISTINCT FROM locked_work
    OR sl.revision IS DISTINCT FROM (p#>>'{target,expectedRevision}')::int THEN PERFORM growth_refuse('GROWTH_VERSION_CONFLICT'); END IF;
   IF g.platform<>ALL(sl.platforms) THEN PERFORM growth_refuse('GROWTH_PLATFORM_MISMATCH'); END IF;
   w:=sl.work_item_id;
   IF w IS NOT NULL THEN
    PERFORM growth_copy_access(a,b,w);
    SELECT id INTO body_id FROM opc_content_versions WHERE actor_id=a AND work_item_id=w
     AND kind=CASE WHEN opc_item_content_type(w)='video' THEN 'script' ELSE 'brief' END ORDER BY version DESC LIMIT 1;
    SELECT id INTO copy_id FROM opc_content_versions WHERE actor_id=a AND work_item_id=w AND kind='copy' ORDER BY version DESC LIMIT 1;
   END IF;
   -- Null is a snapshot of a missing version; omitting either field is not a snapshot.
   IF NOT ((p->'target') ?& ARRAY['contentVersionId','copyVersionId'])
    OR body_id IS DISTINCT FROM (p#>>'{target,contentVersionId}')::uuid
    OR copy_id IS DISTINCT FROM (p#>>'{target,copyVersionId}')::uuid THEN PERFORM growth_refuse('GROWTH_VERSION_CONFLICT'); END IF;
  ELSE
   w:=growth_work(a,b,target);
   SELECT * INTO sl FROM growth_plan_slots WHERE work_item_id=w FOR UPDATE;
  END IF;
  IF w=g.work_item_id THEN PERFORM growth_refuse('GROWTH_INPUT_INVALID'); END IF;
  -- Advice can only be carried out by something that is not out yet.
  IF EXISTS(SELECT 1 FROM growth_publications WHERE work_item_id=w AND platform=g.platform AND state IN ('published','unknown','pending'))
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
END $$;

COMMIT;
