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
   WHERE link.account_project_id=ac.project_id AND link.actor_id=a AND link.current AND link.root_source_version_id=src;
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
LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE pub growth_publications; receipt jsonb;
BEGIN
 IF NOT publish_monitor_actor_open(a) THEN RAISE EXCEPTION 'PUBLISH_MONITOR_ACCOUNT_CLOSED' USING ERRCODE='42501'; END IF;
 SELECT * INTO pub FROM growth_publications
  WHERE id=p_id AND actor_id=a AND business_id=b AND simulated AND state='published';
 IF NOT FOUND THEN PERFORM growth_refuse('GROWTH_NOT_FOUND'); END IF;
 PERFORM growth_copy_access(a,b,pub.work_item_id);
 SELECT jsonb_build_object('contentVersion',body.version,'copyVersion',cp.version) INTO receipt
  FROM opc_content_versions body JOIN opc_content_versions cp ON cp.work_item_id=body.work_item_id
  WHERE body.id=pub.content_version_id AND cp.id=pub.copy_version_id AND body.work_item_id=pub.work_item_id
   AND body.actor_id=a AND cp.actor_id=a AND body.kind IN ('script','brief') AND cp.kind='copy'
   AND opc_content_allowed(a,body.id) AND opc_content_allowed(a,cp.id);
 IF NOT FOUND THEN PERFORM growth_refuse('GROWTH_NOT_FOUND'); END IF;
 RETURN receipt;
END $$;

REVOKE ALL ON FUNCTION public.growth_simulation_receipt(uuid,uuid,uuid),
 public.growth_start_work(uuid,jsonb),public.growth_simulate_publication(uuid,jsonb)
 FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.growth_simulation_receipt(uuid,uuid,uuid),
 public.growth_start_work(uuid,jsonb),public.growth_simulate_publication(uuid,jsonb) TO service_role;
COMMIT;
