/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
// Saving a revision must not deadlock a publication referring to the previous version.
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
  const { c, v, svc, member, run, row } = await tools(db);
  const m = await member();
  const article = randomUUID();
  await c.query(`INSERT INTO artifact_projects(id,actor_id,module_id,skill_id,account,work_title,current_version,source_project_id)
    SELECT $1,actor_id,module_id,skill_id,'article','Article',0,$2 FROM artifact_projects WHERE id=$3`,
  [article, m.accounts.instagram, m.seedWork]);
  await c.query(`WITH plan AS (
    INSERT INTO opc_plans(draft_id,version,source_version_id,request_id,request,body)
    SELECT draft_id,2,source_version_id,gen_random_uuid(),request,jsonb_build_array(jsonb_build_object('id',$1::uuid,'contentType','article'))
    FROM opc_plans WHERE id=(SELECT plan_id FROM opc_items WHERE work_item_id=$2) RETURNING id,source_version_id)
    INSERT INTO opc_items(work_item_id,plan_id,item_key,account_project_id,source_version_id,brief,day)
    SELECT $1,id,$1,$3,source_version_id,'B',current_date FROM plan`, [article, m.seedWork, m.accounts.instagram]);
  await c.query(`INSERT INTO runtime_sessions(actor_id,scope,start_request_id,start_payload)
    VALUES($1,jsonb_build_object('kind','work_item','projectId',$2::uuid,'workItemId',$3::uuid),gen_random_uuid(),'{}')`,
  [m.a, m.accounts.instagram, article]);
  const save = (id, base, body, client = editor) => svc(
    "SELECT opc_content_manual_save($1,$2,$3,$4,$5,'brief','final','Article',$6) v",
    [m.a, article, id, base?.version ?? 0, base?.id ?? null, body], client);
  // Only release the first transaction once the other connection is actually waiting.
  const finish = async action => {
    const deadline = Date.now() + 5000;
    while (!await v('SELECT pg_backend_pid()=ANY(pg_blocking_pids($1)) v', [editor.processID])) {
      assert.ok(Date.now() < deadline, 'second connection did not reach the locked row');
      await delay(10);
    }
    const result = await action();
    await c.query('COMMIT');
    return result;
  };
  const overlap = async (start, compete, complete) => {
    await c.query('BEGIN');
    try {
      const initial = await start();
      const [result, other] = await Promise.all([compete(), finish(complete)]);
      return { initial, result, other };
    } catch (error) {
      await c.query('ROLLBACK');
      throw error;
    }
  };

  // Changing an article into a video must wait for the first save, then see the saved body.
  const { initial: first } = await overlap(
    () => save(randomUUID(), null, 'Original', c),
    () => assert.rejects(svc("SELECT opc_library_edit($1,$2,'item',$3,1,$4) v", [m.a, randomUUID(), article,
      { title: 'Video', brief: 'Brief', day: '2026-12-27', contentType: 'video' }], editor), /OPC_LIBRARY_INVALID/),
    () => undefined);
  assert.equal(await v('SELECT opc_item_content_type($1) v', [article]), 'article');
  const edit = randomUUID();
  const publication = { source: 'manual', requestId: randomUUID(), workItemId: article, contentVersionId: first.id,
    connectionId: m.connections.instagram, publishedAt: new Date(Date.now() - 60_000).toISOString() };

  // Pause after growth_begin's profile lock. Wait for the real editor to reach its FK
  // check, then let the publication take a key-share lock on the same item.
  const { result: second, other: receipt } = await overlap(
    () => c.query('SELECT 1 FROM profiles WHERE id=$1 FOR UPDATE', [m.a]),
    () => save(edit, first, 'Revised'),
    () => run('record_publication', m, publication));
  assert.equal(second.version, 2);
  assert.equal(second.body, 'Revised');
  assert.equal((await row('opc_content_versions', first.id)).body, 'Original');
  assert.equal((await row('growth_publications', receipt.publications[0].id)).content_version_id, first.id);
  assert.deepEqual(await save(edit, first, 'Revised'), second);
  assert.deepEqual(await run('record_publication', m, publication), receipt);
  assert.equal(await v('SELECT count(*)::int v FROM growth_publications WHERE work_item_id=$1', [article]), 1);

  // Writers based on the same version must still exclude each other.
  const edits = await Promise.allSettled([save(randomUUID(), second, 'A'), save(randomUUID(), second, 'B', c)]);
  assert.equal(edits.filter(r => r.status === 'fulfilled').length, 1);
  assert.match(edits.find(r => r.status === 'rejected').reason.message, /OPC_VERSION_CONFLICT/);
  assert.equal(await v("SELECT count(*)::int v FROM opc_content_versions WHERE work_item_id=$1 AND kind='brief'", [article]), 3);
  console.log('PASS: type change, concurrent publication and manual save, pinned version, retries and competing edits');
} finally {
  await editor.end();
  await db.close();
}
