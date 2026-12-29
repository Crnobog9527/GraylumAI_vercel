/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { localDb, read } from '../runtime-view-perf/local-db.mjs';
import { rpc } from '../erasure-b2a/cases.mjs';
import { erase } from '../content-erasure/cases.mjs';
import { dedupeHandoffResults } from '../../../api/src/services/opc/handoff-view.ts';
import { v2 } from './recovery-fixture.mjs';

export async function run(db) {
  await db.query(read('packages/db/tests/erasure-b2a/fixture.sql'));
  await db.query(read('packages/db/tests/content-erasure/fixture.sql')
    .replace("gen_random_uuid(),'{}',repeat('b'",`gen_random_uuid(),'{"files":[{"path":"report.md"}]}',repeat('b'`));
  const f = await v2(db);
  const { a, b, act, get, write } = f;
  const w = await f.create('x', { x: 'article', instagram: 'image_text' });
  const canvas = (wid = w) => rpc(db, 'growth_work_canvas', a, b, wid);
  const detail = async (p) => (await canvas()).details.find(row => row.targetId === p.id);
  const edit = async (fields, view = null) => {
    const { shared, view: { manifestRevision } } = view ?? await canvas();
    return write('edit_shared', { workItemId: w, manifestRevision, previewHash: shared.previewHash, fields });
  };
  const first = await canvas();
  assert.equal(first.choices.length, 2);
  for (const args of [[randomUUID(), b, w], [a, randomUUID(), w], [a, b, randomUUID()]]) {
    await assert.rejects(rpc(db, 'growth_work_canvas', ...args), /GROWTH_NOT_FOUND/);
  }
  for (const role of ['anon', 'authenticated', 'service_role']) {
    const { n } = await f.one(`select count(*)::int n from pg_proc where proname in
      ('growth_review_fields','growth_edit_shared','growth_work_canvas') and has_function_privilege($1,oid,'execute')`, role);
    assert.equal(n, 0);
  }
  await edit({ title: '开头', description: '手册', body: '共用一' });
  await assert.rejects(edit({ title: '迟到' }, first), /GROWTH_VERSION_CONFLICT/);
  assert.equal((await canvas()).shared.body, '共用一');
  console.log('PASS canvas read access, grants, shared edit and stale edit');
  const x = await get(w, 'x');
  const ig = await get(w, 'instagram');
  const sync = (targets, view) => write('sync_versions', {
    workItemId: w, manifestRevision: view.view.manifestRevision, bodyId: view.shared.bodyId, copyId: view.shared.copyId, targets,
  });
  const row = (t, fields, keep = []) => ({ targetId: t.id, targetRevision: t.revision, selectedId: t.selected_id, fields, keep });
  const initial = await canvas();
  await sync([row(x, ['body', 'title', 'description']), row(ig, ['body'])], initial);
  assert.equal((await detail(x)).content.body, '共用一');
  await act(w, 'instagram', 'edit', { title: '独有标题' });
  await act(w, 'x', 'final');
  const stale = await f.conf(w, 'x');
  await edit({ body: '共用二' });
  assert.deepEqual((await detail(x)).content.outdated, ['body']);
  await assert.rejects(f.fire(stale), /GROWTH_VERSION_CONFLICT/);
  assert.equal((await canvas()).view.targets.find(t => t.platform === 'x').confirmation, null);
  await act(w, 'x', 'fork');
  await assert.rejects(act(w, 'x', 'final'), /GROWTH_VERSION_CONFLICT/);
  const before = await canvas();
  const x2 = await get(w, 'x');
  const ig2 = await get(w, 'instagram');
  await assert.rejects(sync([row(x2, ['body']), row(ig2, ['title'], ['body', 'description'])], before), /GROWTH_INPUT_INVALID/);
  assert.deepEqual(await get(w, 'x'), x2);
  await sync([row(x2, ['body']), row(ig2, [], ['body'])], before);
  assert.equal((await detail(x)).content.body, '共用二');
  assert.equal((await detail(ig)).content.body, '共用一');
  assert.equal((await detail(ig)).content.title, '独有标题');
  assert.deepEqual((await detail(ig)).content.outdated, []);
  await act(w, 'x', 'final');
  const { publicationId } = await f.fire(await f.conf(w, 'x'));
  await edit({ body: '共用三' });
  assert.equal((await f.receipt(publicationId)).body, '共用二');
  assert.equal((await canvas()).receipts.attempts[0].publicationId, publicationId);
  assert.deepEqual((await detail(ig)).content.outdated, ['body']);
  console.log('PASS selective first drafts, manual, explicit keep, late submit, locked receipt');
  const asset = await f.media(w, 'instagram');
  assert.deepEqual((await detail(ig)).media[0].asset, asset);
  await act(w, 'instagram', 'edit', {}, { assets: [asset] });
  await db.query('update library_item_scopes set revision=revision+1,access_revision=access_revision+1 where document_id=$1', [asset.id]);
  assert.equal((await detail(ig)).content, null);
  assert.equal((await detail(ig)).canReplaceMedia, true);
  await f.delChat(await f.sess(w, 'shared'));
  assert.ok((await canvas()).reopenShared);
  assert.equal((await canvas()).shared, null);
  console.log('PASS revoked media hidden, shared reopen, frozen target');
  const short = await f.create('x', { x: 'article' });
  const editCopy = async fields => write('edit_shared', { workItemId: short, manifestRevision: await f.man(short),
    previewHash: (await canvas(short)).shared.previewHash, fields });
  await editCopy({ title: '标题', description: '原简介' });
  await act(short, 'x', 'edit', { body: '独立正文' });
  await f.sync(short, [['x', ['description'], ['body', 'title']]]);
  await act(short, 'x', 'final');
  await editCopy({ title: '只改标题' });
  assert.ok((await canvas(short)).view.targets[0].confirmation);
  await editCopy({ description: '改简介' });
  assert.deepEqual((await canvas(short)).details[0].content.outdated, ['description']);
  console.log('PASS packaging changes affect only relevant fields');
  const video = await f.create('youtube', { youtube: 'video' });
  const save = async () => write('edit_shared', { workItemId: video, manifestRevision: await f.man(video),
    fields: { body: '手改脚本' }, previewHash: (await canvas(video)).shared.previewHash });
  await assert.rejects(save(), /GROWTH_SCRIPT_REQUIRED/);
  await f.share(video, null, ['generate']);
  await save();
  assert.equal((await canvas(video)).shared.simulated, true);
  console.log('PASS simulation origin remains mandatory and visible');
  await erasedHandoffs(db, f);
}

