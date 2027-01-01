// Copyright (c) 2027 Grayscale Luminary LLC. All rights reserved.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { rpc } from '../erasure-b2a/cases.mjs';

export async function firstPlatforms(c, tab, actor, draft, intake, parse) {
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
  const accept=rows=>call('growth_accept_goals',{businessId,stage,goals:rows,requestId:randomUUID()});
  await assert.rejects(accept([goals[0],{...goals[1],bindingId:bindings.x}]),/GROWTH_POSITIONING_REQUIRED/);
  assert.equal((await summary()).stage,null);
  const {stageId}=await accept(goals);
  await call('growth_save_slots',{businessId,requestId:randomUUID(),stageId,expectedPlanRevision:0,changes:[
    {op:'add',slotId:randomUUID(),slot:{plannedOn:day,platforms:['x','instagram'],title:'手作入门',direction:'陶艺'}}]});
  const planned=await summary();
  assert.equal(planned.goals.length,2);
  assert.deepEqual(planned.slots[0].platforms,['instagram','x']);
  assert.equal(planned.slots.length,1);
  console.log('PASS first simulated report: revoked intake rolls back, concurrent publish and replay activate only X + Instagram; two goals, one slot');
}
