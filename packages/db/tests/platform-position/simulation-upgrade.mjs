// Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { rpc } from '../erasure-b2a/cases.mjs';
import { replay } from './replay.mjs';

// Reapply the complete migration as an ordinary function owner. Keep all role and ownership changes local.
export async function ordinaryOwner(c) {
  const migration = replay(['workspace_position']);
  await c.query('BEGIN');
  try {
    await c.query(`CREATE ROLE position_upgrade NOLOGIN NOSUPERUSER;
      GRANT CREATE, USAGE ON SCHEMA public TO position_upgrade;
      DROP FUNCTION public.growth_simulation_scope(uuid,uuid)`);
    const names = [...migration.matchAll(/CREATE OR REPLACE FUNCTION public\.(\w+)\(/g)].map(m => m[1]);
    const functions = await c.query(`SELECT oid::regprocedure::text AS signature FROM pg_proc
      WHERE pronamespace='public'::regnamespace AND proname=ANY($1)`,[names]);
    assert.equal(functions.rowCount,names.length-1);
    for (const {signature} of functions.rows) await c.query('ALTER FUNCTION '+signature+' OWNER TO position_upgrade');
    await c.query('SET LOCAL ROLE position_upgrade');
    assert.equal((await c.query('SHOW is_superuser')).rows[0].is_superuser,'off');
    await c.query(migration);
    await c.query(migration);
    console.log('PASS complete migration and repeat as NOSUPERUSER function owner');
  } finally { await c.query('ROLLBACK'); }
}

export async function repairAccount(c, tab, actor, draft, listed, expectedKey) {
  const {businessId,projectId,moduleId,skillId,roundId,expected}=draft;
  const call=(fn,...args)=>rpc(c,fn,actor,...args);
  // The pre-upgrade publish completed the artifact transition without attaching an account.
  const request=randomUUID();
  const {versionId}=await call('artifact_transition',moduleId,skillId,'publish',projectId,roundId,request,{expectedSteps:expected});
  assert.equal((await call('artifact_publish_current',moduleId,skillId,projectId,roundId,request,expected)).versionId,versionId);
  assert.equal((await call('opc_query',draft.draftId)).simulationPlatforms,undefined);
  const accounts=async()=> (await c.query(`SELECT account_key FROM opc_accounts
    WHERE actor_id=$1 AND business_id=$2 AND platform='youtube' AND erased_at IS NULL`,[actor,businessId])).rows;
  assert.deepEqual(await accounts(),[]);
  const day=(await c.query('SELECT current_date::text AS day')).rows[0].day;
  const command={businessId,requestId:randomUUID(),stage:{number:1,startsOn:day,timeZone:'UTC',expectedRevision:0},
    goals:[{platform:'youtube',positioningVersionId:versionId,weeks:[1,1,1,1],source:'user',expectedVersion:0}]};
  const accept=db=>rpc(db,'growth_accept_goals',actor,{...command,simulationActor:actor});
  await assert.rejects(call('growth_accept_goals',command),/GROWTH_POSITIONING_REQUIRED/);
  await assert.rejects(call('growth_accept_goals',{...command,simulationActor:randomUUID()}),/GROWTH_POSITIONING_REQUIRED/);
  await listed(false);
  await assert.rejects(accept(c),/GROWTH_POSITIONING_REQUIRED/);
  await listed(true);
  assert.deepEqual(await accounts(),[]);
  const [first,second]=await Promise.all([accept(c),accept(tab)]);
  assert.deepEqual(first,second);
  assert.deepEqual(await accept(c),first);
  assert.deepEqual(await accounts(),[{account_key:expectedKey}]);
  const slotId=randomUUID();
  await call('growth_save_slots',{businessId,requestId:randomUUID(),stageId:first.stageId,expectedPlanRevision:0,changes:[
    {op:'add',slotId,slot:{plannedOn:day,platforms:['youtube'],title:'陶艺入门',direction:'陶艺'}}]});
  const {workItemId}=await call('growth_start_work',{businessId,requestId:randomUUID(),slotId,expectedRevision:1,
    title:'陶艺入门',platform:'youtube'});
  assert.ok(workItemId);
  console.log('PASS published without account -> deny missing/foreign/revoked -> concurrent goals + replay -> one account -> first work');
}
