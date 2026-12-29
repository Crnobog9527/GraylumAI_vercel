-- Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved.
-- Additive, no backfill. Existing callers need no changes. Reapply by replacing definitions.
-- Recovery: disable grant writers; retain the read fences and detached rows. No service grants.
BEGIN;
SET LOCAL lock_timeout = '5s';

CREATE OR REPLACE FUNCTION public.library_delete(a uuid, did uuid, closed boolean DEFAULT false, unfinished_only boolean DEFAULT false, expiry_only boolean DEFAULT false)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE d library_documents;
BEGIN
 PERFORM library_actor(a,closed);
 SELECT * INTO d FROM library_documents WHERE id=did AND actor_id=a FOR UPDATE;
 IF d.id IS NULL THEN RETURN jsonb_build_object('status','deleted'); END IF;
 IF unfinished_only AND d.status='ready' THEN RETURN jsonb_build_object('status','ready'); END IF;
 IF expiry_only AND clock_timestamp()<=(SELECT greatest(original_guard_until,text_guard_until)
  FROM library_upload_reservations WHERE document_id=did) THEN
  RETURN jsonb_build_object('status',d.status); END IF;
 UPDATE library_documents SET status='deleting',deleted_at=coalesce(deleted_at,clock_timestamp()),
  filename=NULL,purpose=NULL,format=NULL,original_bytes=0,text_bytes=0 WHERE id=did;
 UPDATE opc_library_requests SET payload=NULL,result=NULL,erased_at=clock_timestamp()
  WHERE actor_id=a AND erased_at IS NULL AND payload->>'kind' IN ('media','scope') AND payload->'documents'?did::text;
 DELETE FROM library_item_scopes WHERE actor_id=a AND source_kind='document' AND source_id=did;
 DELETE FROM library_document_segments WHERE document_id=did;
 DELETE FROM library_recognition_units WHERE document_id=did AND bill2_request_id IS NULL;
 UPDATE library_upload_reservations SET cleanup=true,segment_hold=0 WHERE document_id=did;
 RETURN jsonb_build_object('status','deleting');
END $function$;

CREATE OR REPLACE FUNCTION public.library_document_read(a uuid, did uuid, require_ready boolean DEFAULT true)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE d library_documents; r library_upload_reservations;
BEGIN
 PERFORM library_actor(a);
 SELECT * INTO d FROM library_documents WHERE id=did AND actor_id=a FOR SHARE;
 IF d.id IS NULL OR d.deleted_at IS NOT NULL OR d.status IN ('deleting','failed')
  OR (require_ready AND d.status<>'ready') THEN RAISE EXCEPTION 'LIBRARY_NOT_FOUND'; END IF;
 -- Owner downloads are rechecked before and after signing. Do not issue fresh links after withdrawal.
 IF EXISTS(SELECT FROM library_item_scopes x LEFT JOIN opc_businesses b ON b.actor_id=a AND b.id=x.business_id
  WHERE x.actor_id=a AND x.document_id=did AND (x.detached OR x.archived_at IS NOT NULL OR b.id IS NULL
   OR b.archived_at IS NOT NULL OR b.erased_at IS NOT NULL OR x.source_version<>d.content_version
   OR x.source_purpose IS DISTINCT FROM d.purpose OR (d.kind IN ('image','video') AND x.access_mode='private')))
  THEN RAISE EXCEPTION 'LIBRARY_NOT_FOUND'; END IF;
 SELECT * INTO r FROM library_upload_reservations WHERE document_id=did;
 RETURN to_jsonb(d)||jsonb_build_object('path',r.original_path,'guardUntil',r.original_guard_until,'textPath',r.text_path,'textGuardUntil',r.text_guard_until);
END $function$;

CREATE OR REPLACE FUNCTION public.library_purpose(a uuid, did uuid, p text)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
BEGIN
 PERFORM library_actor(a);
 PERFORM 1 FROM library_documents WHERE actor_id=a AND id=did AND status='ready' AND deleted_at IS NULL FOR UPDATE;
 IF NOT FOUND THEN RAISE EXCEPTION 'LIBRARY_NOT_FOUND'; END IF;
 IF p IS NULL OR p NOT IN ('authored','reference') THEN RAISE EXCEPTION 'LIBRARY_INVALID'; END IF;
 UPDATE library_documents SET purpose=p WHERE id=did;
END $function$;

