/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
import assert from 'node:assert/strict';
import {randomUUID,createHash} from 'node:crypto';
import {rpc} from '../erasure-b2a/cases.mjs';
import {seed} from '../report-finalization/cases.mjs';
import {insertReportTurn} from '../report-finalization/turn-seed.mjs';
import {erase} from '../content-erasure/cases.mjs';

export const original='## One\nOriginal confirmed facts.\n## Two\nKnown limitations.';
export const hash=body=>createHash('sha256').update(body).digest('hex');

export async function brand(db,extra={},definitions) {
  const f=await seed(db,'complete',0,{},null,definitions??[
    {id:'intro',title:'定位',profileKey:'summary',required:true,value:'Original confirmed facts.'},
    {id:'extra',title:'方向',profileKey:'topic',required:false,value:'细节'},
  ]), business=randomUUID();
  await db.query("insert into opc_businesses(id,actor_id,name) values($1,$2,'B')",[business,f.actor]);
  await db.query('insert into opc_draft_businesses(draft_id,business_id) values($1,$2)',[f.draft,business]);
  const finish=(execution,target,request=randomUUID())=>rpc(db,'report_account_finalize',
    f.actor,execution,request,0,hash(original),null,target);
  const fields={summary:'Original confirmed facts.',...extra};
  const body=original+'\n\n```graylum-report-data\n'+Object.entries(fields).map(([field,value])=>JSON.stringify({v:1,field,value})).join('\n')+'\n```';
  await db.query("update session_messages set content=$2,content_hash=encode(sha256(convert_to($2,'utf8')),'hex') where session_id=$1",[f.session,body]);
  const data={dataVersion:1,validatedAt:new Date().toISOString(),dropped:[],textEdited:[],
    data:fields,bodyHash:hash(body)};
  const first=await rpc(db,'report_account_finalize',f.actor,f.execution,randomUUID(),0,hash(body),data,
    {kind:'new',platform:'youtube',account:'yt'});
  const yt=first.destinationId;
  const add=async platform=>(await rpc(db,'publish_monitor_account_add',f.actor,business,platform,platform)).accountProjectId;
  const ig=await add('instagram');
  const revise=async()=>{
    const round=randomUUID(), execution=randomUUID();
    const prev=(await db.query('select round_id from opc_drafts where draft_id=$1',[f.draft])).rows[0].round_id;
    await rpc(db,'opc_revise',f.actor,f.draft,round,prev);
    const source=await rpc(db,'report_source',f.actor,f.session,f.project,round);
    await insertReportTurn(db,{actor:f.actor,session:f.session,request:execution,body:original,
      spec:{version:1,projectId:f.project,roundId:round,snapshotHash:source.snapshotHash,
        packageHash:'b'.repeat(64),workflowHash:'c'.repeat(64),templateHash:'d'.repeat(64),
        evidenceIds:[],sections:['One','Two'],maxCharacters:12000}});
    return {execution,round};
  };
  return {...f,business,finish,first,yt,ig,add,revise};
}

export async function delivery(db) {
  const {actor,project,draft,finish,first,yt,ig,revise}=await brand(db);
  const target=async()=>{
    const choices=await rpc(db,'report_account_choices',actor,draft);
    const {projectId,revision,uiRevision}=choices.accounts.find(x=>x.projectId===yt);
    return {kind:'existing',projectId,revision,uiRevision};
  };
  const next=await revise(); // A1. Same brand project, new published round.
  const req=randomUUID(),pick=await target();
  const second=await finish(next.execution,pick,req); // A2. Deliver to the existing account.
  assert.equal(second.version,2);
  assert.equal((await finish(next.execution,pick,req)).versionId,second.versionId);
  assert.equal(await rpc(db,'opc_source_allowed',actor,second.versionId),true);
  assert.equal((await db.query('select source_version_id from opc_accounts where project_id=$1',[ig])).rows[0].source_version_id,first.versionId);
  assert.equal((await db.query('select * from opc_account_strategy_drafts where draft_id=$1',[draft])).rowCount,0);
  const scope=await rpc(db,'content_erasure_scope',actor,'artifact',yt);
  assert.ok(!scope.projects.includes(project));
  await erase(db,{actor},'artifact',yt);
  for(const v of [first,second]) assert.equal(await rpc(db,'opc_source_allowed',actor,v.versionId),true);
  console.log('A1/A2 • repeat delivery, selective erasure and sibling source');
}
