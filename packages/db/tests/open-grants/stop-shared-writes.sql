-- Second step after stop-writes.sql, only when the shared commands themselves are at fault. Not a migration; needs approval.
-- Cost: no withdrawing of library access and no deleting of a voice until they are reopened.
BEGIN;
SET LOCAL lock_timeout = '5s';
REVOKE EXECUTE ON FUNCTION
 public.library_grant_write(uuid,jsonb),
 public.voice_selection_apply(uuid,jsonb)
FROM service_role;
COMMIT;
