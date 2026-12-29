/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
import assert from 'node:assert/strict';
import { localDb, read } from '../runtime-view-perf/local-db.mjs';
import { rpc } from '../erasure-b2a/cases.mjs';
import { v2 } from './recovery-fixture.mjs';

export async function run(db) {
  await db.query(read('packages/db/tests/erasure-b2a/fixture.sql'));
  await db.query(read('packages/db/tests/content-erasure/fixture.sql')
    .replace("gen_random_uuid(),'{}',repeat('b'", `gen_random_uuid(),'{"files":[{"path":"report.md"}]}',repeat('b'`));
  const f = await v2(db);
  const { a, b, one } = f;
  const ids = [];
  for (let i = 0; i < 100; i++) ids.push(await f.create('x', { x: 'article' }, '作品' + i));
  const edit = async (i, body) => {
    await f.act(ids[i], 'x', 'edit', { body });
    return (await f.get(ids[i], 'x')).selected_id;
  };
  const first = await edit(0, '第一版');
  const second = await edit(1, '另一件');
  const calls = async name => Number((await one(
    'select calls from pg_stat_xact_user_functions where funcid=$1::regprocedure', name))?.calls ?? 0);
  const measure = async (label, query) => {
    const fn = 'growth_platform_allowed(uuid,uuid)';
    const before = await calls(fn);
    const start = performance.now();
    const value = await query();
    const elapsed = Math.round(performance.now() - start);
    const checks = await calls(fn) - before;
    console.log(label, { elapsed, checks });
    return { value, checks };
  };
  const summary = () => rpc(db, 'growth_work_summary', a, b, null, false);
  const source = id => rpc(db, 'growth_work_source', a, b, id);
  const canvas = async id => (await rpc(db, 'growth_work_canvas', a, b, id)).source;
  await db.query('begin');
  try {
    await db.query('savepoint direct');
    for (let i = 0; i < 3; i++) await f.create('x', { x: 'article' }, '直建' + i);
    await measure('base summary', () => rpc(db, 'growth_summary', a, b, null, true));
    const direct = await measure('103 direct works, 2 versions', summary);
    assert.equal(direct.value.independentWorks.length, 103);
    assert.ok(direct.value.independentWorks.every(row => row.source === null));
    await db.query('rollback to direct');

    // Two different source versions of one work plus another parent. Other versions must never be checked.
    const third = await edit(0, '第二版');
    await db.query(`insert into growth_platform_versions(id,actor_id,business_id,work_item_id,account_project_id,
      platform,target_id,version,previous_id,binding_id,brand_version_id,form,status,title,body,description,manual,
      dependencies,assets,reason,simulated,request_id)
      select gen_random_uuid(),actor_id,business_id,work_item_id,account_project_id,platform,target_id,
        version+n,id,binding_id,brand_version_id,form,status,title,body,description,manual,dependencies,assets,reason,
        simulated,gen_random_uuid() from growth_platform_versions cross join generate_series(1,100) n where id=$1`, [third]);
    const versions = [first, second, third];
    const actions = ['copy', 'angle', 'split'];
    const children = ids.slice(60);
    await db.query(`update growth_work_origins o set parent_work_id=v.work_item_id,parent_version_id=v.id,derivation=x.action
      from unnest($1::uuid[],$2::uuid[],$3::text[]) x(child,version_id,action)
      join growth_platform_versions v on v.id=x.version_id where o.work_item_id=x.child`,
    [children, children.map((_, i) => versions[i % 3]), children.map((_, i) => actions[i % 3])]);
    assert.equal((await one('select count(*)::int n from growth_platform_versions where business_id=$1', b)).n, 103);
    const single = await measure('single source', () => source(children[0]));
    assert.equal(single.value.workItemId, ids[0]);
    const plain = await measure('single direct work', () => source(ids[2]));
    const actor = 'publish_monitor_actor_open(uuid)';
    const visible = 'growth_schedule_visible(uuid,uuid,uuid)';
    const beforeActor = await calls(actor);
    const beforeVisible = await calls(visible);
    const mixed = await measure('100 works, 40 derived, 103 versions', summary);
    assert.equal(single.checks, 1);
    assert.equal(direct.checks, 0);
    assert.equal(plain.checks, 0);
    assert.equal(await calls(actor) - beforeActor, 1);
    assert.equal(await calls(visible) - beforeVisible, ids.length);
    assert.equal(mixed.checks, versions.length);
    const rows = mixed.value.independentWorks;
    assert.equal(rows.length, 100);
    assert.equal(rows.filter(row => row.source).length, 40);
    for (const [i, id] of children.entries()) {
      const parent = i % 3 === 1 ? 1 : 0;
      const actual = rows.find(row => row.workItemId === id).source;
      assert.deepEqual(actual, { workItemId: ids[parent], title: '作品' + parent, action: actions[i % 3] });
      if (i < 3) assert.deepEqual(await canvas(id), actual);
    }

    // Revoking one version must not hide another version of the same source work.
    await db.query(`update growth_platform_versions set erased_at=now(),title=null,body=null,description=null,
      assets=null,dependencies=null,manual=null,binding_id=null where id=$1`, [first]);
    const after = (await rpc(db, 'growth_work_summary', a, b, null, true)).independentWorks;
    for (const i of [0, 2]) {
      const expected = i === 0 ? null : rows.find(row => row.workItemId === children[i]).source;
      assert.deepEqual(after.find(row => row.workItemId === children[i]).source, expected);
      assert.deepEqual(await canvas(children[i]), expected);
    }
    await rpc(db, 'opc_business_archive', a, b);
    assert.equal(await source(children[2]), null);
    assert.deepEqual((await summary()).independentWorks, []);
    await assert.rejects(canvas(children[2]), /GROWTH_NOT_FOUND/);
  } finally {
    await db.query('rollback');
  }
}

if (process.argv[1] === import.meta.filename) {
  const env = await localDb();
  try { await run(env.client); } finally { await env.close(); }
}
