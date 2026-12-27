/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
import {handoff} from './handoff.mjs';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {rpc} from '../erasure-b2a/cases.mjs';
import {brand} from './delivery.mjs';

export async function platforms(db) {
  const f=await brand(db);
  const {actor:a,business,first,yt,ig,add}=f;
  const tt=await add('tiktok');
  await add('linkedin');
  const service=async (name,...args)=>{
    await db.query('set role service_role');
    try { return await rpc(db,name,a,...args); } finally { await db.query('reset role'); }
  };
  const read=(change={action:'read'})=>service('growth_position_preview',{businessId:business,change});
  const prepare=async change=>({businessId:business,requestId:randomUUID(),change,previewHash:(await read(change)).previewHash});
  const submit=p=>service('growth_position_confirm',p);
  const apply=async change=>submit(await prepare(change));
  const get=async id=>(await read()).accounts.find(ac=>ac.id===id);
  const level=l=>db.query('update profiles set membership_level=$2 where id=$1',[a,l]);
  const start=await prepare({action:'enable'});
  await assert.rejects(submit(start),/REPORT_MEMBERSHIP_REQUIRED/);
  await level('gold');
  const done=await submit(start);
  assert.equal(done.applied,4);
  assert.deepEqual(await submit(start),done);
  await assert.rejects(submit({...start,previewHash:'other'}),/GROWTH_REQUEST_REUSED/);
  assert.equal((await get(ig)).mode,'follow');
  const profile=async (accountId,profile)=>apply({action:'profile',accountId,profile});
  await profile(tt,{name:'本地测试',bio:'独立简介',assignment:'primary',directions:['s.extra']});
  await profile(tt,{bio:'短版'});
  const p=await get(tt);
  await apply({action:'undoProfile',accountId:tt,profileId:p.profileId});
  assert.equal((await get(tt)).bio,'独立简介');
  assert.equal((await get(ig)).bio,'');
  const rename=async name=>rpc(db,'opc_account_ui_change',a,randomUUID(),tt,(await get(tt)).uiRevision,name);
  await rename('旧入口名称');
  assert.equal((await get(tt)).name,'旧入口名称');
  const {fields}=await read();
  const override=(i,value)=>{
    const {step,field,schema}=fields[i];
    return {step,field,schema,value};
  };
  const adapt={action:'bind',mode:'adapt',accountId:ig,reviewed:true,overrides:{fields:[override(1,'')]}};
  await apply(adapt);
  const independent={action:'bind',mode:'independent',accountId:tt,reviewed:true,overrides:{fields:[override(0,'保留')] }};
  await apply(independent);
  const own=await get(tt);
  assert.equal(own.rootId,first.versionId);
  assert.equal(own.mode,'independent');
  await apply({action:'bind',mode:'follow',accountId:tt});
  const undo={action:'undoBinding',accountId:tt,bindingId:(await get(tt)).bindingId};
  await apply(undo);
  assert.equal((await get(tt)).sourceId,own.sourceId);
  await assert.rejects(prepare(undo),/GROWTH_VERSION_CONFLICT/);
  await assert.rejects(prepare({...adapt,overrides:{fields:[{...override(1,'test'),field:'missing'}]}}),/GROWTH_POSITIONING_REQUIRED/);
  await assert.rejects(prepare({action:'profile',accountId:tt,profile:{readName:true}}),/GROWTH_NOT_FOUND/);
  const edit={action:'brand',sourceId:first.versionId,include:[ig,tt],reviewed:true,
    overrides:{fields:[override(0,'新方向')],paragraphs:[{before:'Original confirmed facts.',after:'新方向'}]}};
  const stale=await prepare(edit);
  await rename('外部变化');
  await assert.rejects(submit(stale),/GROWTH_VERSION_CONFLICT/);
  assert.equal((await read()).brandId,first.versionId);
  const second=await apply(edit);
  assert.equal(second.applied,4);
  assert.notEqual(second.brandId,first.versionId);
  assert.equal((await get(yt)).sourceId,second.brandId);
  const adapted=await get(ig);
  assert.equal(adapted.fields[1].value,'');
  assert.equal(adapted.fields[0].value,'新方向');
  assert.equal((await get(tt)).sourceId,own.sourceId);
  assert.equal((await get(tt)).rootId,first.versionId);
  assert.equal((await get(tt)).basisId,second.brandId);
  assert.equal((await rpc(db,'opc_profile',adapted.sourceId)).summary.value,'新方向');
  assert.equal((await rpc(db,'opc_strategy_data',adapted.sourceId)).data.summary,'新方向');
  assert.match(await rpc(db,'opc_source_material',adapted.sourceId,''),/新方向/);
  await handoff(db,f,read,service,prepare,submit);
  console.log('F01–F03 • mixed modes, membership, replay, stale edit, selective rebasing, profile history');
}
