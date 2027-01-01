/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {Client} from 'pg';
import {localDb,read} from '../runtime-view-perf/local-db.mjs';
import {rpc,closeAccount} from '../erasure-b2a/cases.mjs';
import {erase} from '../content-erasure/cases.mjs';
import {conversationDeletion,replayRaces} from './replays.mjs';
import {brand} from '../platform-position/delivery.mjs';
import {checkAccess} from '../open-grants/list.mjs';

export async function run(db) {
  await db.query(read('packages/db/tests/erasure-b2a/fixture.sql'));
  await db.query(read('packages/db/tests/content-erasure/fixture.sql')
    .replace("gen_random_uuid(),'{}',repeat('b'",`gen_random_uuid(),'{"files":[{"path":"report.md"}]}',repeat('b'`));
  const {actor:a,business:businessId,ig,yt,add,session}=await brand(db);
  const identify=client=>client.query("select set_config('request.jwt.claim.sub',$1,false)",[a]);
  await identify(db);
  const tt=await add('tiktok');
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
      // The server is allowed: creating here would use up this request, so only the exact grant is checked below.
      if(role!=='service_role') await assert.rejects(open(stale),/permission denied/);
      for(const table of ['growth_work_origins','growth_work_targets']) await assert.rejects(db.query('select * from '+table),/permission denied/);
    } finally { await db.query('reset role'); }
  }
  await checkAccess(db,['growth_work_create','growth_work_preview']);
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
  const target=rows.find(r=>r.scope.platform==='instagram');
  await erase(db,{actor:a},'artifact',ig);
  await assert.rejects(rpc(db,'runtime_session_scope',a,target.id),/CONTENT_ERASED|RUNTIME_SCOPE_DENIED/);
  assert.equal((await one('select content from runtime_scope_material where session_id=$1',target.id)).content,null);
  for(const row of rows.filter(r=>r.id!==target.id)){
    assert.deepEqual((await rpc(db,'runtime_session_scope',a,row.id)).scope,row.scope);
    assert.deepEqual((await one('select content from runtime_scope_material where session_id=$1',row.id)).content,row.content);
  }
  await assert.rejects(open(command),/GROWTH_NOT_FOUND/);
  await closeAccount(db,{actor:a});
  for(const action of ['content','turns','runtime']) await rpc(db,'account_erasure_scrub_'+action,a);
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