CREATE OR REPLACE FUNCTION public.library_detach_scope(a uuid, b uuid, did uuid)
RETURNS void LANGUAGE sql SET search_path=public,pg_temp AS $$
 UPDATE library_item_scopes SET detached=true,business_id=NULL,access_mode='private',targets='{}',
  direction_id=NULL,direction_version_id=NULL,favorite=false,tags='{}',archived_at=NULL,
  revision=revision+1,access_revision=access_revision+1,updated_at=clock_timestamp()
 WHERE actor_id=a AND business_id=b AND (did IS NULL OR document_id=did)
$$;

CREATE OR REPLACE FUNCTION public.library_scope_lost()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE target_key text;
BEGIN
 IF TG_TABLE_NAME='opc_businesses' THEN
  PERFORM library_detach_scope(OLD.actor_id,OLD.id,NULL);
  UPDATE opc_library_requests SET payload=NULL,result=NULL,erased_at=clock_timestamp()
   WHERE actor_id=OLD.actor_id AND erased_at IS NULL AND payload->>'kind' IN ('scope','media')
    AND payload->>'businessId'=OLD.id::text;
  RETURN OLD;
 ELSIF TG_TABLE_NAME='library_documents' THEN
  UPDATE library_item_scopes SET detached=true,business_id=NULL,access_mode='private',targets='{}',
   direction_id=NULL,direction_version_id=NULL,favorite=false,tags='{}',archived_at=NULL,
   revision=revision+1,access_revision=access_revision+1,updated_at=clock_timestamp()
  WHERE actor_id=OLD.actor_id AND document_id=OLD.id AND NOT detached;
  RETURN NULL;
 ELSIF TG_TABLE_NAME='opc_accounts' THEN target_key:=OLD.project_id::text;
 ELSE
  IF OLD.role<>'own' OR OLD.status<>'connected' THEN RETURN NULL; END IF;
  target_key:=OLD.account_project_id::text;
 END IF;
 UPDATE library_item_scopes SET targets=targets-target_key,
   access_mode=CASE WHEN targets-target_key='{}' THEN 'private' ELSE 'targets' END,
   revision=revision+1,access_revision=access_revision+1,updated_at=clock_timestamp()
  WHERE actor_id=OLD.actor_id AND business_id=OLD.business_id AND access_mode='targets' AND targets?target_key;
 RETURN NULL;
END $$;
CREATE OR REPLACE TRIGGER library_scope_document AFTER UPDATE OF purpose,content_version ON public.library_documents
 FOR EACH ROW WHEN (NEW.status='ready' AND (NEW.purpose IS DISTINCT FROM OLD.purpose OR NEW.content_version<>OLD.content_version))
 EXECUTE FUNCTION public.library_scope_lost();
CREATE OR REPLACE TRIGGER library_scope_business AFTER UPDATE OF erased_at ON public.opc_businesses
 FOR EACH ROW WHEN (OLD.erased_at IS NULL AND NEW.erased_at IS NOT NULL) EXECUTE FUNCTION public.library_scope_lost();
CREATE OR REPLACE TRIGGER library_scope_business_delete BEFORE DELETE ON public.opc_businesses
 FOR EACH ROW EXECUTE FUNCTION public.library_scope_lost();
CREATE OR REPLACE TRIGGER library_scope_account AFTER UPDATE ON public.opc_accounts
 FOR EACH ROW WHEN (OLD.erased_at IS DISTINCT FROM NEW.erased_at OR OLD.business_id IS DISTINCT FROM NEW.business_id
  OR OLD.platform IS DISTINCT FROM NEW.platform OR OLD.project_id IS DISTINCT FROM NEW.project_id)
 EXECUTE FUNCTION public.library_scope_lost();
CREATE OR REPLACE TRIGGER library_scope_account_delete AFTER DELETE ON public.opc_accounts
 FOR EACH ROW EXECUTE FUNCTION public.library_scope_lost();
CREATE OR REPLACE TRIGGER library_scope_disconnect AFTER UPDATE ON public.social_connections
 FOR EACH ROW WHEN (NEW.status IS DISTINCT FROM OLD.status OR NEW.role IS DISTINCT FROM OLD.role
  OR OLD.account_project_id IS DISTINCT FROM NEW.account_project_id OR OLD.business_id IS DISTINCT FROM NEW.business_id
  OR OLD.provider_account_id IS DISTINCT FROM NEW.provider_account_id OR OLD.platform IS DISTINCT FROM NEW.platform
  OR (OLD.consent_read AND NOT NEW.consent_read)) EXECUTE FUNCTION public.library_scope_lost();
CREATE OR REPLACE TRIGGER library_scope_connection_delete AFTER DELETE ON public.social_connections
 FOR EACH ROW EXECUTE FUNCTION public.library_scope_lost();

