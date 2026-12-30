-- Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved.
-- H1-A, isolated preview only. No new grants. Old uploads keep their 10 MB ceiling.
-- Repeatable additions/replacements. Recovery: disable new admissions, retain the cleanup
-- reader until pending parts and originals are gone. Do not shrink constraints over saved files.
BEGIN;
SET LOCAL lock_timeout = '5s';

ALTER TABLE public.library_documents DROP CONSTRAINT IF EXISTS library_documents_original_bytes_check;
ALTER TABLE public.library_documents ADD CONSTRAINT library_documents_original_bytes_check CHECK (
 original_bytes BETWEEN 0 AND CASE WHEN kind='image' AND format IN ('jpeg','png','webp') THEN 32000000 ELSE 10000000 END
);
ALTER TABLE public.library_upload_reservations
 ADD COLUMN IF NOT EXISTS image_parts integer,
 ADD COLUMN IF NOT EXISTS image_business uuid,
 ADD COLUMN IF NOT EXISTS image_digest text,
 ADD COLUMN IF NOT EXISTS image_width integer,
 ADD COLUMN IF NOT EXISTS image_height integer,
 DROP CONSTRAINT IF EXISTS library_upload_reservations_original_hold_check;
ALTER TABLE public.library_upload_reservations ADD CONSTRAINT library_upload_reservations_original_hold_check CHECK (
 (image_parts IS NULL AND original_hold BETWEEN 0 AND 10000000 AND image_business IS NULL AND image_digest IS NULL
  AND image_width IS NULL AND image_height IS NULL)
 OR (image_parts IS NOT NULL AND original_hold BETWEEN 1 AND 32000000 AND text_path IS NULL AND text_hold=0
  AND image_parts=(original_hold+7999999)/8000000 AND
  ((cleanup AND image_digest IS NULL AND image_business IS NULL) OR
   (image_business IS NOT NULL AND image_digest IS NOT NULL AND image_digest ~ '^[0-9a-f]{64}$')))
);

CREATE OR REPLACE FUNCTION public.library_image_upload(a uuid,p jsonb)
 RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE
 d library_documents; r library_upload_reservations; req uuid:=(p->>'requestId')::uuid;
 b uuid:=(p->>'businessId')::uuid; f text:=p->>'format'; n text:=p->>'filename'; op text:=p->>'op';
 bytes bigint:=(p->>'bytes')::bigint; digest text:=p->>'digest';
 w integer:=(p->>'width')::integer; h integer:=(p->>'height')::integer;
