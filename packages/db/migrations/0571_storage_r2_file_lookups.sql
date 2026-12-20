-- Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved.
-- STORAGE-R2 (Owner 2026-12-20: 网站留 Vercel，文件全搬 R2). User files move from Supabase Storage to Cloudflare R2, so
-- storage.objects no longer lists them. Three functions read storage.objects; each gets a twin that takes what the service
-- has just listed in R2 instead, with the same rules:
--   * chat_photos_orphaned_among: of the given chat photo names, those whose conversation is deleted or gone
--     (as chat_photos_orphaned, 0561). The 10-minute age is checked by the caller from the R2 listing.
--   * ticket_attachments_orphaned_among: of the given attachment names, those no ticket or reply refers to, with no
--     upload in flight and no account erasure pending (as ticket_attachment_orphans, 0381). The 24-hour age is checked
--     by the caller.
--   * ticket_upload_admit: ticket_upload_begin (0381) with the account's stored attachments of the last 24 hours counted
--     by the caller from R2 (count, bytes, and how many in the last minute), plus admissions still in flight as before.
--     The R2 listing is read outside this lock, and ticket_upload_finish deletes an intent once its file is stored, so an
--     upload finishing between that listing and this call would be counted nowhere. The answer therefore also returns the
--     other admissions in flight at this moment ("others"); the caller lists R2 again after admission and refuses (and
--     releases this admission) if that listing plus "others" plus this upload exceeds a limit. Of any two uploads, the one
--     admitted later sees the earlier either as an admission here or, once finished, as a file in its later listing.
-- Compatible: new functions only; the old ones stay and the code deployed before this migration keeps calling them.
-- The code that calls the new functions is deployed after this migration is applied.
-- Repeatable: CREATE OR REPLACE and grants only. No data change.
-- Recovery: DROP FUNCTION public.chat_photos_orphaned_among(text[]), public.ticket_attachments_orphaned_among(text[]),
-- public.ticket_upload_admit(uuid,uuid,bigint,integer,bigint,integer); the code before STORAGE-R2 does not call them.
BEGIN;
SET LOCAL lock_timeout = '5s';

CREATE OR REPLACE FUNCTION public.chat_photos_orphaned_among(p_names text[])
 RETURNS SETOF text
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
 SELECT n.name FROM unnest(CASE WHEN cardinality(p_names) <= 1000 THEN p_names ELSE p_names[1:1000] END) AS n(name)
 WHERE n.name IS NOT NULL
   AND NOT EXISTS (SELECT 1 FROM runtime_sessions s
     -- Match exactly the original uuid::text spelling, including for malformed or noncanonical object names.
     WHERE s.id = CASE WHEN split_part(split_part(n.name, '/', 2), '.', 1) COLLATE "C"
                            ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
                       THEN split_part(split_part(n.name, '/', 2), '.', 1)::uuid END
       AND s.actor_id::text = split_part(n.name, '/', 1)
       AND s.content_deleted_at IS NULL AND s.erased_at IS NULL)
 ORDER BY n.name;
$function$;
REVOKE ALL ON FUNCTION public.chat_photos_orphaned_among(text[]) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.chat_photos_orphaned_among(text[]) TO service_role;

CREATE OR REPLACE FUNCTION public.ticket_attachments_orphaned_among(p_names text[])
 RETURNS text[]
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
  WITH raw AS (
    SELECT value AS ref FROM tickets t,jsonb_array_elements_text(t.attachments) WHERE jsonb_typeof(t.attachments)='array'
    UNION
    SELECT value FROM ticket_replies r,jsonb_array_elements_text(r.attachments) WHERE jsonb_typeof(r.attachments)='array'
  ), referenced AS (
    -- Older rows may hold a full Storage URL (.../ticket-attachments/<name>?...): its object name counts as referenced.
    SELECT CASE WHEN ref ~ '^https?://' THEN split_part(substring(ref FROM '/ticket-attachments/(.*)$'),'?',1)
      ELSE ref END AS name FROM raw
  )
  SELECT coalesce(array_agg(n.name ORDER BY n.name),'{}')
  FROM unnest(CASE WHEN cardinality(p_names) <= 1000 THEN p_names ELSE p_names[1:1000] END) AS n(name)
  WHERE n.name IS NOT NULL
    AND NOT EXISTS(SELECT 1 FROM referenced x WHERE x.name=n.name)
    AND NOT EXISTS(SELECT 1 FROM ticket_upload_intents i
      WHERE starts_with(n.name,i.profile_id::text||'/'||i.upload_id::text||'.'))
    AND NOT EXISTS(SELECT 1 FROM account_erasure_requests e WHERE starts_with(n.name,e.profile_id::text||'/'));
