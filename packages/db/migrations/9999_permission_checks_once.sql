-- Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved.
-- RPC signatures and results are compatible with both application versions.
-- Repeatable full definitions. To recover, restore the previous definitions
-- before dropping the new private fallback; no application data changes.
BEGIN;
SET LOCAL lock_timeout = '5s';

CREATE OR REPLACE FUNCTION public.content_erasure_saved_fallback(a uuid, cid uuid)
 RETURNS boolean
 LANGUAGE plpgsql
 STABLE
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE c opc_content_versions;p artifact_projects;v artifact_versions;r artifact_rounds;
 current_id uuid:=cid;seen uuid[]:='{}';first_row boolean:=true;
BEGIN
 LOOP
  IF current_id IS NULL THEN RETURN true; END IF;
  IF current_id=ANY(seen) THEN RETURN false; END IF;
  SELECT * INTO c FROM opc_content_versions WHERE id=current_id AND actor_id=a;
  IF NOT FOUND OR (first_row AND c.erased_at IS NOT NULL) THEN RETURN false; END IF;
  SELECT * INTO p FROM artifact_projects WHERE id=c.work_item_id AND actor_id=a;
  IF NOT FOUND OR (first_row AND p.erased_at IS NOT NULL) THEN RETURN false; END IF;
  SELECT av.* INTO v FROM opc_items i JOIN artifact_versions av ON av.id=i.source_version_id WHERE i.work_item_id=p.id;
  SELECT * INTO p FROM artifact_projects WHERE id=v.project_id AND actor_id=a;
  SELECT * INTO r FROM artifact_rounds WHERE id=v.round_id AND state='published';
  IF p.id IS NULL OR r.id IS NULL THEN RETURN false; END IF;
  -- Retain current package/actor authorization even when the source body is gone.
  PERFORM read_skill_package(a,p.module_id,p.skill_id,r.revision_id,r.package_hash,NULL);
  IF v.erased_at IS NULL AND NOT opc_source_allowed(a,v.id) THEN RETURN false; END IF;
  -- CORE-PATH-V2 V2-12 F: a version saved from an old execution has no execution to read from any more.
  IF c.execution_id IS NOT NULL THEN RETURN false; END IF;
  -- A deleted conversation leaves the version readable; an account being erased does not.
  IF c.turn_id IS NOT NULL AND EXISTS(SELECT 1 FROM turns t WHERE t.actor_id=a AND t.id=c.turn_id
    AND (turn_tombstones(a,t.session_id,'{}'::jsonb)->>'accountErasing')::boolean) THEN RETURN false; END IF;
  seen:=array_append(seen,current_id);current_id:=c.source_content_id;first_row:=false;
 END LOOP;
EXCEPTION WHEN insufficient_privilege OR raise_exception THEN RETURN false;
END $function$;
REVOKE ALL ON FUNCTION public.content_erasure_saved_fallback(uuid,uuid) FROM PUBLIC,anon,authenticated,service_role;

CREATE OR REPLACE FUNCTION public.content_erasure_saved_readable(a uuid, cid uuid)
 RETURNS boolean
 LANGUAGE plpgsql
 STABLE
 SET search_path TO 'public', 'pg_temp'
AS $function$
BEGIN
 IF opc_content_allowed(a,cid) THEN RETURN true; END IF;
 RETURN content_erasure_saved_fallback(a,cid);
EXCEPTION WHEN insufficient_privilege OR raise_exception THEN RETURN false;
END $function$;

