-- Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved.
-- G4a: additive, no backfill and no scope writer. Apply before the admission client.
-- Repeatable: same table/index, replace functions and reset grants. Existing unbound refs still work.
-- Recovery: keep the read fence; only with zero scopes may the previous definitions be restored.
-- Never drop the scopes of live documents: absent rows are legacy access, detached rows are not.
BEGIN;
SET LOCAL lock_timeout = '5s';

CREATE OR REPLACE FUNCTION public.library_scope_metadata_valid(tags text[], targets jsonb)
RETURNS boolean LANGUAGE sql IMMUTABLE STRICT SET search_path = public, pg_temp AS $$
 SELECT cardinality(tags) <= 32 AND coalesce(array_ndims(tags),1)=1
   AND NOT EXISTS (SELECT FROM unnest(tags) t WHERE t IS NULL OR char_length(t) NOT BETWEEN 1 AND 48
     OR t ~ '^[[:space:]]|[[:space:]]$' OR t <> normalize(t))
   AND (SELECT count(DISTINCT lower(t)) FROM unnest(tags) t) = cardinality(tags)
   AND CASE WHEN jsonb_typeof(targets)='object' THEN
     (SELECT count(*) <= 100 AND count(*) FILTER (WHERE
       k ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
       AND jsonb_typeof(targets->k)='string' AND v ~ '^[a-z0-9_-]{1,32}$') = count(*) FROM jsonb_each_text(targets) t(k,v))
     ELSE false END
$$;
REVOKE ALL ON FUNCTION public.library_scope_metadata_valid(text[],jsonb) FROM PUBLIC,anon,authenticated,service_role;

-- Only documents until each other source's authorization and erasure are connected.
CREATE TABLE IF NOT EXISTS public.library_item_scopes (
 actor_id uuid NOT NULL,
 source_kind text NOT NULL CHECK (source_kind='document'),
 source_id uuid NOT NULL,
 document_id uuid,
 business_id uuid,
 detached boolean NOT NULL DEFAULT false,
 source_version integer NOT NULL CHECK (source_version>0),
 source_purpose text NOT NULL CHECK (source_purpose IN ('authored','reference')),
 revision bigint NOT NULL DEFAULT 1 CHECK (revision>0),
 access_revision bigint NOT NULL DEFAULT 1 CHECK (access_revision BETWEEN 1 AND revision),
 access_mode text NOT NULL DEFAULT 'private' CHECK (access_mode IN ('private','targets','shared')),
 -- Maps account project IDs to their exact platform. A map with no keys never implies sharing.
 targets jsonb NOT NULL DEFAULT '{}',
 direction_id uuid,
 direction_version_id uuid,
 favorite boolean NOT NULL DEFAULT false,
 archived_at timestamptz,
 tags text[] NOT NULL DEFAULT '{}',
 updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 PRIMARY KEY (actor_id,source_kind,source_id),
 FOREIGN KEY (document_id,actor_id) REFERENCES public.library_documents(id,actor_id) ON DELETE CASCADE,
 FOREIGN KEY (actor_id,business_id) REFERENCES public.opc_businesses(actor_id,id),
 CHECK (document_id IS NOT NULL AND document_id=source_id),
 CHECK ((direction_id IS NULL)=(direction_version_id IS NULL)),
 CHECK ((access_mode='targets')=(targets<>'{}'::jsonb)),
 CHECK (public.library_scope_metadata_valid(tags,targets)),
 CHECK (detached=(business_id IS NULL)),
 CHECK (NOT detached OR (access_mode='private' AND direction_id IS NULL AND NOT favorite AND cardinality(tags)=0))
);
CREATE INDEX IF NOT EXISTS library_scope_page ON public.library_item_scopes
 (actor_id,business_id,archived_at,favorite DESC,updated_at DESC,source_id DESC);
ALTER TABLE public.library_item_scopes ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.library_item_scopes FROM PUBLIC,anon,authenticated,service_role;

