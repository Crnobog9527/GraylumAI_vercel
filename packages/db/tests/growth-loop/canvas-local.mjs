/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { createRequire } from 'node:module';
import { localDb, root } from '../runtime-view-perf/local-db.mjs';
import { tools } from './fixtures.mjs';

const db = await localDb();
try {
  const { c, svc, v, member, goals, today, run, summary, refused, row, erase } = await tools(db);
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
    const reopen = (user, biz) => svc('SELECT growth_simulation_receipt($1,$2,$3) v', [user.a,biz,pub.id]);
    await refused(reopen(other, m.business), 'GROWTH_NOT_FOUND');
    await refused(reopen(m, other.business), 'GROWTH_NOT_FOUND');
    const versions = { contentVersion: body.version, copyVersion: copy.version };
    assert.deepEqual(await reopen(m, m.business), versions);
    await save(body);
    assert.deepEqual(await reopen(m, m.business), versions);
    const change = 'Ask a question first';
    await run('decide_review', m, { publicationId: pub.id, variable: 'opening', change, metric: 'views',
      basis: { watchedVideo: false, comparedPosts: 0, asOf: new Date().toISOString(), facts: [] }, decision: 'accepted',
      target: { kind: 'slot', id: next }, lessonId: null });
    const second = await run('start_work', m, { ...start, requestId: randomUUID(), slotId: next, title: 'Follow up' });
    const [lesson] = (await summary(m)).tries;
    assert.equal(lesson.targetWorkItemId, second.workItemId);
    assert.equal(lesson.change, change);
    await erase(m, workItemId);
    await refused(reopen(m, m.business), 'GROWTH_NOT_FOUND');
  } finally { await secondTab.end(); }
  // During a platform-specific positioning revision, creating work must not
  // silently invalidate the binding. Both confirmation and publication still run.
  {
    const m = await member(), acct = m.accounts.youtube;
    const { stageId } = await goals(m, [['youtube', [100,200,300,400]]]);
    const ids = [randomUUID(), randomUUID()];
    await run('save_slots', m, { stageId, expectedPlanRevision: 0, changes: ids.map(slotId => ({
      op: 'add', slotId, slot: { platforms: ['youtube'], plannedOn, title: 'Video', direction: 'Story' },
    })) });
    const g=(await c.query(`SELECT d.registration,p.module_id,p.skill_id,r.revision_id FROM artifact_versions ver JOIN opc_drafts d ON d.project_id=ver.project_id JOIN artifact_projects p ON p.id=d.project_id JOIN artifact_rounds r ON r.id=ver.round_id WHERE ver.id=$1`,[m.version])).rows[0];
    const project=randomUUID(),round=randomUUID(),request=randomUUID();
    const draft=await v('SELECT bill2_create_draft($1) v',[m.a]);
    await c.query("INSERT INTO artifact_projects(id,actor_id,module_id,skill_id,work_kind) VALUES($1,$2,$3,$4,'positioning')",[project,m.a,g.module_id,g.skill_id]);
    const ses=await v("INSERT INTO runtime_sessions(actor_id,scope,start_request_id,start_payload) VALUES($1,$2,$3,'{}') RETURNING id v",[m.a,{kind:'positioning_draft',draftId:draft},request]);
    await c.query(`INSERT INTO artifact_rounds(id,project_id,revision_id,package_hash,workflow,workflow_hash,template_hash,steps) VALUES($1,$2,$3,$4,'{"steps":[]}',$5,$5,'{}')`,[round,project,g.revision_id,'b'.repeat(64),'c'.repeat(64)]);
    await c.query("INSERT INTO opc_drafts VALUES($1,$2,$3,$4,$5,$6,$7,'mentor')",[draft,m.a,project,round,ses,request,g.registration]);
    await c.query('INSERT INTO opc_draft_businesses VALUES($1,$2)',[draft,m.business]);
    await c.query('INSERT INTO opc_account_strategy_drafts(account_project_id,draft_id,actor_id,root_source_version_id,base_source_version_id,base_account_revision) SELECT project_id,$2,$3,source_version_id,source_version_id,revision FROM opc_accounts WHERE project_id=$1',[acct,draft,m.a]);
    const startVideo = slotId => run('start_work', m, { slotId, platform: 'youtube', expectedRevision: 1, title: 'Video' });
    const first = await startVideo(ids[0]);
    assert.equal(await v('SELECT opc_item_content_type($1) v', [first.workItemId]), 'video');
    await refused(svc("SELECT opc_content_manual_save($1,$2,$3,0,null,'script','final','title','text') v",
      [m.a,first.workItemId,randomUUID()]), 'OPC_CONTENT_SOURCE');
    const command = { requestId: randomUUID(), slotId: ids[0], workItemId: first.workItemId };
    await refused(run('simulate_script', other, command), 'GROWTH_NOT_FOUND');
    await refused(run('simulate_script', m, { ...command, slotId: ids[1] }), 'GROWTH_PLATFORM_MISMATCH');
    await c.query(`INSERT INTO system_settings(key,value) VALUES ('core_path_v2',$1)
      ON CONFLICT (key) DO UPDATE SET value=excluded.value`, [JSON.stringify({ enabled: true,
      stopLoss: { limitUsd: 100, p: 8, poolSize: 8, uFastUsd: 1, uBigUsd: 5 } })]);
    const script = await run('simulate_script', m, command);
    assert.deepEqual(await run('simulate_script', m, command), script);
    await refused(run('simulate_script', m, { ...command, requestId: randomUUID() }), 'GROWTH_VERSION_CONFLICT');
    assert.equal(script.version, 1);
    const source = await row('opc_content_versions', script.id);
    assert.match(source.body, /^【模拟脚本】/);
    assert.ok(source.turn_id);
    const turn = await row('turns', source.turn_id);
    assert.deepEqual([turn.policy.simulation,turn.delivered,turn.reserved_credits,turn.charged_credits],
      ['youtube-script-v1',true,0,0]);
    assert.equal(await v('SELECT count(*)::int v FROM turn_calls WHERE turn_id=$1',[source.turn_id]), 0);
    const edited = await svc("SELECT opc_content_manual_save($1,$2,$3,1,$4,'script','final','title','edited text') v",
      [m.a,first.workItemId,randomUUID(),script.id]);
    const copy = await run('save_copy', m, { workItemId:first.workItemId, title:'Video',description:'About',expectedVersion:0 });
    const video = await run('simulate_publication',m,{slotId:ids[0],workItemId:first.workItemId,platform:'youtube',
      contentVersionId:edited.id,copyVersionId:copy.id});
    assert.deepEqual(await svc('SELECT growth_simulation_receipt($1,$2,$3) v',[m.a,m.business,video.publicationId]),
      {contentVersion:2,copyVersion:1});
    assert.equal(await v('SELECT credits v FROM profiles WHERE id=$1',[m.a]),100);
    assert.equal(await v('SELECT count(*)::int v FROM social_publish_jobs WHERE actor_id=$1',[m.a]),0);
    await v('SELECT opc_account_refresh_confirmations($1,$2,$3)::text v', [m.a,project,round]);
    const made = await v('SELECT artifact_transition($1,$2,$3,$4,$5,$6,$7,$8) v',
      [m.a,g.module_id,g.skill_id,'publish',project,round,randomUUID(),{}]);
    assert.ok(made.versionId);
    const next = await startVideo(ids[1]);
    assert.equal(await v('SELECT source_version_id v FROM opc_items WHERE work_item_id=$1', [next.workItemId]), made.versionId);
    assert.equal(await v('SELECT source_version_id v FROM opc_accounts WHERE project_id=$1', [acct]), made.versionId);
  }
  console.log('First loop: saved versions, simulated publication, retries and review handoff passed');
} finally { await db.close(); }