CREATE OR REPLACE FUNCTION public.opc_library_before_workspace_ui(p_actor_id uuid, p_search text DEFAULT ''::text, p_from date DEFAULT NULL::date, p_to date DEFAULT NULL::date)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE q text:='%'||lower(trim(coalesce(p_search,'')))||'%';
BEGIN
 PERFORM bill2_actor(p_actor_id);
 RETURN jsonb_build_object('businesses',coalesce((SELECT jsonb_agg(jsonb_build_object(
  'businessId',b.id,'name',b.name,'revision',b.revision,'sourceVersionId',b.current_source_version_id,
  'sourceAvailable',CASE WHEN b.current_source_version_id IS NULL THEN false ELSE opc_source_allowed(p_actor_id,b.current_source_version_id) END,
  'accounts',coalesce((SELECT jsonb_agg(jsonb_build_object('projectId',a.project_id,'platform',a.platform,'account',a.account_key,'stage',a.stage,'revision',a.revision,
   'strategyDraftId',(SELECT d.draft_id FROM artifact_versions v JOIN opc_drafts d ON d.project_id=v.project_id AND d.actor_id=p_actor_id
    WHERE v.id=a.source_version_id AND opc_source_allowed(p_actor_id,v.id)
     AND NOT EXISTS(SELECT 1 FROM bill2_drafts retired WHERE retired.id=d.draft_id AND retired.revoked)
    LIMIT 1),
   'items',coalesce((SELECT jsonb_agg(jsonb_build_object('workItemId',i.work_item_id,'sourceVersionId',i.source_version_id,'title',coalesce(ed.title,p.work_title),'brief',CASE WHEN opc_source_allowed(p_actor_id,i.source_version_id) THEN coalesce(ed.brief,i.brief) ELSE NULL END,'day',coalesce(ed.day,i.day),'revision',coalesce(ed.revision,1),'contentType',opc_item_content_type(i.work_item_id),'sessionId',s.id,'sourceAvailable',opc_source_allowed(p_actor_id,i.source_version_id),
    'lastActivityAt',coalesce((SELECT max(c.created_at) FROM opc_content_versions c WHERE c.work_item_id=i.work_item_id),p.created_at),
    'content',coalesce((WITH source_checks AS MATERIALIZED (
     SELECT version.*,opc_content_allowed(p_actor_id,version.id) AS source_allowed
     FROM opc_content_versions version WHERE version.work_item_id=i.work_item_id AND version.erased_at IS NULL
    ), checked AS MATERIALIZED (
     SELECT v.*,CASE WHEN v.source_allowed THEN true ELSE content_erasure_saved_fallback(p_actor_id,v.id) END AS allowed
     FROM source_checks v) SELECT jsonb_agg(jsonb_build_object('id',c.id,'kind',c.kind,'version',c.version,'status',c.status,'title',CASE WHEN c.allowed THEN c.title ELSE NULL END,'body',CASE WHEN c.allowed THEN c.body ELSE NULL END,'contentAvailable',c.allowed,'sourceAvailable',c.source_allowed,'sourceContentId',c.source_content_id,'executionId',c.execution_id,'turnId',c.turn_id,'requestId',c.request_id,'createdAt',c.created_at) ORDER BY c.created_at) FROM checked c),'[]'::jsonb)) ORDER BY i.day,p.work_title)
    FROM opc_items i JOIN artifact_projects p ON p.id=i.work_item_id LEFT JOIN opc_item_edits ed ON ed.work_item_id=i.work_item_id LEFT JOIN runtime_sessions s ON s.actor_id=p_actor_id AND s.scope=jsonb_build_object('kind','work_item','projectId',a.project_id,'workItemId',i.work_item_id)
    WHERE i.erased_at IS NULL AND p.erased_at IS NULL AND p.content_deleted_at IS NULL
 -- D7 library roots
 AND i.account_project_id=a.project_id AND (p_from IS NULL OR coalesce(ed.day,i.day)>=p_from) AND (p_to IS NULL OR coalesce(ed.day,i.day)<=p_to)
     AND (q='%%' OR lower(coalesce(ed.title,p.work_title)) LIKE q OR (opc_source_allowed(p_actor_id,i.source_version_id) AND lower(coalesce(ed.brief,i.brief)) LIKE q))),'[]'::jsonb)) ORDER BY a.platform,a.account_key)
   FROM opc_accounts a WHERE a.erased_at IS NULL AND a.actor_id=p_actor_id AND a.business_id=b.id),'[]'::jsonb)) ORDER BY b.created_at)
  FROM opc_businesses b WHERE b.actor_id=p_actor_id),'[]'::jsonb));
