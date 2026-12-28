/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {rpc} from '../erasure-b2a/cases.mjs';
import {erase} from '../content-erasure/cases.mjs';
import {seed} from '../report-finalization/cases.mjs';
import {insertReportTurn} from '../report-finalization/turn-seed.mjs';
import {brand,hash,original} from './delivery.mjs';

export async function make(db) {
  const f=await brand(db),{actor:a,business:businessId}=f;
  await db.query("update profiles set membership_level='gold' where id=$1",[a]);
  const read=(change={action:'read'})=>rpc(db,'growth_position_preview',a,{businessId,change});
  const apply=async change=>{
    const {previewHash}=await read(change);
    await db.query('set role service_role');
    try {return await rpc(db,'growth_position_confirm',a,{businessId,requestId:randomUUID(),previewHash,change});}
    finally {await db.query('reset role');}
  };
  return {...f,read,apply};
}
const enable={action:'enable'};
async function recovery(db,kind) {
  const {actor,module,skill,revision,base,business,project,session,read,apply,yt,first}=await make(db);
  await apply(enable);
  await apply({action:'profile',accountId:yt,profile:{suggest:true}});
  const s=await seed(db,'complete',0,{},{actor,module,skill,revision,base},
    [{id:'intro',title:'定位',profileKey:'summary',required:true,value:'新定位'}]);
  await db.query('insert into opc_draft_businesses(draft_id,business_id) values($1,$2)',[s.draft,business]);
  if(kind==='session') await rpc(db,'content_erasure_mark_session',actor,session);
  else await erase(db,{actor},'artifact',project);
  const inv=await read();
  assert.ok(inv.brandUnavailable);
  assert.deepEqual(inv.fields,[]);
  assert.ok(!JSON.stringify(inv).includes('Original confirmed facts.'));
  const {brandId}=await apply({action:'publish',executionId:s.execution,revision:0,bodyHash:hash(original),include:[]});
  assert.notEqual(brandId,first.versionId);
  assert.equal((await read()).brandId,brandId);
  await apply({action:'bind',accountId:yt,mode:'follow'});
  const account=(await read()).accounts.find(x=>x.id===yt);
  assert.ok(account.active);
  assert.equal(account.sourceId,brandId);
  assert.equal(account.bio,'');
}
export async function finishLegacy(db,f,draftId,d) {
  const {actor,ig}=f;
  const source=await rpc(db,'report_source',actor,d.session_id,d.project_id,d.round_id);
  const execution=randomUUID();
  await insertReportTurn(db,{actor,session:d.session_id,request:execution,body:original,
    spec:{version:1,projectId:d.project_id,roundId:d.round_id,snapshotHash:source.snapshotHash,
      packageHash:'b'.repeat(64),workflowHash:'c'.repeat(64),templateHash:'d'.repeat(64),
      evidenceIds:[],sections:['One','Two'],maxCharacters:12000}});
  const c=(await rpc(db,'report_account_choices',actor,draftId)).accounts.find(x=>x.projectId===ig);
  return f.finish(execution,{kind:'existing',projectId:ig,revision:c.revision,uiRevision:c.uiRevision});
}

async function editAfterHandoff(db) {
  const f=await make(db),{actor,ig,read,apply,first}=f;
  const {draftId}=await rpc(db,'opc_account_strategy_begin',actor,ig,randomUUID());
  const [d]=(await db.query('select * from opc_drafts where draft_id=$1',[draftId])).rows;
  const {versionId}=await finishLegacy(db,f,draftId,d);
  const {revision,account,day}=(await db.query(`select revision,account_key as account,current_date::text as day
    from opc_accounts where project_id=$1`,[ig])).rows[0];
  const platform='instagram';
  const items=[{id:randomUUID(),title:'选题',brief:'说明',day,platform,account,contentType:'image_text'}];
  const {planId}=await rpc(db,'opc_save_plan',actor,draftId,randomUUID(),0,versionId,JSON.stringify(items));
  await db.query('set role service_role');
  try {
    await rpc(db,'opc_handoff_b1',actor,draftId,randomUUID(),planId,JSON.stringify([{platform,account,expectedRevision:revision}]));
  } finally {await db.query('reset role');}
  await apply(enable);
  const current=async()=>(await read()).accounts.find(x=>x.id===ig);
  const before=await current();
  assert.equal(before.mode,'independent');
  assert.equal(before.sourceId,versionId);
  const {step,field,schema}=before.fields[0];
  const change={action:'bind',accountId:ig,mode:'independent',reviewed:true,
    overrides:{fields:[{step,field,schema,value:'修改后的独立定位'}]}};
  const {previewHash}=await read(change);
  // Only the known lag may be repaired. A future base revision must still fail.
  await db.query('begin');
  try {
    const lag=await db.query(`update opc_account_strategy_drafts q set base_account_revision=a.revision+1
      from opc_accounts a where a.project_id=q.account_project_id and q.draft_id=$1
      and q.current and q.base_account_revision<a.revision`,[draftId]);
    assert.equal(lag.rowCount,1);
    await db.query('set local role service_role');
    await assert.rejects(rpc(db,'growth_position_confirm',actor,{businessId:f.business,requestId:randomUUID(),previewHash,change}),
      /GROWTH_VERSION_CONFLICT/);
  } finally {await db.query('rollback');}
  await apply(change);
  const after=await current();
  assert.ok(after.active);
  assert.equal(after.fields[0].value,'修改后的独立定位');
  assert.notEqual(after.sourceId,versionId);
  assert.equal(after.rootId,first.versionId);
  const existing=await db.query('select source_version_id from opc_items where plan_id=$1',[planId]);
  assert.deepEqual(existing.rows,[{source_version_id:versionId}]);
}

