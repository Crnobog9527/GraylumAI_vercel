/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
// WORKSPACE-V3: the new workspace's one read over all of a user's brands (workspace_v3_summary). Its month must be the month growth_summary counts,
// it must show nobody else's brand, and its answer must be what the application accepts (packages/api/src/shared/workspaceV3.ts).
// Run: node packages/db/tests/growth-loop/workspace-local.mjs --local-only
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readdirSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { resolve } from 'node:path';
import { localDb, read } from '../runtime-view-perf/local-db.mjs';
import { closeAccount } from '../erasure-b2a/cases.mjs';
import { growthMigration, PLATFORMS, tools } from './fixtures.mjs';

registerHooks({ resolve: (spec, context, next) => next(/\/shared\/(workspaceV3|growth\/\w+)\.ts$/.test(context.parentURL ?? '') && /^\.[./\w]+$/.test(spec) ? `${spec}.ts` : spec, context) });
const { workspaceV3Rows, workspaceV3Summary } = await import('../../../api/src/shared/workspaceV3.ts');
const migration = `packages/db/migrations/${readdirSync(resolve(import.meta.dirname, '../../migrations')).filter(file => /^\d{4}_workspace_v3_summary\.sql$/.test(file)).at(-1)}`;
const DAY = 86_400_000;