END $function$;

CREATE OR REPLACE FUNCTION public.opc_library(p_actor_id uuid, p_search text DEFAULT ''::text, p_from date DEFAULT NULL::date, p_to date DEFAULT NULL::date)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE source jsonb;business jsonb;account jsonb;businesses jsonb:='[]';accounts jsonb;binding opc_account_strategy_drafts;d opc_drafts;r artifact_rounds;history jsonb;memo_opened boolean;
BEGIN
 memo_opened:=runtime_check_memo_open();
 source:=opc_library_before_account_strategy(p_actor_id,p_search,p_from,p_to);
 FOR business IN SELECT x.value FROM jsonb_array_elements(source->'businesses') x LOOP
  accounts:='[]';
  FOR account IN SELECT x.value FROM jsonb_array_elements(business->'accounts') x LOOP
   SELECT * INTO binding FROM opc_account_strategy_drafts WHERE account_project_id=(account->>'projectId')::uuid AND actor_id=p_actor_id AND current;
   -- The library remains readable with redacted content after a source is
   -- withdrawn. Direct strategy-history reads still require a live source.
   IF account->>'sourceVersionId' IS NOT NULL THEN
    history:=opc_account_strategy_history(p_actor_id,(account->>'projectId')::uuid);
   ELSE
    history:='[]'::jsonb;
   END IF;
   account:=account||jsonb_build_object('sourceVersion',jsonb_array_length(history),'pendingStrategyDraftId',NULL);
   IF binding.draft_id IS NOT NULL THEN
    SELECT * INTO d FROM opc_drafts WHERE draft_id=binding.draft_id;
    SELECT * INTO r FROM artifact_rounds WHERE id=d.round_id;
    account:=account||jsonb_build_object('strategyDraftId',d.draft_id,
     'pendingStrategyDraftId',CASE WHEN r.state='draft' THEN d.draft_id ELSE NULL END);
   END IF;
   accounts:=accounts||account;
  END LOOP;
  businesses:=businesses||jsonb_set(business,'{accounts}',accounts);
 END LOOP;
 PERFORM runtime_check_memo_close(memo_opened);
 RETURN jsonb_set(source,'{businesses}',businesses);
EXCEPTION WHEN OTHERS THEN
 PERFORM runtime_check_memo_close(memo_opened);
 RAISE;
END $function$;

CREATE OR REPLACE FUNCTION public.bill2_scope_allowed_before_library(a uuid, s jsonb)
 RETURNS boolean
 LANGUAGE plpgsql
 STABLE
 SET search_path TO 'public', 'pg_temp'
AS $function$
BEGIN
 RETURN (
 -- D7 scope tombstones
 SELECT NOT EXISTS(SELECT 1 FROM artifact_projects p WHERE p.actor_id=a AND p.erased_at IS NOT NULL
 AND (p.id=CASE WHEN (s->>'projectId') COLLATE "C" ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
                THEN (s->>'projectId')::uuid END OR p.id::text=s->>'workItemId'
 OR p.id IN (SELECT project_id FROM opc_drafts WHERE draft_id::text=s->>'draftId')))
 AND (bill2_scope_allowed_before_topic(a,s) OR (
  s->>'kind'='positioning_topic' AND (s?'draftId') AND NOT(s?'projectId') AND NOT(s?'workItemId') AND NOT(s?'account')
  AND EXISTS(
   SELECT 1 FROM opc_drafts d WHERE d.draft_id=(s->>'draftId')::uuid AND d.actor_id=a
   AND (NOT EXISTS(SELECT 1 FROM opc_topic_workspaces t WHERE t.draft_id=d.draft_id)
    OR EXISTS(SELECT 1 FROM opc_topic_workspaces t WHERE t.draft_id=d.draft_id AND t.actor_id=a AND opc_source_allowed(a,t.source_version_id))))) ) AND NOT EXISTS(SELECT 1 FROM opc_drafts d JOIN opc_account_strategy_drafts binding ON binding.draft_id=d.draft_id
  WHERE s->>'kind'='positioning_draft' AND d.draft_id::text=s->>'draftId' AND d.actor_id=a
   AND (NOT opc_source_allowed(a,binding.base_source_version_id) OR NOT artifact_evidence_allowed(d.project_id,'[]')))
 );
