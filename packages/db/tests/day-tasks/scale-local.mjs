/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
import assert from 'node:assert/strict';
import { localDb, read } from '../runtime-view-perf/local-db.mjs';
import { rpc } from '../erasure-b2a/cases.mjs';
import { v2 } from '../work-versions/recovery-fixture.mjs';

const env = await localDb();
const db = env.client;
try {
  await db.query(read('packages/db/tests/erasure-b2a/fixture.sql'));
  await db.query(read('packages/db/tests/content-erasure/fixture.sql')
    .replace("gen_random_uuid(),'{}',repeat('b'", `gen_random_uuid(),'{"files":[{"path":"report.md"}]}',repeat('b'`));
  const f = await v2(db);
  const { a, b, one, day } = f;
  await db.query("insert into system_settings(key,value) values('workspace_v3',$1) on conflict(key) do update set value=excluded.value",
    [JSON.stringify({ version: 1, enabled: true, userIds: [a] })]);
  const forms = { x: 'article', instagram: 'image_text', youtube: 'video', tiktok: 'video' };
  for (let i = 0; i < 100; i++) {
    const w = await f.create('x', forms, '作品' + i);
    if (i < 5) await f.act(w, 'x', 'edit', { body: '初稿' });
  }
  await db.query(`insert into growth_platform_versions(id,actor_id,business_id,work_item_id,account_project_id,
    platform,target_id,version,previous_id,binding_id,brand_version_id,form,status,title,body,description,manual,
    dependencies,assets,reason,simulated,request_id)
    select gen_random_uuid(),actor_id,business_id,work_item_id,account_project_id,platform,target_id,
      version+n,id,binding_id,brand_version_id,form,status,title,body,description,manual,dependencies,assets,reason,
      simulated,gen_random_uuid() from growth_platform_versions cross join generate_series(1,25) n where business_id=$1`, [b]);
  const sync = () => f.write('day_apply', { day, zone: 'UTC', op: 'sync' });
  await sync();
  await db.query(`insert into growth_day_tasks(actor_id,business_id,local_day,task_key,zone,day_start,day_end,work_id,
    platforms,node,source_id,source_version,refs,simulated,remaining,auto_level,reason,status)
    select actor_id,business_id,local_day-n,task_key,zone,day_start-n*interval '1 day',day_end-n*interval '1 day',
      work_id,platforms,node,source_id,source_version,refs,simulated,remaining,auto_level,reason,status
    from growth_day_tasks cross join generate_series(1,90) n where business_id=$1 and node='final'`, [b]);
  await db.query('analyze growth_day_tasks,growth_platform_versions,growth_work_targets,opc_items');
  const counts = async () => (await one(`select coalesce(sum(calls) filter(where funcname='growth_platform_allowed'),0)::int versions,
    coalesce(sum(calls) filter(where funcname='growth_day_facts'),0)::int facts from pg_stat_xact_user_functions`));
  const measure = async (name, perform) => {
    await db.query('begin');
    const before = await counts();
    const start = performance.now();
    const result = await perform();
    const elapsed = Math.round(performance.now() - start);
    const after = await counts();
    const calls = { versions: after.versions - before.versions, facts: after.facts - before.facts };
    await db.query('commit');
    console.log(name, { elapsed, ...calls });
    assert.equal(calls.versions, 5, 'only selected versions may need approval');
    assert.equal(calls.facts, 1);
    return result;
  };
  await measure('sync', sync);
  const pages = await measure('read', () => rpc(db, 'growth_day_pages', a, b, null, null, null));
  assert.ok(pages.length >= 5);
  assert.equal(new Set(pages.map(p => p.snapshot)).size, 1);
  const rows = pages.flatMap(page => page.tasks);
  assert.equal(rows.filter(t => t.node === 'final').length, 400);
  for (const [index, page] of pages.entries()) {
    assert.ok(page.tasks.length <= 80);
    assert.equal(page.nextOffset, index + 1 < pages.length ? (index + 1) * 80 : null);
  }
  assert.deepEqual(pages[1], await rpc(db,'growth_day_read',a,b,null,null,80));
  // EXPLAIN the SQL body: an outer EXPLAIN on the RPC hides the joins behind a Result node.
  const { sql } = await one("select prosrc as sql from pg_proc where oid='growth_day_facts(uuid,uuid,uuid,text)'::regprocedure");
  const params = { a: '$1::uuid', b: '$2::uuid', sid: '$3::uuid', tz: '$4::text' };
  const body = sql.replace(/\b(a|b|sid|tz)\b/g, name => params[name]);
  const plan = await one('explain (analyze, buffers, format json) ' + body, a, b, f.stageId, 'UTC');
  function inspect(node) {
    if (node['Relation Name'] === 'growth_platform_versions') {
      console.log('versions', node['Node Type'], node['Actual Rows'], node['Actual Loops'], node.Filter);
      assert.doesNotMatch(node.Filter ?? '', /growth_platform_allowed/);
    }
    node.Plans?.forEach(inspect);
  }
  inspect(plan['QUERY PLAN'][0].Plan);
  for (const role of ['anon','authenticated','service_role']) {
    assert.equal((await one("select has_function_privilege($1,'growth_day_pages(uuid,uuid,text,date,integer)','execute') ok", role)).ok,false);
  }
} finally { await env.close(); }
