/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
// F5a. Real service permissions, disposable PostgreSQL, synthetic accounts only.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { createRequire, registerHooks } from 'node:module';
import { localDb, root } from '../runtime-view-perf/local-db.mjs';
import { tools } from '../growth-loop/fixtures.mjs';

registerHooks({ resolve: (spec, ctx, next) => next(/\/shared\/growth\//.test(ctx.parentURL ?? '') && /^\.\/\w+$/.test(spec) ? spec + '.ts' : spec, ctx) });
const { goalProgress } = await import('../../../api/src/shared/growth/goals.ts');
const { platformActual } = await import('../../../api/src/shared/growth/actuals.ts');
const db = await localDb();
try {
  const { c, v, member, svc, refused, summary, goals, run, today, post, work, job, receipt } = await tools(db);
  const m = await member(), other = await member();
  const scope = [m.a, m.business];
  const list = (cursor = null, limit = 1) => svc('SELECT stage_history_list($1,$2,$3,$4) v', [...scope, cursor, limit]);
  const detail = id => svc('SELECT stage_history_detail($1,$2,$3) v', [...scope, id]);
  const lookup = (id, req = null) => svc('SELECT stage_history_receipts($1,$2,$3,$4) v', [...scope, id, req]);
  const posts = (id, cutoff = null) => svc('SELECT jsonb_agg(p) v FROM stage_history_posts($1,$2,$3,$4) p', [...scope, id, cutoff]);

  const functions = (await c.query(`SELECT oid,proname,provolatile,prosecdef,proconfig FROM pg_proc
    WHERE pronamespace='public'::regnamespace AND proname LIKE 'stage_history_%'`)).rows;
  assert.equal(functions.length, 8);
  for (const f of functions) {
    const entry = ['list','detail','receipts','posts'].includes(f.proname.slice('stage_history_'.length));
    assert.equal(f.provolatile, 's');
    assert.equal(f.prosecdef, entry);
    assert.deepEqual(f.proconfig, ['search_path=pg_catalog, pg_temp']);
    for (const role of ['anon', 'authenticated', 'service_role']) {
      assert.equal(await v("SELECT has_function_privilege($1,$2::oid,'EXECUTE') v", [role, f.oid]),
        entry && role === 'service_role', role + ' ' + f.proname);
    }
  }
  assert.deepEqual((await list()).rows, []);
  for (const size of [null, 0, 101]) await refused(list(null, size), 'GROWTH_INPUT_INVALID');
  const start = await today();
  const { stageId: old } = await goals(m, [['instagram',[1500,1500,1500,1500]], ['tiktok',[2000,2000,2000,3000]]]);
  const req = randomUUID();
  const input = { requestId: req, stage: { number: 1, startsOn: start, timeZone: 'UTC', expectedRevision: 1 },
    goals: [{ platform: 'instagram', weeks: [2000,2000,2000,2000], source: 'revision', expectedVersion: 1, positioningVersionId: m.version }] };
  assert.deepEqual((await lookup(old, req)).receipts, []);
  // The pending transaction must expose neither its new goal nor its receipt to the reader.
  const { Client } = createRequire(root + '/package.json')('pg');
  const second = new Client({ host: '127.0.0.1', port: c.port, user: c.user, database: c.database });
  await second.connect();
  let written;
  try {
    await second.query('BEGIN');
    written = await run('accept_goals', m, input, second);
    await c.query("SET lock_timeout='1s'");
    const pending = await lookup(old, req);
    assert.equal(pending.stage.revision, 1);
    assert.deepEqual(pending.receipts, []);
    assert.equal((await detail(old)).goals.length, 2);
    await second.query('COMMIT');
  } finally { await second.end(); }
  assert.deepEqual((await lookup(old, req)).receipts, [{ requestId: req, ...written }]);
  await goals(m, [['instagram',[1500,1500,1500,1500],2]], { expectedRevision: 2 });
  const saved = await lookup(old, req);
  assert.equal(saved.stage.revision, 3);
  assert.deepEqual(saved.receipts[0], { requestId: req, ...written });
  const original = saved.goals.find(g => g.id === written.goals[0].id);
  assert.equal(original.current, false);
  assert.deepEqual(original.weeks, input.goals[0].weeks);
  assert.equal((await lookup(old)).receipts.length, 3);
  assert.equal(JSON.stringify(saved).includes('input_hash'), false);
  const alien = await v("INSERT INTO opc_businesses(actor_id,name) VALUES($1,'another') RETURNING id v", [m.a]);
  const stage = (number, day, business = m.business) => v(`INSERT INTO growth_stages(actor_id,business_id,number,starts_on,time_zone)
    VALUES($1,$2,$3,$4,'America/New_York') RETURNING id v`, [m.a,business,number,day]);
  const foreign = await stage(1, start, alien);
  for (const name of ['list','detail','receipts','posts']) {
    for (const args of [[other.a,m.business,old],[m.a,alien,old],[...scope,foreign],[...scope,randomUUID()],[null,m.business,old]]) {
      await refused(svc(`SELECT stage_history_${name}($1,$2,$3) v`, args), 'GROWTH_NOT_FOUND');
    }
  }
  await refused(detail(null), 'GROWTH_NOT_FOUND');
  // Simulate old, purged and unrelated receipts without modifying the command.
  await c.query("UPDATE growth_stages SET starts_on=current_date-27 WHERE id=$1", [old]);
  assert.equal((await lookup(old, req)).stage.ended, false);
  await c.query("UPDATE growth_stages SET starts_on=current_date-28 WHERE id=$1", [old]);
  assert.equal((await lookup(old, req)).stage.ended, true);
  await c.query("UPDATE growth_stages SET starts_on='2023-02-20',time_zone='America/New_York' WHERE id=$1", [old]);
  const next = await stage(2, '2023-03-20');
  assert.deepEqual((await lookup(next, req)).receipts, []);
  const page = await list();
  assert.equal(page.nextCursor, next);
  const newest = await stage(3, start);
  const last = await list(page.nextCursor);
  assert.deepEqual(last.rows.map(x => x.id), [old]);
  assert.equal(last.nextCursor, null);
  assert.deepEqual((await list(null, 3)).rows.map(x => x.number), [3,2,1]);
  assert.equal((await summary(m)).stage.id, newest);
  assert.equal((await lookup(old, req)).receipts[0].revision, 2);
  for (const field of ["command='save_slots'", "business_id=$2", "result=jsonb_set(result,'{stageId}',to_jsonb($2::uuid))"]) {
    await c.query('BEGIN');
    try {
      await c.query(`UPDATE growth_requests SET ${field} WHERE request_id=$1`, field.includes('$2') ? [req,alien] : [req]);
      assert.deepEqual((await lookup(old, req)).receipts, []);
    } finally { await c.query('ROLLBACK'); }
  }
  await c.query("UPDATE growth_requests SET created_at=now()-interval '31 days' WHERE request_id=$1", [req]);
  assert.equal((await lookup(old, req)).receipts.length, 1);
  await run('save_lesson', m, { change: { op:'add', lessonId:randomUUID(), platform:'instagram', statement:'Synthetic note' } });
  assert.equal(await v('SELECT count(*)::int v FROM growth_requests WHERE request_id=$1',[req]),0);
  assert.deepEqual((await lookup(old, req)).receipts, []);
  assert.deepEqual((await lookup(old, req)).goals, saved.goals);

  const first = '2023-02-20T05:00Z', end = '2023-03-20T04:00Z';
  const ig = (views, extra = {}) => post(m,'instagram',{ at:first, metrics:{ views }, ...extra });
  const removed = await ig(99999, { key:'removed' });
  await c.query('UPDATE social_posts SET work_erased=true WHERE id=$1', [removed]);
  const originalPost = await ig(9700, { key:'first', url:'https://example.com/hidden' });
  await ig(99999,{ key:'first', source:'manual' });
  await ig(100,{ url:'https://example.com/hidden' });
  await ig(100,{ at:'2023-02-20T05:01Z' });
  await ig(200,{ at:'2023-03-20T03:59:59Z' });
  await ig(99999,{ at:'2023-02-20T04:59:59Z' });
  for (const day of [20,21,22]) await ig(99999,{ at:'2023-03-' + day + 'T04:00Z' });
  await post(m,'tiktok',{ at:first, metrics:{ views:5000 } });
  await post(m,'x',{ at:first, metrics:{ views:9000, impressions:0 } });
  await post(other,'instagram',{ at:first, metrics:{ views:90000 } });
  await c.query('UPDATE social_connections SET last_success_at=now() WHERE business_id=$1', [m.business]);
  const report = await detail(old);
  assert.equal(report.dailyTasks, null);
  assert.equal(report.stage.endExclusive,'2023-03-20');
  assert.equal(report.posts.length,5);
  assert.equal(report.days.find(d => d.platform==='instagram' && d.on==='2023-02-20').posts,2);
  assert.equal(JSON.stringify(report).includes('example.com'),false);
  const actuals = r => ['instagram','tiktok','x'].map(p => platformActual(r,p,'2023-02-20','2023-03-19'));
  const current = report.goals.filter(g => g.current);
  const progress = goalProgress(current,actuals(report));
  assert.deepEqual([progress.met,progress.total], [1,2]);
  assert.deepEqual(progress.metrics,[{ metric:'views',value:15000,target:15000,missing:4000,ratio:11000/15000 }]);
  assert.equal(goalProgress(current.slice(0,1),actuals(report)).met,1);
  assert.equal(actuals(report)[2].value,0);
  assert.equal(report.posts.find(p => p.platform==='x').metric,'impressions');
  assert.equal((await posts(next)).length,3);
  const samples = await posts(old);
  assert.deepEqual(samples.map(p => p.post_id),report.posts.map(p => p.id));
  assert.deepEqual(samples.map(p => p.posted_at + p.post_id),samples.map(p => p.posted_at + p.post_id).sort());
  assert.equal(samples.some(p => p.post_id===removed),false);
  assert.equal(await v("SELECT count(*)::int v FROM growth_post_counts($1,$2,$3,$4)",[...scope,first,end]),samples.length);
  assert.equal(report.posts.find(p => p.id===originalPost).accountProjectId,m.accounts.instagram);

  // Real imports may duplicate a provider row by id or only by URL. Choose a single
  // representative before assigning its date, even when the losing row is undated.
  const imported = (postKey,url,postedAt) => svc('SELECT publish_monitor_manual_import($1,$2,$3,$4) v',
    [m.a,m.accounts.instagram,postKey===url?'link':'table',JSON.stringify([{postKey,url,postedAt,titleExcerpt:null,metrics:{views:8000}}])]);
  await c.query('BEGIN');
  try {
    await imported('first',null,null);
    await imported('https://example.com/hidden','https://example.com/hidden',null);
    const merged = await detail(old);
    assert.deepEqual(merged.undated,[]);
    assert.deepEqual(merged.days,report.days);
    assert.deepEqual(goalProgress(current,actuals(merged)),progress);
    const lastDay = '2023-03-20T03:59:59Z';
    await ig(8000,{key:'boundary',at:lastDay});
    await imported('boundary',null,end);
    const url = 'https://example.com/boundary';
    await ig(7000,{url,at:lastDay});
    await imported(url,url,end);
    assert.equal((await posts(old)).length,samples.length+2);
    assert.equal((await posts(next)).length,3);
    assert.equal((await detail(next)).posts.length,3);
    await ig(8000,{key:'no-date',at:null});
    await imported('no-date',null,first);
    assert.equal((await posts(old)).length,samples.length+2);
    const missingDate = await detail(old);
    assert.deepEqual(missingDate.undated,[{platform:'instagram',posts:1}]);
    assert.equal(missingDate.posts.length,samples.length+2);
  } finally { await c.query('ROLLBACK'); }

  // Unknown is a real publish-job outcome. Its timing can narrow uncertainty but cannot
  // establish an actual publication. A deleted job leaves no timing evidence.
  await c.query('BEGIN');
  try {
    const item = await work(m);
    const jobId = await job(m,item,['instagram']);
    const recorded = await run('record_publication',m,{source:'job',jobId,contentVersionId:null});
    const pubId = recorded.publications[0].id;
    await receipt(jobId,{state:'unknown'});
    const uncertain = async (id, expected) => {
      const r = await detail(id);
      assert.deepEqual(r.waiting,expected ? [{platform:'instagram',on:null,publications:1}] : []);
      const pub = r.publications.find(p => p.id===pubId);
      assert.equal(Boolean(pub),expected);
      if (expected) assert.deepEqual([pub.state,pub.actualStageId,pub.publishedAt],['unknown',null,null]);
      if (!expected && id===old) assert.deepEqual(goalProgress(current,actuals(r)),progress);
    };
    await c.query('UPDATE social_publish_jobs SET dispatched_at=$2,created_at=$3 WHERE id=$1',[jobId,end,first]);
    await uncertain(old,false);
    await uncertain(next,true);
    await c.query('UPDATE social_publish_jobs SET scheduled_at=$2 WHERE id=$1',[jobId,first]);
    await uncertain(old,true);
    await uncertain(next,false);
    await c.query('UPDATE social_publish_jobs SET scheduled_at=NULL,dispatched_at=NULL WHERE id=$1',[jobId]);
    await uncertain(old,true);
    await uncertain(next,false);
    await c.query('DELETE FROM social_publish_jobs WHERE id=$1',[jobId]);
    await uncertain(old,true);
    await uncertain(next,true);
  } finally { await c.query('ROLLBACK'); }

  await c.query(`INSERT INTO social_metric_snapshots(actor_id,connection_id,post_id,captured_on,captured_at,source,metrics)
    SELECT actor_id,connection_id,id,d,d::timestamptz,'postforme',metrics FROM social_posts
    CROSS JOIN (VALUES ('2023-02-21'::date,'{"views":42,"likes":0,"shares":3}'::jsonb),
      ('2023-02-22','{"views":-1,"likes":null,"comments":4}'),(current_date+2,'{"views":99999}')) snap(d,metrics) WHERE id=$1`, [originalPost]);
  const sample = (await posts(old,'2023-02-23')).find(p => p.post_id===originalPost);
  assert.deepEqual([sample.reach,sample.likes,sample.comments,sample.shares],[42,0,4,3]);
  assert.match(sample.observed_at.likes,/2023-02-21/);
  assert.match(sample.observed_at.comments,/2023-02-22/);
  assert.equal((await posts(old)).find(p => p.post_id===originalPost).reach,9700);
  await ig(5,{ at:null });
  await post(m,'youtube',{ at:first, metrics:{ likes:0 } });
  await c.query(`INSERT INTO social_posts(actor_id,connection_id,source,platform_post_id,posted_at)
    VALUES($1,$2,'postforme','no-snapshot',$3)`,[m.a,m.connections.youtube,first]);
  await c.query("UPDATE social_connections SET refresh_cursor='more' WHERE id=$1",[m.connections.tiktok]);
  await c.query("UPDATE social_connections SET status='disconnected',consent_read=false WHERE id=$1",[m.connections.x]);
  const partial = await detail(old);
  assert.deepEqual(partial.undated,[{platform:'instagram',posts:1}]);
  assert.deepEqual(actuals(partial).map(p => p.complete),[false,false,false]);
  assert.equal(goalProgress(current,actuals(partial)).metrics[0].ratio,null);
  assert.equal(partial.posts.filter(p => !p.hasSnapshot).length,1);
  assert.equal(partial.days.find(d => d.platform==='youtube').unread,2);
  assert.equal(partial.days.find(d => d.platform==='youtube').value,null);
  assert.equal(partial.connections.find(x => x.platform==='tiktok').readThrough,null);
  assert.equal(partial.connections.find(x => x.platform==='x').status,'disconnected');

  const w = await work(m), w2 = await work(m);
  const slot = await v(`INSERT INTO growth_plan_slots(id,actor_id,business_id,stage_id,planned_on,platforms,work_item_id,state)
    VALUES(gen_random_uuid(),$1,$2,$3,'2023-02-21','{instagram}',$4,'taken') RETURNING id v`, [...scope,old,w]);
  const publication = (item,at,simulated=false,id=null) => v(`INSERT INTO growth_publications
    (actor_id,business_id,work_item_id,platform,source,state,published_at,simulated,post_id)
    VALUES($1,$2,$3,'instagram','manual','published',$4,$5,$6) RETURNING id v`,
  [...scope,item,at,simulated,id]);
  const cross = await publication(w,end);
  const unrelated = await publication(w2,end);
  const simulated = await publication(w,first,true,await ig(77777));
  await c.query(`INSERT INTO growth_publications(actor_id,business_id,work_item_id,platform,source,state,published_at)
    SELECT $1,$2,$3,'instagram','manual','published',$4::timestamptz+interval '1 minute'*i FROM generate_series(1,205) i`,[...scope,w2,first]);
  const trial = (pub,target) => v(`INSERT INTO growth_tries
    (actor_id,business_id,platform,publication_id,variable,change,metric,basis,state,target_slot_id)
    VALUES($1,$2,'instagram',$3,'topic','different topic','views',
    '{"comparedPosts":5,"facts":[{"name":"views","value":13,"source":"platform"}],"asOf":"2023-03-01T00:00:00Z"}','withdrawn',$4)
    RETURNING id v`,[...scope,pub,target]);
  const byTarget = await trial(unrelated,slot), bySource = await trial(cross,null);
  await trial(unrelated,null);
  const bySim = await trial(simulated,slot);
  const oldDetail = await detail(old);
  assert.deepEqual(oldDetail.slots.map(x => x.id),[slot]);
  assert.deepEqual(oldDetail.tries.map(t => t.id).sort(),[byTarget,bySource,bySim].sort());
  assert.equal(oldDetail.tries.find(t => t.id===bySim).simulatedSource,true);
  assert.equal(oldDetail.tries.find(t => t.id===bySource).basis.facts[0].value,13);
  assert.equal(oldDetail.publications.length,207);
  assert.equal(oldDetail.waiting.find(x => x.on==='2023-02-20').publications,205);
  assert.equal(oldDetail.waiting.length,1);
  assert.equal(oldDetail.posts.some(p => p.reach===77777),false);
  assert.equal(oldDetail.publications.find(p => p.id===simulated).actualStageId,null);
  for (const r of [oldDetail,await detail(next)]) {
    const evidence = r.publications.find(p => p.id===cross);
    assert.deepEqual([evidence.plannedStageId,evidence.actualStageId],[old,next]);
  }
  assert.equal((await detail(newest)).tries.length,0);
  await c.query('BEGIN READ ONLY');
  try {
    await list();
    await detail(old);
    await posts(old);
    await lookup(old);
  } finally { await c.query('ROLLBACK'); }
  await c.query('UPDATE opc_businesses SET archived_at=now() WHERE id=$1',[m.business]);
  await refused(list(), 'GROWTH_NOT_FOUND');
  await refused(lookup(old), 'GROWTH_NOT_FOUND');
  await c.query('UPDATE opc_businesses SET archived_at=NULL WHERE id=$1',[m.business]);
  await c.query('UPDATE profiles SET is_deleted=true WHERE id=$1',[m.a]);
  await refused(detail(old), 'GROWTH_NOT_FOUND');
  await refused(posts(old), 'GROWTH_NOT_FOUND');
  console.log('F5a: stage scope, read-only ACLs, visibility, timeline, cutoff, progress, coverage and receipts passed');
} finally { await db.close(); }