$function$;
REVOKE ALL ON FUNCTION public.ticket_attachments_orphaned_among(text[]) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.ticket_attachments_orphaned_among(text[]) TO service_role;

CREATE OR REPLACE FUNCTION public.ticket_upload_admit(p_profile_id uuid, p_upload_id uuid, p_bytes bigint,
  p_stored_count integer, p_stored_bytes bigint, p_stored_minute integer)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE p public.profiles; day_count bigint; day_bytes bigint; minute_count bigint;
  open_count bigint; open_bytes bigint; open_minute bigint;
BEGIN
  IF p_profile_id IS NULL OR p_upload_id IS NULL OR p_bytes IS NULL OR p_bytes NOT BETWEEN 1 AND 5242880
    OR p_stored_count IS NULL OR p_stored_count < 0 OR p_stored_bytes IS NULL OR p_stored_bytes < 0
    OR p_stored_minute IS NULL OR p_stored_minute < 0 OR p_stored_minute > p_stored_count THEN
    RAISE EXCEPTION 'UPLOAD_INVALID' USING ERRCODE='22023';
  END IF;
  SELECT * INTO p FROM public.profiles WHERE id=p_profile_id FOR UPDATE;
  IF p.id IS NULL OR p.status IS DISTINCT FROM 'active' OR p.is_deleted::text IS DISTINCT FROM 'false'
    OR EXISTS(SELECT 1 FROM account_erasure_requests WHERE profile_id=p_profile_id) THEN
    RAISE EXCEPTION 'UPLOAD_ACCOUNT_CLOSED' USING ERRCODE='42501';
  END IF;
  -- Stored objects of the last 24 hours (listed by the caller in R2) plus admissions not finished yet (an object can
  -- briefly count twice).
  SELECT count(*),coalesce(sum(i.declared_bytes),0),count(*) FILTER (WHERE i.admitted_at>clock_timestamp()-interval '1 minute')
  INTO open_count,open_bytes,open_minute FROM ticket_upload_intents i
  WHERE i.profile_id=p_profile_id AND i.admitted_at>clock_timestamp()-interval '24 hours';
  day_count:=p_stored_count+open_count; day_bytes:=p_stored_bytes+open_bytes; minute_count:=p_stored_minute+open_minute;
  IF minute_count>=10 THEN RAISE EXCEPTION 'UPLOAD_RATE_LIMITED' USING ERRCODE='P0001'; END IF;
  IF day_count>=20 THEN RAISE EXCEPTION 'UPLOAD_DAILY_COUNT' USING ERRCODE='P0001'; END IF;
  IF day_bytes+p_bytes>52428800 THEN RAISE EXCEPTION 'UPLOAD_DAILY_BYTES' USING ERRCODE='P0001'; END IF;
  -- Never return a second dispatch grant for an existing identity, including an unknown outcome.
  INSERT INTO public.ticket_upload_intents(upload_id,profile_id,declared_bytes) VALUES(p_upload_id,p_profile_id,p_bytes);
  RETURN jsonb_build_object('admitted',true,
    'others',jsonb_build_object('count',open_count,'bytes',open_bytes,'minute',open_minute));
END $function$;
REVOKE ALL ON FUNCTION public.ticket_upload_admit(uuid,uuid,bigint,integer,bigint,integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.ticket_upload_admit(uuid,uuid,bigint,integer,bigint,integer) TO service_role;

COMMIT;
