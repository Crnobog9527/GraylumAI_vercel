-- Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved.
-- DB-PERF: use the existing session primary key when checking a chat photo.
-- Compatible: same arguments, ordered result, literal owner match and service-only grants.
-- Repeatable: replace only the function body. No data or privilege changes.
-- Recovery: reapply the full CREATE OR REPLACE definition from migration 0527.
BEGIN;
SET LOCAL lock_timeout = '5s';

CREATE OR REPLACE FUNCTION public.chat_photos_orphaned(p_limit integer)
 RETURNS SETOF text
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
 SELECT o.name FROM storage.objects o
 WHERE o.bucket_id = 'chat-photos' AND o.created_at < now() - interval '10 minutes'
   AND NOT EXISTS (SELECT 1 FROM runtime_sessions s
     -- Match exactly the original uuid::text spelling, including for malformed or noncanonical object names.
     WHERE s.id = CASE WHEN split_part(split_part(o.name, '/', 2), '.', 1) COLLATE "C"
                            ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
                       THEN split_part(split_part(o.name, '/', 2), '.', 1)::uuid END
       AND s.actor_id::text = split_part(o.name, '/', 1)
       AND s.content_deleted_at IS NULL AND s.erased_at IS NULL)
 ORDER BY o.created_at, o.name
 LIMIT least(greatest(coalesce(p_limit, 0), 0), 1000);
$function$;

COMMIT;
