/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { createRequire } from 'node:module';
import { localDb, root } from '../runtime-view-perf/local-db.mjs';
import { tools } from './fixtures.mjs';

const db = await localDb();
try {
  const { v, c, svc, member, work, run, refused, erase, row } = await tools(db);
  const m = await member(), other = await member();
  const workItemId = await work(m, 'no script yet', 'youtube');
  const read = (user, id, version = null) => svc('SELECT growth_work_copy($1,$2,$3,$4) v', [user.a, user.business, id, version]);
  const input = { workItemId, requestId: randomUUID(), expectedVersion: 0, title: 'First', description: '' };
  const save = (p, client) => run('save_copy', m, p, client);
  assert.deepEqual(await read(m, workItemId), { copy: null });
  const first = await save(input);
  assert.equal(first.version, 1);
  assert.deepEqual(await save(input), first);
  await refused(save({ ...input, title: 'different' }), 'GROWTH_REQUEST_REUSED');
  await refused(save({ ...input, requestId: randomUUID() }), 'GROWTH_VERSION_CONFLICT');
  await refused(save({ ...input, workItemId: other.seedWork, requestId: randomUUID() }), 'GROWTH_NOT_FOUND');
  await refused(read(other, workItemId), 'GROWTH_NOT_FOUND');
  await refused(read({ ...m, business: other.business }, workItemId), 'GROWTH_NOT_FOUND');
  await refused(read(m, workItemId, 2), 'GROWTH_NOT_FOUND');
  const next = { workItemId, expectedVersion: 1, title: 'Second', description: 'Updated' };
  const { Client } = createRequire(root + '/package.json')('pg');
  const second = new Client({ connectionString: 'postgres://postgres@' + db.address + '/perf' });
  await second.connect();
  try {
    const race = await Promise.allSettled([save(next), save({ ...next, title: 'Other' }, second)]);
    assert.deepEqual(race.map(x => x.status).sort(), ['fulfilled', 'rejected']);
    assert.match(race.find(x => x.status === 'rejected').reason.message, /GROWTH_VERSION_CONFLICT/);
    const same = { ...next, requestId: randomUUID(), expectedVersion: 2 };
    const both = await Promise.all([save(same), save(same, second)]);
    assert.deepEqual(both[0], both[1]);
  } finally { await second.end(); }
  assert.equal((await read(m, workItemId)).copy.version, 3);
  assert.deepEqual((await read(m, workItemId, 1)).copy, { id: first.id, version: 1, title: 'First', description: '' });
  assert.deepEqual(await save(input), first);
  const library = () => svc('SELECT opc_library($1) v', [m.a]);
  const old = await library();
  const withScript = await save({ ...next, workItemId: m.seedWork, expectedVersion: 0 });
  assert.deepEqual(await library(), old);
  assert.equal((await row('opc_content_versions', m.seedContent)).body, 'D7_INDEPENDENT_SAVED_BODY');
  assert.equal((await read(m, m.seedWork)).copy.id, withScript.id);
  assert.equal(await v("SELECT count(*)::int v FROM growth_requests WHERE actor_id=$1 AND result::text LIKE '%Updated%'", [m.a]), 0);
  await erase(m, workItemId);
  await refused(read(m, workItemId), 'GROWTH_WORK_DELETED');
  await refused(save(input), 'GROWTH_WORK_DELETED');
  const gone = await row('opc_content_versions', first.id);
  assert.ok(gone.erased_at && gone.title === null && gone.body === null);
  await c.query('UPDATE bill2_drafts SET revoked=true WHERE id IN (SELECT draft_id FROM opc_draft_businesses WHERE business_id=$1)', [m.business]);
  await refused(read(m, m.seedWork), 'GROWTH_NOT_FOUND');
  await refused(save({ ...next, workItemId: m.seedWork }), 'GROWTH_NOT_FOUND');
  console.log('Work copy versions, concurrency, ownership, erasure and legacy content passed');
} finally { await db.close(); }
