/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {rpc} from '../erasure-b2a/cases.mjs';
import {brand} from './delivery.mjs';

export async function strategy(db) {
  const keys={cadence:'content',profile_kit:'accountKit',offer:'funnel',difference:'positioning',feasibility:'goal',audience:'audience'};
  const original={accountKit:{name:'旧名称',bio:'旧简介'},content:{cadence:'旧频率'},funnel:[{offer:'旧产品'}],
    positioning:{statement:'旧定位'},goal:{feasibility:'conditional'},audience:{core:'旧受众'},
    platforms:[{platform:'Instagram'}],topics:[{title:'保留'}]};
  const defs=[...Object.keys(keys),'unmapped'].map((id,i)=>({id,title:id,profileKey:id,required:i===0,value:'原值'}));
  const {actor:a,business:businessId,first}=await brand(db,original,defs);
  const preview=change=>rpc(db,'growth_position_preview',a,{businessId,change});
  const apply=async (change,previewHash)=>{
    await db.query('set role service_role');
    try {return await rpc(db,'growth_position_confirm',a,{businessId,change,previewHash,requestId:randomUUID()});}
    finally {await db.query('reset role');}
  };
  await db.query("update profiles set membership_level='gold' where id=$1",[a]);
  const start={action:'enable'};
  await apply(start,(await preview(start)).previewHash);
  const view=await preview({action:'read'});
  for(const {step,field,schema} of view.fields) {
    const change={action:'brand',sourceId:first.versionId,include:[],reviewed:true,
      overrides:{fields:[{step,field,schema,value:'新值'}]}};
    const p=await preview(change);
    const expected=field==='unmapped'?[]:[keys[field]];
    assert.equal(p.proposal.needsReview,field==='unmapped');
    assert.deepEqual(p.proposal.textEdited,expected);
    const saved=await apply(change,p.previewHash);
    const stored=await rpc(db,'opc_strategy_data',saved.brandId);
    assert.equal((await rpc(db,'opc_profile',saved.brandId))[field].value,'新值');
    assert.deepEqual(stored.textEdited,expected);
    for(const [name,value] of Object.entries(original)) assert.deepEqual(stored.data[name],value);
  }
  console.log('PASS profile keys, independent strategy flags, unknown key review, unchanged plan inputs');
}
