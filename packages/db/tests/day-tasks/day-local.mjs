/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
import assert from 'node:assert/strict';
import {randomUUID as id} from 'node:crypto';
import {Client} from 'pg';
import {registerHooks} from 'node:module';
import {localDb,read} from '../runtime-view-perf/local-db.mjs';
import {brand} from '../platform-position/delivery.mjs';
import {replay} from '../platform-position/replay.mjs';
import {checkAccess} from '../open-grants/list.mjs';
import {rpc} from '../erasure-b2a/cases.mjs';

registerHooks({resolve:(name,ctx,next)=>next(name==='./platforms' && ctx.parentURL?.endsWith('/growth/dayTasks.ts') ? name+'.ts' : name,ctx)});
const {dayCommand,readDayList,dayReceipt}=await import('../../../api/src/shared/growth/dayTasks.ts');
const db=await localDb();
const c=db.client;
const q=(s,args=[])=>c.query(s,args);
const one=async(s,args)=>(await q(s,args)).rows[0];
const value=async(s,args)=>Object.values(await one(s,args))[0];
try {
  const sql=read('packages/db/migrations/0600_day_tasks.sql');
  await q(sql);
  await q(sql);
  await q(read('packages/db/migrations/0610_day_workspace.sql'));
  await q(replay(['open_workspace_grants'])); // the older files revoke these again
  await q(read('packages/db/tests/erasure-b2a/fixture.sql'));
  await q(read('packages/db/tests/content-erasure/fixture.sql')
    .replace("gen_random_uuid(),'{}',repeat('b'",`gen_random_uuid(),'{"files":[{"path":"report.md"}]}',repeat('b'`));
  const {actor:a,business:businessId,first,yt,draft}=await brand(c);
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
  const list=async(platform=null,history=null)=>readDayList(offset=>rpc(c,'growth_day_read',a,b,platform,history,offset));
  const workspace=async()=>{
    const pages=await rpc(c,'growth_day_pages',a,b,null,null,null);
    return readDayList(offset=>pages[offset/80]);
  };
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
  assert.deepEqual(initial.tasks.map(t=>t.auto),['P0','P0','P1','P2']);
  assert.deepEqual((await list('instagram')).selected,[2,0]);
  assert.deepEqual((await list('youtube')).selected,[3,0]);
  const single=initial.tasks.find(t=>t.slotId===changes[1].slotId);
  assert.equal(single.remaining,5);
  assert.equal(single.reason,'steps');
  await q('begin');
  await q("update growth_stages set time_zone='America/Los_Angeles' where id=$1",[stageId]);
  assert.equal((await list()).zone,'UTC');
  await sync();
  await sync(priority(single,'P2'));
  assert.equal((await list()).tasks.find(t=>t.taskKey===single.taskKey).manual,'P2');
  const next=await one("select day::text,tz from growth_day_scope($1,$2,(select max(day_end) from growth_day_tasks))",[a,b]);
  assert.equal(next.day,await date(1));
  assert.equal(next.tz,'America/Los_Angeles');
  await q('rollback');
  await q('begin');
  const add={action:'add',platform:'threads',account:'th'};
  await write('position_confirm',{change:add,previewHash:(await readPos(add)).previewHash});
  const account=await one("select * from opc_accounts where actor_id=$1 and business_id=$2 and platform='threads'",[a,b]);
  const legacy=await rpc(c,'opc_save_plan',a,draft,id(),0,first.versionId,JSON.stringify([{
    id:id(),title:'Old',brief:'x',day,platform:'threads',account:account.account_key,contentType:'image_text'}]));
  await rpc(c,'opc_handoff_b1',a,draft,id(),legacy.planId,JSON.stringify([{
    platform:'threads',account:account.account_key,expectedRevision:account.revision}]));
  await sync();
  assert.deepEqual((await list()).global,[4,0]);
  await q('rollback');
  assert.equal(initial.tasks[0].label,'Private topic');
  assert.equal(await value("select bool_or(to_jsonb(t)::text like '%Private topic%') from growth_day_tasks t"),false);
  assert.deepEqual(await sync(init),{day,op:'sync'});
  await sync();
  assert.deepEqual(await list(),initial);
  await q('begin');
  await q(`insert into growth_plan_slots(id,actor_id,business_id,stage_id,platforms,planned_on,title)
    select gen_random_uuid(),$1,$2,$3,array['youtube'],$4,repeat('题',200) from generate_series(1,196)`,[a,b,stageId,day]);
  await sync();
  const page=await rpc(c,'growth_day_read',a,b,null,null);
  assert.equal(page.nextOffset,80);
  assert.deepEqual(page.global,[200,0]);
  assert.equal((await list()).tasks.length,200);
  await sync(priority(page.tasks[0],'P2'));
  await assert.rejects(readDayList(offset=>offset?rpc(c,'growth_day_read',a,b,null,null,offset):page),/VERSION_CONFLICT/);
  await q('rollback');
  const start=async(i,platform)=>write('start_work',{platform,bindingId:goals.find(g=>g.platform===platform).bindingId,
    slotId:changes[i].slotId,expectedRevision:1,title:'New work'});
  await q('begin');
  const slotId=changes[0].slotId;
  await write('save_slots',{stageId,expectedPlanRevision:1,changes:[{op:'edit',slotId,
    slot:{...changes[0].slot,platforms:['youtube']}}]});
  await write('start_work',{platform:'youtube',bindingId:goals.find(g=>g.platform==='youtube').bindingId,
    slotId,expectedRevision:2,title:'Late work'});
  await q("update growth_day_tasks set local_day=local_day-1,day_start=day_start-interval '1 day',day_end=day_end-interval '1 day'");
  await q("update growth_plan_slots set taken_at=taken_at-interval '1 day' where id=$1",[slotId]);
  await sync();
  const past=await list('instagram',await date(-1));
  assert.deepEqual(past.global,[4,1]);
  assert.deepEqual(past.selected,[2,1]);
  await q('rollback');
  const {workItemId:w}=await start(0,'youtube');
  await sync();
  assert.deepEqual((await list()).global,[5,1]);
  for(const [d,n,level] of [[1,1,'P0'],[2,4,'P1'],[2,5,'P0'],[3,6,'P1'],[4,8,'P2'],[4,9,'P0'],[null,20,'P2']]){
    assert.equal(await value('select level from growth_day_priority($1,$2)',[d,n]),level);
  }
  for(const role of ['service_role','anon','authenticated']){
    assert.equal(await value("select has_table_privilege($1,'growth_day_tasks','select,insert,update,delete')",[role]),false);
  }
  await checkAccess(c,(await q("select proname from pg_proc where starts_with(proname,'growth_day_')")).rows.map(r=>r.proname));
  await q('begin read only');
  assert.equal((await list(null,await date(-1))).recorded,false);
  await q('commit');
  const find=async(node,ref)=>(await list()).tasks.find(t=>t.node===node && [t.publicationId,t.slotId,t.workId].includes(ref));
  const edit=priority(await find('final',w),'P2');
  const saved=dayReceipt.parse(await sync(dayCommand.parse(edit)));
  const receipt=req=>rpc(c,'growth_day_receipt',a,b,req);
  assert.deepEqual(await receipt(edit.requestId),saved);
  const check=request();
  const ack=await sync(check);
  const countSync=()=>value("select count(*)::int from growth_requests where actor_id=$1 and command='day_sync' and durable",[a]);
  const count=await countSync();
  assert.ok(count>0);
  await q("update growth_requests set created_at=now()-interval '40 days' where actor_id=$1 and command='day_sync'",[a]);
  await sync();
  assert.deepEqual(await receipt(check.requestId),ack);
  assert.deepEqual(await sync(check),ack);
  assert.equal(await countSync(),count+1);
  assert.deepEqual(await workspace(),await list());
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
    await q('begin');
    try {
      await rpc(c,'growth_position_lock',a,b);
      await second.query("set lock_timeout='250ms'");
      const blocked=request();
      await assert.rejects(sync(blocked,second),{code:'55P03'});
      assert.equal(await receipt(blocked.requestId),null);
    } finally {
      await q('rollback');
      await second.query('reset lock_timeout');
    }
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
  await q('begin');
  const solo=await start(2,'youtube');
  await sync();
  assert.equal((await find('final',solo.workItemId)).remaining,4);
  await q('rollback');
  const moveToYesterday=()=>q(`update growth_day_tasks set local_day=local_day-1,day_start=day_start-interval '1 day',
    day_end=day_end-interval '1 day',occurred_at=occurred_at-interval '1 day'`);
  const yesterdayFinal=(work,ver)=>value(`insert into opc_content_versions(actor_id,work_item_id,kind,version,status,body,request_id,created_at)
    values($1,$2,'script',$3,'final','private',gen_random_uuid(),now()-interval '1 day') returning id`,[a,work,ver]);
  const previous=await date(-1);
  for(const count of [1,2]){
    await q('begin');
    let latest;
    for(let v=1;v<=count;v++) latest=await yesterdayFinal(w,v);
    await moveToYesterday();
    await manuscript(count+1,'draft');
    await sync();
    const historical=await list(null,previous);
    assert.deepEqual(historical.tasks.filter(t=>t.workId===w && t.node==='final').map(t=>t.status),['done']);
    assert.equal(await value("select event_id from growth_day_tasks where work_id=$1 and node='final' and local_day=$2 and status='done'",
      [w,previous]),latest);
    assert.equal((await find('final',w)).status,'open');
    await sync();
    assert.deepEqual(await list(null,previous),historical);
    await q('rollback');
  }
  // The last visit already saw a newer draft. Its unfinished task must survive the next sync.
  await q('begin');
  await yesterdayFinal(w,1);
  await manuscript(2,'draft');
  await sync();
  await moveToYesterday();
  const openDraft=await list(null,previous);
  assert.ok(openDraft.tasks.some(t=>t.workId===w && t.node==='final' && t.status==='open'));
  await sync();
  assert.deepEqual(await list(null,previous),openDraft);
  await q('rollback');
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
  // A later take_slot changes the key prefix but must not replay a standalone work's evidence.
  await q('begin');
  const acct=await one('select * from opc_accounts where project_id=$1',[yt]);
  const revision=await value('select coalesce(max(version),0) from opc_plans where draft_id=$1',[draft]);
  const plan=await rpc(c,'opc_save_plan',a,draft,id(),revision,first.versionId,JSON.stringify([{
    id:id(),title:'Independent',brief:'x',day,platform:'youtube',account:acct.account_key,contentType:'video'}]));
  const [independent]=await rpc(c,'opc_handoff_b1',a,draft,id(),plan.planId,JSON.stringify([{
    platform:'youtube',account:acct.account_key,expectedRevision:acct.revision}]));
  const workItemId=independent.workItemId;
  const contentVersionId=await yesterdayFinal(workItemId,1);
  await q('savepoint before_publication');
  await write('take_slot',{slotId:changes[2].slotId,workItemId,expectedRevision:1});
  assert.equal(await value('select work_item_id from growth_plan_slots where id=$1',[changes[2].slotId]),workItemId);
  await q('rollback to before_publication');
  await write('record_publication',{source:'manual',workItemId,connectionId:connection,contentVersionId,
    publishedAt:await value("select (now()-interval '1 day')::text")});
  await moveToYesterday();
  await sync();
  const standalone=await list(null,previous);
  assert.deepEqual(standalone.tasks.filter(t=>t.workId===workItemId).map(t=>t.node).sort(),['final','publish']);
  // A publication now locks takeover. A legacy link created before the lock still has to deduplicate.
  await q('savepoint published_lock');
  await assert.rejects(write('take_slot',{slotId:changes[2].slotId,workItemId,expectedRevision:1}),/GROWTH_TARGET_PUBLISHED/);
  await q('rollback to published_lock');
  const linked=await q(`update growth_plan_slots set state='taken',work_item_id=$1,revision=revision+1
    where id=$2 and state='open' and revision=1`,[workItemId,changes[2].slotId]);
  assert.equal(linked.rowCount,1);
  await sync();
  await sync();
  assert.deepEqual(await list(null,previous),standalone);
  await q('rollback');
  console.log('day tasks: historical evidence survives redrafts, multiple finals and joining a plan');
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
  assert.equal(prep.remaining,3);
  // Keep yesterday's open tasks, then deliver evidence after the last read.
  await q('begin');
  const delayed=await makeJob();
  await q("update social_publish_jobs set state='scheduled',provider_post_id='delayed' where id=$1",[delayed.jobId]);
  await q("update social_publish_jobs set state='unknown' where id=$1",[delayed.jobId]);
  await q(`insert into social_posts(actor_id,connection_id,source,platform_post_id,provider_publish_id,posted_at)
    values($1,$2,'postforme','delayed','delayed',date_trunc('day',now() at time zone 'UTC') at time zone 'UTC'-interval '12 hours')`,[a,connection]);
  await q(`update growth_day_tasks set local_day=local_day-1,day_start=day_start-interval '1 day',day_end=day_end-interval '1 day',
    occurred_at=occurred_at-interval '1 day'`);
  await q("update social_publish_jobs set schedule_confirmed_at=now()-interval '1 day' where id=$1",[delayed.jobId]);
  await sync();
  const yesterday=await list(null,previous);
  assert.equal(yesterday.tasks.filter(t=>t.publicationId===delayed.pub && t.status==='done').length,2);
  assert.ok(!yesterday.tasks.some(t=>t.taskKey===prep.taskKey));
  await q("update social_posts set posted_at=posted_at-interval '17 seconds' where provider_publish_id='delayed'");
  await manuscript(2,'draft');
  await q("update growth_plan_slots set state='skipped' where id=$1",[changes[1].slotId]);
  await q("update growth_plan_slots set platforms=array['youtube','instagram'] where id=$1",[changes[2].slotId]);
  await sync();
  const corrected=await list(null,previous);
  assert.deepEqual(corrected.global,yesterday.global);
  const time=x=>Date.parse(x.tasks.find(t=>t.publicationId===delayed.pub && t.node==='publish').occurredAt);
  assert.equal(time(yesterday)-time(corrected),17000);
  assert.equal((await list(null,await date(-2))).recorded,false);
  await q('rollback');
  const {jobId,pub}=await makeJob();
  await q("update social_publish_jobs set state='scheduled',provider_post_id='day_post' where id=$1",[jobId]);
  await sync();
  assert.equal((await find('schedule',pub)).status,'done');
  assert.equal(await value('select status from growth_day_tasks where task_key=$1',[prep.taskKey]),'replaced');
  assert.equal((await find('publish',pub)).remaining,2);
  await q('begin');
  await q("update social_publish_jobs set state='completed',results=$2 where id=$1",[jobId,JSON.stringify({[connection]:{status:'published'}})]);
  await sync();
  assert.equal((await find('publish',pub)).status,'time_pending');
  assert.equal((await find('publish',pub)).dueOn,null);
  assert.equal((await find('publish',pub)).auto,'P2');
  assert.equal((await find('review',pub)).remaining,1);
  await q('rollback');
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
  await q('begin');
  const info=await readPos({action:'read'});
  const {step,field,schema}=info.fields[1];
  const renew={action:'brand',sourceId:info.brandId,include:[],reviewed:true,overrides:{fields:[{step,field,schema,value:'New direction'}]}};
  await write('position_confirm',{change:renew,previewHash:(await readPos(renew)).previewHash});
  await sync();
  assert.equal((await find('publish',pub)).status,'failed');
  await q('rollback');
  const unknown=await makeJob();
  await q("update social_publish_jobs set state='unknown',provider_post_id='late_post' where id=$1",[unknown.jobId]);
  await sync();
  assert.equal((await find('publish',unknown.pub)).status,'unknown');
  assert.equal(await find('publish',pub),undefined);
  assert.equal(await value("select status from growth_day_tasks where publication_id=$1 and node='publish'",[pub]),'replaced');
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
  await q('begin');
  const prior=priority(review,'P0');
  await sync(prior);
  await rpc(c,'publish_monitor_disconnect',a,connection);
  assert.equal(await find('review',published),undefined);
  await sync();
  assert.equal(await find('publish',published),undefined);
  assert.deepEqual(await workspace(),await list());
  assert.equal((await rpc(c,'growth_work_summary',a,b,null,false)).businessId,b);
  assert.ok((await list()).global[0]>0);
  assert.equal(await value('select deleted from growth_requests where request_id=$1',[prior.requestId]),true);
  await assert.rejects(receipt(prior.requestId),/NOT_FOUND/);
  await q('rollback');
  assert.equal((await find('publish',published)).status,'done');
  assert.equal(await find('publish',pub),undefined); // edited manuscript supersedes the failed attempt
  await write('record_publication',{...manual,publishedAt:await value('select clock_timestamp()::text'),contentVersionId:body});
  await sync();
  assert.equal(await find('publish',pub),undefined);
  await write('decide_review',{expectedPublicationRevision:1,publicationId:published,decision:'rejected',variable:'title',change:'调整标题',metric:'views',basis:{watchedVideo:false}});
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
  assert.equal(await find('final',w),undefined);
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