CREATE OR REPLACE FUNCTION public.library_grant_receipt(a uuid, req uuid)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE r opc_library_requests;
BEGIN
 IF NOT publish_monitor_actor_open(a) THEN PERFORM growth_refuse('GROWTH_NOT_FOUND'); END IF;
 SELECT * INTO r FROM opc_library_requests WHERE actor_id=a AND request_id=req;
 IF NOT FOUND THEN RETURN NULL; END IF;
 IF r.erased_at IS NOT NULL OR coalesce(r.payload->>'kind','') NOT IN ('media','scope')
 THEN PERFORM growth_refuse('GROWTH_NOT_FOUND'); END IF;
 RETURN r.result;
END $$;

-- Serialize against owner deletion, verify the caller's exact view, and narrow before any new use.
CREATE OR REPLACE FUNCTION public.library_set_scope(a uuid, p jsonb, claim boolean)
RETURNS bigint LANGUAGE plpgsql SET search_path=public,pg_temp AS $$
DECLARE d library_documents; x library_item_scopes; did uuid:=(p->>'id')::uuid;
 b uuid:=(p->>'businessId')::uuid; mode text:=p->>'mode'; grants jsonb:=p->'targets'; rev bigint;
BEGIN
 SELECT * INTO d FROM library_documents WHERE actor_id=a AND id=did AND deleted_at IS NULL AND status='ready' FOR UPDATE;
 IF NOT FOUND OR d.kind NOT IN ('video','image','document') OR d.purpose IS DISTINCT FROM 'authored'
  OR EXISTS(SELECT FROM library_document_imports WHERE actor_id=a AND document_id=did)
 THEN PERFORM growth_refuse('GROWTH_NOT_FOUND'); END IF;
 SELECT * INTO x FROM library_item_scopes WHERE actor_id=a AND document_id=did FOR UPDATE;
 IF p->'version' IS DISTINCT FROM to_jsonb(d.content_version) OR p->'revision' IS DISTINCT FROM to_jsonb(coalesce(x.revision,0))
  OR (claim AND x.business_id IS NOT NULL) OR x.direction_id IS NOT NULL
 THEN PERFORM growth_refuse('GROWTH_VERSION_CONFLICT'); END IF;
 IF mode='archive' THEN
  IF x.business_id IS DISTINCT FROM b OR x.archived_at IS NOT NULL THEN PERFORM growth_refuse('GROWTH_NOT_FOUND'); END IF;
  UPDATE library_item_scopes SET archived_at=clock_timestamp(),access_mode='private',targets='{}',
    revision=revision+1,access_revision=access_revision+1,updated_at=clock_timestamp()
   WHERE actor_id=a AND document_id=did;
  RETURN x.revision+1;
 END IF;
 IF mode='detach' THEN
  IF x.business_id IS NULL OR x.business_id IS DISTINCT FROM b THEN PERFORM growth_refuse('GROWTH_NOT_FOUND'); END IF;
  PERFORM library_detach_scope(a,b,did);
  RETURN x.revision+1;
 END IF;
 PERFORM report_membership_check(a);
 PERFORM 1 FROM opc_businesses WHERE actor_id=a AND id=b AND erased_at IS NULL AND archived_at IS NULL FOR SHARE NOWAIT;
 IF NOT FOUND OR mode IS NULL OR mode NOT IN ('private','targets','shared') OR jsonb_typeof(grants) IS DISTINCT FROM 'object'
   OR (mode='targets')<>(grants<>'{}') OR NOT library_scope_metadata_valid('{}',grants)
 THEN PERFORM growth_refuse('GROWTH_INPUT_INVALID'); END IF;
 PERFORM ac.project_id FROM opc_accounts ac JOIN artifact_projects ap ON ap.id=ac.project_id AND ap.actor_id=a AND ap.erased_at IS NULL
  WHERE ac.actor_id=a AND ac.business_id=b AND ac.erased_at IS NULL AND grants->>ac.project_id::text=ac.platform
  ORDER BY ac.project_id FOR SHARE OF ac,ap NOWAIT;
 GET DIAGNOSTICS rev=ROW_COUNT;
 IF rev<>(SELECT count(*) FROM jsonb_object_keys(grants)) THEN PERFORM growth_refuse('GROWTH_NOT_FOUND'); END IF;
 INSERT INTO library_item_scopes(actor_id,source_kind,source_id,document_id,business_id,source_version,source_purpose,access_mode,targets)
 VALUES(a,'document',did,did,b,d.content_version,d.purpose,mode,grants)
 ON CONFLICT(actor_id,source_kind,source_id) DO UPDATE SET business_id=b,source_version=d.content_version,
  source_purpose=d.purpose,detached=false,access_mode=mode,targets=grants,archived_at=NULL,
  favorite=CASE WHEN x.business_id=b THEN x.favorite ELSE false END,tags=CASE WHEN x.business_id=b THEN x.tags ELSE '{}' END,
  revision=x.revision+1,access_revision=x.access_revision+1,updated_at=clock_timestamp()
 RETURNING revision INTO rev;
 RETURN rev;
