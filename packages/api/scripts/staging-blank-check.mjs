/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
// Run with node --import tsx scripts/staging-blank-check.mjs --local-only from packages/api.
// Each SQL file is sent as a single command. Only a new disposable PostgreSQL container can be used.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { localDb } from '../../db/tests/runtime-view-perf/local-db.mjs';
import { makePackage } from '../src/services/__tests__/fixtures/artifacts.ts';
import { packageHashPayload } from '../src/services/skills/loader.ts';
import { stagingBlankSql } from '../src/scripts/stagingBlank.ts';

assert.equal(process.argv[2], '--local-only');
const db = await localDb();
try {
  const c = db.client;
  const actor = randomUUID(), user = randomUUID();
  await c.query("INSERT INTO profiles(id,role) VALUES($1,'admin'),($2,'user')", [actor, user]);
  const generate = (action, id = actor) => stagingBlankSql(action, id, 'gvcpmcunmfrbxuwimxfa');
  async function run(sql) {
    try {
      const results = await c.query(sql);
      return results.at(-1).rows[0].status;
    } catch (error) {
      await c.query('ROLLBACK');
      throw error;
    }
  }
  const register = generate('register'), withdraw = generate('withdraw'), status = generate('status');
  assert.equal(await run(status), '未登记');
  assert.equal(await run(withdraw), '未登记');
  for (const action of ['register', 'withdraw', 'status']) {
    await assert.rejects(run(generate(action, user)), /需要测试站已有的管理员/);
  }
  assert.equal(await run(status), '未登记');
  // Fill the registry with independent synthetic entries so the real capacity guard fires after the provisional inserts.
  const other = makePackage(), moduleId = randomUUID();
  await c.query("INSERT INTO skills(id,skill_key,created_by) VALUES($1,'capacity-fixture',$2)", [other.id, actor]);
  await c.query("INSERT INTO modules(id,title,skill_id) VALUES($1,'capacity fixture',$2)", [moduleId, other.id]);
  await c.query('SELECT atomic_publish_skill_package($1,$2,$3,$4,0,$5,$6,$7)',
    [other.id, actor, other.revisionId, other.requestId, other.descriptor, packageHashPayload(other.descriptor), JSON.stringify(other.files)]);
  await c.query(`INSERT INTO artifact_workflows(id,module_id,skill_id,revision_id,workflow,label,enabled)
    SELECT 'capacity-'||n,$1,$2,$3,'{}','fixture',true FROM generate_series(1,100) n`, [moduleId, other.id, other.revisionId]);
  await assert.rejects(run(register), /登记数达到上限/);
  assert.equal(await run(status), '未登记');
  await c.query('UPDATE artifact_workflows SET enabled=false WHERE module_id=$1', [moduleId]);
  for (const sql of [register, register, withdraw, withdraw, register]) {
    const expected = sql === register ? '已启用' : '已撤回';
    assert.equal(await run(sql), expected);
    assert.equal(await run(status), expected);
  }
  const versions = await c.query("SELECT count(*) FROM skill_packages p JOIN skills s ON s.id=p.skill_id WHERE s.skill_key='sim-blank-seven'");
  assert.equal(versions.rows[0].count, '1');
  await assert.rejects(run(withdraw.replace('目标、内容与受众', '其他内容')), /已有登记与模拟模板不符/);
  assert.equal(await run(status), '已启用');
  await c.query("UPDATE modules SET title='another template' WHERE id=(SELECT module_id FROM artifact_workflows WHERE id='sim-blank-seven')");
  for (const sql of [register, withdraw, status]) await assert.rejects(run(sql), /已有登记与模拟模板不符/);
  const state = await c.query(`SELECT enabled, title FROM artifact_workflows
    JOIN modules ON modules.id=module_id WHERE artifact_workflows.id='sim-blank-seven'`);
  assert.deepEqual(state.rows, [{ enabled: true, title: 'another template' }]);
  console.log('通过：管理员校验、满额回滚、登记两次、撤回两次、再登记、单一版本、模板指纹冲突、同名异物拒绝。');
} finally {
  await db.close();
}
