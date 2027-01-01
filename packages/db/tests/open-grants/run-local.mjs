/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
// The opened workspace entry points: exact grants, one valid call each as service_role, one wrong thing at a time,
// the emergency stop, the full reversal and the repeat. Run: node packages/db/tests/run-local-suites.mjs --local-only --only open-grants
import assert from 'node:assert/strict';
import { randomUUID as id } from 'node:crypto';
import { localDb, read } from '../runtime-view-perf/local-db.mjs';
import { closeAccount, rpc } from '../erasure-b2a/cases.mjs';
import { erase } from '../content-erasure/cases.mjs';
import { v2 } from '../work-versions/recovery-fixture.mjs';
import { replay } from '../platform-position/replay.mjs';
import { OPENED, READS, RETIRED, ROLES, WRITES, checkAccess } from './list.mjs';

const env = await localDb();
const db = env.client;
const text = (sql, ...args) => db.query(sql, args).then(r => Object.values(r.rows[0])[0]);
const fn = signature => signature.slice(0, signature.indexOf('('));
// Every privilege of every public function and table, so nothing outside the list can move unnoticed.
const access = async () => new Map((await db.query(`select 'f '||p.oid::regprocedure::text k,coalesce(array_to_string(array(select unnest(p.proacl)::text order by 1),' '),'default') v
    from pg_proc p where p.pronamespace='public'::regnamespace
  union all select 'r '||c.oid::regclass::text,coalesce(array_to_string(array(select unnest(c.relacl)::text order by 1),' '),'default')
    from pg_class c where c.relnamespace='public'::regnamespace and c.relkind in ('r','v','m','S')`)).rows.map(row => [row.k, row.v]));
const moved = (before, after) => [...after].filter(([key, value]) => before.get(key) !== value).map(([key]) => key.slice(2)).sort();
const open = replay(['open_workspace_grants']);
const script = name => read(`packages/db/tests/open-grants/${name}.sql`);

async function attempt(role, signature, args) {
  await db.query('savepoint call');
  await db.query('set local role ' + role);
  try { return { value: await rpc(db, fn(signature), ...args) }; }
  catch (error) { return { refused: error.message, code: error.code }; }
  finally { await db.query('rollback to savepoint call'); }
}

