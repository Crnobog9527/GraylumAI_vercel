-- Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved.
-- Repeatable. A copy snapshot is independent of scripts and briefs. Old clients never see the new kind.
-- Roll back the API first. Keep the expanded constraints and rows; restore the functions from 0587
-- only after accounting for existing copy rows. Never drop user versions for a code rollback.
BEGIN;
SET LOCAL lock_timeout = '5s';

ALTER TABLE public.opc_content_versions
 DROP CONSTRAINT IF EXISTS opc_content_versions_kind_check,
 DROP CONSTRAINT IF EXISTS opc_content_versions_body_check;
ALTER TABLE public.opc_content_versions
 ADD CONSTRAINT opc_content_versions_kind_check CHECK(kind IN ('brief','script','storyboard','editing','copy')),
 ADD CONSTRAINT opc_content_versions_body_check CHECK(erased_at IS NOT NULL OR
   CASE WHEN kind='copy' THEN char_length(body)<=5000 AND (title IS NOT NULL OR char_length(body)>0)
        ELSE char_length(body) BETWEEN 1 AND 20000 END);

-- Copy is independent of the format and must not prevent choosing a format later.
CREATE OR REPLACE FUNCTION public.opc_guard_saved_content_type()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE previous_type text;
BEGIN
 -- Read the effective old type, including legacy rows whose edit column is
 -- null but whose adopted plan already declared a type.
 previous_type:=opc_item_content_type(NEW.work_item_id);
 IF NEW.content_type IS DISTINCT FROM previous_type AND
  (EXISTS(SELECT 1 FROM opc_content_versions WHERE work_item_id=NEW.work_item_id AND kind<>'copy') OR
   EXISTS(SELECT 1 FROM opc_publication_ui WHERE work_item_id=NEW.work_item_id AND status='published'))
 THEN RAISE EXCEPTION 'OPC_LIBRARY_INVALID';END IF;
 RETURN NEW;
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
    'lastActivityAt',coalesce((SELECT max(c.created_at) FROM opc_content_versions c WHERE c.work_item_id=i.work_item_id AND c.kind<>'copy'),p.created_at),
    'content',coalesce((WITH source_checks AS MATERIALIZED (
     SELECT version.*,opc_content_allowed(p_actor_id,version.id) AS source_allowed
     FROM opc_content_versions version WHERE version.work_item_id=i.work_item_id AND version.erased_at IS NULL AND version.kind<>'copy'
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

-- Writes, including replays, require a live source. The caller holds the item and actor locks.
CREATE OR REPLACE FUNCTION public.growth_copy_access(a uuid,b uuid,w uuid) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
BEGIN
 PERFORM growth_work(a,b,w);
 PERFORM 1 FROM opc_items i JOIN opc_accounts ac ON ac.project_id=i.account_project_id
  JOIN opc_businesses biz ON biz.id=ac.business_id AND biz.actor_id=a
  WHERE i.work_item_id=w AND ac.actor_id=a AND biz.id=b AND biz.archived_at IS NULL
   AND ac.erased_at IS NULL AND i.erased_at IS NULL AND opc_source_allowed(a,i.source_version_id)
   AND NOT EXISTS(SELECT 1 FROM opc_work_ui ui WHERE ui.actor_id=a AND ui.work_item_id=w AND ui.deleted)
  FOR SHARE OF i,ac,biz;
 IF NOT FOUND THEN PERFORM growth_refuse('GROWTH_NOT_FOUND'); END IF;
END $$;

CREATE OR REPLACE FUNCTION public.growth_work_copy(a uuid,b uuid,w uuid,n bigint) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE c opc_content_versions; deleted boolean; source_id uuid;
BEGIN
 -- One consistent snapshot, without blocking a concurrent manuscript save.
 IF NOT publish_monitor_actor_open(a) THEN RAISE EXCEPTION 'PUBLISH_MONITOR_ACCOUNT_CLOSED' USING ERRCODE='42501'; END IF;
 SELECT ap.content_deleted_at IS NOT NULL OR ap.erased_at IS NOT NULL OR i.erased_at IS NOT NULL,i.source_version_id
 INTO deleted,source_id FROM opc_items i
  JOIN artifact_projects ap ON ap.id=i.work_item_id AND ap.actor_id=a
  JOIN opc_accounts ac ON ac.project_id=i.account_project_id AND ac.actor_id=a AND ac.business_id=b
  JOIN opc_businesses biz ON biz.id=b AND biz.actor_id=a
 WHERE i.work_item_id=w AND biz.archived_at IS NULL AND ac.erased_at IS NULL
  AND NOT EXISTS(SELECT 1 FROM opc_work_ui ui WHERE ui.actor_id=a AND ui.work_item_id=w AND ui.deleted);
 IF NOT FOUND THEN PERFORM growth_refuse('GROWTH_NOT_FOUND'); END IF;
 IF deleted THEN PERFORM growth_refuse('GROWTH_WORK_DELETED'); END IF;
 SELECT * INTO c FROM opc_content_versions
 WHERE actor_id=a AND work_item_id=w AND kind='copy' AND (n IS NULL OR version=n)
 ORDER BY version DESC LIMIT 1;
 IF NOT FOUND AND n IS NULL AND opc_source_allowed(a,source_id) THEN RETURN jsonb_build_object('copy',NULL); END IF;
 IF c.id IS NULL OR NOT content_erasure_saved_readable(a,c.id) THEN PERFORM growth_refuse('GROWTH_NOT_FOUND'); END IF;
 RETURN jsonb_build_object('copy',jsonb_build_object('id',c.id,'version',c.version,'title',coalesce(c.title,''),'description',c.body));
END $$;

CREATE OR REPLACE FUNCTION public.growth_save_copy(a uuid,p jsonb) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE done jsonb; w uuid:=(p->>'workItemId')::uuid;
 req uuid:=(p->>'requestId')::uuid; expected bigint:=(p->>'expectedVersion')::bigint;
 t text:=nullif(btrim(p->>'title'),''); d text:=btrim(p->>'description');
 prev opc_content_versions; saved opc_content_versions;
BEGIN
 -- Match manual edits: item before actor. Allow the publication FK's key-share lock while waiting for the actor.
 PERFORM 1 FROM opc_items i JOIN artifact_projects ap ON ap.id=i.work_item_id AND ap.actor_id=a
  WHERE i.work_item_id=w FOR NO KEY UPDATE OF i;
 IF NOT FOUND THEN PERFORM growth_refuse('GROWTH_NOT_FOUND'); END IF;
 done:=growth_begin(a,p,'save_copy');
 PERFORM growth_copy_access(a,(p->>'businessId')::uuid,w);
 IF expected IS NULL OR expected<0 OR NOT (p ? 'title' OR p ? 'description')
  OR (p ? 'title' AND jsonb_typeof(p->'title') IS DISTINCT FROM 'string')
  OR (p ? 'description' AND jsonb_typeof(p->'description') IS DISTINCT FROM 'string')
  OR char_length(t)>160 OR char_length(d)>5000
 THEN PERFORM growth_refuse('GROWTH_INPUT_INVALID'); END IF;
 -- The receipt cache expires. The immutable version still identifies the original request.
 SELECT * INTO saved FROM opc_content_versions WHERE actor_id=a AND request_id=req AND kind='copy';
 IF FOUND THEN
  IF saved.work_item_id<>w OR NOT opc_content_allowed(a,saved.id) THEN PERFORM growth_refuse('GROWTH_NOT_FOUND'); END IF;
  IF done IS NOT NULL THEN RETURN done; END IF;
  -- A replay after receipt expiry inherits from its original base, never from today's latest version.
  SELECT * INTO prev FROM opc_content_versions WHERE actor_id=a AND work_item_id=w AND kind='copy' AND version=saved.version-1;
 ELSE
  IF done IS NOT NULL THEN PERFORM growth_refuse('GROWTH_NOT_FOUND'); END IF;
  SELECT * INTO prev FROM opc_content_versions WHERE actor_id=a AND work_item_id=w AND kind='copy' ORDER BY version DESC LIMIT 1;
  IF coalesce(prev.version,0)<>expected THEN PERFORM growth_refuse('GROWTH_VERSION_CONFLICT'); END IF;
  IF prev.id IS NOT NULL AND NOT opc_content_allowed(a,prev.id) THEN PERFORM growth_refuse('GROWTH_NOT_FOUND'); END IF;
 END IF;
 -- Missing means unchanged. Explicit empty strings clear just that field.
 IF NOT p ? 'title' THEN t:=prev.title; END IF;
 IF NOT p ? 'description' THEN d:=coalesce(prev.body,''); END IF;
 IF saved.id IS NOT NULL THEN
  IF saved.version-1<>expected OR saved.title IS DISTINCT FROM t OR saved.body IS DISTINCT FROM d
  THEN PERFORM growth_refuse('GROWTH_REQUEST_REUSED'); END IF;
  RETURN jsonb_build_object('id',saved.id,'version',saved.version);
 END IF;
 IF t IS NULL AND d='' THEN PERFORM growth_refuse('GROWTH_INPUT_INVALID'); END IF;
 -- Independent snapshots have no generated manuscript provenance. Do not traverse an edit chain on every save.
 INSERT INTO opc_content_versions(actor_id,work_item_id,kind,version,status,title,body,request_id)
 VALUES(a,w,'copy',expected+1,'draft',t,d,req) RETURNING * INTO saved;
 RETURN growth_done(a,p,'save_copy',jsonb_build_object('id',saved.id,'version',saved.version));
END $$;

REVOKE ALL ON FUNCTION public.growth_copy_access(uuid,uuid,uuid), public.growth_work_copy(uuid,uuid,uuid,bigint),
 public.growth_save_copy(uuid,jsonb) FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.growth_work_copy(uuid,uuid,uuid,bigint), public.growth_save_copy(uuid,jsonb) TO service_role;
COMMIT;