async function erasedHandoffs(db, f) {
  const { a, b, draft, write } = f;
  const slotId = await f.addSlot({ platforms: ['x'], title: '旧流程' });
  const bindingId = (await f.inv()).accounts.find(row => row.platform === 'x').bindingId;
  const { workItemId: legacy } = await write('start_work', {
    platform: 'x', bindingId, slotId, expectedRevision: 1, title: '旧流程',
  });
  const parent = await f.create('x', { x: 'article' }, '派生来源');
  await f.act(parent, 'x', 'edit', { body: '独立正文' });
  const target = await f.get(parent, 'x');
  const child = { primary: 'x', forms: { x: 'article' }, title: '新作品' };
  const { previewHash } = await f.prepare({ businessId: b, ...child });
  const { workItemId: derived } = await write('derive_work', {
    workItemId: parent, manifestRevision: await f.man(parent), targetId: target.id,
    targetRevision: target.revision, versionId: target.selected_id, action: 'copy',
    child: { ...child, previewHash },
  });

  const before = await rpc(db, 'opc_query', a, draft);
  for (const [removed, survivor] of [[legacy, parent], [parent, legacy]]) {
    const original = before.handoffs.find(h => h.result?.some(row => row.workItemId === removed));
    assert.ok(original);
    await db.query('begin');
    try {
      await erase(db, { actor: a }, 'artifact', removed);
      const raw = await rpc(db, 'opc_query', a, draft);
      const receipt = data => data.handoffs.find(h => h.requestId === original.requestId);
      assert.equal(receipt(raw).result, null);
      const view = dedupeHandoffResults(raw);
      assert.equal(view.draftId, draft);
      assert.deepEqual(view.information, before.information);
      assert.deepEqual(receipt(view).result, []);
      const ids = view.handoffs.flatMap(h => h.result.map(row => row.workItemId));
      assert.ok(ids.includes(survivor) && ids.includes(derived) && !ids.includes(removed));
      if (removed === parent) assert.equal((await rpc(db, 'growth_work_canvas', a, b, derived)).source, null);
      console.log('PASS positioning and other works survive erasure of', removed === parent ? 'source' : 'legacy work');
    } finally {
      await db.query('rollback');
    }
  }
}

if (process.argv[1] === import.meta.filename) {
  const env = await localDb();
  try { await run(env.client); } finally { await env.close(); }
}
