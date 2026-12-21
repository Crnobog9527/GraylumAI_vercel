/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { read } from '../runtime-view-perf/local-db.mjs';
import { checkSimulation } from './simulation.mjs';
import { erase } from '../content-erasure/cases.mjs';

export async function checkPreparations(db, actor, other, report) {
  const c = db.client;
  const value = async (sql, args = []) => (await c.query(sql, args)).rows[0]?.v;
  assert.equal(await value("SELECT value v FROM system_settings WHERE key='avatar_video_enabled'"), false);
  const fn = 'avatar_video_prepare(uuid,uuid,uuid,uuid,text,text,text)';
  for (const role of ['anon', 'authenticated', 'service_role']) {
    assert.equal(await value("SELECT has_function_privilege($1,$2,'execute') v", [role, fn]), role === 'service_role');
    for (const priv of ['SELECT','INSERT','UPDATE','DELETE']) {
      assert.equal(await value("SELECT has_table_privilege($1,'avatar_video_preparations',$2) v", [role, priv]), false);
    }
  }
  await c.query(read('packages/db/tests/content-erasure/fixture.sql'));
  const art = await value('SELECT d7_test.artifacts($1) v', [actor]);
  const sql = "SELECT avatar_video_prepare($1,$2,$3,$4,'photo',$5,'9:16') v";
  const args = [actor, randomUUID(), art.workItem, art.content, 'turbo'];
  const credits = () => value('SELECT credits v FROM profiles WHERE id=$1', [actor]);
  const before = await credits();
  await assert.rejects(value(sql,args), /AVATAR_DENIED/);
  await c.query("UPDATE profiles SET membership_level='pro' WHERE id IN ($1,$2)", [actor, other]);
  await assert.rejects(value(sql,[other,...args.slice(1)]), /AVATAR_SCRIPT_CHANGED/);
  await assert.rejects(value(sql,[...args.slice(0,4),'bad']), e => e.code === '23514');
  await c.query('INSERT INTO opc_work_ui(actor_id,work_item_id,archived) VALUES($1,$2,true)', [actor,art.workItem]);
  await assert.rejects(value(sql,args), /AVATAR_SCRIPT_CHANGED/);
  await c.query('UPDATE opc_work_ui SET archived=false,deleted=true WHERE actor_id=$1 AND work_item_id=$2', [actor,art.workItem]);
  await assert.rejects(value(sql,args), /AVATAR_SCRIPT_CHANGED/);
  await c.query('UPDATE opc_work_ui SET deleted=false WHERE actor_id=$1 AND work_item_id=$2', [actor,art.workItem]);
  const concurrent = new c.constructor({ connectionString: 'postgres://postgres@' + db.address + '/' + c.database });
  await concurrent.connect();
  try {
    await concurrent.query('SET ROLE service_role');
    await c.query('SET ROLE service_role');
    const pair = await Promise.all([value(sql,args), concurrent.query(sql,args).then(r => r.rows[0].v)]);
    assert.deepEqual(pair.map(x => x.created).sort(), [false,true]);
    for (const result of pair) assert.deepEqual(result, { created: result.created, seconds: 7, rate: 15, estimatedCredits: 105 });
    assert.equal((await value(sql,args)).created,false);
    await assert.rejects(value(sql,[...args.slice(0,4),'standard']), /AVATAR_REQUEST_REUSED/);
  } finally {
    await concurrent.end();
    await c.query('RESET ROLE');
  }
  const count = () => value('SELECT count(*)::int v FROM avatar_video_preparations WHERE actor_id=$1', [actor]);
  assert.equal(await count(),1);
  const newer = await value(`INSERT INTO opc_content_versions(actor_id,work_item_id,kind,version,status,body,request_id)
    VALUES($1,$2,'script',2,'final','　口播稿🎬　',gen_random_uuid()) RETURNING id v`, [actor,art.workItem]);
  await assert.rejects(value(sql,[actor, randomUUID(), ...args.slice(2)]), /AVATAR_SCRIPT_CHANGED/);
  await c.query("UPDATE profiles SET membership_level='gold' WHERE id=$1", [actor]);
  const gold = [actor, randomUUID(), art.workItem, newer, 'standard'];
  assert.deepEqual(await value(sql,gold), { created: true, seconds: 1, rate: 30, estimatedCredits: 30 });
  assert.equal(await credits(),before);
  assert.equal(await count(),2);
  await checkSimulation(db, actor, other, gold, report);
  assert.equal(await credits(),before);
  const independent = await value('SELECT d7_test.artifacts($1) v', [other]);
  const kept = [other, randomUUID(), independent.workItem, independent.content, 'turbo'];
  assert.equal((await value(sql,kept)).created,true);
  // content_erasure_scope erases all versions of this work item's script together.
  await erase(c, {actor}, 'content', art.content);
  assert.equal(await count(),0);
  await assert.rejects(value(sql,gold), /AVATAR_SCRIPT_CHANGED/);
  assert.equal((await value(sql,kept)).created,false);
  report.checks.push('preparation defaults off, service only, actor and latest final, duplicate/race, conflicts, no debit, content erasure');
}