-- Resolve only from persisted relations. An empty new conversation need not have its first message yet.
CREATE OR REPLACE FUNCTION public.library_turn_scope(p_actor_id uuid,p_session_id uuid)
RETURNS TABLE (mode text,business_id uuid,account_id uuid,platform text)
LANGUAGE plpgsql STABLE SET search_path=public,pg_temp AS $$
DECLARE s runtime_sessions; v_account_project uuid;
BEGIN
 SELECT rs.* INTO s FROM runtime_sessions rs
 WHERE rs.actor_id=p_actor_id AND rs.id=p_session_id AND rs.erased_at IS NULL AND rs.content_deleted_at IS NULL
   -- turn_open validates the profile before any model call. Recheck erasure here on each read.
   AND NOT EXISTS (SELECT FROM account_erasure_requests e WHERE e.profile_id=p_actor_id);
 IF NOT FOUND THEN RETURN; END IF;
 IF s.start_payload ? 'scope' AND (s.start_payload->'scope'->>'kind' IS DISTINCT FROM s.scope->>'kind'
   OR NOT (s.scope @> (s.start_payload->'scope'))) THEN RETURN; END IF;
 IF s.scope->>'kind'='positioning_draft' THEN
  IF s.scope - 'draftId' <> '{"kind":"positioning_draft"}'
    OR NOT EXISTS (SELECT FROM bill2_drafts d WHERE d.actor_id=p_actor_id AND d.id::text=s.scope->>'draftId' AND NOT d.revoked)
    OR EXISTS (SELECT FROM opc_drafts d WHERE d.actor_id=p_actor_id AND d.session_id=p_session_id)
    OR EXISTS (SELECT FROM opc_topic_workspaces t WHERE t.actor_id=p_actor_id AND t.session_id=p_session_id)
    OR (s.start_payload ? 'chatAccount' AND s.start_payload->>'chatAccount' IS DISTINCT FROM s.chat_account_id::text)
    THEN RETURN; END IF;
  mode:='free';
  v_account_project:=s.chat_account_id;
  IF v_account_project IS NULL THEN RETURN NEXT; RETURN; END IF;
 ELSIF s.scope->>'kind'='work_item' THEN
  -- G-2's source/target relation is not installed yet. Resolve only the existing OPC work binding.
  IF s.start_payload ? 'chatAccount' OR s.scope - 'projectId' - 'workItemId' <> '{"kind":"work_item"}' THEN RETURN; END IF;
  SELECT i.account_project_id INTO v_account_project
   FROM artifact_projects w JOIN opc_items i ON i.work_item_id=w.id AND i.account_project_id=w.source_project_id
   JOIN artifact_versions v ON v.id=i.source_version_id AND v.erased_at IS NULL
   JOIN artifact_projects src ON src.id=v.project_id AND src.actor_id=p_actor_id AND src.erased_at IS NULL
   WHERE w.actor_id=p_actor_id AND w.id::text=s.scope->>'workItemId' AND w.erased_at IS NULL
     AND i.account_project_id::text=s.scope->>'projectId'
     AND NOT EXISTS (SELECT FROM opc_work_ui ui WHERE ui.actor_id=p_actor_id AND ui.work_item_id=w.id AND ui.deleted)
     AND NOT EXISTS (SELECT FROM opc_drafts d JOIN bill2_drafts bd ON bd.id=d.draft_id AND bd.actor_id=p_actor_id
       WHERE d.actor_id=p_actor_id AND d.project_id=src.id AND bd.revoked);
  IF NOT FOUND OR (s.chat_account_id IS NOT NULL AND s.chat_account_id<>v_account_project) THEN RETURN; END IF;
  mode:='legacy';
 ELSE RETURN;
 END IF;
 SELECT b.id,ac.project_id,ac.platform INTO business_id,account_id,platform
 FROM opc_accounts ac JOIN opc_businesses b ON b.id=ac.business_id AND b.actor_id=p_actor_id
 JOIN artifact_projects ap ON ap.id=ac.project_id AND ap.actor_id=p_actor_id
 WHERE ac.actor_id=p_actor_id AND ac.project_id=v_account_project AND ac.erased_at IS NULL
   AND b.archived_at IS NULL AND b.erased_at IS NULL AND ap.erased_at IS NULL;
 IF FOUND THEN RETURN NEXT; END IF;
