// Copyright (c) 2027 Grayscale Luminary LLC. All rights reserved.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { rpc } from '../erasure-b2a/cases.mjs';

export async function firstPlatforms(c, tab, actor, draft, intake, parse, workspace) {
  const {businessId,projectId,moduleId,skillId,roundId,expected}=draft;
  const request=randomUUID();
  const publish=db=>rpc(db,'growth_publish_first_position',actor,moduleId,skillId,projectId,roundId,request,expected);
  const call=(name,...args)=>rpc(c,name,actor,...args);
  const summary=async()=>parse(await call('growth_work_summary',businessId,null,false));
  const accounts=async()=> (await c.query(`SELECT platform FROM opc_accounts
    WHERE business_id=$1 AND erased_at IS NULL ORDER BY platform`,[businessId])).rows.map(row=>row.platform);
  await intake(false);
  await assert.rejects(publish(c),/ARTIFACT_DENIED/);
  assert.deepEqual(await accounts(),[]);
  assert.equal((await c.query('SELECT state FROM artifact_rounds WHERE id=$1',[roundId])).rows[0].state,'draft');
  await intake(true);
  const [left,right]=await Promise.all([publish(c),publish(tab)]);
  assert.equal(left.versionId,right.versionId);
  assert.deepEqual(await accounts(),['instagram','x']);
  assert.deepEqual((await call('opc_query',draft.draftId)).simulationPlatforms,['x','instagram']);
  const brand=async()=> workspace(await call('workspace_v3_summary')).brands.find(row=>row.id===businessId);
  assert.deepEqual((await brand()).platforms.map(row=>row.platform),['instagram','x']);
  const {bindings}=await summary();
  assert.deepEqual(Object.keys(bindings).sort(),['instagram','x']);
  assert.notEqual(bindings.x,bindings.instagram);
  assert.equal((await publish(c)).versionId,left.versionId);
  assert.deepEqual((await summary()).bindings,bindings);
  assert.equal((await c.query('SELECT count(*) FROM growth_strategy_bindings WHERE business_id=$1',[businessId])).rows[0].count,'2');
  const day=(await c.query('SELECT current_date::text AS day')).rows[0].day;
  const goals=['x','instagram'].map(platform=>({platform,bindingId:bindings[platform],
    positioningVersionId:left.versionId,weeks:[100,200,300,400],source:'user',expectedVersion:0}));
  const stage={number:1,startsOn:day,timeZone:'UTC',expectedRevision:0};
  const accept=(goals,requestId=randomUUID())=>call('growth_accept_goals',{businessId,stage,goals,requestId});
  const refused=/GROWTH_POSITIONING_REQUIRED/;
  await assert.rejects(accept([goals[0]]),refused);
  await assert.rejects(accept([goals[0],goals[0]]),refused);
  await assert.rejects(accept([goals[0],{...goals[1],bindingId:bindings.x}]),/GROWTH_POSITIONING_REQUIRED/);
  assert.equal((await summary()).stage,null);
  const goalRequest=randomUUID();
  const accepted=await accept(goals,goalRequest);
  assert.deepEqual(await accept(goals,goalRequest),accepted);
  const {stageId}=accepted;
  const add=platforms=>({op:'add',slotId:randomUUID(),slot:{plannedOn:day,platforms,title:'手作入门',direction:'陶艺'}});
  const command={businessId,requestId:randomUUID(),stageId,expectedPlanRevision:0,changes:[add(['x','instagram'])]};
  const save=p=>call('growth_save_slots',p);
  for (const platforms of [['x'],['instagram','instagram'],['instagram','youtube']]) {
    await assert.rejects(save({...command,changes:[...command.changes,add(platforms)]}),refused);
    assert.equal((await summary()).slots.length,0);
  }
  await c.query('BEGIN');
  try {
    await c.query('UPDATE growth_strategy_bindings SET current=false WHERE id=$1',[bindings.instagram]);
    await assert.rejects(save(command),refused);
  } finally { await c.query('ROLLBACK'); }
  const saved=await save(command);
  assert.deepEqual(await save(command),saved);
  const planned=await summary();
  assert.equal(planned.goals.length,2);
  assert.deepEqual(planned.slots[0].platforms,['instagram','x']);
  assert.equal(planned.slots.length,1);
  assert.deepEqual((await brand()).platforms.map(row=>row.platform),['instagram','x']);
  await call('growth_accept_goals',{businessId,requestId:randomUUID(),stage:{...stage,expectedRevision:accepted.revision},
    goals:[{...goals[0],expectedVersion:1,weeks:[200,300,400,500]}]});
  await save({...command,requestId:randomUUID(),expectedPlanRevision:saved.planRevision,changes:[add(['x'])]});
  console.log('PASS X + Instagram: concurrent activation, sidebar summary, reject partial goals and mixed slots, replay and later single edits');
}
