/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
// GROWTH-LOOP: what the database answers must be exactly what the application's contract accepts (packages/api/src/shared/growth/contract.ts), and the
// database refuses only with codes the application knows. The contract is loaded from its source, so neither side can change alone.
// Run: node packages/db/tests/growth-loop/shape-local.mjs --local-only
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { registerHooks } from 'node:module';
import { localDb } from '../runtime-view-perf/local-db.mjs';
import { growthSql, tools } from './fixtures.mjs';

// The application's files import each other without an extension; Node runs them as they are once that is filled in.
registerHooks({ resolve: (spec, context, next) => next(/\/shared\/growth\//.test(context.parentURL ?? '') && /^\.\/\w+$/.test(spec) ? `${spec}.ts` : spec, context) });
const { coachFacts, growthSummary, publicationsPage, GROWTH_ERRORS } = await import('../../../api/src/shared/growth/index.ts');

const db = await localDb();
const report = { build: db.build, checks: [] };
try {
  const migration = growthSql();
  await db.client.query(migration);
  const { run, summary, member, svc, work, manual, post, goals, today, job, receipt, v } = await tools(db);
  const codes = [...new Set(migration.match(/growth_refuse\('GROWTH_[A-Z_]+'\)/g).map(call => call.slice(15, -2)))];
  assert.deepEqual(codes.filter(code => !GROWTH_ERRORS.includes(code)), []);
  report.checks.push(`${codes.length} refusal codes are all known to the application`);

  const m = await member(), parse = async () => growthSummary.parse(await summary(m));
  assert.equal((await parse()).stage, null);
  report.checks.push('an empty account');
  const { stageId } = await goals(m, [['x', [100, 100, 100, 100]], ['tiktok', [1, 1, 1, 1]]]);
  const slotId = randomUUID();
  await run('save_slots', m, { stageId, expectedPlanRevision: 0, changes: [{ op: 'add', slotId, slot: { platforms: ['x'], plannedOn: await today(), direction: 'd', title: null } }] });
  const first = await work(m, 'title number one'), second = await work(m, 'title number two');
  const p = await manual(m, first, 'x', { url: 'https://x.com/i/status/1' });
  await post(m, 'x', { url: 'https://x.com/i/status/1', metrics: { impressions: 40 } });
  await post(m, 'tiktok', { at: null, metrics: {} });
  const jobId = await job(m, second, ['tiktok'], { provider: 'sim_1' });
  await run('record_publication', m, { source: 'job', jobId, contentVersionId: null });
  await receipt(jobId, { state: 'completed', results: { [m.connections.tiktok]: { status: 'published', url: 'https://example.com/v' } } });
  const lessonId = randomUUID();
  await run('save_lesson', m, { change: { op: 'add', lessonId, platform: null, statement: 'say the result first' } });
  await run('decide_review', m, { publicationId: p.id, expectedPublicationRevision: (await parse()).publications.find(x => x.id === p.id).revision, variable: 'opening', change: 'say the result first', metric: 'impressions',
    basis: { watchedVideo: false, comparedPosts: 0, asOf: new Date().toISOString(), facts: [] }, decision: 'accepted', target: { kind: 'slot', id: slotId, expectedRevision: 1, contentVersionId: null, copyVersionId: null }, lessonId: null });
  const full = await parse();
  assert.deepEqual([full.goals.length, full.slots.length, full.publications.length, full.tries.length, full.undated.length], [2, 1, 2, 1, 1]);
  assert.ok(full.lessons.length >= 1 && full.connections.length === 4 && full.publications.some(row => row.simulated));
  report.checks.push('an account with every kind of record');
  const page = publicationsPage.parse(await svc('SELECT growth_publications_page($1,$2,NULL,1) v', [m.a, m.business]));
  assert.ok(page.rows.length === 1 && page.nextCursor === page.rows[0].id);
  report.checks.push('a page of older publications');
  const facts = coachFacts(full);
  assert.deepEqual(facts.published, { works: 1, publications: 1, atLeast: false });
  assert.deepEqual(facts.goal.platforms.map(row => [row.platform, row.value]).sort(), [['tiktok', null], ['x', 40]]);
  assert.equal(facts.tries[0].targetSlotId, slotId);
  assert.equal(await v('SELECT count(*)::int v FROM growth_publications WHERE simulated', []), 1);
  report.checks.push('the coach is told the same facts');
  await db.client.query(`INSERT INTO growth_tries(actor_id,business_id,platform,variable,change,metric,basis,state,decided_at)
    SELECT $1,$2,'x','opening','start strong','impressions','{}','accepted',now()+interval '1 second' FROM generate_series(1,101)`,
    [m.a,m.business]);
  await db.client.query(`INSERT INTO growth_lessons(id,actor_id,business_id,platform,statement,origin,updated_at)
    SELECT gen_random_uuid(),$1,$2,'x','ask a question','review',now()+interval '1 second' FROM generate_series(1,201)`,
    [m.a,m.business]);
  const crowded = coachFacts(await parse(), 'x');
  assert.ok(crowded.tries.some(t => t.targetSlotId === slotId));
  assert.ok(crowded.lessons.some(l => l.id === lessonId && l.chosenByUser));
  report.checks.push('current trial and manual choice survive both database and coach limits');
} catch (error) { report.failed = String(error.stack ?? error); process.exitCode = 1; }
finally { await db.close(); console.log(JSON.stringify(report, null, 2)); }