END $$;
REVOKE ALL ON FUNCTION public.library_turn_scope(uuid,uuid) FROM PUBLIC,anon,authenticated,service_role;

-- Internal only. G-2 will supply verified target/shared context, never a mode from an RPC caller.
-- Direction-scoped production use stays closed until F-1 can verify the current direction and final version.
CREATE OR REPLACE FUNCTION public.library_readable_documents(p_actor_id uuid,p_mode text,p_business_id uuid,
 p_account_id uuid,p_platform text,p_document_id uuid DEFAULT NULL)
RETURNS TABLE (id uuid,content_version integer,filename text,access_revision text)
LANGUAGE sql STABLE SET search_path=public,pg_temp AS $$
 SELECT d.id,d.content_version,d.filename,x.access_revision::text
 FROM library_documents d
 LEFT JOIN (SELECT * FROM library_item_scopes WHERE actor_id=p_actor_id) x ON x.source_kind='document' AND x.source_id=d.id
 LEFT JOIN (SELECT * FROM opc_businesses WHERE actor_id=p_actor_id) b ON b.id=x.business_id
 LEFT JOIN (SELECT * FROM library_document_imports WHERE actor_id=p_actor_id) imp ON imp.document_id=d.id
 WHERE d.actor_id=p_actor_id AND d.kind='document' AND d.status='ready' AND d.deleted_at IS NULL
   AND (p_document_id IS NULL OR d.id=p_document_id)
   -- An unclaimed import is an independent document, including after disconnect.
   -- Still exclude a known different brand from a branded free conversation.
   AND (imp.document_id IS NULL OR CASE WHEN x.source_id IS NULL THEN
     NOT EXISTS (SELECT FROM social_connections origin WHERE origin.actor_id=p_actor_id AND origin.id=imp.connection_id
       AND p_mode='free' AND origin.business_id<>p_business_id)
   ELSE EXISTS (
     SELECT FROM social_connections c JOIN opc_accounts a ON a.project_id=c.account_project_id AND a.actor_id=p_actor_id
     JOIN opc_businesses ib ON ib.id=a.business_id AND ib.actor_id=p_actor_id
     WHERE c.actor_id=p_actor_id AND c.id=imp.connection_id AND c.platform=imp.platform AND a.platform=c.platform
       AND c.business_id=ib.id AND c.role='own' AND c.status='connected' AND c.consent_read
       AND ib.archived_at IS NULL AND ib.erased_at IS NULL AND a.erased_at IS NULL
       AND x.business_id=ib.id
       AND (p_business_id IS NULL OR p_business_id=ib.id)
       AND (p_mode='free' OR (p_mode IN ('legacy','target') AND a.project_id=p_account_id AND a.platform=p_platform))) END)
   AND (CASE
     WHEN x.source_id IS NULL THEN p_mode IN ('free','legacy')
     WHEN x.archived_at IS NOT NULL OR x.source_version<>d.content_version OR x.source_purpose IS DISTINCT FROM d.purpose THEN false
     WHEN x.detached THEN p_mode='free' AND p_business_id IS NULL
     WHEN b.id IS NULL OR b.archived_at IS NOT NULL OR b.erased_at IS NOT NULL THEN false
     WHEN p_mode='free' THEN p_business_id IS NULL OR x.business_id=p_business_id
     WHEN x.business_id IS DISTINCT FROM p_business_id OR x.direction_id IS NOT NULL THEN false
     WHEN p_mode='shared' THEN x.access_mode='shared'
     WHEN p_mode IN ('legacy','target') THEN
       (x.access_mode='shared' OR (x.access_mode='targets' AND x.targets->>p_account_id::text=p_platform))
       AND EXISTS (SELECT FROM opc_accounts a JOIN artifact_projects ap ON ap.id=a.project_id AND ap.actor_id=p_actor_id
         WHERE a.actor_id=p_actor_id AND a.project_id=p_account_id AND a.business_id=p_business_id AND a.platform=p_platform
           AND a.erased_at IS NULL AND ap.erased_at IS NULL)
     ELSE false END)
