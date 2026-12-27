/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
import {randomUUID} from 'node:crypto';
import {readdirSync} from 'node:fs';
import assert from 'node:assert/strict';
import {rpc} from '../erasure-b2a/cases.mjs';
import {erase} from '../content-erasure/cases.mjs';
import {read} from '../runtime-view-perf/local-db.mjs';
import {brand} from './delivery.mjs';

export async function legacy(db) {
  const f=await brand(db);
  const {actor:a,business:b,draft,yt,ig,project}=f;
  const deliver=async id=>{
    const next=await f.revise();
    const options=await rpc(db,'report_account_choices',a,draft);
    const {projectId,revision,uiRevision}=options.accounts.find(x=>x.projectId===id);
    return f.finish(next.execution,{kind:'existing',projectId,revision,uiRevision});
  };
  const second=await deliver(ig),third=await deliver(yt);
  // Legacy receipt was also a "current" strategy draft. The account kept v3, the brand kept v2.
  await db.query('update opc_businesses set current_source_version_id=$2 where id=$1',[b,second.versionId]);
  await db.query(`insert into opc_account_strategy_drafts(account_project_id,draft_id,actor_id,root_source_version_id,
    base_source_version_id,base_account_revision) values($1,$2,$3,$4,$5,1)`,[yt,draft,a,f.first.versionId,third.versionId]);
  const scoped=await rpc(db,'content_erasure_scope',a,'artifact',yt);
  assert.ok(!scoped.projects.includes(f.project));
  assert.ok(scoped.affectedSources.some(x=>x.kind==='reference' && x.id===f.project));
  const file=readdirSync(new URL('../../migrations/',import.meta.url)).find(x=>/^\d{4}_platform_position\.sql$/.test(x));
  const sql=read('packages/db/migrations/'+file);
  const inventory=(change={action:'read'})=>rpc(db,'growth_position_preview',a,{businessId:b,change});
  const confirm=async change=>{
    const {previewHash}=await inventory(change);
    await db.query('set role service_role');
    try {return await rpc(db,'growth_position_confirm',a,{businessId:b,requestId:randomUUID(),previewHash,change});}
    finally{await db.query('reset role');}
  };
  for(let i=0;i<2;i++){
    await db.query(sql);
    const state=await inventory();
    assert.deepEqual((await db.query('select ownership,current from opc_account_strategy_drafts where draft_id=$1',[draft])).rows,
      [{ownership:'delivery',current:false}]);
    assert.equal(state.accounts.find(x=>x.id===yt).reason,'unknown');
    assert.equal(state.accounts.find(x=>x.id===ig).mode,'follow');
    assert.equal(state.brandId,second.versionId);
  }
  await db.query("update profiles set membership_level='gold' where id=$1",[a]);
  assert.equal((await confirm({action:'enable'})).applied,1);
  // A newer published round in the same project must not make the pinned brand version unusable.
  const handoff=async (id,platform,version)=>{
    const {revision,account_key:account}=(await db.query('select revision,account_key from opc_accounts where project_id=$1',[id])).rows[0];
    const planVersion=(await db.query('select coalesce(max(version),0) n from opc_plans where draft_id=$1',[draft])).rows[0].n;
    const day=(await db.query('select current_date::text as day')).rows[0].day;
    const {planId}=await rpc(db,'opc_save_plan',a,draft,randomUUID(),planVersion,version,JSON.stringify([
      {id:randomUUID(),title:'旧入口选题',brief:'按已确认定位取材',day,platform,account,contentType:'image_text'},
    ]));
    await db.query('set role service_role');
    try {
      const [item]=await rpc(db,'opc_handoff_b1',a,draft,randomUUID(),planId,JSON.stringify([{platform,account,expectedRevision:revision}]));
      assert.equal(item.projectId,id);
    } finally { await db.query('reset role'); }
  };
  const topic=await rpc(db,'opc_chat_plan',a,ig,draft,second.versionId,null,randomUUID(),'按当前品牌定稿排选题');
  assert.equal((await db.query('select source_version_id from opc_topic_workspaces where session_id=$1',[topic]))
    .rows[0].source_version_id,second.versionId);
  await assert.rejects(rpc(db,'opc_chat_plan',a,yt,draft,third.versionId,null,randomUUID(),'待确认'),/OPC_TOPIC_SOURCE_CHANGED/);
  await handoff(ig,'instagram',second.versionId);
  const restored=await confirm({action:'brand',sourceId:third.versionId,include:[]});
  assert.notEqual(restored.brandId,third.versionId);
  assert.equal(restored.applied,1);
  assert.equal((await inventory()).accounts.find(x=>x.id===yt).sourceId,third.versionId);
  await confirm({action:'bind',mode:'follow',accountId:yt});
  const before=await inventory();
  await db.query(sql);
  assert.deepEqual(await inventory(),before);
  const scope=await rpc(db,'content_erasure_scope',a,'artifact',yt);
  assert.ok(!scope.projects.includes(project));
  await erase(db,{actor:a},'artifact',yt);
  assert.equal(await rpc(db,'opc_source_allowed',a,restored.brandId),true);
  assert.equal((await inventory()).accounts.find(x=>x.id===ig).active,true);
  await handoff(ig,'instagram',restored.brandId);
  await confirm({action:'add',platform:'linkedin',account:'local.legacy'});
  const linked=(await inventory()).accounts.find(x=>x.platform==='linkedin');
  await handoff(linked.id,'linkedin',restored.brandId);
  console.log('F02 / X03 • old delivery, pinned v2, unknown v3, restoration, replay over live bindings, sibling after erasure');
}
