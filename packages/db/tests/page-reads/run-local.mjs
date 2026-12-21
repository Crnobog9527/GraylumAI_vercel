// Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved.
import assert from 'node:assert/strict';
import { localDb, read } from '../runtime-view-perf/local-db.mjs';
import { erase } from '../content-erasure/cases.mjs';

const db = await localDb();
try {
  db.sql(read('packages/db/tests/workspace-positioning/fixture.sql'));
  db.sql(read('packages/db/tests/content-erasure/fixture.sql'));
  db.sql(read('packages/db/tests/page-reads/cases.sql'));
  const { client } = db;
  const actor = (await client.query('SELECT ws_test.actor() AS id')).rows[0].id;
  const seed = async () => (await client.query('SELECT d7_test.artifacts($1) AS f', [actor])).rows[0].f;
  const source = await seed();
  await seed();
  await client.query(`INSERT INTO opc_work_ui(actor_id,work_item_id,display_name,pinned,revision)
    VALUES($1,$2,'pinned fixture',true,7)`, [actor, source.workItem]);
  await client.query(`INSERT INTO opc_publication_ui(actor_id,work_item_id,published_date,published_version,status,revision)
    VALUES($1,$2,'2026-12-01',2,'published',3)`, [actor, source.workItem]);

  // Count the SQL actually issued to enrich every item. The old loop issues two UI
  // SELECTs per item even on a fresh build; a single set query enriches both items.
  await client.query(`LOAD 'auto_explain'; SET auto_explain.log_level='notice'; SET auto_explain.log_format='json';
    SET auto_explain.log_nested_statements=on; SET auto_explain.log_min_duration=0`);
  let uiQueries = 0;
  function countUI(notice) {
    const at = notice.message.indexOf('plan:\n{');
    if (at < 0) return;
    const statement = JSON.parse(notice.message.slice(at + 6))['Query Text'];
    if (/\b(?:FROM|JOIN)\s+(?:public\.)?opc_(?:publication|work)_ui\b/i.test(statement)) uiQueries++;
  }
  const library = async () => (await client.query('SELECT opc_library($1) AS v', [actor])).rows[0].v;
  client.on('notice', countUI);
  const before = await library();
  client.off('notice', countUI);
  await client.query('SET auto_explain.log_min_duration=-1');
  assert.equal(uiQueries, 1, 'per-item queries for display and publication metadata');
  const accounts = result => result.businesses.flatMap(b => b.accounts);
  const accountFor = result => accounts(result).find(a => a.items.some(i => i.workItemId === source.workItem));
  const itemFor = result => accountFor(result).items.find(i => i.workItemId === source.workItem);
  const item = itemFor(before);
  assert.equal(accounts(before).length, 2);
  assert.equal(accountFor(before).sourceVersionId, source.version);
  assert.equal(item.chatName, 'pinned fixture');
  assert.equal(item.pinned, true);
  assert.equal(item.uiRevision, 7);
  assert.deepEqual(item.publication, {
    status: 'published', plannedDate: null, publishedDate: '2026-12-01', publishedVersion: 2, revision: 3,
  });
  assert.equal((await erase(client, source, 'artifact', source.project)).status, 'deleted');
  const after = await library();
  assert.deepEqual(accounts(after).map(a => a.projectId), accounts(before).map(a => a.projectId));
  assert.equal(accountFor(after).sourceVersionId, null);
  assert.equal(accountFor(after).profile, null);
  assert.equal(itemFor(after).brief, null);
  assert.equal(itemFor(after).sourceAvailable, false);
  assert.equal(itemFor(after).content[0].body, 'D7_INDEPENDENT_SAVED_BODY');
  assert.deepEqual(itemFor(after).publication, item.publication);
  console.log('PASS: page read results, live authorization, ordering, bounded checks and set-based enrichment');
} finally {
  await db.close();
}
