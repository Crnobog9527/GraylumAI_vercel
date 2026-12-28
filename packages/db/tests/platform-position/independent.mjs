/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {rpc} from '../erasure-b2a/cases.mjs';
import {brand} from './delivery.mjs';

export async function independent(db) {
  const {actor:a,business:businessId,first,ig,yt,session}=await brand(db);
  const preview=change=>rpc(db,'growth_position_preview',a,{businessId,change});
  const apply=async change=>{
    const {previewHash}=await preview(change);
    await db.query('set role service_role');
    try {return await rpc(db,'growth_position_confirm',a,{businessId,change,previewHash,requestId:randomUUID()});}
    finally {await db.query('reset role');}
  };
  const current=async()=>(await preview({action:'read'})).accounts.find(x=>x.id===ig);
  await db.query("update profiles set membership_level='gold' where id=$1",[a]);
  await apply({action:'enable'});
  const {step,field,schema}=(await current()).fields[0];
  const edit=value=>apply({action:'bind',accountId:ig,mode:'independent',reviewed:true,
    overrides:{fields:[{step,field,schema,value}]}});
  // Editing an independent account never creates another level of cross-project recursion.
  // Pass the 64-level guard and check both the immutable root and the number of origins.
  for(let i=1;i<=65;i++) {
    await edit('独立稿 '+i);
    if(i===2||i===21||i>=64) {
      const ac=await current();
      assert.ok(ac.active);
      assert.equal(ac.rootId,first.versionId);
      assert.equal(ac.fields[0].value,'独立稿 '+i);
      const rows=await db.query(`select q.root_source_version_id,v.version from opc_account_strategy_drafts q
        join opc_drafts d using(draft_id) join artifact_versions v on v.id=q.base_source_version_id
        join artifact_requests h on h.project_id=d.project_id and h.action='opc_account_inherit'
        where q.account_project_id=$1 and q.ownership='revision'`,[ig]);
      assert.deepEqual(rows.rows,[{root_source_version_id:first.versionId,version:i}]);
    }
  }
  await apply({action:'profile',accountId:yt,profile:{bio:'另一平台'}});
  const last=await current();
  await apply({action:'undoBinding',accountId:ig,bindingId:last.bindingId});
  const restored=await current();
  assert.equal(restored.fields[0].value,'独立稿 64');
  assert.equal(restored.bindingSeq,last.bindingSeq+1);
  assert.notEqual(restored.sourceId,last.sourceId);
  await edit('撤销之后');
  assert.equal((await current()).fields[0].value,'撤销之后');
  // A long series of edits must still depend on the original permission.
  const after=await current();
  await rpc(db,'content_erasure_mark_session',a,session);
  assert.equal(await rpc(db,'growth_position_valid',a,businessId,ig,after.bindingId),false);
  console.log('PASS 65 independent edits, one root, sibling, undo, next edit, invalidated ancestry');
}
