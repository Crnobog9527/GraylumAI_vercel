-- Emergency stop for the paths opened by *_open_workspace_grants.sql. Not a migration; run only with approval.
-- Closes the independent new writes at once, new submissions included. Reads, receipts, cancelling, settling a submission
-- that already exists and withdrawal of access keep working, so no platform draft stays locked.
-- A call already running finishes; look its request up by receipt. Nothing is deleted. Re-run the migration to reopen.
-- The library and voice commands also withdraw access, so they stay open here. library_grant_write can still save a
-- platform draft together with a first media grant. If that is the fault, use stop-shared-writes.sql as well.
BEGIN;
SET LOCAL lock_timeout = '5s';
REVOKE EXECUTE ON FUNCTION
 public.growth_plan_confirm(uuid,jsonb),
 public.growth_day_apply(uuid,jsonb),
 public.growth_work_create(uuid,jsonb),
 public.growth_target_change(uuid,jsonb),
 public.growth_platform_save(uuid,jsonb),
 public.growth_share_save(uuid,jsonb),
 public.growth_edit_shared(uuid,jsonb),
 public.growth_sync_versions(uuid,jsonb),
 public.growth_confirm_target(uuid,jsonb),
 public.growth_derive_work(uuid,jsonb),
 public.growth_shared_basis(uuid,jsonb),
 public.growth_reopen_session(uuid,jsonb),
 public.growth_schedule_save(uuid,jsonb)
FROM service_role;
COMMIT;