BEGIN
 PERFORM library_actor(a);
 IF op IS NULL OR op NOT IN ('begin','lookup','publish','cancel') OR req IS NULL OR b IS NULL
  OR n IS NULL OR octet_length(n) NOT BETWEEN 1 AND 1024 OR bytes IS NULL OR bytes NOT BETWEEN 1 AND 32000000
  OR f IS NULL OR f NOT IN ('jpeg','png','webp') OR p->>'contentType' IS DISTINCT FROM 'image/'||f
  OR digest IS NULL OR digest !~ '^[0-9a-f]{64}$' THEN RAISE EXCEPTION 'LIBRARY_INVALID'; END IF;
 SELECT * INTO d FROM library_documents WHERE actor_id=a AND request_id=req FOR UPDATE;
 IF d.id IS NOT NULL THEN
  SELECT * INTO r FROM library_upload_reservations WHERE document_id=d.id AND actor_id=a FOR UPDATE;
  IF r.image_parts IS NULL OR r.cleanup OR d.status NOT IN ('uploading','ready') OR d.deleted_at IS NOT NULL
   OR (r.image_business,r.image_digest,r.original_hold,d.format,d.filename) IS DISTINCT FROM (b,digest,bytes,f,n)
   THEN RAISE EXCEPTION 'LIBRARY_NOT_FOUND'; END IF;
 ELSIF op<>'begin' THEN RAISE EXCEPTION 'LIBRARY_NOT_FOUND';
 END IF;
 IF op<>'cancel' THEN
  IF NOT EXISTS(SELECT FROM system_settings WHERE key='library_upload_enabled' AND value::jsonb='true'::jsonb)
   THEN RAISE EXCEPTION 'LIBRARY_DISABLED'; END IF;
  PERFORM report_membership_check(a);
  PERFORM 1 FROM opc_businesses WHERE actor_id=a AND id=b AND archived_at IS NULL AND erased_at IS NULL FOR SHARE NOWAIT;
  IF NOT FOUND THEN RAISE EXCEPTION 'LIBRARY_NOT_FOUND'; END IF;
 END IF;
 IF d.id IS NULL THEN
  IF (SELECT count(*) FROM library_documents WHERE actor_id=a)>=10000 THEN RAISE EXCEPTION 'LIBRARY_FILE_LIMIT'; END IF;
  IF (SELECT count(*) FROM library_documents WHERE actor_id=a AND status IN ('uploading','processing'))>=4
   THEN RAISE EXCEPTION 'LIBRARY_INFLIGHT_LIMIT'; END IF;
  IF library_usage(a)+bytes>library_capacity(a) THEN RAISE EXCEPTION 'LIBRARY_SPACE'; END IF;
  INSERT INTO library_documents(actor_id,request_id,kind,format,purpose,filename)
   VALUES(a,req,'image',f,'authored',n) RETURNING * INTO d;
  INSERT INTO library_upload_reservations(document_id,actor_id,original_hold,original_guard_until,original_path,
    image_parts,image_business,image_digest)
   VALUES(d.id,a,bytes,clock_timestamp()+interval '15 minutes',a::text||'/'||d.id::text||'/original',
    (bytes+7999999)/8000000,b,digest) RETURNING * INTO r;
 ELSIF d.status='ready' THEN
  -- A retried completion never reinstates an old grant.
  IF op<>'cancel' AND NOT EXISTS(SELECT FROM library_item_scopes WHERE actor_id=a AND business_id=b
   AND document_id=d.id AND source_version=d.content_version AND NOT detached AND archived_at IS NULL)
   THEN RAISE EXCEPTION 'LIBRARY_NOT_FOUND'; END IF;
 ELSIF op='publish' THEN
  IF clock_timestamp()>=r.original_guard_until THEN RAISE EXCEPTION 'LIBRARY_UPLOAD_EXPIRED'; END IF;
  IF w IS NULL OR h IS NULL OR w<1 OR h<1 OR w::bigint*h>40000000 THEN RAISE EXCEPTION 'LIBRARY_IMAGE_INVALID'; END IF;
  UPDATE library_upload_reservations SET image_width=w,image_height=h WHERE document_id=d.id AND actor_id=a;
  UPDATE library_documents SET status='ready',original_bytes=bytes WHERE id=d.id AND actor_id=a RETURNING * INTO d;
  PERFORM library_set_scope(a,jsonb_build_object('id',d.id,'businessId',b,'mode','private',
    'targets','{}'::jsonb,'version',d.content_version,'revision',0),false);
 END IF;
 RETURN jsonb_build_object('documentId',d.id,'status',d.status,'expires',r.original_guard_until);
END $$;
REVOKE ALL ON FUNCTION public.library_image_upload(uuid,jsonb) FROM PUBLIC,anon,authenticated,service_role;

CREATE OR REPLACE FUNCTION public.library_paths_claimed(paths text[])
 RETURNS text[]
 LANGUAGE sql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
 SELECT coalesce(array_agg(x.path),'{}'::text[]) FROM unnest(paths) x(path)
 WHERE cardinality(paths)<=100 AND EXISTS(SELECT 1 FROM library_upload_reservations
  r JOIN library_documents d ON d.id=r.document_id AND d.actor_id=r.actor_id
  WHERE r.original_path=x.path OR r.text_path=x.path OR
   (r.image_parts IS NOT NULL AND d.status='uploading' AND NOT r.cleanup
    AND r.original_path=regexp_replace(x.path,'/part-[1-4]$','/original')
    AND x.path ~ '/part-[1-4]$'))
