-- Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved.
-- G4b, after library_item_scopes. Additive and repeatable. Old callers keep legacy profiles,
-- never selected material. No selected writer is granted until source writes and erasure ship.
-- Roll back the client first. Keep the fences and deletion triggers while scoped data exists.
-- Only on an empty selection/scope set may the preceding function definitions be restored.
BEGIN;
SET LOCAL lock_timeout = '5s';

-- The turn close path must not join permissions. A claimed document never becomes legacy again.
ALTER TABLE public.library_documents ADD COLUMN IF NOT EXISTS voice_restricted boolean NOT NULL DEFAULT false;
UPDATE public.library_documents d SET voice_restricted=true WHERE NOT d.voice_restricted
 AND EXISTS(SELECT FROM public.library_item_scopes s WHERE s.actor_id=d.actor_id AND s.document_id=d.id);

ALTER TABLE public.voice_profile_versions
 ADD COLUMN IF NOT EXISTS selection_mode text NOT NULL DEFAULT 'legacy' CHECK(selection_mode IN ('legacy','selected')),
 ADD COLUMN IF NOT EXISTS origin_business_id uuid,
 ADD COLUMN IF NOT EXISTS selection_hash bytea,
 ADD COLUMN IF NOT EXISTS sample_access jsonb NOT NULL DEFAULT '{}',
 ADD COLUMN IF NOT EXISTS allowed_targets jsonb NOT NULL DEFAULT '{}',
 ADD COLUMN IF NOT EXISTS allow_shared boolean NOT NULL DEFAULT false,
 ADD COLUMN IF NOT EXISTS sample_changed boolean NOT NULL DEFAULT false,
 ADD COLUMN IF NOT EXISTS revoked_at timestamptz;

-- Revocation is permanent even if the same grant later returns. Keep sources for real deletion.
CREATE OR REPLACE FUNCTION public.voice_revoke_samples(a uuid, ids uuid[])
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
BEGIN
 IF coalesce(cardinality(ids),0)=0 THEN RETURN; END IF;
 WITH revoked AS (
   UPDATE voice_profile_versions SET status='stale',revoked_at=clock_timestamp(),updated_at=clock_timestamp()
   WHERE actor_id=a AND selection_mode='selected' AND revoked_at IS NULL AND id=ANY(ids)
   RETURNING id
 )
 UPDATE voice_profiles SET confirmed_version_id=NULL,revision=revision+1,updated_at=clock_timestamp()
 WHERE actor_id=a AND confirmed_version_id IN (SELECT id FROM revoked);
END $$;

CREATE OR REPLACE FUNCTION public.voice_scope_change()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
BEGIN
 IF TG_OP='INSERT' THEN
  UPDATE library_documents SET voice_restricted=true WHERE actor_id=NEW.actor_id AND id=NEW.document_id AND NOT voice_restricted;
  RETURN NULL;
 END IF;
 IF TG_OP='UPDATE' AND (NEW.access_mode,NEW.targets,NEW.direction_id,NEW.direction_version_id,NEW.document_id,
  NEW.business_id,NEW.access_revision,NEW.source_version,NEW.source_purpose,NEW.archived_at)
  IS NOT DISTINCT FROM (OLD.access_mode,OLD.targets,OLD.direction_id,OLD.direction_version_id,OLD.document_id,
  OLD.business_id,OLD.access_revision,OLD.source_version,OLD.source_purpose,OLD.archived_at) THEN RETURN NULL; END IF;
 -- Resolve dependencies only after a concurrent edit (including its new version) has committed.
 PERFORM 1 FROM voice_profiles WHERE actor_id=OLD.actor_id FOR UPDATE;
 -- An existing grant may shrink, never grow. Shared -> explicit also loses shared use.
 IF TG_OP='UPDATE' AND NEW.access_mode='targets' AND NEW.business_id=OLD.business_id THEN
  UPDATE voice_profile_versions v SET allow_shared=false,
   allowed_targets=coalesce((SELECT jsonb_object_agg(ac.project_id::text,ac.platform)
    FROM opc_accounts ac JOIN artifact_projects ap ON ap.id=ac.project_id AND ap.actor_id=OLD.actor_id AND ap.erased_at IS NULL
    WHERE ac.actor_id=OLD.actor_id AND ac.business_id=NEW.business_id AND ac.erased_at IS NULL
     AND NEW.targets->>ac.project_id::text=ac.platform
     AND (v.allow_shared OR v.allowed_targets->>ac.project_id::text=ac.platform)), '{}')
  WHERE v.actor_id=OLD.actor_id AND v.origin_business_id=OLD.business_id AND v.revoked_at IS NULL
    AND v.selection_mode='selected' AND v.sample_access ? OLD.document_id::text;
 END IF;
 PERFORM voice_revoke_samples(OLD.actor_id,ARRAY(
  SELECT v.id FROM voice_profile_versions v WHERE v.actor_id=OLD.actor_id AND v.revoked_at IS NULL
   AND v.selection_mode='selected' AND v.sample_access ? OLD.document_id::text AND (
    TG_OP='DELETE' OR NEW.business_id IS DISTINCT FROM v.origin_business_id OR NEW.detached
    OR NEW.document_id IS DISTINCT FROM OLD.document_id OR NEW.direction_id IS NOT NULL
    OR NEW.access_mode='private' OR (NEW.access_mode='targets' AND v.allowed_targets='{}')
   )));
 IF TG_OP='UPDATE' AND (NEW.source_version,NEW.source_purpose,NEW.archived_at,NEW.access_revision)
   IS DISTINCT FROM (OLD.source_version,OLD.source_purpose,OLD.archived_at,OLD.access_revision) THEN
  UPDATE voice_profile_versions SET sample_changed=true WHERE actor_id=OLD.actor_id AND selection_mode='selected'
   AND revoked_at IS NULL AND sample_access ? OLD.document_id::text
   AND (status IN ('generating','draft') OR
     (NEW.source_version,NEW.source_purpose,NEW.archived_at) IS DISTINCT FROM (OLD.source_version,OLD.source_purpose,OLD.archived_at));
 END IF;
 RETURN NULL;
END $$;
CREATE OR REPLACE TRIGGER voice_scope_change AFTER INSERT OR UPDATE OR DELETE ON public.library_item_scopes
 FOR EACH ROW EXECUTE FUNCTION public.voice_scope_change();

CREATE OR REPLACE FUNCTION public.voice_sample_change()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
BEGIN
 UPDATE voice_profile_versions SET sample_changed=true WHERE actor_id=NEW.actor_id AND selection_mode='selected'
  AND revoked_at IS NULL AND sample_access ? NEW.id::text;
 RETURN NULL;
END $$;
CREATE OR REPLACE TRIGGER voice_sample_change AFTER UPDATE OF content_version,purpose,status ON public.library_documents
 FOR EACH ROW WHEN (NEW.deleted_at IS NULL AND NEW.voice_restricted AND
  (OLD.content_version IS DISTINCT FROM NEW.content_version
   OR OLD.purpose IS DISTINCT FROM NEW.purpose
   OR OLD.status IS DISTINCT FROM NEW.status))
 EXECUTE FUNCTION public.voice_sample_change();

