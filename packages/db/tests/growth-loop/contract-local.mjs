/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
// GROWTH-LOOP X1 (docs/launch/implementation/GROWTH_LOOP_CONTRACT.md): counter-examples against the goal / work / publication / review loop on synthetic data.
// Each one tries to get a wrong result: someone else's data, a doubled write, a goal reached that was not, a deleted work that comes back.
// Run: node packages/db/tests/growth-loop/contract-local.mjs --local-only
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { createRequire } from 'node:module';
import { localDb, read, root } from '../runtime-view-perf/local-db.mjs';
import { closeAccount } from '../erasure-b2a/cases.mjs';
import { ENTRY, growthMigration, growthSql, PLATFORMS, tools } from './fixtures.mjs';

const db = await localDb();
const report = { build: db.build, migration: growthMigration(), cases: 0, checks: [] };
const it = async (name, body) => {
  try { await body(); } catch (error) { throw new Error(`${name}\n${error.stack ?? error}`, { cause: error }); }
  report.cases += 1; report.checks.push(name);
};
const count = (rows, test) => rows.filter(test).length;

try {
  const fingerprint = read('packages/db/tests/baseline/fingerprint.sql');
  const catalogSql = fingerprint.slice(0, fingerprint.indexOf('-- FINAL')) + 'SELECT jsonb_object_agg(k,d ORDER BY k) v FROM grouped;';
  const catalog = async () => (await db.client.query(catalogSql)).rows[0].v;
  await db.client.query(growthSql());
  const once = await catalog();
  await db.client.query(growthSql());
  assert.deepEqual(await catalog(), once);
  report.checks.push('the migration runs twice with an unchanged catalog');
  const t = await tools(db);
  const { c, v, svc, refused, run, summary, member, connect, work, job, receipt, post, today, goals, manual, erase, row } = t;

  await it('01 only the listed entry points are callable, by service_role only; the tables by nobody', async () => {
    const names = (await c.query("SELECT p.oid::regprocedure::text f FROM pg_proc p WHERE p.pronamespace='public'::regnamespace AND p.proname LIKE 'growth\\_%'")).rows.map(r => r.f);
    assert.equal(count(names, f => ENTRY.includes(f)), ENTRY.length);
    for (const f of names) for (const role of ['anon', 'authenticated', 'service_role']) {
      assert.equal(await v("SELECT has_function_privilege($1,$2,'EXECUTE') v", [role, f]), role === 'service_role' && ENTRY.includes(f), `${role} ${f}`);
    }
    for (const role of ['anon', 'authenticated', 'service_role']) {
      assert.equal(await v("SELECT count(*)::int v FROM pg_class WHERE relkind='r' AND relname LIKE 'growth\\_%' AND has_table_privilege($1,oid,'SELECT,INSERT,UPDATE,DELETE')", [role]), 0);
    }
  });

  const u = await member(), other = await member();
  const start = await today();
  const g1 = await goals(u, [['instagram', [100, 200, 300, 400]], ['x', [50, 50, 50, 50]]]);
  const plan = async (m, changes, extra = {}) => {
    const s = (await summary(m)).stage;
    return run('save_slots', m, { stageId: s.id, expectedPlanRevision: s.planRevision, changes, ...extra });
  };
  const slot = async (m, fields = {}) => {
    const slotId = randomUUID();
    await plan(m, [{ op: 'add', slotId, slot: { platforms: ['instagram'], plannedOn: await today(), direction: null, title: null, ...fields } }]);
    return slotId;
  };
  await goals(other, [['tiktok', [1, 1, 1, 1]]]);

  // ---------------------------------------------------------------- goals
  await it('02 the same request twice makes one goal version; the same id with other content is refused', async () => {
    const input = { requestId: randomUUID(), stage: { number: 1, startsOn: start, timeZone: 'UTC', expectedRevision: 1 },
      goals: [{ platform: 'x', weeks: [60, 60, 60, 60], expectedVersion: 1, source: 'user', positioningVersionId: u.version }] };
    const first = await run('accept_goals', u, input);
    assert.deepEqual(await run('accept_goals', u, input), first);
    assert.equal(await v("SELECT count(*)::int v FROM growth_goals WHERE stage_id=$1 AND platform='x'", [g1.stageId]), 2);
    await refused(run('accept_goals', u, { ...input, goals: [{ ...input.goals[0], weeks: [1, 1, 1, 1] }] }), 'GROWTH_REQUEST_REUSED');
    await refused(run('save_lesson', u, { requestId: input.requestId, change: { op: 'add', lessonId: randomUUID(), platform: null, statement: 'x' } }), 'GROWTH_REQUEST_REUSED');
  });
  await it('03 a goal decided on an old version is refused and changes nothing', async () => {
    const before = (await summary(u)).goals;
    await refused(goals(u, [['x', [9, 9, 9, 9], 1]], { startsOn: start, expectedRevision: 2 }), 'GROWTH_VERSION_CONFLICT');
    await refused(goals(u, [['x', [9, 9, 9, 9], 2]], { startsOn: start, expectedRevision: 1 }), 'GROWTH_VERSION_CONFLICT');
    assert.deepEqual((await summary(u)).goals, before);
  });
  await it('04 one bad platform in a request keeps the good ones out as well', async () => {
    await refused(goals(u, [['youtube', [5, 5, 5, 5]], ['x', [9, 9, 9, 9], 7]], { startsOn: start, expectedRevision: 2 }), 'GROWTH_VERSION_CONFLICT');
    assert.equal(count((await summary(u)).goals, g => g.platform === 'youtube'), 0);
  });
  await it('05 weeks that are over cannot be rewritten, nor can the first day; the open weeks can', async () => {
    const m = await member();
    const made = await goals(m, [['instagram', [100, 200, 300, 400]]]);
    const began = await v("UPDATE growth_stages SET starts_on=starts_on-8 WHERE id=$1 RETURNING to_char(starts_on,'YYYY-MM-DD') v", [made.stageId]);
    await refused(goals(m, [['instagram', [1, 200, 300, 400], 1]], { startsOn: began, expectedRevision: 1 }), 'GROWTH_PAST_WEEK_CHANGED');
    await refused(goals(m, [['tiktok', [10, 10, 10, 10]]], { startsOn: began, expectedRevision: 1 }), 'GROWTH_PAST_WEEK_CHANGED');
    await refused(goals(m, [['instagram', [100, 1, 1, 1], 1]], { startsOn: start, expectedRevision: 1 }), 'GROWTH_PAST_WEEK_CHANGED');
    await goals(m, [['instagram', [100, 150, 150, 150], 1], ['tiktok', [0, 10, 10, 10]]], { startsOn: began, expectedRevision: 1 });
    assert.deepEqual((await c.query("SELECT weeks FROM growth_goals WHERE stage_id=$1 AND platform='instagram' ORDER BY version", [made.stageId])).rows.map(r => r.weeks),
      [[100, 200, 300, 400], [100, 150, 150, 150]], 'the old version is still there as it was');
    await c.query('UPDATE growth_stages SET starts_on=starts_on-28 WHERE id=$1', [made.stageId]);
    const ended = await v("SELECT to_char(starts_on,'YYYY-MM-DD') v FROM growth_stages WHERE id=$1", [made.stageId]);
    await refused(goals(m, [['instagram', [100, 150, 150, 1], 2]], { startsOn: ended, expectedRevision: 2 }), 'GROWTH_STAGE_ENDED');
  });
  await it('06 stages never overlap, are numbered in order and start from today on', async () => {
    await refused(goals(u, [['x', [1, 1, 1, 1]]], { number: 2, startsOn: await v("SELECT to_char($1::date+27,'YYYY-MM-DD') v", [start]) }), 'GROWTH_STAGE_OVERLAP');
    await refused(goals(u, [['x', [1, 1, 1, 1]]], { number: 3, startsOn: await v("SELECT to_char($1::date+28,'YYYY-MM-DD') v", [start]) }), 'GROWTH_INPUT_INVALID');
    await refused(goals(await member(), [['x', [1, 1, 1, 1]]], { startsOn: '2026-01-01' }), 'GROWTH_INPUT_INVALID');
    await refused(goals(await member(), [['x', [1, 1, 1, 1]]], { timeZone: 'Mars/Base' }), 'GROWTH_INPUT_INVALID');
  });
  await it('07 a goal of nothing, a negative week or three weeks is refused', async () => {
    for (const weeks of [[0, 0, 0, 0], [-1, 5, 5, 5], [1, 2, 3]]) await refused(goals(await member(), [['x', weeks]]), 'GROWTH_GOAL_INVALID');
  });
  await it('08 a goal can only cite a positioning report of its own brand', async () => {
    const m = await member();
    await refused(goals(m, [['x', [1, 1, 1, 1], 0, { positioningVersionId: u.version }]]), 'GROWTH_NOT_FOUND');
    await goals(m, [['x', [1, 1, 1, 1], 0, { positioningVersionId: m.version }]]);
  });
  await it('08b a missing or stale source cannot establish a stage, even if its draft still belongs to the brand', async () => {
    const m = await member();
    await refused(goals(m, [['x', [1, 1, 1, 1], 0, { positioningVersionId: null }]]), 'GROWTH_POSITIONING_REQUIRED');
    await c.query('UPDATE opc_businesses SET current_source_version_id=NULL WHERE id=$1', [m.business]);
    await refused(goals(m, [['x', [1, 1, 1, 1], 0, { positioningVersionId: m.version }]]), 'GROWTH_POSITIONING_REQUIRED');
    assert.equal((await summary(m)).stage, null);
  });
  await it('08c a newer final version supersedes the linked one and a revoked draft loses access', async () => {
    const m = await member();
    const next = await v(`WITH r AS (
      INSERT INTO artifact_rounds(id,project_id,revision_id,package_hash,workflow,workflow_hash,template_hash,state,steps)
      SELECT gen_random_uuid(),project_id,revision_id,package_hash,workflow,workflow_hash,template_hash,'published',steps FROM artifact_rounds
      WHERE id=(SELECT round_id FROM artifact_versions WHERE id=$1) RETURNING id,project_id)
      INSERT INTO artifact_versions(id,project_id,round_id,version,report,report_hash,evidence_ids)
      SELECT gen_random_uuid(),project_id,id,2,'{"body":"new"}',repeat('f',64),'[]' FROM r RETURNING id v`, [m.version]);
    await c.query('UPDATE opc_businesses SET current_source_version_id=$1 WHERE id=$2', [next, m.business]);
    await refused(goals(m, [['x', [1, 1, 1, 1]]]), 'GROWTH_POSITIONING_REQUIRED');
    assert.equal((await summary(m)).stage, null);
    await goals(m, [['x', [1, 1, 1, 1], 0, { positioningVersionId: next }]]);
    await c.query(`UPDATE bill2_drafts SET revoked=true WHERE id IN
      (SELECT draft_id FROM opc_draft_businesses WHERE business_id=$1)`, [m.business]);
    await refused(goals(m, [['x', [2, 2, 2, 2], 1, { positioningVersionId: next }]], { expectedRevision: 1 }), 'GROWTH_POSITIONING_REQUIRED');
    assert.equal((await summary(m)).goals[0].version, 1);
  });
  await it("09 another user's brand is not found, whatever the command, and the read says the same", async () => {
    const thief = { a: other.a, business: u.business };
    await refused(goals(thief, [['x', [1, 1, 1, 1]]]), 'GROWTH_NOT_FOUND');
    await refused(run('save_slots', thief, { stageId: g1.stageId, expectedPlanRevision: 0, changes: [] }), 'GROWTH_NOT_FOUND');
    await refused(summary(thief), 'GROWTH_NOT_FOUND');
    await refused(svc('SELECT growth_publications_page($1,$2,NULL,10) v', [other.a, u.business]), 'GROWTH_NOT_FOUND');
    await refused(run('save_slots', other, { stageId: g1.stageId, expectedPlanRevision: 0, changes: [{ op: 'skip', slotId: randomUUID() }] }), 'GROWTH_NOT_FOUND');
  });

  // ---------------------------------------------------------------- plan slots and works
  const s1 = await slot(u), w1 = await work(u, 'private title of work one');
  const take = async (m, slotId, workItemId) => run('take_slot', m, { slotId, workItemId, expectedRevision: (await row('growth_plan_slots', slotId))?.revision ?? 1 });
  await it('10 a second click on a slot returns the same work; another work is refused', async () => {
    const first = await take(u, s1, w1);
    assert.deepEqual(await run('take_slot', u, { slotId: s1, workItemId: w1, expectedRevision: 1 }), first);
    await refused(take(u, s1, await work(u)), 'GROWTH_SLOT_TAKEN');
  });
  await it('11 one work is never in two slots, also when both clicks arrive together', async () => {
    await refused(take(u, await slot(u), w1), 'GROWTH_WORK_PLANNED');
    const w = await work(u), a = await slot(u), b = await slot(u);
    const { Client } = createRequire(`${root}/package.json`)('pg');
    const second = new Client({ connectionString: `postgres://postgres@${db.address}/perf` });
    await second.connect();
    try {
      const both = await Promise.allSettled([run('take_slot', u, { slotId: a, workItemId: w, expectedRevision: 1 }),
        run('take_slot', u, { slotId: b, workItemId: w, expectedRevision: 1 }, second)]);
      assert.deepEqual(both.map(r => r.status).sort(), ['fulfilled', 'rejected']);
      const same = { requestId: randomUUID(), change: { op: 'add', lessonId: randomUUID(), platform: null, statement: 'said twice at once' } };
      const twice = await Promise.all([run('save_lesson', u, same), run('save_lesson', u, same, second)]);
      assert.deepEqual(twice[0], twice[1], 'two arrivals of one request at the same moment are one write');
    } finally { await second.end(); }
  });
  await it("12 another user's or a deleted work never enters the plan", async () => {
    await refused(take(u, await slot(u), await work(other)), 'GROWTH_NOT_FOUND');
    const gone = await work(u);
    await erase(u, gone);
    await refused(take(u, await slot(u), gone), 'GROWTH_WORK_DELETED');
    await refused(manual(u, gone, 'instagram'), 'GROWTH_WORK_DELETED');
  });
  await it('13 a slot with a work can move to another day but not be skipped or rewritten; days outside the stage are refused', async () => {
    const keep = { platforms: ['instagram'], plannedOn: await v("SELECT to_char($1::date+3,'YYYY-MM-DD') v", [start]), direction: null, title: null };
    await plan(u, [{ op: 'edit', slotId: s1, slot: keep }]);
    await refused(plan(u, [{ op: 'skip', slotId: s1 }]), 'GROWTH_SLOT_TAKEN');
    await refused(plan(u, [{ op: 'edit', slotId: s1, slot: { ...keep, title: 'something else' } }]), 'GROWTH_SLOT_TAKEN');
    await refused(slot(u, { plannedOn: await v("SELECT to_char($1::date+28,'YYYY-MM-DD') v", [start]) }), 'GROWTH_INPUT_INVALID');
    await refused(plan(u, [{ op: 'skip', slotId: randomUUID() }]), 'GROWTH_NOT_FOUND');
    await refused(plan(u, [{ op: 'edit', slotId: s1, slot: keep }], { expectedPlanRevision: 0 }), 'GROWTH_VERSION_CONFLICT');
  });

  // ---------------------------------------------------------------- publications
  const w2 = await work(u);
  const j2 = await job(u, w2, ['instagram', 'youtube', 'x']);
  const record = (m, jobId, extra = {}) => run('record_publication', m, { source: 'job', jobId, contentVersionId: null, ...extra });
  const of = async (m, workItemId) => (await summary(m)).publications.filter(p => p.workItemId === workItemId);
  await it('14 one work on three platforms is three publications, however often it is recorded', async () => {
    await record(u, j2); await record(u, j2);
    const rows = await of(u, w2);
    assert.deepEqual(rows.map(p => p.platform).sort(), ['instagram', 'x', 'youtube']);
    assert.ok(rows.every(p => p.state === 'pending'));
  });
  await it('15 receipts out of order and repeated: a success is never taken back, each platform has its own state', async () => {
    const ok = { status: 'published', url: 'https://www.youtube.com/watch?v=g15' };
    await receipt(j2, { state: 'unknown', provider: 'sp_g15', results: { [u.connections.youtube]: ok, [u.connections.x]: { status: 'failed' } } });
    await receipt(j2, { state: 'failed' });
    await receipt(j2, { state: 'completed', results: { [u.connections.youtube]: ok } });
    const state = Object.fromEntries((await of(u, w2)).map(p => [p.platform, p.state]));
    assert.deepEqual([state.youtube, state.x], ['published', 'failed']);
    const lone = await work(u), j = await job(u, lone, ['instagram']);
    await record(u, j);
    await receipt(j, { state: 'completed', results: { [u.connections.instagram]: { status: 'published' } } });
    await c.query("UPDATE social_publish_jobs SET state='failed',results='{}' WHERE id=$1", [j]);
    assert.equal((await of(u, lone))[0].state, 'published', 'even a receipt that disappears does not undo it');
  });
  await it("16 another user's job, connection or text version cannot be recorded", async () => {
    await refused(record(other, j2), 'GROWTH_NOT_FOUND');
    await refused(manual(u, w2, 'x', { connectionId: other.connections.x }), 'GROWTH_NOT_FOUND');
    await refused(manual(u, w2, 'x', { contentVersionId: other.seedContent }), 'GROWTH_NOT_FOUND');
    await refused(manual(u, w2, 'x', { contentVersionId: u.seedContent }), 'GROWTH_NOT_FOUND');
    await refused(record(u, await job(u, null, ['x'])), 'GROWTH_INPUT_INVALID');
  });
  await it('17 a manual publication said twice is one; a link another work already has is refused; the future is refused', async () => {
    const w = await work(u), url = 'https://www.instagram.com/p/g17/';
    const first = await manual(u, w, 'instagram', { url });
    assert.equal((await manual(u, w, 'instagram', { url })).id, first.id);
    await refused(manual(u, await work(u), 'instagram', { url }), 'GROWTH_POST_TAKEN');
    await refused(manual(u, w, 'instagram', { publishedAt: new Date(Date.now() + 86_400_000).toISOString() }), 'GROWTH_INPUT_INVALID');
  });

  // ---------------------------------------------------------------- platform posts
  await it('18 a post is matched by the publish id or the same link, and by nothing that only looks alike', async () => {
    const lookalike = await post(u, 'youtube', { url: 'https://www.youtube.com/watch?v=g15&t=1', metrics: { views: 5 } });
    const yt = async () => (await of(u, w2)).find(p => p.platform === 'youtube');
    assert.equal((await yt()).postId, null);
    const byId = await post(u, 'youtube', { publishId: 'sp_g15', metrics: { views: 7 } });
    assert.equal((await yt()).postId, byId);
    assert.notEqual(byId, lookalike);
    const w = await work(u), url = 'https://www.instagram.com/p/g18/', p = await manual(u, w, 'instagram', { url });
    const byLink = await post(u, 'instagram', { url, metrics: { views: 1 } });
    assert.equal((await row('growth_publications', p.id)).post_id, byLink, 'the link arrives after the publication');
    const early = await post(u, 'instagram', { url: 'https://www.instagram.com/p/g18b/', metrics: { views: 1 } });
    assert.equal((await row('growth_publications', (await manual(u, w, 'instagram', { url: 'https://www.instagram.com/p/g18b/' })).id)).post_id, early, 'and before it');
  });
  await it('19 the publish id of one platform is not a match for the post of another platform or another user', async () => {
    const w = await work(u), j = await job(u, w, ['instagram', 'tiktok']);
    await record(u, j);
    await receipt(j, { state: 'completed', provider: 'sp_g19', results: { [u.connections.instagram]: { status: 'published' }, [u.connections.tiktok]: { status: 'published' } } });
    await post(other, 'instagram', { publishId: 'sp_g19' });
    assert.ok((await of(u, w)).every(p => p.postId === null));
    const tk = await post(u, 'tiktok', { publishId: 'sp_g19' });
    assert.deepEqual((await of(u, w)).map(p => [p.platform, p.postId]).sort(), [['instagram', null], ['tiktok', tk]]);
  });
  await it('20 two posts with the same proof are not guessed between', async () => {
    const w = await work(u), url = 'https://www.instagram.com/p/g20/';
    await post(u, 'instagram', { url }); await post(u, 'instagram', { url });
    assert.equal((await row('growth_publications', (await manual(u, w, 'instagram', { url })).id)).post_id, null);
  });
  const attach = async (m, publicationId, postId, reason = null, extra = {}) => run('attach_post', m, { publicationId, postId, reason,
    expectedRevision: (await row('growth_publications', publicationId))?.revision ?? 1, ...extra });
  await it("21 by hand: another user's post, another platform, a stale version and an unsent publication are refused", async () => {
    const p = await manual(u, await work(u), 'instagram');
    await refused(attach(u, p.id, await post(other, 'instagram')), 'GROWTH_NOT_FOUND');
    await refused(attach(u, p.id, await post(u, 'tiktok')), 'GROWTH_PLATFORM_MISMATCH');
    await refused(attach(u, p.id, await post(u, 'instagram'), null, { expectedRevision: 99 }), 'GROWTH_VERSION_CONFLICT');
    await refused(attach(other, p.id, await post(other, 'instagram')), 'GROWTH_NOT_FOUND');
    const unsent = (await record(u, await job(u, await work(u), ['instagram']))).publications[0];
    await refused(attach(u, unsent.id, await post(u, 'instagram')), 'GROWTH_NOT_PUBLISHED');
  });
  await it('22 one post counts for one publication; moving it needs a reason and leaves the first without it', async () => {
    const [a, b] = [await manual(u, await work(u), 'instagram'), await manual(u, await work(u), 'instagram')];
    const s = await post(u, 'instagram', { url: 'https://www.instagram.com/p/g22/', metrics: { views: 10 } });
    await attach(u, a.id, s);
    await refused(attach(u, b.id, s), 'GROWTH_POST_TAKEN');
    assert.equal((await attach(u, b.id, s, 'wrong work')).movedFrom, a.id);
    assert.deepEqual([(await row('growth_publications', a.id)).post_id, (await row('growth_publications', b.id)).post_id], [null, s]);
    await refused(attach(u, b.id, null), 'GROWTH_REASON_REQUIRED');
    await attach(u, b.id, null, 'not this one either');
    await post(u, 'instagram', { key: (await row('social_posts', s)).platform_post_id, url: 'https://www.instagram.com/p/g22/', publishId: 'sp_g22' });
    assert.equal((await row('growth_publications', b.id)).post_id, null, 'a refresh does not put back what the user took off');
  });
  await it('23 publish_monitor_link_post keeps its account check and cannot contradict a publication', async () => {
    const mine = await work(u), foreign = await work(u, 'x', 'x'), p = await manual(u, mine, 'instagram'), s = await post(u, 'instagram');
    await refused(svc('SELECT publish_monitor_link_post($1,$2,$3) v', [u.a, s, foreign]), 'PUBLISH_MONITOR_WORK_ITEM_MISMATCH');
    await attach(u, p.id, s);
    await refused(svc('SELECT publish_monitor_link_post($1,$2,$3) v', [u.a, s, await work(u)]), 'PUBLISH_MONITOR_WORK_ITEM_MISMATCH');
    await svc('SELECT publish_monitor_link_post($1,$2,$3) v', [u.a, s, mine]);
    await svc('SELECT publish_monitor_link_post($1,$2,NULL) v', [u.a, s]);
  });

  // ---------------------------------------------------------------- actuals
  const days = async (m, platform) => (await summary(m)).days.filter(d => d.platform === platform);
  await it('24 a post read many times counts once with its newest number; the same post under a second connection or typed in again too', async () => {
    const m = await member(), key = 'g24';
    const s = await post(m, 'youtube', { key, url: 'https://www.youtube.com/watch?v=g24', metrics: { views: 100 } });
    await c.query("INSERT INTO social_metric_snapshots(actor_id,connection_id,post_id,captured_on,source,metrics) VALUES($1,$2,$3,current_date-1,'postforme','{\"views\":60}')", [m.a, m.connections.youtube, s]);
    await post(m, 'youtube', { key: 'typed', url: 'https://www.youtube.com/watch?v=g24', source: 'manual', metrics: { views: 90 } });
    const [d] = await days(m, 'youtube');
    assert.deepEqual([d.posts, d.unread, d.value], [1, 0, 100]);
  });
  await it('25 X counts impressions only: views do not stand in for them, a missing number is unread and not zero', async () => {
    const m = await member();
    await post(m, 'x', { metrics: { views: 9999 } }); await post(m, 'x', { metrics: { impressions: 40 } });
    const [d] = await days(m, 'x');
    assert.deepEqual([d.metric, d.posts, d.unread, d.value], ['impressions', 2, 1, 40]);
    await post(m, 'tiktok', { metrics: { likes: 3 } });
    const [k] = await days(m, 'tiktok');
    assert.deepEqual([k.posts, k.unread, k.value], [1, 1, null]);
  });
  await it('26 a day is the day in the stage time zone; a post without a date is in no week but is named', async () => {
    const m = await member();
    const local = await v("SELECT to_char((now() AT TIME ZONE 'America/Los_Angeles')::date,'YYYY-MM-DD') v");
    await goals(m, [['instagram', [1, 1, 1, 1]]], { startsOn: local, timeZone: 'America/Los_Angeles' });
    await post(m, 'instagram', { at: await v("SELECT (($1::date+1)::timestamp-interval '30 minutes') AT TIME ZONE 'America/Los_Angeles' v", [local]), metrics: { views: 8 } });
    await post(m, 'instagram', { at: null, metrics: { views: 1000 } });
    const s = await summary(m);
    assert.deepEqual(s.days.map(d => [d.on, d.value]), [[local, 8]]);
    assert.deepEqual(s.undated, [{ platform: 'instagram', posts: 1 }]);
  });
  const decide = async (m, publicationId, target, extra = {}) => run('decide_review', m, {
    publicationId, expectedPublicationRevision: (await row('growth_publications', publicationId)).revision, variable: 'ending', change: 'end with one question', metric: 'comments',
    basis: { watchedVideo: false, comparedPosts: 3, asOf: new Date().toISOString(), facts: [{ name: 'views', value: 7653, source: 'platform' }] },
    decision: target ? 'accepted' : 'rejected', lessonId: null,
    target: target?.kind === 'slot' ? { expectedRevision: 1, contentVersionId: null, copyVersionId: null, ...target }
      : target ? { contentVersionId: null, copyVersionId: null, ...target } : null, ...extra });
  const settle = (m, id, result, extra = {}) => run('settle_try', m, { tryId: id, expectedRevision: 1, result, ...extra });
  await it('27 benchmark accounts, other brands and pretend publishes never count as own results', async () => {
    const m = await member();
    const bench = await v("INSERT INTO social_connections(actor_id,business_id,role,source,platform,profile_ref,status,consent_read) VALUES($1,$2,'benchmark','tikhub','tiktok','rival','connected',true) RETURNING id v", [m.a, m.business]);
    await post(m, 'tiktok', { connection: bench, source: 'tikhub', metrics: { views: 1e6 } });
    const target = await work(m), from = await manual(m, await work(m), 'tiktok');
    const d = await decide(m, from.id, { kind: 'work', id: target }), j = await job(m, target, ['tiktok']);
    await record(m, j);
    await receipt(j, { state: 'completed', provider: 'sim_g27', results: { [m.connections.tiktok]: { status: 'published' } } });
    const s = await post(m, 'tiktok', { publishId: 'sim_g27', metrics: { views: 5000 } });
    const all = await summary(m);
    assert.deepEqual(all.days, []);
    assert.deepEqual([all.publications[0].simulated, all.publications[0].postId], [true, s]);
    await refused(settle(m, d.tryId, { kind: 'settled', carriedOut: true, publicationId: all.publications[0].id, outcome: 'better' }), 'GROWTH_NO_DATA');
  });
  await it('28 a disconnected platform keeps its goal and its publication; its numbers are gone, not zero', async () => {
    const m = await member();
    await goals(m, [['youtube', [1, 1, 1, 1]]]);
    const p = await manual(m, await work(m), 'youtube', { url: 'https://www.youtube.com/watch?v=g28' });
    await post(m, 'youtube', { url: 'https://www.youtube.com/watch?v=g28', metrics: { views: 500 } });
    await svc('SELECT publish_monitor_disconnect($1,$2) v', [m.a, m.connections.youtube]);
    let s = await summary(m);
    assert.deepEqual([s.days.length, s.goals.length, count(s.connections, x => x.platform === 'youtube')], [0, 1, 0]);
    assert.deepEqual([s.publications[0].id, s.publications[0].postId, s.publications[0].connectionId], [p.id, null, null]);
    m.connections.youtube = await connect(m, 'youtube');
    const back = await post(m, 'youtube', { url: 'https://www.youtube.com/watch?v=g28', metrics: { views: 501 } });
    s = await summary(m);
    assert.deepEqual([s.publications.length, s.publications[0].postId, s.publications[0].connectionId], [1, back, m.connections.youtube], 'the same account connected again');
  });

  await it('42 a publication without numbers stays visible as waiting however many newer ones there are', async () => {
    const m = await member(), w = await work(m), old = await manual(m, w, 'youtube');
    await c.query(`INSERT INTO growth_publications(actor_id,business_id,work_item_id,platform,source,state,published_at,post_id)
      SELECT $1,$2,$3,'x','manual','failed',NULL,NULL FROM generate_series(1,250)`, [m.a, m.business, w]);
    const j = await job(m, w, ['tiktok']);
    await record(m, j);
    await receipt(j, { state: 'unknown' });
    const s = await summary(m);
    assert.equal(s.publications.length, 200);
    assert.ok(!s.publications.some(p => p.id === old.id));
    assert.deepEqual(s.waiting.map(x => [x.platform, x.on === null, x.publications]), [['tiktok', true, 1], ['youtube', false, 1]]);
    await post(m, 'youtube', { url: 'https://www.youtube.com/watch?v=g42', metrics: { views: 1 } });
    const { id: found } = await c.query("SELECT id FROM social_posts WHERE post_url='https://www.youtube.com/watch?v=g42'").then(x => x.rows[0]);
    await run('attach_post', m, { publicationId: old.id, postId: found, expectedRevision: old.revision, reason: null });
    assert.deepEqual((await summary(m)).waiting.map(x => x.platform), ['tiktok']);
  });

  await it('43 an account still being read page by page has no day it is read through, however recent its last success', async () => {
    const m = await member();
    const set = (cursor, days) => c.query('UPDATE social_connections SET refresh_cursor=$2,last_success_at=now()-make_interval(days=>$3) WHERE id=$1', [m.connections.x, cursor, days]);
    const through = async () => { const s = await summary(m); return [s.today, s.connections.find(x => x.platform === 'x').readThrough]; };
    const day = back => v("SELECT to_char((now() AT TIME ZONE 'UTC')::date-$1::int,'YYYY-MM-DD') v", [back]);
    assert.deepEqual(await through(), [await day(0), null], 'never read');
    await set('older-posts', 0);
    assert.deepEqual(await through(), [await day(0), null], 'stopped at the daily page cap');
    await set(null, 2);
    assert.deepEqual(await through(), [await day(0), await day(3)], 'read to its end two days ago');
  });

  // ---------------------------------------------------------------- review to the next step
  // Comparable platform readings, never the counts supplied by the caller.
  const daySeven = async (m, platform, pub, metrics, age) => {
    const at = new Date(Date.now() - age * 86400000);
    const id = await post(m, platform, { at, metrics });
    await c.query("UPDATE social_metric_snapshots SET captured_on=(SELECT (posted_at AT TIME ZONE 'UTC')::date+7 FROM social_posts WHERE id=$1) WHERE post_id=$1", [id]);
    await attach(m, pub.id, id, 'verified post');
    await svc('SELECT publish_monitor_settle_facts(100) v');
    return id;
  };
  const backdateAdoption = tryId => c.query("UPDATE growth_tries SET decided_at=now()-interval '20 days' WHERE id=$1", [tryId]);
  const src = await manual(u, await work(u, 'the very private title'), 'instagram');
  await daySeven(u, 'instagram', src, { views: 100, comments: 0 }, 30);
  const next = await slot(u);
  await it('T-504 stale or missing proof, invented watch receipts and raw figures cannot survive a review', async () => {
    const w = await work(u), target = { kind: 'work', id: w };
    await refused(decide(u, src.id, target, { expectedPublicationRevision: 0 }), 'GROWTH_VERSION_CONFLICT');
    await refused(decide(u, src.id, target, { expectedPublicationRevision: undefined }), 'GROWTH_VERSION_CONFLICT');
    await refused(decide(u, src.id, target, { target }), 'GROWTH_VERSION_CONFLICT');
    await refused(decide(u, src.id, { ...target, copyVersionId: randomUUID() }), 'GROWTH_VERSION_CONFLICT');
    await refused(decide(u, src.id, target, { basis: { watchedVideo: true } }), 'GROWTH_INPUT_INVALID');
    for (const change of ['播放 7,653 次', '１２％', '评论١٢', '七千六百次', '百分之五的人看完', '播放破万', '评论涨了三倍', 'Five thousand views', 'twenty likes']) {
      await refused(decide(u, src.id, target, { change }), 'GROWTH_INPUT_INVALID');
      await refused(decide(u, src.id, null, { change }), 'GROWTH_INPUT_INVALID');
      await refused(run('save_lesson', u, { change: { op: 'add', lessonId: randomUUID(), statement: change } }), 'GROWTH_INPUT_INVALID');
    }
    for (const statement of ['千万别先讲背景', '万一没人看懂就补一句', 'Ask one question']) {
      assert.equal((await c.query('SELECT growth_has_figures($1) AS blocked', [statement])).rows[0].blocked, false);
    }
    const lessonId = randomUUID();
    await run('save_lesson', u, { change: { op: 'add', lessonId, statement: '结尾只问一个问题' } });
    await refused(run('save_lesson', u, { change: { op: 'edit', lessonId, expectedRevision: 1, statement: '7.3%' } }), 'GROWTH_INPUT_INVALID');
    assert.equal((await row('growth_lessons', lessonId)).revision, 1);
  });
  const d1 = await decide(u, src.id, { kind: 'slot', id: next });
  await it('29 the change, its lesson and the next work are the same thing all the way (prototype defect: "ending" became "opening")', async () => {
    const w = await work(u);
    await take(u, next, w);
    await refused(decide(u, src.id, { kind: 'slot', id: next }, { variable: 'title' }), 'GROWTH_VERSION_CONFLICT');
    const s = await summary(u), x = s.tries.find(y => y.id === d1.tryId);
    assert.deepEqual([x.variable, x.change, x.targetSlotId, x.targetWorkItemId, x.publicationId], ['ending', 'end with one question', next, w, src.id]);
    assert.equal(s.lessons.find(l => l.id === d1.lessonId).statement, x.change);
    d1.work = w;
  });
  await it('30 one change at a time: a busy step, the same advice twice and the reviewed work itself are refused', async () => {
    await refused(decide(u, src.id, { kind: 'work', id: d1.work }, { variable: 'title' }), 'GROWTH_TARGET_TAKEN');
    await refused(decide(u, src.id, { kind: 'slot', id: await slot(u) }), 'GROWTH_TARGET_TAKEN');
    await refused(decide(u, src.id, { kind: 'work', id: (await row('growth_publications', src.id)).work_item_id }, { variable: 'title' }), 'GROWTH_INPUT_INVALID');
    assert.equal(await v("SELECT count(*)::int v FROM growth_tries WHERE business_id=$1 AND state='accepted'", [u.business]), 1);
  });
  await it("31 advice about another user's work, for another user's step or carrying the work's title is refused", async () => {
    await refused(decide(other, src.id, null), 'GROWTH_NOT_FOUND');
    const theirs = await manual(other, await work(other), 'tiktok');
    await refused(decide(other, theirs.id, { kind: 'slot', id: await slot(u) }), 'GROWTH_NOT_FOUND');
    await refused(decide(other, theirs.id, { kind: 'work', id: await work(u) }), 'GROWTH_NOT_FOUND');
    await refused(decide(u, src.id, null, { change: 'like the very private title, but shorter' }), 'GROWTH_TEXT_NAMES_WORK');
    const pendingWork = await work(u);
    const unsent = (await record(u, await job(u, pendingWork, ['instagram']))).publications[0];
    await refused(decide(u, src.id, { kind: 'work', id: pendingWork }, { variable: 'title' }), 'GROWTH_TARGET_PUBLISHED');
    await refused(decide(u, unsent.id, null), 'GROWTH_NOT_PUBLISHED');
  });
  await it('32 not carried out, no numbers, another work or another platform is never a win', async () => {
    const p = await manual(u, d1.work, 'instagram', { url: 'https://www.instagram.com/p/g32/' });
    const revision = (await row('growth_tries', d1.tryId)).revision;
    const win = (extra = {}) => settle(u, d1.tryId, { kind: 'settled', carriedOut: true, publicationId: p.id, outcome: 'better', ...extra }, { expectedRevision: revision });
    await refused(win({ carriedOut: false }), 'GROWTH_INPUT_INVALID');
    await refused(win({ publicationId: null }), 'GROWTH_NO_DATA');
    await refused(win(), 'GROWTH_NO_DATA');
    await post(u, 'instagram', { url: 'https://www.instagram.com/p/g32/', metrics: { likes: 5 } });
    await refused(win(), 'GROWTH_NO_DATA');
    await refused(win({ publicationId: src.id }), 'GROWTH_NOT_FOUND');
    await refused(win({ publicationId: (await manual(u, d1.work, 'x')).id }), 'GROWTH_PLATFORM_MISMATCH');
    await c.query("UPDATE social_metric_snapshots SET metrics='{\"views\":12}' WHERE post_id=(SELECT post_id FROM growth_publications WHERE id=$1)", [p.id]);
    await refused(win(), 'GROWTH_NO_DATA');
    const resultPost = await daySeven(u, 'instagram', p, { views: 12, comments: 3 }, 15);
    // A post published before adoption cannot be credited, even with a valid archive.
    await refused(win(), 'GROWTH_NO_DATA');
    assert.equal((await row('growth_lessons', d1.lessonId)).better, 0);
    await backdateAdoption(d1.tryId);
    // A same-day refresh cannot change the direction already recorded in the archive.
    await c.query(`UPDATE social_metric_snapshots SET metrics='{"views":15,"comments":0}' WHERE post_id=$1`, [resultPost]);
    await refused(win({ outcome: 'worse' }), 'GROWTH_INPUT_INVALID');
    await refused(win({ outcome: 'same' }), 'GROWTH_INPUT_INVALID');
    assert.equal((await row('growth_tries', d1.tryId)).state, 'accepted');
    await win();
    await refused(win(), 'GROWTH_TRY_CLOSED');
    const lesson = (await summary(u)).lessons.find(l => l.id === d1.lessonId);
    assert.deepEqual([lesson.better, lesson.same, lesson.worse], [1, 0, 0], 'counted once');
  });
  await it('33 an insufficient or withdrawn result adds nothing to the lesson, and skipping requires withdrawal first', async () => {
    const p = await manual(u, await work(u), 'instagram'), s = await slot(u);
    const d = await decide(u, p.id, { kind: 'slot', id: s }, { lessonId: d1.lessonId });
    await settle(u, d.tryId, { kind: 'settled', carriedOut: false, publicationId: null, outcome: 'insufficient' });
    const again = await decide(u, p.id, { kind: 'slot', id: s }, { lessonId: d1.lessonId });
    await refused(plan(u, [{ op: 'skip', slotId: s }]), 'GROWTH_VERSION_CONFLICT');
    assert.equal((await row('growth_tries', again.tryId)).state, 'accepted');
    await settle(u, again.tryId, { kind: 'withdrawn' });
    await plan(u, [{ op: 'skip', slotId: s }]);
    assert.equal((await row('growth_tries', again.tryId)).state, 'withdrawn');
    const l = await row('growth_lessons', d1.lessonId);
    assert.deepEqual([l.better, l.same, l.worse], [1, 0, 0]);
    const to = { kind: 'slot', id: await slot(u) };
    await refused(decide(u, p.id, to, { lessonId: d1.lessonId, change: 'use another cover' }), 'GROWTH_LESSON_DIFFERS');
    await refused(decide(u, p.id, to, { lessonId: d1.lessonId, variable: 'cover' }), 'GROWTH_LESSON_DIFFERS');
  });
  await it("34 lessons: another user's is not found, a stale edit is refused, a removed one is gone", async () => {
    const lessonId = randomUUID();
    const save = (m, change) => run('save_lesson', m, { change: { lessonId, ...change } });
    await save(u, { op: 'add', platform: null, statement: 'my own rule' });
    await refused(save(other, { op: 'edit', expectedRevision: 1, statement: 'taken over' }), 'GROWTH_NOT_FOUND');
    await refused(save(other, { op: 'add', platform: null, statement: 'same id' }), 'GROWTH_INPUT_INVALID');
    await save(u, { op: 'choose', expectedRevision: 1, choice: 'off' });
    await refused(save(u, { op: 'edit', expectedRevision: 1, statement: 'late' }), 'GROWTH_VERSION_CONFLICT');
    await save(u, { op: 'edit', expectedRevision: 2, statement: 'my own better rule' });
    await save(u, { op: 'remove', expectedRevision: 3 });
    assert.equal(count((await summary(u)).lessons, l => l.id === lessonId), 0);
  });
  await it('44 one real publication is one sample, and advice for something already out is refused', async () => {
    const m = await member(), from = await manual(m, await work(m), 'x'), w = await work(m), url = 'https://x.com/i/status/44';
    await goals(m, [['x', [1, 1, 1, 1]]]);
    const originalPost = await daySeven(m, 'x', from, { impressions: 100, comments: 5 }, 130);
    const d = await decide(m, from.id, { kind: 'work', id: w }), p = await manual(m, w, 'x', { url });
    await post(m, 'x', { url, metrics: { impressions: 90 } });
    const win = async tryId => settle(m, tryId, { kind: 'settled', carriedOut: true, publicationId: p.id, outcome: 'better' }, { expectedRevision: (await row('growth_tries', tryId)).revision });
    await refused(win(d.tryId), 'GROWTH_NO_DATA');
    await daySeven(m, 'x', p, { impressions: 90, comments: 6 }, 15);
    await backdateAdoption(d.tryId);
    // The original post's snapshot has expired, its archived reading remains.
    await svc('SELECT publish_monitor_snapshot_prune(50000) v');
    assert.equal((await c.query('SELECT 1 FROM social_metric_snapshots WHERE post_id=$1', [originalPost])).rowCount, 0);
    await win(d.tryId);
    await refused(decide(m, from.id, { kind: 'work', id: w }, { lessonId: d.lessonId }), 'GROWTH_TARGET_PUBLISHED');
    const s = await slot(m, { platforms: ['x'] }), again = await decide(m, from.id, { kind: 'slot', id: s }, { lessonId: d.lessonId });
    await refused(take(m, s, w), 'GROWTH_TARGET_PUBLISHED');
    await refused(take(m, s, (await row('growth_publications', from.id)).work_item_id), 'GROWTH_TARGET_PUBLISHED');
    assert.equal((await row('growth_plan_slots', s)).state, 'open');
    // Even if the two ever met (a receipt arriving in between), the second count is refused.
    await c.query('UPDATE growth_tries SET target_work_item_id=$2 WHERE id=$1', [again.tryId, w]);
    await backdateAdoption(again.tryId);
    await refused(win(again.tryId), 'GROWTH_RESULT_COUNTED');
    assert.equal((await row('growth_lessons', d.lessonId)).better, 1);
  });
  await it('T-504 server checks the selected metric and direction, including equality and zero', async () => {
    for (const [comments, outcome] of [[0, 'worse'], [2, 'same'], [null, null]]) {
      const m = await member(), from = await manual(m, await work(m), 'instagram'), w = await work(m);
      await daySeven(m, 'instagram', from, { views: 50, comments: 2 }, 30);
      const d = await decide(m, from.id, { kind: 'work', id: w });
      const p = await manual(m, w, 'instagram');
      await daySeven(m, 'instagram', p, { views: 500, comments }, 15);
      await backdateAdoption(d.tryId);
      const submit = value => settle(m, d.tryId, { kind: 'settled', carriedOut: true, publicationId: p.id, outcome: value });
      await refused(submit('better'), outcome ? 'GROWTH_INPUT_INVALID' : 'GROWTH_NO_DATA');
      assert.equal((await row('growth_lessons', d.lessonId)).better, 0);
      if (outcome) {
        await submit(outcome);
        assert.equal((await row('growth_lessons', d.lessonId))[outcome], 1);
      }
    }
  });
  await it('46 advice for one platform needs a step on that platform and must be withdrawn before removal', async () => {
    const m = await member(), from = await manual(m, await work(m), 'x');
    await goals(m, [['x', [1, 1, 1, 1]]]);
    await refused(decide(m, from.id, { kind: 'slot', id: await slot(m) }), 'GROWTH_PLATFORM_MISMATCH');
    const slotId = await slot(m, { platforms: ['instagram', 'x'] }), d = await decide(m, from.id, { kind: 'slot', id: slotId });
    const change = platforms => plan(m, [{ op: 'edit', slotId, slot: { platforms, plannedOn: start, direction: null, title: null } }]);
    await change(['x']);
    assert.equal((await row('growth_tries', d.tryId)).state, 'accepted');
    await refused(change(['instagram']), 'GROWTH_VERSION_CONFLICT');
    assert.equal((await row('growth_tries', d.tryId)).state, 'accepted');
    await settle(m, d.tryId, { kind: 'withdrawn' });
    await change(['instagram']);
    assert.equal((await row('growth_tries', d.tryId)).state, 'withdrawn');
    // Accepted for a work, before or after it took a step planned for another platform: a new day for the step does not lose it.
    const w = await work(m), later = await decide(m, from.id, { kind: 'work', id: w });
    await take(m, slotId, w);
    await change(['instagram']);
    assert.deepEqual([(await row('growth_tries', later.tryId)).state, (await row('growth_tries', later.tryId)).target_work_item_id], ['accepted', w]);
  });
  await it('45 the sentence of a tested lesson cannot be swapped under its count', async () => {
    const l = await row('growth_lessons', d1.lessonId), edit = statement => run('save_lesson', u, { change: { op: 'edit', lessonId: l.id, expectedRevision: l.revision, statement } });
    await refused(edit('use another cover'), 'GROWTH_LESSON_TESTED');
    const now = await row('growth_lessons', l.id);
    assert.deepEqual([now.statement, now.better, now.revision], [l.statement, l.better, l.revision]);
  });

  // ---------------------------------------------------------------- deleting a work
  await it('35 a deleted work takes its publications, numbers and evidence with it; the lesson and its count stay (Owner 2026-12-23)', async () => {
    const m = await member();
    await goals(m, [['instagram', [1, 1, 1, 1]]]);
    const title = 'a title nobody may read again', gone = await work(m, title), s = await slot(m, { title });
    await take(m, s, gone);
    const j = await job(m, gone, ['instagram']);
    await record(m, j);
    await receipt(j, { state: 'completed', provider: 'sp_g35', results: { [m.connections.instagram]: { status: 'published', url: 'https://www.instagram.com/p/g35/' } } });
    await post(m, 'instagram', { key: 'g35', publishId: 'sp_g35', url: 'https://www.instagram.com/p/g35/', metrics: { views: 4321 } });
    const pub = (await of(m, gone))[0], step = await slot(m), d = await decide(m, pub.id, { kind: 'slot', id: step });
    assert.equal((await days(m, 'instagram'))[0].value, 4321);
    await erase(m, gone);
    const after = await summary(m);
    assert.deepEqual([after.days, after.publications], [[], []]);
    assert.deepEqual([after.slots.find(x => x.id === s).state, after.slots.find(x => x.id === s).title], ['removed', null]);
    const lesson = after.lessons.find(l => l.id === d.lessonId);
    assert.deepEqual([lesson.statement, lesson.sourceDeleted], ['end with one question', true]);
    const kept = await row('growth_tries', d.tryId);
    assert.deepEqual([kept.state, kept.source_deleted, kept.basis, kept.publication_id], ['accepted', true, {}, null], 'what to do next still stands');
    const tables = ['growth_plan_slots', 'growth_tries', 'growth_lessons', 'growth_requests', 'growth_erased_posts'];
    const rows = await Promise.all(tables.map(async table =>
      (await c.query(`SELECT * FROM ${table} WHERE business_id=$1`, [m.business])).rows));
    const checkErased = data => {
      const text = JSON.stringify(data, (_key, value) => {
        // Compare metrics as complete values, including numbers serialized as strings inside receipts.
        assert.ok(![4321, 7653, '4321', '7653'].includes(value), `"${value}" is still stored`);
        return value;
      });
      for (const trace of [title, 'g35']) assert.ok(!text.includes(trace), `"${trace}" is still stored`);
    };
    checkErased(rows);
    checkErased({ id: '43210000-0000-4000-8000-000000007653' });
    assert.throws(() => checkErased({ result: { views: 4321 } }), /"4321" is still stored/);
    assert.throws(() => checkErased({ basis: { facts: [{ value: '7653' }] } }), /"7653" is still stored/);
    Object.assign(m, { gone, j });
    u.deleted = m;
  });
  await it('36 a later refresh, a new connection, a typed-in copy, a late receipt or a hand attach does not bring it back', async () => {
    const m = u.deleted;
    await post(m, 'instagram', { key: 'g35', publishId: 'sp_g35', url: 'https://www.instagram.com/p/g35/', metrics: { views: 5000 } });
    await svc('SELECT publish_monitor_disconnect($1,$2) v', [m.a, m.connections.instagram]);
    m.connections.instagram = await connect(m, 'instagram');
    const s = await post(m, 'instagram', { key: 'g35', metrics: { views: 5001 } });
    await post(m, 'instagram', { key: 'copy', url: 'https://www.instagram.com/p/g35/', source: 'manual', metrics: { views: 5002 } });
    await receipt(m.j, { state: 'completed', results: { late: { status: 'published', url: 'https://www.instagram.com/p/g35/' } } });
    const p = await manual(m, await work(m), 'instagram');
    await refused(attach(m, p.id, s), 'GROWTH_POST_DELETED');
    await refused(manual(m, await work(m), 'instagram', { url: 'https://www.instagram.com/p/g35/' }), 'GROWTH_POST_DELETED');
    await refused(record(m, m.j), 'GROWTH_WORK_DELETED');
    assert.deepEqual((await summary(m)).days, []);
  });
  await it('37 a post that goes out only after its work was deleted is not counted either', async () => {
    const m = await member(), w = await work(m), j = await job(m, w, ['x'], { state: 'dispatching' });
    await record(m, j);
    await erase(m, w);
    await receipt(j, { state: 'completed', provider: 'sp_g37', results: { [m.connections.x]: { status: 'published', url: 'https://x.com/i/status/37' } } });
    await post(m, 'x', { publishId: 'sp_g37', metrics: { impressions: 77 } });
    await post(m, 'x', { url: 'https://x.com/i/status/37', metrics: { impressions: 78 } });
    const s = await summary(m);
    assert.deepEqual([s.days, s.publications], [[], []]);
  });
  await it('38 deleting the next work withdraws the change planned for it, and the change can be planned again', async () => {
    const m = await member(), p = await manual(m, await work(m), 'x'), target = await work(m);
    const d = await decide(m, p.id, { kind: 'work', id: target });
    await erase(m, target);
    assert.equal((await row('growth_tries', d.tryId)).state, 'withdrawn');
    await decide(m, p.id, { kind: 'work', id: await work(m) }, { lessonId: d.lessonId });
  });

  // ---------------------------------------------------------------- reads and account erasure
  await it('39 older publications page without gaps or repeats, and a foreign cursor is not found', async () => {
    const m = await member(), w = await work(m);
    for (let i = 0; i < 7; i++) await manual(m, w, 'x', { url: `https://x.com/i/status/39${i}` });
    const page = cursor => svc('SELECT growth_publications_page($1,$2,$3,3) v', [m.a, m.business, cursor]);
    const seen = [];
    for (let cursor = null, n = 0; n < 5; n++) { const got = await page(cursor); seen.push(...got.rows.map(r => r.id)); cursor = got.nextCursor; if (!cursor) break; }
    assert.deepEqual([seen.length, new Set(seen).size], [7, 7]);
    await refused(page(src.id), 'GROWTH_NOT_FOUND');
  });
  await it('40 a closed account writes and reads nothing, and its erasure leaves no row behind', async () => {
    const m = await member();
    await goals(m, [['x', [1, 1, 1, 1]]]);
    const w = await work(m), p = await manual(m, w, 'x', { url: 'https://x.com/i/status/40' });
    await post(m, 'x', { url: 'https://x.com/i/status/40', metrics: { impressions: 1 } });
    await decide(m, p.id, { kind: 'slot', id: await slot(m, { platforms: ['x'] }) });
    await erase(m, await work(m));
    const copy = await run('save_copy', m, { workItemId: w, expectedVersion: 0, title: 'Private', description: 'Private details' });
    await closeAccount(c, { actor: m.a });
    await refused(svc('SELECT growth_work_copy($1,$2,$3,NULL) v', [m.a, m.business, w]), 'PUBLISH_MONITOR_ACCOUNT_CLOSED');
    await refused(manual(m, w, 'x'), 'PUBLISH_MONITOR_ACCOUNT_CLOSED');
    await refused(summary(m), 'GROWTH_NOT_FOUND');
    assert.ok(await v('SELECT publish_monitor_erasure_remaining($1)::int v', [m.a]) > 0);
    await c.query('SELECT account_erasure_scrub_content($1)', [m.a]);
    for (let i = 0; i < 12; i++) await c.query('SELECT account_erasure_local_cleanup($1,true)', [m.a]);
    const removed = await row('opc_content_versions', copy.id);
    assert.ok(!removed || (removed.erased_at && removed.title === null && removed.body === null));
    for (const table of ['stages', 'goals', 'plan_slots', 'publications', 'tries', 'lessons', 'requests', 'erased_posts']) {
      assert.equal(await v(`SELECT count(*)::int v FROM growth_${table} WHERE actor_id=$1`, [m.a]), 0, table);
    }
  });
  await it('41 every platform and every other brand of the same user stays apart', async () => {
    assert.equal((await summary(other)).publications.length, 1);
    assert.deepEqual((await summary(u)).goals.map(g => g.platform), ['instagram', 'x']);
    assert.ok(PLATFORMS.length === 4);
  });
  assert.ok(report.cases >= 30);
} catch (error) { report.failed = String(error.stack ?? error); process.exitCode = 1; }
finally { await db.close(); console.log(JSON.stringify(report, null, 2)); }