$$;
REVOKE ALL ON FUNCTION public.library_readable_documents(uuid,text,uuid,uuid,text,uuid) FROM PUBLIC,anon,authenticated,service_role;
-- Original library RPC keeps its signature and service-only grants.
CREATE OR REPLACE FUNCTION public.library_turn_read(p_actor_id uuid, p_session_id uuid, p_query text, p_refs jsonb DEFAULT '[]'::jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE ctx record; grant_rev text;
  q text := btrim(coalesce(p_query, '')); m text[]; ref jsonb; d library_documents; seg library_document_segments;
  terms text[]; pats text[]; body_pats text[]; result jsonb; page integer; total integer; cap integer;
BEGIN
 IF p_actor_id IS NULL OR p_session_id IS NULL OR octet_length(q) > 400 OR jsonb_typeof(coalesce(p_refs, '[]'::jsonb)) <> 'array'
   OR jsonb_array_length(coalesce(p_refs, '[]'::jsonb)) > 30 THEN
  RAISE EXCEPTION 'LIBRARY_TURN_READ_INVALID' USING ERRCODE='22023';
 END IF;
 SELECT * INTO ctx FROM library_turn_scope(p_actor_id,p_session_id);
 IF NOT FOUND THEN
  RETURN jsonb_build_object('kind','unavailable','reason','source_deleted');
 END IF;
 -- Server preflight, before a turn opens. Resolve all attachments or refuse the entire set.
 IF q='admission' THEN
  IF p_refs IS NULL OR jsonb_array_length(p_refs)>8 THEN RETURN jsonb_build_object('kind','unavailable'); END IF;
  IF p_refs='[]'::jsonb THEN
   RETURN jsonb_build_object('kind','library_admission','revisions','[]'::jsonb);
  END IF;
  SELECT jsonb_agg(coalesce(to_jsonb(a.access_revision),'null'::jsonb) ORDER BY f.pos) INTO result
   FROM jsonb_array_elements(p_refs) WITH ORDINALITY f(item,pos)
   JOIN library_readable_documents(p_actor_id,ctx.mode,ctx.business_id,ctx.account_id,ctx.platform) a ON a.id::text=f.item->>'documentId' AND a.content_version::text=f.item->>'version';
  IF coalesce(jsonb_array_length(result),0)<>jsonb_array_length(p_refs) THEN
   RETURN jsonb_build_object('kind','unavailable');
  END IF;
  RETURN jsonb_build_object('kind','library_admission','revisions',coalesce(result,'[]'::jsonb));
 END IF;

 IF q = '' OR q = 'library' THEN
  RETURN jsonb_build_object('kind', 'library_index', 'documents', coalesce((SELECT jsonb_agg(jsonb_build_object('documentId', x.id,
      'version', x.content_version, 'accessRevision',x.access_revision, 'title', left(coalesce(x.filename, ''), 160)) ORDER BY x.filename, x.id)
    FROM (SELECT * FROM library_readable_documents(p_actor_id,ctx.mode,ctx.business_id,ctx.account_id,ctx.platform) ORDER BY filename, id LIMIT 10) x), '[]'::jsonb),
   'hint', 'Up to 10 documents are listed. Use search:<words> to find any other document.');
 END IF;

 IF q LIKE 'search:%' THEN
  SELECT coalesce(array_agg(DISTINCT w), '{}') INTO terms FROM (
   SELECT btrim(x) w FROM unnest(regexp_split_to_array(substr(q, 8), '[\s,，、;；]+')) x) t WHERE w <> '';
  IF cardinality(terms) NOT BETWEEN 1 AND 5 OR EXISTS (SELECT 1 FROM unnest(terms) w WHERE char_length(w) NOT BETWEEN 1 AND 40) THEN
   RETURN jsonb_build_object('kind', 'unavailable', 'reason', 'unknown_query');
  END IF;
  -- Literal LIKE patterns the trigram indexes can serve; bodies are matched by words of 2 or more characters only.
  SELECT array_agg('%' || replace(replace(replace(w, E'\\', E'\\\\'), '%', E'\\%'), '_', E'\\_') || '%'),
    coalesce(array_agg('%' || replace(replace(replace(w, E'\\', E'\\\\'), '%', E'\\%'), '_', E'\\_') || '%')
      FILTER (WHERE char_length(w) >= 2), '{}')
    INTO pats, body_pats FROM unnest(terms) w;
  SELECT jsonb_build_object('kind', 'library_search', 'terms', to_jsonb(terms), 'hits', coalesce(jsonb_agg(jsonb_build_object(
      'documentId', r.document_id, 'version', r.content_version, 'accessRevision',r.access_revision, 'title', left(coalesce(r.filename, ''), 160),
      'segment', r.ordinal + 1, 'segmentTitle', left(r.title, 160), 'pageNumber', r.page_number,
      'excerpt', substr(r.body, greatest(1, coalesce(r.pos, 1) - 80), 240))
     ORDER BY r.score DESC, r.similarity DESC, r.document_id, r.ordinal), '[]'::jsonb))
   INTO result
  FROM (
   SELECT * FROM (
    SELECT sg.document_id, sg.ordinal, sg.title, sg.page_number, sg.body, ld.filename, ld.content_version, ld.access_revision, mt.score, mt.similarity, mt.pos,
      row_number() OVER (PARTITION BY sg.document_id ORDER BY mt.score DESC, mt.similarity DESC, sg.ordinal) per_doc
    FROM (SELECT cs.document_id, cs.ordinal FROM library_document_segments cs
           WHERE cs.actor_id = p_actor_id AND (cs.body ILIKE ANY(body_pats) OR cs.title ILIKE ANY(pats))
          UNION
          SELECT cs.document_id, cs.ordinal FROM library_documents cd
           JOIN library_document_segments cs ON cs.document_id = cd.id AND cs.actor_id = cd.actor_id
           WHERE cd.actor_id = p_actor_id AND cd.kind = 'document' AND cd.status = 'ready' AND cd.deleted_at IS NULL
             AND cd.filename ILIKE ANY(pats)) c
    JOIN library_document_segments sg ON sg.document_id = c.document_id AND sg.ordinal = c.ordinal
    JOIN library_readable_documents(p_actor_id,ctx.mode,ctx.business_id,ctx.account_id,ctx.platform) ld ON ld.id = sg.document_id
    CROSS JOIN LATERAL (SELECT count(*)::int score, min(nullif(position(lower(w) IN lower(sg.body)), 0)) pos,
        max(greatest(extensions.similarity(w, sg.body), extensions.similarity(w, sg.title),
          extensions.similarity(w, coalesce(ld.filename, '')))) similarity
      FROM unnest(terms) w
      WHERE (char_length(w) >= 2 AND sg.body ILIKE '%' || replace(replace(replace(w, E'\\', E'\\\\'), '%', E'\\%'), '_', E'\\_') || '%')
        OR sg.title ILIKE '%' || replace(replace(replace(w, E'\\', E'\\\\'), '%', E'\\%'), '_', E'\\_') || '%'
        OR coalesce(ld.filename, '') ILIKE '%' || replace(replace(replace(w, E'\\', E'\\\\'), '%', E'\\%'), '_', E'\\_') || '%') mt
    WHERE sg.actor_id = p_actor_id AND mt.score > 0
   ) ranked WHERE per_doc <= 3 ORDER BY score DESC, similarity DESC, document_id, ordinal LIMIT 8) r;
  -- Keep the result small: drop the weakest hits until it fits 6,000 bytes.
  WHILE octet_length(result::text) > 6000 AND jsonb_array_length(result->'hits') > 1 LOOP
   result := jsonb_set(result, '{hits}', (result->'hits') - (jsonb_array_length(result->'hits') - 1));
  END LOOP;
  RETURN result;
 END IF;

 m := regexp_match(q, '^(doc-(?:[1-9]|[12][0-9]|30))(?:/(page|segment)-([1-9][0-9]{0,4}))?$');
 IF m IS NULL THEN RETURN jsonb_build_object('kind', 'unavailable', 'reason', 'unknown_query'); END IF;
 SELECT value INTO ref FROM jsonb_array_elements(coalesce(p_refs, '[]'::jsonb)) WHERE value->>'ref' = m[1] LIMIT 1;
 IF NOT coalesce((ref->>'documentId') ~ '^[0-9a-fA-F]{8}(-[0-9a-fA-F]{4}){3}-[0-9a-fA-F]{12}$'
   AND (ref->>'version') ~ '^[1-9][0-9]{0,9}$',false) THEN
  RETURN jsonb_build_object('kind', 'unavailable', 'reason', 'unknown_query');
 END IF;
 SELECT a.id,a.content_version,a.access_revision INTO d.id,d.content_version,grant_rev
 FROM library_readable_documents(p_actor_id,ctx.mode,ctx.business_id,ctx.account_id,ctx.platform,(ref->>'documentId')::uuid) a;
 IF NOT FOUND OR grant_rev IS DISTINCT FROM ref->>'accessRevision' THEN
  RETURN jsonb_build_object('kind', 'unavailable', 'reason', 'source_deleted', 'ref', m[1]);
 END IF;
 IF d.content_version::text <> ref->>'version' THEN
  RETURN jsonb_build_object('kind', 'unavailable', 'reason', 'source_changed', 'ref', m[1]);
 END IF;
 IF m[2] IS NULL OR m[2] = 'page' THEN
  page := coalesce(m[3]::integer, 1);
  SELECT count(*) INTO total FROM library_document_segments WHERE document_id = d.id AND actor_id = p_actor_id;
  SELECT jsonb_build_object('kind', 'library_directory', 'ref', m[1], 'version', d.content_version, 'page', page,
    'pages', greatest(1, (total + 24) / 25), 'total', total,
    'entries', coalesce(jsonb_agg(jsonb_build_object('segment', s.ordinal + 1, 'title', left(s.title, 160), 'pageNumber', s.page_number)
      ORDER BY s.ordinal), '[]'::jsonb))
   INTO result FROM (SELECT * FROM library_document_segments WHERE document_id = d.id AND actor_id = p_actor_id
    ORDER BY ordinal OFFSET (page - 1) * 25 LIMIT 25) s;
  RETURN result;
 END IF;
 SELECT * INTO seg FROM library_document_segments WHERE document_id = d.id AND actor_id = p_actor_id AND ordinal = m[3]::integer - 1;
 IF seg.document_id IS NULL THEN RETURN jsonb_build_object('kind', 'unavailable', 'reason', 'unknown_query'); END IF;
 -- Segments are at most 8,192 bytes; heavily escaped text is shortened so the result stays bounded.
 FOREACH cap IN ARRAY ARRAY[8192, 4000, 2000] LOOP
  result := jsonb_build_object('kind', 'library_segment', 'ref', m[1], 'version', d.content_version, 'segment', seg.ordinal + 1,
    'title', left(seg.title, 160), 'pageNumber', seg.page_number, 'body', left(seg.body, cap), 'truncated', char_length(seg.body) > cap);
  EXIT WHEN octet_length(to_jsonb(result::text)::text) <= 16384;
 END LOOP;
 RETURN result;
END $function$;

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
 DELETE FROM library_item_scopes WHERE actor_id=a AND source_kind='document' AND source_id=did;
 DELETE FROM library_document_segments WHERE document_id=did;
 DELETE FROM library_recognition_units WHERE document_id=did AND bill2_request_id IS NULL;
 UPDATE library_upload_reservations SET cleanup=true,segment_hold=0 WHERE document_id=did;
 RETURN jsonb_build_object('status','deleting');
END $function$;

CREATE OR REPLACE FUNCTION public.library_erasure_remaining(a uuid)
 RETURNS bigint
 LANGUAGE sql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
 SELECT (SELECT count(*) FROM library_documents WHERE actor_id=a)
  +(SELECT count(*) FROM library_document_segments WHERE actor_id=a)
  +(SELECT count(*) FROM library_recognition_units WHERE actor_id=a)
  +(SELECT count(*) FROM library_upload_reservations WHERE actor_id=a)
  +(SELECT count(*) FROM library_item_scopes WHERE actor_id=a)
  +(SELECT count(*) FROM library_document_imports WHERE actor_id=a)
$function$;

COMMIT;