-- A withdrawn imported-post connection cannot be restored by reconnecting it.
CREATE OR REPLACE FUNCTION public.voice_connection_change()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
BEGIN
 -- Resolve dependencies only after a concurrent edit (including its new version) has committed.
 PERFORM 1 FROM voice_profiles WHERE actor_id=OLD.actor_id FOR UPDATE;
 PERFORM voice_revoke_samples(OLD.actor_id,ARRAY(
  SELECT v.id FROM voice_profile_versions v WHERE v.actor_id=OLD.actor_id AND v.selection_mode='selected'
   AND v.revoked_at IS NULL AND EXISTS(SELECT FROM library_document_imports i
    WHERE i.actor_id=OLD.actor_id AND i.connection_id=OLD.id AND v.sample_access ? i.document_id::text)));
 RETURN NULL;
END $$;
CREATE OR REPLACE TRIGGER voice_connection_change AFTER UPDATE ON public.social_connections FOR EACH ROW
 WHEN (OLD.business_id IS DISTINCT FROM NEW.business_id
  OR OLD.account_project_id IS DISTINCT FROM NEW.account_project_id
  OR OLD.platform IS DISTINCT FROM NEW.platform
  OR OLD.role IS DISTINCT FROM NEW.role
  OR OLD.status IS DISTINCT FROM NEW.status
  OR OLD.consent_read IS DISTINCT FROM NEW.consent_read
  OR OLD.provider_account_id IS DISTINCT FROM NEW.provider_account_id
  OR OLD.profile_ref IS DISTINCT FROM NEW.profile_ref)
 EXECUTE FUNCTION public.voice_connection_change();
CREATE OR REPLACE TRIGGER voice_connection_deleted AFTER DELETE ON public.social_connections FOR EACH ROW
 EXECUTE FUNCTION public.voice_connection_change();

-- Shared by real close, recovery, confirmation and state. No permission tables on the turn path.
CREATE OR REPLACE FUNCTION public.voice_current_corpus(a uuid)
 RETURNS jsonb
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
 SELECT coalesce(jsonb_agg(jsonb_build_object('documentId',d.id,'contentVersion',d.content_version) ORDER BY d.id),'[]')
 FROM library_documents d WHERE d.actor_id=a AND d.kind='document' AND d.purpose='authored'
  AND d.status='ready' AND d.deleted_at IS NULL AND NOT d.voice_restricted;
$function$;

CREATE OR REPLACE FUNCTION public.voice_generation_begin(a uuid, r uuid, preferred uuid[] DEFAULT '{}'::uuid[])
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE v voice_profile_versions; doc record; seg record; used integer:=0; src jsonb:='[]'; material jsonb:='[]';
 parts text[]; n integer;
BEGIN
 PERFORM library_actor(a);
 IF r IS NULL OR preferred IS NULL OR cardinality(preferred)>20 THEN RAISE EXCEPTION 'VOICE_INVALID'; END IF;
 SELECT * INTO v FROM voice_profile_versions WHERE actor_id=a AND request_id=r;
 IF v.selection_mode='selected' THEN RAISE EXCEPTION 'VOICE_REQUEST_CONFLICT'; END IF;
 IF v.id IS NOT NULL THEN RETURN jsonb_build_object('replayed',true,'version',voice_version_view(v)); END IF;
 IF EXISTS(SELECT FROM voice_profiles p JOIN voice_profile_versions x ON x.actor_id=a AND x.id=p.confirmed_version_id
    WHERE p.actor_id=a AND x.selection_mode='selected') THEN RAISE EXCEPTION 'VOICE_SELECTED_ACTIVE'; END IF;
 IF EXISTS(SELECT 1 FROM voice_profile_versions WHERE actor_id=a AND status='generating') THEN
  RAISE EXCEPTION 'VOICE_GENERATION_BUSY'; END IF;
 INSERT INTO voice_profiles(actor_id,preferred_document_ids) VALUES(a,ARRAY(SELECT DISTINCT unnest(preferred)))
 ON CONFLICT(actor_id) DO UPDATE SET preferred_document_ids=EXCLUDED.preferred_document_ids,updated_at=clock_timestamp();
 FOR doc IN SELECT d.id,d.filename,d.content_version FROM library_documents d
  WHERE d.actor_id=a AND d.kind='document' AND d.purpose='authored' AND d.status='ready' AND d.deleted_at IS NULL AND NOT d.voice_restricted
  ORDER BY (d.id=ANY(preferred)) DESC,d.created_at DESC,d.id FOR SHARE OF d LOOP
  -- The share lock keeps a document's version fixed while its text is read, so the frozen corpus below matches the
  -- material (a recognition save or deletion waits for this transaction).
  EXIT WHEN used>=voice_corpus_limit();
  parts:='{}';
  FOR seg IN SELECT body FROM library_document_segments WHERE document_id=doc.id ORDER BY ordinal LOOP
   n:=octet_length(seg.body);
   EXIT WHEN used+n>voice_corpus_limit();
   parts:=parts||seg.body;used:=used+n;
  END LOOP;
  CONTINUE WHEN cardinality(parts)=0;
  src:=src||jsonb_build_array(jsonb_build_object('documentId',doc.id,'contentVersion',doc.content_version));
  material:=material||jsonb_build_array(jsonb_build_object('documentId',doc.id,'filename',doc.filename,
   'text',array_to_string(parts,E'\n')));
 END LOOP;
 IF jsonb_array_length(src)=0 THEN RAISE EXCEPTION 'VOICE_NO_CORPUS'; END IF;
 INSERT INTO voice_profile_versions(actor_id,request_id,version,status,sources,corpus)
 VALUES(a,r,coalesce((SELECT max(version) FROM voice_profile_versions WHERE actor_id=a),0)+1,'generating',src,
  voice_current_corpus(a)) RETURNING * INTO v;
 RETURN jsonb_build_object('replayed',false,'version',voice_version_view(v),'material',material);
END $function$;

CREATE OR REPLACE FUNCTION public.voice_library_trigger()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
BEGIN
 UPDATE voice_profiles p SET revision=revision+1,updated_at=clock_timestamp()
 WHERE p.actor_id=NEW.actor_id AND EXISTS(SELECT FROM voice_profile_versions v WHERE v.actor_id=NEW.actor_id
  AND v.id=p.confirmed_version_id AND v.sources @> jsonb_build_array(jsonb_build_object('documentId',NEW.id)));
 DELETE FROM library_document_imports WHERE actor_id=NEW.actor_id AND document_id=NEW.id;
 PERFORM voice_delete_versions(NEW.actor_id,ARRAY(SELECT id FROM voice_profile_versions
  WHERE actor_id=NEW.actor_id AND sources @> jsonb_build_array(jsonb_build_object('documentId',NEW.id))));
 RETURN NULL;
END $function$;

CREATE OR REPLACE FUNCTION public.voice_corpus_matches(v voice_profile_versions)
RETURNS boolean LANGUAGE sql STABLE SET search_path=public,pg_temp AS $$
 SELECT CASE WHEN v.selection_mode='legacy' THEN v.corpus=(
  -- Claims change eligibility for new runs, not the contents of an existing legacy reading.
  SELECT coalesce(jsonb_agg(jsonb_build_object('documentId',d.id,'contentVersion',d.content_version) ORDER BY d.id),'[]')
  FROM library_documents d WHERE d.actor_id=v.actor_id AND d.kind='document' AND d.purpose='authored'
   AND d.status='ready' AND d.deleted_at IS NULL
   AND (NOT d.voice_restricted OR v.corpus @> jsonb_build_array(jsonb_build_object('documentId',d.id))))
 ELSE v.revoked_at IS NULL AND NOT v.sample_changed AND v.corpus<> '[]' AND v.sources=v.corpus
  AND v.corpus=(SELECT jsonb_agg(jsonb_build_object('documentId',d.id,'contentVersion',d.content_version) ORDER BY d.id)
   FROM library_documents d WHERE d.actor_id=v.actor_id AND d.kind='document' AND d.purpose='authored'
    AND d.status='ready' AND d.deleted_at IS NULL AND d.voice_restricted AND v.sample_access ? d.id::text)
 END IS TRUE
