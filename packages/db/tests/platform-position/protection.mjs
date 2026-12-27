/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {closeAccount,rpc} from '../erasure-b2a/cases.mjs';
import {brand,hash,original} from './delivery.mjs';

export async function protection(db) {
  const f=await brand(db);
  const {actor:a,business:b,first,yt,ig}=f;
  const query=(change={action:'read'})=>rpc(db,'growth_position_preview',a,{businessId:b,change});
  const prepare=async change=>({businessId:b,requestId:randomUUID(),change,previewHash:(await query(change)).previewHash});
  const submit=async p=>{
    await db.query('set role service_role');
    try { return await rpc(db,'growth_position_confirm',a,p); } finally { await db.query('reset role'); }
  };
  const commit=async change=>submit(await prepare(change));
  const level=l=>db.query('update profiles set membership_level=$2 where id=$1',[a,l]);
  const receipt=p=>rpc(db,'growth_position_receipt',a,b,p.requestId);
  for(const role of ['anon','authenticated']) {
    await db.query('set role '+role);
    try {
      await assert.rejects(query(),/permission denied/);
      await assert.rejects(db.query('select * from growth_strategy_bindings'),/permission denied/);
    } finally { await db.query('reset role'); }
  }
  const other=await brand(db);
  await assert.rejects(rpc(db,'growth_position_preview',other.actor,{businessId:b,change:{action:'read'}}),/GROWTH_NOT_FOUND/);
  const b2=randomUUID();
  await db.query("insert into opc_businesses(id,actor_id,name) values($1,$2,'Other')",[b2,a]);
  await db.query('begin');
  try {
    await db.query("insert into artifact_requests values($1,gen_random_uuid(),$2,'opc_account_inherit',$3,'{}')",
      [f.project,first.roundId??(await db.query('select round_id from artifact_versions where id=$1',[first.versionId])).rows[0].round_id,
        {sourceVersionId:first.versionId}]);
    assert.equal(await rpc(db,'opc_source_allowed',a,first.versionId),false);
  } finally { await db.query('rollback'); }
  await level('gold');
  const enable=await prepare({action:'enable'});
  await submit(enable);
  await db.query(`insert into social_connections(actor_id,business_id,account_project_id,role,source,platform,provider_account_id,status,
    consent_read,consent_publish,provider_can_publish,display_hint) values($1,$2,$3,'own','postforme','instagram',$4,'connected',
    true,false,false,'Imported')`,[a,b,ig,randomUUID()]);
  const authorized={action:'profile',accountId:ig,profile:{readName:true}};
  const update=await prepare(authorized);
  await db.query('update social_connections set consent_read=false where actor_id=$1',[a]);
  await assert.rejects(submit(update),/GROWTH_NOT_FOUND/);
  await db.query('update social_connections set consent_read=true where actor_id=$1',[a]);
  await commit(authorized);
  const imported=(await query()).accounts.find(x=>x.id===ig);
  assert.equal(imported.name,'Imported');
  assert.equal(imported.sources.name.kind,'authorized');
  await commit({action:'profile',accountId:yt,profile:{suggest:true}});
  assert.equal((await query()).accounts.find(x=>x.id===yt).sources.bio.kind,'simulated');
  await assert.rejects(rpc(db,'opc_account_strategy_begin',a,ig,randomUUID()),/OPC_VERSION_CONFLICT/);
  const before=await prepare({action:'add',account:'test2',platform:'x'});
  await commit({action:'add',account:'test3',platform:'tiktok'});
  await assert.rejects(submit(before),/GROWTH_VERSION_CONFLICT/);
  await assert.rejects(query({action:'brand',sourceId:other.first.versionId,include:[]}),/GROWTH_POSITIONING_REQUIRED/);
  await assert.rejects(query({action:'profile',accountId:other.ig,profile:{name:'B'}}),/GROWTH_NOT_FOUND/);
  await assert.rejects(commit({action:'profile',accountId:ig,profile:{name:'fake',sources:{}}}),/GROWTH_INPUT_INVALID/);
  await db.query("update growth_requests set created_at=now()-interval '32 days' where actor_id=$1",[a]);
  const next=await f.revise();
  for(const payload of [{},{positionTicket:randomUUID()}]) {
    await assert.rejects(rpc(db,'report_final_snapshot',a,f.project,next.round,payload,{}),/REPORT_EXECUTION_REQUIRED/);
  }
  const req=await prepare({action:'publish',executionId:next.execution,revision:0,bodyHash:hash(original),include:[]});
  await level('free');
  await assert.rejects(commit({action:'profile',accountId:yt,profile:{name:'expired'}}),/REPORT_MEMBERSHIP_REQUIRED/);
  const saved=await submit(req);
  assert.deepEqual(await receipt(req),saved);
  assert.deepEqual(await submit(req),saved);
  assert.notEqual(saved.brandId,first.versionId);
  const now=await query();
  assert.equal(now.brandId,saved.brandId);
  assert.ok(now.accounts.every(ac=>ac.active && ac.sourceId===saved.brandId));
  assert.equal((await receipt(enable)).applied,2);
  await assert.rejects(rpc(db,'growth_position_receipt',a,b2,req.requestId),/GROWTH_NOT_FOUND/);
  await closeAccount(db,{actor:a});
  await assert.rejects(receipt(req),/GROWTH_NOT_FOUND/);
  await db.query('select account_erasure_scrub_content($1)',[a]);
  await db.query('select account_erasure_scrub_turns($1)',[a]);
  await db.query('select account_erasure_scrub_runtime($1)',[a]);
  assert.equal(Number(await rpc(db,'account_erasure_body_remaining',a)),0);
  for(let i=0;i<12;i++)await db.query('select account_erasure_local_cleanup($1,true)',[a]);
  for(const table of ['growth_strategy_bindings','growth_account_profile_versions','growth_requests'])
    assert.equal((await db.query('select 1 from '+table+' where actor_id=$1',[a])).rowCount,0);
  console.log('X01/X02 • privileges, cycle rejection, stale add, paid report after expiry and 32-day receipt');
}
