-- Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved.
-- Repeatable, compatible with existing callers. No data or grant changes.
-- Roll back by restoring both pre-0589 function definitions together.
-- A publication holds the profile lock and needs KEY SHARE on the item. A save
-- holds the item and needs KEY SHARE on the profile. Neither the save nor its
-- insert guard changes the item key. NO KEY UPDATE serializes edits and type
-- changes while allowing publication references, including inside the trigger.
BEGIN;
SET LOCAL lock_timeout = '5s';

CREATE OR REPLACE FUNCTION public.opc_content_manual_save(p_actor_id uuid, p_work_item_id uuid, p_request_id uuid, p_expected_version bigint, p_source_content_id uuid, p_kind text, p_status text, p_title text, p_body text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE i opc_items;s runtime_sessions;c opc_content_versions;previous opc_content_versions;
 n bigint;material_revision bigint;clean_title text:=trim(coalesce(p_title,''));
 clean_body text:=trim(coalesce(p_body,''));
BEGIN
 -- 0324 archived business guard
 IF true THEN PERFORM opc_assert_business_writable(p_actor_id,jsonb_build_object('workItemId',p_work_item_id)); END IF;

 -- D7 read boundary
 IF EXISTS(SELECT 1 FROM opc_content_versions WHERE actor_id=p_actor_id AND request_id=p_request_id AND kind=p_kind AND erased_at IS NOT NULL) THEN RAISE EXCEPTION 'CONTENT_ERASED' USING ERRCODE='42501'; END IF;
 PERFORM bill2_actor(p_actor_id);
 -- A manually revised script must descend from a saved script execution.
 IF p_kind IS NULL OR p_kind NOT IN ('brief','script') OR p_status IS NULL OR p_status NOT IN ('draft','final')
  OR char_length(clean_title) NOT BETWEEN 1 AND 160
  OR char_length(clean_body) NOT BETWEEN 1 AND 20000
  OR p_expected_version IS NULL OR p_expected_version<0 THEN RAISE EXCEPTION 'OPC_CONTENT_INVALID';END IF;
 -- Serialise the same request before reading its immutable result. The second
 -- lock serialises different edits on one work item without blocking other work.
 PERFORM pg_advisory_xact_lock(hashtextextended(p_actor_id::text||p_request_id::text,123));
 SELECT wi.* INTO i FROM opc_items wi JOIN artifact_projects p ON p.id=wi.work_item_id
  WHERE wi.work_item_id=p_work_item_id AND p.actor_id=p_actor_id
   AND opc_source_allowed(p_actor_id,wi.source_version_id) FOR NO KEY UPDATE OF wi;
 IF i.work_item_id IS NULL THEN RAISE EXCEPTION 'OPC_CONTENT_DENIED';END IF;
 IF (p_kind='brief' AND opc_item_content_type(p_work_item_id) NOT IN ('article','image_text'))
  OR (p_kind='script' AND opc_item_content_type(p_work_item_id)<>'video')
  THEN RAISE EXCEPTION 'OPC_CONTENT_INVALID';END IF;
 SELECT * INTO s FROM runtime_sessions WHERE actor_id=p_actor_id
  AND scope=jsonb_build_object('kind','work_item','projectId',i.account_project_id,'workItemId',i.work_item_id);
 IF s.id IS NULL THEN RAISE EXCEPTION 'OPC_CONTENT_BINDING';END IF;
 SELECT * INTO c FROM opc_content_versions WHERE actor_id=p_actor_id
  AND request_id=p_request_id AND kind=p_kind;
 IF FOUND THEN
  IF c.work_item_id<>p_work_item_id OR c.version<>p_expected_version+1
   OR c.source_content_id IS DISTINCT FROM p_source_content_id
   OR c.status<>p_status OR c.title IS DISTINCT FROM clean_title
   OR c.body<>clean_body OR c.execution_id IS NOT NULL OR c.turn_id IS NOT NULL
   THEN RAISE EXCEPTION 'OPC_REQUEST_CONFLICT';END IF;
  IF NOT opc_content_allowed(p_actor_id,c.id) THEN RAISE EXCEPTION 'OPC_CONTENT_SOURCE';END IF;
 ELSE
  SELECT coalesce(max(version),0) INTO n FROM opc_content_versions
   WHERE work_item_id=p_work_item_id AND kind=p_kind;
  IF n<>p_expected_version THEN RAISE EXCEPTION 'OPC_VERSION_CONFLICT';END IF;
  IF n>0 THEN
   SELECT * INTO previous FROM opc_content_versions WHERE work_item_id=p_work_item_id
    AND kind=p_kind AND version=n;
   IF previous.id IS DISTINCT FROM p_source_content_id OR
    NOT opc_content_allowed(p_actor_id,previous.id) THEN
    RAISE EXCEPTION 'OPC_CONTENT_SOURCE';END IF;
  ELSIF p_source_content_id IS NOT NULL THEN RAISE EXCEPTION 'OPC_CONTENT_SOURCE';END IF;
  IF p_kind='script' THEN
   -- Manual video revisions are never a new root. Follow the immutable source
   -- chain to an admitted Runtime execution, including old revisions.
   IF p_source_content_id IS NULL OR NOT EXISTS(
    WITH RECURSIVE ancestry AS (
     SELECT id,source_content_id,execution_id,turn_id,ARRAY[id] visited FROM opc_content_versions
      WHERE id=p_source_content_id AND actor_id=p_actor_id AND work_item_id=p_work_item_id AND kind='script'
     UNION ALL
     SELECT parent.id,parent.source_content_id,parent.execution_id,parent.turn_id,ancestry.visited||parent.id
      FROM opc_content_versions parent JOIN ancestry ON parent.id=ancestry.source_content_id
      WHERE parent.actor_id=p_actor_id AND parent.work_item_id=p_work_item_id AND parent.kind='script' AND NOT parent.id=ANY(ancestry.visited)
    ) SELECT 1 FROM ancestry WHERE execution_id IS NOT NULL OR turn_id IS NOT NULL
   ) THEN RAISE EXCEPTION 'OPC_CONTENT_SOURCE';END IF;
  END IF;
  INSERT INTO opc_content_versions(actor_id,work_item_id,kind,version,status,title,body,
   source_content_id,execution_id,request_id)
   VALUES(p_actor_id,p_work_item_id,p_kind,n+1,p_status,clean_title,clean_body,
    p_source_content_id,NULL,p_request_id) RETURNING * INTO c;
  -- A1 saved bodies stay out of scope material; injection is per derived turn (A2).
 END IF;
 RETURN jsonb_build_object('id',c.id,'kind',c.kind,'version',c.version,
  'status',c.status,'title',c.title,'body',c.body);
END $function$;

CREATE OR REPLACE FUNCTION public.opc_guard_content_kind()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE item opc_items; effective_type text;
BEGIN
 SELECT * INTO item FROM opc_items WHERE work_item_id=NEW.work_item_id FOR NO KEY UPDATE;
 IF item.work_item_id IS NULL THEN RAISE EXCEPTION 'OPC_CONTENT_INVALID';END IF;
 effective_type:=opc_item_content_type(NEW.work_item_id);
 IF (NEW.kind='brief' AND effective_type NOT IN ('article','image_text')) OR
    (NEW.kind IN ('script','storyboard','editing') AND effective_type<>'video')
 THEN RAISE EXCEPTION 'OPC_CONTENT_INVALID';END IF;
 RETURN NEW;
END $function$;

COMMIT;
