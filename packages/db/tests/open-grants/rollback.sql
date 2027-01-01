-- Full reversal of *_open_workspace_grants.sql. Not a migration; run only with approval.
-- Close the host switches first: with work versions or schedule drafts on, the workspace summary needs these reads.
-- Returns service_role to the state after 0619. Saved works, drafts, receipts and the six older grants are untouched.
BEGIN;
SET LOCAL lock_timeout = '5s';
REVOKE EXECUTE ON FUNCTION
 public.growth_plan_calendar(uuid,uuid,uuid),
 public.growth_plan_review(uuid,jsonb),
 public.growth_plan_receipt(uuid,uuid,uuid),
 public.growth_day_pages(uuid,uuid,text,date,integer),
 public.growth_day_receipt(uuid,uuid,uuid),
 public.growth_work_summary(uuid,uuid,date,boolean),
 public.growth_work_canvas(uuid,uuid,uuid),
 public.growth_work_preview(uuid,jsonb),
 public.growth_attempts(uuid,uuid,uuid,uuid),
 public.growth_target_receipt(uuid,uuid,uuid),
 public.growth_platform_history(uuid,jsonb),
 public.growth_basis_detail(uuid,jsonb),
 public.growth_target_preparation(uuid,uuid,uuid),
 public.library_grant_page(uuid,jsonb),
 public.library_grant_receipt(uuid,uuid),
 public.voice_selection_workspace(uuid,jsonb),
 public.growth_schedule_summary(uuid,uuid,date),
 public.growth_schedule_read(uuid,jsonb),
 public.growth_schedule_preview(uuid,jsonb),
 public.growth_schedule_receipt(uuid,jsonb),
 public.growth_schedule_result(uuid,jsonb),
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
 public.growth_schedule_save(uuid,jsonb),
 public.growth_request_cancel(uuid,jsonb),
 public.growth_resolve_target(uuid,jsonb),
 public.library_grant_write(uuid,jsonb),
 public.voice_selection_apply(uuid,jsonb)
FROM service_role;
COMMIT;
