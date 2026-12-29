/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
import {localDb,read} from '../runtime-view-perf/local-db.mjs';
import assert from 'node:assert/strict';
import {randomUUID as id} from 'node:crypto';
import {rpc,closeAccount} from '../erasure-b2a/cases.mjs';
import {erase} from '../content-erasure/cases.mjs';
import {v2} from '../work-versions/recovery-fixture.mjs';
const db=await localDb();
const c=db.client,q=(s,p=[])=>c.query(s,p);
try {
 await q(read('packages/db/tests/erasure-b2a/fixture.sql'));
 await q(read('packages/db/tests/content-erasure/fixture.sql').replace("gen_random_uuid(),'{}',repeat('b'",`gen_random_uuid(),'{"files":[{"path":"report.md"}]}',repeat('b'`));
 const f=await v2(c),{a,b,one,day}=f;
 await q("insert into system_settings(key,value) values('workspace_v3',$1) on conflict(key) do update set value=excluded.value",[JSON.stringify({version:1,enabled:true,userIds:[a]})]);
 const sync=(p={})=>f.write('day_apply',{day,zone:'UTC',op:'sync',...p});
 const list=async()=>(await rpc(c,'growth_day_pages',a,b,null,null,null))[0];
 const item=(await f.open(await f.prepare(f.input))).workItemId;
 await sync();
 const tasks=(await list()).tasks;
 const pending=tasks.filter(r=>r.node==='final' && r.workId===item);
 assert.deepEqual(pending.map(t=>t.platforms).sort(),[['instagram'],['tiktok']]);
 const t=pending.find(r=>r.platforms.includes('instagram'));
 const req=id();
 await sync({op:'priority',level:'P1',revision:t.revision,taskKey:t.taskKey,requestId:req});
 const redacted=async()=>assert.equal((await one('select deleted from growth_requests where actor_id=$1 and request_id=$2',a,req)).deleted,true);
 const checkGone=async(ref)=>assert.equal((await q('select 1 from growth_day_tasks where actor_id=$1 and $2=any(refs)',[a,ref])).rowCount,0);
 const scope=async(name,fn)=>{await q('begin');try{await fn();await q('set constraints all immediate');console.log('PASS',name)}finally{await q('rollback')}};
 await scope('only actionable publications get review tasks, keyed by publication',async()=>{
  const work=await f.create('x',{x:'article'});
  await f.act(work,'x','edit',{body:'同一作品的不同发布'});
  await f.act(work,'x','final');
  const {publicationId:canvas}=await f.fire(await f.conf(work,'x'));
  await f.resolve(work,canvas,'published');
  await sync();
  const rows=async()=>(await list()).tasks.filter(t=>t.workId===work);
  const reviews=async()=>(await rows()).filter(t=>t.node==='review');
  assert.ok((await rows()).some(t=>t.publicationId===canvas&&t.node==='publish'&&t.simulated&&t.canvasReceipt));
  assert.deepEqual(await reviews(),[]);
  const account=(await f.get(work,'x')).account_project_id;
  const conn=(await one(`insert into social_connections(actor_id,business_id,account_project_id,role,source,platform,
   provider_account_id,status,consent_read,consent_publish,provider_can_publish)
   values($1,$2,$3,'own','postforme','x','qa_x','connected',true,true,true) returning id`,a,b,account)).id;
  const publish=async(at,connection)=>(await one(`insert into growth_publications(actor_id,business_id,work_item_id,
   platform,connection_id,source,simulated,state,published_at)
   values($1,$2,$3,'x',$4,'manual',$4::uuid is null,'published',$5) returning id`,a,b,work,connection,day+at)).id;
  const early=await publish('T00:01:00Z',conn),late=await publish('T00:02:00Z',conn),legacy=await publish('T00:03:00Z',null);
  const check=async(done)=>{
   await sync();
   const tasks=await reviews();
   const pubs=(await rows()).filter(t=>t.node==='publish');
   assert.equal(pubs.find(t=>t.publicationId===legacy)?.canvasReceipt,false);
   assert.deepEqual(pubs.filter(t=>t.canvasReceipt).map(t=>t.publicationId),[canvas]);
   assert.deepEqual(tasks.map(t=>t.publicationId).sort(),[early,late,legacy].sort());
   for(const task of tasks){
    assert.equal(task.status,done.includes(task.publicationId)?'done':'await_review');
    assert.equal(task.simulated,task.publicationId===legacy);
   }
  };
  const decide=async publicationId=>f.write('decide_review',{publicationId,
   expectedPublicationRevision:(await one('select revision from growth_publications where id=$1',publicationId)).revision,
   variable:'opening',change:'开头先说观众能得到什么',metric:'views',lessonId:null,decision:'rejected',
   basis:{watchedVideo:false,comparedPosts:0,asOf:new Date().toISOString(),facts:[]},target:null});
  await check([]);
  await decide(early);await check([early]);
  await decide(legacy);await check([early,legacy]);
 });
 await scope('direct work counts only active accounts',async()=>{
  const work=await f.create('x',{x:'article',instagram:'image_text'});
  const platforms=async()=>{
   await sync();
   return (await list()).tasks.filter(t=>t.node==='final'&&t.workId===work).flatMap(t=>t.platforms).sort();
  };
  assert.deepEqual(await platforms(),['instagram','x']);
  await f.change(work,'instagram',false,'image_text');
  assert.deepEqual(await platforms(),['x']);
  await f.change(work,'instagram',true,'image_text');
  assert.deepEqual(await platforms(),['instagram','x']);
 });
 await scope('platform finals are independent and reopening retires only that target',async()=>{
  const work=await f.create('x',{x:'article',instagram:'image_text'});
  const check=async(expected)=>{
   await sync();await sync();
   const rows=(await list()).tasks.filter(t=>t.node==='final'&&t.workId===work);
   assert.equal(rows.length,2);
   assert.deepEqual(rows.map(t=>[t.platforms[0],t.status]).sort(),expected);
   for(const [pl,status] of expected){
    const selected=(await rpc(c,'growth_day_read',a,b,pl,null)).tasks.filter(t=>t.workId===work&&t.node==='final');
    assert.deepEqual(selected.map(r=>r.status),[status]);
   }
  };
  await f.act(work,'x','edit',{body:'第一篇文章'});
  await f.act(work,'x','final');
  await check([['instagram','open'],['x','done']]);
  await f.act(work,'instagram','edit',{body:'图文'},{assets:[await f.media(work,'instagram'),await f.media(work,'instagram',2)]});
  await f.act(work,'instagram','final');
  await check([['instagram','done'],['x','done']]);
  await f.act(work,'x','fork');
  await check([['instagram','done'],['x','open']]);
 });
 await scope('simulated video never closes a real final',async()=>{
  const before=await list();
  const pending=before.tasks.find(r=>r.workId===item&&r.node==='final'&&r.platforms.includes('tiktok'));
  await sync({op:'priority',level:'P0',revision:pending.revision,taskKey:pending.taskKey,requestId:id()});
  await f.act(item,'tiktok','simulate');
  await sync();
  assert.deepEqual((await list()).global,before.global);
  await f.act(item,'tiktok','edit',{title:'模拟视频'});
  await f.act(item,'tiktok','final');
  await sync();await sync();
  const after=await list();
  assert.deepEqual(after.global,before.global);
  const rows=after.tasks.filter(t=>t.node==='final'&&t.workId===item);
  assert.ok(rows.some(t=>t.taskKey===pending.taskKey&&!t.simulated&&t.status==='open'));
  assert.deepEqual(rows.map(t=>[t.platforms[0],t.simulated,t.status]).sort(),
    [['instagram',false,'open'],['tiktok',false,'open'],['tiktok',true,'done']]);
  assert.equal((await q("select 1 from growth_day_tasks where work_id=$1 and node='final' and not simulated and status='done'",[item])).rowCount,0);
  await f.act(item,'tiktok','fork');
  await sync();
  const real=(await list()).tasks.find(t=>t.taskKey===pending.taskKey&&!t.simulated);
  assert.equal(real?.manual,'P0');
  assert.equal(real.status,'open');
 });
 await scope('deleting shared text leaves independent finals and pending targets intact',async()=>{
  const work=await f.create('x',{x:'article',instagram:'image_text'});
  await f.write('edit_shared',{workItemId:work,manifestRevision:await f.man(work),
   fields:{title:'共用',body:'共用正文'},previewHash:(await f.sharePreview(work,null)).previewHash});
  await f.act(work,'x','edit',{body:'独立正文'});
  await f.act(work,'x','final');
  const check=async history=>{
   const data=await rpc(c,'growth_day_read',a,b,null,history);
   assert.deepEqual(data.tasks.filter(r=>r.workId===work&&r.node==='final').map(r=>[r.platforms[0],r.status]).sort(),
    [['instagram','open'],['x','done']]);
  };
  await sync();await check(null);
  const source=(await f.sharePreview(work,null)).bodyId;
  await erase(c,{actor:a},'content',source);
  assert.equal(await rpc(c,'opc_content_allowed',a,source),false);
  await sync();await check(null);
  await q(`update growth_day_tasks set local_day=local_day-1,day_start=day_start-interval '1 day',
    day_end=day_end-interval '1 day',occurred_at=occurred_at-interval '1 day'`);
  await check((await one('select ($1::date-1)::text as d',day)).d);
 });
 await scope('erased synced text leaves an empty final task for the active target',async()=>{
  const work=await f.create('x',{x:'article'});
  await f.write('edit_shared',{workItemId:work,manifestRevision:await f.man(work),
   fields:{body:'共用初稿'},previewHash:(await f.sharePreview(work,null)).previewHash});
  await f.sync(work,[['x',['body'],[]]]);
  await f.act(work,'x','final');
  await sync();
  const finals=async()=>(await list()).tasks.filter(t=>t.workId===work&&t.node==='final');
  assert.deepEqual((await finals()).map(t=>t.status),['done']);
  const source=(await f.sharePreview(work,null)).bodyId;
  const selected=(await f.get(work,'x')).selected_id;
  await erase(c,{actor:a},'content',source);
  assert.equal(await rpc(c,'growth_platform_allowed',a,selected),false);
  await sync();await sync();
  assert.deepEqual((await finals()).map(t=>[t.platforms,t.status]),[[['x'],'open']]);
  await checkGone(selected);
  assert.ok(!(await list()).tasks.some(t=>t.workId===work&&t.node==='schedule'));
 });
 await scope('brand changes preserve open and completed finals but block new scheduling',async()=>{
  const draft=await f.create('x',{x:'article'});
  const done=await f.create('x',{x:'article'});
  for(const w of [draft,done]) await f.act(w,'x','edit',{body:'初稿'});
  await f.act(done,'x','final');
  await q(`insert into social_connections(actor_id,business_id,account_project_id,role,source,platform,provider_account_id,
    status,consent_read,consent_publish,provider_can_publish)
    values($1,$2,$3,'own','postforme','x','qa_x','connected',true,true,true)`,[a,b,(await f.get(done,'x')).account_project_id]);
  await sync();
  assert.ok((await list()).tasks.some(r=>r.workId===done&&r.node==='schedule'));
  await f.confirm({action:'brand',sourceId:(await f.inv()).brandId,include:[],reviewed:true,
    overrides:{fields:[{step:f.step,field:f.field,schema:f.schema,value:'新定位'}]}});
  await sync();
  const tasks=(await list()).tasks;
  assert.equal(tasks.find(r=>r.workId===draft&&r.node==='final')?.status,'open');
  assert.equal(tasks.find(r=>r.workId===done&&r.node==='final')?.status,'done');
  assert.ok(!tasks.some(r=>r.workId===done&&r.node==='schedule'));
 });
 const moveFinalsToYesterday=async work=>{
  const yesterday=(await one("select ($1::date-1)::text as day",day)).day;
  await q(`update growth_day_tasks set local_day=local_day-1,day_start=day_start-interval '1 day',
    day_end=day_end-interval '1 day',occurred_at=occurred_at-interval '1 day'`);
  // Move the fixture clock without touching the stored finals' identity or content.
  await q("set local session_replication_role=replica");
  await q("update growth_platform_versions set created_at=created_at-interval '1 day' where work_item_id=$1",[work]);
  await q("set local session_replication_role=origin");
  return yesterday;
 };
 for(const sameDay of [false,true])await scope(sameDay
  ? 'a reopened final stays pending after its synced draft is erased and the day changes'
  : 'backfill an independent final after a later synced draft is erased',async()=>{
  const work=await f.create('x',{x:'article'});
  const finals=data=>data.tasks.filter(t=>t.workId===work&&t.node==='final').map(t=>[t.platforms,t.status,t.simulated]);
  const pending=[[['x'],'open',false]],done=[[['x'],'done',false]];
  await sync();
  await f.act(work,'x','edit',{body:'独立正文'});
  await f.act(work,'x','final');
  // Either reopen the synced final today, or reopen yesterday's final before its first sync.
  let yesterday;
  if(sameDay){
   await sync();
   assert.deepEqual(finals(await list()),done);
  }else yesterday=await moveFinalsToYesterday(work);
  await f.act(work,'x','fork');
  await f.write('edit_shared',{workItemId:work,manifestRevision:await f.man(work),
   fields:{title:'共用标题',description:'共用简介'},previewHash:(await f.sharePreview(work,null)).previewHash});
  await f.sync(work,[['x',['title'],['body','description']]]);
  const removed=(await f.get(work,'x')).selected_id;
  if(sameDay){
   await sync();
   assert.deepEqual(finals(await list()),pending);
  }
  await erase(c,{actor:a},'content',(await f.sharePreview(work,null)).copyId);
  if(sameDay){
   await sync();
   assert.deepEqual(finals(await list()),pending);
   yesterday=await moveFinalsToYesterday(work);
  }
  for(let k=0;k<2;k++){
   await sync();
   assert.deepEqual(finals(await rpc(c,'growth_day_read',a,b,null,yesterday)),sameDay?pending:done);
   assert.deepEqual(finals(await list()),pending);
   await checkGone(removed);
  }
 });
 await scope('past finals survive chat and image removal, including late sync',async()=>{
  const work=await f.create('x',{x:'article',instagram:'image_text'});
  await sync();
  await f.act(work,'x','edit',{body:'文章'});
  await f.act(work,'x','final');
  await f.act(work,'instagram','edit',{body:'图文'},{assets:[await f.media(work,'instagram'),await f.media(work,'instagram',2)]});
  await f.act(work,'instagram','final');
  const yesterday=await moveFinalsToYesterday(work);
  await f.act(work,'x','fork');
  // Creation and deletion happen in separate requests. Check all deferred ownership constraints first.
  await q('set constraints all immediate');
  await q('set constraints all deferred');
  await f.delChat(await f.sess(work,'x'));
  await q("update library_documents set deleted_at=now() where actor_id=$1 and kind='image'",[a]);
  for(let k=0;k<2;k++){
   await sync();
   const history=await rpc(c,'growth_day_read',a,b,null,yesterday);
   assert.deepEqual(history.tasks.filter(t=>t.workId===work&&t.node==='final').map(t=>[t.platforms[0],t.status]).sort(),
    [['instagram','done'],['x','done']]);
  }
 });
 await scope('permanent deletion keeps the other works readable and blocks late edits',async()=>{
  const other=await f.create('x',{x:'article'});
  await sync();
  await erase(c,{actor:a},'artifact',item);
  await redacted();await checkGone(item);
  await sync();
  const rows=(await list()).tasks;
  assert.ok(rows.some(row=>row.workId===other));
  assert.ok(!rows.some(row=>row.workId===item));
  assert.ok((await rpc(c,'growth_work_summary',a,b,null,false)).independentWorks.some(r=>r.workItemId===other));
  await q('savepoint late');
  await assert.rejects(sync({op:'priority',level:'P2',revision:t.revision,taskKey:t.taskKey}),/NOT_FOUND/);
  await q('rollback to late');
 });
 await scope('soft delete',async()=>{await rpc(c,'opc_work_ui_change',a,id(),item,1,'delete',null);await redacted();await sync();await checkGone(item)});
 await scope('secondary account',async()=>{
 await f.act(item,'instagram','edit',{body:'sim'},{assets:[await f.media(item,'instagram'),await f.media(item,'instagram',2)]});
 await f.act(item,'instagram','final');
 const pub=(await f.fire(await f.conf(item,'instagram'))).publicationId;
 await sync();assert.ok((await list()).tasks.some(r=>r.publicationId===pub && r.simulated));
 const snap=await one('select * from growth_target_snapshots where publication_id=$1',pub);
 assert.ok(snap);
 await erase(c,{actor:a},'artifact',f.ig); await redacted(); await checkGone(f.ig); await checkGone(pub);
 assert.equal((await q('select 1 from growth_target_snapshots where id=$1',[snap.id])).rowCount,0);
 assert.equal((await q('select 1 from growth_publications where id=$1',[pub])).rowCount,0);
 const left=await one("select platforms,manual_level from growth_day_tasks where work_id=$1 and node='final'",item);
 assert.deepEqual(left.platforms,['tiktok']);assert.equal(left.manual_level,null);
 await sync();await checkGone(f.ig);assert.ok((await list()).tasks.some(r=>r.workId===item));
 });
 await scope('brand source',async()=>{await erase(c,{actor:a},'artifact',f.project);await redacted();await checkGone(item);
  assert.equal((await q('select 1 from growth_day_tasks where actor_id=$1 and business_id=$2',[a,b])).rowCount,0);
  assert.equal((await q("select 1 from growth_requests where actor_id=$1 and business_id=$2 and command in ('day_sync','day_priority')",[a,b])).rowCount,0);
  await q('savepoint unavailable');
  await assert.rejects(list(),/GROWTH_NOT_FOUND/);
  await q('rollback to unavailable');
 });
 await closeAccount(c,{actor:a});
 await assert.rejects(list(),/GROWTH_NOT_FOUND/);
 for(const action of ['content','turns','runtime']) await rpc(c,'account_erasure_scrub_'+action,a);
 await checkGone(item);
 assert.equal(Number(await rpc(c,'account_erasure_body_remaining',a)),0);
 for(let i=0;i<12;i++)await q('select account_erasure_local_cleanup($1,true)',[a]);
 for(const table of ['growth_day_tasks','growth_requests'])assert.equal((await q('select 1 from '+table+' where actor_id=$1',[a])).rowCount,0);
 await assert.rejects(list(),/GROWTH_NOT_FOUND|GROWTH_OFF/);
 console.log('PASS account closure and zero body/requests/tasks');
}finally{await db.close()}
