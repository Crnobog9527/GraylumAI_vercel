/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {createRequire} from 'node:module';
import {localDb,read} from '../runtime-view-perf/local-db.mjs';
import {rpc,closeAccount} from '../erasure-b2a/cases.mjs';
import {erase} from '../content-erasure/cases.mjs';
import {v2} from '../work-versions/recovery-fixture.mjs';
import {checkAccess} from '../open-grants/list.mjs';

export async function run(db,address) {
  await db.query(read('packages/db/tests/erasure-b2a/fixture.sql'));
  await db.query(read('packages/db/tests/content-erasure/fixture.sql')
    .replace("gen_random_uuid(),'{}',repeat('b'",`gen_random_uuid(),'{"files":[{"path":"report.md"}]}',repeat('b'`));
  const f=await v2(db), {a,b,one,act,get,media}=f;
  const w=await f.create('youtube',{youtube:'video',instagram:'image_text',tiktok:'video',x:'article'});
  const other=await f.create('x',{x:'article'});
  const call=(op,p,client=db,actor=a)=>rpc(client,'growth_schedule_'+op,actor,p);
  const window={businessId:b,from:'2032-10-30',to:'2032-11-06',workItemId:w};
  const load=(workItemId=w)=>call('read',{...window,workItemId});
  const row=(view,platform)=>view.rows.find(x=>x.platform===platform);
  const at=(day='2032-11-01',time='10:30',offset=0)=>({day,time,offset});
  const item=(r,schedule=at(),overrides={},adopt=false)=>({
    targetId:r.targetId,token:r.token,revision:r.revision,action:'save',schedule,overrides,adopt,
  });
  const make=(view,changes,workItemId=w)=>({businessId:b,workItemId,manifestRevision:view.rows[0].manifestRevision,
    zone:view.zone,today:view.today,changes});
  const prepare=async p=>({...p,requestId:randomUUID(),previewHash:(await call('preview',p)).previewHash});
  const save=async p=>call('save',await prepare(p));
  const count=async()=>Number((await one('select count(*) n from growth_schedule_drafts')).n);
  for(const role of ['anon','authenticated','service_role']){
    await db.query('set role '+role);
    if(role==='service_role')assert.equal((await load()).rows.length,4);
    else {
      for(const op of ['save','preview','read','receipt','result'])await assert.rejects(call(op,window),/permission denied/);
      await assert.rejects(rpc(db,'growth_schedule_summary',a,b,null),/permission denied/);
    }
    await assert.rejects(db.query('select * from growth_schedule_drafts'),/permission denied/);
    await db.query('reset role');
  }
  await checkAccess(db,(await db.query("select proname from pg_proc where starts_with(proname,'growth_schedule_')")).rows.map(r=>r.proname));
  await assert.rejects(call('read',window,db,randomUUID()),/GROWTH_NOT_FOUND/);
  await assert.rejects(call('read',{...window,businessId:randomUUID()}),/GROWTH_NOT_FOUND/);
  const initial=await load();
  assert.equal(initial.rows.length,4);
  assert.equal(initial.events.length,0);
  await act(w,'x','edit',{body:'X 正文',title:'原题',description:'说明'});
  await act(w,'x','final');
  await act(w,'youtube','simulate');
  await act(w,'youtube','final');
  const first=await media(w,'instagram'),second=await media(w,'instagram',2);
  await act(w,'instagram','edit',{body:'图集'},{assets:[first,second]});
  await act(w,'instagram','final');
  const before=await load();
  const beforeX=row(before,'x');
  assert.deepEqual(beforeX.missing,['time']);
  assert.deepEqual(row(before,'instagram').missing,['time']);
  assert.ok(row(before,'tiktok').missing.includes('video'));
  assert.ok(row(before,'youtube').missing.includes('video'));
  assert.equal(beforeX.source.title,'原题');
  const snapshot=async()=>one(`select (select count(*) from growth_publications) publications,
    (select count(*) from growth_target_snapshots) snapshots,(select count(*) from social_publish_jobs) jobs,
    (select count(*) from credit_transactions) ledger,(select count(*) from social_connections) connections,
    (select count(*) from social_posts) posts,(select count(*) from growth_tries) trials,
    (select jsonb_agg(t order by id) from growth_work_targets t) targets`);
  const totals=await snapshot();
  const edit=make(before,[item(beforeX,at(),{title:'手写',description:null}),item(row(before,'instagram'))]);
  const p=await prepare(edit);
  assert.equal(await count(),0);
  const saved=await call('save',p);
  assert.deepEqual(await snapshot(),totals);
  assert.equal(saved.items.length,2);
  const receipt={businessId:b,workItemId:w,requestId:p.requestId};
  await db.query("update growth_requests set created_at=now()-interval '31 days' where request_id=$1",[p.requestId]);
  assert.deepEqual(await call('save',p),saved);
  assert.deepEqual(await call('receipt',receipt),saved);
  await assert.rejects(call('save',{...p,zone:'Asia/Tokyo'}),/GROWTH_REQUEST_REUSED/);
  await assert.rejects(call('save',{...p,requestId:randomUUID()}),/GROWTH_VERSION_CONFLICT/);
  const current=await load();
  assert.equal(current.events.length,2);
  assert.deepEqual(row(current,'x').overrides,{title:'手写',description:null});
  assert.deepEqual(row(current,'x').conflicts,[]);
  assert.equal(row(current,'instagram').revision,1);
  assert.deepEqual(row(current,'x').missing,[]);
  assert.equal(row(current,'x').stale,false);
  console.log('PASS access, missing components, atomic batch, no side effects, durable replay');
  async function refused(check,pattern){
    await db.query('savepoint expected_failure');
    await assert.rejects(check(),pattern);
    await db.query('rollback to expected_failure');
  }
  const scenario=async(name,fn)=>{
    await db.query('begin');
    try{await fn();await db.query('set constraints all immediate');console.log('PASS',name);}
    finally{await db.query('rollback');}
  };
  const x=row(current,'x');
  const invalid=/GROWTH_INPUT_INVALID/;
  const conflict=/GROWTH_VERSION_CONFLICT/;
  const discard=r=>({...item(r,null),action:'discard'});
  const single=(change,view=current)=>make(view,[change]);
  const all=await prepare(make(current,[item(x),item(row(current,'tiktok'))]));
  const inspect=()=>call('read',{...window,simulation:true});
  const command=async platform=>{
    const r=row(await inspect(),platform);
    const draftId=r.simulation.preview.draftId;
    return f.conf(w,platform,{kind:'schedule',schedule:{draftId,revision:r.revision,token:r.token}});
  };
  const lookup=({businessId,workItemId,targetId,requestId},actor=a)=>call('result',{businessId,workItemId,targetId,requestId},db,actor);
  const confirmX=await command('x');
  const confirmIg=await command('instagram');
  await scenario('independent receipts, erasure, original request and frozen copy',async()=>{
    assert.equal(await lookup(confirmX),null);
    const view=await inspect();
    assert.equal(row(view,'youtube').simulation.preview,null);
    assert.equal(row(view,'instagram').simulation.preview.assets,2);
    await refused(()=>f.fire({...confirmX,schedule:{...confirmX.schedule,revision:5}}),conflict);
    await refused(()=>f.fire({...confirmX,schedule:{...confirmX.schedule,mediaReady:true}}),conflict);
    await refused(()=>f.fire({...confirmX,kind:'submit',schedule:undefined}),conflict);
    const result=await f.fire(confirmX);
    const pid=result.publicationId;
    const scheduled=async()=> (await rpc(db,'growth_schedule_summary',a,b,null)).publications.find(r=>r.id===pid).simulationScheduled;
    assert.equal(await scheduled(),true);
    assert.equal((await rpc(db,'growth_summary',a,b,null,true)).publications.find(r=>r.id===pid).simulationScheduled,undefined);
    await refused(()=>rpc(db,'growth_schedule_summary',randomUUID(),b,null),/GROWTH_NOT_FOUND/);
    await db.query("update growth_requests set created_at=now()-interval '35 days' where request_id=$1",[confirmX.requestId]);
    assert.deepEqual(await f.fire(confirmX),result);
    await refused(()=>f.fire({...confirmX,batch:3}),/GROWTH_REQUEST_REUSED/);
    await refused(()=>f.fire({...confirmX,requestId:randomUUID()}),conflict);
    await refused(()=>lookup(confirmX,randomUUID()),/GROWTH_NOT_FOUND/);
    await refused(()=>lookup({...confirmX,businessId:randomUUID()}),/GROWTH_NOT_FOUND/);
    assert.equal(await lookup({...confirmX,targetId:confirmIg.targetId}),null);
    const receipt=await lookup(confirmX);
    assert.equal(receipt.publicationId,pid);
    assert.deepEqual([receipt.state,receipt.title,receipt.description,receipt.body],['pending','手写','','X 正文']);
    assert.equal(Date.parse(receipt.scheduledAt),Date.parse('2032-11-01T10:30Z'));
    assert.equal((await load()).events.length,1);
    assert.equal((await inspect()).events.find(e=>e.publicationId===pid).status,'pending');
    assert.equal(row(await inspect(),'x').simulation.preview,null);
    await save(single(item(row(current,'instagram'),at(),{title:'不同标题'})));
    await refused(()=>f.fire(confirmIg),conflict);
    assert.deepEqual(await lookup(confirmX),receipt);
    assert.equal(await lookup(confirmIg),null);
    const ig=await command('instagram');
    await f.fire(ig);
    assert.deepEqual((await lookup(ig)).assets,[first,second]);
    assert.equal((await lookup(ig)).title,'不同标题');
    const counts=await snapshot();
    for(const k of ['ledger','jobs','posts','connections','trials']) assert.equal(counts[k],totals[k]);
    assert.equal(Number(counts.publications),Number(totals.publications)+2);
    await f.resolve(w,pid,'cancel');
    assert.equal(await scheduled(),undefined);
    assert.equal((await lookup(confirmX)).lockReason,'cancelling');
    await f.resolve(w,pid,'unknown');
    assert.equal(await scheduled(),undefined);
    assert.equal(row(await inspect(),'x').locked,true);
    await f.resolve(w,pid,'published');
    assert.equal(await scheduled(),undefined);
    await refused(()=>f.resolve(w,pid,'cancelled'),conflict);
    assert.equal((await lookup(confirmX)).state,'published');
    await db.query('insert into opc_work_ui(actor_id,work_item_id) values($1,$2) on conflict do nothing',[a,w]);
    await db.query('update opc_work_ui set deleted=true where actor_id=$1 and work_item_id=$2',[a,w]);
    await refused(()=>lookup(confirmX),/GROWTH_NOT_FOUND/);
    assert.equal(await count(),0);
  });
  for(const outcome of ['failed','cancelled']) await scenario('release after '+outcome,async()=>{
    const {publicationId:pid}=await f.fire(confirmX);
    if(outcome==='cancelled') await f.resolve(w,pid,'cancel');
    await f.resolve(w,pid,outcome);
    const r=row(await inspect(),'x');
    assert.equal(r.locked,false);
    assert.equal(r.active,false);
    assert.deepEqual(r.overrides,{});
    await save(single(item(r,at(),{title:'新一批'})));
    assert.equal((await lookup(confirmX)).title,'手写');
    assert.equal((await lookup(confirmX)).state,outcome);
  });
  await scenario('unknown fields and invalid combinations rejected',async()=>{
    for(const input of [item(x,at('2031-02-29')),item(x,at(undefined,'24:00')),item(x,at(undefined,'10:30',null)),
      item(x,at(),{title:'a'.repeat(161)}),item(x,at(),{description:' '}),item(x,at(),{body:'替代脚本'}),
      {...item(x),mediaReady:true},{...item(x),targetId:null}])
      await refused(()=>call('preview',single(input)),invalid);
  });
  await scenario('erasing shared copy removes inherited text, keeps independent draft edits',async()=>{
    const work=await f.create('x',{x:'article',instagram:'image_text'});
    await act(work,'x','edit',{body:'正文',title:'共用原题',description:'共用原文'});
    const shared=await f.share(work,(await get(work,'x')).id,['title','description']);
    await act(work,'instagram','edit',{body:'图集'},{assets:[await media(work,'instagram')]});
    await f.sync(work,[['instagram',['title','description'],['body']]]);
    await act(work,'instagram','final');
    await act(work,'x','final');
    const view=await load(work),ig=row(view,'instagram');
    assert.equal(ig.source.title,'共用原题');
    const same=make(view,[item(ig,at(),{title:ig.source.title,description:ig.source.description})],work);
    assert.deepEqual(row(await call('preview',same),'instagram').overrides,{});
    const padded=make(view,[item(ig,at(),{title:' '+ig.source.title,description:ig.source.description+' '})],work);
    assert.deepEqual(row(await call('preview',padded),'instagram').overrides,{});
    const proposal=make(view,[item(ig,at(),{title:ig.source.title+' ',description:'手写内容'})],work);
    const reviewed=row(await call('preview',proposal),'instagram');
    await save(proposal);
    const stored=await one('select overrides from growth_schedule_drafts where target_id=$1',ig.targetId);
    // Also exercise cleanup of an already persisted identical field from an earlier draft format.
    await db.query("update growth_schedule_drafts set overrides=overrides||jsonb_build_object('title',$2::text) where target_id=$1",
      [ig.targetId,' '+ig.source.title+' ']);
    await erase(db,{actor:a},'content',shared.copyId);
    const after=row(await load(work),'instagram');
    assert.deepEqual(after.oldOverrides,{description:'手写内容'});
    assert.equal(after.oldSource.title,null);
    assert.deepEqual(stored.overrides,after.oldOverrides);
    assert.deepEqual(reviewed.overrides,after.oldOverrides);
    assert.deepEqual((await one('select overrides from growth_schedule_drafts where target_id=$1',ig.targetId)).overrides,after.oldOverrides);
  });
  await scenario('fork retains unconsumed manual text for explicit re-selection only',async()=>{
    const previous=await get(w,'x');
    await act(w,'x','fork',{title:'改写后的标题'});
    const view=await load(), after=row(view,'x');
    assert.ok(after.batch>previous.batch);
    assert.deepEqual(after.overrides,{title:'手写',description:null});
    assert.equal(after.revision,0);
    assert.equal(after.stale,true);
    await refused(()=>prepare(single(item(after),view)),conflict);
    await save(single(item(after,after.oldSchedule,after.overrides,true),view));
    const next=row(await load(),'x');
    assert.equal(next.stale,false);
    assert.equal(next.revision,1);
    assert.equal(next.oldSource.title,'改写后的标题');
    assert.equal(next.overrides.title,'手写');
    assert.deepEqual(await call('receipt',receipt),saved);
    await f.change(w,'x',false,'article');
    await f.change(w,'x',true,'article');
    assert.deepEqual(row(await load(),'x').overrides,{});
  });
  await scenario('reset, discard, no resurrection and date-only',async()=>{
    await save(single(item(x,at('2032-11-02',null,null))));
    const next=await load(), target=row(next,'x');
    assert.deepEqual(target.overrides,{});
    assert.equal(target.oldSource.title,'原题');
    assert.equal(target.instant,null);
    assert.equal(row(next,'instagram').revision,1);
    await save(single(discard(target),next));
    const empty=row(await load(),'x');
    assert.equal(empty.revision,3);
    assert.equal(empty.active,false);
    assert.equal(empty.schedule.day,null);
    assert.deepEqual(await call('receipt',receipt),saved);
    await save(single(item(empty)));
    assert.equal(row(await load(),'x').revision,4);
  });
  await scenario('cross-month, DST gap, both offsets, zone switch',async()=>{
    await db.query("update growth_stages set time_zone='America/New_York' where id=$1",[f.stageId]);
    await refused(()=>call('save',all),conflict);
    const ny=await load(), target=row(ny,'x');
    assert.ok(target.stale);
    assert.deepEqual(target.overrides,x.overrides);
    await refused(()=>prepare(single(item(target,at()),ny)),conflict);
    const prepareTime=(day,time,offset)=>prepare(single(item(target,at(day,time,offset),{},true),ny));
    await refused(()=>prepareTime('2032-03-14','02:15',-300),invalid);
    await refused(()=>prepareTime('2032-11-07','01:30',0),invalid);
    for(const [offset,expected] of [[-240,5],[-300,6]]){
      const change=item(target,at('2032-11-07','01:30',offset),{},true);
      const view=await call('preview',single(change,ny));
      assert.equal(new Date(row(view,'x').instant).getUTCHours(),expected);
    }
    await call('save',await prepareTime('2032-10-31','23:30',-240));
    const dates=async(from,to)=>(await call('read',{...window,from,to})).events.map(e=>e.platform);
    assert.deepEqual(await dates('2032-10-01','2032-11-01'),['x']);
    assert.deepEqual(await dates('2032-11-01','2032-12-01'),['instagram']);
  });
  await scenario('same account across works, different accounts, locked snapshot',async()=>{
    const view=await load(other);
    const req=make(view,[item(row(view,'x'))],other);
    assert.deepEqual(row(await call('preview',req),'x').conflicts,['draft']);
    await save(req);
    assert.deepEqual(row(await load(),'x').conflicts,['draft']);
    assert.deepEqual(row(await load(),'instagram').conflicts,[]);
    const direct=await f.conf(w,'x',{kind:'schedule',schedule:{local:'2032-11-01T10:30',zone:'UTC',utc:'2032-11-01T10:30:00Z'}});
    await refused(()=>f.fire(direct),conflict);
    await refused(()=>f.fire(confirmX),conflict);
    await save(single(discard(x)));
    await refused(()=>f.fire(direct),conflict);
    const fresh=await load(other);
    await save(make(fresh,[discard(row(fresh,'x'))],other));
    await f.fire(direct);
    const cleared=await load(other);
    await save(make(cleared,[item(row(cleared,'x'))],other));
    assert.deepEqual(row(await load(other),'x').conflicts,['snapshot']);
    assert.ok(row(await load(),'x').locked);
    await refused(()=>call('save',all),conflict);
    assert.equal(row(await load(),'tiktok').revision,0);
  });
  await scenario('real job attribution, unresolved connection, released slot',async()=>{
    const id=randomUUID();
    const job=await one(`insert into social_publish_jobs(actor_id,business_id,idempotency_key,request_fingerprint,targets,state,dispatched_at)
      values($1,$2,$3,repeat('a',64),$4,'unknown','2032-11-01 10:30Z') returning id`,
       a,b,randomUUID(),JSON.stringify([{platform:'x',connectionId:id}]));
    assert.deepEqual(row(await load(),'x').conflicts,['unknown']);
    await refused(()=>f.fire(confirmX),conflict);
    await db.query(`insert into social_connections(id,actor_id,business_id,account_project_id,role,source,platform,status)
      values($1,$2,$3,$4,'own','manual','x','connected')`,[id,a,b,f.x]);
    assert.deepEqual(row(await load(),'x').conflicts,['job']);
    await refused(()=>f.fire(confirmX),conflict);
    await save(single(discard(x)));
    assert.equal((await one('select state from social_publish_jobs where id=$1',job.id)).state,'unknown');
    await db.query("update social_publish_jobs set state='released' where id=$1",[job.id]);
    assert.deepEqual(row(await call('preview',single(item(row(await load(),'x')))),'x').conflicts,[]);
  });
  await scenario('revoked media does not remove independent copy',async()=>{
    await db.query('set local role service_role');
    await rpc(db,'library_delete',a,first.id,false,false,false);
    await db.query('reset role');
    const view=await load();
    assert.ok(row(view,'instagram').missing.includes('slides'));
    assert.deepEqual(row(view,'x'),x);
    assert.equal((await one("select count(*)::int n from growth_schedule_drafts where basis::text like '%'||$1||'%'",first.id)).n,0);
    await refused(()=>call('receipt',receipt),/GROWTH_NOT_FOUND/);
  });
  await scenario('withdrawn library permission rechecked before save',async()=>{
    const ig=row(current,'instagram');
    const req=await prepare(make(current,[item(x),item(ig)]));
    await db.query('update library_item_scopes set revision=revision+1,access_revision=access_revision+1 where document_id=$1',[first.id]);
    await refused(()=>call('save',req),conflict);
    const revised=row(await load(),'instagram');
    assert.equal(revised.stale,true);
    assert.ok(revised.changes.includes('assets'));
    assert.ok(revised.missing.includes('slides'));
    assert.deepEqual(row(await load(),'x'),x);
  });
  await scenario('old session cannot replay after erasure',async()=>{
    await f.delChat(await f.sess(w,'x'));
    const view=await load();
    assert.equal(row(view,'x'),undefined);
    assert.equal(view.events.length,1);
    await refused(()=>call('save',p),/GROWTH_NOT_FOUND/);
    assert.deepEqual((await one('select deleted,result from growth_requests where actor_id=$1 and request_id=$2',a,p.requestId)),
      {deleted:true,result:null});
  });
  await scenario('early failure does not keep any selected draft',async()=>{
    await db.query(`create function pg_temp.schedule_reject() returns trigger language plpgsql as
      $$begin if new.platform='tiktok' then raise exception 'test interruption'; end if;return new;end$$;
      create trigger reject_fixture before insert on growth_schedule_drafts for each row execute function pg_temp.schedule_reject()`);
    await refused(()=>call('save',all),/test interruption/);
    assert.deepEqual(await load(),current);
    assert.equal(await call('receipt',{...receipt,requestId:all.requestId}),null);
  });
  await scenario('target removed and added',async()=>{
    await f.change(w,'x',false,'article');
    await refused(()=>call('receipt',receipt),/GROWTH_NOT_FOUND/);
    assert.equal(row(await load(),'instagram').active,true);
    await f.change(w,'x',true,'article');
    const fresh=row(await load(),'x');
    assert.deepEqual(fresh.overrides,{});
    assert.equal(fresh.revision,0);
    await refused(()=>call('save',all),conflict);
    assert.equal(row(await load(),'instagram').revision,1);
  });
  await scenario('dependent draft changed after preview, entire batch rejected',async()=>{
    await save(single(item(x,at('2032-11-02'))));
    await refused(()=>call('save',all),conflict);
    assert.equal(row(await load(),'tiktok').revision,0);
  });
  await scenario('unrelated draft and publication revision unaffected',async()=>{
    await save(single(item(row(current,'instagram'),at('2032-11-02'))));
    await call('save',all);
    assert.equal(row(await load(),'tiktok').revision,1);
    assert.equal(row(await load(),'instagram').revision,2);
    assert.deepEqual(await snapshot(),totals);
  });
  await scenario('membership expired and history',async()=>{
    await db.query("update profiles set membership_level='free' where id=$1",[a]);
    await refused(()=>call('save',all),/REPORT_MEMBERSHIP_REQUIRED/);
    assert.deepEqual(await call('receipt',receipt),saved);
  });
  for(const id of [f.x,w,f.project])await scenario('erasure '+(id===w?'work':id===f.x?'secondary account':'brand report'),async()=>{
    await erase(db,{actor:a},'artifact',id);
    assert.equal(await count(),id===f.x?1:0);
    if(id===f.x)assert.equal(row(await load(),'instagram').revision,1);
    const tomb=await one('select deleted,result from growth_requests where actor_id=$1 and request_id=$2',a,p.requestId);
    assert.deepEqual(tomb,{deleted:true,result:null});
    await refused(()=>call('save',p),/GROWTH_|OPC_/);
  });
  await scenario('old work can save and discard after adopting the new brand on one target',async()=>{
    await f.confirm({action:'brand',sourceId:(await f.inv()).brandId,include:[],reviewed:true,
      overrides:{fields:[{step:f.step,field:f.field,schema:f.schema,value:'新定位'}]}});
    const changed=await load(),blocked=row(changed,'x');
    assert.ok(blocked.missing.includes('position'));
    await refused(()=>prepare(single(item(blocked,at(),{},true),changed)),/GROWTH_POSITIONING_REQUIRED/);
    const prep=()=>rpc(db,'growth_target_preparation',a,b,w);
    const {basisReview}=(await prep()).targets.find(t=>t.platform==='x');
    await act(w,'x','rebase',{},{confirmed:true,previewHash:basisReview.previewHash});
    await act(w,'x','final');
    const next=await load(),target=row(next,'x');
    assert.ok(!target.missing.includes('position'));
    assert.equal(target.source.title,'原题');
    assert.equal(target.source.description,'说明');
    assert.equal(target.stale,true);
    assert.ok(target.changes.includes('binding'));
    await db.query('savepoint discard_before_resave');
    await save(single(discard(target),next));
    assert.equal(row(await load(),'x').active,false);
    await db.query('rollback to discard_before_resave');
    await refused(()=>prepare(single(item(target),next)),conflict);
    await save(single(item(target,target.oldSchedule,target.overrides,true),next));
    const savedView=await load(),fresh=row(savedView,'x');
    assert.equal(fresh.stale,false);
    assert.equal(fresh.overrides.title,'手写');
    await save(single(discard(fresh),savedView));
    assert.equal(row(await load(),'x').active,false);
    const {sharedReview}=await prep();
    await f.write('shared_basis',{workItemId:w,manifestRevision:sharedReview.manifestRevision,
      previewHash:sharedReview.previewHash,confirmed:true});
    const empty=await load();
    await save(single(item(row(empty,'x')),empty));
    assert.equal(row(await load(),'x').active,true);
  });
  await scenario('stale version, explicit adoption, no implicit reset',async()=>{
    const v=row(current,'tiktok');
    await save(single(item(v,at(),{description:'原手填'})));
    await act(w,'tiktok','simulate');
    const newer=await load(), next=row(newer,'tiktok');
    assert.ok(next.stale);
    assert.equal(next.overrides.description,'原手填');
    await refused(()=>prepare(single(item(next),newer)),conflict);
    await save(single(item(next,at(),next.overrides,true),newer));
    assert.equal(row(await load(),'tiktok').stale,false);
  });
  await scenario('a draft never prevents adopting advice',async()=>{
    const proof={manifestRevision:x.manifestRevision,targetId:x.targetId,targetRevision:(await get(w,'x')).revision,
      selectedId:(await get(w,'x')).selected_id,contentVersionId:null,copyVersionId:null};
    const pub=await one("insert into growth_publications(actor_id,business_id,work_item_id,platform,source,state,published_at) values($1,$2,$3,'x','manual','published',now()) returning id",a,b,other);
    await f.write('decide_review',{expectedPublicationRevision:1,decision:'accepted',publicationId:pub.id,variable:'opening',change:'改开头',metric:'impressions',
      basis:{watchedVideo:false},target:{kind:'work',id:w,proof}});
    assert.equal((await one("select count(*)::int n from growth_tries where target_work_item_id=$1 and state='accepted'",w)).n,1);
  });
  await scenario('no cross-brand lookup, no stale-day submit',async()=>{
    const brand=(await one("insert into opc_businesses(actor_id,name,strategy_version) values($1,'隔离品牌',1) returning id",a)).id;
    await refused(()=>call('read',{...window,businessId:brand}),/GROWTH_NOT_FOUND/);
    await refused(()=>call('save',{...all,today:'2001-01-01'}),conflict);
    await refused(()=>call('receipt',{...receipt,workItemId:other}),/GROWTH_NOT_FOUND/);
  });
  await scenario('soft removal hides draft and receipt',async()=>{
    await db.query('insert into opc_work_ui(actor_id,work_item_id) values($1,$2) on conflict do nothing',[a,w]);
    await db.query('update opc_work_ui set deleted=true where actor_id=$1 and work_item_id=$2',[a,w]);
    await refused(()=>load(),/GROWTH_NOT_FOUND/);
    assert.equal(await count(),0);
  });
  await scenario('ordered media and missing slides',async()=>{
    const target=await get(w,'instagram');
    const allowed=async list=>(await one('select growth_media_allowed(t,$2::jsonb) ok from growth_work_targets t where id=$1',
      target.id,JSON.stringify(list))).ok;
    assert.equal(await allowed([first,second]),true);
    assert.equal(await allowed([second,first]),false);
    assert.equal(await allowed([second]),false);
  });
  const {Client}=createRequire(import.meta.url)('pg');
  assert.match(address,/^127\.0\.0\.1:\d+$/);
  const secondDb=new Client('postgres://postgres@'+address+'/'+db.database);
  await secondDb.connect();
  await secondDb.query("select set_config('request.jwt.claim.sub',$1,false)",[a]);
  try{
    const results=await Promise.allSettled([call('save',all),call('save',{...all,requestId:randomUUID()},secondDb)]);
    assert.equal(results.filter(r=>r.status==='fulfilled').length,1);
    assert.match(results.find(r=>r.status==='rejected').reason.message,conflict);
    assert.equal(row(await load(),'tiktok').revision,1);
    console.log('PASS two connections, one winner');
    const raced=await command('x');
    const contenders=await Promise.allSettled([f.fire(raced),f.fire({...raced,requestId:randomUUID()},secondDb)]);
    assert.equal(contenders.filter(outcome=>outcome.status==='fulfilled').length,1);
    assert.match(contenders.find(outcome=>outcome.status==='rejected').reason.message,conflict);
    const direct=async()=>{
      const id=await f.create('x',{x:'article'});
      await act(id,'x','edit',{title:'并发',body:'同账号排期'});
      await act(id,'x','final');
      return f.conf(id,'x',{kind:'schedule',schedule:{zone:'UTC',local:'2033-01-01T10:00',utc:'2033-01-01T10:00:00Z'}});
    };
    const left=await direct(),right=await direct();
    const racedAccount=await Promise.allSettled([f.fire(left),f.fire(right,secondDb)]);
    assert.equal(racedAccount.filter(r=>r.status==='fulfilled').length,1);
    assert.match(racedAccount.find(r=>r.status==='rejected').reason.message,conflict);
    console.log('PASS same account, two works racing for one instant');
    const raceWork=await f.create('x',{x:'article'});
    const blank=await load(raceWork);
    const saveFirst=await prepare(make(blank,[item(row(blank,'x'),at(),{title:'仅限此作品'})],raceWork));
    const [written,removed]=await Promise.allSettled([
      call('save',saveFirst,secondDb),
      erase(db,{actor:a},'artifact',raceWork),
    ]);
    // Erasure uses NOWAIT. When the writer won the lock, the refused delete must
    // leave the whole saved draft, and a new deletion preview must then clear it.
    if(removed.status==='rejected'){
      assert.equal(removed.reason.message,'CONTENT_ERASURE_BUSY');
      assert.equal(written.status,'fulfilled');
      assert.equal(row(await load(raceWork),'x').overrides.title,'仅限此作品');
      await erase(db,{actor:a},'artifact',raceWork);
    }
    if(written.status==='rejected')assert.match(written.reason.message,/GROWTH_(NOT_FOUND|WORK_DELETED|VERSION_CONFLICT)/);
    assert.equal((await one('select count(*)::int n from growth_schedule_drafts where work_item_id=$1',raceWork)).n,0);
    await assert.rejects(call('save',saveFirst),/GROWTH_(NOT_FOUND|WORK_DELETED)/);
    console.log('PASS save concurrent with erasure, late request cannot restore work');
  }finally{await secondDb.end();}
  await closeAccount(db,{actor:a});
  await assert.rejects(load(),/GROWTH_NOT_FOUND/);
  for(const action of ['content','turns','runtime']) await rpc(db,'account_erasure_scrub_'+action,a);
  assert.equal(await count(),0);
  assert.equal(Number(await rpc(db,'account_erasure_body_remaining',a)),0);
  for(let i=0;i<12;i++)await db.query('select account_erasure_local_cleanup($1,true)',[a]);
  assert.equal((await one('select count(*)::int n from growth_requests where actor_id=$1',a)).n,0);
  console.log('PASS closure, no residual data');
}
if(process.argv[1]===import.meta.filename){
  const env=await localDb();
  try {await run(env.client,env.address);} finally {await env.close();}
}
