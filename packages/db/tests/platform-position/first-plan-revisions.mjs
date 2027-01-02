// Copyright (c) 2027 Grayscale Luminary LLC. All rights reserved.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { rpc } from '../erasure-b2a/cases.mjs';

// Each case starts with the same two active accounts, before goals have been set.
export async function firstPlanRevisions(c,actor,draft,original,makeDraft) {
  const call=(fn,...args)=>rpc(c,fn,actor,...args);
  const day=(await c.query('SELECT current_date::text AS day')).rows[0].day;
  async function run({businessId,draftId},body) {
    const summary=()=>call('growth_work_summary',businessId,null,false);
    const read=()=>call('growth_position_preview',{businessId,change:{action:'read'},simulationActor:actor});
    const position=async change=>{
      const input={businessId,change,simulationActor:actor};
      const {previewHash}=await call('growth_position_preview',input);
      return call('growth_position_confirm',{...input,previewHash,requestId:randomUUID()});
    };
    const edit=async (key,value)=>{
      const {brandId,fields}=await read();
      const {step,field,schema}=fields.find(f=>f.field===key);
      return position({action:'brand',sourceId:brandId,include:[],reviewed:true,overrides:{fields:[{step,field,schema,value}]}});
    };
    const goals=async platforms=>{
      const {stage,bindings,goals}=await summary();
      const {brandId}=await read();
      return call('growth_accept_goals',{businessId,requestId:randomUUID(),
        stage:{number:1,startsOn:day,timeZone:'UTC',expectedRevision:stage?.revision??0},
        goals:platforms.map(platform=>({platform,bindingId:bindings[platform],positioningVersionId:brandId,
          weeks:[100,200,300,400],source:'user',expectedVersion:goals.find(g=>g.platform===platform)?.version??0,reconfirm:true}))});
    };
    const save=async platforms=>call('growth_save_slots',{businessId,requestId:randomUUID(),stageId:(await summary()).stage.id,
      expectedPlanRevision:0,changes:[{op:'add',slotId:randomUUID(),slot:{plannedOn:day,platforms,title:'手作',direction:'陶艺'}}]});
    const selection=async expected=>{
      assert.deepEqual((await call('opc_query',draftId)).simulationPlatforms,expected);
      const {rows}=await c.query('SELECT platforms FROM growth_first_platforms($1,$2)',[actor,businessId]);
      assert.deepEqual(rows[0].platforms,expected??['youtube']);
    };
    await body({edit,position,goals,save,selection});
  }
  const isolated=async fn=>{
    await c.query('BEGIN');
    try { await fn(); } finally { await c.query('ROLLBACK'); }
  };
  const refuse=async action=>{
    await c.query('SAVEPOINT incomplete');
    await assert.rejects(action(),/GROWTH_POSITIONING_REQUIRED/);
    await c.query('ROLLBACK TO incomplete');
  };
  const both=['youtube','x'];
  for(const before of [true,false]) await isolated(()=>run(draft,async ({edit,goals,save,selection})=>{
    if(!before) await goals(both);
    await edit('audience','陶艺初学者');
    await selection(both);
    if(before) await refuse(()=>goals(['youtube']));
    await goals(both);
    await save(both);
  }));
  await isolated(()=>run(draft,async ({edit,position,goals,save,selection})=>{
    await edit('platform','X');
    await selection(['x']);
    await position({action:'brand',sourceId:original,include:[]});
    await selection(both);
    await goals(both);
    await save(both);
  }));
  await isolated(async()=>{
    const d=await makeDraft('Instagram');
    await call('growth_publish_first_position',d.moduleId,d.skillId,d.projectId,d.roundId,randomUUID(),d.expected);
    await run(d,async ({goals,position,save})=>{
      await goals(['instagram']);
      await position({action:'add',platform:'x',account:'manual-'+d.businessId.slice(0,8)});
      await goals(['x']);
      await refuse(()=>save(['instagram']));
      await save(['instagram','x']);
    });
  });
  await isolated(async()=>{
    const d=await makeDraft('YouTube、X');
    await call('artifact_transition',d.moduleId,d.skillId,'publish',d.projectId,d.roundId,randomUUID(),{expectedSteps:d.expected});
    await call('publish_monitor_account_add',d.businessId,'youtube','old-'+d.businessId.slice(0,8));
    await run(d,async ({position,edit,selection,goals,save})=>{
      await position({action:'enable'});
      await edit('topic','旧定位改主题');
      await selection(undefined);
      await goals(['youtube']);
      await save(['youtube']);
    });
  });
  await isolated(async()=>{
    const next=randomUUID();
    await c.query("INSERT INTO artifact_rounds SELECT (jsonb_populate_record(r,jsonb_build_object('id',$2::text,'state','draft'))).* FROM artifact_rounds r WHERE id=$1",
      [draft.roundId,next]);
    await c.query('UPDATE opc_drafts SET round_id=$2 WHERE draft_id=$1',[draft.draftId,next]);
    const {rows}=await c.query('SELECT platforms FROM growth_first_platforms($1,$2)',[actor,draft.businessId]);
    assert.deepEqual(rows[0].platforms,both);
  });
  console.log('PASS first plan after brand edit before/after goals, restore, changed choice, legacy, added X and open revision');
}
