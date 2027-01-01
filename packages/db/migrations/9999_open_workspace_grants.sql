-- Open the finished workspace paths to the server. Until now 0598-0613 kept these entry points revoked on purpose.
-- EXECUTE for service_role on 33 exact signatures. No table, internal helper, PUBLIC, anon or authenticated access.
-- Each function verifies the actor, the brand and the ownership itself; the packages/db/tests/open-grants suite keeps the
-- allow and deny lists exact. The host switches in firstLoopAccess.ts stay closed, so this alone opens no page.
-- Left closed: growth_legacy_preview and growth_map_direct. The next client retires both, so this applies before or after it.
-- Also left closed: the submitted-attempt group (growth_attempts, growth_target_receipt, growth_request_cancel,
-- growth_resolve_target). They do not check that the work was removed. growth_confirm_target waits with them: a submission
-- that can be neither cancelled nor settled would lock the platform draft.
-- Old and new callers are both compatible: no definition or data changes. Repeatable: a second GRANT changes nothing.
-- Emergency stop: packages/db/tests/open-grants/stop-writes.sql. Full reversal: packages/db/tests/open-grants/rollback.sql.
BEGIN;
SET LOCAL lock_timeout = '5s';

GRANT EXECUTE ON FUNCTION
 -- Month plan
 public.growth_plan_calendar(uuid,uuid,uuid),
 public.growth_plan_review(uuid,jsonb),
 public.growth_plan_confirm(uuid,jsonb),
 public.growth_plan_receipt(uuid,uuid,uuid),
 -- Today
 public.growth_day_pages(uuid,uuid,text,date,integer),
 public.growth_day_apply(uuid,jsonb),
 public.growth_day_receipt(uuid,uuid,uuid),
 -- Platform drafts and receipts
 public.growth_work_summary(uuid,uuid,date,boolean),
 public.growth_work_canvas(uuid,uuid,uuid),
 public.growth_work_preview(uuid,jsonb),
 public.growth_work_create(uuid,jsonb),
 public.growth_target_change(uuid,jsonb),
 public.growth_platform_save(uuid,jsonb),
 public.growth_share_save(uuid,jsonb),
 public.growth_edit_shared(uuid,jsonb),
 public.growth_sync_versions(uuid,jsonb),
 public.growth_derive_work(uuid,jsonb),
 public.growth_platform_history(uuid,jsonb),
 public.growth_basis_detail(uuid,jsonb),
 public.growth_target_preparation(uuid,uuid,uuid),
 public.growth_shared_basis(uuid,jsonb),
 public.growth_reopen_session(uuid,jsonb),
 -- Library access
 public.library_grant_page(uuid,jsonb),
 public.library_grant_write(uuid,jsonb),
 public.library_grant_receipt(uuid,uuid),
 -- Voice from chosen articles
 public.voice_selection_workspace(uuid,jsonb),
 public.voice_selection_apply(uuid,jsonb),
 -- Schedule drafts
 public.growth_schedule_summary(uuid,uuid,date),
 public.growth_schedule_read(uuid,jsonb),
 public.growth_schedule_preview(uuid,jsonb),
 public.growth_schedule_save(uuid,jsonb),
 public.growth_schedule_receipt(uuid,jsonb),
 public.growth_schedule_result(uuid,jsonb)
TO service_role;

COMMIT;
