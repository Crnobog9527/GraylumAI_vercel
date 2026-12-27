/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {Client} from 'pg';
import {rpc} from '../erasure-b2a/cases.mjs';
import {erase} from '../content-erasure/cases.mjs';

export async function handoff(db,f,read,service,prepare,submit) {
  const {actor:a,business:businessId}=f;
  const view=await read();
  const write=(name,body)=>service('growth_'+name,{businessId,requestId:randomUUID(),...body});
  const day=(await db.query('select current_date::text d')).rows[0].d;
  const stage={number:1,startsOn:day,timeZone:'UTC',expectedRevision:0};
  const goals=view.accounts.filter(x=>x.platform!=='linkedin').map(x=>({platform:x.platform,
    positioningVersionId:view.brandId,weeks:[1,2,3,4],source:'user',expectedVersion:0,bindingId:x.bindingId}));
  const {stageId}=await write('accept_goals',{stage,goals});
  const summary=await service('growth_summary',businessId,null,true);
  for (const g of goals) assert.equal(summary.bindings[g.platform],g.bindingId);
  const slots=goals.map(g=>({op:'add',slotId:randomUUID(),slot:{plannedOn:day,platforms:[g.platform],title:'原题',direction:null}}));
  await write('save_slots',{stageId,expectedPlanRevision:0,changes:slots});
  const start=goals.map((goal,i)=>({platform:goal.platform,title:'新作',slotId:slots[i].slotId,expectedRevision:1}));
  await assert.rejects(write('start_work',start[0]),/GROWTH_POSITIONING_REQUIRED/);
  const c2=new Client({host:db.host,port:db.port,user:db.user,database:db.database});
  assert.equal(db.host,'127.0.0.1');
  await c2.connect();
  try {
    await c2.query("set role service_role; set statement_timeout='8s'");
    const back=await prepare({action:'brand',sourceId:f.first.versionId,include:[]});
    const req={...start[0],bindingId:goals[0].bindingId,businessId,requestId:randomUUID()};
    const concurrent=await Promise.allSettled([rpc(c2,'growth_start_work',a,req),submit(back)]);
    const ok=concurrent[0].status==='fulfilled';
    if (!ok) assert.match(concurrent[0].reason.message,/GROWTH_POSITIONING_REQUIRED/);
    if (concurrent[1].status==='rejected') throw concurrent[1].reason;
    const after=await read();
    assert.notEqual(after.brandId,f.first.versionId);
    assert.equal(after.fields[0].value,'Original confirmed facts.');
    const todo=goals.map(g=>({...g,positioningVersionId:after.brandId,expectedVersion:1}));
    for (const g of todo) {
      const x=after.accounts.find(y=>y.platform===g.platform);
      if (!x.active) await submit(await prepare({action:'bind',accountId:x.id,mode:x.mode,
        ...(x.mode==='adapt'?{overrides:x.overrides,reviewed:true}:{})}));
      g.bindingId=(await read()).accounts.find(y=>y.id===x.id).bindingId;
    }
    await assert.rejects(write('accept_goals',{stage:{...stage,expectedRevision:1},goals:todo}),/GROWTH_POSITIONING_REQUIRED/);
    await write('accept_goals',{stage:{...stage,expectedRevision:1},goals:todo.map(g=>({...g,reconfirm:true}))});
    for(let i=ok?1:0;i<todo.length;i++){
      const command={...start[i],bindingId:todo[i].bindingId,requestId:randomUUID()};
      const {workItemId}=await write('start_work',command);
      const row=(await db.query('select * from opc_items where work_item_id=$1',[workItemId])).rows[0];
      const current=(await read()).accounts.find(x=>x.platform===todo[i].platform);
      assert.equal(row.account_project_id,current.id);
      assert.equal(row.source_version_id,current.sourceId);
      assert.equal((await write('start_work',command)).workItemId,workItemId);
      await erase(db,{actor:a},'artifact',workItemId);
      await assert.rejects(write('start_work',command),/GROWTH_NOT_FOUND|GROWTH_WORK_DELETED/);
    }
  } finally { await c2.end(); }
  console.log('F03 / X02 • concurrent restoration and handoff, explicit reconfirmation and erased receipt');
}
