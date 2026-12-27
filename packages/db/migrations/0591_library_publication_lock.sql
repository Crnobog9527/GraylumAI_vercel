-- Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved.
-- Compatible with existing callers. Repeatable, no changes to data or grants.
-- Roll back by restoring the three previous function definitions together.
-- Writers still serialize on the item, but registration can reference its key.
-- For title changes, take the receipt's profile FK lock before updating the
-- project. Likewise, lock the profile before changing a business or account.
-- Registration and copy saves read those rows FOR SHARE after the profile.
-- On item paths, keep item before profile to match copy saves.
BEGIN;
SET LOCAL lock_timeout = '5s';

CREATE OR REPLACE FUNCTION public.opc_library_edit(p_actor_id uuid, p_request_id uuid, p_target text, p_target_id uuid, p_expected_revision bigint, p_patch jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE saved opc_library_requests;payload jsonb;result jsonb;i opc_items;ed opc_item_edits;a opc_accounts;b opc_businesses;s runtime_sessions;n bigint;title text;current_revision bigint;
BEGIN
 -- 0324 archived business guard
 IF true THEN PERFORM opc_assert_business_writable(p_actor_id,jsonb_build_object(CASE WHEN p_target='business' THEN 'businessId' ELSE 'projectId' END,p_target_id)); END IF;

 PERFORM bill2_actor(p_actor_id);
 PERFORM pg_advisory_xact_lock(hashtextextended(p_actor_id::text||p_request_id::text,116));
 payload:=jsonb_build_object('target',p_target,'targetId',p_target_id,'expectedRevision',p_expected_revision,'patch',p_patch);
 SELECT * INTO saved FROM opc_library_requests WHERE actor_id=p_actor_id AND request_id=p_request_id;
 IF FOUND THEN IF saved.payload<>payload THEN RAISE EXCEPTION 'OPC_REQUEST_CONFLICT';END IF;RETURN saved.result;END IF;
 IF p_target='business' THEN
  IF p_patch-ARRAY['name']<>'{}' OR char_length(trim(coalesce(p_patch->>'name',''))) NOT BETWEEN 1 AND 120 THEN RAISE EXCEPTION 'OPC_LIBRARY_INVALID';END IF;
  PERFORM 1 FROM profiles WHERE id=p_actor_id FOR KEY SHARE;
  UPDATE opc_businesses SET name=trim(p_patch->>'name'),revision=revision+1 WHERE id=p_target_id AND actor_id=p_actor_id AND revision=p_expected_revision RETURNING * INTO b;
  IF b.id IS NULL THEN RAISE EXCEPTION 'OPC_VERSION_CONFLICT';END IF;result:=jsonb_build_object('revision',b.revision);
 ELSIF p_target='account' THEN
  IF p_patch-ARRAY['stage']<>'{}' OR coalesce(p_patch->>'stage','') NOT IN ('unknown','starting','growing','mature') THEN RAISE EXCEPTION 'OPC_LIBRARY_INVALID';END IF;
  PERFORM 1 FROM profiles WHERE id=p_actor_id FOR KEY SHARE;
  UPDATE opc_accounts SET stage=p_patch->>'stage',revision=revision+1 WHERE project_id=p_target_id AND actor_id=p_actor_id AND revision=p_expected_revision RETURNING * INTO a;
  IF a.project_id IS NULL THEN RAISE EXCEPTION 'OPC_VERSION_CONFLICT';END IF;result:=jsonb_build_object('revision',a.revision);
 ELSIF p_target='item' THEN
  IF (p_patch ? 'contentType' AND coalesce(p_patch->>'contentType','') NOT IN ('article','image_text','video','unknown')) OR p_patch-ARRAY['title','brief','day','contentType']<>'{}' OR char_length(trim(coalesce(p_patch->>'title',''))) NOT BETWEEN 1 AND 160
   OR char_length(trim(coalesce(p_patch->>'brief',''))) NOT BETWEEN 1 AND 2000 OR coalesce(p_patch->>'day','')!~'^\d{4}-\d{2}-\d{2}$' THEN RAISE EXCEPTION 'OPC_LIBRARY_INVALID';END IF;
  SELECT wi.* INTO i FROM opc_items wi JOIN artifact_projects p ON p.id=wi.work_item_id WHERE wi.work_item_id=p_target_id AND p.actor_id=p_actor_id AND opc_source_allowed(p_actor_id,wi.source_version_id) FOR NO KEY UPDATE OF wi;
  IF i.work_item_id IS NULL THEN RAISE EXCEPTION 'OPC_DENIED';END IF;
  SELECT * INTO ed FROM opc_item_edits WHERE work_item_id=i.work_item_id FOR UPDATE;
  current_revision:=coalesce(ed.revision,1);
  IF current_revision<>p_expected_revision THEN RAISE EXCEPTION 'OPC_VERSION_CONFLICT';END IF;
  title:=trim(p_patch->>'title');
  INSERT INTO opc_item_edits(work_item_id,revision,title,brief,day,content_type) VALUES(i.work_item_id,current_revision+1,title,trim(p_patch->>'brief'),(p_patch->>'day')::date,coalesce(p_patch->>'contentType',opc_item_content_type(i.work_item_id)))
   ON CONFLICT(work_item_id) DO UPDATE SET revision=excluded.revision,title=excluded.title,brief=excluded.brief,day=excluded.day,content_type=excluded.content_type RETURNING * INTO ed;
  PERFORM 1 FROM profiles WHERE id=p_actor_id FOR KEY SHARE;
  UPDATE artifact_projects SET work_title=title WHERE id=i.work_item_id;
  SELECT * INTO s FROM runtime_sessions WHERE actor_id=p_actor_id AND scope=jsonb_build_object('kind','work_item','projectId',i.account_project_id,'workItemId',i.work_item_id);
  SELECT coalesce(max(revision),0) INTO n FROM runtime_scope_material WHERE session_id=s.id;
  PERFORM runtime_material(p_actor_id,s.id,'save',p_request_id,n,opc_work_material_payload(i.work_item_id));
  result:=jsonb_build_object('revision',ed.revision);
 ELSE RAISE EXCEPTION 'OPC_LIBRARY_INVALID';END IF;
 INSERT INTO opc_library_requests(actor_id,request_id,payload,result) VALUES(p_actor_id,p_request_id,payload,result);RETURN result;
END $function$;

CREATE OR REPLACE FUNCTION public.opc_publication_ui_change(p_actor_id uuid, p_request_id uuid, p_work_item_id uuid, p_expected_revision bigint, p_planned_date date, p_status text, p_published_date date)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE saved opc_library_requests;payload jsonb;state opc_publication_ui;result jsonb;final_version integer;
BEGIN
 -- 0324 archived business guard
 IF true THEN PERFORM opc_assert_business_writable(p_actor_id,jsonb_build_object('workItemId',p_work_item_id)); END IF;

 PERFORM bill2_actor(p_actor_id);
 IF p_request_id IS NULL OR p_work_item_id IS NULL OR p_expected_revision IS NULL OR p_expected_revision<1 OR
   p_status NOT IN ('unpublished','published') OR (p_status='published' AND p_published_date IS NULL) OR
   (p_status='unpublished' AND p_published_date IS NOT NULL) THEN RAISE EXCEPTION 'OPC_LIBRARY_INVALID';END IF;
 PERFORM pg_advisory_xact_lock(hashtextextended(p_actor_id::text||p_request_id::text,116));
 payload:=jsonb_build_object('target','publication_ui','workItemId',p_work_item_id,'expectedRevision',p_expected_revision,'plannedDate',p_planned_date,'status',p_status,'publishedDate',p_published_date);
 SELECT * INTO saved FROM opc_library_requests WHERE actor_id=p_actor_id AND request_id=p_request_id;
 IF FOUND THEN IF saved.payload<>payload THEN RAISE EXCEPTION 'OPC_REQUEST_CONFLICT';END IF;RETURN saved.result;END IF;
 PERFORM 1 FROM opc_items i JOIN artifact_projects p ON p.id=i.work_item_id
  WHERE i.work_item_id=p_work_item_id AND p.actor_id=p_actor_id AND opc_source_allowed(p_actor_id,i.source_version_id) FOR NO KEY UPDATE OF i;
 IF NOT FOUND THEN RAISE EXCEPTION 'OPC_DENIED';END IF;
 IF p_status='published' THEN
  IF p_published_date>CURRENT_DATE THEN RAISE EXCEPTION 'OPC_LIBRARY_INVALID';END IF;
  SELECT max(version) INTO final_version FROM opc_content_versions
   WHERE work_item_id=p_work_item_id AND status='final'
    AND kind=CASE WHEN opc_item_content_type(p_work_item_id)='video' THEN 'script' ELSE 'brief' END;
  IF final_version IS NULL THEN RAISE EXCEPTION 'OPC_LIBRARY_INVALID';END IF;
 END IF;
 SELECT * INTO state FROM opc_publication_ui WHERE actor_id=p_actor_id AND work_item_id=p_work_item_id FOR UPDATE;
 IF FOUND THEN
  IF state.revision<>p_expected_revision THEN RAISE EXCEPTION 'OPC_VERSION_CONFLICT';END IF;
 ELSE
  IF p_expected_revision<>1 THEN RAISE EXCEPTION 'OPC_VERSION_CONFLICT';END IF;
  INSERT INTO opc_publication_ui(actor_id,work_item_id) VALUES(p_actor_id,p_work_item_id) RETURNING * INTO state;
 END IF;
 UPDATE opc_publication_ui SET planned_date=p_planned_date,status=p_status,published_date=p_published_date,
  published_version=CASE WHEN p_status='published' THEN
   CASE WHEN state.status='published' THEN state.published_version ELSE final_version END ELSE NULL END,
  revision=revision+1
 WHERE actor_id=p_actor_id AND work_item_id=p_work_item_id RETURNING * INTO state;
 result:=jsonb_build_object('revision',state.revision,'plannedDate',state.planned_date,'status',state.status,'publishedDate',state.published_date,'publishedVersion',state.published_version);
 INSERT INTO opc_library_requests(actor_id,request_id,payload,result) VALUES(p_actor_id,p_request_id,payload,result);
 RETURN result;
END $function$;

CREATE OR REPLACE FUNCTION public.opc_work_ui_change(p_actor_id uuid, p_request_id uuid, p_work_item_id uuid, p_expected_revision bigint, p_action text, p_name text DEFAULT NULL::text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE saved opc_library_requests;payload jsonb;state opc_work_ui;result jsonb;item opc_items;ed opc_item_edits;s runtime_sessions;n bigint;
BEGIN
 -- 0324 archived business guard
 IF true THEN PERFORM opc_assert_business_writable(p_actor_id,jsonb_build_object('workItemId',p_work_item_id)); END IF;

 PERFORM bill2_actor(p_actor_id);
 IF p_request_id IS NULL OR p_work_item_id IS NULL OR p_expected_revision IS NULL OR p_expected_revision<1 OR
    p_action NOT IN ('rename','pin','unpin','archive','restore','delete') OR
    (p_action='rename' AND char_length(trim(coalesce(p_name,''))) NOT BETWEEN 1 AND 160) OR
    (p_action<>'rename' AND p_name IS NOT NULL) THEN RAISE EXCEPTION 'OPC_LIBRARY_INVALID';END IF;
 PERFORM pg_advisory_xact_lock(hashtextextended(p_actor_id::text||p_request_id::text,116));
 payload:=jsonb_build_object('target','work_ui','workItemId',p_work_item_id,'expectedRevision',p_expected_revision,'action',p_action,'name',p_name);
 SELECT * INTO saved FROM opc_library_requests WHERE actor_id=p_actor_id AND request_id=p_request_id;
 IF FOUND THEN IF saved.payload<>payload THEN RAISE EXCEPTION 'OPC_REQUEST_CONFLICT';END IF;RETURN saved.result;END IF;
 SELECT i.* INTO item FROM opc_items i JOIN artifact_projects p ON p.id=i.work_item_id
  WHERE i.work_item_id=p_work_item_id AND p.actor_id=p_actor_id AND opc_source_allowed(p_actor_id,i.source_version_id) FOR NO KEY UPDATE OF i;
 IF NOT FOUND THEN RAISE EXCEPTION 'OPC_DENIED';END IF;
 SELECT * INTO state FROM opc_work_ui WHERE actor_id=p_actor_id AND work_item_id=p_work_item_id FOR UPDATE;
 IF FOUND THEN
  IF state.revision<>p_expected_revision THEN RAISE EXCEPTION 'OPC_VERSION_CONFLICT';END IF;
  IF state.deleted THEN RAISE EXCEPTION 'OPC_DENIED';END IF;
 ELSE
  IF p_expected_revision<>1 THEN RAISE EXCEPTION 'OPC_VERSION_CONFLICT';END IF;
  INSERT INTO opc_work_ui(actor_id,work_item_id) VALUES(p_actor_id,p_work_item_id) RETURNING * INTO state;
 END IF;
 UPDATE opc_work_ui SET
  display_name=CASE WHEN p_action='rename' THEN trim(p_name) ELSE display_name END,
  pinned=CASE WHEN p_action='pin' THEN true WHEN p_action IN ('unpin','archive','delete') THEN false ELSE pinned END,
  archived=CASE WHEN p_action='archive' THEN true WHEN p_action='restore' THEN false ELSE archived END,
  deleted=CASE WHEN p_action='delete' THEN true ELSE deleted END,
  revision=revision+1
 WHERE actor_id=p_actor_id AND work_item_id=p_work_item_id RETURNING * INTO state;
 IF p_action='rename' THEN
  SELECT * INTO ed FROM opc_item_edits WHERE work_item_id=p_work_item_id FOR UPDATE;
  IF FOUND THEN
   UPDATE opc_item_edits SET title=trim(p_name),revision=revision+1 WHERE work_item_id=p_work_item_id RETURNING * INTO ed;
  ELSE
   INSERT INTO opc_item_edits(work_item_id,revision,title,brief,day,content_type)
   VALUES(p_work_item_id,2,trim(p_name),item.brief,item.day,opc_item_content_type(p_work_item_id)) RETURNING * INTO ed;
  END IF;
  PERFORM 1 FROM profiles WHERE id=p_actor_id FOR KEY SHARE;
  UPDATE artifact_projects SET work_title=trim(p_name) WHERE id=p_work_item_id AND actor_id=p_actor_id;
  SELECT * INTO s FROM runtime_sessions WHERE actor_id=p_actor_id AND scope=jsonb_build_object('kind','work_item','projectId',item.account_project_id,'workItemId',item.work_item_id);
  SELECT coalesce(max(revision),0) INTO n FROM runtime_scope_material WHERE session_id=s.id;
  PERFORM runtime_material(p_actor_id,s.id,'save',p_request_id,n,jsonb_build_object('brief','内容类型：'||ed.content_type||E'\n标题：'||ed.title||E'\n简报：'||ed.brief,'material',coalesce(opc_profile(item.source_version_id)::text,''),'roundId',NULL));
 END IF;
 result:=jsonb_build_object('revision',state.revision,'displayName',state.display_name,'pinned',state.pinned,'archived',state.archived,'deleted',state.deleted);
 INSERT INTO opc_library_requests(actor_id,request_id,payload,result) VALUES(p_actor_id,p_request_id,payload,result);
 RETURN result;
END $function$;

COMMIT;