const db = await localDb();
const report = { build: db.build, migration, checks: [], reads: [] };
const it = async (name, body) => {
  try { await body(); } catch (error) { throw new Error(`${name}\n${error.stack ?? error}`, { cause: error }); }
  report.checks.push(name);
};
try {
  await db.client.query(read(growthMigration()));
  const source = read(migration);
  await db.client.query(source);
  await db.client.query(source);
  const { c, v, svc, refused, run, summary, member, connect, work, job, receipt, post, today, goals, manual, erase } = await tools(db);
  const raw = m => svc('SELECT workspace_v3_summary($1) v', [m.a]);
  const brands = async m => workspaceV3Rows.parse(await raw(m)).brands;
  const brand = async m => (await brands(m)).find(row => row.id === m.business);
  // The month as growth_summary counts it, against the month this read sends.
  const sameMonth = async m => {
    const old = await summary(m), now = await brand(m);
    assert.equal(now.asOf, old.today);
    const month = old.today.slice(0, 8) + '01', key = row => `${row.platform} ${row.on}`, days = new Map();
    for (const row of now.sent) {
      const day = days.get(key(row)) ?? { posts: 0, unread: 0, value: null };
      days.set(key(row), { posts: day.posts + 1, unread: day.unread + (row.reach === null), value: row.reach === null ? day.value : (day.value ?? 0) + row.reach });
    }
    const expected = new Map(old.days.filter(d => d.on >= month && d.on <= old.today).map(d => [key(d), { posts: d.posts, unread: d.unread, value: d.value }]));
    for (const w of old.waiting.filter(row => row.on && row.on >= month && row.on <= old.today)) {
      const day = expected.get(key(w)) ?? { posts: 0, unread: 0, value: null };
      expected.set(key(w), { ...day, posts: day.posts + w.publications, unread: day.unread + w.publications });
    }
    assert.deepEqual([...days].sort(), [...expected].sort());
    return now;
  };
  const fans = (m, platform, daysAgo, followers, missing = []) => c.query(`INSERT INTO social_metric_snapshots(actor_id,connection_id,captured_on,source,metrics,missing_fields)
    VALUES($1,$2,(now() AT TIME ZONE 'UTC')::date-$3::int,'postforme',$4,$5)`, [m.a, m.connections[platform], daysAgo, JSON.stringify(followers === null ? {} : { followers }), missing]);

  await it('only service_role may call it, and it writes nothing', async () => {
    for (const role of ['anon', 'authenticated', 'service_role']) {
      assert.equal(await v("SELECT has_function_privilege($1,'workspace_v3_summary(uuid)','EXECUTE') v", [role]), role === 'service_role', role);
    }
    assert.equal(await v("SELECT provolatile::text v FROM pg_proc WHERE oid='workspace_v3_summary(uuid)'::regprocedure"), 's');
  });
  const m = await member(), other = await member();
  await it('a new brand has its platforms and no numbers: missing, not zero', async () => {
    const row = await sameMonth(m);
    assert.deepEqual(row.platforms.map(p => p.platform), PLATFORMS);
    assert.ok(row.platforms.every(p => p.fans === null && p.weekNewFans === null && p.name));
    assert.deepEqual(row.sent, []);
  });
  await it('every kind of post counts as in growth_summary: read, unread, zero, copied by hand, last month, pretend, a rival, not found yet', async () => {
    const shared = await work(m, 'one work on two platforms');
    const ig = await manual(m, shared, 'instagram', { url: 'https://example.com/ig/1' });
    await post(m, 'instagram', { url: 'https://example.com/ig/1', metrics: { views: 120, likes: 7 } });
    await post(m, 'instagram', { url: 'https://example.com/ig/1', source: 'manual', metrics: { views: 999 } });
    assert.ok(ig.id);
    await manual(m, shared, 'tiktok');
    await post(m, 'x', { metrics: { impressions: 0, views: 55 } });
    await post(m, 'youtube', { metrics: {} });
    await post(m, 'youtube', { at: null, metrics: { views: 3 } });
    await post(m, 'instagram', { at: new Date(Date.now() - 40 * DAY), metrics: { views: 5000 } });
    const j = await job(m, await work(m), ['tiktok']);
    await run('record_publication', m, { source: 'job', jobId: j, contentVersionId: null });
    await receipt(j, { state: 'completed', provider: 'sim_w1', results: { [m.connections.tiktok]: { status: 'published' } } });
    await post(m, 'tiktok', { publishId: 'sim_w1', metrics: { views: 7000 } });
    const rival = await v("INSERT INTO social_connections(actor_id,business_id,role,source,platform,profile_ref,status,consent_read) VALUES($1,$2,'benchmark','tikhub','tiktok','rival','connected',true) RETURNING id v", [m.a, m.business]);
    await post(m, 'tiktok', { connection: rival, source: 'tikhub', metrics: { views: 1e6 } });
    const row = await sameMonth(m);
    assert.deepEqual(row.sent.map(p => [p.platform, p.reach, p.likes]).sort(), [['instagram', 120, 7], ['tiktok', null, null], ['x', 0, null], ['youtube', null, null]]);
    const works = workspaceV3Summary({ brands: [row] }).brands[0].works;
    assert.deepEqual(works.find(w => w.id === shared).publications.map(p => p.platform).sort(), ['instagram', 'tiktok']);
    assert.equal(works.length, 3);
  });
  await it('the days are the brand\'s own: the month and today follow the time zone of its stage', async () => {
    const far = await member();
    await goals(far, [['x', [1, 1, 1, 1]]], { startsOn: await v("SELECT to_char((now() AT TIME ZONE 'Pacific/Kiritimati')::date,'YYYY-MM-DD') v"), timeZone: 'Pacific/Kiritimati' });
    await post(far, 'x', { metrics: { impressions: 5 } });
    const row = await sameMonth(far);
    assert.equal(row.asOf, await v("SELECT to_char((now() AT TIME ZONE 'Pacific/Kiritimati')::date,'YYYY-MM-DD') v"));
    assert.equal(row.sent[0].on, row.asOf);
  });
  await it('followers: the newest known number, and what was added since the week began only when both ends are known', async () => {
    const f = await member(), sinceMonday = (await v("SELECT extract(isodow FROM now() AT TIME ZONE 'UTC')::int v")) - 1;
    await fans(f, 'instagram', sinceMonday + 1, 100); await fans(f, 'instagram', 0, 130);
    await fans(f, 'tiktok', 0, 40);
    await fans(f, 'x', sinceMonday + 1, 60); await fans(f, 'x', 0, 0, ['followers']);
    await fans(f, 'youtube', 45, 9);
    assert.deepEqual((await brand(f)).platforms.map(p => [p.platform, p.fans, p.weekNewFans]),
      [['instagram', 130, 30], ['tiktok', 40, null], ['youtube', null, null], ['x', 60, null]]);
  });
  await it('an erased work takes its post along; a disconnected account keeps its card without numbers', async () => {
    const e = await member(), w = await work(e);
    await manual(e, w, 'instagram', { url: 'https://example.com/e' });
    await post(e, 'instagram', { url: 'https://example.com/e', metrics: { views: 10 } });
    assert.equal((await sameMonth(e)).sent.length, 1);
    await erase(e, w);
    assert.deepEqual((await sameMonth(e)).sent, []);
    await fans(e, 'x', 0, 5);
    await svc('SELECT publish_monitor_disconnect($1,$2) v', [e.a, e.connections.x]);
    assert.deepEqual((await brand(e)).platforms.map(p => [p.platform, p.fans]).at(-1), ['x', null]);
    e.connections.x = await connect(e, 'x');
    assert.equal((await brand(e)).platforms.length, 4);
  });
  await it('the day a platform was read to its end: none before the first read and while older posts are still being read', async () => {
    const r = await member(), day = async () => (await brand(r)).platforms.find(p => p.platform === 'x').readOn;
    const set = (sql, args = []) => c.query(`UPDATE social_connections SET ${sql} WHERE id=$1`, [r.connections.x, ...args]);
    assert.equal(await day(), null);
    await set("last_success_at=now()");
    assert.equal(await day(), await today());
    await set("refresh_cursor='next'");
    assert.equal(await day(), null);
    await set("refresh_cursor=NULL");
    const second = await v("SELECT growth_test.account($1,$2,'x') v", [r.a, r.seedAccount]);
    await connect({ ...r, accounts: { x: second } }, 'x');
    assert.equal(await day(), null, 'a second account of the platform was not read');
    await svc('SELECT publish_monitor_disconnect($1,$2) v', [r.a, r.connections.tiktok]);
    assert.equal((await brand(r)).platforms.find(p => p.platform === 'tiktok').readOn, null);
  });
  await it('nobody sees another user\'s brand; an archived, an erased or a closed one is not sent', async () => {
    const mine = await brands(m), theirs = await brands(other);
    assert.ok(mine.length >= 1 && theirs.length >= 1);
    assert.deepEqual(mine.filter(b => theirs.some(t => t.id === b.id)), []);
    assert.equal(await v('SELECT count(*)::int v FROM opc_businesses WHERE id=ANY($1::uuid[]) AND actor_id<>$2', [mine.map(b => b.id), m.a]), 0);
    assert.deepEqual(await brands({ a: randomUUID() }).catch(error => error.message), 'WORKSPACE_V3_ACCOUNT_CLOSED');
    await c.query('UPDATE opc_businesses SET archived_at=now() WHERE id=$1', [other.business]);
    assert.equal(await brand(other), undefined);
    const gone = await member();
    await closeAccount(c, { actor: gone.a });
    await refused(raw(gone), 'WORKSPACE_V3_ACCOUNT_CLOSED');
  });
  await it('12000 posts of two years on four platforms: under 300 ms and 100 kB', async () => {
    const big = await member();
    await c.query(`WITH p AS (INSERT INTO social_posts(actor_id,connection_id,source,platform_post_id,post_url,posted_at)
      SELECT $1,k,'postforme','w_'||n,'https://example.com/w/'||n,now()-(n%700)*interval '1 day'-interval '1 minute' FROM unnest($2::uuid[]) k,generate_series(1,3000) n RETURNING id,connection_id)
      INSERT INTO social_metric_snapshots(actor_id,connection_id,post_id,captured_on,source,metrics)
      SELECT $1,connection_id,id,current_date-d,'postforme','{"views":5,"impressions":6,"likes":1}' FROM p,generate_series(0,6) d`, [big.a, Object.values(big.connections)]);
    await c.query('ANALYZE social_posts,social_metric_snapshots');
    const times = [];
    let out;
    for (let i = 0; i < 20; i++) { await c.query('DISCARD PLANS'); const from = performance.now(); out = await raw(big); times.push(performance.now() - from); }
    const p95 = Math.round(times.sort((a, b) => a - b)[18]);
    report.reads.push({ posts: 12000, p95, bytes: JSON.stringify(out).length });
    assert.ok(p95 <= 300 && JSON.stringify(out).length <= 100_000, JSON.stringify(report.reads));
    await sameMonth(big);
  });
} catch (error) { report.failed = String(error.stack ?? error); process.exitCode = 1; }
finally { await db.close(); console.log(JSON.stringify(report, null, 2)); }
