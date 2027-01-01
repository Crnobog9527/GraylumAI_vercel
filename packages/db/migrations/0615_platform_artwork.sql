-- Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved.
-- H1-B: additive, repeatable, no backfill. Local preview only. To roll back, disable the editor;
-- keep versions, read checks and erasure triggers. No changes to platform assets or snapshots.
BEGIN;
SET LOCAL lock_timeout='5s';

CREATE TABLE IF NOT EXISTS public.growth_artwork_versions (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(), actor_id uuid NOT NULL, business_id uuid NOT NULL,
 work_item_id uuid NOT NULL, account_project_id uuid NOT NULL, platform text NOT NULL, target_id uuid NOT NULL,
 selected_id uuid NOT NULL, binding_id uuid NOT NULL, parent_id uuid, restored_from uuid,
 version int NOT NULL CHECK(version>0), request_id uuid NOT NULL,
 direction text NOT NULL CHECK(char_length(direction)<=2000), created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 UNIQUE(actor_id,request_id), UNIQUE(target_id,version),
 FOREIGN KEY(actor_id,business_id,work_item_id,account_project_id,platform,target_id,selected_id)
  REFERENCES public.growth_platform_versions(actor_id,business_id,work_item_id,account_project_id,platform,target_id,id) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS growth_artwork_source ON public.growth_artwork_versions(selected_id);
CREATE TABLE IF NOT EXISTS public.growth_artwork_images (
 version_id uuid NOT NULL REFERENCES public.growth_artwork_versions(id) ON DELETE CASCADE,
 ordinal int NOT NULL CHECK(ordinal BETWEEN 1 AND 24), usage text NOT NULL CHECK(usage IN ('cover','illustration','subject','scene','product')),
 document_id uuid REFERENCES public.library_documents(id) ON DELETE SET NULL, content_version bigint NOT NULL CHECK(content_version>0),
 access_revision bigint NOT NULL CHECK(access_revision>0), PRIMARY KEY(version_id,ordinal), UNIQUE(version_id,document_id)
);
CREATE INDEX IF NOT EXISTS growth_artwork_document ON public.growth_artwork_images(document_id);
CREATE UNIQUE INDEX IF NOT EXISTS growth_artwork_slot ON public.growth_artwork_images(version_id,usage) WHERE usage<>'illustration';
ALTER TABLE public.growth_artwork_versions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.growth_artwork_images ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.growth_artwork_versions,public.growth_artwork_images FROM PUBLIC,anon,authenticated,service_role;

-- Pinned artwork follows its manuscript's erasure. A missing image keeps only its empty slot.
CREATE OR REPLACE FUNCTION public.growth_artwork_erase() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
BEGIN
 IF TG_TABLE_NAME='library_documents' THEN
  UPDATE growth_artwork_images SET document_id=NULL WHERE document_id=OLD.id;
 ELSIF TG_TABLE_NAME='growth_platform_versions' THEN
  DELETE FROM growth_artwork_versions WHERE selected_id=OLD.id;
 ELSIF TG_TABLE_NAME='opc_work_ui' THEN
  DELETE FROM growth_artwork_versions WHERE actor_id=NEW.actor_id AND work_item_id=NEW.work_item_id;
 ELSE
  UPDATE opc_library_requests SET payload=NULL,result=NULL,erased_at=clock_timestamp()
   WHERE actor_id=OLD.actor_id AND request_id=OLD.request_id AND erased_at IS NULL AND payload->>'artwork'='true';
 END IF;
 RETURN NULL;
END $$;
CREATE OR REPLACE TRIGGER growth_artwork_document_loss AFTER UPDATE OF deleted_at ON public.library_documents
 FOR EACH ROW WHEN (NEW.deleted_at IS NOT NULL AND OLD.deleted_at IS NULL) EXECUTE FUNCTION public.growth_artwork_erase();
CREATE OR REPLACE TRIGGER growth_artwork_source_loss AFTER UPDATE OF erased_at ON public.growth_platform_versions
 FOR EACH ROW WHEN (NEW.erased_at IS NOT NULL AND OLD.erased_at IS NULL) EXECUTE FUNCTION public.growth_artwork_erase();
CREATE OR REPLACE TRIGGER growth_artwork_work_loss AFTER INSERT OR UPDATE OF deleted ON public.opc_work_ui
 FOR EACH ROW WHEN (NEW.deleted) EXECUTE FUNCTION public.growth_artwork_erase();
CREATE OR REPLACE TRIGGER growth_artwork_receipt_loss AFTER DELETE ON public.growth_artwork_versions
 FOR EACH ROW EXECUTE FUNCTION public.growth_artwork_erase();

CREATE OR REPLACE FUNCTION public.growth_artwork_target(a uuid,p jsonb) RETURNS growth_work_targets
LANGUAGE plpgsql STABLE SET search_path=public,pg_temp AS $$
DECLARE t growth_work_targets;
BEGIN
 SELECT * INTO t FROM growth_work_targets WHERE actor_id=a AND business_id=(p->>'businessId')::uuid
  AND work_item_id=(p->>'workItemId')::uuid AND id=(p->>'targetId')::uuid AND active;
 IF NOT FOUND OR publish_monitor_actor_open(a) IS NOT TRUE THEN PERFORM growth_refuse('GROWTH_NOT_FOUND'); END IF;
 IF t.selected_id IS NULL OR t.selected_id IS DISTINCT FROM (p->>'selectedId')::uuid
  OR t.account_project_id IS DISTINCT FROM (p->>'accountId')::uuid OR t.binding_id IS DISTINCT FROM (p->>'bindingId')::uuid
  OR t.revision IS DISTINCT FROM (p->>'targetRevision')::int
  OR NOT EXISTS(SELECT FROM growth_work_origins WHERE actor_id=a AND work_item_id=t.work_item_id AND revision=(p->>'manifestRevision')::int)
  OR growth_session_read_source(a,t.target_session_id) IS NULL
  OR NOT growth_position_valid(a,t.business_id,t.account_project_id,t.binding_id)
  OR growth_platform_text_allowed(a,t.selected_id) IS NOT TRUE
  OR NOT EXISTS(SELECT FROM growth_platform_versions WHERE id=t.selected_id AND target_id=t.id AND binding_id=t.binding_id)
 THEN PERFORM growth_refuse('GROWTH_VERSION_CONFLICT'); END IF;
 RETURN t;
END $$;

-- One filter for picker, per-image previews, history, adoption and restore. Only new selections may claim.
CREATE OR REPLACE FUNCTION public.growth_artwork_choices(t growth_work_targets, did uuid, cursor_id uuid)
RETURNS TABLE(id uuid, name text, version bigint, "accessRevision" bigint, "claimRevision" bigint)
LANGUAGE sql STABLE SET search_path=public,pg_temp AS $$
 SELECT d.id,coalesce(d.filename,'图片'),d.content_version::bigint,coalesce(x.access_revision,0)::bigint,
   CASE WHEN x.business_id IS NULL THEN coalesce(x.revision,0)::bigint END
 FROM library_documents d LEFT JOIN library_item_scopes x ON x.actor_id=d.actor_id AND x.document_id=d.id
 WHERE d.actor_id=t.actor_id AND (did IS NULL OR d.id=did) AND (cursor_id IS NULL OR d.id>cursor_id)
  AND d.status='ready' AND d.deleted_at IS NULL AND d.kind='image' AND d.original_bytes>0 AND d.purpose='authored'
  AND NOT EXISTS(SELECT FROM library_document_imports i WHERE i.actor_id=d.actor_id AND i.document_id=d.id)
  AND x.direction_id IS NULL AND x.archived_at IS NULL AND (x.business_id IS NULL OR
   (x.business_id=t.business_id AND NOT x.detached AND x.source_version=d.content_version AND x.source_purpose=d.purpose
    AND (x.access_mode='shared' OR (x.access_mode='targets' AND x.targets->>t.account_project_id::text=t.platform))))
 ORDER BY d.id LIMIT 25
$$;

CREATE OR REPLACE FUNCTION public.growth_artwork_read(a uuid,p jsonb) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE t growth_work_targets; rows_data jsonb; label text; account_name text; rec record; pics jsonb; missing int;
BEGIN
 IF publish_monitor_actor_open(a) IS NOT TRUE THEN PERFORM growth_refuse('GROWTH_NOT_FOUND'); END IF;
 IF p->>'op'='receipt' THEN
  RETURN (SELECT result FROM opc_library_requests WHERE actor_id=a AND request_id=(p->>'requestId')::uuid
    AND erased_at IS NULL AND payload->>'artwork'='true');
 END IF;
 t:=growth_artwork_target(a,p);
 IF p->>'op'='choices' THEN
  SELECT b.name,coalesce(u.display_name,c.account_key) INTO STRICT label,account_name FROM opc_businesses b
   JOIN opc_accounts c ON c.business_id=b.id AND c.actor_id=b.actor_id
   LEFT JOIN opc_account_ui u ON u.actor_id=a AND u.account_project_id=c.project_id
   WHERE b.actor_id=a AND b.id=t.business_id AND c.project_id=t.account_project_id;
  SELECT coalesce(jsonb_agg(to_jsonb(x) ORDER BY x.id),'[]') INTO rows_data
   FROM growth_artwork_choices(t,(p->>'documentId')::uuid,(p->>'afterId')::uuid) x;
  RETURN jsonb_build_object('brand',label,'account',account_name,'items',rows_data-24,'more',jsonb_array_length(rows_data)>24);
 END IF;
 IF p->>'op' IS DISTINCT FROM 'history' THEN PERFORM growth_refuse('GROWTH_INPUT_INVALID'); END IF;
 rows_data:='[]';
 FOR rec IN SELECT v.*,pv.version AS manuscript FROM growth_artwork_versions v JOIN growth_platform_versions pv ON pv.id=v.selected_id
  WHERE v.target_id=t.id AND v.actor_id=a AND v.binding_id=t.binding_id AND pv.erased_at IS NULL
   AND (NOT p?'before' OR v.version<(p->>'before')::int) AND growth_platform_text_allowed(a,pv.id) IS TRUE
  ORDER BY v.version DESC LIMIT 11 LOOP
  IF jsonb_array_length(rows_data)=10 THEN RETURN jsonb_build_object('versions',rows_data,'more',true); END IF;
  SELECT coalesce(jsonb_agg(to_jsonb(c)||jsonb_build_object('usage',i.usage) ORDER BY i.ordinal) FILTER(WHERE c.id IS NOT NULL),'[]'),
   count(*) FILTER(WHERE c.id IS NULL) INTO pics,missing
  FROM growth_artwork_images i LEFT JOIN LATERAL growth_artwork_choices(t,i.document_id,NULL) c
    ON c.id=i.document_id AND c.version=i.content_version AND c."accessRevision"=i.access_revision AND c."claimRevision" IS NULL
   WHERE i.version_id=rec.id;
  rows_data:=rows_data||jsonb_build_object('versionId',rec.id,'parentId',rec.parent_id,'version',rec.version,
    'selectedId',rec.selected_id,'manuscript',rec.manuscript,'direction',rec.direction,'images',pics,'unavailable',missing);
 END LOOP;
 RETURN jsonb_build_object('versions',rows_data,'more',false);
END $$;

CREATE OR REPLACE FUNCTION public.growth_artwork_save(a uuid,p jsonb) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE req uuid:=(p->>'requestId')::uuid; b uuid:=(p->>'businessId')::uuid; w uuid:=(p->>'workItemId')::uuid;
 stamp text:=encode(sha256(convert_to(p::text,'utf8')),'hex'); old_request opc_library_requests;
 t growth_work_targets; previous growth_artwork_versions; source growth_artwork_versions;
 pics jsonb; note text; doc jsonb; photo record; next_id uuid:=gen_random_uuid(); next_number int; result_data jsonb;
BEGIN
 IF req IS NULL OR p->'confirmed' IS DISTINCT FROM 'true'::jsonb OR octet_length(p::text)>200000
  OR NOT p?'parentId' OR coalesce(p->>'action','') NOT IN ('save','restore')
  OR p-ARRAY['requestId','businessId','workItemId','targetId','accountId','bindingId','targetRevision','manifestRevision',
   'selectedId','parentId','confirmed','action','sourceId','images','direction']<>'{}'
 THEN PERFORM growth_refuse('GROWTH_INPUT_INVALID'); END IF;
 PERFORM 1 FROM opc_items i JOIN growth_work_origins o USING(work_item_id)
  WHERE o.actor_id=a AND o.business_id=b AND o.work_item_id=w FOR NO KEY UPDATE OF i;
 IF NOT FOUND THEN PERFORM growth_refuse('GROWTH_NOT_FOUND'); END IF;
 PERFORM publish_monitor_actor(a);
 SELECT * INTO old_request FROM opc_library_requests WHERE actor_id=a AND request_id=req;
 IF FOUND THEN
  IF old_request.erased_at IS NOT NULL THEN PERFORM growth_refuse('GROWTH_NOT_FOUND'); END IF;
  IF old_request.payload->>'artwork' IS DISTINCT FROM 'true' OR old_request.payload->>'hash' IS DISTINCT FROM stamp
   THEN PERFORM growth_refuse('GROWTH_REQUEST_REUSED'); END IF;
  RETURN old_request.result;
 END IF;
 PERFORM growth_position_lock(a,b);
 PERFORM growth_copy_access(a,b,w);
 PERFORM report_membership_check(a);
 IF EXISTS(SELECT FROM growth_requests WHERE actor_id=a AND request_id=req) THEN PERFORM growth_refuse('GROWTH_REQUEST_REUSED'); END IF;
 PERFORM 1 FROM growth_work_targets WHERE actor_id=a AND business_id=b AND work_item_id=w AND id=(p->>'targetId')::uuid FOR UPDATE;
 t:=growth_artwork_target(a,p);
 IF growth_target_locked(w,t.platform) THEN PERFORM growth_refuse('GROWTH_TARGET_PUBLISHED'); END IF;
 SELECT * INTO previous FROM growth_artwork_versions WHERE target_id=t.id AND binding_id=t.binding_id
  AND growth_platform_text_allowed(a,selected_id) IS TRUE ORDER BY version DESC LIMIT 1;
 IF previous.id IS DISTINCT FROM (p->>'parentId')::uuid THEN PERFORM growth_refuse('GROWTH_VERSION_CONFLICT'); END IF;
 SELECT coalesce(max(version),0)+1 INTO next_number FROM growth_artwork_versions WHERE target_id=t.id;
 IF p->>'action'='restore' THEN
  IF p?|ARRAY['images','direction'] THEN PERFORM growth_refuse('GROWTH_INPUT_INVALID'); END IF;
  SELECT * INTO source FROM growth_artwork_versions WHERE target_id=t.id AND actor_id=a AND binding_id=t.binding_id
    AND id=(p->>'sourceId')::uuid AND growth_platform_text_allowed(a,selected_id) IS TRUE;
  IF NOT FOUND THEN PERFORM growth_refuse('GROWTH_VERSION_CONFLICT'); END IF;
  note:=source.direction;
  SELECT coalesce(jsonb_agg(jsonb_build_object('usage',usage,'id',document_id,'version',content_version,
    'accessRevision',access_revision,'claimRevision',NULL) ORDER BY ordinal),'[]') INTO pics
   FROM growth_artwork_images WHERE version_id=source.id;
 ELSE
  IF p?'sourceId' OR jsonb_typeof(p->'direction') IS DISTINCT FROM 'string' OR length(p->>'direction')>2000
    OR jsonb_typeof(p->'images') IS DISTINCT FROM 'array' THEN PERFORM growth_refuse('GROWTH_INPUT_INVALID'); END IF;
  pics:=p->'images';
  note:=p->>'direction';
 END IF;
 IF EXISTS(SELECT FROM jsonb_array_elements(pics) item WHERE item->>'id' IS NULL)
 THEN PERFORM growth_refuse('GROWTH_VERSION_CONFLICT'); END IF;
 IF jsonb_array_length(pics)>24 OR (SELECT count(*) FROM jsonb_array_elements(pics) x WHERE x->>'usage'='illustration')>20
  OR EXISTS(SELECT FROM jsonb_array_elements(pics) x WHERE x->>'usage'<>'illustration' GROUP BY x->>'usage' HAVING count(*)>1)
  OR EXISTS(SELECT FROM jsonb_array_elements(pics) x GROUP BY x->>'id' HAVING count(*)>1)
 THEN PERFORM growth_refuse('GROWTH_INPUT_INVALID'); END IF;
 INSERT INTO growth_artwork_versions(id,actor_id,business_id,work_item_id,account_project_id,platform,target_id,
  selected_id,binding_id,parent_id,restored_from,version,request_id,direction)
 VALUES(next_id,a,b,w,t.account_project_id,t.platform,t.id,t.selected_id,t.binding_id,previous.id,source.id,next_number,req,note);
 FOR doc IN SELECT value FROM jsonb_array_elements(pics) ORDER BY value->>'id' LOOP
  IF coalesce(doc->>'usage','') NOT IN ('cover','illustration','subject','scene','product')
   THEN PERFORM growth_refuse('GROWTH_INPUT_INVALID'); END IF;
  PERFORM 1 FROM library_documents WHERE id=(doc->>'id')::uuid AND actor_id=a FOR UPDATE;
  PERFORM 1 FROM library_item_scopes WHERE document_id=(doc->>'id')::uuid AND actor_id=a FOR UPDATE;
  SELECT * INTO photo FROM growth_artwork_choices(t,(doc->>'id')::uuid,NULL);
  IF NOT FOUND OR doc-'usage' IS DISTINCT FROM to_jsonb(photo)-'name'
    THEN PERFORM growth_refuse('GROWTH_VERSION_CONFLICT'); END IF;
  IF photo."claimRevision" IS NOT NULL THEN
   PERFORM library_set_scope(a,jsonb_build_object('id',photo.id,'version',photo.version,'revision',photo."claimRevision",
    'businessId',b,'mode','targets','targets',jsonb_build_object(t.account_project_id::text,t.platform)),true);
  END IF;
 END LOOP;
 INSERT INTO growth_artwork_images(version_id,ordinal,usage,document_id,content_version,access_revision)
 SELECT next_id,n,x->>'usage',c.id,c.version,c."accessRevision" FROM jsonb_array_elements(pics) WITH ORDINALITY r(x,n)
 CROSS JOIN LATERAL growth_artwork_choices(t,(x->>'id')::uuid,NULL) c
 WHERE c."claimRevision" IS NULL AND c.version=(x->>'version')::bigint
  AND c."accessRevision"=(x->>'accessRevision')::bigint+CASE WHEN x->>'claimRevision' IS NULL THEN 0 ELSE 1 END;
 IF (SELECT count(*) FROM growth_artwork_images WHERE version_id=next_id)<>jsonb_array_length(pics)
  THEN PERFORM growth_refuse('GROWTH_VERSION_CONFLICT'); END IF;
 result_data:=jsonb_build_object('versionId',next_id,'version',next_number);
 INSERT INTO opc_library_requests(actor_id,request_id,payload,result)
 VALUES(a,req,jsonb_build_object('kind','media','artwork',true,'hash',stamp,'businessId',b,'workItemId',w,
  'documents',ARRAY(SELECT item->>'id' FROM jsonb_array_elements(pics) item)),result_data);
 RETURN result_data;
END $$;

REVOKE ALL ON FUNCTION public.growth_artwork_erase(), public.growth_artwork_target(uuid,jsonb),
 public.growth_artwork_choices(growth_work_targets,uuid,uuid), public.growth_artwork_read(uuid,jsonb),
 public.growth_artwork_save(uuid,jsonb) FROM PUBLIC,anon,authenticated,service_role;

CREATE OR REPLACE FUNCTION public.library_grant_receipt(a uuid, req uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE r opc_library_requests;
BEGIN
 IF NOT publish_monitor_actor_open(a) THEN PERFORM growth_refuse('GROWTH_NOT_FOUND'); END IF;
 SELECT * INTO r FROM opc_library_requests WHERE actor_id=a AND request_id=req;
 IF NOT FOUND THEN RETURN NULL; END IF;
 IF r.erased_at IS NOT NULL OR r.payload->>'artwork'='true' OR coalesce(r.payload->>'kind','') NOT IN ('media','scope')
 THEN PERFORM growth_refuse('GROWTH_NOT_FOUND'); END IF;
 RETURN r.result;
END $function$;

CREATE OR REPLACE FUNCTION public.publish_monitor_erasure_scrub(a uuid)
 RETURNS integer
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE n integer; total integer:=0; t text;
BEGIN
 PERFORM account_erasure_assert_closed(a);
 -- GROWTH-LOOP: goals, plans, lessons and what links them hold no money and no provider state, so they go at once instead of
 -- waiting for the brand row.
 UPDATE growth_work_targets SET selected_id=NULL WHERE actor_id=a AND selected_id IS NOT NULL;
 FOREACH t IN ARRAY ARRAY['growth_schedule_drafts','growth_day_tasks','growth_plan_changes','growth_target_snapshots','growth_artwork_versions','growth_platform_versions','growth_work_targets','growth_work_origins','growth_tries','growth_lessons','growth_publications','growth_plan_slots','growth_goals','growth_stages',
  'growth_requests','growth_erased_posts','growth_account_profile_versions','growth_strategy_bindings'] LOOP
  EXECUTE format('DELETE FROM public.%I WHERE actor_id=$1',t) USING a;
  GET DIAGNOSTICS n=ROW_COUNT;total:=total+n;
 END LOOP;
 -- Posts and snapshots go first through the prune loop; detach retained rows from the brand now. Deletion is a new
 -- cleanup episode (as in publish_monitor_disconnect): it must not inherit an exhausted takeover-disconnect retry count.
 UPDATE social_connections SET status='deleting',business_id=NULL,account_project_id=NULL,display_hint=NULL,
  profile_ref=NULL,consent_read=false,consent_auto_track=false,consent_publish=false,refresh_id=NULL,
  refresh_cursor=NULL,lease_owner=NULL,lease_expires_at=NULL,deletion_attempts=0,deletion_error=NULL,
  updated_at=clock_timestamp()
 WHERE actor_id=a AND provider_account_id IS NOT NULL AND status<>'deleting';
 GET DIAGNOSTICS n=ROW_COUNT;total:=total+n;
 UPDATE social_publish_jobs SET business_id=NULL,work_item_id=NULL,caption_preview=NULL,updated_at=clock_timestamp()
 WHERE actor_id=a AND state IN ('claimed','dispatching','scheduled','unknown')
  AND (business_id IS NOT NULL OR work_item_id IS NOT NULL OR caption_preview IS NOT NULL);
 GET DIAGNOSTICS n=ROW_COUNT;total:=total+n;
 UPDATE social_connect_requests SET business_id=NULL,target_account_project_id=NULL
 WHERE actor_id=a AND (state IN ('awaiting_callback','pending_confirm') OR cleaned_at IS NULL
   OR created_at>clock_timestamp()-interval '30 days')
  AND (business_id IS NOT NULL OR target_account_project_id IS NOT NULL);
 GET DIAGNOSTICS n=ROW_COUNT;total:=total+n;
 RETURN total;
END $function$;

CREATE OR REPLACE FUNCTION public.publish_monitor_erasure_remaining(a uuid)
 RETURNS bigint
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
 SELECT (SELECT count(*) FROM growth_plan_changes WHERE actor_id=a)+(SELECT count(*) FROM growth_schedule_drafts WHERE actor_id=a)+(SELECT count(*) FROM growth_day_tasks WHERE actor_id=a)
  +(SELECT count(*) FROM growth_target_snapshots WHERE actor_id=a)
  +(SELECT count(*) FROM growth_artwork_versions WHERE actor_id=a)
  +(SELECT count(*) FROM growth_artwork_images i JOIN growth_artwork_versions v ON v.id=i.version_id WHERE v.actor_id=a)
  +(SELECT count(*) FROM growth_platform_versions WHERE actor_id=a)
  +(SELECT count(*) FROM growth_work_origins WHERE actor_id=a)
 +(SELECT count(*) FROM growth_work_targets WHERE actor_id=a)
 +(SELECT count(*) FROM growth_account_profile_versions WHERE actor_id=a)
 +(SELECT count(*) FROM growth_strategy_bindings WHERE actor_id=a)
 +(SELECT count(*) FROM social_monitor_settings WHERE actor_id=a)
 +(SELECT count(*) FROM social_review_runs WHERE actor_id=a)
 +(SELECT count(*) FROM social_metric_snapshots WHERE actor_id=a)
 +(SELECT count(*) FROM social_posts WHERE actor_id=a)
 +(SELECT count(*) FROM social_connections WHERE actor_id=a AND provider_account_id IS NULL)
 +(SELECT count(*) FROM social_connections WHERE actor_id=a AND provider_account_id IS NOT NULL
   AND (status<>'deleting' OR business_id IS NOT NULL))
 +(SELECT count(*) FROM social_publish_jobs WHERE actor_id=a
   AND (state NOT IN ('claimed','dispatching','scheduled','unknown') OR business_id IS NOT NULL OR caption_preview IS NOT NULL))
 +(SELECT count(*) FROM social_connect_requests WHERE actor_id=a
   AND (business_id IS NOT NULL OR target_account_project_id IS NOT NULL
    OR NOT (state IN ('awaiting_callback','pending_confirm') OR cleaned_at IS NULL
     OR created_at>clock_timestamp()-interval '30 days')))
 -- 0457: removed with their posts, review runs and brands (ON DELETE CASCADE); counted so erasure waits for them.
 +(SELECT count(*) FROM social_post_facts WHERE actor_id=a)
 +(SELECT count(*) FROM social_post_diagnostics WHERE actor_id=a)
 +(SELECT count(*) FROM social_review_experiments WHERE actor_id=a)
 +(SELECT count(*) FROM social_coach_profiles WHERE actor_id=a)
 -- GROWTH-LOOP: removed by publish_monitor_erasure_scrub.
 +(SELECT count(*) FROM growth_stages WHERE actor_id=a)+(SELECT count(*) FROM growth_goals WHERE actor_id=a)
 +(SELECT count(*) FROM growth_plan_slots WHERE actor_id=a)+(SELECT count(*) FROM growth_publications WHERE actor_id=a)
 +(SELECT count(*) FROM growth_tries WHERE actor_id=a)+(SELECT count(*) FROM growth_lessons WHERE actor_id=a)
 +(SELECT count(*) FROM growth_requests WHERE actor_id=a)+(SELECT count(*) FROM growth_erased_posts WHERE actor_id=a)
$function$;

CREATE OR REPLACE FUNCTION public.account_erasure_scrub_content(p_profile_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
-- 0338 account results scrub

-- 0232 account name scrub

-- R9 account scrub

DECLARE
  now_at timestamptz := clock_timestamp(); counts jsonb := '{}'; n bigint;
BEGIN
  IF p_profile_id IS NULL OR NOT EXISTS (
    SELECT 1 FROM account_erasure_requests WHERE profile_id = p_profile_id) THEN
    RAISE EXCEPTION 'ACCOUNT_ERASURE_NOT_CLOSED' USING ERRCODE = '42501';
  END IF;
  IF NOT public.account_erasure_barrier() THEN
    RETURN jsonb_build_object('retry', true, 'reason', 'transactions_pending');
  END IF;
  -- confirm and scrub must use separate transactions. The service cannot backdate confirmed_at.
  -- Conservatively also retry a caller whose transaction predates a concurrent confirmation;
  -- this is not the barrier cutoff or proof of commit (the activity/prepared checks remain).
  IF EXISTS (SELECT 1 FROM account_erasure_requests WHERE profile_id = p_profile_id
    AND confirmed_at >= transaction_timestamp()) THEN
    RETURN jsonb_build_object('retry', true, 'reason', 'transactions_pending');
  END IF;

 PERFORM growth_plan_erase(p_profile_id,NULL);
 DELETE FROM growth_schedule_drafts WHERE actor_id=p_profile_id;
 DELETE FROM growth_target_snapshots WHERE actor_id=p_profile_id;
 DELETE FROM growth_day_tasks WHERE actor_id=p_profile_id;
 DELETE FROM growth_requests WHERE actor_id=p_profile_id AND command IN ('day_sync','day_priority');
  UPDATE growth_work_targets SET selected_id=NULL WHERE actor_id=p_profile_id AND selected_id IS NOT NULL;
  DELETE FROM growth_artwork_versions WHERE actor_id=p_profile_id;
  DELETE FROM growth_platform_versions WHERE actor_id=p_profile_id;
  DELETE FROM growth_work_origins WHERE actor_id=p_profile_id;
  DELETE FROM growth_account_profile_versions WHERE actor_id=p_profile_id;
  DELETE FROM growth_strategy_bindings WHERE actor_id=p_profile_id;
  CREATE TEMP TABLE IF NOT EXISTS erasure_scope(kind text, id uuid) ON COMMIT DROP;
  TRUNCATE TABLE pg_temp.erasure_scope;
  INSERT INTO pg_temp.erasure_scope SELECT 'project', id FROM artifact_projects WHERE actor_id = p_profile_id;
  INSERT INTO pg_temp.erasure_scope SELECT 'round', r.id FROM artifact_rounds r
    JOIN pg_temp.erasure_scope s ON s.kind = 'project' AND s.id = r.project_id;
  INSERT INTO pg_temp.erasure_scope SELECT 'draft', draft_id FROM opc_drafts WHERE actor_id = p_profile_id;
  INSERT INTO pg_temp.erasure_scope SELECT 'plan', p.id FROM opc_plans p
    JOIN pg_temp.erasure_scope s ON s.kind = 'draft' AND s.id = p.draft_id;
  INSERT INTO pg_temp.erasure_scope SELECT 'item', i.work_item_id FROM opc_items i
    JOIN pg_temp.erasure_scope s ON s.kind = 'plan' AND s.id = i.plan_id;

  -- artifact chat turns first: the generation guard compares a live instruction with its turn.
  UPDATE artifact_chat_turns t SET body = NULL, erased_at = now_at
  FROM artifact_chats c JOIN pg_temp.erasure_scope s ON s.kind = 'project' AND s.id = c.project_id
  WHERE t.conversation_id = c.conversation_id AND t.erased_at IS NULL;
  GET DIAGNOSTICS n = ROW_COUNT; counts := counts || jsonb_build_object('artifact_chat_turns', n);

  -- Result keeps only its money keys; provider_observations is financial evidence (PR-B2).
  UPDATE artifact_generations g SET input = NULL, erased_at = now_at,
    result = (SELECT jsonb_object_agg(e.key, e.value) FROM jsonb_each(
      CASE WHEN jsonb_typeof(g.result) = 'object' THEN g.result ELSE '{}'::jsonb END) e
      WHERE e.key IN ('credits', 'inputTokens', 'outputTokens', 'costUsd'))
  FROM pg_temp.erasure_scope s WHERE s.kind = 'project' AND s.id = g.project_id AND g.erased_at IS NULL
    AND g.state IN ('succeeded', 'refunded');
  GET DIAGNOSTICS n = ROW_COUNT; counts := counts || jsonb_build_object('artifact_generations', n);
  SELECT count(*) INTO n FROM artifact_generations g JOIN pg_temp.erasure_scope s ON s.kind = 'project' AND s.id = g.project_id
  WHERE g.erased_at IS NULL;
  counts := counts || jsonb_build_object('artifact_generations_skipped', n);

  UPDATE artifact_rounds r SET steps = NULL, erased_at = now_at
  FROM pg_temp.erasure_scope s WHERE s.kind = 'round' AND s.id = r.id AND r.erased_at IS NULL;
  GET DIAGNOSTICS n = ROW_COUNT; counts := counts || jsonb_build_object('artifact_rounds', n);
  UPDATE artifact_evidence e SET payload = NULL, content_hash = NULL, erased_at = now_at
  FROM pg_temp.erasure_scope s WHERE s.kind = 'project' AND s.id = e.project_id AND e.erased_at IS NULL;
  GET DIAGNOSTICS n = ROW_COUNT; counts := counts || jsonb_build_object('artifact_evidence', n);
  UPDATE artifact_confirmations c SET body = NULL, erased_at = now_at
  FROM pg_temp.erasure_scope s WHERE s.kind = 'round' AND s.id = c.round_id AND c.erased_at IS NULL;
  GET DIAGNOSTICS n = ROW_COUNT; counts := counts || jsonb_build_object('artifact_confirmations', n);
  UPDATE artifact_candidates c SET body = NULL, erased_at = now_at
  FROM pg_temp.erasure_scope s WHERE s.kind = 'round' AND s.id = c.round_id AND c.erased_at IS NULL;
  GET DIAGNOSTICS n = ROW_COUNT; counts := counts || jsonb_build_object('artifact_candidates', n);
  UPDATE artifact_versions v SET report = NULL, report_hash = NULL, erased_at = now_at
  FROM pg_temp.erasure_scope s WHERE s.kind = 'project' AND s.id = v.project_id AND v.erased_at IS NULL;
  GET DIAGNOSTICS n = ROW_COUNT; counts := counts || jsonb_build_object('artifact_versions', n);
  UPDATE artifact_requests q SET response = NULL, erased_at = now_at,
    payload = (SELECT jsonb_object_agg(e.key, e.value) FROM jsonb_each(
      CASE WHEN jsonb_typeof(q.payload) = 'object' THEN q.payload ELSE '{}'::jsonb END) e
      WHERE e.key IN ('sliceExecution', 'slicePhase'))
  FROM pg_temp.erasure_scope s WHERE s.kind = 'project' AND s.id = q.project_id AND q.erased_at IS NULL;
  GET DIAGNOSTICS n = ROW_COUNT; counts := counts || jsonb_build_object('artifact_requests', n);
  UPDATE artifact_work_references w SET creation_payload = NULL, source_hash = NULL, erased_at = now_at
  FROM pg_temp.erasure_scope s WHERE s.kind = 'project' AND s.id = w.project_id AND w.erased_at IS NULL;
  GET DIAGNOSTICS n = ROW_COUNT; counts := counts || jsonb_build_object('artifact_work_references', n);
  UPDATE agent_slice_links l SET source_hash = NULL, erased_at = now_at
  FROM pg_temp.erasure_scope s WHERE s.kind = 'round' AND s.id = l.round_id AND l.erased_at IS NULL;
  GET DIAGNOSTICS n = ROW_COUNT; counts := counts || jsonb_build_object('agent_slice_links', n);
  UPDATE agent_slice_executions x SET preference_refs = NULL, discussion_refs = NULL, input_hash = NULL, erased_at = now_at
  FROM pg_temp.erasure_scope s WHERE s.kind = 'project' AND s.id = x.project_id AND x.erased_at IS NULL;
  GET DIAGNOSTICS n = ROW_COUNT; counts := counts || jsonb_build_object('agent_slice_executions', n);
  UPDATE artifact_projects p SET work_title = NULL, erased_at = now_at,
    account = CASE WHEN p.account IS NULL THEN NULL ELSE 'erased:' || p.id END
  WHERE p.actor_id = p_profile_id AND p.erased_at IS NULL;
  GET DIAGNOSTICS n = ROW_COUNT; counts := counts || jsonb_build_object('artifact_projects', n);

  UPDATE research_operations o SET erased_at = now_at,
    result = (SELECT jsonb_object_agg(e.key, e.value) FROM jsonb_each(
      CASE WHEN jsonb_typeof(o.result) = 'object' THEN o.result ELSE '{}'::jsonb END) e WHERE e.key = 'cost')
  FROM research_plans p WHERE p.actor_id = p_profile_id AND o.plan_id = p.id AND o.erased_at IS NULL
    AND research_operation_settled(o);
  GET DIAGNOSTICS n = ROW_COUNT; counts := counts || jsonb_build_object('research_operations', n);
  SELECT count(*) INTO n FROM research_operations o JOIN research_plans p ON p.id = o.plan_id
  WHERE p.actor_id = p_profile_id AND o.erased_at IS NULL;
  counts := counts || jsonb_build_object('research_operations_skipped', n);
  UPDATE research_plans p SET operations = NULL, erased_at = now_at
  WHERE p.actor_id = p_profile_id AND p.erased_at IS NULL AND NOT EXISTS (
    SELECT 1 FROM research_operations o WHERE o.plan_id = p.id AND o.erased_at IS NULL);
  GET DIAGNOSTICS n = ROW_COUNT; counts := counts || jsonb_build_object('research_plans', n);

  UPDATE opc_turns t SET input_hash = NULL, erased_at = now_at
  FROM pg_temp.erasure_scope s WHERE s.kind = 'draft' AND s.id = t.draft_id AND t.erased_at IS NULL;
  GET DIAGNOSTICS n = ROW_COUNT; counts := counts || jsonb_build_object('opc_turns', n);
  UPDATE opc_plans p SET request = NULL, body = NULL, erased_at = now_at
  FROM pg_temp.erasure_scope s WHERE s.kind = 'draft' AND s.id = p.draft_id AND p.erased_at IS NULL;
  GET DIAGNOSTICS n = ROW_COUNT; counts := counts || jsonb_build_object('opc_plans', n);
  UPDATE opc_items i SET brief = NULL, erased_at = now_at
  FROM pg_temp.erasure_scope s WHERE s.kind = 'item' AND s.id = i.work_item_id AND i.erased_at IS NULL;
  GET DIAGNOSTICS n = ROW_COUNT; counts := counts || jsonb_build_object('opc_items', n);
  UPDATE opc_item_edits e SET title = NULL, brief = NULL, erased_at = now_at
  FROM pg_temp.erasure_scope s WHERE s.kind = 'item' AND s.id = e.work_item_id AND e.erased_at IS NULL;
  GET DIAGNOSTICS n = ROW_COUNT; counts := counts || jsonb_build_object('opc_item_edits', n);
  UPDATE opc_handoffs h SET payload = NULL, result = NULL, erased_at = now_at
  WHERE h.actor_id = p_profile_id AND h.erased_at IS NULL;
  GET DIAGNOSTICS n = ROW_COUNT; counts := counts || jsonb_build_object('opc_handoffs', n);
  UPDATE opc_topic_openings o SET input = NULL, erased_at = now_at
  FROM opc_topic_workspaces w WHERE w.actor_id = p_profile_id AND o.draft_id = w.draft_id AND o.erased_at IS NULL;
  GET DIAGNOSTICS n = ROW_COUNT; counts := counts || jsonb_build_object('opc_topic_openings', n);
  UPDATE opc_topic_workspaces w SET source_hash = NULL, erased_at = now_at
  WHERE w.actor_id = p_profile_id AND w.erased_at IS NULL;
  GET DIAGNOSTICS n = ROW_COUNT; counts := counts || jsonb_build_object('opc_topic_workspaces', n);
  UPDATE opc_topic_draft_versions v SET request = NULL, body = NULL, erased_at = now_at
  WHERE v.actor_id = p_profile_id AND v.erased_at IS NULL;
  GET DIAGNOSTICS n = ROW_COUNT; counts := counts || jsonb_build_object('opc_topic_draft_versions', n);
  UPDATE opc_library_requests r SET payload = NULL, result = NULL, erased_at = now_at
  WHERE r.actor_id = p_profile_id AND r.erased_at IS NULL;
  GET DIAGNOSTICS n = ROW_COUNT; counts := counts || jsonb_build_object('opc_library_requests', n);
  UPDATE opc_content_versions c SET body = NULL, title = NULL, erased_at = now_at
  WHERE c.actor_id = p_profile_id AND c.erased_at IS NULL;
  GET DIAGNOSTICS n = ROW_COUNT; counts := counts || jsonb_build_object('opc_content_versions', n);
  UPDATE opc_accounts a SET account_key = 'erased:' || a.project_id, erased_at = now_at
  WHERE a.actor_id = p_profile_id AND a.erased_at IS NULL;
  GET DIAGNOSTICS n = ROW_COUNT; counts := counts || jsonb_build_object('opc_accounts', n);
  UPDATE opc_businesses b SET name = NULL, erased_at = now_at
  WHERE b.actor_id = p_profile_id AND b.erased_at IS NULL;
  GET DIAGNOSTICS n = ROW_COUNT; counts := counts || jsonb_build_object('opc_businesses', n);

  -- Private settings with no inbound references are removed outright.
  DELETE FROM opc_work_ui WHERE actor_id = p_profile_id;
  GET DIAGNOSTICS n = ROW_COUNT; counts := counts || jsonb_build_object('opc_work_ui_deleted', n);
  DELETE FROM opc_account_ui WHERE actor_id = p_profile_id;
  GET DIAGNOSTICS n = ROW_COUNT; counts := counts || jsonb_build_object('opc_account_ui_deleted', n);
  DELETE FROM opc_publication_ui WHERE actor_id = p_profile_id;
  GET DIAGNOSTICS n = ROW_COUNT; counts := counts || jsonb_build_object('opc_publication_ui_deleted', n);
  -- 0271 legacy chat tables
  DELETE FROM artifact_accounts WHERE actor_id = p_profile_id;
  GET DIAGNOSTICS n = ROW_COUNT; counts := counts || jsonb_build_object('artifact_accounts_deleted', n);
  DELETE FROM opc_data_events WHERE actor_id=p_profile_id;
  GET DIAGNOSTICS n=ROW_COUNT;counts:=counts||jsonb_build_object('opc_data_events',n);
  DELETE FROM runtime_session_names WHERE actor_id=p_profile_id;
  GET DIAGNOSTICS n=ROW_COUNT;counts:=counts||jsonb_build_object('runtime_session_names_deleted',n);
  DELETE FROM fusion_call_outputs WHERE actor_id=p_profile_id;
  GET DIAGNOSTICS n=ROW_COUNT;counts := counts || jsonb_build_object('fusion_call_outputs', n);
  DELETE FROM fusion_reviews WHERE actor_id=p_profile_id;
  GET DIAGNOSTICS n=ROW_COUNT;
  counts := counts || jsonb_build_object('fusion_reviews', n);
  -- 0338 session results
  DELETE FROM runtime_session_results WHERE actor_id=p_profile_id;
  GET DIAGNOSTICS n=ROW_COUNT;counts:=counts||jsonb_build_object('runtime_session_results_deleted',n);
  -- 0320 shortfall
  DELETE FROM research_benchmark_shortfalls WHERE actor_id=p_profile_id;
  GET DIAGNOSTICS n=ROW_COUNT;counts:=counts||jsonb_build_object('research_benchmark_shortfalls_deleted',n);
  -- 0268 benchmarks
  DELETE FROM research_benchmarks WHERE actor_id=p_profile_id;
  GET DIAGNOSTICS n=ROW_COUNT;counts:=counts||jsonb_build_object('research_benchmarks_deleted',n);
  -- 0263 runtime research
  DELETE FROM research_selection_cards WHERE actor_id=p_profile_id;
  GET DIAGNOSTICS n=ROW_COUNT;counts:=counts||jsonb_build_object('research_selection_cards_deleted',n);
  DELETE FROM research_account_fetches WHERE actor_id=p_profile_id;
  GET DIAGNOSTICS n=ROW_COUNT;counts:=counts||jsonb_build_object('research_account_fetches_deleted',n);
  DELETE FROM research_refresh_grants WHERE actor_id=p_profile_id;
  GET DIAGNOSTICS n=ROW_COUNT;counts:=counts||jsonb_build_object('research_refresh_grants_deleted',n);
  DELETE FROM research_discoveries WHERE actor_id=p_profile_id;
  GET DIAGNOSTICS n=ROW_COUNT;counts:=counts||jsonb_build_object('research_discoveries_deleted',n);
  DELETE FROM fusion_compares WHERE actor_id=p_profile_id;
  GET DIAGNOSTICS n=ROW_COUNT;
  counts := counts || jsonb_build_object('fusion_compares', n);
  RETURN counts;
END $function$;

CREATE OR REPLACE FUNCTION public.account_erasure_body_remaining(p_profile_id uuid)
 RETURNS bigint
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
-- 0338 account results proof

-- 0232 account name proof

-- R9 account proof

DECLARE entry record; n bigint; total bigint:=(SELECT count(*) FROM growth_schedule_drafts WHERE actor_id=p_profile_id)+(SELECT count(*) FROM growth_day_tasks WHERE actor_id=p_profile_id)+(SELECT count(*) FROM growth_plan_changes WHERE actor_id=p_profile_id)
  +(SELECT count(*) FROM opc_work_ui WHERE actor_id=p_profile_id AND reminder_on IS NOT NULL)
  +(SELECT count(*) FROM growth_target_snapshots WHERE actor_id=p_profile_id)
  +(SELECT count(*) FROM growth_artwork_versions WHERE actor_id=p_profile_id)
  +(SELECT count(*) FROM growth_artwork_images i JOIN growth_artwork_versions v ON v.id=i.version_id WHERE v.actor_id=p_profile_id)
  +(SELECT count(*) FROM growth_platform_versions WHERE actor_id=p_profile_id)
  +(SELECT count(*) FROM growth_work_origins WHERE actor_id=p_profile_id)+(SELECT count(*) FROM growth_account_profile_versions WHERE actor_id=p_profile_id)
  +(SELECT count(*) FROM growth_strategy_bindings WHERE actor_id=p_profile_id)
  +(SELECT count(*) FROM opc_data_events WHERE actor_id=p_profile_id)
  +(SELECT count(*) FROM fusion_call_outputs WHERE actor_id=p_profile_id)+(SELECT count(*) FROM fusion_reviews WHERE actor_id=p_profile_id)+(SELECT count(*) FROM fusion_compares WHERE actor_id=p_profile_id)
  +(SELECT count(*) FROM runtime_session_results WHERE actor_id=p_profile_id)
  +(SELECT count(*) FROM runtime_session_names WHERE actor_id=p_profile_id)
  -- CORE-PATH-V2 (account_erasure_scrub_turns): message text and provider response bodies still held.
  +(SELECT count(*) FROM session_messages m JOIN runtime_sessions s ON s.id=m.session_id
     WHERE s.actor_id=p_profile_id AND (m.content<>'' OR m.visible))
  +(SELECT count(*) FROM turn_call_raw r JOIN turn_calls c ON c.turn_id=r.turn_id AND c.seq=r.seq WHERE c.actor_id=p_profile_id);
BEGIN
 FOR entry IN SELECT * FROM (VALUES
  ('runtime_sessions','t.actor_id=$1'),
  ('artifact_projects','t.actor_id=$1'),
  ('opc_accounts','t.actor_id=$1'),
  ('opc_businesses','t.actor_id=$1'),
  ('opc_handoffs','t.actor_id=$1'),
  ('opc_content_versions','t.actor_id=$1'),
  ('opc_library_requests','t.actor_id=$1'),
  ('opc_topic_workspaces','t.actor_id=$1'),
  ('opc_topic_draft_versions','t.actor_id=$1'),
  ('research_plans','t.actor_id=$1'),
  ('conversations','t.user_id=$1'),
  -- 0271 legacy chat tables
  ('messages','EXISTS(SELECT 1 FROM conversations p WHERE p.id=t.conversation_id AND p.user_id=$1)'),
  ('conversation_context_snapshots','EXISTS(SELECT 1 FROM conversations p WHERE p.id=t.conversation_id AND p.user_id=$1)'),
  ('runtime_scope_material','EXISTS(SELECT 1 FROM runtime_sessions p WHERE p.id=t.session_id AND p.actor_id=$1)'),
  ('artifact_rounds','EXISTS(SELECT 1 FROM artifact_projects p WHERE p.id=t.project_id AND p.actor_id=$1)'),
  ('artifact_evidence','EXISTS(SELECT 1 FROM artifact_projects p WHERE p.id=t.project_id AND p.actor_id=$1)'),
  ('artifact_versions','EXISTS(SELECT 1 FROM artifact_projects p WHERE p.id=t.project_id AND p.actor_id=$1)'),
  ('artifact_requests','EXISTS(SELECT 1 FROM artifact_projects p WHERE p.id=t.project_id AND p.actor_id=$1)'),
  ('artifact_generations','EXISTS(SELECT 1 FROM artifact_projects p WHERE p.id=t.project_id AND p.actor_id=$1)'),
  ('artifact_work_references','EXISTS(SELECT 1 FROM artifact_projects p WHERE p.id=t.project_id AND p.actor_id=$1)'),
  ('agent_slice_executions','EXISTS(SELECT 1 FROM artifact_projects p WHERE p.id=t.project_id AND p.actor_id=$1)'),
  ('artifact_confirmations','EXISTS(SELECT 1 FROM artifact_rounds r JOIN artifact_projects p ON p.id=r.project_id WHERE r.id=t.round_id AND p.actor_id=$1)'),
  ('artifact_candidates','EXISTS(SELECT 1 FROM artifact_rounds r JOIN artifact_projects p ON p.id=r.project_id WHERE r.id=t.round_id AND p.actor_id=$1)'),
  ('agent_slice_links','EXISTS(SELECT 1 FROM artifact_rounds r JOIN artifact_projects p ON p.id=r.project_id WHERE r.id=t.round_id AND p.actor_id=$1)'),
  ('artifact_chat_turns','EXISTS(SELECT 1 FROM conversations p WHERE p.id=t.conversation_id AND p.user_id=$1)'),
  ('research_operations','EXISTS(SELECT 1 FROM research_plans p WHERE p.id=t.plan_id AND p.actor_id=$1)'),
  ('opc_plans','EXISTS(SELECT 1 FROM opc_drafts p WHERE p.draft_id=t.draft_id AND p.actor_id=$1)'),
  ('opc_turns','EXISTS(SELECT 1 FROM opc_drafts p WHERE p.draft_id=t.draft_id AND p.actor_id=$1)'),
  ('opc_topic_openings','EXISTS(SELECT 1 FROM opc_drafts p WHERE p.draft_id=t.draft_id AND p.actor_id=$1)'),
  ('opc_items','EXISTS(SELECT 1 FROM artifact_projects p WHERE p.id=t.work_item_id AND p.actor_id=$1)'),
  ('opc_item_edits','EXISTS(SELECT 1 FROM artifact_projects p WHERE p.id=t.work_item_id AND p.actor_id=$1)')
 ) AS v(tbl,predicate) LOOP
  EXECUTE format('SELECT count(*) FROM public.%I t WHERE (%s) AND t.erased_at IS NULL',entry.tbl,entry.predicate)
   INTO n USING p_profile_id;
  total:=total+n;
 END LOOP;
 RETURN total;
END $function$;

COMMIT;