END $$;

CREATE OR REPLACE FUNCTION public.library_grant_write(a uuid,p jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE req uuid:=(p->>'requestId')::uuid; b uuid:=(p->>'businessId')::uuid; kind text:=p->>'kind';
 w uuid:=(p->>'workItemId')::uuid; t growth_work_targets; r opc_library_requests; doc jsonb; ids jsonb;
 stamp text:=encode(sha256(convert_to(p::text,'utf8')),'hex'); result_data jsonb; rev bigint;
BEGIN
 IF req IS NULL OR b IS NULL OR kind IS NULL OR kind NOT IN ('scope','media') OR octet_length(p::text)>200000
 THEN PERFORM growth_refuse('GROWTH_INPUT_INVALID'); END IF;
 IF kind='media' THEN
  PERFORM 1 FROM opc_items i JOIN growth_work_origins o USING(work_item_id)
   WHERE o.actor_id=a AND o.business_id=b AND o.work_item_id=w FOR NO KEY UPDATE OF i;
  IF NOT FOUND THEN PERFORM growth_refuse('GROWTH_NOT_FOUND'); END IF;
 END IF;
 PERFORM publish_monitor_actor(a);
 SELECT * INTO r FROM opc_library_requests WHERE actor_id=a AND request_id=req;
 IF FOUND THEN
  IF r.erased_at IS NOT NULL THEN PERFORM growth_refuse('GROWTH_NOT_FOUND'); END IF;
  IF r.payload->>'hash' IS DISTINCT FROM stamp THEN PERFORM growth_refuse('GROWTH_REQUEST_REUSED'); END IF;
  RETURN library_grant_receipt(a,req);
 END IF;
 IF kind='scope' THEN
  rev:=library_set_scope(a,p,false);
  ids:=jsonb_build_array(p->'id');
  result_data:=jsonb_build_object('revision',rev);
 ELSE
  IF p->>'action' NOT IN ('edit','fork') OR jsonb_typeof(p->'claims') IS DISTINCT FROM 'array'
    OR jsonb_array_length(p->'claims') NOT BETWEEN 1 AND 20 OR jsonb_typeof(p->'assets') IS DISTINCT FROM 'array'
    OR jsonb_array_length(p->'assets') NOT BETWEEN 1 AND 20
  THEN PERFORM growth_refuse('GROWTH_INPUT_INVALID'); END IF;
  PERFORM growth_position_lock(a,b);
  IF EXISTS(SELECT FROM growth_requests WHERE actor_id=a AND request_id=req)
   THEN PERFORM growth_refuse('GROWTH_REQUEST_REUSED'); END IF;
  SELECT * INTO t FROM growth_work_targets WHERE actor_id=a AND business_id=b AND work_item_id=w
    AND id=(p->>'targetId')::uuid AND active FOR UPDATE;
  IF NOT FOUND THEN PERFORM growth_refuse('GROWTH_NOT_FOUND'); END IF;
  FOR doc IN SELECT value FROM jsonb_array_elements(p->'claims') ORDER BY value->>'id' LOOP
   IF NOT EXISTS(SELECT FROM jsonb_array_elements(p->'assets') f WHERE f->'id'=doc->'id' AND f->'version'=doc->'version')
    THEN PERFORM growth_refuse('GROWTH_INPUT_INVALID'); END IF;
   PERFORM library_set_scope(a,doc||jsonb_build_object('businessId',b,'mode','targets',
    'targets',jsonb_build_object(t.account_project_id::text,t.platform)),true);
  END LOOP;
  result_data:=growth_platform_save(a,p-ARRAY['kind','claims']);
  SELECT jsonb_agg(f->'id') INTO ids FROM jsonb_array_elements(p->'assets') f;
 END IF;
 INSERT INTO opc_library_requests(actor_id,request_id,payload,result)
  VALUES(a,req,jsonb_build_object('kind',kind,'documents',ids,'hash',stamp,'workItemId',w,'businessId',b),result_data);
 RETURN result_data;
END $$;

-- Only the owner management view can inspect unclaimed names. No content or storage paths.
CREATE OR REPLACE FUNCTION public.library_grant_page(a uuid, p jsonb)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE t growth_work_targets; b uuid:=(p->>'businessId')::uuid; w uuid:=(p->>'workItemId')::uuid;
 cursor_id uuid:=(p->>'afterId')::uuid; rows_data jsonb; brands jsonb; media boolean:=p?'targetId';
BEGIN
 IF NOT publish_monitor_actor_open(a) THEN PERFORM growth_refuse('GROWTH_NOT_FOUND'); END IF;
 IF media THEN
  SELECT * INTO t FROM growth_work_targets WHERE actor_id=a AND business_id=b AND work_item_id=w
   AND active AND id=(p->>'targetId')::uuid;
  IF NOT FOUND OR t.form='article' OR growth_session_read_source(a,t.target_session_id) IS NULL
    OR NOT growth_position_valid(a,b,t.account_project_id,t.binding_id)
    OR NOT EXISTS(SELECT FROM opc_businesses WHERE id=b AND actor_id=a AND archived_at IS NULL AND erased_at IS NULL)
   THEN PERFORM growth_refuse('GROWTH_NOT_FOUND'); END IF;
 END IF;
 SELECT coalesce(jsonb_agg(jsonb_build_object('id',ob.id,'name',ob.name,'accounts',
  (SELECT coalesce(jsonb_agg(jsonb_build_object('id',ac.project_id,'platform',ac.platform,
   'name',coalesce(u.display_name,ac.account_key)) ORDER BY ac.platform,ac.project_id),'[]')
   FROM opc_accounts ac JOIN artifact_projects ap ON ap.id=ac.project_id AND ap.actor_id=a AND ap.erased_at IS NULL
   LEFT JOIN opc_account_ui u ON u.actor_id=a AND u.account_project_id=ac.project_id
   WHERE ac.actor_id=a AND ac.business_id=ob.id AND ac.erased_at IS NULL AND (NOT media OR ac.project_id=t.account_project_id)))
   ORDER BY ob.id),'[]') INTO brands FROM opc_businesses ob WHERE ob.actor_id=a AND ob.archived_at IS NULL
    AND ob.erased_at IS NULL AND (NOT media OR ob.id=b);
 SELECT coalesce(jsonb_agg(to_jsonb(doc) ORDER BY doc.id),'[]') INTO rows_data FROM (
  SELECT d.id,d.filename,d.kind,d.content_version AS version,coalesce(x.revision,0) AS revision,
    coalesce(x.access_revision,0) AS "accessRevision",x.business_id AS "businessId",
    x.archived_at IS NOT NULL AS archived, coalesce(x.access_mode,'private') AS mode,coalesce(x.targets,'{}') AS targets,
    CASE WHEN NOT media THEN
     (SELECT count(*) FROM growth_platform_versions v JOIN growth_work_targets g ON g.selected_id=v.id AND g.active
       WHERE v.actor_id=a AND g.actor_id=a AND v.assets @> jsonb_build_array(jsonb_build_object('id',d.id))) END AS drafts,
    CASE WHEN NOT media THEN
     (SELECT count(*) FROM voice_profile_versions v WHERE v.actor_id=a AND v.revoked_at IS NULL
      AND v.sample_access?d.id::text) END AS voices
   FROM library_documents d LEFT JOIN library_item_scopes x ON x.actor_id=a AND x.document_id=d.id
   WHERE d.actor_id=a AND d.status='ready' AND d.deleted_at IS NULL AND d.purpose='authored'
    AND d.kind IN ('image','video','document') AND (cursor_id IS NULL OR d.id>cursor_id)
    AND NOT EXISTS(SELECT FROM library_document_imports i WHERE i.actor_id=a AND i.document_id=d.id)
    AND x.direction_id IS NULL AND (NOT media OR x.archived_at IS NULL)
    AND (NOT media OR (d.kind=CASE WHEN t.form='video' THEN 'video' ELSE 'image' END AND d.original_bytes>0
     AND (x.business_id IS NULL OR (x.business_id=b AND x.source_version=d.content_version AND x.source_purpose=d.purpose
      AND (x.access_mode='shared' OR (x.access_mode='targets' AND x.targets->>t.account_project_id::text=t.platform))))))
   ORDER BY d.id LIMIT 51
 ) doc;
 RETURN jsonb_build_object('brands',brands,'items',rows_data-50,'more',jsonb_array_length(rows_data)>50);
END $$;

REVOKE ALL ON FUNCTION public.library_scope_lost(), public.library_detach_scope(uuid,uuid,uuid),
 public.library_set_scope(uuid,jsonb,boolean), public.library_grant_page(uuid,jsonb),
 public.library_grant_write(uuid,jsonb), public.library_grant_receipt(uuid,uuid)
 FROM PUBLIC,anon,authenticated,service_role;
COMMIT;
