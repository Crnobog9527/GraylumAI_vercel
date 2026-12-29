/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {globSync} from 'node:fs';
import {Client} from 'pg';
import {localDb,read,root as repoRoot} from '../runtime-view-perf/local-db.mjs';
import {rpc,closeAccount} from '../erasure-b2a/cases.mjs';
import {erase} from '../content-erasure/cases.mjs';
import {conversationDeletion,replayRaces} from '../work-audiences/replays.mjs';
import {admission} from './admission.mjs';
import {brand} from '../platform-position/delivery.mjs';

export async function run(db) {
  await db.query(read('packages/db/tests/erasure-b2a/fixture.sql'));
  await db.query(read('packages/db/tests/content-erasure/fixture.sql')
    .replace("gen_random_uuid(),'{}',repeat('b'",`gen_random_uuid(),'{"files":[{"path":"report.md"}]}',repeat('b'`));
  const {actor:a,business:businessId,ig,yt,add,session,draft:originalDraft}=await brand(db);
  const identify=client=>client.query("select set_config('request.jwt.claim.sub',$1,false)",[a]);
  await identify(db);
  const tt=await add('tiktok'); await add('x');
  const one=async (sql,...args)=>(await db.query(sql,args)).rows[0];
  const write=(name,p)=>rpc(db,'growth_'+name,a,{businessId,requestId:randomUUID(),...p});
  const view=change=>rpc(db,'growth_position_preview',a,{businessId,change});
  const confirm=async change=>write('position_confirm',{change,previewHash:(await view(change)).previewHash});
  const level=l=>db.query('update profiles set membership_level=$2 where id=$1',[a,l]);
  await level('gold');
  await confirm({action:'enable'});
  const {step,field,schema}=(await view({action:'read'})).fields[0];
  for(const [accountId,mode,value] of [[tt,'independent','TT-PRIVATE'],[ig,'adapt','IG-PRIVATE']]){
    await confirm({action:'bind',mode,accountId,reviewed:true,overrides:{fields:[{step,field,schema,value}]}});
  }
  const inv=await view({action:'read'});
  await db.query('begin');
  try{
    const ac=await one('select revision,account_key as account from opc_accounts where project_id=$1',yt);
    const {n}=await one('select coalesce(max(version),0) n from opc_plans where draft_id=$1',originalDraft);
    const {day}=await one('select current_date::text as day');
    const {planId}=await rpc(db,'opc_save_plan',a,originalDraft,randomUUID(),n,inv.brandId,JSON.stringify([
      {id:randomUUID(),title:'旧计划原题',brief:'按已确认定位取材',day,platform:'youtube',account:ac.account,contentType:'video'}]));
    const [{workItemId:legacy,sessionId:legacySession}]=await rpc(db,'opc_handoff_b1',a,originalDraft,randomUUID(),planId,
      JSON.stringify([{platform:'youtube',account:ac.account,expectedRevision:ac.revision}]));
    const preview=()=>rpc(db,'growth_legacy_preview',a,businessId,legacy);
    const result=await preview();
    assert.equal(result.originalTitle,'旧计划原题');
    assert.equal(result.legacySession,legacySession);
    assert.equal(result.reason,null);
    const map={confirmed:true,workItemId:legacy,requestId:randomUUID(),businessId,previewHash:result.previewHash};
    const apply=cmd=>rpc(db,'growth_map_direct',a,cmd);
    await db.query('savepoint locked');
    await assert.rejects(apply({...map,previewHash:'stale'}),/GROWTH_VERSION_CONFLICT/);
    await db.query('rollback to locked');
    await db.query("insert into growth_publications(actor_id,business_id,work_item_id,platform,source,state,published_at) values($1,$2,$3,'youtube','manual','published',now())",[a,businessId,legacy]);
    assert.equal((await preview()).reason,'history-locked');
    await assert.rejects(apply(map),/GROWTH_VERSION_CONFLICT/);
    await db.query('rollback to locked');
    assert.deepEqual(await preview(),result);
    assert.deepEqual(await apply(map),{workItemId:legacy});
    await db.query('set constraints all immediate');
    assert.deepEqual(await apply(map),{workItemId:legacy});
    assert.equal((await db.query('select 1 from growth_work_targets where work_item_id=$1 and selected_id is null',[legacy])).rowCount,1);
    assert.equal((await db.query('select 1 from growth_platform_versions where work_item_id=$1',[legacy])).rowCount,0);
    assert.equal((await one('select legacy_plan_id from growth_work_origins where work_item_id=$1',legacy)).legacy_plan_id,planId);
    assert.equal((await one("select count(*)::int n from runtime_sessions where actor_id=$1 and scope->>'workItemId'=$2 and scope?'audience'",a,legacy)).n,2);
    assert.equal((await rpc(db,'growth_target_preparation',a,businessId,legacy)).targets[0].state,'script');
    await db.query('savepoint mapped');
    await assert.rejects(rpc(db,'turn_open',a,legacySession,randomUUID(),'chat',
      {q:1,uTurnUsd:0,gCredits:0,minCredits:0,historyItems:0,limits:{model:1,paidTools:0,freeTools:0,decisions:0},
        stopLoss:{limitUsd:1000,p:1,poolSize:1,uFastUsd:1,uBigUsd:1}},null),/TURN_SESSION_DENIED/);
    await db.query('rollback to mapped');
    console.log('X03: legacy direct work proof obtained from original plan, historical locks preserved');
  } finally {await db.query('rollback');}
  const goals=inv.accounts.map(g=>({platform:g.platform,positioningVersionId:inv.brandId,
    weeks:[1,2,3,4],source:'user',expectedVersion:0,bindingId:g.bindingId}));
  const day=(await one('select current_date::text d')).d;
  const {stageId}=await write('accept_goals',{stage:{number:1,startsOn:day,timeZone:'UTC',expectedRevision:0},goals});
  const slotId=randomUUID(), title='题'.repeat(187);
  await write('save_slots',{stageId,expectedPlanRevision:0,changes:[{op:'add',slotId,
    slot:{plannedOn:day,platforms:['tiktok','instagram'],title,direction:'只讲价格误区'}}]});
  const tr=randomUUID();
  await db.query(`insert into growth_tries(id,actor_id,business_id,platform,variable,change,metric,basis,state,target_slot_id)
    values($1,$2,$3,'instagram','opening','change','views','{}','accepted',$4)`,[tr,a,businessId,slotId]);
  const input={businessId,slotId,title:'短标题',primary:'tiktok',forms:{tiktok:'video',instagram:'image_text'}};
  const prepare=async p=>({...p,requestId:randomUUID(),previewHash:(await rpc(db,'growth_work_preview',a,p)).previewHash});
  const open=p=>rpc(db,'growth_work_create',a,p);
  const stale=await prepare(input);
  for(const role of ['anon','authenticated','service_role']){
    await db.query('set role '+role);
    try {
      await assert.rejects(open(stale),/permission denied/);
      for(const table of ['growth_work_origins','growth_work_targets']) await assert.rejects(db.query('select * from '+table),/permission denied/);
    } finally { await db.query('reset role'); }
  }
  await confirm({action:'profile',accountId:tt,profile:{assignment:'primary',name:'测试',bio:'简介',directions:[]}});
  await assert.rejects(open(stale),/GROWTH_VERSION_CONFLICT/);
  await assert.rejects(prepare({...input,primary:'instagram'}),/GROWTH_PLATFORM_MISMATCH/);
  await assert.rejects(prepare({...input,forms:{tiktok:'video'}}),/GROWTH_PLATFORM_MISMATCH/);
  await assert.rejects(prepare({...input,businessId:randomUUID()}),/GROWTH_NOT_FOUND/);
  const command=await prepare(input);
  await level('free');
  await assert.rejects(open(command),/REPORT_MEMBERSHIP_REQUIRED/);
  await level('gold');
  assert.equal(db.host,'127.0.0.1');
  const tab=new Client({host:db.host,port:db.port,user:db.user,database:db.database});
  await tab.connect();
  let w;
  try {
    await identify(tab);
    await tab.query("set statement_timeout='10s'");
    const results=await Promise.all([open(command),rpc(tab,'growth_work_create',a,command)]);
    assert.deepEqual(results[0],results[1]);
    w=results[0].workItemId;
  } finally {await tab.end();}
  assert.equal((await one('select title from growth_plan_slots where id=$1',slotId)).title,title);
  assert.deepEqual(await one('select work_title,source_project_id from artifact_projects where id=$1',w),
    {work_title:input.title,source_project_id:tt});
  assert.deepEqual(await one('select original_title,try_id,try_revision,form from growth_work_origins where work_item_id=$1',w),
    {original_title:title,try_id:tr,try_revision:1,form:'video'});
  assert.deepEqual(await one('select target_work_item_id,revision from growth_tries where id=$1',tr),{target_work_item_id:w,revision:2});
  await assert.rejects(open({...command,requestId:randomUUID()}),/GROWTH_VERSION_CONFLICT/);
  await db.query("update growth_requests set created_at=now()-interval '32 days' where actor_id=$1 and request_id=$2",[a,command.requestId]);
  await assert.rejects(open({...command,title:'changed'}),/GROWTH_REQUEST_REUSED/);
  console.log('G01/X02 double submit, fixed account, trial, long title, expired previews and request collision');
  const sessions=async work=>(await db.query(`select s.scope,s.id,m.content from runtime_sessions s
    left join runtime_scope_material m on m.session_id=s.id where actor_id=$1 and scope->>'workItemId'=$2`,[a,work])).rows;
  const rows=await sessions(w);
  assert.equal(rows.length,3);
  await replayRaces(db,a,command,w);
  await conversationDeletion(db,a,w,rows,session,tt);
  const shared=rows.find(r=>r.scope.audience==='shared').id;
  const ttId=rows.find(r=>r.scope.platform==='tiktok').id;
  for(const [sql,args] of [
    ['update growth_work_origins set shared_session_id=$1 where work_item_id=$2',[ttId,w]],
    ['update growth_work_targets set target_session_id=$1 where work_item_id=$2 and platform=\'tiktok\'',[shared,w]],
    ['update runtime_sessions set actor_id=$1 where id=$2',[randomUUID(),ttId]],
  ]){
    await db.query('begin');
    try{
      await assert.rejects((async()=>{
        await db.query(sql,args);
        await db.query('set constraints all immediate');
      })(),/GROWTH_SESSION_MISMATCH/);
    }finally{await db.query('rollback');}
  }
  for(const role of ['anon','authenticated','service_role']){
    const {ok}=await one(`select not exists(
     select from pg_proc where pronamespace='public'::regnamespace and proname=any($1::text[]) and has_function_privilege($2,oid,'EXECUTE')
    ) as ok`,['growth_check_session_owner','growth_preserve_session_owner','growth_target_change','growth_reopen_session','growth_share_save',
      'growth_platform_save','growth_target_receipt','growth_confirm_target','growth_resolve_target','growth_plan_direct','growth_sync_versions'],role);
    assert.ok(ok);
    for(const table of ['growth_target_snapshots','growth_platform_versions']){
      const grant=await one("select relrowsecurity, has_table_privilege($1,oid,'select,insert,update,delete') as granted from pg_class where oid=$2::regclass",role,table);
      assert.deepEqual(grant,{relrowsecurity:true,granted:false});
    }
  }
  console.log('X01 reject session owner swaps and mismatched pointers; new commands and rows remain closed');
  await admission(db,a,rows,session,tt,ig);
  for(const {scope,id,content} of rows){
    assert.ok(content.brief.includes('只讲价格误区'));
    assert.equal((await rpc(db,'opc_work_check',a,id,false,null)).work.brief,content.brief);
    const source=scope.platform==='tiktok'?'TT-PRIVATE':scope.platform==='instagram'?'IG-PRIVATE':'Original confirmed facts.';
    assert.ok(content.material.includes(source),scope.platform);
    for(const phrase of ['TT-PRIVATE','IG-PRIVATE']) if(phrase!==source) assert.ok(!JSON.stringify(content).includes(phrase));
    assert.equal((await rpc(db,'opc_work_check',a,id,scope.platform==='tiktok',null)).work.material,content.material);
    assert.deepEqual((await rpc(db,'runtime_session_scope',a,id)).scope,scope);
    assert.equal(await rpc(db,'bill2_scope_allowed',a,{...scope,extra:1}),false);
    assert.equal(await rpc(db,'bill2_scope_allowed',a,{...scope,accountProjectId:yt}),false);
    await assert.rejects(rpc(db,'runtime_material',a,id,'save',randomUUID(),1,{brief:'wrong',material:'private'}),/RUNTIME_MATERIAL_INVALID/);
  }
  await assert.rejects(rpc(db,'runtime_start',a,randomUUID(),{scope:{kind:'work_item',projectId:tt,workItemId:w}}),/RUNTIME_SCOPE_DENIED/);
  await assert.rejects(write('save_copy',{workItemId:w,expectedVersion:0,title:'x'}),/OPC_CONTENT_BINDING/);
  for(const primary of ['tiktok','instagram']){
    const p=await prepare({businessId,title:'直建',primary,forms:{[primary]:input.forms[primary]}});
    const direct=(await open(p)).workItemId;
    assert.equal((await sessions(direct)).length,2);
    assert.equal((await one('select audience from growth_work_origins where work_item_id=$1',direct)).audience,'target');
    await erase(db,{actor:a},'artifact',direct);
    await assert.rejects(open(p),/GROWTH_NOT_FOUND/);
  }
  assert.deepEqual(await open(command),{workItemId:w});
  const planned=randomUUID();
  const plannedWork=(await open(await prepare({businessId,title:'直建不改原题',primary:'x',forms:{x:'article'}}))).workItemId;
  const {planRevision}=await write('save_slots',{stageId,expectedPlanRevision:(await one('select plan_revision from growth_stages where id=$1',stageId)).plan_revision,
    changes:[{op:'add',slotId:planned,slot:{plannedOn:day,platforms:['x'],title:'另一个计划题目',direction:'保持原题'}}]});
  const directTarget=await one('select * from growth_work_targets where work_item_id=$1',plannedWork);
  const goalId=(await one("select id from growth_goals where stage_id=$1 and platform='x' order by version desc limit 1",stageId)).id;
  const proofX={goalId,manifestRevision:1,targetId:directTarget.id,targetRevision:1,selectedId:null,contentVersionId:null,copyVersionId:null};
  const attach={businessId,requestId:randomUUID(),workItemId:plannedWork,manifestRevision:1,slotId:planned,slotRevision:1,
    planRevision,targets:{x:proofX},trial:null};
  await assert.rejects(write('plan_direct',{...attach,targets:{x:{...proofX,targetRevision:2}}}),/GROWTH_VERSION_CONFLICT/);
  const linked=await write('plan_direct',attach);
  assert.deepEqual(await write('plan_direct',attach),linked);
  assert.equal((await one('select work_item_id from growth_plan_slots where id=$1',planned)).work_item_id,plannedWork);
  assert.deepEqual(await one('select source_kind,original_title,slot_id from growth_work_origins where work_item_id=$1',plannedWork),
    {source_kind:'direct',original_title:'直建不改原题',slot_id:null});
  console.log('G01 direct work attachment validates the slot, goal and selected version while preserving provenance');
  const allowed=await rpc(db,'opc_workspace_sources',a);
  for(const {id,scope,content} of rows){
    const readSource=q=>rpc(db,'workspace_turn_read',a,id,q,allowed);
    await db.query('set role service_role');
    try{
      const {entries}=await readSource('');
      assert.deepEqual(entries.filter(x=>x.kind==='strategy').map(x=>x.id),scope.accountProjectId?[scope.accountProjectId]:[]);
      for(const [account,secret] of [[tt,'TT-PRIVATE'],[ig,'IG-PRIVATE'],[yt,null]]){
        const result=await readSource(account);
        if(scope.accountProjectId===account)assert.ok(JSON.stringify(result).includes(secret));
        else assert.equal(result.kind,'unavailable');
      }
      assert.equal((await readSource(businessId)).kind,scope.audience==='shared'?'workspace_source':'unavailable');
      assert.equal((await rpc(db,'opc_content_source_current',a,id,'script')).status,'none');
    } finally {await db.query('reset role');}
    await db.query('begin');
    try{
      await db.query("create or replace function public.opc_strategy_use() returns text language sql immutable set search_path to 'public','pg_temp' as $$ select '改过一句说明' $$");
      assert.equal((await rpc(db,'opc_work_check',a,id,false,null)).work.material,content.material);
    }finally{await db.query('rollback');}
  }
  console.log('X01 scoped workspace directory, read_source, content lookup and frozen materials');
  for(const row of rows){
    await db.query('begin');
    try{
      const req={businessId,requestId:randomUUID(),workItemId:w,manifestRevision:1,deletedSessionId:row.id};
      const reopen=p=>write('reopen_session',p);
      await assert.rejects((async()=>{await db.query('savepoint before_reopen');return reopen(req)})(),/GROWTH_NOT_FOUND/);
      await db.query('rollback to savepoint before_reopen');
      await rpc(db,'opc_chat_delete',a,row.id,'empty',null);
      assert.equal((await sessions(w)).length,2);
      const opened=await reopen(req);
      assert.deepEqual(await reopen(req),opened);
      assert.notEqual(opened.sessionId,row.id);
      assert.deepEqual((await rpc(db,'runtime_session_scope',a,opened.sessionId)).scope,row.scope);
      assert.equal((await one('select count(*)::int n from session_messages where session_id=$1',opened.sessionId)).n,0);
      assert.equal((await one('select content from runtime_scope_material where session_id=$1',row.id)).content,null);
      assert.equal((await sessions(w)).length,3);
      assert.equal((await rpc(db,'opc_work_check',a,opened.sessionId,false,null)).work.material,row.content.material);
    }finally{await db.query('rollback');}
  }
  console.log('X01 explicit, idempotent conversation reopen without old history');
  const get=platform=>one('select * from growth_work_targets where work_item_id=$1 and platform=$2',w,platform);
  const change={businessId,workItemId:w,platform:'instagram',form:'image_text',manifestRevision:1,
    targetRevision:1,bindingId:(await get('instagram')).binding_id,goalId:(await get('instagram')).goal_id,active:false};
  await assert.rejects(write('target_change',change),/GROWTH_TARGET_TAKEN/);
  assert.equal((await get('instagram')).active,true);
  const gone=await write('target_change',{...change,withdraw:{tryId:tr,revision:2}});
  assert.equal((await get('instagram')).active,false);
  assert.equal((await one('select state from growth_tries where id=$1',tr)).state,'withdrawn');
  const reviewSource=await open(await prepare({businessId,title:'另一个作品',primary:'instagram',forms:{instagram:'image_text'}}));
  const pub=async plat=>(await one(`insert into growth_publications(actor_id,business_id,work_item_id,platform,source,state,published_at)
    values($1,$2,$3,$4,'manual','published',now()) returning id`,a,businessId,reviewSource.workItemId,plat)).id;
  const publishedIg=await pub('instagram');
  const review=(publicationId,target)=>write('decide_review',{expectedPublicationRevision:1,decision:'accepted',publicationId,
    variable:'opening',change:'使用一句问题',metric:'views',basis:{watchedVideo:false},target});
  const reviewTargets=[{kind:'slot',id:slotId,expectedRevision:2},{kind:'work',id:w}];
  for(const dest of reviewTargets)await assert.rejects(review(publishedIg,dest),/GROWTH_PLATFORM_MISMATCH/);
  const back=await write('target_change',{...change,manifestRevision:2,targetRevision:2,active:true});
  assert.equal(back.targetId,gone.targetId);
  const added=await write('target_change',{businessId,workItemId:w,platform:'youtube',form:'video',manifestRevision:3,
    targetRevision:0,bindingId:inv.accounts.find(x=>x.id===yt).bindingId,goalId:(await one("select id from growth_goals where stage_id=$1 and platform='youtube'",stageId)).id,active:true});
  assert.equal(added.manifestRevision,4);
  assert.deepEqual((await one('select platforms from growth_plan_slots where id=$1',slotId)).platforms,['instagram','tiktok']);
  const pubYt=await pub('youtube');
  const tyt=await get('youtube');
  const proof={manifestRevision:4,targetId:tyt.id,targetRevision:tyt.revision,selectedId:null,contentVersionId:null,copyVersionId:null};
  for(const dest of reviewTargets){
    await assert.rejects(review(pubYt,dest),/GROWTH_VERSION_CONFLICT/);
    await assert.rejects(review(pubYt,{...dest,proof:{...proof,selectedId:randomUUID()}}),/GROWTH_VERSION_CONFLICT/);
    await db.query('begin');
    try{
      const taken=await review(pubYt,{...dest,proof});
      assert.equal(taken.targetWorkItemId,w);
      assert.equal(taken.targetSlotId,slotId);
    }finally{await db.query('rollback');}
  }
  console.log('G01 slot and work review both use active targets, explicit versions and locks');
  await db.query(`insert into system_settings(key,value) values ('core_path_v2',$1)
    on conflict (key) do update set value=excluded.value`,[JSON.stringify({enabled:true,stopLoss:{limitUsd:100,p:8,poolSize:8,uFastUsd:1,uBigUsd:5}})]);
  const draft=async (plat,action,fields={})=>{
    const t=await get(plat);
    return {businessId,workItemId:w,manifestRevision:4,targetRevision:t.revision,selectedId:t.selected_id,
      targetId:t.id,requestId:randomUUID(),action,fields};
  };
  const save=p=>write('platform_save',p);
  for(const plat of ['tiktok','youtube']){
    await assert.rejects(save(await draft(plat,'edit',{body:'伪造首稿'})),/GROWTH_SCRIPT_REQUIRED/);
    const generate=await draft(plat,'simulate');
    const initial=await save(generate);
    assert.deepEqual(await save(generate),initial);
    const row=await one(`select v.body,v.simulated,r.session_id,r.charged_credits,r.reserved_credits,r.delivered
      from growth_platform_versions v join turns r on r.id=v.turn_id where v.id=$1`,initial.versionId);
    assert.equal(row.session_id,(await get(plat)).target_session_id);
    assert.deepEqual([row.simulated,row.delivered,row.charged_credits,row.reserved_credits],[true,true,0,0]);
    const final=await draft(plat,'final',{body:'手改脚本'});
    await save(final);
    await assert.rejects(save({...final,requestId:randomUUID()}),/GROWTH_VERSION_CONFLICT/);
    await assert.rejects(save(await draft(plat,'edit',{title:'覆盖'})),/GROWTH_VERSION_CONFLICT/);
    const fork=await save(await draft(plat,'fork',{title:'另存'}));
    assert.equal((await one('select root_id from growth_platform_versions where id=$1',fork.versionId)).root_id,initial.versionId);
  }
  await save(await draft('instagram','edit',{body:'独有文字',title:'专属'}));
  await save(await draft('instagram','final'));
  assert.equal((await one('select count(*)::int n from opc_content_versions where work_item_id=$1',w)).n,0);
  console.log('G01/G02/G03: change targets, previous and root, per-target zero cost sessions, no shared content');
  const history=async plat=>(await db.query('select * from growth_platform_versions where work_item_id=$1 and platform=$2 order by version',[w,plat])).rows;
  const original=await history('youtube');
  const other=(await history('tiktok'))[0];
  await assert.rejects(save({...await draft('youtube','restore'),sourceId:other.id}),/GROWTH_VERSION_CONFLICT/);
  await assert.rejects(save({...await draft('youtube','undo'),sourceId:original[0].id}),/GROWTH_VERSION_CONFLICT/);
  const undo={...await draft('youtube','undo'),sourceId:original[1].id};
  const undone=await save(undo);
  assert.deepEqual(await save(undo),undone);
  await assert.rejects(save({...undo,requestId:randomUUID()}),/GROWTH_VERSION_CONFLICT/);
  await save({...await draft('youtube','restore'),sourceId:original[2].id});
  const revised=await history('youtube');
  assert.deepEqual(revised.slice(0,3),original);
  assert.deepEqual(revised.slice(3).map(v=>[v.version,v.previous_id,v.derived_id,v.title,v.root_id,v.status,v.simulated]),[
    [4,original[2].id,original[1].id,original[1].title,original[0].id,'draft',true],
    [5,undone.versionId,original[2].id,original[2].title,original[0].id,'draft',true]]);
  console.log('G03 restore and undo append new drafts only, reject cross-target and stale history');
  const sharePreview=targetId=>rpc(db,'growth_share_preview',a,{businessId,workItemId:w,targetId});
  const pick=async (targetId,fields)=>({businessId,workItemId:w,targetId,fields,manifestRevision:4,
    requestId:randomUUID(),previewHash:(await sharePreview(targetId)).previewHash});
  const share=p=>write('share_save',p);
  const from=(await get('tiktok')).id;
  const blocked=await pick(from,['body','title']);
  await assert.rejects(share(blocked),/GROWTH_SCRIPT_REQUIRED/);
  assert.equal((await one('select count(*)::int n from opc_content_versions where work_item_id=$1',w)).n,0);
  const gen=await pick(null,['generate']);
  const root=await share(gen);
  assert.deepEqual(await share(gen),root);
  assert.equal((await one('select session_id from turns where id=(select turn_id from opc_content_versions where id=$1)',root.bodyId)).session_id,
    rows.find(r=>r.scope.audience==='shared').id);
  await assert.rejects(share(blocked),/GROWTH_VERSION_CONFLICT/);
  await assert.rejects(share(await pick(from,['description'])),/GROWTH_INPUT_INVALID/);
  const adopt=await pick(from,['body','title']);
  const selected=await share(adopt);
  assert.deepEqual(await share(adopt),selected);
  assert.equal((await one('select count(*)::int n from opc_content_versions where work_item_id=$1',w)).n,3);
  const source=(await get('tiktok')).selected_id;
  assert.deepEqual(await one('select source_content_id,derived_platform_id,body,turn_id,shared_simulated from opc_content_versions where id=$1',selected.bodyId),
    {source_content_id:root.bodyId,derived_platform_id:source,body:'手改脚本',turn_id:null,shared_simulated:true});
  assert.deepEqual(await one('select title,body,approved_fields from opc_content_versions where id=$1',selected.copyId),
    {title:'另存',body:'',approved_fields:['title']});
  await assert.rejects(rpc(db,'opc_content_manual_save',a,w,randomUUID(),2,selected.bodyId,'script','draft','title','test'),/OPC_CONTENT_BINDING/);
  console.log('G02: require a shared brand root, selective promotion, stale preview, atomic idempotent body and copy');
  const syncTarget=async platform=>{
    const t=await get(platform);
    return {targetId:t.id,targetRevision:t.revision,selectedId:t.selected_id,fields:['description'],keep:['body']};
  };
  const syncTargets=await Promise.all(['youtube','tiktok'].map(syncTarget));
  const syncInput={businessId,workItemId:w,requestId:randomUUID(),manifestRevision:4,...selected,targets:syncTargets};
  const sync=p=>write('sync_versions',p);
  const originalIg=await get('instagram');
  const beforeCount=async ()=>(await one('select count(*)::int n from growth_platform_versions where work_item_id=$1',w)).n;
  const n=await beforeCount();
  const changed=structuredClone(syncInput);
  changed.targets.sort((u,v)=>u.targetId.localeCompare(v.targetId))[1].targetRevision++;
  await assert.rejects(sync(changed),/GROWTH_VERSION_CONFLICT/);
  assert.equal(await beforeCount(),n);
  await assert.rejects(sync({...syncInput,targets:[{...syncTargets[0],fields:['body'],keep:[]}]}),/GROWTH_INPUT_INVALID/);
  const synced=await sync(syncInput);
  assert.deepEqual(await sync(syncInput),synced);
  assert.equal(await beforeCount(),n+2);
  for(const {versionId} of synced.versions){
    const changed=await one('select body,shared_copy_id from growth_platform_versions where id=$1',versionId);
    assert.deepEqual(changed,{body:'手改脚本',shared_copy_id:selected.copyId});
  }
  assert.deepEqual(await get('instagram'),originalIg);
  console.log('G03: selected targets only, preserve manual edits, stale batch rolls back');
  await write('target_change',{businessId,workItemId:w,platform:'x',form:'article',manifestRevision:4,
    targetRevision:0,bindingId:inv.accounts.find(x=>x.platform==='x').bindingId,goalId:(await one("select id from growth_goals where stage_id=$1 and platform='x'",stageId)).id,active:true});
  const x=await get('x');
  assert.equal(x.form,'article');
  const xDraft=await draft('x','edit',{title:'原帖',body:'初稿'});
  xDraft.manifestRevision=5;
  await save(xDraft);
  const xSave=async (action,fields={})=>save({...await draft('x',action,fields),manifestRevision:5});
  await xSave('final');
  const confirmTarget=async (target,opts={})=>{
    const t=await get(target);
    return {businessId,workItemId:w,manifestRevision:5,targetId:t.id,targetRevision:t.revision,requestId:randomUUID(),
      selectedId:t.selected_id,batch:t.batch,kind:'submit',...opts};
  };
  const fire=p=>write('confirm_target',p);
  const project=(actor=a,b=businessId)=>rpc(db,'growth_target_preparation',actor,b,w);
  const stateOf=async plat=>(await project()).targets.find(x=>x.platform===plat);
  await assert.rejects(project(randomUUID()),/GROWTH_NOT_FOUND/);
  await assert.rejects(project(a,randomUUID()),/GROWTH_NOT_FOUND/);
  await db.query('begin read only');
  try{
    const read=await project();
    assert.deepEqual(read,await project());
    assert.equal(read.targets.length,4);
    const xReady=await stateOf('x');
    assert.equal(xReady.state,'ready');
    const {requestId,kind,...evidence}=await confirmTarget('x');
    assert.deepEqual(xReady.confirmation,evidence);
    assert.equal((await stateOf('instagram')).state,'media');
    assert.equal((await stateOf('instagram')).confirmation,null);
  }finally{await db.query('rollback');}
  await db.query('begin');
  try {
    const original=await get('tiktok');
    const update=value=>confirm({action:'bind',mode:'independent',accountId:tt,reviewed:true,
      overrides:{fields:[{step,field,schema,value}]}});
    await update('NEW-TT-ONE');
    const changed=await stateOf('tiktok');
    assert.equal(changed.state,'position');
    assert.equal(changed.confirmation,null);
    assert.equal(changed.basisReview.current.bindingId,original.binding_id);
    assert.ok(changed.basisReview.proposed.bindingId);
    assert.notEqual(changed.basisReview.proposed.bindingId,original.binding_id);
    assert.doesNotMatch(JSON.stringify(changed),/NEW-TT-ONE|TT-PRIVATE|IG-PRIVATE/);
    assert.equal((await stateOf('x')).basisReview,null);
    assert.deepEqual(await stateOf('tiktok'),changed);
    await update('NEW-TT-TWO');
    assert.notEqual((await stateOf('tiktok')).basisReview.previewHash,changed.basisReview.previewHash);
    assert.deepEqual(await get('tiktok'),original);
  }finally{await db.query('rollback');}
  console.log('G01: review binding changes without writing, private text or a stale confirmation');
  const receipt=id=>rpc(db,'growth_target_receipt',a,businessId,id);
  const event=(publicationId,revision,event)=>write('resolve_target',{publicationId,revision,event,workItemId:w});
  await assert.rejects(fire(await confirmTarget('instagram')),/GROWTH_MEDIA_REQUIRED/);
  for(const {scope,id} of rows){
    const ctx=await one('select * from library_turn_scope($1,$2)',a,id);
    assert.deepEqual(ctx,{mode:scope.audience,business_id:businessId,account_id:scope.accountProjectId??null,platform:scope.platform??null});
    // A selected voice restricted to one account cannot reach the shared draft or any sibling.
    const voice={id:randomUUID(),actor_id:a,origin_business_id:businessId,selection_mode:'selected',
      allow_shared:false,allowed_targets:{[ig]:'instagram'}};
    const visible=async overrides=>(await one(
      'select voice_visible(jsonb_populate_record(null::voice_profile_versions,$1::jsonb),$2) as ok',
      {...voice,...overrides},id)).ok;
    assert.equal(await visible({}),scope.audience==='target' && scope.accountProjectId===ig);
    assert.equal(await visible({allow_shared:true}),true);
    assert.equal(await visible({allow_shared:true,origin_business_id:randomUUID()}),false);
    assert.equal(await visible({selection_mode:'legacy'}),false);
  }
  const {execFileSync}=await import('node:child_process');
  const {mkdtempSync,rmSync,statSync}=await import('node:fs');
  const {tmpdir}=await import('node:os');
  const dir=mkdtempSync(tmpdir()+'/g2-fixture-');
  const createMedia=async (t,n)=>{
    const video=t.form==='video';
    const name=dir+'/'+t.platform+n+(video?'.mp4':'.png');
    execFileSync('ffmpeg',['-v','error','-f','lavfi','-i','color=c='+(n===1?'blue':'green')+':s=64x64:r=8:d=1',
      '-frames:v',video?'8':'1','-c:v',video?'mpeg4':'png',name]);
    const stream=JSON.parse(execFileSync('ffprobe',['-loglevel','error','-count_frames','-show_streams','-of','json',name])).streams[0];
    assert.equal(stream.codec_name,video?'mpeg4':'png');
    assert.equal(Number(stream.nb_read_frames),video?8:1);
    const {id}=await one(`insert into library_documents(actor_id,request_id,kind,purpose,status,original_bytes)
      values($1,$2,$3,'authored','ready',$4) returning id`,a,randomUUID(),video?'video':'image',statSync(name).size);
    await db.query(`insert into library_item_scopes(actor_id,business_id,source_id,source_kind,document_id,source_version,source_purpose,access_mode,targets)
      values($1,$2,$3,'document',$3,1,'authored','targets',$4)`,[a,businessId,id,{[t.account_project_id]:t.platform}]);
    return {id,order:n,version:1,accessRevision:1,usage:video?'finished_video':'slide',source:'library',accountId:t.account_project_id,platform:t.platform};
  };
  try{
    for(const plat of ['instagram','tiktok','youtube']){
      const t=await get(plat);
      const assets=[await createMedia(t,1)];
      if(plat==='instagram')assets.push(await createMedia(t,2));
      const stage=async list=>save({...await draft(plat,'fork'),manifestRevision:5,assets:list});
      await assert.rejects(stage([{...assets[0],url:'https://example.invalid',approved:true}]),/GROWTH_MEDIA_REQUIRED/);
      await assert.rejects(stage([{...assets[0],version:2}]),/GROWTH_MEDIA_REQUIRED/);
      if(assets.length===2)await assert.rejects(stage([...assets].reverse()),/GROWTH_MEDIA_REQUIRED/);
      await stage(assets);
      await save({...await draft(plat,'final'),manifestRevision:5});
      const submit=await confirmTarget(plat);
      await db.query('begin');
      try{
        await db.query("update library_item_scopes set access_mode='private',targets='{}',revision=2,access_revision=2 where source_id=$1",[assets[0].id]);
        await assert.rejects(fire(submit),/GROWTH_VERSION_CONFLICT|GROWTH_MEDIA_REQUIRED/);
      }finally{await db.query('rollback');}
      const {publicationId}=await fire(submit);
      const result=await receipt(publicationId);
      assert.deepEqual(result.assets,assets);
      await event(publicationId,1,plat==='tiktok'?'unknown':'published');
      const current=await get(plat);
      await assert.rejects(write('target_change',{businessId,workItemId:w,platform:plat,form:t.form,manifestRevision:5,
        targetRevision:current.revision,bindingId:t.binding_id,goalId:t.goal_id,active:false}),/GROWTH_TARGET_PUBLISHED/);
    }
  }finally{rmSync(dir,{recursive:true});}
  console.log('G03/G04: G4a scoped library, local decoded video and ordered slides, revocation, independent locks');
  await db.query('begin');
  try{
    const immutable=async(sql,id)=>{
      await db.query('savepoint unchanged');
      await assert.rejects(db.query(sql,[id]),/artifact history immutable/);
      await db.query('rollback to unchanged');
    };
    await immutable("update growth_platform_versions set body='改写原稿' where id=$1",source);
    await immutable("update growth_target_snapshots set confirmed_at=now() where work_item_id=$1",w);
    await erase(db,{actor:a},'content',selected.copyId);
    for(const {versionId} of synced.versions){
      const hit=await one('select body,title,description,assets,dependencies,manual from growth_platform_versions where id=$1',versionId);
      assert.deepEqual(hit,{body:null,title:null,description:null,assets:null,dependencies:null,manual:null});
      await immutable("update growth_platform_versions set body='写回已清稿' where id=$1",versionId);
      assert.equal(await rpc(db,'growth_platform_allowed',a,versionId),false);
    }
    assert.equal((await one('select deleted from growth_requests where actor_id=$1 and request_id=$2',a,syncInput.requestId)).deleted,true);
    assert.equal((await one('select body from growth_platform_versions where id=$1',source)).body,'手改脚本');
    assert.ok((await one("select count(*)::int n from growth_target_snapshots where work_item_id=$1",w)).n>=3);
  }finally{await db.query('rollback');}
  console.log('X01 shared erasure clears derived text without erasing independent originals or releasing pending locks');
  const contender=new Client({host:db.host,port:db.port,user:db.user,database:db.database});
  await contender.connect();
  try{
    await identify(contender);
    await contender.query("set statement_timeout='12s'");
    for(const op of ['edit','remove','replay']){
      const {workItemId:id}=await open(await prepare({businessId,title:'模拟交叉',primary:'x',forms:{x:'article'}}));
      const t=await one("select * from growth_work_targets where work_item_id=$1 and platform='x'",id);
      const input={workItemId:id,businessId,manifestRevision:1,targetId:t.id,targetRevision:1,selectedId:null};
      const {versionId}=await write('platform_save',{...input,action:'final',fields:{title:'测试',body:'模拟交叉'}});
      const target={...input,targetRevision:2,selectedId:versionId,requestId:randomUUID()};
      const submit={...target,kind:'submit',batch:1};
      let other;
      await db.query('begin');
      try {
        const result=await fire(submit);
        const otherCommand=op==='edit'?['growth_platform_save',{...target,requestId:randomUUID(),action:'fork',fields:{title:'新题'}}]:
          op==='remove'?['growth_target_change',{businessId,workItemId:id,requestId:randomUUID(),manifestRevision:1,
            targetRevision:2,platform:'x',form:'article',bindingId:t.binding_id,active:false,goalId:null}]:['growth_confirm_target',submit];
        other=rpc(contender,otherCommand[0],a,otherCommand[1]).catch(err=>err);
        const {setTimeout:sleep}=await import('node:timers/promises');
        let waiting=false;
        for(let i=0;i<250&&!waiting;i++){
          waiting=(await one('select pg_backend_pid()=any(pg_blocking_pids($1)) as ok',contender.processID)).ok;
          if(!waiting)await sleep(15);
        }
        assert.ok(waiting);
        await db.query('commit');
        const outcome=await other;
        if(op==='replay')assert.deepEqual(outcome,result);
        else assert.match(outcome.message,/GROWTH_VERSION_CONFLICT|GROWTH_TARGET_PUBLISHED/);
        assert.equal((await one('select count(*)::int n from growth_target_snapshots where work_item_id=$1',id)).n,1);
        assert.equal((await one('select count(*)::int n from growth_platform_versions where work_item_id=$1',id)).n,1);
        await db.query("update growth_requests set created_at=now()-interval '35 days' where actor_id=$1 and request_id=$2",[a,target.requestId]);
        assert.deepEqual(await fire(submit),result);
        await assert.rejects(fire({...submit,batch:9}),/GROWTH_REQUEST_REUSED/);
      }catch(e){await db.query('rollback');await other;throw e;}
      await erase(db,{actor:a},'artifact',id);
      await assert.rejects(fire(submit),/GROWTH_NOT_FOUND/);
    }
  }finally{await contender.end();}
  console.log('X02: confirmation vs fork, removal and duplicate, replay after 35 days and after deletion');
  const schedule=await confirmTarget('x',{kind:'schedule',schedule:{zone:'Asia/Shanghai',local:'2099-01-01T08:00',utc:'2099-01-01T00:00:00Z'}});
  const first=await fire(schedule);
  assert.deepEqual(await fire(schedule),first);
  const pid=first.publicationId;
  assert.equal((await stateOf('x')).reason,'pending');
  assert.equal((await receipt(pid)).state,'pending');
  const attemptHistory=(before=null,actor=a,brand=businessId,work=w)=>rpc(db,'growth_attempts',actor,brand,work,before);
  await assert.rejects(attemptHistory(null,randomUUID()),/GROWTH_NOT_FOUND/);
  await assert.rejects(attemptHistory(null,a,randomUUID()),/GROWTH_NOT_FOUND/);
  await assert.rejects(attemptHistory(null,a,businessId,randomUUID()),/GROWTH_NOT_FOUND/);
  await assert.rejects(attemptHistory(randomUUID()),/GROWTH_NOT_FOUND/);
  await db.query('begin');
  try {
    const sid=(await one("select target_session_id sid from growth_work_targets where work_item_id=$1 and platform='x'",w)).sid;
    const prev=await rpc(db,'opc_chat_delete',a,sid,'preview',null);
    await rpc(db,'opc_chat_delete',a,sid,'discard',prev.revision);
    const attempt=(await attemptHistory()).attempts.find(x=>x.publicationId===pid);
    assert.equal(attempt.state,'pending');
    assert.equal(attempt.kind,'schedule');
    for (const key of ['body','title','assets','description']) assert.ok(!(key in attempt));
    assert.equal((await receipt(pid)).contentUnavailable,true);
    await event(pid,1,'cancel');
    assert.ok((await attemptHistory()).attempts.find(x=>x.publicationId===pid).cancelRequestedAt);
    assert.ok(!(await attemptHistory(pid)).attempts.some(x=>x.publicationId===pid));
    await event(pid,2,'cancelled');
    assert.equal((await attemptHistory()).attempts.find(x=>x.publicationId===pid).state,'cancelled');
  }finally{await db.query('rollback');}
  console.log('G04: restricted conversation retains only owned simulated attempt metadata, cancellation and cursor');

  const unknown={businessId,workItemId:w,publicationId:pid,revision:1,event:'unknown',requestId:randomUUID()};
  for(const [actor,body] of [[randomUUID(),unknown],[a,{...unknown,businessId:randomUUID()}],[a,{...unknown,workItemId:randomUUID()}]])
    await assert.rejects(rpc(db,'growth_resolve_target',actor,body),/GROWTH_NOT_FOUND/);
  const outcome=await rpc(db,'growth_resolve_target',a,unknown);
  assert.deepEqual(await rpc(db,'growth_resolve_target',a,unknown),outcome);
  await assert.rejects(event(pid,1,'failed'),/GROWTH_VERSION_CONFLICT/);
  assert.equal((await stateOf('x')).reason,'unknown');
  await assert.rejects(xSave('fork'),/GROWTH_TARGET_PUBLISHED/);
  await event(pid,2,'cancel');
  assert.equal((await stateOf('x')).reason,'cancelling');
  assert.equal((await receipt(pid)).lockReason,'cancelling');
  await assert.rejects(fire(await confirmTarget('x')),/GROWTH_TARGET_PUBLISHED/);
  await event(pid,3,'cancelled');
  assert.equal((await stateOf('x')).state,'ready');
  assert.equal((await receipt(pid)).state,'cancelled');
  const next=(await fire(await confirmTarget('x'))).publicationId;
  await event(next,1,'failed');
  assert.equal((await stateOf('x')).state,'ready');
  const last=(await fire(await confirmTarget('x'))).publicationId;
  await event(last,1,'published');
  assert.equal((await stateOf('x')).reason,'published');
  assert.equal((await stateOf('x')).publicationId,last);
  await assert.rejects(event(last,2,'failed'),/GROWTH_VERSION_CONFLICT/);
  await assert.rejects(fire(await confirmTarget('x')),/GROWTH_TARGET_PUBLISHED/);
  await level('free');
  assert.equal((await receipt(last)).body,'初稿');
  assert.equal((await receipt(next)).state,'failed');
  assert.equal((await receipt(last)).state,'published');
  await level('gold');
  await assert.rejects(rpc(db,'growth_target_receipt',a,randomUUID(),last),/GROWTH_NOT_FOUND/);
  console.log('G04: pending, unknown, cancel requested, cancelled, failed, published and stale results');
  const published=await receipt(last);
  const parentTarget=await get('x');
  const directory=(actor=a,b=businessId)=>rpc(db,'growth_work_summary',actor,b,null,true);
  const beforeMigration=await directory();
  const [migration]=globSync('packages/db/migrations/*_workspace_results.sql',{cwd:repoRoot});
  await db.query(read(migration));
  const afterMigration=await directory();
  assert.deepEqual(afterMigration.independentWorks,beforeMigration.independentWorks);
  assert.deepEqual(afterMigration.slots,beforeMigration.slots);
  assert.equal(afterMigration.calendarReady,true);
  assert.ok(!(await rpc(db,'growth_summary',a,businessId,null,true)).independentWorks);
  for(const role of ['anon','authenticated','service_role']){
    const {n}=await one(`select count(*)::int n from pg_proc where proname in
      ('growth_work_summary','growth_work_source','growth_schedule_summary','growth_work_canvas','growth_resolve_target')
      and has_function_privilege($1,oid,'execute')`,role);
    assert.equal(n,0);
  }
  await assert.rejects(directory(randomUUID()),/GROWTH_NOT_FOUND/);
  await assert.rejects(directory(a,randomUUID()),/GROWTH_NOT_FOUND/);
  let retainedCommand;
  const derive=payload=>rpc(db,'growth_derive_work',a,payload);
  await db.query('begin');
  try {
    for(const action of ['copy','angle','split']){
      const {businessId:unused,requestId:discard,...child}=await prepare({businessId,title:'新选题'+action,primary:'youtube',forms:{youtube:'video'}});
      const cmd={action,requestId:randomUUID(),businessId,workItemId:w,manifestRevision:5,child,targetId:parentTarget.id,
        targetRevision:parentTarget.revision,versionId:published.versionId};
      await db.query('savepoint invalid');
      await assert.rejects(derive({...cmd,child:{...child,slotId}}),/GROWTH_INPUT_INVALID/);
      await db.query('rollback to invalid');
      await assert.rejects(derive({...cmd,targetRevision:0}),/GROWTH_VERSION_CONFLICT/);
      await db.query('rollback to invalid');
      await assert.rejects(derive({...cmd,versionId:source}),/GROWTH_NOT_FOUND/);
      await db.query('rollback to invalid');
      retainedCommand=cmd;
      const result=await derive(cmd);
      assert.deepEqual(await derive(cmd),result);
      const id=result.workItemId;
      assert.notEqual(id,w);
      const listed=async()=>(await directory()).independentWorks.filter(v=>v.workItemId===id);
      const [row]=await listed();
      assert.equal((await listed()).length,1);
      assert.equal(row.source.action,action);
      assert.equal(row.source.workItemId,w);
      assert.equal(row.source.title,(await one('select work_title from artifact_projects where id=$1',w)).work_title);
      assert.deepEqual(row.platforms,['youtube']);
      assert.deepEqual((await rpc(db,'growth_work_canvas',a,businessId,id)).source,row.source);
      for(const [actor,b] of [[randomUUID(),businessId],[a,randomUUID()]])
        assert.equal(await rpc(db,'growth_work_source',actor,b,id),null);
      await db.query('savepoint hide_source');
      await db.query('update artifact_projects set content_deleted_at=now() where id=$1',[w]);
      assert.equal((await listed())[0].source,null);
      assert.equal((await rpc(db,'growth_work_canvas',a,businessId,id)).source,null);
      await db.query('update artifact_projects set content_deleted_at=now() where id=$1',[id]);
      assert.deepEqual(await listed(),[]);
      await db.query('rollback to hide_source');
      const ref=await one('select parent_work_id,parent_version_id,derivation,slot_id,try_id from growth_work_origins where work_item_id=$1',id);
      assert.deepEqual(ref,{parent_work_id:w,parent_version_id:published.versionId,derivation:action,slot_id:null,try_id:null});
      for(const table of ['growth_platform_versions','growth_target_snapshots','growth_publications','opc_content_versions','growth_plan_slots'])
        assert.equal((await db.query('select 1 from '+table+' where work_item_id=$1',[id])).rowCount,0);
      assert.equal((await rpc(db,'growth_target_preparation',a,businessId,id)).targets[0].state,'script');
      const nextTarget=await one('select id from growth_work_targets where work_item_id=$1',id);
      await db.query('savepoint no_root');
      await assert.rejects(write('platform_save',{workItemId:id,businessId,manifestRevision:1,targetId:nextTarget.id,
        targetRevision:1,selectedId:null,action:'final',fields:{title:'无根',body:'不能借用原稿'}}),/GROWTH_SCRIPT_REQUIRED/);
      await db.query('rollback to no_root');
    }
    assert.equal((await stateOf('x')).reason,'published');
    console.log('G03: copy, angle and split keep only approved source pointer, never transfer roots, confirmations, slots or trials');
  } finally {await db.query('rollback');}
  const retained=(await derive(retainedCommand)).workItemId;
  assert.ok((await directory()).independentWorks.some(row=>row.workItemId===retained && row.source.workItemId===w));
  await assert.rejects(review(last,{kind:'work',id:reviewSource.workItemId}),/GROWTH_NOT_FOUND/);
  await xSave('fork',{body:'另起一版'});
  assert.equal((await stateOf('x')).state,'draft');
  assert.equal((await stateOf('x')).publicationId,null);
  console.log('G04: read-only preparation, exact evidence, per-target reasons and new batch');
  assert.deepEqual(await receipt(last),published);
  await assert.rejects(fire(await confirmTarget('x')),/GROWTH_VERSION_CONFLICT/);
  await xSave('final');
  const fresh=(await fire(await confirmTarget('x'))).publicationId;
  assert.notEqual(fresh,last);
  await assert.rejects(write('attach_post',{publicationId:fresh,expectedRevision:1,reason:'测试'}),/GROWTH_NOT_FOUND/);
  assert.equal((await rpc(db,'growth_simulation_receipt',a,businessId,last)).body,'初稿');
  assert.equal((await receipt(fresh)).body,'另起一版');
  console.log('G04: frozen snapshot stays available after explicit fork, no confirmation inheritance');
  for(const project of [w,x.account_project_id]){
    await db.query('begin');
    try{
      await erase(db,{actor:a},'artifact',project);
      for(const table of ['growth_target_snapshots','growth_platform_versions','growth_publications']){
        assert.equal((await db.query('select 1 from '+table+" where work_item_id=$1 and platform='x'",[w])).rowCount,0,table);
      }
      if(project!==w) assert.ok((await one("select count(*)::int n from growth_platform_versions where work_item_id=$1 and platform='instagram'",w)).n>0);
      assert.equal((await one('select deleted from growth_requests where actor_id=$1 and request_id=$2',a,schedule.requestId)).deleted,true);
    } finally {await db.query('rollback');}
  }
  console.log('X01: no orphaned simulations after secondary account or work deletion');
  const target=rows.find(r=>r.scope.platform==='instagram');
  await erase(db,{actor:a},'artifact',ig);
  await assert.rejects(rpc(db,'runtime_session_scope',a,target.id),/CONTENT_ERASED|RUNTIME_SCOPE_DENIED/);
  assert.equal((await one('select content from runtime_scope_material where session_id=$1',target.id)).content,null);
  for(const row of rows.filter(r=>r.id!==target.id)){
    assert.deepEqual((await rpc(db,'runtime_session_scope',a,row.id)).scope,row.scope);
    assert.deepEqual((await one('select content from runtime_scope_material where session_id=$1',row.id)).content,row.content);
  }
  await assert.rejects(open(command),/GROWTH_NOT_FOUND/);
  assert.ok((await directory()).independentWorks.some(row=>row.workItemId===retained));
  await closeAccount(db,{actor:a});
  await assert.rejects(directory(),/GROWTH_NOT_FOUND/);
  assert.equal(await rpc(db,'growth_work_source',a,businessId,retained),null);
  for(const action of ['content','turns','runtime']) await rpc(db,'account_erasure_scrub_'+action,a);
  for(const table of ['growth_platform_versions','growth_target_snapshots','growth_work_targets'])
    assert.equal((await db.query('select 1 from '+table+' where actor_id=$1',[a])).rowCount,0);
  assert.equal(Number(await rpc(db,'account_erasure_body_remaining',a)),0);
  for(let i=0;i<12;i++) await db.query('select account_erasure_local_cleanup($1,true)',[a]);
  for(const table of ['growth_work_origins','growth_work_targets','growth_requests'])
    assert.equal((await db.query('select 1 from '+table+' where actor_id=$1',[a])).rowCount,0);
  console.log('G02/X01 first materials and method, spoofed scopes, direct creation and deletion tombstones');
}

if(process.argv[1]===import.meta.filename){
  const env=await localDb();
  try {await run(env.client);} finally {await env.close();}
}
