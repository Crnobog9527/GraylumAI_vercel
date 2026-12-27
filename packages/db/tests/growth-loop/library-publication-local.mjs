/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
// Exercise real library writers and growth registration in separate transactions.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { createRequire } from 'node:module';
import { setTimeout as delay } from 'node:timers/promises';
import { localDb, root } from '../runtime-view-perf/local-db.mjs';
import { tools } from './fixtures.mjs';

const { Client } = createRequire(`${root}/package.json`)('pg');
const db = await localDb();
const editor = new Client({ connectionString: `postgres://postgres@${db.address}/perf` });
try {
  await editor.connect();
  const { c, v, member, svc, run, row, job, today } = await tools(db);
  const day = await today();
  // Wait for a real dependency instead of relying on the relative speed of the calls.
  async function overlap(lock, write, finish) {
    await c.query('BEGIN');
    try {
      await lock();
      let finished = false;
      const pending = write().finally(() => { finished = true; });
      const complete = async () => {
        const deadline = Date.now() + 5000;
        while (!await v('SELECT pg_backend_pid()=ANY(pg_blocking_pids($1)) v', [editor.processID])) {
          assert.ok(!finished && Date.now() < deadline, 'library write did not wait for the locked row');
          await delay(10);
        }
        const result = await finish();
        await c.query('COMMIT');
        return result;
      };
      return await Promise.all([pending, complete()]);
    } catch (error) {
      await c.query('ROLLBACK');
      throw error;
    }
  }

  const lockProfile = m => c.query('SELECT 1 FROM profiles WHERE id=$1 FOR UPDATE', [m.a]);
  const outsider = await member();
  for (const action of ['edit', 'publish', 'pin', 'rename']) {
    const m = await member();
    const w = m.seedWork;
    // The erasure fixture leaves this link unset. Real work sessions require it.
    await c.query('UPDATE artifact_projects SET source_project_id=$2 WHERE id=$1', [w, m.seedAccount]);
    // An existing entry exercises rename without an early profile FK check on insertion.
    if (action === 'rename') await svc("SELECT opc_work_ui_change($1,$2,$3,1,'pin') v", [m.a, randomUUID(), w]);
    const revision = action === 'rename' ? 2 : 1;
    const write = (id, actor = m.a) => {
      const args = [actor, id, w, revision];
      if (action === 'edit') return svc("SELECT opc_library_edit($1,$2,'item',$3,$4,$5) v",
        [...args, { title: 'Edited', brief: 'New brief', day }], editor);
      if (action === 'publish') return svc("SELECT opc_publication_ui_change($1,$2,$3,$4,NULL,'published',$5) v",
        [...args, day], editor);
      return svc('SELECT opc_work_ui_change($1,$2,$3,$4,$5,$6) v',
        [...args, action, action === 'rename' ? 'Renamed' : null], editor);
    };
    await assert.rejects(write(randomUUID(), outsider.a), /OPC_DENIED/);
    const publication = action === 'pin' || action === 'rename'
      ? { source: 'job', jobId: await job(m, w, ['instagram']) }
      : { source: 'manual', workItemId: w, connectionId: m.connections.instagram, publishedAt: new Date().toISOString() };
    const input = { ...publication, requestId: randomUUID(), contentVersionId: m.seedContent };
    const register = () => run('record_publication', m, input);
    const id = randomUUID();
    // Hold the profile just as growth_begin does. Registration still needs the project
    // (FOR SHARE) and the item (FK). Both must be available while the editor waits.
    const [result, receipt] = await overlap(
      () => lockProfile(m),
      () => write(id), register);
    assert.equal(result.revision, revision + 1);
    if (action === 'publish') {
      assert.equal(result.status, 'published');
      assert.equal(result.publishedVersion, 1);
    }
    if (action === 'pin' || action === 'rename') assert.equal(result.pinned, true);
    if (action === 'edit' || action === 'rename') {
      const title = action === 'edit' ? 'Edited' : 'Renamed';
      if (action === 'rename') assert.equal(result.displayName, title);
      assert.equal((await row('artifact_projects', w)).work_title, title);
      assert.equal(await v('SELECT title v FROM opc_item_edits WHERE work_item_id=$1', [w]), title);
    }
    const recorded = await row('growth_publications', receipt.publications[0].id);
    assert.equal(recorded.work_item_id, w);
    assert.equal(recorded.content_version_id, m.seedContent);
    assert.deepEqual(await write(id), result);
    assert.deepEqual(await register(), receipt);
    assert.equal(await v('SELECT count(*)::int v FROM growth_publications WHERE work_item_id=$1', [w]), 1);

    // A copy save takes item before profile. The editor must wait without holding
    // the profile, then still reject the stale revision when the save commits.
    await overlap(
      () => c.query('SELECT 1 FROM opc_items WHERE work_item_id=$1 FOR NO KEY UPDATE', [w]),
      () => assert.rejects(write(randomUUID()), /OPC_VERSION_CONFLICT/),
      () => lockProfile(m));
    console.log('PASS:', action, 'with', input.source, 'registration, pinned content, retries and stale writer');
  }

  // The other library targets have no item lock. A registration reads the business
  // and a copy save reads the account FOR SHARE while holding the profile.
  for (const target of ['business', 'account']) {
    const m = await member();
    const business = target === 'business';
    const key = business ? m.business : m.seedAccount;
    const patch = business ? { name: 'Renamed' } : { stage: 'growing' };
    const id = randomUUID();
    const write = request => svc('SELECT opc_library_edit($1,$2,$3,$4,1,$5) v',
      [m.a, request, target, key, patch], editor);
    const [result] = await overlap(() => lockProfile(m), () => write(id), () => business
      ? run('record_publication', m, { source: 'manual', workItemId: m.seedWork,
        connectionId: m.connections.instagram, contentVersionId: m.seedContent, publishedAt: new Date().toISOString() })
      : c.query('SELECT 1 FROM opc_accounts WHERE project_id=$1 FOR SHARE', [key]));
    assert.equal(result.revision, 2);
    assert.deepEqual(await write(id), result);
    await assert.rejects(write(randomUUID()), /OPC_VERSION_CONFLICT/);
    if (business) assert.equal((await row('opc_businesses', key)).name, patch.name);
    else assert.equal(await v('SELECT stage v FROM opc_accounts WHERE project_id=$1', [key]), patch.stage);
    console.log('PASS:', target, 'edit with concurrent read, retries and stale writer');
  }
} finally {
  await editor.end();
  await db.close();
}
