/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
import assert from 'node:assert/strict';
import {randomUUID as id} from 'node:crypto';
import {Client} from 'pg';
import {registerHooks} from 'node:module';
import {localDb,read} from '../runtime-view-perf/local-db.mjs';
import {brand} from '../platform-position/delivery.mjs';
import {rpc} from '../erasure-b2a/cases.mjs';

registerHooks({resolve:(name,ctx,next)=>next(name==='./platforms' && ctx.parentURL?.endsWith('/growth/dayTasks.ts') ? name+'.ts' : name,ctx)});
const {dayCommand,dayList,dayReceipt}=await import('../../../api/src/shared/growth/dayTasks.ts');
const db=await localDb();
const c=db.client;
const q=(s,args=[])=>c.query(s,args);
const one=async(s,args)=>(await q(s,args)).rows[0];
const value=async(s,args)=>Object.values(await one(s,args))[0];
try {
  const sql=['BEGIN;',...['9999_day_tasks','facts','commands'].map(f=>read('packages/db/tests/day-tasks/'+f+'.sql')),'COMMIT;'].join('\n');
  await q(sql);
  await q(sql);
  await q(read('packages/db/tests/erasure-b2a/fixture.sql'));
  await q(read('packages/db/tests/content-erasure/fixture.sql')
    .replace("gen_random_uuid(),'{}',repeat('b'",`gen_random_uuid(),'{"files":[{"path":"report.md"}]}',repeat('b'`));
  const {actor:a,business:businessId,first,yt}=await brand(c);
  const b=businessId;
  await q("update profiles set membership_level='gold' where id=$1",[a]);
  await q("select set_config('request.jwt.claim.sub',$1,false)",[a]);
  const call=(name,p,conn=c)=>rpc(conn,'growth_'+name,a,p);
  const change={action:'enable'};
  const readPos=change=>call('position_preview',{businessId,change});
  await call('position_confirm',{businessId,change,requestId:id(),previewHash:(await readPos(change)).previewHash});
  const {accounts}=await readPos({action:'read'});
  const date=n=>value("select ((now() at time zone 'UTC')::date+$1::int)::text",[n]);
  const day=await date(0);
  const stage={number:1,startsOn:day,timeZone:'UTC',expectedRevision:0};
  const goals=accounts.map(({platform,bindingId})=>({platform,bindingId,weeks:[100,200,300,400],
    positioningVersionId:first.versionId,expectedVersion:0,source:'user'}));
  const {stageId}=await call('accept_goals',{requestId:id(),businessId,stage,goals});
  const write=(name,p)=>call(name,{businessId,requestId:id(),...p});
  const changes=[];
  for(const n of [1,2,3,4]) changes.push({op:'add',slotId:id(),slot:{
    plannedOn:await date(n),platforms:n===1?['instagram','youtube']:[n===2?'instagram':'youtube'],title:'Private topic',direction:null}});
  await write('save_slots',{stageId,expectedPlanRevision:0,changes});
  const list=async(platform=null,history=null)=>dayList.parse(await rpc(c,'growth_day_read',a,b,platform,history));
  const request=(op='sync')=>({businessId,day,zone:'UTC',op,requestId:id()});
  const sync=(p=request(),conn=c)=>call('day_apply',p,conn);
  const priority=(t,level)=>({...request('priority'),taskKey:t.taskKey,revision:t.revision,level});
  const setting=enabled=>q("insert into system_settings(key,value) values('workspace_v3',$1) on conflict(key) do update set value=excluded.value",
    [JSON.stringify({version:1,enabled,userIds:[a]})]);
  await setting(true);
  assert.equal((await list()).recorded,false);
  const init=request();
  await q('begin');
  const early=await write('start_work',{platform:'instagram',bindingId:goals.find(g=>g.platform==='instagram').bindingId,
    slotId:changes[1].slotId,expectedRevision:1,title:'Early'});
  await sync();
  assert.deepEqual((await list()).global,[5,1]);
  assert.equal((await list()).tasks.find(t=>t.workId===early.workItemId && t.node==='start').status,'done');
  await q('rollback');
  await sync(init);
  const initial=await list();
  assert.deepEqual(initial.global,[4,0]);
  assert.deepEqual(initial.tasks.map(t=>t.auto),['P0','P1','P1','P2']);
  assert.deepEqual((await list('instagram')).selected,[2,0]);
  assert.deepEqual((await list('youtube')).selected,[3,0]);
  assert.equal(initial.tasks[0].label,'Private topic');
  assert.equal(await value("select bool_or(to_jsonb(t)::text like '%Private topic%') from growth_day_tasks t"),false);
  assert.deepEqual(await sync(init),{day,op:'sync'});
  await sync();
  assert.deepEqual(await list(),initial);
  const start=async(i,platform)=>write('start_work',{platform,bindingId:goals.find(g=>g.platform===platform).bindingId,
    slotId:changes[i].slotId,expectedRevision:1,title:'New work'});
  const {workItemId:w}=await start(0,'youtube');
  await sync();
  assert.deepEqual((await list()).global,[5,1]);
  for(const [d,n,level] of [[1,1,'P0'],[2,4,'P1'],[2,5,'P0'],[3,6,'P1'],[4,8,'P2'],[4,9,'P0'],[null,20,'P2']]){
    assert.equal(await value('select level from growth_day_priority($1,$2)',[d,n]),level);
  }
  for(const role of ['service_role','anon','authenticated']){
    assert.equal(await value("select has_table_privilege($1,'growth_day_tasks','select,insert,update,delete')",[role]),false);
    assert.equal(await value("select bool_or(has_function_privilege($1,oid,'execute')) from pg_proc where starts_with(proname,'growth_day_')",[role]),false);
  }
  await q('begin read only');
  assert.equal((await list(null,await date(-1))).recorded,false);
  await q('commit');
  const find=async(node,ref)=>(await list()).tasks.find(t=>t.node===node && [t.publicationId,t.slotId,t.workId].includes(ref));
  const edit=priority(await find('final',w),'P2');
  const saved=dayReceipt.parse(await sync(dayCommand.parse(edit)));
  const receipt=req=>rpc(c,'growth_day_receipt',a,b,req);
  assert.deepEqual(await receipt(edit.requestId),saved);
  assert.equal(await receipt(id()),null);
  assert.equal((await find('final',w)).manual,'P2');
  assert.equal((await find('final',w)).reason,'imminent');
  await q("update growth_requests set created_at=now()-interval '40 days' where request_id=$1",[edit.requestId]);
  await sync();
  assert.deepEqual(await sync(edit),saved);
  await assert.rejects(sync({...edit,level:null}),/REQUEST_REUSED/);
  await assert.rejects(sync({...edit,requestId:id()}),/VERSION_CONFLICT/);
  await assert.rejects(sync({...request(),actorId:id()}),/INPUT_INVALID/);
  await assert.rejects(sync({...request(),day:await date(-1)}),/VERSION_CONFLICT/);
  await assert.rejects(sync({...request(),businessId:id()}),/NOT_FOUND/);
  await assert.rejects(rpc(c,'growth_day_read',id(),b,null,null),/OFF|NOT_FOUND/);
  await setting(false);
  await assert.rejects(sync(edit),/OFF/);
  await assert.rejects(list(),/OFF/);
  await setting(true);
  await q("update profiles set membership_level='free' where id=$1",[a]);
  await assert.rejects(sync(edit),/MEMBERSHIP_REQUIRED/);
  await assert.rejects(sync(),/MEMBERSHIP_REQUIRED/);
  assert.deepEqual((await list()).global,[5,1]);
  await q("update profiles set membership_level='gold' where id=$1",[a]);
  assert.equal(c.host,"127.0.0.1");
  const second=new Client({host:c.host,port:c.port,user:c.user,database:c.database});
  await second.connect();
  await second.query("select set_config('request.jwt.claim.sub',$1,false)",[a]);
  try {
    await second.query("set statement_timeout='8s'");
    const item=await find('final',w);
    const race=await Promise.allSettled([sync(priority(item,'P1')),sync(priority(item,'P0'),second)]);
    assert.equal(race.filter(r=>r.status==='fulfilled').length,1);
    assert.match(race.find(r=>r.status==='rejected').reason.message,/VERSION_CONFLICT/);
  } finally {await second.end();}
  await sync(priority(await find('final',w),null));
  assert.equal((await find('final',w)).manual,null);
  console.log('day tasks: shared denominators, access, durable replay and concurrent priority edits passed');

  // The next day inherits an unfinished override. No past day is ever inserted by a client.
  await q('begin');
  await sync(priority(await find('final',w),'P2'));
  await q(`update growth_day_tasks set local_day=local_day-1,day_start=day_start-interval '1 day',day_end=day_end-interval '1 day'
    where status<>'done'`);
  await sync();
  assert.equal((await find('final',w)).manual,'P2');
  await q('rollback');
  await q('alter table growth_plan_slots add column if not exists reminder_enabled boolean default true');
  await q('alter table opc_work_ui add column if not exists reminder_on date,add column if not exists reminder_revision bigint default 1');
  await q('update growth_plan_slots set reminder_enabled=false,revision=revision+1 where id=$1',[changes[1].slotId]);
  await sync();
  await q('begin');
  await q("update growth_plan_slots set work_item_id=null,state='removed' where work_item_id=$1",[w]);
  await q("insert into opc_work_ui(actor_id,work_item_id,reminder_on) values($1,$2,$3) on conflict(actor_id,work_item_id) do update set reminder_on=$3",
    [a,w,await date(3)]);
  await sync();
  const direct=await find('final',w);
  assert.equal(direct.stageId,null);
  assert.deepEqual(direct.platforms,['youtube']);
  assert.equal(direct.dueOn,await date(3));
  assert.equal(direct.manual,null);
  await q('rollback');
  const disabled=await find('start',changes[1].slotId);
  assert.equal(disabled.reason,'no_date');
  assert.equal(disabled.auto,'P2');
  await q('begin');
  await q("update growth_plan_slots set state='skipped',revision=revision+1 where id=$1",[changes[1].slotId]);
  await sync();
  assert.equal((await list()).global[0],4);
  assert.equal(await value('select status from growth_day_tasks where slot_id=$1',[changes[1].slotId]),'withdrawn');
  await q('rollback');
  const ledger=()=>value(`select jsonb_build_array((select credits from profiles where id=$1),
    (select count(*) from billing_history where user_id=$1),(select count(*) from credit_transactions where user_id=$1),
    (select count(*) from social_publish_jobs where actor_id=$1),(select count(*) from social_posts where actor_id=$1),
    (select count(*) from social_connections where actor_id=$1))`,[a]);
  const manuscript=async(version,status='final')=>value(`insert into opc_content_versions(actor_id,work_item_id,kind,version,status,body,request_id)
    values($1,$2,'script',$3,$4,'private manuscript',gen_random_uuid()) returning id`,[a,w,version,status]);
  const body=await manuscript(1);
  const copy=await write('save_copy',{workItemId:w,expectedVersion:0,title:'Private copy'});
  await setting(false);
  await assert.rejects(sync(),/OFF/);
  await setting(true);
  const {publicationId:sim}=await write('simulate_publication',{workItemId:w,slotId:changes[0].slotId,
    platform:'instagram',contentVersionId:body,copyVersionId:copy.id});
  await sync();
  assert.deepEqual((await list()).global,[5,2]);
  assert.deepEqual((await list()).simulated,[2,1]);
  assert.equal((await find('review',sim)).status,'await_review');
  const connection=await value(`insert into social_connections(actor_id,business_id,account_project_id,role,source,platform,
    provider_account_id,status,consent_read,consent_publish,provider_can_publish)
    values($1,$2,$3,'own','postforme','youtube','test_day','connected',true,true,true) returning id`,[a,b,yt]);
  const makeJob=async()=>{
    const jobId=await value(`insert into social_publish_jobs(actor_id,business_id,idempotency_key,request_fingerprint,work_item_id,targets,
      state,scheduled_at) values($1,$2,$3,repeat('a',64),$4,$5,'dispatching',now()+interval '4 days') returning id`,
    [a,b,id(),w,JSON.stringify([{platform:'youtube',connectionId:connection,providerAccountId:'test_day'}])]);
    const {publications}=await write('record_publication',{source:'job',jobId,contentVersionId:body});
    return {jobId,pub:publications[0].id};
  };
  await sync();
  const prep=await find('schedule',w);
  assert.equal(prep.status,'open');
  const {jobId,pub}=await makeJob();
  await q("update social_publish_jobs set state='scheduled',provider_post_id='day_post' where id=$1",[jobId]);
  await sync();
  assert.equal((await find('schedule',pub)).status,'done');
  assert.equal(await value('select status from growth_day_tasks where task_key=$1',[prep.taskKey]),'replaced');
  const secondBody=await manuscript(2);
  await sync();
  const paused=await find('publish',pub);
  assert.equal(paused.status,'paused');
  assert.equal(paused.dueOn,await date(4));
  assert.equal((await list()).tasks[0].taskKey,paused.taskKey);
  await q("update social_publish_jobs set state='failed' where id=$1",[jobId]);
  await sync();
  await sync(priority(await find('publish',pub),'P2'));
  assert.equal((await list()).tasks[0].status,'failed');
  const unknown=await makeJob();
  await q("update social_publish_jobs set state='unknown',provider_post_id='late_post' where id=$1",[unknown.jobId]);
  await sync();
  assert.equal((await find('publish',unknown.pub)).status,'unknown');
  await q('begin');
  await q(`update growth_day_tasks set local_day=local_day-1,day_start=day_start-interval '1 day',day_end=day_end-interval '1 day'
    where publication_id=$1`,[unknown.pub]);
  await q(`insert into social_posts(actor_id,connection_id,source,platform_post_id,provider_publish_id,posted_at)
    values($1,$2,'postforme','post_day','late_post',now()-interval '1 day')`,[a,connection]);
  await sync();
  assert.equal(await find('publish',unknown.pub),undefined);
  const history=await list(null,await date(-1));
  assert.deepEqual(history.global,[1,1]);
  await sync();
  assert.deepEqual(await list(null,await date(-1)),history);
  await q('rollback');
  await q("update social_publish_jobs set state='released' where id=$1",[unknown.jobId]);
  await sync();
  assert.equal(await find('publish',unknown.pub),undefined);
  const manual={source:'manual',workItemId:w,connectionId:connection,publishedAt:await value('select now()::text'),contentVersionId:secondBody};
  const published=(await write('record_publication',manual)).publications[0].id;
  assert.equal((await write('record_publication',manual)).publications[0].id,published);
  await sync();
  const review=await find('review',published);
  assert.equal(review.status,'await_review');
  assert.equal((await find('publish',published)).status,'done');
  await write('decide_review',{publicationId:published,decision:'rejected',variable:'title',change:'调整标题',metric:'views',basis:{}});
  const before=await ledger();
  await sync();
  assert.equal((await find('review',published)).status,'done');
  await sync();
  assert.deepEqual(await ledger(),before);
  console.log('day tasks: deadlines, paused/failed, true/late receipts, simulated and saved reviews passed');
  await q('begin');
  await q('update growth_strategy_bindings set current=false where account_project_id=$1',[yt]);
  assert.equal(await find('final',w),undefined);
  await assert.rejects(sync(edit),/NOT_FOUND/);
  await q('rollback');
  await rpc(c,'opc_work_ui_change',a,id(),w,1,'delete',null);
  await rpc(c,'growth_day_erase',a,b,[w]);
  await sync();
  await assert.rejects(receipt(edit.requestId),/NOT_FOUND/);
  await assert.rejects(sync(edit),/NOT_FOUND/);
  assert.equal(await value('select deleted from growth_requests where request_id=$1',[edit.requestId]),true);
  assert.equal(await value('select count(*)::int from growth_day_tasks where work_id=$1',[w]),0);
  assert.ok((await list()).global[0]>0);
  await rpc(c,'growth_day_erase',a,b,null);
  assert.equal(await value('select count(*)::int from growth_day_tasks where actor_id=$1',[a]),0);
  assert.equal(await value("select count(*)::int from growth_requests where actor_id=$1 and command like 'day_%'",[a]),0);
  console.log('day tasks: permission revocation, isolated cleanup and receipt redaction passed');
} finally { await db.close(); }
