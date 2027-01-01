/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
import assert from 'node:assert/strict';
import { localDb } from '../runtime-view-perf/local-db.mjs';
import { tools } from './fixtures.mjs';

const db = await localDb();
try {
  const { c, svc, member, work, manual, post, run, refused } = await tools(db);
  const m = await member(), other = await member();
  const read = (ids, owner = m) => svc('SELECT growth_review_results($1,$2,$3) v', [owner.a, owner.business, ids]);
  const at = new Date(Date.now() - 40 * 86400000);
  const target = await work(m);
  const pub = await manual(m, target, 'instagram', { publishedAt: at.toISOString() });
  const src = await manual(m, await work(m), 'instagram');
  const [empty] = await read([pub.id]);
  const detailed = (ids, enabled = true) => svc('SELECT growth_review_results($1,$2,$3,$4) v', [m.a, m.business, ids, enabled]);
  assert.deepEqual(await detailed([pub.id], false), [empty]);
  assert.equal('snapshot' in empty, false);
  assert.deepEqual((await detailed([pub.id]))[0].dayFacts, []);
  await refused(svc('SELECT growth_review_results($1,$2,$3,true) v',[other.a,m.business,[pub.id]]),'GROWTH_NOT_FOUND');
  assert.deepEqual(empty.metrics, {});
  assert.equal(empty.place, null);
  assert.equal(empty.attempt, null);
  assert.deepEqual(await read([pub.id], other), []);
  await refused(read([pub.id], { ...m, a: other.a }), 'GROWTH_NOT_FOUND');
  await refused(read([]), 'GROWTH_INPUT_INVALID');
  const url = 'https://example.test/one';
  const attached = await post(m, 'instagram', { at, url, source: 'manual', metrics: { views: 900 } });
  await run('attach_post', m, { publicationId: pub.id, expectedRevision: pub.revision, postId: attached, reason: null });
  const metrics = { views: 101, likes: 2, shares: 0, saves: 1 };
  const canonical = await post(m, 'instagram', { at, url, metrics });
  await c.query(`INSERT INTO growth_tries(actor_id,business_id,platform,publication_id,target_work_item_id,
    variable,metric,change,basis,state,decided_at) VALUES($1,$2,'instagram',$3,$4,'ending','comments','ask','{}','accepted',$5)`,
    [m.a, m.business, src.id, target, at]);
  await c.query(`INSERT INTO social_metric_snapshots(actor_id,connection_id,post_id,captured_on,source,metrics)
    SELECT actor_id,connection_id,id,(posted_at AT TIME ZONE 'UTC')::date+7,source,'{"views":21}' FROM social_posts WHERE id=$1`, [canonical]);
  const settle = () => svc('SELECT publish_monitor_settle_facts(100) v');
  await settle();
  const [one] = await read([pub.id]);
  assert.deepEqual(one.metrics, metrics);
  assert.equal(one.manual, false);
  assert.equal(one.samples, 1);
  assert.equal(one.place, null);
  assert.deepEqual(one.attempt, { variable: 'ending', metric: 'comments', adopted: 1 });
  for (const status of ['reauth_required', 'quarantined', 'connected']) {
    await c.query('UPDATE social_connections SET status=$2 WHERE id=$1', [m.connections.instagram, status]);
    assert.deepEqual((await read([pub.id]))[0].metrics, metrics);
  }
  for (const views of [5, 9, 21, 22]) {
    const id = await post(m, 'instagram', { at, metrics: { views } });
    await c.query("UPDATE social_metric_snapshots SET captured_on=current_date-33 WHERE post_id=$1", [id]);
  }
  const x = await manual(m, await work(m, 'text', 'x'), 'x');
  const xPost = await post(m, 'x', { at, metrics: { impressions: 42 } });
  await run('attach_post', m, { publicationId: x.id, expectedRevision: x.revision, postId: xPost, reason: null });
  const rows = await read([x.id, pub.id]);
  assert.equal(rows.find(r => r.id === x.id).metrics.impressions, 42);
  await c.query(`UPDATE social_metric_snapshots SET metrics='{"views":500}',captured_on=current_date-33 WHERE post_id=$1`, [xPost]);
  await settle();
  const settled = await read([x.id, pub.id]);
  const legacy = settled.find(r => r.id === x.id);
  assert.equal(legacy.metrics.impressions, 500);
  assert.equal(legacy.day7, 500);
  const ranked = settled.find(r => r.id === pub.id);
  assert.equal(ranked.day7, 21);
  assert.equal(ranked.samples, 5);
  assert.equal(ranked.place, 2);
  await c.query("UPDATE social_posts SET work_erased=true WHERE id=$1", [attached]);
  assert.deepEqual((await read([pub.id]))[0].metrics, {});
  assert.deepEqual((await detailed([pub.id]))[0].dayFacts, []);
  await c.query("UPDATE social_posts SET work_erased=false WHERE id=$1", [attached]);
  const earlier = new Date(at.getTime() - 86400000);
  const counts = { views: 100, likes: 10, shares: 1, comments: 1 };
  for (let i = 0; i < 6; i++) {
    const peer = await post(m, 'instagram', { at: earlier, metrics: i === 5 ? counts : { ...counts, saves: 2 } });
    await c.query('UPDATE social_metric_snapshots SET captured_on=current_date-34 WHERE post_id=$1', [peer]);
  }
  await settle();
  await c.query('UPDATE social_post_facts SET day7=$2 WHERE post_id=$1', [canonical, { ...counts, saves: 0 }]);
  const [data] = await detailed([pub.id]);
  const fact = name => data.dayFacts.find(f => f.name === name);
  assert.equal(fact('engage_rate').count, 5);
  assert.equal(fact('engage_rate').median, 0.14);
  assert.equal(fact('views').count, 6);
  assert.equal(fact('save_rate').value, 0);
  assert.equal((await detailed([x.id]))[0].dayFacts[0].name, 'impressions');
  await c.query(`INSERT INTO social_post_diagnostics(actor_id,business_id,post_id,platform,source,rates,captured_on,confirmed_at)
    VALUES($1,$2,$3,'instagram','screenshot','{"complete_rate":0.2}',current_date,now())`,[m.a,m.business,canonical]);
  const [updated] = await detailed([pub.id]);
  assert.equal(updated.shot.rates.complete_rate, 0.2);
  assert.notEqual(updated.snapshot, data.snapshot);
  await refused(svc('SELECT growth_decide_review($1,$2,$3) v',[m.a, {
    businessId:m.business,requestId:crypto.randomUUID(),decision:'rejected',publicationId:pub.id,expectedPublicationRevision:updated.revision,
    adviceKey:'opening-0',digest:'a'.repeat(64),target:null }, {snapshot:data.snapshot}]),'GROWTH_VERSION_CONFLICT');
  await c.query(`UPDATE growth_tries SET state='settled',carried_out=false,outcome='insufficient',
    result_publication_id=$2 WHERE publication_id=$1`, [src.id, pub.id]);
  assert.equal((await read([pub.id]))[0].attempt, null);
  await c.query('UPDATE growth_tries SET carried_out=true WHERE publication_id=$1', [src.id]);
  assert.equal((await read([pub.id]))[0].attempt.adopted, 1);
  await c.query('UPDATE growth_publications SET simulated=true WHERE id=$1', [src.id]);
  assert.deepEqual(await read([src.id]), []);
  assert.equal((await read([pub.id]))[0].attempt, null);
  console.log('Single publication review passed');
} finally { await db.close(); }