$$;

CREATE OR REPLACE FUNCTION public.turn_voice_apply(t turns, p_kind text, p_result jsonb)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
BEGIN
  -- {versionId, profile[, stats, documents]}: the profile the caller parsed and checked against the corpus (voice.ts); VOICE-2
  -- (0543) adds the code-computed writing stats and each read document's type and topics. Nothing else is accepted; a caller
  -- built before 0543 sends only the first two keys.
  IF jsonb_typeof(p_result) IS DISTINCT FROM 'object' OR jsonb_typeof(p_result->'profile') IS DISTINCT FROM 'object'
    OR jsonb_typeof(p_result->'versionId') IS DISTINCT FROM 'string'
    OR EXISTS (SELECT 1 FROM jsonb_object_keys(p_result) k WHERE k NOT IN ('versionId','profile','stats','documents'))
    OR (p_result ? 'stats' AND jsonb_typeof(p_result->'stats') IS DISTINCT FROM 'object')
    OR (p_result ? 'documents' AND NOT public.voice_documents_valid(p_result->'documents'))
    OR p_result->>'versionId' IS DISTINCT FROM t.policy->'voice'->>'versionId' THEN
    RAISE EXCEPTION 'TURN_KIND_RESULT_INVALID' USING ERRCODE='22023';
  END IF;
  -- Only a completed close saves the profile; an erased one (the version was deleted, the account is leaving) saves nothing.
  IF p_kind <> 'completed' THEN RETURN; END IF;
  -- Labels are kept only for documents the version read (its sources); any other entry is dropped, not saved.
  UPDATE voice_profile_versions SET profile = p_result->'profile', failure = NULL, billing_settled = true,
      stats = p_result->'stats',
      documents = (SELECT jsonb_agg(e ORDER BY o) FROM jsonb_array_elements(p_result->'documents') WITH ORDINALITY x(e,o)
        WHERE sources @> jsonb_build_array(jsonb_build_object('documentId', e->>'documentId'))),
      status = CASE WHEN voice_corpus_matches(voice_profile_versions) THEN 'draft' ELSE 'stale' END, updated_at = clock_timestamp()
    WHERE id = (p_result->>'versionId')::uuid AND actor_id = t.actor_id AND status = 'generating';
END $function$;

CREATE OR REPLACE FUNCTION public.voice_generation_finish(a uuid, vid uuid, result jsonb, failure_code text, settled boolean)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE v voice_profile_versions;
BEGIN
 PERFORM library_actor(a,true);
 SELECT * INTO v FROM voice_profile_versions WHERE id=vid AND actor_id=a FOR UPDATE;
 IF v.id IS NULL THEN RETURN jsonb_build_object('status','deleted'); END IF;
 IF v.status<>'generating' THEN
  -- A recovery attempt always moves the row to the back of the queue, settled or not.
  UPDATE voice_profile_versions SET billing_settled=billing_settled OR coalesce(settled,false),updated_at=clock_timestamp()
   WHERE id=vid RETURNING * INTO v;
  RETURN CASE WHEN v.selection_mode='selected' THEN jsonb_build_object('status',v.status)
  ELSE voice_version_view(v) END;
 END IF;
 IF (result IS NULL)=(failure_code IS NULL) THEN RAISE EXCEPTION 'VOICE_INVALID'; END IF;
 UPDATE voice_profile_versions SET profile=result,failure=failure_code,billing_settled=coalesce(settled,false),
  status=CASE WHEN failure_code IS NOT NULL THEN 'failed' WHEN voice_corpus_matches(voice_profile_versions) THEN 'draft' ELSE 'stale' END,
  updated_at=clock_timestamp() WHERE id=vid RETURNING * INTO v;
 RETURN CASE WHEN v.selection_mode='selected' THEN jsonb_build_object('status',v.status)
  ELSE voice_version_view(v) END;
END $function$;

