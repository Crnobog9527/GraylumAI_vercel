/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { localDb, read } from '../runtime-view-perf/local-db.mjs';
import { rpc } from '../erasure-b2a/cases.mjs';
import { fixtureSql } from '../publish-monitor/fixtures.mjs';
import { v2 } from '../work-versions/recovery-fixture.mjs';

const env = await localDb();
const db = env.client;
try {
  await db.query(read('packages/db/tests/erasure-b2a/fixture.sql'));
  await db.query(read('packages/db/tests/content-erasure/fixture.sql')
    .replace("gen_random_uuid(),'{}',repeat('b'",`gen_random_uuid(),'{"files":[{"path":"report.md"}]}',repeat('b'`));
  await db.query(fixtureSql);
  const f = await v2(db);
  const {a,b,one} = f;
  const w = await f.create('instagram',{instagram:'image_text',youtube:'video'});
  const sessions = await f.sessions(w);
  const free = (await one(`insert into runtime_sessions(actor_id,scope,start_request_id,start_payload)
    values($1,'{"kind":"free_chat"}',gen_random_uuid(),'{}') returning id`,a)).id;
  const other = (await one("select pm_test.member($1,'instagram') id",a)).id;
  const second = (await one('select business_id from opc_accounts where project_id=$1',other)).business_id;
  const connect = async (biz,account) => (await one(`insert into social_connections(actor_id,business_id,account_project_id,
    platform,role,status,consent_read,source) values($1,$2,$3,'instagram','own','connected',true,'manual') returning id`,a,biz,account)).id;
  const ca = await connect(b,f.ig), cb = await connect(second,other);
  async function post(kind,settled=true,connection=ca) {
    const id = (await one(`insert into social_posts(actor_id,connection_id,source,platform_post_id,posted_at,work_erased)
      values($1,$2,'manual',$3,now()-interval '8 days',$4) returning id`,a,connection,randomUUID(),kind==='deleted')).id;
    if (kind==='simulated') await db.query(`insert into growth_publications(actor_id,business_id,work_item_id,platform,
      connection_id,post_id,source,state,simulated,published_at) values($1,$2,$3,'instagram',$4,$5,'manual','published',true,now())`,
      [a,b,w,connection,id]);
    if (settled) {
      const biz = connection===ca ? b : second;
      await db.query(`insert into social_post_facts(actor_id,business_id,connection_id,post_id,platform,posted_at,day7,day7_on,settled_basis)
        values($1,$2,$3,$4,'instagram',now()-interval '8 days','{"views":100}',current_date-1,'day7')`,[a,biz,connection,id]);
      await db.query(`insert into social_post_diagnostics(actor_id,business_id,post_id,platform,source,rates,captured_on,confirmed_at)
        values($1,$2,$3,'instagram','manual','{"bounce_2s":0.4}',current_date,now())`,[a,biz,id]);
    }
    return id;
  }
  const valid = await post('import'), recent = await post('import',false), foreign = await post('import',true,cb);
  const hidden = [];
  for (const kind of ['deleted','simulated']) {
    hidden.push(await post(kind));
    await post(kind,false);
  }
  await db.query("update opc_businesses set name='花园' where id=$1",[b]);
  await db.query(`update social_post_facts set pillar_key='garden',pillar_source='user'
    where post_id in (select id from social_posts where actor_id=$1 and work_erased)`,[a]);
  await db.query(`with r as (insert into social_review_runs(actor_id,business_id,period_start,status,runtime_request_id,finished_at)
    values($1,$2,current_date,'completed',gen_random_uuid(),now()) returning id)
    insert into social_review_experiments(actor_id,business_id,proposed_in,kind,status,hypothesis,action,metric,target_mult,
      match,evidence,period_start,period_end)
    select $1,$2,r.id,'tactic','running','h','a','views',1.5,jsonb_build_object('pillar_key',k),'{"post_ids":[]}',
      current_date-12,current_date-7 from r cross join unnest(array['garden','absent']) k`,[a,b]);
  const posts = sid => rpc(db,'posts_turn_read',a,sid,90,true,true);
  const coach = (sid,biz=null) => rpc(db,'coach_pack_turn_read',a,sid,biz);
  const ids = rows => rows.map(r=>r.postId ?? r.id).sort();
  const monitor = async connection => (await rpc(db,'publish_monitor_data',a,90,connection)).posts;
  assert.deepEqual(ids(await monitor(null)),[valid,recent,foreign].sort());
  assert.deepEqual(ids(await monitor(ca)),[valid,recent].sort());
  assert.deepEqual(ids(await monitor(cb)),[foreign]);
  const checkVisible = async () => {
    const trend = await rpc(db,'publish_monitor_trend_series',a,90);
    const rows = trend.connections.find(c=>c.id===ca).posts;
    assert.deepEqual(rows.map(r=>r.day7?.views ?? 0).sort((x,y)=>x-y),[0,100]);
    assert.equal(trend.connections.find(c=>c.id===cb).posts.length,1);
    const counts = await rpc(db,'publish_monitor_connections',a);
    assert.equal(counts.find(c=>c.id===ca).postCount,2);
    assert.equal(counts.find(c=>c.id===cb).postCount,1);
  };
  const history = id => rpc(db,'publish_monitor_post_history',a,id,90);
  for (const id of [valid,...hidden]) {
    await db.query(`insert into social_metric_snapshots(actor_id,connection_id,post_id,captured_on,source,metrics)
      values($1,$2,$3,current_date,'manual','{"views":100}')`,[a,ca,id]);
  }
  assert.deepEqual((await history(valid)).snapshots.map(r=>r.metrics.views),[100]);
  for (const id of hidden) await assert.rejects(history(id),{code:'P0002'});
  await checkVisible();
  // Newer erased posts must not consume the 500 list slots or 1000 trend slots.
  await db.query(`insert into social_posts(actor_id,connection_id,source,platform_post_id,posted_at,work_erased)
    select $1,$2,'manual',gen_random_uuid()::text,now(),true from generate_series(1,1000)`,[a,ca]);
  assert.deepEqual(ids(await monitor(ca)),[valid,recent].sort());
  assert.deepEqual(ids(await monitor(null)),[valid,recent,foreign].sort());
  await checkVisible();
  const scheduled = await rpc(db,'publish_monitor_review_pack_rows',a,b,52);
  const open = await posts(free);
  const named = await coach(sessions[0].id,second);
  console.log('cross-brand',named.kind,'facts',scheduled.facts.length,'recent',scheduled.recent.length,
    'diagnostics',scheduled.diagnostics.length,'free posts',open.data.posts.length);
  assert.equal(named.kind,'unavailable');
  assert.deepEqual(ids(open.data.posts),[valid,recent,foreign].sort());
  assert.equal(open.brands[cb].businessId,second);
  assert.deepEqual(open.brands[ca],{businessId:b,name:'花园'});
  for (const row of [...open.data.posts,...open.data.connections]) assert.ok(!('businessId' in row));
  const plain = await rpc(db,'posts_turn_read',a,free,90,false,false);
  assert.deepEqual(plain.brands,open.brands);
  assert.deepEqual(plain.data,open.data);
  assert.equal((await coach(free)).kind,'coach_brands');
  assert.equal((await coach(free,second)).businessId,second);
  const check = rows => {
    assert.deepEqual(Object.fromEntries(rows.experiments.map(e=>[e.match.pillar_key,e.erasedMatch])),{garden:true,absent:false});
    assert.deepEqual(ids(rows.facts),[valid]);
    assert.deepEqual(ids(rows.recent),[recent]);
    assert.deepEqual(ids(rows.diagnostics),[valid]);
  };
  check(scheduled);
  await db.query(`insert into membership_plans(name,level,allow_fusion_review,allow_fusion_compare,library_storage_bytes,
    own_data_window_days,allow_weekly_auto_review,allow_benchmark_monitor) values('Review Gold','gold',true,true,0,90,true,true)`);
  const weekly = await rpc(db,'publish_monitor_review_supplement',a,90);
  assert.deepEqual(ids(weekly.ownPosts),[valid,recent,foreign].sort());
  assert.ok(sessions.some(s=>s.scope.audience==='shared') && sessions.some(s=>s.scope.audience==='target'));
  for (const {id} of sessions) {
    const result = await posts(id);
    assert.deepEqual(ids(result.data.connections),[ca]);
    assert.deepEqual(ids(result.data.posts),[valid,recent].sort());
    assert.deepEqual(result.brands,{[ca]:{businessId:b,name:'花园'}});
    assert.deepEqual(ids(result.review.histories),[valid,recent].sort());
    assert.deepEqual(result.review.followers.map(x=>x.connectionId),[ca]);
    assert.equal((await coach(id,second)).kind,'unavailable');
    const pack = await coach(id);
    assert.equal(pack.businessId,b);
    assert.equal(pack.businessName,'花园');
    check(pack.rows);
  }
  assert.equal((await rpc(db,'posts_turn_read',randomUUID(),free,90,true,true)).kind,'unavailable');
  await db.query('update bill2_drafts set revoked=true where actor_id=$1 and id=$2',[a,f.draft]);
  for (const {id} of sessions) {
    assert.equal((await posts(id)).kind,'unavailable');
    assert.equal((await coach(id,b)).kind,'unavailable');
  }
  console.log('PASS shared and target scope, free chat, weekly and coach packs, imported posts, revoked source');
} finally { await env.close(); }
