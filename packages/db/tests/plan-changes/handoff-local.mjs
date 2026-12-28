/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
import assert from 'node:assert/strict';
import {randomUUID as id} from 'node:crypto';
import {Client} from 'pg';
import {reviewGuards} from '../platform-position/replay.mjs';
import {localDb,read} from '../runtime-view-perf/local-db.mjs';
import {rpc,closeAccount} from '../erasure-b2a/cases.mjs';
import {preview,erase} from '../content-erasure/cases.mjs';
import {v2} from '../work-versions/recovery-fixture.mjs';

const env=await localDb();
const db=env.client;
const install=read('packages/db/migrations/0599_plan_changes.sql')+'\n'+reviewGuards();
try {
  await db.query(install);
  const replay=read('packages/db/migrations/0598_work_versions.sql');
  await db.query(replay);
  await db.query(install);
  assert.equal((await db.query("select count(*)::int n from pg_proc where proname='growth_plan_direct'")).rows[0].n,1);
  console.log('PASS G-2 replay after F-4a, then restored final definitions');
  await db.query(read('packages/db/tests/erasure-b2a/fixture.sql'));
  await db.query(read('packages/db/tests/content-erasure/fixture.sql')
    .replace("gen_random_uuid(),'{}',repeat('b'",`gen_random_uuid(),'{"files":[{"path":"report.md"}]}',repeat('b'`));
  const f=await v2(db,{slotPlatforms:['x'],withTry:false,title:'原始题目'});
  const {a,b,one,write,stageId,slotId,day,create,act,get,conf,fire,resolve}=f;
  const scope={actor:a};
  const call=(name,p,c=db)=>rpc(c,'growth_'+name,a,p);
  const prepare=async p=>{
    const {previewHash,trialIds}=await call('plan_preview',p);
    return {...p,previewHash,trialIds,requestId:id()};
  };
  const submit=(p,c)=>call('plan_confirm',p,c);
  const next=(await one('select (current_date+1)::text d')).d;
  const w=await create('x',{x:'article'});
  const remind=(workId=w,revision=1,reminderOn=next)=>({businessId:b,workId,revision,reminderOn});
  const undo=({changeId})=>({businessId:b,undoOf:changeId});
  const slot=()=>one('select *,planned_on::text as day from growth_plan_slots where id=$1',slotId);
  const ui=()=>one('select *,reminder_on::text as day from opc_work_ui where work_item_id=$1',w);
  const rev=async()=>Number((await one('select plan_revision from growth_stages where id=$1',stageId)).plan_revision);
  const calendar=()=>rpc(db,'growth_plan_calendar',a,b,stageId);
  const edit=async(title='原始题目')=>({businessId:b,stageId,planRevision:await rev(),
    revision:(await one('select revision from growth_stages where id=$1',stageId)).revision,changes:[
    {slotId,revision:(await slot()).revision,op:'edit',slot:{plannedOn:next,platforms:['x'],title,direction:'方向-只讲价格误区',reminderEnabled:false}}
  ]});
  const attach=async(extra={})=>{
    const t=await get(w,'x');
    const goal=await one("select id from growth_goals where platform='x' and stage_id=$1 order by version desc limit 1",stageId);
    return {businessId:b,requestId:id(),workItemId:w,slotId,slotRevision:(await slot()).revision,planRevision:await rev(),
      manifestRevision:1,targets:{x:{goalId:goal.id,manifestRevision:1,targetId:t.id,targetRevision:t.revision,
        selectedId:t.selected_id,contentVersionId:null,copyVersionId:null}},trial:null,...extra};
  };
  const cases=[];
  async function check(label,fn) {
    await db.query('begin');
    try {
      await fn();
      await db.query('set constraints all immediate');
      console.log('PASS',label);
    } catch(e) {
      cases.push(label);
      console.error('FAIL',label,e.message,e.where??e.stack);
    } finally { await db.query('rollback'); }
  }
  async function reject(action,pattern) {
    await db.query('savepoint refusal');
    await assert.rejects(action(),pattern);
    await db.query('rollback to refusal');
  }
  const locked=async()=>rpc(db,'growth_plan_locked',a,w);
  await check('F41 no silent reminder loss, stale proof rejected, take_slot cannot bypass origin',async()=>{
    await submit(await prepare(remind()));
    await reject(async()=>write('plan_direct',await attach()),/VERSION_CONFLICT/);
    await reject(async()=>write('plan_direct',await attach({reminderRevision:1,keepWork:true})),/VERSION_CONFLICT/);
    await reject(()=>write('take_slot',{workItemId:w,slotId,expectedRevision:1}),/PLATFORM_MISMATCH/);
    assert.equal((await slot()).state,'open');
    assert.equal((await ui()).day,next);
  });
  for(const keepWork of [true,false]) await check('F41 direct reminder choice '+keepWork+' and replay',async()=>{
    const original=await submit(await prepare(remind()));
    const req=await attach({reminderRevision:2,keepWork});
    const result=await write('plan_direct',req);
    assert.equal(result.revision,keepWork?3:2);
    assert.deepEqual(await write('plan_direct',req),result);
    assert.equal((await slot()).day,keepWork?next:day);
    assert.equal((await slot()).revision,result.revision);
    assert.equal(await rev(),keepWork?2:1);
    assert.equal((await ui()).day,null);
    assert.equal(Number((await ui()).reminder_revision),3);
    await reject(()=>prepare(undo(original)),/WORK_PLANNED/);
    assert.equal((await one('select source_kind from growth_work_origins where work_item_id=$1',w)).source_kind,'direct');
  });
  await check('F42 draft revision changes invalidate preview and undo',async()=>{
    const saved=await submit(await prepare(remind()));
    const cmd=await prepare(remind(w,2,null));
    await act(w,'x','edit',{body:'平台版本一'});
    await reject(()=>submit(cmd),/VERSION_CONFLICT/);
    await reject(()=>prepare(undo(saved)),/VERSION_CONFLICT/);
    assert.equal((await ui()).day,next);
  });
  await check('X2 list deletion invalidates both requests and clears reminder',async()=>{
    const cmd=await prepare(remind());
    const inverse=await prepare(undo(await submit(cmd)));
    await submit(inverse);
    await submit(await prepare(remind(w,3,next)));
    await rpc(db,'opc_work_ui_change',a,id(),w,1,'delete',null);
    assert.equal((await ui()).day,null);
    for(const p of [cmd,inverse]) assert.equal((await one('select deleted from growth_requests where request_id=$1',p.requestId)).deleted,true);
    assert.equal((await one('select count(*)::int n from growth_plan_changes where direct_work=$1',w)).n,0);
  });
  const planStatus=async()=> (await calendar()).slots.find(s=>s.slotId===slotId);
  const lockStates=async (pid,expected)=>{
    const entry=await planStatus();
    assert.equal(entry.reason,'protected');
    assert.equal(entry.effective,false);
    assert.deepEqual(entry.publications,[{platform:'x',simulated:true,status:expected}]);
    assert.equal(await locked(),true);
    assert.equal((await f.pub(pid)).work_item_id,w);
    await reject(async()=>prepare(await edit()),/TARGET_PUBLISHED/);
    const v1={stageId,expectedPlanRevision:await rev(),changes:[{op:'edit',slotId,slot:{
      platforms:['x'],title:'原始题目',direction:'方向-只讲价格误区',plannedOn:next}}]};
    await reject(()=>write('save_slots',v1),/VERSION_CONFLICT/);
  };
  for(const outcome of ['cancelled','failed','published']) await check('F42 '+outcome+' protects stale edits',async()=>{
    await write('plan_direct',await attach());
    await act(w,'x','final',{body:'已定稿',title:'原始题目'});
    const cmd=await prepare(await edit());
    const schedule=outcome==='cancelled'?{kind:'schedule',schedule:{local:next+'T12:00',utc:next+'T12:00:00Z',zone:'UTC'}}:{};
    const pid=(await fire(await conf(w,'x',schedule))).publicationId;
    await lockStates(pid,outcome==='cancelled'?'scheduled':'pending');
    await resolve(w,pid,'unknown');
    await lockStates(pid,'unknown');
    if(outcome==='cancelled'){
      await resolve(w,pid,'cancel');
      await lockStates(pid,'cancelling');
    }
    await resolve(w,pid,outcome);
    if(outcome==='published'){
      await lockStates(pid,'published');
      await act(w,'x','fork',{body:'另起新稿'});
      await lockStates(pid,'published');
      assert.equal((await rpc(db,'growth_summary',a,b,null)).days.length,0);
    } else {
      assert.equal(await locked(),false);
      assert.equal((await planStatus()).publications[0].status,outcome);
      await submit(await prepare(await edit()));
    }
    await reject(()=>submit(cmd),/VERSION_CONFLICT|TARGET_PUBLISHED/);
  });
  await check('F42 extra platform outside slot locks whole work and stale release stays invalid',async()=>{
    const extra=await create('youtube',{youtube:'video',x:'article'});
    const old=await prepare(remind(extra));
    await act(extra,'x','final',{title:'新标题',body:'单独的稿件'});
    const {publicationId}=await fire(await conf(extra,'x'));
    await reject(()=>prepare(remind(extra)),/TARGET_PUBLISHED/);
    await resolve(extra,publicationId,'failed');
    await reject(()=>submit(old),/VERSION_CONFLICT/);
    await submit(await prepare(remind(extra)));
  });
  const source=async(platform='x')=>{
    const work=await create('youtube',{youtube:'video'});
    const pub=await one(`insert into growth_publications(actor_id,business_id,work_item_id,platform,source,state,published_at)
      values($1,$2,$3,$4,'manual','published',now()) returning id`,a,b,work,platform);
    return {work,pub:pub.id};
  };
  const accept=(publicationId,target,variable='opening')=>write('decide_review',{publicationId,expectedPublicationRevision:1,decision:'accepted',
    target,variable,change:'先说清楚问题',metric:'impressions',basis:{watchedVideo:false,comparedPosts:1,asOf:new Date().toISOString(),facts:[]}});
  const openSlot={kind:'slot',id:slotId,expectedRevision:1,contentVersionId:null,copyVersionId:null};
  const trial=id=>one('select * from growth_tries where id=$1',id);
  const record=id=>one('select * from growth_requests where actor_id=$1 and request_id=$2',a,id);
  const invalid=async p=>{
    const r=await record(p.requestId);
    assert.deepEqual([r.deleted,r.business_id,r.input_hash,r.result,r.command,r.created_at,r.object_ids],[true,null,null,null,null,null,[]]);
    await reject(()=>submit(p),/NOT_FOUND/);
  };
  const joint=async()=>({businessId:b,stageId,revision:1,planRevision:await rev(),changes:[{op:'skip',slotId,revision:1}],
    goals:[{platform:'x',version:1,total:500}]});
  await check('F42/F43 erase trial source after restoring exact trial and goal',async()=>{
    const {work,pub}=await source();
    const {tryId}=await accept(pub,openSlot);
    const old=await trial(tryId);
    const failAtTrial=async req=>{
      const snapshot=async()=>[await slot(),await trial(tryId),await rev(),
        await one("select version,weeks from growth_goals where stage_id=$1 and platform='x' order by version desc limit 1",stageId),
        await one('select count(*)::int n from growth_plan_changes where actor_id=$1',a)];
      const before=await snapshot();
      await db.query('savepoint inject');
      await db.query(`create function abort_trial() returns trigger language plpgsql as $$
        begin raise exception 'injected trial failure'; end $$;
        create trigger throw_trial after update on growth_tries for each row execute function abort_trial()`);
      await reject(()=>submit(req),/injected trial failure/);
      assert.deepEqual(await snapshot(),before);
      assert.equal(await record(req.requestId),undefined);
      await db.query('rollback to inject');
    };
    const cmd=await prepare(await joint());
    await failAtTrial(cmd);
    const result=await submit(cmd);
    assert.equal((await trial(tryId)).state,'withdrawn');
    const inverse=await prepare(undo(result));
    await failAtTrial(inverse);
    await submit(inverse);
    const restored=await trial(tryId);
    assert.deepEqual({...restored,revision:old.revision,updated_at:old.updated_at},old);
    assert.equal(restored.revision,old.revision+2);
    assert.equal((await one("select max(version) v from growth_goals where stage_id=$1 and platform='x'",stageId)).v,3);
    await erase(db,scope,'artifact',work);
    await invalid(cmd);
    await invalid(inverse);
    assert.equal((await trial(tryId)).source_deleted,true);
    assert.equal((await slot()).title,'原始题目');
  });
  await check('X2 non-primary account removes history before trial withdrawal, stale delete rejected',async()=>{
    const extra=await create('youtube',{youtube:'video',x:'article'});
    const t=await get(extra,'x');
    const {pub}=await source();
    const {tryId}=await accept(pub,{kind:'work',id:extra,proof:{manifestRevision:1,targetId:t.id,targetRevision:t.revision,
      selectedId:null,contentVersionId:null,copyVersionId:null}});
    const before=(await preview(db,scope,'artifact',f.x)).previewHash;
    const cmd=await prepare(remind(extra));
    const inverse=await prepare(undo(await submit(cmd)));
    await submit(inverse);
    await reject(()=>erase(db,scope,'artifact',f.x,before),/PREVIEW_CHANGED/);
    await erase(db,scope,'artifact',f.x);
    await invalid(cmd);
    await invalid(inverse);
    assert.equal((await trial(tryId)).state,'withdrawn');
    assert.ok(await get(extra,'youtube'));
    assert.equal(await get(extra,'x'),undefined);
    assert.equal((await slot()).title,'原始题目');
  });
  await check('X2 brand report deletion clears plan and undo without removing current slots',async()=>{
    const cmd=await prepare(await edit('改过的题'));
    const inverse=await prepare(undo(await submit(cmd)));
    await submit(inverse);
    await erase(db,scope,'artifact',f.project);
    await invalid(cmd);
    await invalid(inverse);
    assert.equal((await slot()).title,'原始题目');
  });
  await check('X2 deleted unrelated work leaves current reminder and receipt',async()=>{
    const other=await create('x',{x:'article'});
    const cmd=await prepare(remind());
    const r=await submit(cmd);
    await erase(db,scope,'artifact',other);
    assert.deepEqual(await submit(cmd),r);
    assert.equal((await ui()).day,next);
  });
  await check('X1 old entry membership, extra proof and stale manifest',async()=>{
    const v1={stageId,expectedPlanRevision:1,changes:[{op:'skip',slotId}]};
    const {pub}=await source();
    await db.query("update profiles set membership_level='free' where id=$1",[a]);
    await reject(()=>write('save_slots',v1),/MEMBERSHIP_REQUIRED/);
    await reject(()=>accept(pub,openSlot),/MEMBERSHIP_REQUIRED/);
    await reject(async()=>write('plan_direct',await attach({keepWork:true})),/INPUT_INVALID/);
    assert.equal((await slot()).state,'open');
  });
  await check('F42 direct handoff carries a trial once and refuses a stale withdrawal',async()=>{
    const {pub}=await source();
    const {tryId}=await accept(pub,openSlot);
    const stale=await prepare(await joint());
    const req=await attach({trial:{id:tryId,revision:1}});
    const r=await write('plan_direct',req);
    assert.deepEqual(await write('plan_direct',req),r);
    await reject(()=>submit(stale),/VERSION_CONFLICT|SLOT_TAKEN/);
    const t=await trial(tryId);
    assert.deepEqual([t.target_work_item_id,t.target_slot_id,t.state,t.revision],[w,slotId,'accepted',2]);
  });
  await check('X2 deleting unrelated account keeps direct reminder, receipt and undo',async()=>{
    const cmd=await prepare(remind());
    const r=await submit(cmd);
    await erase(db,scope,'artifact',f.ig);
    assert.deepEqual(await submit(cmd),r);
    await submit(await prepare(undo(r)));
    assert.equal((await ui()).day,null);
  });
  await check('F42 legacy job without publication receipt is locked and scheduled',async()=>{
    await write('plan_direct',await attach());
    const old=await prepare(await edit());
    const job=await one(`insert into social_publish_jobs(actor_id,business_id,idempotency_key,request_fingerprint,work_item_id,targets,state,scheduled_at,provider_post_id)
     values($1,$2,$3,repeat('a',64),$4,$5,'scheduled',now()+interval '1 day','fixture') returning id`,a,b,id(),w,JSON.stringify([{platform:'x'}]));
    assert.equal(await locked(),true);
    assert.equal((await planStatus()).publications[0].status,'scheduled');
    await reject(()=>submit(old),/TARGET_PUBLISHED|VERSION_CONFLICT/);
    await db.query("update social_publish_jobs set state='failed' where id=$1",[job.id]);
    await reject(()=>submit(old),/VERSION_CONFLICT/);
  });
  await check('F42 source soft deletion prevents adoption and stale undo',async()=>{
    const {work,pub}=await source();
    await accept(pub,openSlot);
    const cmd=await prepare(await joint());
    const applied=await submit(cmd);
    await rpc(db,'opc_work_ui_change',a,id(),work,1,'delete',null);
    await reject(()=>prepare(undo(applied)),/NOT_FOUND/);
    await reject(()=>accept(pub,{kind:'work',id:w,proof:null},'title'),/NOT_FOUND/);
    await invalid(cmd);
  });
  await check('F41 G-2 slot handoff and duplicate take do not change reminder twice',async()=>{
    const ready=await f.prepare({businessId:b,slotId,title:'短题',primary:'x',forms:{x:'article'}});
    const result=await f.open(ready);
    const taken=await slot();
    assert.deepEqual(await f.open(ready),result);
    const replay=await write('take_slot',{workItemId:result.workItemId,slotId,expectedRevision:1});
    assert.equal(replay.revision,taken.revision);
    assert.deepEqual(await slot(),taken);
  });
  await check('X1 durable managed plan edits and adoption cannot be repeated after 31 days',async()=>{
    const {pub}=await source();
    const req={requestId:id(),publicationId:pub,expectedPublicationRevision:1,decision:'accepted',target:openSlot,variable:'opening',
      change:'换个开头',metric:'impressions',basis:{watchedVideo:false,comparedPosts:1,asOf:new Date().toISOString(),facts:[]}};
    const trial=await write('decide_review',req);
    const cmd={stageId,expectedPlanRevision:1,requestId:id(),changes:[{op:'add',slotId:id(),
      slot:{plannedOn:day,title:'新计划',direction:null,platforms:['x']}}]};
    const r=await write('save_slots',cmd);
    await db.query("update growth_requests set created_at=now()-interval '31 days' where actor_id=$1 and not deleted",[a]);
    await submit(await prepare(remind()));
    assert.deepEqual(await write('save_slots',cmd),r);
    assert.deepEqual(await write('decide_review',req),trial);
    await reject(()=>write('decide_review',{...req,change:'新的'}),/REQUEST_REUSED/);
  });
  await check('X2 deleting unrelated secondary account leaves slot change reversible',async()=>{
    const cmd=await prepare(await edit('改题'));
    const r=await submit(cmd);
    await erase(db,scope,'artifact',f.ig);
    assert.deepEqual(await submit(cmd),r);
    await submit(await prepare(undo(r)));
    assert.equal((await slot()).title,'原始题目');
  });
  await check('X2 hard deletion clears an active standalone reminder and its receipt',async()=>{
    const cmd=await prepare(remind());
    await submit(cmd);
    assert.equal((await ui()).day,next);
    await erase(db,scope,'artifact',w);
    assert.equal(await ui(),undefined);
    assert.equal((await one('select content_deleted_at is not null and work_title is null ok from artifact_projects where id=$1',w)).ok,true);
    assert.equal(await one('select 1 from growth_plan_changes where direct_work=$1',w),undefined);
    await invalid(cmd);
  });
  for(const action of ['bind','brand']) await check('F41 same account reminders survive '+action+' change, old proofs do not',async()=>{
    const original=await submit(await prepare(remind()));
    const stale=await attach({reminderRevision:2,keepWork:false});
    const overrides={fields:[{step:f.step,field:f.field,schema:f.schema,value:'新定位'}]};
    const change=action==='bind'?{action,accountId:f.x,mode:'independent'}:{action,sourceId:(await f.inv()).brandId,include:[]};
    await f.confirm({...change,reviewed:true,overrides});
    await reject(()=>prepare(undo(original)),/VERSION_CONFLICT/);
    await reject(()=>write('plan_direct',stale),/POSITIONING_REQUIRED|VERSION_CONFLICT/);
    await submit(await prepare(remind(w,2,null)));
    assert.equal((await ui()).day,null);
    await submit(await prepare(remind(w,3,day)));
    assert.equal((await ui()).day,day);
  });
  await check('F41 moved positioning allows taken reminder edits in both entrypoints',async()=>{
    await write('plan_direct',await attach());
    await f.confirm({action:'bind',accountId:f.x,mode:'independent',reviewed:true,
      overrides:{fields:[{step:f.step,field:f.field,schema:f.schema,value:'新定位'}]}});
    assert.equal((await planStatus()).reason,'reminder_only');
    const {reminderEnabled,...item}=(await edit()).changes[0].slot;
    await write('save_slots',{stageId,expectedPlanRevision:await rev(),changes:[{op:'edit',slotId,slot:item}]});
    assert.equal((await slot()).day,next);
    await submit(await prepare(await edit()));
    assert.equal((await planStatus()).effective,false);
    assert.equal((await slot()).reminder_enabled,false);
  });
  await check('F41 v1 validates the entire batch and keeps all dates on rejection',async()=>{
    const second=await f.addSlot();
    const opts={platform:'x',bindingId:(await f.inv()).accounts.find(x=>x.platform==='x').bindingId,expectedRevision:1,title:'原始题目'};
    await write('start_work',{...opts,slotId});
    const {workItemId}=await write('start_work',{...opts,slotId:second});
    const change=slotId=>({op:'edit',slotId,slot:{plannedOn:next,platforms:['x'],title:'原始题目',direction:'方向-只讲价格误区'}});
    const cmd={stageId,expectedPlanRevision:await rev(),changes:[change(slotId),change(second)]};
    await db.query('savepoint before_archive');
    await rpc(db,'opc_work_ui_change',a,id(),workItemId,1,'archive',null);
    await reject(()=>write('save_slots',cmd),/NOT_FOUND/);
    assert.equal(await rev(),cmd.expectedPlanRevision);
    assert.equal((await slot()).day,day);
    await db.query('rollback to before_archive');
    await write('save_slots',cmd);
    assert.equal((await slot()).day,next);
    assert.equal((await one('select planned_on::text d from growth_plan_slots where id=$1',second)).d,next);
    assert.equal(await rev(),cmd.expectedPlanRevision+1);
  });
  for(const op of ['edit','skip']) await check('F41 deleted platform can be dropped or skipped but never restored via '+op,async()=>{
    const both=await edit();
    Object.assign(both.changes[0].slot,{platforms:['instagram','x'],reminderEnabled:true});
    await submit(await prepare(both));
    await erase(db,scope,'artifact',f.ig);
    const request=await edit();
    if(op==='skip') request.changes=[{op,slotId,revision:(await slot()).revision}];
    const result=await submit(await prepare(request));
    assert.equal((await planStatus()).effective,false);
    await reject(()=>prepare(undo(result)),/POSITIONING_REQUIRED/);
    const retry=await edit();
    if(op==='skip') retry.changes=[{op:'reopen',slotId,revision:(await slot()).revision}];
    else retry.changes[0].slot.platforms=['instagram','x'];
    await reject(()=>prepare(retry),/POSITIONING_REQUIRED/);
    assert.equal((await slot()).state,op==='skip'?'skipped':'open');
    if(op==='edit') assert.deepEqual((await slot()).platforms,['x']);
  });
  for(const simulated of [true,false]) await check('F42 scheduled job and mixed platform receipts, simulated='+simulated,async()=>{
    await write('plan_direct',await attach());
    const targets=['instagram','x'].map(platform=>({platform,connectionId:id()}));
    const job=await one(`insert into social_publish_jobs(actor_id,business_id,idempotency_key,request_fingerprint,work_item_id,targets,state)
      values($1,$2,$3,repeat('a',64),$4,$5,'claimed') returning id`,a,b,id(),w,JSON.stringify(targets));
    for(const t of targets) await db.query(`insert into growth_publications(actor_id,business_id,work_item_id,platform,source,state,job_id)
      values($1,$2,$3,$4,'job','pending',$5)`,[a,b,w,t.platform,job.id]);
    await db.query("update social_publish_jobs set state='scheduled',scheduled_at=now()+interval '1 day',provider_post_id=$2 where id=$1",
      [job.id,simulated?'sim_example':'simXexample']);
    assert.deepEqual((await planStatus()).publications,targets.map(({platform})=>({platform,status:'scheduled',simulated})));
    await db.query('update growth_publications set cancel_requested_at=now() where job_id=$1 and platform=$2',[job.id,'x']);
    assert.equal((await planStatus()).publications[1].status,'cancelling');
    await db.query("update social_publish_jobs set state='completed',results=$2 where id=$1",[job.id,
      {[targets[0].connectionId]:{status:'published'},[targets[1].connectionId]:{status:'failed'}}]);
    assert.deepEqual((await planStatus()).publications,[{platform:'instagram',status:'published',simulated},{platform:'x',status:'failed',simulated}]);
    assert.equal((await planStatus()).effective,false);
  });
  await check('F42 publication on an extra platform reports a lock, not a stale revision',async()=>{
    const extra=await create('x',{x:'article',instagram:'image_text'});
    const t=await get(extra,'x');
    const req=await attach({workItemId:extra});
    req.targets.x.targetId=t.id;
    await act(extra,'instagram','edit',{body:'图文'},{assets:[await f.media(extra,'instagram')]});
    await act(extra,'instagram','final',{});
    await fire(await conf(extra,'instagram'));
    await reject(()=>write('plan_direct',req),/TARGET_PUBLISHED/);
    assert.equal((await slot()).state,'open');
  });
  // A source can be soft-deleted without taking the target work lock.
  // The original accepted trial must not be revived in the gap before that deletion commits.
  const raceSource=await source();
  await accept(raceSource.pub,openSlot);
  const withdrawn=await submit(await prepare(await joint()));
  const restore=await prepare(undo(withdrawn));
  const other=new Client({host:db.host,port:db.port,user:db.user,database:db.database});
  await other.connect();
  try {
    await other.query("select set_config('request.jwt.claim.sub',$1,false)",[a]);
    await other.query("set statement_timeout='10s'");
    await db.query('begin');
    try {
      await rpc(db,'opc_work_ui_change',a,id(),raceSource.work,1,'delete',null);
      const pending=submit(restore,other).then(()=> 'revived',e=>e.message);
      try {
        for(let n=0;n<150;n++){
          if((await one('select $1::int=any(pg_blocking_pids($2)) blocked',db.processID,other.processID)).blocked) break;
          if((await one('select state from pg_stat_activity where pid=$1',other.processID)).state==='idle' && n>5) break;
          await new Promise(r=>setTimeout(r,10));
        }
      } finally {await db.query('commit');}
      assert.match(await pending,/NOT_FOUND|VERSION_CONFLICT/);
      assert.equal((await slot()).state,'skipped');
      assert.equal(await record(restore.requestId),undefined);
      console.log('PASS X1 source list deletion and undo serialize, no revived trial');
    } catch(e) { await db.query('rollback'); throw e; }
  } finally { await other.end(); }
  await write('save_slots',{stageId,expectedPlanRevision:await rev(),changes:[{op:'reopen',slotId}]});
  if(cases.length) throw Error(cases.join(', '));

  // Hold a handoff while a second connection tries to undo a change to the same slot.
  const original=await submit(await prepare(await edit('接手前')));
  const inverse=await prepare(undo(original));
  const req=await attach();
  const peer=new Client({host:db.host,port:db.port,user:db.user,database:db.database});
  await peer.connect();
  try {
    await peer.query("select set_config('request.jwt.claim.sub',$1,false)",[a]);
    await peer.query("set statement_timeout='10s'");
    await db.query('begin');
    try{
      await write('plan_direct',req);
      const refused=assert.rejects(submit(inverse,peer),/VERSION_CONFLICT/);
      try {
        for(let n=0;n<200;n++){
          if((await one('select $1::int=any(pg_blocking_pids($2)) blocked',db.processID,peer.processID)).blocked) break;
          assert.ok(n<199,'undo must actually wait for handoff');
          await new Promise(r=>setTimeout(r,10));
        }
      } finally { await db.query('commit'); await refused; }
    } catch(e) { await db.query('rollback');throw e; }
    assert.equal((await slot()).work_item_id,w);
    assert.equal((await slot()).title,'接手前');
    assert.equal(await record(inverse.requestId),undefined);
    console.log('PASS X1 G-2 handoff and undo serialized, stale confirmation has no receipt');
  } finally { await peer.end(); }
  await closeAccount(db,scope);
  for(const action of ['content','turns','runtime']) await rpc(db,'account_erasure_scrub_'+action,a);
  assert.equal(Number(await rpc(db,'account_erasure_body_remaining',a)),0);
  for(let i=0;i<12;i++) await db.query('select account_erasure_local_cleanup($1,true)',[a]);
  for(const table of ['growth_plan_changes','growth_tries','growth_requests','growth_plan_slots','opc_work_ui'])
    assert.equal((await db.query('select 1 from '+table+' where actor_id=$1',[a])).rowCount,0,table);
  assert.equal(Number(await rpc(db,'publish_monitor_erasure_remaining',a)),0);
  console.log('PASS X2 full account closure, both residual checks zero');
} finally { await env.close(); }