CREATE OR REPLACE FUNCTION public.voice_document_label_set(a uuid, vid uuid, did uuid, label_type text, topics jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE v voice_profile_versions; entry jsonb;
BEGIN
 PERFORM library_actor(a);
 IF vid IS NULL OR did IS NULL THEN RAISE EXCEPTION 'VOICE_INVALID'; END IF;
 entry:=jsonb_build_object('documentId',did,'type',label_type,'topics',coalesce(topics,'[]'),'edited',true);
 IF NOT voice_documents_valid(jsonb_build_array(entry)) THEN RAISE EXCEPTION 'VOICE_INVALID'; END IF;
 SELECT * INTO v FROM voice_profile_versions WHERE id=vid AND actor_id=a
  AND selection_mode='legacy' AND status IN ('draft','confirmed','superseded','stale') FOR UPDATE;
 IF v.id IS NULL OR NOT EXISTS (SELECT 1 FROM jsonb_array_elements(coalesce(v.documents,'[]')) e WHERE e->>'documentId'=did::text)
 THEN RAISE EXCEPTION 'VOICE_VERSION_GONE'; END IF;
 UPDATE voice_profile_versions SET documents=(SELECT jsonb_agg(CASE WHEN e->>'documentId'=did::text THEN entry ELSE e END ORDER BY o)
   FROM jsonb_array_elements(v.documents) WITH ORDINALITY x(e,o)), updated_at=clock_timestamp()
  WHERE id=vid;
 RETURN voice_state(a);
END $function$;

CREATE OR REPLACE FUNCTION public.voice_profile_delete(a uuid, vid uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE v voice_profile_versions;
BEGIN
 PERFORM library_actor(a);
 SELECT * INTO v FROM voice_profile_versions WHERE id=vid AND actor_id=a FOR UPDATE;
 IF v.selection_mode='selected' THEN RAISE EXCEPTION 'VOICE_VERSION_GONE'; END IF;
 IF v.status='generating' THEN RAISE EXCEPTION 'VOICE_GENERATION_BUSY'; END IF;
 IF v.id IS NOT NULL THEN PERFORM voice_delete_versions(a,ARRAY[v.id]); END IF;
 UPDATE voice_profiles SET revision=revision+1,updated_at=clock_timestamp() WHERE actor_id=a;
 RETURN voice_state(a);
END $function$;

-- No session means an old personal endpoint, never proof of a free conversation.
CREATE OR REPLACE FUNCTION public.voice_visible(v voice_profile_versions,sid uuid)
RETURNS boolean LANGUAGE plpgsql STABLE SET search_path=public,pg_temp AS $$
DECLARE ctx record;
BEGIN
 IF v.id IS NULL OR v.revoked_at IS NOT NULL THEN RETURN false; END IF;
 IF sid IS NULL THEN RETURN v.selection_mode='legacy'; END IF;
 SELECT * INTO ctx FROM library_turn_scope(v.actor_id,sid);
 IF NOT FOUND THEN RETURN false; END IF;
 IF v.selection_mode='legacy' THEN RETURN ctx.mode IN ('free','legacy'); END IF;
 IF v.origin_business_id IS NULL OR NOT EXISTS(SELECT FROM opc_businesses b WHERE b.actor_id=v.actor_id
   AND b.id=v.origin_business_id AND b.erased_at IS NULL AND b.archived_at IS NULL) THEN RETURN false; END IF;
 IF ctx.mode='free' THEN RETURN ctx.business_id IS NULL OR ctx.business_id=v.origin_business_id; END IF;
 IF ctx.mode NOT IN ('legacy','target','shared') OR ctx.business_id IS DISTINCT FROM v.origin_business_id THEN RETURN false; END IF;
 RETURN v.allow_shared OR (ctx.mode IN ('legacy','target') AND
   coalesce(v.allowed_targets->>ctx.account_id::text=ctx.platform,false));
END $$;

-- On re-read a current pointer must still be enabled. An old signature can never retrieve selected text.
CREATE OR REPLACE FUNCTION public.voice_profile_current(a uuid, sid uuid)
 RETURNS jsonb
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
 SELECT jsonb_build_object('enabled',coalesce(p.enabled,true),'versionId',CASE WHEN p.enabled THEN v.id END,
  'version',CASE WHEN p.enabled THEN v.version END)
  || CASE WHEN p.confirmed_version_id IS NOT NULL AND v.id IS NULL THEN '{"applicable":false}'::jsonb ELSE '{}' END
 FROM (SELECT a AS actor_id) x LEFT JOIN voice_profiles p ON p.actor_id=x.actor_id
  LEFT JOIN voice_profile_versions v ON v.id=p.confirmed_version_id AND v.actor_id=a AND v.status='confirmed' AND voice_visible(v,sid);
$function$;

CREATE OR REPLACE FUNCTION public.voice_profile_current(a uuid)
 RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path=public,pg_temp AS $$
 SELECT voice_profile_current(a,NULL::uuid)
$$;

CREATE OR REPLACE FUNCTION public.voice_profile_read(a uuid, vid uuid, sid uuid)
 RETURNS jsonb
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
 SELECT jsonb_build_object('versionId',id,'version',version,'profile',profile,'stats',stats,'documents',coalesce(documents,'[]'))
 FROM voice_profile_versions v
 WHERE id=vid AND actor_id=a AND status IN ('confirmed','superseded') AND voice_visible(v,sid)
  AND CASE WHEN v.selection_mode='legacy' THEN NOT EXISTS(SELECT FROM voice_profiles p WHERE p.actor_id=a AND NOT p.enabled)
    ELSE EXISTS(SELECT FROM voice_profiles p WHERE p.actor_id=a AND p.enabled AND p.confirmed_version_id=v.id) END;
$function$;

CREATE OR REPLACE FUNCTION public.voice_profile_read(a uuid, vid uuid)
 RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path=public,pg_temp AS $$
 SELECT voice_profile_read(a,vid,NULL::uuid)
$$;

CREATE OR REPLACE FUNCTION public.voice_examples_read(a uuid, vid uuid, ids uuid[], sid uuid)
 RETURNS jsonb
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
 SELECT coalesce(jsonb_agg(jsonb_build_object('documentId',d.id,'filename',d.filename,'text',
   left((SELECT string_agg(s.body,E'\n' ORDER BY s.ordinal) FROM (SELECT body,ordinal FROM library_document_segments
     WHERE document_id=d.id ORDER BY ordinal LIMIT 3) s),2000)) ORDER BY x.ord),'[]')
 FROM voice_profile_versions v
 CROSS JOIN LATERAL unnest(ids[1:3]) WITH ORDINALITY x(id,ord)
 JOIN library_documents d ON d.id=x.id AND d.actor_id=a AND d.kind='document' AND d.status='ready' AND d.deleted_at IS NULL
 WHERE v.id=vid AND v.actor_id=a AND v.status IN ('confirmed','superseded') AND voice_visible(v,sid)
  AND CASE WHEN v.selection_mode='legacy' THEN NOT EXISTS(SELECT FROM voice_profiles p WHERE p.actor_id=a AND NOT p.enabled)
    ELSE EXISTS(SELECT FROM voice_profiles p WHERE p.actor_id=a AND p.enabled AND p.confirmed_version_id=v.id) END
  AND (NOT d.voice_restricted OR (sid IS NOT NULL AND d.purpose='authored' AND EXISTS(
    SELECT FROM library_turn_scope(a,sid) ctx CROSS JOIN LATERAL
     library_readable_documents(a,ctx.mode,ctx.business_id,ctx.account_id,ctx.platform,d.id) rd)))
  AND v.sources @> jsonb_build_array(jsonb_build_object('documentId',d.id,'contentVersion',d.content_version));
$function$;

CREATE OR REPLACE FUNCTION public.voice_examples_read(a uuid, vid uuid, ids uuid[])
 RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path=public,pg_temp AS $$
 SELECT voice_examples_read(a,vid,ids,NULL::uuid)
$$;

CREATE OR REPLACE FUNCTION public.voice_version_view(v voice_profile_versions)
 RETURNS jsonb
 LANGUAGE sql
 STABLE
 SET search_path TO 'public', 'pg_temp'
AS $function$
 SELECT CASE WHEN v.id IS NULL THEN NULL ELSE jsonb_build_object('id',v.id,'version',v.version,'status',v.status,
  'mode',v.selection_mode,'businessId',v.origin_business_id,'shared',v.allow_shared,'targets',v.allowed_targets,
  'profile',v.profile,'stats',v.stats,'documents',coalesce(v.documents,'[]'),'failure',v.failure,'createdAt',v.created_at,'confirmedAt',v.confirmed_at,
  'sources',(SELECT coalesce(jsonb_agg(jsonb_build_object('documentId',d.id,'filename',d.filename) ORDER BY s.ord),'[]')
   FROM jsonb_array_elements(v.sources) WITH ORDINALITY s(item,ord)
   JOIN library_documents d ON d.id=(s.item->>'documentId')::uuid AND d.actor_id=v.actor_id AND d.deleted_at IS NULL
    AND (v.selection_mode='selected' OR NOT d.voice_restricted)))
 END;
$function$;

-- New learning is intentionally stricter than personal retrieval. In particular, a private
-- document has no writing grant, and imported posts stay bound to their original account.
CREATE OR REPLACE FUNCTION public.voice_samples(a uuid,b uuid)
RETURNS TABLE(id uuid, filename text, text_bytes bigint, created_at timestamptz, content_version integer,
 access_revision text, shared boolean, targets jsonb)
LANGUAGE sql STABLE SET search_path=public,pg_temp AS $$
 SELECT d.id,d.filename,d.text_bytes::bigint,d.created_at,d.content_version,s.access_revision::text,
   s.access_mode='shared' AND i.document_id IS NULL,
   coalesce((SELECT jsonb_object_agg(ac.project_id::text,ac.platform)
     FROM opc_accounts ac JOIN artifact_projects ap ON ap.actor_id=a AND ap.id=ac.project_id AND ap.erased_at IS NULL
     WHERE ac.actor_id=a AND ac.business_id=b AND ac.erased_at IS NULL
       AND (s.access_mode='shared' OR s.targets->>ac.project_id::text=ac.platform)
       AND (i.document_id IS NULL OR ac.project_id=c.account_project_id)), '{}')
 FROM library_item_scopes s JOIN library_documents d ON d.actor_id=a AND d.id=s.document_id
 JOIN opc_businesses ob ON ob.actor_id=a AND ob.id=s.business_id AND ob.erased_at IS NULL AND ob.archived_at IS NULL
 LEFT JOIN library_document_imports i ON i.actor_id=a AND i.document_id=d.id
 LEFT JOIN social_connections c ON c.actor_id=a AND c.id=i.connection_id AND c.business_id=b AND c.platform=i.platform
  AND c.role='own' AND c.status='connected' AND c.consent_read
 WHERE s.actor_id=a AND s.business_id=b AND s.access_mode IN ('shared','targets') AND s.direction_id IS NULL
  AND s.archived_at IS NULL AND NOT s.detached AND s.source_version=d.content_version AND s.source_purpose='authored'
  AND d.purpose='authored' AND d.kind='document' AND d.status='ready' AND d.deleted_at IS NULL AND d.voice_restricted
  AND (i.document_id IS NULL OR EXISTS(SELECT FROM opc_accounts origin WHERE origin.actor_id=a AND origin.business_id=b
    AND origin.project_id=c.account_project_id AND origin.platform=c.platform AND origin.erased_at IS NULL))
$$;

-- This overload is private. Preview and begin both rebuild the same canonical selection under lock.
CREATE OR REPLACE FUNCTION public.voice_selection_material(a uuid,sid uuid,b uuid,chosen jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE ctx record; doc record; part record; used integer:=0; n integer; body text; cut boolean;
 skipped jsonb:='[]'; material jsonb:='[]'; src jsonb:='[]'; access_list jsonb:='{}'; common boolean:=true; allowed jsonb;
BEGIN
 PERFORM library_actor(a);
 SELECT * INTO ctx FROM library_turn_scope(a,sid);
 IF NOT FOUND OR ctx.mode<>'free' OR b IS NULL OR (ctx.business_id IS NOT NULL AND ctx.business_id<>b)
  OR jsonb_typeof(chosen) IS DISTINCT FROM 'array' OR octet_length(chosen::text)>8192
  THEN RAISE EXCEPTION 'VOICE_INVALID'; END IF;
 IF jsonb_array_length(chosen) NOT BETWEEN 1 AND 20 OR EXISTS(
  SELECT FROM jsonb_array_elements(chosen) e WHERE CASE WHEN jsonb_typeof(e)='object' THEN
    e - 'documentId' - 'contentVersion' - 'accessRevision'<>'{}' ELSE true END)
  THEN RAISE EXCEPTION 'VOICE_INVALID'; END IF;
 PERFORM 1 FROM library_documents d JOIN library_item_scopes s ON s.actor_id=a AND s.document_id=d.id
  WHERE d.actor_id=a AND s.business_id=b AND d.id::text IN (SELECT e->>'documentId' FROM jsonb_array_elements(chosen) e)
  ORDER BY d.id FOR SHARE OF d,s;
 FOR doc IN SELECT * FROM voice_samples(a,b) x WHERE chosen @> jsonb_build_array(jsonb_build_object(
    'documentId',x.id,'contentVersion',x.content_version,'accessRevision',x.access_revision)) ORDER BY x.id LOOP
  body:=NULL; cut:=false;
  FOR part IN SELECT seg.body AS txt FROM library_document_segments seg WHERE seg.actor_id=a AND seg.document_id=doc.id ORDER BY ordinal LOOP
   n:=octet_length(part.txt)+CASE WHEN body IS NULL THEN 0 ELSE 1 END;
   IF used+n>voice_corpus_limit() THEN cut:=true; EXIT; END IF;
   used:=used+n; body:=concat_ws(E'\n',body,part.txt);
  END LOOP;
  IF body IS NULL THEN
   skipped:=skipped||jsonb_build_object('documentId',doc.id,'filename',doc.filename,'reason',CASE WHEN cut THEN 'limit' ELSE 'empty' END);
   CONTINUE;
  END IF;
  common:=common AND doc.shared;
  IF NOT doc.shared THEN
   IF allowed IS NULL THEN allowed:=doc.targets;
   ELSE SELECT coalesce(jsonb_object_agg(k,val),'{}') INTO allowed FROM jsonb_each_text(allowed) t(k,val)
     WHERE doc.targets->>k=val;
   END IF;
  END IF;
  src:=src||jsonb_build_object('documentId',doc.id,'contentVersion',doc.content_version);
  access_list:=access_list||jsonb_build_object(doc.id::text,doc.access_revision);
  material:=material||jsonb_build_object('documentId',doc.id,'filename',doc.filename,'text',body,'truncated',cut);
 END LOOP;
 IF jsonb_array_length(src)+jsonb_array_length(skipped)<>jsonb_array_length(chosen) OR (NOT common AND allowed='{}')
  THEN RAISE EXCEPTION 'VOICE_STALE'; END IF;
 IF src='[]' THEN RAISE EXCEPTION 'VOICE_NO_CORPUS'; END IF;
 RETURN jsonb_build_object('skipped',skipped,'sources',src,'access',access_list,'shared',common,'targets',coalesce(allowed,'{}'),
  'material',material,'bytes',used,'replaces',(SELECT confirmed_version_id IS NOT NULL FROM voice_profiles WHERE actor_id=a));
END $$;

-- The list shown before learning contains no article bodies.
CREATE OR REPLACE FUNCTION public.voice_selection_preview(a uuid,sid uuid,b uuid,chosen jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE plan jsonb:=voice_selection_material(a,sid,b,chosen);
BEGIN
 RETURN jsonb_set(plan,'{material}',(SELECT jsonb_agg(item-'text' ORDER BY n)
  FROM jsonb_array_elements(plan->'material') WITH ORDINALITY t(item,n)));
END $$;
REVOKE ALL ON FUNCTION public.voice_selection_material(uuid,uuid,uuid,jsonb) FROM PUBLIC,anon,authenticated,service_role;

CREATE OR REPLACE FUNCTION public.voice_generation_begin(a uuid,r uuid,sid uuid,b uuid,chosen jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE plan jsonb; v voice_profile_versions; selection_key bytea;
BEGIN
 PERFORM library_actor(a);
 IF r IS NULL OR jsonb_typeof(chosen) IS DISTINCT FROM 'array' OR octet_length(chosen::text)>8192 THEN
  RAISE EXCEPTION 'VOICE_INVALID'; END IF;
 SELECT sha256(convert_to(jsonb_agg(e ORDER BY e)::text,'UTF8')) INTO selection_key FROM jsonb_array_elements(chosen) e;
 SELECT * INTO v FROM voice_profile_versions WHERE actor_id=a AND request_id=r;
 IF FOUND THEN
  IF v.selection_mode<>'selected' OR v.origin_business_id IS DISTINCT FROM b OR v.selection_hash IS DISTINCT FROM selection_key
    OR NOT voice_visible(v,sid) OR NOT EXISTS(SELECT FROM library_turn_scope(a,sid) WHERE mode='free')
    THEN RAISE EXCEPTION 'VOICE_REQUEST_CONFLICT'; END IF;
  RETURN jsonb_build_object('replayed',true,'version',jsonb_build_object('id',v.id,'version',v.version,'status',v.status));
 END IF;
 PERFORM report_membership_check(a);
 -- Even on first use there may be no committed voice_profiles row for a revocation trigger to lock.
 -- Hold the grant sources through insertion so a concurrent withdrawal sees this generation.
 -- Account changes can lock their source before referencing the actor. Do not wait in reverse order.
 BEGIN
  PERFORM 1 FROM opc_businesses WHERE actor_id=a AND id=b FOR SHARE NOWAIT;
  PERFORM 1 FROM opc_accounts WHERE actor_id=a AND business_id=b AND erased_at IS NULL ORDER BY project_id FOR SHARE NOWAIT;
  PERFORM 1 FROM social_connections c JOIN library_document_imports i ON i.actor_id=a AND i.connection_id=c.id
   WHERE c.actor_id=a AND c.business_id=b AND i.document_id::text IN
    (SELECT e->>'documentId' FROM jsonb_array_elements(chosen) e) ORDER BY c.id FOR SHARE OF c NOWAIT;
 EXCEPTION WHEN lock_not_available THEN
  RAISE EXCEPTION 'VOICE_GRANT_BUSY';
 END;
 plan:=voice_selection_material(a,sid,b,chosen);
 IF EXISTS(SELECT FROM voice_profile_versions WHERE actor_id=a AND status='generating') THEN
  RAISE EXCEPTION 'VOICE_GENERATION_BUSY'; END IF;
 INSERT INTO voice_profiles(actor_id) VALUES(a) ON CONFLICT DO NOTHING;
 INSERT INTO voice_profile_versions(actor_id,request_id,version,status,selection_mode,origin_business_id,
  selection_hash,sample_access,allow_shared,allowed_targets,sources,corpus)
 VALUES(a,r,coalesce((SELECT max(version) FROM voice_profile_versions WHERE actor_id=a),0)+1,'generating','selected',
  b,selection_key,plan->'access',(plan->>'shared')::boolean,plan->'targets',plan->'sources',plan->'sources') RETURNING * INTO v;
 RETURN jsonb_build_object('replayed',false,'version',voice_version_view(v),'material',plan->'material');
END $$;
CREATE OR REPLACE FUNCTION public.voice_state(a uuid,sid uuid)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE p voice_profiles; c voice_profile_versions; l voice_profile_versions; ctx record; personal boolean:=false; docs jsonb:='[]';
BEGIN
 PERFORM library_actor(a);
 SELECT * INTO p FROM voice_profiles WHERE actor_id=a;
 SELECT * INTO c FROM voice_profile_versions v WHERE v.actor_id=a AND v.id=p.confirmed_version_id AND voice_visible(v,sid);
 SELECT * INTO l FROM voice_profile_versions v WHERE v.actor_id=a AND v.status IN ('generating','draft','stale','failed')
  AND (c.id IS NULL OR v.version>c.version) AND voice_visible(v,sid) ORDER BY v.version DESC LIMIT 1;
 IF l.status='draft' AND NOT voice_corpus_matches(l) THEN l.status:='stale'; END IF;
 IF sid IS NULL THEN
  SELECT jsonb_agg(jsonb_build_object('id',d.id,'filename',d.filename,'textBytes',d.text_bytes,
    'contentVersion',d.content_version,'createdAt',d.created_at,
    'preferred',d.id=ANY(coalesce(p.preferred_document_ids,'{}'))) ORDER BY d.created_at DESC,d.id) INTO docs
   FROM library_documents d WHERE d.actor_id=a AND d.kind='document' AND d.purpose='authored'
    AND d.status='ready' AND d.deleted_at IS NULL AND NOT d.voice_restricted;
 ELSE
  SELECT * INTO ctx FROM library_turn_scope(a,sid);
  IF FOUND AND ctx.mode='free' THEN
   personal:=ctx.business_id IS NULL;
   SELECT jsonb_agg(jsonb_build_object('id',d.id,'filename',d.filename,'textBytes',d.text_bytes,
    'contentVersion',d.content_version,'createdAt',d.created_at,'businessId',b.id,'accessRevision',d.access_revision,
    'shared',d.shared,'targets',d.targets) ORDER BY d.created_at DESC,d.id) INTO docs
   FROM opc_businesses b CROSS JOIN LATERAL voice_samples(a,b.id) d
    WHERE b.actor_id=a AND (ctx.business_id IS NULL OR ctx.business_id=b.id) AND (d.shared OR d.targets<>'{}');
  END IF;
 END IF;
 RETURN jsonb_build_object('enabled',coalesce(p.enabled,true),'revision',coalesce(p.revision,1),
  'confirmed',voice_version_view(c),'latest',voice_version_view(l),'needsUpdate',c.id IS NOT NULL AND NOT voice_corpus_matches(c),
  'documents',coalesce(docs,'[]')) || CASE WHEN sid IS NULL THEN '{}'::jsonb ELSE jsonb_build_object(
    'archived',CASE WHEN personal THEN
     (SELECT coalesce(jsonb_agg(jsonb_build_object('id',v.id,'version',v.version) ORDER BY v.version DESC),'[]')
      FROM voice_profile_versions v JOIN opc_businesses b ON b.actor_id=a AND b.id=v.origin_business_id
      WHERE v.actor_id=a AND v.selection_mode='selected' AND v.revoked_at IS NULL
        AND b.archived_at IS NOT NULL AND b.erased_at IS NULL AND v.status<>'generating') ELSE '[]'::jsonb END,
    'revoked',CASE WHEN personal THEN
     (SELECT coalesce(jsonb_agg(jsonb_build_object('id',v.id,'version',v.version) ORDER BY v.version DESC),'[]')
      FROM voice_profile_versions v WHERE v.actor_id=a AND v.revoked_at IS NOT NULL) ELSE '[]'::jsonb END,
    'history',(SELECT coalesce(jsonb_agg(voice_version_view(h) ORDER BY h.version DESC),'[]') FROM
     (SELECT v.* FROM voice_profile_versions v WHERE v.actor_id=a AND v.status='superseded'
      AND voice_visible(v,sid) ORDER BY v.version DESC LIMIT 20) h)) END;
END $$;
CREATE OR REPLACE FUNCTION public.voice_state(a uuid)
RETURNS jsonb LANGUAGE sql SECURITY DEFINER SET search_path=public,pg_temp AS $$
 SELECT voice_state(a,NULL::uuid)
$$;

CREATE OR REPLACE FUNCTION public.voice_result_valid(result jsonb)
RETURNS boolean LANGUAGE plpgsql IMMUTABLE SET search_path=public,pg_temp AS $$
DECLARE k text; field jsonb;
BEGIN
 IF jsonb_typeof(result) IS DISTINCT FROM 'object' OR octet_length(result::text)>16384 THEN RETURN false; END IF;
 IF (SELECT count(*) FROM jsonb_object_keys(result))<>8 THEN RETURN false; END IF;
 FOREACH k IN ARRAY ARRAY['tone','sentenceLength','openings','stance','platforms'] LOOP
  IF jsonb_typeof(result->k) IS DISTINCT FROM 'string' OR length(result->>k)>300 THEN RETURN false; END IF;
 END LOOP;
 FOREACH k IN ARRAY ARRAY['phrases','avoid','samples'] LOOP
  field:=result->k;
  IF jsonb_typeof(field) IS DISTINCT FROM 'array' THEN RETURN false; END IF;
  IF jsonb_array_length(field)>12 OR (k='samples' AND jsonb_array_length(field) NOT BETWEEN 2 AND 3)
    OR EXISTS(SELECT FROM jsonb_array_elements(field) e WHERE jsonb_typeof(e)<>'string'
      OR length(trim(e#>>'{}')) NOT BETWEEN 1 AND (CASE WHEN k='samples' THEN 400 ELSE 80 END))
   THEN RETURN false; END IF;
 END LOOP;
 RETURN true;
END $$;
CREATE OR REPLACE FUNCTION public.voice_profile_confirm(a uuid, vid uuid, expected_revision integer, result jsonb, sid uuid, restore boolean)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE p voice_profiles; v voice_profile_versions; old uuid;
BEGIN
 PERFORM library_actor(a);
 IF result IS NULL OR jsonb_typeof(result)<>'object' THEN RAISE EXCEPTION 'VOICE_INVALID'; END IF;
 INSERT INTO voice_profiles(actor_id) VALUES(a) ON CONFLICT(actor_id) DO NOTHING;
 SELECT * INTO p FROM voice_profiles WHERE actor_id=a FOR UPDATE;
 IF p.revision IS DISTINCT FROM expected_revision THEN RAISE EXCEPTION 'VOICE_REVISION_CONFLICT'; END IF;
 SELECT * INTO v FROM voice_profile_versions WHERE id=vid AND actor_id=a FOR UPDATE;
 IF NOT voice_visible(v,sid) THEN RAISE EXCEPTION 'VOICE_VERSION_GONE'; END IF;
 IF sid IS NULL AND EXISTS(SELECT FROM voice_profile_versions current_v WHERE current_v.actor_id=a
  AND current_v.id=p.confirmed_version_id AND current_v.selection_mode='selected') THEN RAISE EXCEPTION 'VOICE_SELECTED_ACTIVE'; END IF;
 IF restore AND (v.status<>'superseded' OR v.profile IS DISTINCT FROM result) THEN RAISE EXCEPTION 'VOICE_NOT_CONFIRMABLE'; END IF;
 IF v.selection_mode='selected' THEN
  IF NOT voice_result_valid(result) OR NOT voice_result_valid(v.profile) THEN RAISE EXCEPTION 'VOICE_INVALID'; END IF;
  IF EXISTS(SELECT FROM voice_profile_versions x WHERE x.actor_id=a AND (x.status='generating'
    OR (x.status='draft' AND x.version>v.version AND voice_corpus_matches(x))))
    THEN RAISE EXCEPTION 'VOICE_PENDING_RESULT'; END IF;
  IF NOT voice_corpus_matches(v) OR EXISTS(
   SELECT FROM jsonb_each_text(v.sample_access) m(k,rev) LEFT JOIN voice_samples(a,v.origin_business_id) s ON s.id::text=m.k
   WHERE s.id IS NULL OR (v.status='draft' AND s.access_revision IS DISTINCT FROM m.rev) OR (v.allow_shared AND NOT s.shared)
     OR (NOT s.shared AND NOT s.targets @> v.allowed_targets))
   THEN RAISE EXCEPTION 'VOICE_STALE'; END IF;
 END IF;
 -- Checked again when it takes effect (LIBRARY-VOICE "保存和生效前比对"): a draft whose corpus changed is stale.
 IF v.status='stale' OR (v.status='draft' AND NOT voice_corpus_matches(v)) THEN
  RAISE EXCEPTION 'VOICE_STALE'; END IF;
 old:=p.confirmed_version_id;
 IF v.status='draft' THEN
  UPDATE voice_profile_versions SET profile=result,status='confirmed',confirmed_at=clock_timestamp(),
   updated_at=clock_timestamp() WHERE id=vid RETURNING * INTO v;
 ELSIF (v.status='confirmed' AND v.id=old) OR (restore AND v.status='superseded') THEN
  -- VOICE pending result
  IF (restore OR v.profile IS DISTINCT FROM result) AND EXISTS(SELECT 1 FROM voice_profile_versions
   WHERE actor_id=a AND status IN ('generating','draft') AND version>v.version) THEN
   RAISE EXCEPTION 'VOICE_PENDING_RESULT'; END IF;
  IF NOT restore AND v.profile=result THEN RETURN voice_state(a,sid); END IF;
  -- An edit of the confirmed profile is a new version of the same reading: its stats and document labels go with it (0543).
  INSERT INTO voice_profile_versions(actor_id,request_id,version,status,profile,sources,corpus,billing_settled,confirmed_at,
   stats,documents,selection_mode,origin_business_id,sample_access,allow_shared,allowed_targets)
  VALUES(a,gen_random_uuid(),(SELECT max(version) FROM voice_profile_versions WHERE actor_id=a)+1,'confirmed',result,
   v.sources,v.corpus,true,clock_timestamp(),v.stats,v.documents,v.selection_mode,v.origin_business_id,v.sample_access,v.allow_shared,v.allowed_targets) RETURNING * INTO v;
 ELSE RAISE EXCEPTION 'VOICE_NOT_CONFIRMABLE'; END IF;
 UPDATE voice_profile_versions SET status='superseded',updated_at=clock_timestamp()
  WHERE id=old AND id<>v.id AND status='confirmed';
 UPDATE voice_profiles SET confirmed_version_id=v.id,revision=revision+1,updated_at=clock_timestamp() WHERE actor_id=a;
 RETURN voice_state(a,sid);
END $function$;

CREATE OR REPLACE FUNCTION public.voice_profile_confirm(a uuid,vid uuid,expected_revision integer,result jsonb)
RETURNS jsonb LANGUAGE sql SECURITY DEFINER SET search_path=public,pg_temp AS $$
 SELECT voice_profile_confirm(a,vid,expected_revision,result,NULL::uuid,false)
$$;

CREATE OR REPLACE FUNCTION public.voice_profile_delete(a uuid,vid uuid,sid uuid,expected_revision integer)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE v voice_profile_versions;
BEGIN
 PERFORM library_actor(a);
 IF NOT EXISTS(SELECT FROM voice_profiles WHERE actor_id=a AND revision=expected_revision FOR UPDATE)
  THEN RAISE EXCEPTION 'VOICE_REVISION_CONFLICT'; END IF;
 SELECT * INTO v FROM voice_profile_versions WHERE actor_id=a AND id=vid FOR UPDATE;
 IF NOT voice_visible(v,sid) AND NOT (v.id IS NOT NULL AND v.selection_mode='selected'
   AND (v.revoked_at IS NOT NULL OR EXISTS(SELECT FROM opc_businesses b WHERE b.actor_id=a
     AND b.id=v.origin_business_id AND b.archived_at IS NOT NULL AND b.erased_at IS NULL))
   AND EXISTS(
   SELECT FROM library_turn_scope(a,sid) ctx WHERE ctx.mode='free' AND ctx.business_id IS NULL))
   THEN RAISE EXCEPTION 'VOICE_VERSION_GONE'; END IF;
 IF v.status='generating' THEN RAISE EXCEPTION 'VOICE_GENERATION_BUSY'; END IF;
 PERFORM voice_delete_versions(a,ARRAY[vid]);
 UPDATE voice_profiles SET revision=revision+1,updated_at=clock_timestamp() WHERE actor_id=a;
 RETURN voice_state(a,sid);
END $$;

REVOKE ALL ON FUNCTION public.voice_scope_change(),public.voice_sample_change(),public.voice_revoke_samples(uuid,uuid[]),
 public.voice_connection_change(),public.voice_corpus_matches(voice_profile_versions),public.voice_visible(voice_profile_versions,uuid),
 public.voice_samples(uuid,uuid),public.voice_result_valid(jsonb),public.voice_selection_preview(uuid,uuid,uuid,jsonb),
 public.voice_generation_begin(uuid,uuid,uuid,uuid,jsonb),public.voice_state(uuid,uuid),
 public.voice_profile_confirm(uuid,uuid,integer,jsonb,uuid,boolean),public.voice_profile_delete(uuid,uuid,uuid,integer),
 public.voice_profile_current(uuid,uuid),public.voice_profile_read(uuid,uuid,uuid),public.voice_examples_read(uuid,uuid,uuid[],uuid)
 FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.voice_profile_current(uuid,uuid),public.voice_profile_read(uuid,uuid,uuid),
 public.voice_examples_read(uuid,uuid,uuid[],uuid) TO service_role;
-- A target account that disappears or leaves the brand is not a transferable grant.
CREATE OR REPLACE FUNCTION public.voice_target_change()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
BEGIN
 -- Resolve dependencies only after a concurrent edit (including its new version) has committed.
 PERFORM 1 FROM voice_profiles WHERE actor_id=OLD.actor_id FOR UPDATE;
 UPDATE voice_profile_versions v SET allowed_targets=v.allowed_targets-OLD.project_id::text
 WHERE v.actor_id=OLD.actor_id AND v.selection_mode='selected' AND NOT v.allow_shared
   AND v.revoked_at IS NULL AND v.allowed_targets ? OLD.project_id::text;
 PERFORM voice_revoke_samples(OLD.actor_id,ARRAY(
  SELECT v.id FROM voice_profile_versions v WHERE v.actor_id=OLD.actor_id AND v.selection_mode='selected'
   AND v.revoked_at IS NULL AND NOT v.allow_shared AND v.allowed_targets='{}'));
 RETURN NULL;
END $$;
CREATE OR REPLACE TRIGGER voice_target_change AFTER UPDATE ON public.opc_accounts FOR EACH ROW
 WHEN (OLD.business_id IS DISTINCT FROM NEW.business_id
  OR OLD.project_id IS DISTINCT FROM NEW.project_id
  OR OLD.platform IS DISTINCT FROM NEW.platform
  OR OLD.erased_at IS DISTINCT FROM NEW.erased_at)
 EXECUTE FUNCTION public.voice_target_change();
CREATE OR REPLACE TRIGGER voice_target_deleted AFTER DELETE ON public.opc_accounts FOR EACH ROW
 EXECUTE FUNCTION public.voice_target_change();
REVOKE ALL ON FUNCTION public.voice_target_change() FROM PUBLIC,anon,authenticated,service_role;

-- Only an already answered, consented own-post read. No fetch, refresh, or billing.
CREATE OR REPLACE FUNCTION public.voice_import_read(a uuid,cid uuid,routes jsonb)
RETURNS social_billed_reads LANGUAGE sql STABLE SECURITY DEFINER SET search_path=public,pg_temp AS $$
 SELECT r.* FROM social_connections c JOIN social_billed_reads r ON r.connection_id=c.id AND r.actor_id=a AND r.state='answered'
  AND r.result->>'route'=routes->>c.platform AND jsonb_typeof(r.result->'items')='array'
 WHERE c.id=cid AND c.actor_id=a AND c.role='own' AND c.status='connected' AND c.consent_read AND c.source='tikhub'
 ORDER BY r.updated_at DESC,r.id LIMIT 1
$$;

-- Confirm the exact cached read shown, not a later post list. G4a must bind the resulting
-- documents before they can participate in selected learning. They never enter legacy learning.
CREATE OR REPLACE FUNCTION public.voice_import_selected(a uuid,sid uuid,cid uuid,routes jsonb,read_id uuid,ids text[])
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE ctx record; cached social_billed_reads; answer jsonb; old_docs uuid[];
BEGIN
 PERFORM library_actor(a);
 PERFORM report_membership_check(a);
 SELECT * INTO ctx FROM library_turn_scope(a,sid);
 IF NOT FOUND OR ctx.mode<>'free' OR ctx.account_id IS NULL OR ids IS NULL OR cardinality(ids) NOT BETWEEN 1 AND 30
  OR array_ndims(ids)<>1 OR octet_length(ids::text)>32768 OR (SELECT count(DISTINCT k) FROM unnest(ids) k)<>cardinality(ids)
  THEN RAISE EXCEPTION 'VOICE_INVALID'; END IF;
 PERFORM 1 FROM social_connections c WHERE c.actor_id=a AND c.id=cid AND c.business_id=ctx.business_id
  AND c.account_project_id=ctx.account_id AND c.platform=ctx.platform FOR SHARE;
 IF NOT FOUND THEN RAISE EXCEPTION 'VOICE_IMPORT_NOTHING'; END IF;
 cached:=voice_import_read(a,cid,routes);
 IF cached.id IS NULL OR cached.id IS DISTINCT FROM read_id OR EXISTS(
   SELECT FROM unnest(ids) k WHERE (SELECT count(*) FROM voice_import_post_items(cached) p WHERE p.post_id=k)<>1)
  THEN RAISE EXCEPTION 'VOICE_IMPORT_NOTHING'; END IF;
 SELECT ARRAY(SELECT i.document_id FROM library_document_imports i WHERE i.actor_id=a AND i.connection_id=cid
    AND i.platform_post_id=ANY(ids)) INTO old_docs;
 answer:=library_import_posts(a,cid,routes,ids);
 IF (voice_import_read(a,cid,routes)).id IS DISTINCT FROM read_id THEN RAISE EXCEPTION 'VOICE_STALE'; END IF;
 UPDATE library_documents d SET voice_restricted=true FROM library_document_imports i WHERE i.actor_id=a AND i.connection_id=cid
  AND i.platform_post_id=ANY(ids) AND d.id=i.document_id AND d.actor_id=a AND NOT (d.id=ANY(old_docs));
 RETURN answer;
END $$;
REVOKE ALL ON FUNCTION public.voice_import_selected(uuid,uuid,uuid,jsonb,uuid,text[]) FROM PUBLIC,anon,authenticated,service_role;
-- Erasure cannot leave a reusable brand or target reference. Ordinary archiving only hides it.
CREATE OR REPLACE FUNCTION public.voice_business_erased()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
BEGIN
 -- Resolve dependencies only after a concurrent edit (including its new version) has committed.
 PERFORM 1 FROM voice_profiles WHERE actor_id=OLD.actor_id FOR UPDATE;
 PERFORM voice_revoke_samples(OLD.actor_id,ARRAY(SELECT id FROM voice_profile_versions
  WHERE actor_id=OLD.actor_id AND origin_business_id=OLD.id AND revoked_at IS NULL));
 UPDATE voice_profile_versions SET origin_business_id=NULL,allowed_targets='{}',allow_shared=false
  WHERE actor_id=OLD.actor_id AND origin_business_id=OLD.id AND revoked_at IS NOT NULL;
 RETURN NULL;
END $$;
CREATE OR REPLACE TRIGGER voice_business_erased AFTER UPDATE OF erased_at ON public.opc_businesses FOR EACH ROW
 WHEN (NEW.erased_at IS NOT NULL AND OLD.erased_at IS NULL) EXECUTE FUNCTION public.voice_business_erased();
CREATE OR REPLACE TRIGGER voice_business_deleted AFTER DELETE ON public.opc_businesses FOR EACH ROW
 EXECUTE FUNCTION public.voice_business_erased();
REVOKE ALL ON FUNCTION public.voice_business_erased() FROM PUBLIC,anon,authenticated,service_role;
COMMIT;