async function unfinished(db) {
  const f=await make(db),{actor,ig,read,apply}=f;
  const {draftId}=await rpc(db,'opc_account_strategy_begin',actor,ig,randomUUID());
  await assert.rejects(read(enable),/GROWTH_POSITIONING_REQUIRED/);
  const [d]=(await db.query('select * from opc_drafts where draft_id=$1',[draftId])).rows;
  await db.query('begin');
  try {
    await erase(db,{actor},'artifact',d.project_id);
    assert.ok((await read()).accounts.every(x=>!x.pendingDraftId));
    assert.equal((await apply(enable)).applied,2);
  } finally {await db.query('rollback');}
  await finishLegacy(db,f,draftId,d);
  await apply(enable);
  await assert.rejects(rpc(db,'opc_revise',actor,draftId,randomUUID(),d.round_id),/OPC_VERSION_CONFLICT/);
  await erase(db,{actor},'artifact',f.project);
  await db.query("update opc_account_strategy_drafts set ownership='unresolved' where account_project_id=$1",[ig]);
  const scope=await rpc(db,'content_erasure_scope',actor,'artifact',ig);
  assert.ok(scope.projects.includes(d.project_id) && !scope.projects.includes(f.project));
  await erase(db,{actor},'artifact',ig);
}
async function review(db) {
  const f=await make(db),{actor,draft,read,apply,business,first}=f;
  await apply(enable);
  const revisionId=randomUUID();
  const proposal=await rpc(db,'report_revision',actor,draft,'propose',revisionId,null,first.versionId,
    original+'\n评审修订',{s:{intro:'评审后的定位'}},null);
  assert.equal(proposal.positionBusinessId,business);
  await assert.rejects(rpc(db,'report_revision',actor,draft,'apply',randomUUID(),revisionId,null,null,null,
    proposal.diffHash),/REPORT_POSITION_PREVIEW_REQUIRED/);
  const change={action:'review',revisionId,draftId:draft,diffHash:proposal.diffHash};
  await assert.rejects(read({...change,diffHash:'0'.repeat(64)}),/GROWTH_VERSION_CONFLICT/);
  const requestId=randomUUID();
  const attempt=previewHash=>rpc(db,'growth_position_confirm',actor,{businessId:business,change,requestId,previewHash});
  const stale=await read(change);
  await apply({action:'profile',accountId:f.ig,profile:{name:'新名字'}});
  await db.query("update profiles set membership_level='free' where id=$1",[actor]);
  await assert.rejects(attempt(stale.previewHash),/GROWTH_VERSION_CONFLICT/);
  const {previewHash}=await read(change);
  const saved=await attempt(previewHash);
  assert.deepEqual(await attempt(previewHash),saved);
  assert.ok((await read()).accounts.every(ac=>ac.active && ac.sourceId===saved.brandId));
  assert.equal((await read()).fields[0].value,'评审后的定位');
  await assert.rejects(read(change),/REPORT_REVISION_DECIDED/);
}
async function workflow(db) {
  const {actor,project,business,apply,read}=await make(db);
  await apply(enable);
  const draftId=await rpc(db,'bill2_create_draft',actor),pid=randomUUID(),roundId=randomUUID(),sid=randomUUID(),conf=randomUUID();
  await db.query(`insert into artifact_projects(id,actor_id,module_id,skill_id,account)
    select $1,actor_id,module_id,skill_id,$2 from artifact_projects where id=$3`,[pid,'test-'+pid,project]);
  await db.query(`insert into artifact_rounds(id,project_id,revision_id,package_hash,workflow,workflow_hash,template_hash,steps)
    select $1,$2,revision_id,package_hash,workflow-'reportGeneration',workflow_hash,template_hash,
    jsonb_set(steps,'{s,confirmationId}',to_jsonb($3::uuid)) from artifact_rounds where project_id=$4`,[roundId,pid,conf,project]);
  await db.query(`insert into artifact_confirmations(id,round_id,step_id,version,review_version,body,evidence_ids)
    values($1,$2,'s',1,0,'CONFIRMED_FIELDS_UNCHANGED','[]')`,[conf,roundId]);
  await db.query(`insert into runtime_sessions(id,actor_id,scope,start_request_id,start_payload)
    values($1,$2,$3,$4,'{}')`,[sid,actor,{kind:'positioning_draft',draftId},randomUUID()]);
  await db.query(`insert into opc_drafts select $1,actor_id,$2,$3,$4,gen_random_uuid(),registration,'mentor'
    from opc_drafts where project_id=$5`,[draftId,pid,roundId,sid,project]);
  await db.query('insert into opc_draft_businesses(draft_id,business_id) values($1,$2)',[draftId,business]);
  assert.equal((await rpc(db,'opc_query',actor,draftId)).positionBusinessId,business);
  const change={action:'workflow',draftId,roundId,expectedSteps:{s:{version:1,reviewVersion:0}}};
  await assert.rejects(read({...change,expectedSteps:{}}),/GROWTH_VERSION_CONFLICT/);
  await db.query("update profiles set membership_level='free' where id=$1",[actor]);
  await assert.rejects(read({...change,include:[randomUUID()]}),/GROWTH_INPUT_INVALID/);
  const saved=await apply(change);
  assert.ok((await read()).accounts.every(ac=>ac.active && ac.sourceId===saved.brandId));
}
export async function recoveryCases(db) {
  for(const test of [review,workflow,unfinished,editAfterHandoff]) { await test(db); console.log('PASS '+test.name); }
  for(const kind of ['artifact','session']) { await recovery(db,kind); console.log('PASS recovery '+kind); }
}
