/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
// GROWTH-LOOP X2, database part: the account summary with 0, 12, 200 and 1000 works on four platforms, 30 reads each on a new session (cold plans)
// and 30 on one session. The page needs one call, its size must not grow with the number of works beyond a fixed bound, and p95 stays under 500 ms.
// Run: node packages/db/tests/growth-loop/scale-local.mjs --local-only
import assert from 'node:assert/strict';
import { localDb } from '../runtime-view-perf/local-db.mjs';
import { growthSql, tools } from './fixtures.mjs';

const db = await localDb();
const report = { build: db.build, reads: [] };
const p95 = values => Math.round([...values].sort((a, b) => a - b)[Math.ceil(values.length * 0.95) - 1] * 10) / 10;
// Works, a matched publication and post on every platform and seven daily numbers per post, spread over the last 330 days.
const bulk = `WITH w AS MATERIALIZED (SELECT n,growth_test.work($1,$2,$3,'work '||n) AS id FROM generate_series(1,$4::int) n),
 k AS (SELECT * FROM unnest($5::uuid[],$6::text[]) AS k(connection,platform)),
 p AS (INSERT INTO social_posts(actor_id,connection_id,source,platform_post_id,post_url,posted_at)
  SELECT $1,k.connection,'postforme','scale_'||k.platform||w.n,'https://example.com/'||k.platform||'/'||w.n,now()-(w.n%330)*interval '1 day'-interval '1 hour' FROM w,k
  RETURNING id,connection_id,platform_post_id,post_url,posted_at),
 m AS (INSERT INTO social_metric_snapshots(actor_id,connection_id,post_id,captured_on,source,metrics)
  SELECT $1,p.connection_id,p.id,current_date-d,'postforme',jsonb_build_object('views',1000-d,'impressions',2000-d) FROM p,generate_series(0,6) d)
 INSERT INTO growth_publications(actor_id,business_id,work_item_id,platform,connection_id,post_id,source,state,published_at,url)
 SELECT $1,$7,w.id,k.platform,k.connection,p.id,'manual','published',p.posted_at,p.post_url
 FROM w CROSS JOIN k JOIN p ON p.platform_post_id='scale_'||k.platform||w.n`;

// One account, two thousand posts. Read the five day-seven metrics for the largest allowed batch.
async function measureAdvice(c, m) {
  const connection = m.connections.instagram;
  await c.query(`INSERT INTO social_posts(actor_id,connection_id,source,platform_post_id,posted_at)
    SELECT $1,$2,'postforme','peer_'||i,now()-(400+i)*interval '1 day' FROM generate_series(1,1000) i`, [m.a, connection]);
  await c.query(`INSERT INTO social_post_facts(post_id,actor_id,connection_id,business_id,platform,posted_at,day7_on,day7)
    SELECT id,actor_id,connection_id,$2,'instagram',posted_at,(posted_at AT TIME ZONE 'UTC')::date+7,
      jsonb_build_object('views',100+row_number() OVER (ORDER BY posted_at,id),'likes',6,'comments',2,'shares',1,'saves',1)
    FROM social_posts WHERE connection_id=$1 AND posted_at<=now()-interval '7 days'`, [connection,m.business]);
  await c.query('ANALYZE social_posts,social_post_facts,growth_publications');
  const batch = await c.query(`SELECT id FROM growth_publications WHERE connection_id=$1 AND published_at<=now()-interval '7 days'
    ORDER BY published_at DESC,id LIMIT 200`, [connection]);
  assert.equal(batch.rowCount, 200);
  for (const size of [1, 30, 200]) {
    const ids = batch.rows.slice(0, size).map(row => row.id);
    const read = async () => (await c.query('SELECT growth_review_results($1,$2,$3,true) v', [m.a,m.business,ids])).rows[0].v;
    const legacy = async () => (await c.query('SELECT growth_review_results($1,$2,$3) v', [m.a,m.business,ids])).rows[0].v;
    await legacy();
    const start = performance.now();
    const original = await legacy();
    const legacyMs = Math.round(performance.now()-start);
    const first = await read();
    const from = performance.now();
    const rows = await read();
    const ms = Math.round(performance.now()-from);
    assert.equal(rows.length, size);
    assert.deepEqual(rows, first);
    assert.ok(rows.every(row => row.dayFacts.length === 5 && row.dayFacts.every(f => f.count >= 1000)));
    const byId = new Map(rows.map(row => [row.id,row]));
    for (const row of original) {
      for (const key of Object.keys(row)) assert.deepEqual(byId.get(row.id)[key],row[key]);
    }
    console.log('Advice read, 2000 posts, publications:',size,'legacy ms:',legacyMs,'with advice ms:',ms);
  }
}

try {
  await db.client.query(growthSql());
  const { c, member, goals, today, run } = await tools(db);
  for (const works of [0, 12, 200, 1000]) {
    const m = await member(), entries = Object.entries(m.connections);
    const { stageId } = await goals(m, entries.map(([platform]) => [platform, [1000, 1000, 1000, 1000]]));
    await run('save_slots', m, { stageId, expectedPlanRevision: 0, changes: [{ op: 'add', slotId: crypto.randomUUID(),
      slot: { platforms: ['x'], plannedOn: await today(), direction: null, title: null } }] });
    if (works) await c.query(bulk, [m.a, m.seedWork, m.accounts.instagram, works, entries.map(([, id]) => id), entries.map(([platform]) => platform), m.business]);
    await c.query('ANALYZE social_posts,social_metric_snapshots,growth_publications,growth_plan_slots,opc_items');
    let out;
    const once = async () => {
      const from = performance.now();
      out = (await c.query('SELECT growth_summary($1,$2) v', [m.a, m.business])).rows[0].v;
      return performance.now() - from;
    };
    const cold = [], warm = [];
    for (let i = 0; i < 30; i++) { await c.query('DISCARD PLANS'); cold.push(await once()); }
    for (let i = 0; i < 30; i++) warm.push(await once());
    const page = (await c.query('EXPLAIN (ANALYZE,BUFFERS,FORMAT JSON) SELECT growth_publications_page($1,$2,NULL,50)', [m.a, m.business])).rows[0]['QUERY PLAN'][0];
    const row = { works, coldP95: p95(cold), warmP95: p95(warm), bytes: JSON.stringify(out).length, publications: out.publications.length,
      days: out.days.length, pageMs: page['Execution Time'], pageBuffers: page.Plan['Shared Hit Blocks'] };
    report.reads.push(row);
    if (works === 1000) await measureAdvice(c, m);
    assert.equal(row.publications, Math.min(200, works * 4));
    assert.ok(out.days.every(day => day.unread === 0 && day.value > 0));
    assert.ok(row.coldP95 <= 500 && row.warmP95 <= 500, `${works} works: p95 ${row.coldP95} / ${row.warmP95} ms`);
  }
  const [, , many, most] = report.reads;
  assert.ok(most.bytes <= many.bytes * 1.2 && most.bytes <= 200_000, 'the summary grows with the number of works');
  assert.ok(most.pageBuffers <= many.pageBuffers * 2 + 100, 'one page of older publications reads more the more works there are');
} catch (error) { report.failed = String(error.stack ?? error); process.exitCode = 1; }
finally { await db.close(); console.log(JSON.stringify(report, null, 2)); }