try {
  // Grants and nothing else.
  const opened = await access();
  await db.query(script('rollback'));
  const closed = await access();
  assert.deepEqual(moved(closed, opened), [...OPENED].sort());
  await db.query(open);
  await db.query(open);
  assert.deepEqual(await access(), opened);
  await checkAccess(db, OPENED.map(fn));
  assert.deepEqual((await db.query("select proname from pg_proc where pronamespace='public'::regnamespace and proname=any($1)", [RETIRED.map(fn)])).rows, []);
  const families = await db.query(`select proname from pg_proc where pronamespace='public'::regnamespace
    and proname ~ '^(growth_(plan|day|schedule|target|platform|work|position_lock)|library_(grant|set_scope)|voice_selection)'
    and proname not in ('growth_work_copy')`);
  await checkAccess(db, families.rows.map(row => row.proname));
  console.log('PASS exactly', OPENED.length, 'functions change, service_role only, no table or helper; repeat is a no-op');

  await db.query(read('packages/db/tests/erasure-b2a/fixture.sql'));
  await db.query(read('packages/db/tests/content-erasure/fixture.sql')
    .replace("gen_random_uuid(),'{}',repeat('b'", `gen_random_uuid(),'{"files":[{"path":"report.md"}]}',repeat('b'`));
  await db.query(read('packages/db/tests/voice/fixture.sql'));
  const stranger = await v2(db);
  const f = await v2(db), { a, b, one } = f;
  await db.query("insert into system_settings(key,value) values('workspace_v3',$1) on conflict(key) do update set value=excluded.value",
    [JSON.stringify({ version: 1, enabled: true, userIds: [a, stranger.a] })]);
  const w = await f.create('x', { x: 'article', instagram: 'image_text' });
  await f.act(w, 'x', 'edit', { body: '正文', title: '题', description: '说明' });
  const sent = await f.create('x', { x: 'article' }, '已提交');
  await f.act(sent, 'x', 'edit', { body: '提交正文' });
  await f.act(sent, 'x', 'final');
  const schedule = (op, p) => rpc(db, 'growth_schedule_' + op, a, p);
  const week = workItemId => ({ businessId: b, from: '2032-10-30', to: '2032-11-06', workItemId, simulation: true });
  const dated = async workItemId => {
    const view = await schedule('read', week(workItemId)), [row] = view.rows;
    return { businessId: b, workItemId, manifestRevision: row.manifestRevision, zone: view.zone, today: view.today,
      changes: [{ targetId: row.targetId, token: row.token, revision: row.revision, action: 'save',
        schedule: { day: '2032-11-01', time: '10:30', offset: 0 }, overrides: {}, adopt: false }] };
  };
  const save = async workItemId => {
    const p = await dated(workItemId);
    return { ...p, requestId: id(), previewHash: (await schedule('preview', p)).previewHash };
  };
  const savedDate = await save(w);
  await schedule('save', savedDate);
  await schedule('save', await save(sent));
  const [row] = (await schedule('read', week(sent))).rows;
  const shot = { ...await f.conf(sent, 'x'), kind: 'schedule',
    schedule: { draftId: row.simulation.preview.draftId, revision: row.revision, token: row.token } };
  const { publicationId } = await f.fire(shot);
  // A submission that carries every kind of content, and a finished draft that was never submitted.
  const picture = await f.create('instagram', { instagram: 'image_text' }, '图集');
  await f.act(picture, 'instagram', 'edit', { body: 'BODY_SENTINEL', title: 'TITLE_SENTINEL', description: 'DESCRIPTION_SENTINEL' },
    { assets: [await f.media(picture, 'instagram')] });
  await f.act(picture, 'instagram', 'final');
  const pictured = (await f.fire(await f.conf(picture, 'instagram'))).publicationId;
  const ready = await f.create('x', { x: 'article' }, '可提交');
  await f.act(ready, 'x', 'edit', { body: '定稿正文' });
  await f.act(ready, 'x', 'final');
  const planned = async reminderEnabled => {
    const view = await rpc(db, 'growth_plan_calendar', a, b, f.stageId), slot = view.slots.find(s => s.slotId === f.slotId);
    const { title, direction, platforms, plannedOn } = slot;
    return { businessId: b, stageId: f.stageId, revision: view.revision, planRevision: view.planRevision,
      changes: [{ op: 'edit', slotId: f.slotId, revision: slot.revision, slot: { title, direction, platforms, plannedOn, reminderEnabled } }] };
  };
  const confirmation = async reminderEnabled => {
    const p = await planned(reminderEnabled), view = await rpc(db, 'growth_plan_review', a, p);
    return { ...p, requestId: id(), previewHash: view.previewHash, trialIds: view.trials.map(t => t.id) };
  };
  const planChange = await confirmation(false);
  const planSaved = await rpc(db, 'growth_plan_confirm', a, planChange);
  const sync = { businessId: b, day: await text("select (now() at time zone 'UTC')::date::text"), zone: 'UTC', op: 'sync', requestId: id() };
  await rpc(db, 'growth_day_apply', a, sync);
  const article = (await one(`insert into library_documents(actor_id,request_id,kind,purpose,status,original_bytes)
    values($1,$2,'document','authored','ready',100) returning id`, a, id())).id;
  const scope = { kind: 'scope', businessId: b, requestId: id(), id: article, version: 1, revision: 0, mode: 'shared', targets: {} };
  await rpc(db, 'library_grant_write', a, scope);
  await db.query('set role service_role');
  await rpc(db, 'voice_selection_apply', a, { kind: 'start', requestId: id() });
  await db.query('reset role');

  const x = await f.get(w, 'x'), ig = await f.get(w, 'instagram');
  const request = async p => ({ businessId: b, workItemId: w, requestId: id(), manifestRevision: await f.man(w), ...p });
  const brief = { businessId: b, title: '再开一份', primary: 'x', forms: { x: 'article' } };
  const shareHash = async target => (await f.sharePreview(w, target)).previewHash;
  const editShared = async () => request({ previewHash: await shareHash(null), fields: { title: '共用题', body: '共用正文' } });
  const rebrand = async () => {
    await f.confirm({ action: 'brand', sourceId: (await f.inv()).brandId, include: [], reviewed: true,
      overrides: { fields: [{ step: f.step, field: f.field, schema: f.schema, value: '新定位' }] } });
    return rpc(db, 'growth_target_preparation', a, b, w);
  };
  const settle = async more => ({ businessId: b, workItemId: picture, requestId: id(), publicationId: pictured,
    revision: (await f.pub(pictured)).revision, ...more });
  // One request that must succeed for each opened function. Built by the owner inside the case's own transaction.
  const valid = {
    growth_plan_calendar: () => [a, b, f.stageId],
    growth_plan_review: async () => [a, await planned(true)],
    growth_plan_confirm: async () => [a, await confirmation(true)],
    growth_plan_receipt: () => [a, b, planChange.requestId],
    growth_day_pages: () => [a, b, null, null, null],
    growth_day_apply: () => [a, { ...sync, requestId: id() }],
    growth_day_receipt: () => [a, b, sync.requestId],
    growth_work_summary: () => [a, b, null, true],
    growth_work_canvas: () => [a, b, w],
    growth_work_preview: () => [a, brief],
    growth_work_create: async () => [a, await f.prepare(brief)],
    growth_target_change: async () => [a, await request({ platform: 'instagram', form: 'image_text', targetRevision: ig.revision,
      bindingId: ig.binding_id, goalId: ig.goal_id, active: false })],
    growth_platform_save: async () => [a, await f.cmd(w, 'x', 'edit', { body: '正文二' })],
    growth_share_save: async () => [a, await request({ targetId: x.id, fields: ['title'], previewHash: await shareHash(x.id) })],
    growth_edit_shared: async () => [a, await editShared()],
    growth_sync_versions: async () => {
      await rpc(db, 'growth_edit_shared', a, await editShared());
      const { bodyId, copyId } = await f.sharePreview(w, null);
      return [a, await request({ bodyId, copyId,
        targets: [{ targetId: ig.id, targetRevision: ig.revision, selectedId: null, fields: ['body'], keep: [] }] })];
    },
    growth_confirm_target: async () => [a, await f.conf(ready, 'x')],
    growth_attempts: () => [a, b, picture, null],
    growth_target_receipt: () => [a, b, pictured],
    growth_request_cancel: async () => [a, await settle()],
    growth_resolve_target: async () => [a, await settle({ event: 'published' })],
    growth_derive_work: async () => {
      const { primary, title, forms, previewHash } = await f.prepare(brief);
      return [a, await request({ targetId: x.id, targetRevision: x.revision, versionId: x.selected_id, action: 'copy',
        child: { primary, title, forms, previewHash } })];
    },
    growth_platform_history: () => [a, { businessId: b, workItemId: w, targetId: x.id, version: 1 }],
    growth_basis_detail: async () => {
      const { targetId, previewHash } = (await rebrand()).targets.find(t => t.platform === 'x').basisReview;
      return [a, { businessId: b, workItemId: w, targetId, previewHash }];
    },
    growth_shared_basis: async () => {
      const { previewHash } = (await rebrand()).sharedReview;
      return [a, await request({ previewHash, confirmed: true })];
    },
    growth_target_preparation: () => [a, b, w],
    growth_reopen_session: async () => {
      const deletedSessionId = await f.sess(w, 'x');
      await f.delChat(deletedSessionId);
      return [a, await request({ deletedSessionId })];
    },
    library_grant_page: () => [a, { businessId: b, workItemId: w, targetId: ig.id }],
    library_grant_write: () => [a, { ...scope, requestId: id(), revision: 1, mode: 'private' }],
    library_grant_receipt: () => [a, scope.requestId],
    voice_selection_workspace: () => [a, {}],
    voice_selection_apply: () => [a, { kind: 'enable', enabled: false, revision: 1, requestId: id() }],
    growth_schedule_summary: () => [a, b, null],
    growth_schedule_read: () => [a, week(w)],
    growth_schedule_preview: async () => [a, await dated(w)],
    growth_schedule_save: async () => [a, await save(w)],
    growth_schedule_receipt: () => [a, { businessId: b, workItemId: w, requestId: savedDate.requestId }],
    growth_schedule_result: () => [a, { businessId: b, workItemId: sent, targetId: shot.targetId, requestId: shot.requestId }],
  };
  assert.deepEqual(Object.keys(valid).sort(), OPENED.map(fn).sort());

  const withBrand = (args, brand) => args.map((v, i) => i === 1 && v === b ? brand : v?.businessId ? { ...v, businessId: brand } : v);
  const keyed = args => args.includes(b) || args.some(v => v?.businessId);
  const workOf = args => args.find(v => v?.workItemId)?.workItemId ?? (args.includes(pictured) ? picture : [w, picture].find(v => args.includes(v)));
  const removeWork = async workItemId => rpc(db, 'opc_work_ui_change', a, id(), workItemId,
    (await one('select revision from opc_work_ui where actor_id=$1 and work_item_id=$2', a, workItemId))?.revision ?? 1, 'delete', null);
  // Keyed by the person alone: another person gets nothing of this one, and there is no brand to get wrong.
  const personal = new Set(['library_grant_receipt', 'voice_selection_workspace', 'voice_selection_apply']);
  // The plan summary of an archived brand was already readable by its owner through the granted growth_summary.
  const archivedReads = new Set([...personal, 'growth_work_summary', 'growth_schedule_summary']);
  // A removed work: its owner can still see and settle what was already submitted. Checked in detail below.
  const settles = new Set(['growth_attempts', 'growth_target_receipt', 'growth_request_cancel', 'growth_resolve_target']);
  const refusal = /^(GROWTH_NOT_FOUND|GROWTH_INPUT_INVALID|PUBLISH_MONITOR_ACCOUNT_CLOSED|LIBRARY_ACCOUNT_CLOSED|LIBRARY_FORBIDDEN|VOICE_STALE)$/;
  for (const signature of OPENED) {
    const name = fn(signature);
    const when = async (label, prepare, check) => {
      await db.query('begin');
      try {
        const args = await valid[name]();
        const changed = await prepare(args);
        if (changed !== false) await check(changed ?? args);
      } catch (error) { throw new Error(`${name}: ${label}: ${error.message}`, { cause: error }); }
      finally { await db.query('rollback'); }
    };
    const refuses = async args => assert.match((await attempt('service_role', signature, args)).refused ?? 'ALLOWED', refusal);
    await when('roles', () => {}, async args => {
      const mine = await attempt('service_role', signature, args);
      assert.equal(mine.refused, undefined);
      for (const role of ['anon', 'authenticated']) assert.match((await attempt(role, signature, args)).refused, /permission denied/);
      await db.query(script('rollback').replace('BEGIN;', '').replace('COMMIT;', ''));
      for (const role of ROLES) assert.equal((await attempt(role, signature, args)).code, '42501');
    });
    await when('another person', args => [stranger.a, ...args.slice(1)], async args => {
      const result = await attempt('service_role', signature, args);
      if (personal.has(name) && !result.refused) assert.equal(result.value, null);
      else assert.match(result.refused ?? 'ALLOWED', refusal);
    });
    for (const brand of [stranger.b, id()]) await when('another brand', args => keyed(args) && withBrand(args, brand), refuses);
    await when('archived brand', async () => { await db.query('update opc_businesses set archived_at=now() where id=$1', [b]); },
      async args => archivedReads.has(name) ? assert.equal((await attempt('service_role', signature, args)).refused, undefined) : refuses(args));
    await when('suspended account', async () => { await db.query("update profiles set status='suspended' where id=$1", [a]); }, refuses);
    await when('account being erased', async () => { await closeAccount(db, f); }, refuses);
    await when('removed work', async args => { const work = workOf(args); if (!work) return false; await removeWork(work); },
      async args => settles.has(name) ? assert.equal((await attempt('service_role', signature, args)).refused, undefined) : refuses(args));
  }
  console.log('PASS each function: one valid call, three roles, another person, two wrong brands, archived brand, closed accounts, removed work');

  // A removed work keeps its submission's state for the owner, without any content, and accepts no new submission.
  const run = (signature, args) => attempt('service_role', signature, args);
  const content = /SENTINEL|"(body|title|description|assets|sharedBodyId|sharedCopyId|brandId|bindingId)"/;
  await db.query('begin');
  const shown = (await run('growth_target_receipt(uuid,uuid,uuid)', [a, b, pictured])).value;
  for (const word of ['BODY_SENTINEL', 'TITLE_SENTINEL', 'DESCRIPTION_SENTINEL']) assert.ok(JSON.stringify(shown).includes(word));
  assert.equal(shown.assets.length, 1);
  await removeWork(picture);
  await removeWork(ready);
  const listing = (await run('growth_attempts(uuid,uuid,uuid,uuid)', [a, b, picture, null])).value;
  assert.deepEqual(listing.attempts.map(t => [t.publicationId, t.state]), [[pictured, 'pending']]);
  assert.doesNotMatch(JSON.stringify(listing), content);
  const receipt = (await run('growth_target_receipt(uuid,uuid,uuid)', [a, b, pictured])).value;
  assert.equal(receipt.contentUnavailable, true);
  assert.doesNotMatch(JSON.stringify(receipt), content);
  for (const work of [ready, picture]) {
    const platform = work === ready ? 'x' : 'instagram';
    assert.match((await run('growth_confirm_target(uuid,jsonb)', [a, await f.conf(work, platform)])).refused, /GROWTH_NOT_FOUND/);
  }
  const cancelling = await settle();
  await db.query('set local role service_role');
  await rpc(db, 'growth_request_cancel', a, cancelling);
  await db.query('reset role');
  assert.equal((await run('growth_resolve_target(uuid,jsonb)', [a, await settle({ event: 'cancelled' })])).refused, undefined);
  for (const [actor, brand] of [[stranger.a, b], [a, stranger.b], [stranger.a, stranger.b]]) {
    const wrong = { ...await settle(), businessId: brand };
    for (const [signature, args] of [['growth_attempts(uuid,uuid,uuid,uuid)', [actor, brand, picture, null]],
      ['growth_target_receipt(uuid,uuid,uuid)', [actor, brand, pictured]], ['growth_request_cancel(uuid,jsonb)', [actor, wrong]],
      ['growth_resolve_target(uuid,jsonb)', [actor, { ...wrong, event: 'cancelled' }]]])
      assert.match((await run(signature, args)).refused, /GROWTH_NOT_FOUND/);
  }
  await db.query('rollback');
  // A publication that is not a simulation can never be settled by its owner here.
  await db.query('begin');
  await db.query('set local session_replication_role=replica');
  await db.query('update growth_publications set simulated=false,simulation_batch=null where id=$1', [pictured]);
  await db.query('set local session_replication_role=origin');
  assert.ok((await run('growth_resolve_target(uuid,jsonb)', [a, await settle({ event: 'published' })])).refused);
  assert.equal((await f.pub(pictured)).state, 'pending');
  await db.query('rollback');
  // Erasing the work for good takes its attempts with it.
  await db.query('begin');
  await erase(db, f, 'artifact', picture);
  assert.equal(await text('select count(*)::int from growth_target_snapshots where work_item_id=$1', picture), 0);
  await db.query('rollback');
  console.log('PASS removed work: state without content, no new submission, still cancelled and settled by its owner alone; only simulations');

  // Emergency stop, then the reversal, with work already saved.
  const draftRequest = await f.cmd(w, 'x', 'edit', { body: '停写前' });
  await db.query('set role service_role');
  await rpc(db, 'growth_platform_save', a, draftRequest);
  await db.query('reset role');
  await db.query(script('stop-writes'));
  await checkAccess(db, OPENED.map(fn), OPENED.filter(s => !WRITES.includes(s)));
  await db.query('begin');
  for (const signature of WRITES) assert.equal((await run(signature, [a, {}])).code, '42501', signature);
  for (const signature of READS) {
    await db.query('savepoint one_read'); // some requests change the brand first
    assert.equal((await run(signature, await valid[fn(signature)]())).refused, undefined, signature);
    await db.query('rollback to savepoint one_read');
  }
  assert.deepEqual((await run('growth_plan_receipt(uuid,uuid,uuid)', valid.growth_plan_receipt())).value, planSaved);
  assert.equal((await run('growth_work_canvas(uuid,uuid,uuid)', [a, b, w])).value.details.find(d => d.targetId === x.id).content.body, '停写前');
  assert.equal((await run('library_grant_write(uuid,jsonb)', valid.library_grant_write())).value.revision, 2);
  // What was submitted before the stop is cancelled and settled for real, and its platform draft is free again.
  for (const event of [null, 'cancelled']) {
    const request = await settle(event && { event });
    await db.query('set local role service_role');
    await rpc(db, event ? 'growth_resolve_target' : 'growth_request_cancel', a, request);
    await db.query('reset role');
  }
  assert.equal((await f.pub(pictured)).state, 'cancelled');
  assert.equal(await rpc(db, 'growth_target_locked', picture, 'instagram'), false);
  await db.query('rollback');
  console.log('PASS stop:', WRITES.length, 'writes refused, reads and receipts answer, saved text kept, earlier submissions cancelled and settled');
  await db.query(script('stop-shared-writes'));
  await checkAccess(db, OPENED.map(fn), READS);
  await db.query(script('rollback'));
  assert.deepEqual(await access(), closed);
  await db.query(script('rollback'));
  assert.deepEqual(await access(), closed);
  await db.query(open);
  assert.deepEqual(await access(), opened);
  await db.query('begin');
  assert.equal((await run('growth_work_canvas(uuid,uuid,uuid)', [a, b, w])).value.details.find(d => d.targetId === x.id).content.body, '停写前');
  await db.query('rollback');
  console.log('PASS reversal returns to the earlier grants, repeats, and reopening finds the same saved work');
} finally { await env.close(); }
