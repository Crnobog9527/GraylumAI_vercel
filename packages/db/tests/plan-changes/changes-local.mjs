/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
import assert from 'node:assert/strict';
import {randomUUID as id} from 'node:crypto';
import {registerHooks} from 'node:module';
import {Client} from 'pg';
import {reviewChain} from './review-advice.mjs';
import {replay,reviewGuards} from '../platform-position/replay.mjs';
import {checkAccess} from '../open-grants/list.mjs';
import {localDb,read} from '../runtime-view-perf/local-db.mjs';
import {erase} from '../content-erasure/cases.mjs';
import {brand} from '../platform-position/delivery.mjs';
import {rpc} from '../erasure-b2a/cases.mjs';

registerHooks({resolve:(spec,context,next)=>next(/\/shared\/growth\//.test(context.parentURL??'') && /^\.\/\w+$/.test(spec) ? spec+'.ts' : spec,context)});
const {planDirect,planIntent,planCalendar,planReview,planConfirmation,planReceipt}=await import('../../../api/src/shared/growth/planChanges.ts');
const db=await localDb();
const c=db.client;
const query=(sql,args=[])=>c.query(sql,args);
const scalar=async(sql,args=[])=>Object.values((await query(sql,args)).rows[0])[0];
const day=n=>scalar("select ((now() at time zone 'UTC')::date+$1::int)::text",[n]);
try {
  const sql=read('packages/db/migrations/0599_plan_changes.sql')+'\n'+reviewGuards()+'\n'+replay(['open_workspace_grants','growth_review_advice']);
  const catalog=()=>scalar(`select jsonb_object_agg(p.oid::regprocedure::text,pg_get_functiondef(p.oid))
    from pg_proc p where p.pronamespace='public'::regnamespace and starts_with(p.proname,'growth_')`);
  await query(sql);
  const installed=await catalog();
  await query(sql);
  assert.deepEqual(await catalog(),installed);
  await query(read('packages/db/tests/erasure-b2a/fixture.sql'));
  await query(read('packages/db/tests/content-erasure/fixture.sql')
    .replace("gen_random_uuid(),'{}',repeat('b'",`gen_random_uuid(),'{"files":[{"path":"report.md"}]}',repeat('b'`));
  const {actor:a,business:businessId,first}=await brand(c);
  await query("update profiles set membership_level='gold' where id=$1",[a]);
  await query("select set_config('request.jwt.claim.sub',$1,false)",[a]);
  const call=(name,p,conn=c)=>rpc(conn,'growth_'+name,a,p);
  const change={action:'enable'};
  const readPos=change=>call('position_preview',{businessId,change});
  await call('position_confirm',{businessId,change,requestId:id(),previewHash:(await readPos(change)).previewHash});
  const {accounts}=await readPos({action:'read'});
  const start=await day(0);
  const stage={number:1,startsOn:start,timeZone:'UTC',expectedRevision:0};
  const goals=accounts.map(({platform,bindingId})=>({platform,bindingId,weeks:[100,200,300,400],
    positioningVersionId:first.versionId,expectedVersion:0,source:'user'}));
  const {stageId}=await call('accept_goals',{requestId:id(),businessId,stage,goals});
  const plan=(changes,planRevision,revision=1)=>({businessId,stageId,revision,planRevision,changes});
  const balances=()=>scalar(`select jsonb_build_array((select credits from profiles where id=$1),
    (select count(*) from billing_history where user_id=$1),(select count(*) from credit_transactions where user_id=$1),
    (select count(*) from social_publish_jobs where actor_id=$1),(select count(*) from social_posts where actor_id=$1),
    (select count(*) from social_connections where actor_id=$1))`,[a]);
  const baseline=await balances();
  const preview=p=>call('plan_preview',p);
  const prepare=async p=>{
    const v=planReview.parse(await call('plan_review',planIntent.parse(p)));
    const trialIds=v.trials.map(t=>t.id);
    const raw=await preview(p);
    assert.equal(v.previewHash,raw.previewHash);
    assert.deepEqual(trialIds,raw.trialIds);
    assert.deepEqual(v.changes.map(x=>x.slotId).sort(),Object.keys(raw.targets).sort());
    assert.deepEqual(v.goals,raw.goals.map(({platform,weeks})=>({platform,weeks})));
    assert.equal(v.undoOf,p.undoOf??null);
    return planConfirmation.parse({...p,requestId:id(),previewHash:v.previewHash,trialIds});
  };
  const submit=(p,conn)=>call('plan_confirm',p,conn);
  const save=async p=>submit(await prepare(p));
  const undo=({changeId})=>({businessId,undoOf:changeId});
  const slotId=id(),other=id(),title='题'.repeat(187);
  const fields={title,direction:'方向',plannedOn:await day(2),platforms:['instagram','youtube'],reminderEnabled:true};
  const add=(slotId,slot=fields)=>({slotId,slot,op:'add',revision:0});
  const edit=(slotId,slot,revision)=>({slotId,slot,op:'edit',revision});
  const row=async slot=>scalar("select to_jsonb(s) from growth_plan_slots s where id=$1",[slot]);
  const readStage=()=>scalar('select to_jsonb(s) from growth_stages s where id=$1',[stageId]);
  const next=await day(4);
  const initial=plan([add(slotId),add(other,{...fields,plannedOn:next})],0);
  await query('begin read only');
  const request=await prepare(initial);
  await query('commit');
  assert.equal((await readStage()).plan_revision,0);
  const saved=planReceipt.parse(await submit(request));
  assert.equal(planIntent.safeParse({...initial,actorId:a}).success,false);
  assert.equal(planIntent.safeParse({...initial,changes:[add(other),add(other)]}).success,false);
  assert.equal(planConfirmation.safeParse({...request,trialIds:[other,other]}).success,false);
  assert.deepEqual(await submit(request),saved);
  const lookup=()=>rpc(c,'growth_plan_receipt',a,businessId,request.requestId);
  assert.deepEqual(await lookup(),saved);
  assert.equal(await rpc(c,'growth_plan_receipt',a,businessId,id()),null);
  await assert.rejects(rpc(c,'growth_plan_receipt',a,id(),request.requestId),/NOT_FOUND/);
  const swap=await save(plan([edit(slotId,{...fields,plannedOn:next,reminderEnabled:false},1),edit(other,fields,1)],1));
  assert.equal((await row(slotId)).reminder_enabled,false);
  const calendar=async()=>planCalendar.parse(await rpc(c,'growth_plan_calendar',a,businessId,stageId));
  const month=await calendar();
  assert.equal(month.lastChange,swap.changeId);
  assert.equal(month.days.length,28);
  assert.equal(month.days.filter(day=>day.weekend).length,8);
  assert.equal(month.days[4].commitments,1);
  assert.equal(month.days[4].reminders,0);
  assert.equal(month.days[0].commitments,0);
  assert.equal(month.slots.find(s=>s.slotId===slotId).reminderEnabled,false);
  assert.ok(!(await rpc(c,'growth_summary',a,businessId,null,true)).slots.some(s=>s.id===slotId));
  await save(undo(swap));
  assert.equal((await row(slotId)).planned_on,fields.plannedOn);
  assert.equal((await row(slotId)).title,title);
  assert.equal((await row(other)).planned_on,next);
  assert.equal((await row(slotId)).revision,3);
  await assert.rejects(preview(undo(swap)),/ALREADY_UNDONE/);
  console.log('PASS F41 preview, replay, date swap, reminder, 187 characters, one undo');

  const advance=async (changes,goals=[])=>{
    const s=await readStage();
    return {...plan(changes,s.plan_revision,s.revision),goals};
  };
  const oldSave=async changes=>call('save_slots',{businessId,stageId,expectedPlanRevision:(await readStage()).plan_revision,
    requestId:id(),changes});
  const slotRev=async slot=>(await row(slot)).revision;
  const skip=async slot=>({op:'skip',slotId:slot,revision:await slotRev(slot)});
  const joint=await advance([await skip(other)],[{platform:'youtube',version:1,total:2000}]);
  const beforeJoint=await readStage();
  const version=()=>scalar("select max(version) from growth_goals where stage_id=$1 and platform='youtube'",[stageId]);
  const jointRequest=await prepare(joint);
  await query(`create function abort_plan_test() returns trigger language plpgsql as $$
    begin raise exception 'injected failure'; end $$;
    create trigger abort_plan after update on growth_plan_slots for each row execute function abort_plan_test()`);
  await assert.rejects(submit(jointRequest),/injected failure/);
  await query('drop trigger abort_plan on growth_plan_slots');
  assert.deepEqual(await readStage(),beforeJoint);
  assert.equal(await version(),1);
  assert.equal((await row(other)).state,'open');
  const jointResult=await submit(jointRequest);
  assert.equal(await version(),2);
  const weeks=()=>scalar("select weeks from growth_goals where stage_id=$1 and platform='youtube' order by version desc limit 1",[stageId]);
  assert.deepEqual(await weeks(),[200,400,600,800]);
  const reversal=await prepare(undo(jointResult));
  for(const perturb of [
    async()=>query("update growth_stages set starts_on=starts_on-7 where id=$1",[stageId]),
    async()=>query("update growth_strategy_bindings set current=false where business_id=$1 and platform='youtube'",[businessId]),
    async()=>call('accept_goals',{businessId,requestId:id(),stage:{...stage,expectedRevision:2},
      goals:[{...goals.find(g=>g.platform==='instagram'),expectedVersion:1,weeks:[200,300,400,500]}]}),
  ]){
    await query('begin');
    try {
      await perturb();
      await assert.rejects(submit(reversal),/VERSION_CONFLICT|POSITIONING_REQUIRED/);
    } finally { await query('rollback'); }
    assert.equal(await version(),2);
    assert.equal((await row(other)).state,'skipped');
  }
  assert.deepEqual(await rpc(c,'growth_plan_weeks',[1000,1500,3000,4000],9000,3),[1000,1500,2790,3710]);
  await assert.rejects(rpc(c,'growth_plan_weeks',[1000,1500,3000,4000],2400,3),/PAST_WEEK_CHANGED/);
  assert.equal(c.host,'127.0.0.1');
  const peer=new Client({host:c.host,port:c.port,user:c.user,database:c.database});
  await peer.connect();
  try {
    await peer.query("select set_config('request.jwt.claim.sub',$1,false)",[a]);
    await peer.query("set statement_timeout='8s'");
    await query("set statement_timeout='8s'");
    const race=await Promise.allSettled([submit(reversal),submit({...reversal,requestId:id()},peer)]);
    assert.equal(race.filter(r=>r.status==='fulfilled').length,1,JSON.stringify(race));
    assert.match(race.find(r=>r.status==='rejected').reason.message,/ALREADY_UNDONE|VERSION_CONFLICT/);
  } finally { await peer.end(); }
  assert.equal(await version(),3);
  assert.deepEqual(await weeks(),[100,200,300,400]);
  assert.equal((await row(other)).state,'open');
  console.log('PASS F43 injected rollback, two simultaneous undo requests, append-only goal recovery');

  const makeWork=async ()=>{
    const slot=id();
    await oldSave([{op:'add',slotId:slot,slot:{plannedOn:next,title:'原题',direction:null,platforms:['youtube']}}]);
    const {workItemId}=await call('start_work',{businessId,requestId:id(),platform:'youtube',title:'来源作品',slotId:slot,
      expectedRevision:1,bindingId:goals.find(g=>g.platform==='youtube').bindingId});
    return {slot,workItemId};
  };
  const detach=slot=>query("update growth_plan_slots set state='removed',work_item_id=null,revision=revision+1 where id=$1",[slot]);
  // Isolate each scenario while exercising the same preview and commit paths.
  const scenario=async fn=>{
    await query('begin');
    try { await fn(); } finally { await query('rollback'); }
  };
  await scenario(async()=>{
    const late=await day(-1);
    const [postpone,rename,skipped]=[id(),id(),id()];
    await save(await advance([add(postpone),add(rename),add(skipped)]));
    await query("update growth_stages set starts_on=starts_on-10 where id=$1",[stageId]);
    await query("update growth_plan_slots set planned_on=$2 where id=any($1)",[[postpone,rename,skipped],late]);
    const batch=await save(await advance([
      edit(postpone,{...fields,plannedOn:await day(3)},1),
      edit(rename,{...fields,plannedOn:late,title:'改题'},1),
      await skip(skipped),edit(other,fields,await slotRev(other)),
    ]));
    await save(undo(batch));
    for(const k of [postpone,rename,skipped]){
      const restored=await row(k);
      assert.equal(restored.planned_on,late);
      assert.equal(restored.title,title);
      assert.equal(restored.state,'open');
    }
    assert.equal((await row(other)).planned_on,next);
    const direct=await makeWork();
    await detach(direct.slot);
    await save({businessId,workId:direct.workItemId,revision:1,reminderOn:next});
    await query("update opc_work_ui set reminder_on=$2 where work_item_id=$1",[direct.workItemId,late]);
    const clear=await save({businessId,workId:direct.workItemId,revision:2,reminderOn:null});
    await save(undo(clear));
    assert.equal(await scalar('select reminder_on::text from opc_work_ui where work_item_id=$1',[direct.workItemId]),late);
    await assert.rejects(preview(await advance([add(id(),{...fields,plannedOn:late})])),/GROWTH_INPUT_INVALID/);
  });
  console.log('PASS F41 overdue mixed batch and expired direct reminder can be restored');

  await scenario(async()=>{
    const subject=id(),mate=id(),secret='被删作品的原题';
    const cmd=await prepare(await advance([add(subject,{...fields,title:secret}),add(mate)]));
    await submit(cmd);
    const changed=await save(await advance([edit(subject,{...fields,title:'开作前新题'},1)]));
    await save(undo(changed));
    const {workItemId}=await call('start_work',{businessId,requestId:id(),platform:'youtube',title:secret,
      slotId:subject,expectedRevision:await slotRev(subject),bindingId:goals.find(g=>g.platform==='youtube').bindingId});
    await erase(c,{actor:a},'artifact',workItemId);
    assert.equal((await row(subject)).title,null);
    assert.equal((await row(mate)).title,title);
    assert.equal(await scalar(`select count(*)::int from growth_plan_changes where actor_id=$1 and
      ($2=any(slots) or position($3 in before_state::text||after_state::text)>0)`,[a,subject,secret]),0);
    assert.equal(await scalar('select deleted from growth_requests where actor_id=$1 and request_id=$2',[a,cmd.requestId]),true);
    assert.deepEqual(await lookup(),saved);
    await assert.rejects(rpc(c,'growth_plan_receipt',a,businessId,cmd.requestId),/GROWTH_NOT_FOUND/);
  });
  console.log('PASS X2 real work deletion scrubs pre-handoff changes, inverse and receipt while retaining sibling');

  await scenario(async()=>{
    const planned=await makeWork(),direct=await makeWork();
    await detach(direct.slot);
    const remind=(revision,reminderOn)=>({businessId,workId:direct.workItemId,revision,reminderOn});
    const original=await save(remind(1,next));
    const {step,field,schema}=(await readPos({action:'read'})).fields[0];
    const change={action:'brand',sourceId:first.versionId,include:[],reviewed:true,
      overrides:{fields:[{step,field,schema,value:'定位更新'}]}};
    await call('position_confirm',{businessId,change,requestId:id(),previewHash:(await readPos(change)).previewHash});
    const updated=await readPos({action:'read'});
    assert.notEqual(updated.brandId,first.versionId);
    const taken=async (plannedOn,reminderEnabled)=>advance([edit(planned.slot,
      {plannedOn,reminderEnabled,title:'来源作品',direction:null,platforms:['youtube']},await slotRev(planned.slot))]);
    // A reminder is not a new goal. No reconfirmation needed, even before goal migration.
    await save(await taken(next,false));
    assert.equal((await row(planned.slot)).reminder_enabled,false);
    const goalVersions=await scalar("select jsonb_object_agg(platform,version) from (select platform,max(version) version from growth_goals where stage_id=$1 group by platform) g",[stageId]);
    const latestGoals=updated.accounts.map(({platform,bindingId})=>({platform,bindingId,weeks:[100,200,300,400],
      positioningVersionId:updated.brandId,expectedVersion:goalVersions[platform],source:'user',reconfirm:true}));
    await call('accept_goals',{requestId:id(),businessId,stage:{...stage,expectedRevision:(await readStage()).revision},goals:latestGoals});
    await query('savepoint old_undo');
    await assert.rejects(preview(undo(original)),/GROWTH_VERSION_CONFLICT/);
    await query('rollback to old_undo');
    await save(remind(2,null));
    await save(await taken(fields.plannedOn,false));
    assert.equal((await row(planned.slot)).planned_on,fields.plannedOn);
    assert.equal(await scalar('select reminder_on from opc_work_ui where work_item_id=$1',[direct.workItemId]),null);
    await rpc(c,'opc_work_ui_change',a,id(),planned.workItemId,1,'archive',null);
    assert.equal((await calendar()).slots.find(s=>s.slotId===planned.slot).reason,'protected');
    await assert.rejects(preview(await taken(next,true)),/GROWTH_NOT_FOUND/);
  });
  console.log('PASS F41 updated positioning permits old work reminders without reviving stale undo or archived work');

  await scenario(async()=>{
    const accountId=accounts.find(a=>a.platform==='instagram').id;
    const pos=async change=>call('position_confirm',{businessId,change,requestId:id(),previewHash:(await readPos(change)).previewHash});
    const {step,field,schema}=(await readPos({action:'read'})).fields[0];
    const overrides=value=>({fields:[{step,field,schema,value}]});
    await pos({action:'bind',mode:'adapt',accountId,reviewed:true,overrides:overrides('单独调整')});
    const updated=await readPos({action:'read'});
    const bindingId=updated.accounts.find(a=>a.id===accountId).bindingId;
    await call('accept_goals',{requestId:id(),businessId,stage:{...stage,expectedRevision:(await readStage()).revision},
      goals:[{platform:'instagram',bindingId,weeks:[100,200,300,400],positioningVersionId:updated.brandId,
        expectedVersion:1,source:'user',reconfirm:true}]});
    const slotId=id(),title='单独定位的旧作',plannedOn=await day(6);
    await save(await advance([add(slotId,{...fields,title,plannedOn,platforms:['instagram']})]));
    const {workItemId}=await call('start_work',{businessId,requestId:id(),platform:'instagram',title,slotId,expectedRevision:1,bindingId});
    const reason=async()=> (await calendar()).slots.find(s=>s.slotId===slotId).reason;
    assert.equal(await reason(),'reminder_only');
    await query('savepoint brand_change');
    await pos({action:'brand',sourceId:first.versionId,include:[],reviewed:true,overrides:overrides('调整品牌')});
    assert.equal(await reason(),'reconfirm');
    await query('rollback to brand_change');
    const session=await scalar(`select d.session_id from opc_items i join artifact_versions v on v.id=i.source_version_id
      join opc_drafts d on d.project_id=v.project_id where i.work_item_id=$1`,[workItemId]);
    await pos({action:'bind',mode:'follow',accountId});
    await erase(c,{actor:a},'session',session);
    assert.equal(await reason(),'unavailable');
    const after=await calendar();
    assert.equal(after.slots.find(s=>s.slotId===slotId).effective,false);
    assert.equal(after.days[6].reminders,0);
    assert.equal(after.days[6].commitments,1);
  });
  console.log('PASS F41 calendar explains stale binding and keeps commitment without unreadable source reminders');

  await assert.rejects(preview(await advance([add(id(),{...fields,plannedOn:'2026-02-31'})])),/GROWTH_INPUT_INVALID/);
  await assert.rejects(preview(await advance([add(id())],[{platform:'youtube',version:3,total:9999999999}])),/GROWTH_GOAL_INVALID/);
  await assert.rejects(submit({businessId,stageId,requestId:id(),changes:{}}),/GROWTH_INPUT_INVALID/);
  await assert.rejects(call('save_slots',{businessId:id(),stageId,requestId:id(),changes:[]}),/GROWTH_NOT_FOUND/);
  await scenario(async()=>{
    const later=await scalar(`insert into growth_stages(actor_id,business_id,number,starts_on,time_zone)
      values($1,$2,2,$3,'UTC') returning id`,[a,businessId,await day(40)]);
    const cmd={businessId,stageId:later,expectedPlanRevision:0,requestId:id(),
      changes:[{op:'add',slotId:id(),slot:{...fields,plannedOn:await day(41)}}]};
    const firstResult=await call('save_slots',cmd);
    await query('update opc_businesses set archived_at=now() where id=$1',[businessId]);
    assert.deepEqual(await call('save_slots',cmd),firstResult);
    await query('update opc_businesses set archived_at=null where id=$1',[businessId]);
    await assert.rejects(oldSave([{op:'add',slotId:cmd.changes[0].slotId,slot:fields}]),/GROWTH_INPUT_INVALID/);
  });
  console.log('PASS X1 invalid inputs, archived v1 replay and duplicate ID across stages');

  const {workItemId,slot:taken}=await makeWork();
  const pub=await scalar(`insert into growth_publications(actor_id,business_id,work_item_id,platform,source,state,published_at)
     values($1,$2,$3,'youtube','manual','published',now()) returning id`,[a,businessId,workItemId]);
  await scenario(async()=>{
    const slots=[id(),id(),id()];
    const additions=[];
    for (const slot of slots) additions.push(add(slot,
      {...fields,platforms:['youtube'],plannedOn:await day(6+additions.length),direction:null}));
    await save(await advance(additions));
    await reviewChain(c,a,businessId,stageId,pub,goals.find(g=>g.platform==='youtube').bindingId,slots);
  });
  console.log('PASS review candidates through three real adoptions, saved evidence, history and transition readers');
  // An accepted direction needs no lesson. Keep the old trial snapshot byte-for-byte for undo.
  await scenario(async()=>{
    await query('update growth_plan_slots set planned_on=$2 where id=$1',[taken,await day(0)]);
    await query('update growth_plan_slots set planned_on=$2 where id=$1',[slotId,await day(1)]);
    const count=()=>scalar('select count(*) from growth_lessons where business_id=$1',[businessId]);
    const before=await count();
    const snapshot=()=>scalar('select growth_review_results($1,$2,$3,true)->0',[a,businessId,[pub]]);
    const command=async slot=>({businessId,requestId:id(),publicationId:pub,expectedPublicationRevision:1,
      adviceKey:'direction-0',digest:'d'.repeat(64),decision:'accepted',
      target:{kind:'slot',id:slot,expectedRevision:await slotRev(slot),contentVersionId:null,copyVersionId:null}});
    const write=(p,server)=>scalar('select growth_decide_review($1,$2,$3)',[a,p,server]);
    assert.equal((await snapshot()).next.id,slotId);
    assert.equal((await snapshot()).next.phase,'direction');
    assert.equal((await snapshot()).next.direction,(await row(slotId)).direction);
    const p=await command(slotId);
    const server={variable:'direction',change:'按计划换方向，先不改拍法',metric:'views',snapshot:(await snapshot()).snapshot,
      basis:{watchedVideo:false,comparedPosts:0,asOf:new Date().toISOString(),facts:[]}};
    assert.equal(await write(p,null),null);
    const result=await write(p,server);
    assert.equal(result.lessonId,null);
    assert.equal(await count(),before);
    await query('update growth_publications set revision=revision+1 where id=$1',[pub]);
    assert.deepEqual(await write(p,null),result);
    assert.deepEqual(await write(p,server),result);
    await query('update growth_publications set revision=revision-1 where id=$1',[pub]);
    const skipped=await save(await advance([await skip(slotId)]));
    await save(undo(skipped));
    assert.equal(await scalar('select state from growth_tries where id=$1',[result.tryId]),'accepted');
    let lessonId=null;
    for(let i=0;i<3;i++){
      const slot=id();
      await save(await advance([add(slot)]));
      const cmd={...await command(slot),adviceKey:i?'continue':'opening-0'};
      const saved=await write(cmd,{...server,snapshot:(await snapshot()).snapshot,variable:'opening',change:'缩短开头',lessonId});
      assert.ok((await snapshot()).tried.includes('缩短开头'));
      if(i) assert.equal(saved.lessonId,lessonId);
      lessonId=saved.lessonId;
      await call('settle_try',{businessId,requestId:id(),tryId:saved.tryId,expectedRevision:1,result:{kind:'withdrawn'}});
      assert.ok(!(await snapshot()).tried.includes('缩短开头'));
    }
    assert.equal(Number(await count()),Number(before)+1);
    await assert.rejects(write({...p,adviceKey:'other'},null),/REQUEST_REUSED/);
  });
  const accept=async slot=>call('decide_review',{businessId,requestId:id(),publicationId:pub,expectedPublicationRevision:1,variable:'opening',decision:'accepted',
    target:{kind:'slot',id:slot,expectedRevision:await slotRev(slot),contentVersionId:null,copyVersionId:null},
    change:'缩短开头',metric:'views',basis:{watchedVideo:false,comparedPosts:1,asOf:new Date().toISOString(),facts:[]}});
  await scenario(async()=>{
    const {tryId}=await accept(slotId);
    await query('update growth_tries set lesson_id=null where id=$1',[tryId]);
    const skipped=await save(await advance([await skip(slotId)]));
    await assert.rejects(preview(undo(skipped)),/GROWTH_TARGET_TAKEN/);
  });
  await scenario(async()=>{
    await query('update growth_publications set simulated=true where id=$1',[pub]);
    const count=()=>scalar('select count(*) from growth_lessons where business_id=$1',[businessId]);
    const before=await count();
    const cmd={businessId,requestId:id(),publicationId:pub,expectedPublicationRevision:1,variable:'opening',decision:'accepted',
      target:{kind:'slot',id:slotId,expectedRevision:await slotRev(slotId),contentVersionId:null,copyVersionId:null},
      change:'缩短开头',metric:'views',lessonId:null,basis:{watchedVideo:false,comparedPosts:0,asOf:new Date().toISOString(),facts:[]}};
    const result=await scalar('select growth_decide_review($1,$2,$3)',[a,cmd,{}]);
    assert.equal(result.lessonId,null);
    const state=()=>scalar('select state from growth_tries where id=$1',[result.tryId]);
    const skipped=await save(await advance([await skip(slotId)]));
    assert.equal(await state(),'withdrawn');
    await save(undo(skipped));
    assert.equal(await state(),'accepted');
    assert.equal(await count(),before);
  });
  console.log('PASS rehearsal undo restores the trial without a lesson, missing lesson on a real opening stays blocked');
  const pending=await prepare(await advance([await skip(slotId)]));
  const {tryId}=await accept(slotId);
  const trial=()=>scalar('select to_jsonb(t) from growth_tries t where id=$1',[tryId]);
  const original=await trial();
  await assert.rejects(submit(pending),/VERSION_CONFLICT/);
  await assert.rejects(oldSave([{op:'skip',slotId}]),/VERSION_CONFLICT/);
  for(const change of ['skip','edit']){
    const nextChange=change==='skip'?await skip(slotId):edit(slotId,{...fields,platforms:['instagram']},await slotRev(slotId));
    const cmd=await prepare(await advance([nextChange]));
    assert.deepEqual(cmd.trialIds,[tryId]);
    await assert.rejects(submit({...cmd,trialIds:[]}),/VERSION_CONFLICT/);
    const result=await submit(cmd);
    assert.equal((await trial()).state,'withdrawn');
    const back=await prepare(undo(result));
    await query('begin');
    try {
      const replacement=await accept(other);
      await call('settle_try',{businessId,requestId:id(),tryId:replacement.tryId,expectedRevision:1,result:{kind:'withdrawn'}});
      await assert.rejects(submit(back),/VERSION_CONFLICT/);
    } finally { await query('rollback'); }
    for(const sql of [
      "update growth_publications set state='unknown' where id=$1",
      "update growth_tries set state='settled',outcome='insufficient' where publication_id=$1",
      'delete from growth_publications where id=$1',
    ]){
      await query('begin');
      try {
        await query(sql,[pub]);
        await assert.rejects(submit(back),/VERSION_CONFLICT|TARGET_TAKEN/);
      } finally { await query('rollback'); }
    }
    await submit(back);
    const current=await trial();
    assert.equal(current.revision,change==='skip'?3:5);
    assert.deepEqual({...current,revision:1,updated_at:original.updated_at},original);
  }
  const skipped=await save(await advance([await skip(slotId)]));
  await oldSave([{op:'reopen',slotId}]);
  assert.equal((await trial()).state,'withdrawn');
  await assert.rejects(preview(undo(skipped)),/VERSION_CONFLICT/);
  console.log('PASS F42 adoption after preview, v1 guard, platform removal, original trial restored, source, settlement and ABA conflicts');

  const locked=await row(taken);
  await assert.rejects(preview(await advance([edit(taken,{...fields,title:locked.title,direction:null,platforms:['youtube']},
    locked.revision)])),/TARGET_PUBLISHED/);
  const {slot:movable,workItemId:w}=await makeWork();
  const takenEdit=async patches=>advance([edit(movable,{...fields,plannedOn:next,title:'来源作品',direction:null,
    platforms:['youtube'],...patches},await slotRev(movable))]);
  await assert.rejects(preview(await takenEdit({title:'换成别的'})),/SLOT_TAKEN/);
  const moved=await save(await takenEdit({plannedOn:fields.plannedOn,reminderEnabled:false}));
  assert.equal((await row(movable)).work_item_id,w);
  await save(undo(moved));
  assert.equal((await row(movable)).planned_on,next);
  // A synthetic direct work is otherwise identical to a handed-off work.
  await detach(movable);
  const item=()=>scalar('select to_jsonb(i) from opc_items i where work_item_id=$1',[w]);
  const immutable=await item();
  const ui=()=>scalar('select to_jsonb(u) from opc_work_ui u where work_item_id=$1',[w]);
  const remind=(revision,reminderOn)=>({businessId,workId:w,revision,reminderOn});
  const readDirect=async()=>planDirect.parse(await rpc(c,'growth_plan_reminder',a,businessId,w));
  assert.deepEqual(await readDirect(),{...remind(1,null),today:start,zone:'UTC',lastChange:null});
  await assert.rejects(rpc(c,'growth_plan_reminder',a,id(),w),/GROWTH_NOT_FOUND/);
  const firstReminder=planReceipt.parse(await save(remind(1,next)));
  assert.equal((await readDirect()).lastChange,firstReminder.changeId);
  assert.deepEqual((await call('plan_review',remind(2,null))).reminder,{workId:w,before:next,after:null});
  assert.equal(firstReminder.reminderRevision,2);
  const clearRequest=await prepare(remind(2,null));
  await rpc(c,'opc_work_ui_change',a,id(),w,1,'rename','保留新名称');
  await rpc(c,'opc_work_ui_change',a,id(),w,2,'pin',null);
  const cleared=await submit(clearRequest);
  assert.equal((await ui()).reminder_on,null);
  await save(undo(cleared));
  assert.equal((await readDirect()).lastChange,null);
  assert.equal((await ui()).reminder_on,next);
  assert.equal((await ui()).display_name,'保留新名称');
  assert.equal((await ui()).revision,3);
  assert.equal((await ui()).pinned,true);
  assert.deepEqual(await item(),immutable);
  const take=async()=>call('take_slot',{businessId,requestId:id(),slotId:other,expectedRevision:await slotRev(other),workItemId:w});
  await assert.rejects(take(),/VERSION_CONFLICT/);
  assert.equal((await ui()).reminder_on,next);
  await save(remind(4,null));
  const beforeTake=await prepare(await advance([await skip(other)]));
  await scenario(async()=>{
    await take();
    assert.equal((await ui()).reminder_on,null);
    await assert.rejects(submit(beforeTake),/VERSION_CONFLICT/);
  });
  console.log('PASS F41 published guard, taken dates only, direct reminder, pin independence and legacy takeover');

  // Hold a real F-1 takeover on a different connection. It does not bump plan_revision.
  // Reverse an edit to the same slot while the actor is held, then release the takeover.
  const concurrentChange=await save(await advance([edit(other,{...fields,plannedOn:next,title:'接手前'},await slotRev(other))]));
  const reverseTake=await prepare(undo(concurrentChange));
  const connection=new Client({host:c.host,port:c.port,user:c.user,database:c.database});
  await connection.connect();
  try {
    await connection.query("select set_config('request.jwt.claim.sub',$1,false)",[a]);
    await connection.query("begin; set local statement_timeout='8s'");
    const beforeRevision=await slotRev(other);
    await call('take_slot',{businessId,requestId:id(),slotId:other,expectedRevision:beforeRevision,workItemId:w},connection);
    const rejected=assert.rejects(submit(reverseTake),/VERSION_CONFLICT/);
    try {
      for(let wait=0;wait<150;wait++){
        const waiting=(await connection.query('select $1::int=any(pg_blocking_pids($2)) as blocked',
          [connection.processID,c.processID])).rows[0].blocked;
        if(waiting) break;
        assert.ok(wait<149,'undo must wait for the takeover');
        await new Promise(resolve=>setTimeout(resolve,10));
      }
    } finally { await connection.query('commit'); await rejected; }
    assert.equal((await row(other)).title,'接手前');
    assert.equal((await row(other)).work_item_id,w);
    assert.equal((await readStage()).plan_revision,concurrentChange.planRevision);
  } finally { await connection.end(); }
  console.log('PASS X1 actual F-1 takeover blocks another connection undo without advancing plan revision');

  const count=()=>scalar('select count(*)::int from growth_plan_slots where stage_id=$1 and not undone_add',[stageId]);
  const countBefore=await count();
  await assert.rejects(preview(await advance(Array.from({length:101},()=>add(id())))),/INPUT_INVALID/);
  await assert.rejects(preview(await advance([add(id(),{...fields,plannedOn:await day(28)})])),/INPUT_INVALID/);
  await assert.rejects(preview(await advance([add(slotId),add(slotId)])),/INPUT_INVALID/);
  assert.equal(await count(),countBefore);
  await save(await advance(Array.from({length:100},()=>add(id()))));
  await save(await advance(Array.from({length:199-await count()},()=>add(id()))));
  const one=id();
  const edge=await save(await advance([add(one)]));
  assert.equal(await count(),200);
  await assert.rejects(preview(await advance([add(id())])),/INPUT_INVALID/);
  await save(undo(edge));
  const removed=await row(one);
  assert.equal(removed.undone_add,true);
  const stageView=await rpc(c,'stage_history_detail',a,businessId,stageId);
  assert.equal(stageView.slots.length,199);
  assert.ok(!stageView.slots.some(s=>s.id===one));
  assert.equal((await calendar()).slots.length,199);
  assert.equal(removed.title,null);
  assert.equal(removed.direction,null);
  assert.equal(removed.state,'removed');
  assert.equal(await count(),199);
  assert.equal((await rpc(c,'growth_summary',a,businessId,null,true)).slots.length,199);
  await oldSave([{op:'add',slotId:id(),slot:fields}]);
  assert.equal(await count(),200);
  console.log('PASS F41 range and distinctness, 100/101, 200/201, tombstone and legacy capacity');

  for (const role of ['anon','authenticated','service_role']) {
    await query('set role '+role);
    try {
      await assert.rejects(preview(initial),/permission denied/);
      await assert.rejects(readDirect(),/permission denied/);
      await assert.rejects(rpc(c,'growth_plan_zone',a,businessId),/permission denied/);
      await assert.rejects(rpc(c,'growth_plan_work_reason',a,businessId,w,[]),/permission denied/);
      await assert.rejects(query('select * from growth_plan_changes'),/permission denied/);
      if(role==='service_role') {
        assert.equal((await calendar()).stageId,stageId);
        assert.deepEqual(await lookup(),saved);
        assert.deepEqual(await submit(request),saved);
      } else {
        await assert.rejects(calendar(),/permission denied/);
        await assert.rejects(call('plan_review',initial),/permission denied/);
        await assert.rejects(lookup(),/permission denied/);
        await assert.rejects(submit(request),/permission denied/);
      }
    } finally { await query('reset role'); }
  }
  await checkAccess(c,(await query("select proname from pg_proc where starts_with(proname,'growth_plan_')")).rows.map(r=>r.proname));
  await assert.rejects(rpc(c,'growth_plan_preview',id(),undo(saved)),/NOT_FOUND/);
  await assert.rejects(preview({...undo(saved),businessId:id()}),/NOT_FOUND/);
  await query("update profiles set membership_level='free' where id=$1",[a]);
  await assert.rejects(submit(request),/MEMBERSHIP_REQUIRED/);
  assert.deepEqual(await lookup(),saved);
  await query("update profiles set membership_level='gold' where id=$1",[a]);
  await query("update growth_requests set created_at=now()-interval '31 days' where actor_id=$1",[a]);
  await oldSave([{op:'skip',slotId}]);
  assert.deepEqual(await submit(request),saved);
  await assert.rejects(submit({...request,planRevision:99}),/REQUEST_REUSED/);
  const history=()=>scalar('select count(*)::int from growth_plan_changes where actor_id=$1',[a]);
  assert.deepEqual(await lookup(),saved);
  assert.deepEqual(await balances(),baseline);
  const beforeErase=await history();
  for(const dep of [businessId,accounts.find(x=>x.platform==='instagram').id,slotId]){
    await query('begin');
    try {
      await rpc(c,'growth_plan_erase',a,[dep]);
      assert.equal(await scalar('select deleted from growth_requests where actor_id=$1 and request_id=$2',[a,request.requestId]),true);
      await assert.rejects(lookup(),/NOT_FOUND/);
    } finally { await query('rollback'); }
  }
  await query('begin');
  try {
    await rpc(c,'growth_plan_erase',a,[pub]);
    assert.ok(await history()<beforeErase);
    assert.equal(await scalar('select count(*)::int from growth_plan_changes where $1=any(publications)',[pub]),0);
    assert.equal((await row(slotId)).title,title);
    assert.deepEqual(await submit(request),saved);
  } finally { await query('rollback'); }
  await query("update artifact_projects set content_deleted_at=now() where id=$1",[workItemId]);
  assert.equal(await scalar('select count(*)::int from growth_plan_changes where $1=any(works)',[workItemId]),0);
  assert.equal(await scalar('select deleted from growth_requests where result is null and actor_id=$1 limit 1',[a]),true);
  await rpc(c,'growth_plan_erase',a,null);
  assert.equal(await history(),0);
  await assert.rejects(submit(request),/NOT_FOUND/);
  await assert.rejects(lookup(),/NOT_FOUND/);
  assert.deepEqual(await balances(),baseline);
  console.log('PASS X1/X2 private grants, ownership, membership, durable retries, dependency cleanup and no resurrection');
} finally { await db.close(); }
