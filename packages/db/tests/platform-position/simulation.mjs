// Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved.
import { firstPlanRevisions } from './first-plan-revisions.mjs';
import { firstPlatforms } from './first-platforms.mjs';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { createRequire } from 'node:module';
import { Client } from 'pg';
import { ordinaryOwner, repairAccount } from './simulation-upgrade.mjs';
import { rpc } from '../erasure-b2a/cases.mjs';

const api = createRequire(new URL('../../../api/package.json',import.meta.url));
api('tsx/cjs');
const {stagingBlankSql} = api('./src/scripts/stagingBlank.ts');
const {positionView} = api('./src/shared/growth/position.ts');
const {growthSummary} = api('./src/shared/growth/contract.ts');
const {workspaceV3Rows,workspaceV3Summary} = api('./src/shared/workspaceV3.ts');
const {attachAccountKey} = api('./src/services/opc/draftAttach.ts');

export async function simulation(c) {
  await ordinaryOwner(c);
  const one = async (sql, ...args) => (await c.query(sql, args)).rows[0];
  const actor = randomUUID(), admin = randomUUID();
  const call = (fn, ...args) => rpc(c, fn, actor, ...args);
  const set = (key, value) => one('INSERT INTO system_settings(key,value) VALUES($1,$2) ON CONFLICT(key) DO UPDATE SET value=excluded.value',key,value);
  const listed = {version:1, enabled:true, userIds:[actor]};
  await one("INSERT INTO profiles(id,role,membership_level) VALUES($1,'admin','free'),($2,'user','gold')",admin,actor);
  await one("INSERT INTO membership_plans(name,level,allow_fusion_review,allow_fusion_compare,library_storage_bytes,positioning_profile_limit) VALUES('gold','gold',true,true,100000,5) ON CONFLICT DO NOTHING");
  await c.query(stagingBlankSql('register',admin,'gvcpmcunmfrbxuwimxfa'));
  await one("SELECT set_config('request.jwt.claim.sub',$1,false)",actor);
  await set('workspace_v3',listed);
  await set('core_path_v2',{enabled:true,stopLoss:{limitUsd:1000,p:8,poolSize:8,uFastUsd:1,uBigUsd:5}});
  const {module_id:moduleId,skill_id:skillId,workflow} = await one("SELECT * FROM artifact_workflows WHERE id='sim-blank-seven'");
  const makeDraft=async(platform='YouTube')=>{
    const {businessId,draftId,roundId,projectId,sessionId} = await call('opc_start_b1',randomUUID(),workflow.id,'manual',null,null,'gold');
    const expected = {}, upstream = {};
    for (const step of workflow.steps) {
      const values = Object.fromEntries(step.information.map(({id})=>[id,{value:id==='platform'?platform:'分享陶艺',nature:'fact',status:'confirmed'}]));
      const current = await call('opc_query',draftId);
      const st = current.snapshot.steps[step.id];
      const {snapshot} = await call('opc_confirm_step',{draftId,roundId,projectId,sessionId,moduleId,requestId:randomUUID(),
        stepId:step.id,expectedVersion:st.version,expectedReviewVersion:st.reviewVersion,updates:{},baseline:current.information[step.id].values??{},upstream,values});
      const {version,reviewVersion} = snapshot.steps[step.id];
      expected[step.id] = {version,reviewVersion};
      upstream[step.id] = version;
    }
    return {businessId,draftId,roundId,projectId,moduleId,skillId,expected};
  };
  const {businessId,draftId,roundId,projectId,expected}=await makeDraft();
  const requestId=randomUUID();
  const publish=db=>rpc(db,'artifact_publish_current',actor,moduleId,skillId,projectId,roundId,requestId,expected);
  await set('workspace_v3',{...listed,enabled:false});
  await assert.rejects(publish(c),/ARTIFACT_DENIED|GROWTH_OFF/);
  await set('workspace_v3',listed);
  assert.equal(c.host,'127.0.0.1');
  const tab=new Client({host:c.host,port:c.port,user:c.user,database:c.database});
  await tab.connect();
  try {
    await tab.query("select set_config('request.jwt.claim.sub',$1,false)",[actor]);
    const [first,second]=await Promise.all([publish(c),publish(tab)]);
    assert.equal(first.versionId,second.versionId);
    assert.equal((await publish(c)).versionId,first.versionId);
    await firstPlatforms(c,tab,actor,await makeDraft('X、Instagram'),
      enabled=>set('workspace_platform_intake',{...listed,enabled}),data=>growthSummary.parse(data),
      data=>workspaceV3Summary(workspaceV3Rows.parse(data)));
    const newer=await makeDraft('YouTube、X');
    const published=await call('growth_publish_first_position',moduleId,skillId,newer.projectId,newer.roundId,randomUUID(),newer.expected);
    assert.deepEqual((await call('opc_query',newer.draftId)).simulationPlatforms,['youtube','x']);
    await firstPlanRevisions(c,actor,newer,published.versionId,makeDraft);
    const old=await makeDraft('YouTube、X');
    await repairAccount(c,tab,actor,old,enabled=>set('workspace_v3',{...listed,enabled}),attachAccountKey('youtube',old.draftId));
  } finally {await tab.end();}
  const accounts=await c.query("select project_id,account_key from opc_accounts where business_id=$1 and platform='youtube'",[businessId]);
  assert.equal(accounts.rowCount,1);
  const {project_id:accountId,account_key:key}=accounts.rows[0];
  assert.equal(key,attachAccountKey('youtube',draftId));
  const summary=async(schedule=false)=>growthSummary.parse(await call('growth_work_summary',businessId,null,schedule));
  assert.equal((await summary()).independentWorks,undefined);
  assert.equal((await summary()).legacyWorks,undefined);
  const change={action:'enable'};
  const input={businessId,change,simulationActor:actor};
  const view=async p=>positionView.parse(await call('growth_position_preview',p));
  const denied=/GROWTH_OFF|GROWTH_POSITIONING_REQUIRED/;
  await assert.rejects(view({businessId,change}),denied);
  await assert.rejects(view({...input,simulationActor:admin}),denied);
  await set('workspace_platform_intake',listed);
  const {previewHash}=await view(input);
  const confirm=p=>call('growth_position_confirm',{previewHash,...p,requestId:randomUUID()});
  await assert.rejects(confirm({businessId,change}),denied);
  await set('workspace_v3',{...listed,userIds:[admin]});
  await assert.rejects(confirm(input),denied);
  await set('workspace_v3',listed);
  // An existing slot must still open and save via the original canvas after platform enrollment.
  await c.query('BEGIN');
  try {
    const write=(fn,p)=>call('growth_'+fn,{businessId,requestId:randomUUID(),...p});
    const day=(await one('SELECT current_date::text AS day')).day;
    const {versionId}=await publish(c);
    const {stageId}=await write('accept_goals',{stage:{number:1,startsOn:day,timeZone:'UTC',expectedRevision:0},
      goals:[{platform:'youtube',positioningVersionId:versionId,weeks:[1,1,1,1],source:'user',expectedVersion:0}]});
    const slotId=randomUUID();
    await write('save_slots',{stageId,expectedPlanRevision:0,changes:[
      {op:'add',slotId,slot:{plannedOn:day,platforms:['youtube'],title:'原选题',direction:'陶艺'}}]});
    const {workItemId}=await write('start_work',{slotId,expectedRevision:1,title:'原选题',platform:'youtube'});
    assert.equal((await summary(true)).independentWorks,undefined);
    await confirm({...input,previewHash:(await view(input)).previewHash});
    for(const calendar of [false,true]){
      const old=(await summary(calendar)).slots.find(slot=>slot.id===slotId);
      assert.equal(old.workItemId,workItemId);
      assert.equal(old.legacy,true);
    }
    const saved=await write('save_copy',{workItemId,expectedVersion:0,title:'更新标题',description:'原画布'});
    assert.equal(saved.version,1);
    assert.equal((await one('SELECT title FROM opc_content_versions WHERE id=$1',saved.id)).title,'更新标题');
    console.log('PASS existing plan, unmanaged work creation and original canvas save after enrollment');
  } finally { await c.query('ROLLBACK'); }
  await c.query('BEGIN');
  try {
    const command={...input,previewHash,requestId:randomUUID()};
    const marker=async()=> (await one("SELECT current_setting('graylum.simulation_actor',true) AS value")).value;
    const enabled=await call('growth_position_confirm',command);
    assert.equal(enabled.applied,1);
    assert.equal(await marker(),'');
    await one("SELECT set_config('graylum.simulation_actor',$1,true)",actor);
    assert.deepEqual(await call('growth_position_confirm',command),enabled);
    assert.equal(await marker(),'');
    const change={action:'profile',accountId,profile:{name:'无身份'}};
    const next=await view({...input,change});
    await c.query('SAVEPOINT no_identity');
    await assert.rejects(confirm({businessId,change,previewHash:next.previewHash}),denied);
    await c.query('ROLLBACK TO no_identity');
    assert.equal(await marker(),'');
    await c.query('COMMIT');
    console.log('PASS same transaction: confirmed and replayed, marker cleared, unasserted profile change refused');
  } catch(error) { await c.query('ROLLBACK'); throw error; }
  const active=await summary();
  assert.ok(active.bindings.youtube);
  assert.deepEqual(active.independentWorks,[]);
  const edit={...input,change:{action:'profile',accountId,profile:{name:'手作'}}};
  await confirm({...edit,previewHash:(await view(edit)).previewHash});
  const details=await view({...input,change:{action:'read'}});
  assert.equal(details.accounts[0].name,'手作');
  const {step,field,schema}=details.fields[0];
  const adapt={...input,change:{action:'bind',mode:'adapt',accountId,reviewed:true,overrides:{fields:[{step,field,schema,value:'新方向'}]}}};
  await confirm({...adapt,previewHash:(await view(adapt)).previewHash});
  assert.equal((await view({...input,change:{action:'read'}})).accounts[0].mode,'adapt');
  console.log('Simulated positioning: replay, double click, membership scope, enable/profile/adapt');
}
