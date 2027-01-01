/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
import assert from 'node:assert/strict';

// The one exact list of entry points opened by *_open_workspace_grants.sql. Every older "nothing is granted" check uses it,
// so a new grant, a lost grant or a grant to another role fails in all of those suites.
// Reads, receipts and previews. They stay open when new writes are stopped.
export const READS = [
  'growth_plan_calendar(uuid,uuid,uuid)', 'growth_plan_review(uuid,jsonb)', 'growth_plan_receipt(uuid,uuid,uuid)',
  'growth_day_pages(uuid,uuid,text,date,integer)', 'growth_day_receipt(uuid,uuid,uuid)',
  'growth_work_summary(uuid,uuid,date,boolean)', 'growth_work_canvas(uuid,uuid,uuid)', 'growth_work_preview(uuid,jsonb)',
  'growth_attempts(uuid,uuid,uuid,uuid)', 'growth_target_receipt(uuid,uuid,uuid)',
  'growth_platform_history(uuid,jsonb)', 'growth_basis_detail(uuid,jsonb)', 'growth_target_preparation(uuid,uuid,uuid)',
  'library_grant_page(uuid,jsonb)', 'library_grant_receipt(uuid,uuid)', 'voice_selection_workspace(uuid,jsonb)',
  'growth_schedule_summary(uuid,uuid,date)', 'growth_schedule_read(uuid,jsonb)', 'growth_schedule_preview(uuid,jsonb)',
  'growth_schedule_receipt(uuid,jsonb)', 'growth_schedule_result(uuid,jsonb)',
];
// Independent new writes: stop-writes.sql closes exactly these.
export const WRITES = [
  'growth_plan_confirm(uuid,jsonb)', 'growth_day_apply(uuid,jsonb)', 'growth_work_create(uuid,jsonb)',
  'growth_target_change(uuid,jsonb)', 'growth_platform_save(uuid,jsonb)', 'growth_share_save(uuid,jsonb)',
  'growth_edit_shared(uuid,jsonb)', 'growth_sync_versions(uuid,jsonb)', 'growth_confirm_target(uuid,jsonb)',
  'growth_derive_work(uuid,jsonb)', 'growth_shared_basis(uuid,jsonb)', 'growth_reopen_session(uuid,jsonb)',
  'growth_schedule_save(uuid,jsonb)',
];
// These also cancel or settle a submission, withdraw library access or delete a voice, which must survive an ordinary stop.
// growth_resolve_target accepts simulated submissions only. A real publishing result must come from a server processor.
export const SHARED_WRITES = [
  'growth_request_cancel(uuid,jsonb)', 'growth_resolve_target(uuid,jsonb)', 'library_grant_write(uuid,jsonb)',
  'voice_selection_apply(uuid,jsonb)',
];
// Removed by 0619. Neither may come back, opened or not.
export const RETIRED = ['growth_legacy_preview(uuid,uuid,uuid)', 'growth_map_direct(uuid,jsonb)'];
export const OPENED = [...READS, ...WRITES, ...SHARED_WRITES];
export const ROLES = ['anon', 'authenticated', 'service_role'];

/** Every overload of the named functions: callable by service_role when opened, by nobody otherwise. */
export async function checkAccess(db, names, opened = OPENED) {
  const { rows } = await db.query(`select p.oid::regprocedure::text sig,p.proname name,r.role,has_function_privilege(r.role,p.oid,'execute') ok
    from pg_proc p cross join unnest($2::text[]) r(role) where p.pronamespace='public'::regnamespace and p.proname=any($1::text[])`, [names, ROLES]);
  assert.deepEqual([...new Set(rows.map(row => row.name))].sort(), [...new Set(names)].sort());
  for (const { sig, role, ok } of rows) assert.equal(ok, role === 'service_role' && opened.includes(sig), `${role} ${sig}`);
}
