/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { createRequire } from 'node:module';
import { localDb, root } from '../runtime-view-perf/local-db.mjs';
import { tools } from './fixtures.mjs';

const db = await localDb();
try {
  const { c, svc, v, member, goals, today, run, summary, refused, row } = await tools(db);
  const m = await member(), other = await member();
  const { stageId } = await goals(m, [['instagram', [100,200,300,400]]]);
  const slotId = randomUUID(), next = randomUUID(), platform = 'instagram', plannedOn = await today();
  await run('save_slots', m, { stageId, expectedPlanRevision: 0,
    changes: [slotId, next].map(id => ({ op: 'add', slotId: id, slot: { platforms: [platform], plannedOn, title: 'Plan', direction: 'Story' } })) });
  const start = { requestId: randomUUID(), slotId, platform, expectedRevision: 1, title: 'My first draft' };
  await refused(run('start_work', other, start), 'GROWTH_NOT_FOUND');
  await refused(run('start_work', m, { ...start, platform: 'x' }), 'GROWTH_PLATFORM_MISMATCH');
  const { Client } = createRequire(root + '/package.json')('pg');
  const secondTab = new Client({ host: '127.0.0.1', port: c.port, user: c.user, database: c.database });
  const parallel = async (name, command) => {
    const [one, two] = await Promise.all([run(name, m, command), run(name, m, command, secondTab)]);
    assert.deepEqual(one, two);
    return one;
  };
  await secondTab.connect();
  try {
    const first = await parallel('start_work', start);
    const { workItemId } = first;
    assert.equal((await row('growth_plan_slots', slotId)).title, start.title);
    assert.deepEqual(await run('start_work', m, start), first);
    await refused(run('start_work', m, { ...start, requestId: randomUUID() }), 'GROWTH_VERSION_CONFLICT');
    const save = (parent = null) => svc("SELECT opc_content_manual_save($1,$2,$3,$4,$5,'brief','final','title','text') v",
      [m.a,workItemId,randomUUID(),parent?.version ?? 0,parent?.id ?? null]);
    const old = await save();
    const body = await save(old);
    const copy = await run('save_copy', m, { workItemId, title: 'A new title', description: 'About', expectedVersion: 0 });
    const send = { requestId: randomUUID(), slotId, platform, workItemId, contentVersionId: body.id, copyVersionId: copy.id };
    await refused(run('simulate_publication', other, send), 'GROWTH_NOT_FOUND');
    await refused(run('simulate_publication', m, { ...send, contentVersionId: old.id }), 'GROWTH_VERSION_CONFLICT');
    await refused(run('simulate_publication', m, { ...send, copyVersionId: old.id }), 'GROWTH_VERSION_CONFLICT');
    await refused(run('simulate_publication', m, { ...send, slotId: next }), 'GROWTH_PLATFORM_MISMATCH');
    assert.equal((await summary(m)).publications.length, 0);
    const receipt = await parallel('simulate_publication', send);
    assert.deepEqual(await run('simulate_publication', m, send), receipt);
    assert.deepEqual(await run('simulate_publication', m, { ...send, requestId: randomUUID() }), receipt);
    const facts = await summary(m);
    assert.equal(facts.publications.length, 1);
    const [pub] = facts.publications;
    assert.equal(pub.simulated, true);
    assert.equal(pub.id, receipt.publicationId);
    assert.equal(pub.state, 'published');
    assert.equal(pub.contentVersionId, body.id);
    assert.equal(pub.connectionId, null);
    assert.equal(pub.jobId, null);
    const stored = await row('growth_publications', pub.id);
    assert.equal(stored.copy_version_id, copy.id);
    assert.equal(stored.auto_match, false);
    assert.equal(await v('SELECT count(*)::int v FROM social_publish_jobs WHERE actor_id=$1', [m.a]), 0);
    assert.equal(await v('SELECT credits v FROM profiles WHERE id=$1', [m.a]), 100);
    const change = 'Ask a question first';
    await run('decide_review', m, { publicationId: pub.id, variable: 'opening', change, metric: 'views',
      basis: { watchedVideo: false, comparedPosts: 0, asOf: new Date().toISOString(), facts: [] }, decision: 'accepted',
      target: { kind: 'slot', id: next }, lessonId: null });
    const second = await run('start_work', m, { ...start, requestId: randomUUID(), slotId: next, title: 'Follow up' });
    const [lesson] = (await summary(m)).tries;
    assert.equal(lesson.targetWorkItemId, second.workItemId);
    assert.equal(lesson.change, change);
  } finally { await secondTab.end(); }
  console.log('First loop: saved versions, simulated publication, retries and review handoff passed');
} finally { await db.close(); }
