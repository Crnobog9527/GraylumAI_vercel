-- Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved.
-- DB-PERF step 2 (chat page first screen): the composer's Skill menu and the free-chat catalog read one package per
-- module, one database round trip each. This reads all of them in one call. Every package still goes through
-- read_skill_package itself, unchanged: the same actor, module, publication, revocation and size checks, one by one.
-- A package that read_skill_package refuses comes back as null in its place, as a refused single read is left out today.
-- Compatibility: a new function only; nothing existing changes. Older code never calls it; newer code falls back to the
-- single reads when it is missing. Repeatable (CREATE OR REPLACE, REVOKE/GRANT). Recovery: DROP FUNCTION
-- public.read_skill_packages(uuid,jsonb,integer); the application then reads one package at a time as before.
BEGIN;
SET LOCAL lock_timeout = '5s';

CREATE OR REPLACE FUNCTION public.read_skill_packages(p_actor_id uuid, p_items jsonb, p_bundle integer)
 RETURNS jsonb
 LANGUAGE plpgsql
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE item jsonb; one jsonb; out jsonb:='[]'::jsonb;
BEGIN
  -- Only the two listing bundles (-1 menu, -2 chat); at most the 64 modules a picker shows; every item fully named.
  IF p_bundle IS NULL OR p_bundle NOT IN (-1,-2) OR p_items IS NULL OR jsonb_typeof(p_items)<>'array' OR jsonb_array_length(p_items)>64
    THEN RAISE EXCEPTION 'resource unavailable'; END IF;
  FOR item IN SELECT value FROM jsonb_array_elements(p_items) WITH ORDINALITY ORDER BY ordinality LOOP
    -- jsonb_typeof of a missing key is NULL, which would not fail a plain comparison: coalesce it to fail closed.
    IF jsonb_typeof(item)<>'object' OR coalesce(jsonb_typeof(item->'moduleId'),'')<>'string'
      OR coalesce(jsonb_typeof(item->'skillId'),'')<>'string'
      OR coalesce(jsonb_typeof(item->'revisionId'),'null') NOT IN ('string','null')
      THEN RAISE EXCEPTION 'resource unavailable'; END IF;
    BEGIN
      one:=public.read_skill_package(p_actor_id,(item->>'moduleId')::uuid,(item->>'skillId')::uuid,
        (item->>'revisionId')::uuid,NULL,NULL,p_bundle);
    EXCEPTION WHEN OTHERS THEN one:=NULL;
    END;
    out:=out||jsonb_build_array(one);
  END LOOP;
  RETURN out;
END $function$;

REVOKE ALL ON FUNCTION public.read_skill_packages(uuid,jsonb,integer) FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.read_skill_packages(uuid,jsonb,integer) TO service_role;

COMMIT;