$function$;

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
 UPDATE library_upload_reservations SET cleanup=true,segment_hold=0,
  image_business=NULL,image_digest=NULL,image_width=NULL,image_height=NULL,
  original_guard_until=CASE WHEN image_parts IS NULL THEN original_guard_until
   ELSE least(original_guard_until,clock_timestamp()+interval '2 minutes') END
  WHERE document_id=did;
 RETURN jsonb_build_object('status','deleting');
END $function$;

CREATE OR REPLACE FUNCTION public.library_publish(a uuid, did uuid, actual bigint, segments jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE d library_documents; s jsonb; total bigint:=0; idx integer:=0; added bigint;
BEGIN
 PERFORM library_actor(a);
 SELECT * INTO d FROM library_documents WHERE id=did AND actor_id=a FOR UPDATE;
 IF d.id IS NULL OR d.deleted_at IS NOT NULL OR d.status NOT IN ('uploading','ready') THEN RAISE EXCEPTION 'LIBRARY_NOT_FOUND'; END IF;
 IF d.status='ready' THEN RETURN jsonb_build_object('status','ready','documentId',did); END IF;
 IF EXISTS(SELECT FROM library_upload_reservations WHERE document_id=did AND image_parts IS NOT NULL)
  THEN RAISE EXCEPTION 'LIBRARY_INVALID'; END IF;
 IF actual IS NULL OR actual NOT BETWEEN 1 AND 10000000 OR jsonb_typeof(segments) IS DISTINCT FROM 'array'
  OR jsonb_array_length(segments)>10000 THEN RAISE EXCEPTION 'LIBRARY_INVALID'; END IF;
 IF d.kind='image' AND segments<>'[]'::jsonb THEN RAISE EXCEPTION 'LIBRARY_INVALID'; END IF;
 FOR s IN SELECT value FROM jsonb_array_elements(segments) LOOP
  IF jsonb_typeof(s->'body') IS DISTINCT FROM 'string' OR octet_length(s->>'body') NOT BETWEEN 1 AND 8192
   OR jsonb_typeof(s->'title') IS DISTINCT FROM 'string' OR octet_length(s->>'title')>512
   THEN RAISE EXCEPTION 'LIBRARY_INVALID'; END IF;
  total:=total+octet_length(s->>'body');
 END LOOP;
 IF total>10000000 THEN RAISE EXCEPTION 'LIBRARY_TEXT_LIMIT'; END IF;
 SELECT total-segment_hold INTO added FROM library_upload_reservations WHERE document_id=did;
 IF added>0 AND library_usage(a)+added>library_capacity(a) THEN RAISE EXCEPTION 'LIBRARY_SPACE'; END IF;
 FOR s IN SELECT value FROM jsonb_array_elements(segments) LOOP
  INSERT INTO library_document_segments(document_id,actor_id,ordinal,title,body,source)
  VALUES(did,a,idx,s->>'title',s->>'body','extracted'); idx:=idx+1;
 END LOOP;
 UPDATE library_upload_reservations SET segment_hold=total WHERE document_id=did;
 UPDATE library_documents SET status='ready',original_bytes=actual,text_bytes=total WHERE id=did;
 RETURN jsonb_build_object('status','ready','documentId',did);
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
 SELECT * INTO r FROM library_upload_reservations WHERE document_id=did;
 -- Only the image service can inspect unverified originals. Owner downloads retain
 -- the existing personal library rules, independently of platform/brand grants.
 IF r.image_parts IS NOT NULL AND d.status<>'ready' THEN RAISE EXCEPTION 'LIBRARY_NOT_FOUND'; END IF;
 RETURN to_jsonb(d)||jsonb_build_object('path',r.original_path,'guardUntil',r.original_guard_until,'textPath',r.text_path,'textGuardUntil',r.text_guard_until);
END $function$;

COMMIT;