END $function$;

CREATE OR REPLACE FUNCTION public.bill2_scope_allowed_before_memo(a uuid, s jsonb)
 RETURNS boolean
 LANGUAGE plpgsql
 STABLE
 SET search_path TO 'public', 'pg_temp'
AS $function$
BEGIN
 RETURN (
 SELECT CASE WHEN s->>'kind'='library_document' THEN
  (SELECT array_agg(x ORDER BY x) FROM jsonb_object_keys(s) x)=ARRAY['documentId','kind']
  AND coalesce(s->>'documentId','') ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
  AND EXISTS(SELECT 1 FROM library_documents d WHERE d.id=(s->>'documentId')::uuid AND d.actor_id=a
   AND d.kind='document' AND d.format IN ('pdf','docx') AND d.status IN ('processing','ready') AND d.deleted_at IS NULL)
 ELSE bill2_scope_allowed_before_library(a,s) END
 );
END $function$;

CREATE OR REPLACE FUNCTION public.bill2_scope_allowed_before_topic(a uuid, s jsonb)
 RETURNS boolean
 LANGUAGE plpgsql
 STABLE
 SET search_path TO 'public', 'pg_temp'
AS $function$
BEGIN
 RETURN (
 SELECT bill2_scope_allowed_before_opc(a,s) OR (s->>'kind'='work_item' AND NOT(s?'draftId') AND EXISTS(
 SELECT 1 FROM opc_items i JOIN artifact_projects w ON w.id=i.work_item_id JOIN opc_accounts ac ON ac.project_id=i.account_project_id
 WHERE w.id=(s->>'workItemId')::uuid AND ac.project_id=(s->>'projectId')::uuid AND w.source_project_id=ac.project_id
 AND w.actor_id=a AND ac.actor_id=a AND opc_source_allowed(a,i.source_version_id)))
 );
END $function$;

CREATE OR REPLACE FUNCTION public.bill2_scope_allowed_before_opc(a uuid, s jsonb)
 RETURNS boolean
 LANGUAGE plpgsql
 STABLE
 SET search_path TO 'public', 'pg_temp'
AS $function$
BEGIN
 RETURN (
 SELECT CASE WHEN s->>'kind'='positioning_draft' THEN
   NOT(s ? 'projectId' OR s ? 'workItemId') AND EXISTS(SELECT 1 FROM bill2_drafts WHERE id=(s->>'draftId')::uuid AND actor_id=a AND NOT revoked)
 WHEN s->>'kind'='work_item' THEN NOT(s ? 'draftId') AND EXISTS(
   SELECT 1 FROM artifact_projects w JOIN artifact_projects p ON p.id=w.source_project_id
   WHERE w.id=(s->>'workItemId')::uuid AND p.id=(s->>'projectId')::uuid
   AND w.actor_id=a AND p.actor_id=a AND w.work_kind='script' AND p.work_kind='legacy'
   AND (p.account IS NULL OR EXISTS(SELECT 1 FROM artifact_work_references ref WHERE ref.project_id=w.id AND artifact_reference_available(ref.evidence_id))))
 ELSE false END
 );
END $function$;

COMMIT;
