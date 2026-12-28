/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
import assert from 'node:assert/strict';
import { randomUUID as id } from 'node:crypto';
import { registerHooks } from 'node:module';
import { Client } from 'pg';
import { localDb, read } from '../runtime-view-perf/local-db.mjs';
import { brand } from '../platform-position/delivery.mjs';
import { rpc } from '../erasure-b2a/cases.mjs';

registerHooks({ resolve: (spec, ctx, next) => next(/\/shared\/growth\//.test(ctx.parentURL ?? '') && /^\.\/\w+$/.test(spec) ? spec + '.ts' : spec, ctx) });
const { transitionDetail, transitionCommand } = await import('../../../api/src/shared/growth/transition.ts');
const db = await localDb();
const c = db.client;
const query = (sql, args = []) => c.query(sql, args);
const scalar = async (sql, args) => Object.values((await query(sql, args)).rows[0])[0];
try {
  await query(read('packages/db/tests/erasure-b2a/fixture.sql'));
  await query(read('packages/db/tests/content-erasure/fixture.sql')
    .replace("gen_random_uuid(),'{}',repeat('b'", `gen_random_uuid(),'{"files":[{"path":"report.md"}]}',repeat('b'`));
  const { actor:a, business:businessId, first, ig } = await brand(c);
  const role = async level => query('update profiles set membership_level=$2 where id=$1', [a, level]);
  await role('gold');
  await query("select set_config('request.jwt.claim.sub',$1,false)", [a]);
  const call = (name,p) => rpc(c,'growth_'+name,a,p);
  const change = { action:'enable' };
  const preview = await call('position_preview',{businessId,change});
  await call('position_confirm',{businessId,change,requestId:id(),previewHash:preview.previewHash});
  const {accounts} = await call('position_preview',{businessId,change:{action:'read'}});
  const today = await scalar("select (now() at time zone 'UTC')::date::text");
  const stage = {number:1, startsOn:today, timeZone:'UTC', expectedRevision:0};
  const goals = accounts.map(({platform,bindingId}) => ({platform,bindingId,weeks:[1500,1500,1500,1500],
    positioningVersionId:first.versionId,expectedVersion:0,source:'user'}));
  const {stageId} = await call('accept_goals',{requestId:id(),businessId,stage,goals});
  const detail = async (sid=stageId) => transitionDetail.parse(await rpc(c,'stage_transition_detail',a,businessId,sid));
  const send = (p,conn=c) => rpc(conn,'stage_transition_confirm',a,p);
  const count = () => scalar('select count(*)::int from growth_stages where business_id=$1',[businessId]);
  const age = n => query('update growth_stages set starts_on=current_date-$2::int where id=$1',[stageId,n]);
  const access = (fn,who) => scalar("select has_function_privilege($1,$2,'execute')",[who,fn]);
  for (const who of ['anon','authenticated','service_role']) {
    assert.equal(await access('stage_transition_detail(uuid,uuid,uuid)',who),who==='service_role');
    assert.equal(await access('stage_transition_confirm(uuid,jsonb)',who),who==='service_role');
    assert.equal(await access('stage_transition_plan(uuid,uuid,uuid,uuid,jsonb)',who),false);
  }
  await assert.rejects(rpc(c,'stage_transition_detail',id(),businessId,stageId),/NOT_FOUND/);
  await age(27);
  assert.equal((await detail()).transition.previewHash,null);
  await age(28);
  const oldGoals = await scalar('select stage_history_goals(s) from growth_stages s where id=$1',[stageId]);
  await assert.rejects(call('accept_goals',{requestId:id(),businessId,stage:{...stage,number:2},goals}),/VERSION_CONFLICT/);
  const choices = {instagram:{mode:'keep'},youtube:{mode:'omit'}};
  const prepare = async () => transitionCommand.parse({businessId,stageId,requestId:id(),number:2,today,timeZone:'UTC',
    startsOn:today,choices,plan:null,previewHash:(await detail()).transition.previewHash});
  await query('begin read only');
  const before = await prepare();
  assert.equal((await detail()).transition.options.instagram.actual,null);
  await query('commit');
  const connection = await scalar(`insert into social_connections(actor_id,business_id,account_project_id,role,source,platform,
    provider_account_id,status,consent_read,consent_publish,provider_can_publish,last_success_at)
    values($1,$2,$3,'own','postforme','instagram','ig-transition','connected',true,true,true,now()) returning id`,[a,businessId,ig]);
  for (const [i,views] of [0,300,400,10000,500,600].entries()) {
    const post = await scalar(`insert into social_posts(actor_id,connection_id,source,platform_post_id,posted_at)
      values($1,$2,'postforme',$3,now()-interval '6 days'+$4::int*interval '1 minute') returning id`,[a,connection,id(),i]);
    await query(`insert into social_metric_snapshots(actor_id,connection_id,post_id,captured_on,source,metrics)
      values($1,$2,$3,current_date,'postforme',$4)`,[a,connection,post,{views,likes:12,comments:1,shares:1}]);
  }
  await assert.rejects(send(before),/VERSION_CONFLICT/);
  const input = await prepare();
  const row = (await detail()).transition.options.instagram;
  assert.equal(row.actual,11800);
  assert.equal(row.outliers,1);
  assert.equal(row.typical,400);
  assert.equal(row.baseline,6900);
  const item = {platforms:['instagram'],title:'新题',plannedOn:today};
  await role('free');
  await assert.rejects(send(input),/MEMBERSHIP_REQUIRED/);
  await role('gold');
  for (const extra of [{number:3},{today:'2020-02-01'},{timeZone:'Asia/Shanghai'},{startsOn:'2022-01-01'},
    {choices:{}},{choices:{...choices,instagram:{mode:'omit'}}},{choices:{...choices,instagram:{mode:'custom',total:-10}}},
    {choices:{...choices,youtube:{mode:'suggested'}}},{actorId:id()},{plan:[]},
    {plan:[item,{...item,platforms:['youtube']}]},{plan:[item,{...item,plannedOn:'2020-01-01'}]}]) {
    await assert.rejects(send({...input,...extra}),/GROWTH_/);
    assert.equal(await count(),1);
  }
  await query('begin');
  const kept = await send(input);
  const keptDetail = await detail(kept.stageId);
  assert.equal(keptDetail.goals[0].weeks.reduce((a,b)=>a+b),row.baseline);
  assert.equal(keptDetail.goals.length,1);
  assert.equal(keptDetail.slots.length,0);
  await query('rollback');
  await query('begin');
  await query('update growth_stages set plan_revision=plan_revision+1 where id=$1',[stageId]);
  await assert.rejects(send(input),/VERSION_CONFLICT/);
  await query('rollback');
  await query('begin');
  await query("update growth_strategy_bindings set current=false where business_id=$1 and platform='instagram'",[businessId]);
  await assert.rejects(send(input),/VERSION_CONFLICT/);
  await query('rollback');
  await query('begin');
  await query('update growth_stages set number=100 where id=$1',[stageId]);
  assert.equal((await detail()).transition.previewHash,null);
  await query('rollback');
  await query('begin');
  await query('update social_connections set consent_read=false where id=$1',[connection]);
  const revoked = await send(await prepare());
  assert.deepEqual((await detail(revoked.stageId)).transition.previous.rows.instagram,{unavailable:true});
  await query('rollback');
  await query('begin');
  const combined = await send({...input,choices:{...choices,instagram:{mode:'custom',total:7800}},
    plan:[item,{...item,title:'第二题'},{...item,title:'第三题'}]});
  const planned = await detail(combined.stageId);
  assert.deepEqual(planned.slots.map(s=>s.title).sort(),['新题','第二题','第三题'].sort());
  assert.equal(planned.stage.planRevision,1);
  assert.deepEqual(planned.goals[0].weeks,[1950,1950,1950,1950]);
  const changeId = await scalar('select change_id from growth_plan_changes where stage_id=$1',[combined.stageId]);
  const undo = {businessId,undoOf:changeId};
  const review = await call('plan_review',undo);
  await call('plan_confirm',{...undo,requestId:id(),previewHash:review.previewHash,trialIds:[]});
  assert.equal((await detail(combined.stageId)).slots.length,0);
  await query('rollback');
  const firstChoice = {...input,choices:{...choices,instagram:{mode:'suggested'}}};
  const other = new Client({host:'127.0.0.1', port:c.port, user:c.user, database:c.database});
  await other.connect();
  let saved;
  try {
    await other.query('set role service_role');
    await query('begin');
    saved = await send(firstChoice);
    const race = send({...input,requestId:id()},other);
    await query('commit');
    assert.deepEqual(await race,{stageId:saved.stageId,created:false});
  } finally { await other.end(); }
  assert.equal(await count(),2);
  assert.equal((await detail()).transition.nextRequest,input.requestId);
  assert.deepEqual(await scalar('select stage_history_goals(s) from growth_stages s where id=$1',[stageId]),oldGoals);
  const current = await detail(saved.stageId);
  assert.equal(current.slots.length,0);
  assert.equal(current.goals.length,1);
  assert.equal(current.goals[0].weeks.reduce((a,b)=>a+b),row.suggested);
  assert.ok(current.goals[0].rates);
  assert.equal(current.transition.previous.rows.instagram.actual,11800);
  assert.equal(current.transition.previous.rows.youtube.mode,'omit');
  await query("update growth_requests set created_at=now()-interval '31 days' where request_id=$1",[input.requestId]);
  assert.deepEqual(await send(firstChoice),saved);
  await assert.rejects(send(input),/REQUEST_REUSED/);
  await query('begin');
  await query(`insert into social_posts(actor_id,connection_id,source,platform_post_id,posted_at)
      values($1,$2,'postforme','unrelated',now()-interval '50 days')`,[a,connection]);
  await query("update social_posts set work_erased=true where connection_id=$1 and platform_post_id='unrelated'",[connection]);
  assert.equal((await detail(saved.stageId)).transition.previous.rows.instagram.actual,11800);
  await query("update social_posts set work_erased=true where connection_id=$1 and platform_post_id<>'unrelated'",[connection]);
  assert.deepEqual((await detail(saved.stageId)).transition.previous.rows.instagram,{unavailable:true});
  await query('rollback');
  await query('update social_connections set consent_read=false where id=$1',[connection]);
  assert.deepEqual((await detail(saved.stageId)).transition.previous.rows.instagram,{unavailable:true});
  await rpc(c,'growth_position_erasure',a,[ig],[]);
  await assert.rejects(send(firstChoice),/NOT_FOUND/);
  assert.deepEqual((await detail(saved.stageId)).transition.previous,{unavailable:true});
  console.log('PASS stage transition: access, stale evidence, rollback, undo, concurrency, replay and redaction');
} finally { await db.close(); }
