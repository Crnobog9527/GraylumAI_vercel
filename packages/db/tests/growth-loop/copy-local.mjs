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
  const chooseType = (id, type) => c.query(`INSERT INTO opc_item_edits(work_item_id,title,brief,day,content_type)
    VALUES($1,'Draft','Brief',current_date,$2)`, [id, type]);
  await chooseType(workItemId, 'video');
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
  const undecided = await work(m);
  await save({ workItemId: undecided, expectedVersion: 0, description: 'Only a description' });
  await chooseType(undecided, 'article');
  assert.equal((await read(m, undecided)).copy.title, '');
  await refused(chooseType(m.seedWork, 'article'), 'OPC_LIBRARY_INVALID');
  await c.query('UPDATE opc_businesses SET archived_at=now() WHERE id=$1', [m.business]);
  await refused(save(input), 'GROWTH_NOT_FOUND');
  await refused(save({ ...input, requestId: randomUUID(), expectedVersion: 1 }), 'GROWTH_NOT_FOUND');
  await c.query('UPDATE opc_businesses SET archived_at=NULL WHERE id=$1', [m.business]);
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
  // A long manuscript already exists. Eleven changes of title must not bring it, the description or earlier versions back.
  await c.query(`INSERT INTO opc_content_versions(actor_id,work_item_id,kind,version,status,body,request_id)
    VALUES($1,$2,'script',2,'draft',repeat('x',16000),gen_random_uuid())`, [m.a, m.seedWork]);
  const description = 'd'.repeat(5000);
  const base = await save({ workItemId: m.seedWork, expectedVersion: 1, description });
  const sizes = [];
  const replay = { requestId: randomUUID(), workItemId: m.seedWork, expectedVersion: base.version, title: 'Title 0' };
  for (let i = 0; i < 11; i++) {
    const patch = i === 0 ? replay : { requestId: randomUUID(), workItemId: m.seedWork, title: 'Title ' + i, expectedVersion: base.version + i };
    const receipt = await save(patch);
    assert.equal(receipt.version, patch.expectedVersion + 1);
    assert.deepEqual(Object.keys(receipt).sort(), ['id', 'version']);
    sizes.push(Buffer.byteLength(JSON.stringify(receipt)));
    if (i === 0) {
      await refused(save({ ...patch, description: '' }), 'GROWTH_REQUEST_REUSED');
      assert.deepEqual(await save(patch), receipt);
    }
  }
  assert.ok(Math.max(...sizes) < 80);
  const latest = (await read(m, m.seedWork)).copy;
  assert.deepEqual([latest.title, latest.description], ['Title 10', description]);
  assert.equal((await read(m, m.seedWork, 2)).copy.title, 'Second');
  const cleared = await save({ workItemId: m.seedWork, expectedVersion: latest.version, description: '' });
  assert.deepEqual((await read(m, m.seedWork)).copy, { ...cleared, title: 'Title 10', description: '' });
  await refused(save({ workItemId: m.seedWork, expectedVersion: cleared.version, title: '' }), 'GROWTH_INPUT_INVALID');
  await c.query("UPDATE growth_requests SET created_at=now()-interval '31 days' WHERE actor_id=$1 AND request_id=$2", [m.a, replay.requestId]);
  await save({ workItemId: m.seedWork, expectedVersion: cleared.version, title: 'Later' });
  assert.equal(await v('SELECT count(*)::int v FROM growth_requests WHERE request_id=$1', [replay.requestId]), 0);
  assert.equal((await save(replay)).version, base.version + 1);
  await refused(save({ ...replay, title: 'different' }), 'GROWTH_REQUEST_REUSED');
  const legacy = await library();
  assert.ok(JSON.stringify(legacy).includes('x'.repeat(16000)));
  assert.equal(await v("SELECT count(*)::int v FROM opc_content_versions WHERE work_item_id=$1 AND kind='script'", [m.seedWork]), 2);
  console.log({ sizes, libraryBytes: Buffer.byteLength(JSON.stringify(legacy)) });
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
