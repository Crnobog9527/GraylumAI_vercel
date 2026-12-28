/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
import assert from 'node:assert/strict';
import { randomUUID as id } from 'node:crypto';
import { registerHooks } from 'node:module';
import { Client } from 'pg';
import { localDb, read } from '../runtime-view-perf/local-db.mjs';
import { brand } from '../platform-position/delivery.mjs';
import { rpc } from '../erasure-b2a/cases.mjs';
import { erase } from '../content-erasure/cases.mjs';

registerHooks({ resolve: (spec, ctx, next) => next(/\/shared\/growth\//.test(ctx.parentURL ?? '') && /^\.\/\w+$/.test(spec) ? spec + '.ts' : spec, ctx) });
const { transitionDetail, transitionCommand } = await import('../../../api/src/shared/growth/transition.ts');
const db = await localDb();
const c = db.client;
const query = (sql, args = []) => c.query(sql, args);
const scalar = async (sql, args) => Object.values((await query(sql, args)).rows[0])[0];
async function checkSuggestions() {
  const row=(values,platform='instagram',weeks=[1500,1500,1500,1500],frequency=12,skips=0)=>scalar('select stage_transition_row($1,$2,null)',[
    {stage:{number:1,endExclusive:'2026-12-29'},connections:[{platform,status:'connected',consentRead:true,readThrough:'2026-12-28'}],
      undated:[],waiting:[],posts:values.map(reach=>({platform,reach})),slots:[
        ...Array(frequency).fill({platforms:[platform],state:'open'}),...Array(skips).fill({platforms:[platform],state:'skipped'}),
        {platforms:[platform],state:'removed'},{platforms:['other'],state:'taken'},
      ]},{platform,weeks},
  ]);
  for(const v of [300,500,700]) assert.equal((await row(Array(12).fill(v))).suggested,null);
  for(const platform of ['youtube','x']) {
    const met=await row(Array(12).fill(250),platform,[600,690,810,900]);
    assert.equal(met.frequency,12);
    assert.equal(met.suggested,null);
  }
  assert.equal((await row([0,0,0,800,900])).reason,'low');
  const zero=await row(Array(5).fill(0));
  assert.equal(zero.sample,5);
  assert.equal(zero.actual,0);
  assert.equal(zero.typical,0);
  assert.equal(zero.suggested,null);
  const skipped=await row(Array(6).fill(500),'instagram',[1500,1500,1500,1500],6,6);
  assert.equal(skipped.frequency,12);
  assert.equal(skipped.reason,'steady');
  assert.equal(skipped.suggested,null);
  assert.equal((await row(Array(5).fill(250))).suggested,3800);
  assert.equal((await row(Array(5).fill(750))).suggested,10400);
  assert.equal((await row(Array(4).fill(800))).reason,'few');
  assert.equal((await row(Array(5).fill(800),'instagram',[1500,1500,1500,1500],0)).reason,'no_plan');
  const hit=[400,400,400,10000];
  assert.equal((await row([...hit,900])).reason,'after_hit');
  assert.equal((await row([...hit,600,600,600])).suggested,null);
  assert.equal((await row([...hit,601,601,601])).reason,'rise');
  assert.equal((await row([500,500,500,10000,700,700,700])).suggested,null);
  assert.equal((await row([500,500,500,10000,900,900,900])).reason,'rise');
  assert.equal((await row([],'x',[0,0,0,1500])).baseline,6900);
  assert.equal((await row([],'youtube',[0,200,0,200])).baseline,460);
}
try {
  await checkSuggestions();
  await query(read('packages/db/tests/erasure-b2a/fixture.sql'));
  await query(read('packages/db/tests/content-erasure/fixture.sql')
    .replace("gen_random_uuid(),'{}',repeat('b'", `gen_random_uuid(),'{"files":[{"path":"report.md"}]}',repeat('b'`));
  const { actor:a, business:businessId, first, ig, yt } = await brand(c);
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
  await query(`insert into growth_plan_slots(id,actor_id,business_id,stage_id,platforms,planned_on,title)
    select gen_random_uuid(),$1,$2,$3,ARRAY['instagram','youtube'],current_date-28+i,'上段' from generate_series(0,11) i`,
    [a,businessId,stageId]);
  for (const [i,views] of [0,300,400,10000,800,900,1000].entries()) {
    const post = await scalar(`insert into social_posts(actor_id,connection_id,source,platform_post_id,posted_at)
      values($1,$2,'postforme',$3,now()-interval '6 days'+$4::int*interval '1 minute') returning id`,[a,connection,id(),i]);
    await query(`insert into social_metric_snapshots(actor_id,connection_id,post_id,captured_on,source,metrics)
      values($1,$2,$3,current_date,'postforme',$4)`,[a,connection,post,{views,likes:12,comments:1,shares:1}]);
  }
  await assert.rejects(send(before),/VERSION_CONFLICT/);
  const input = await prepare();
  const row = (await detail()).transition.options.instagram;
  assert.equal(row.actual,13400);
  assert.equal(row.outliers,1);
  assert.equal(row.typical,900);
  assert.equal(row.sample,3);
  assert.equal(row.suggested,12400);
  assert.equal(row.reason,'rise');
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
  await age(56);
  await query('update growth_stages set starts_on=current_date-28 where id=$1',[kept.stageId]);
  const next=(await detail(kept.stageId)).transition;
  assert.equal(next.options.youtube.baseline,null);
  assert.equal(next.options.youtube.reason,'no_goal');
  const resume={...input,number:3,stageId:kept.stageId,previewHash:next.previewHash,requestId:id()};
  await query('savepoint no_baseline');
  await assert.rejects(send({...resume,choices:{...choices,youtube:{mode:'keep'}}}),/GOAL_INVALID/);
  await query('rollback to no_baseline');
  const resumed=await send({...resume,choices:{...choices,youtube:{mode:'custom',total:3500}}});
  const third=await detail(resumed.stageId);
  assert.equal(third.goals.find(g=>g.platform==='youtube').weeks.reduce((a,b)=>a+b),3500);
  assert.equal(third.transition.previous.rows.youtube.target,null);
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
  await query("update growth_strategy_bindings set current=false where business_id=$1 and platform='instagram'",[businessId]);
  const paused=await send({...await prepare(),choices:{instagram:{mode:'omit'},youtube:{mode:'keep'}}});
  const frozen=(await detail(paused.stageId)).transition.previous;
  assert.equal(frozen.rows.instagram.bindingId,null);
  assert.equal(frozen.rows.instagram.actual,13400);
  await erase(c,{actor:a},'artifact',ig);
  const afterErase=(await detail(paused.stageId)).transition.previous;
  assert.deepEqual(afterErase.rows.instagram,{unavailable:true});
  assert.deepEqual(afterErase.rows.youtube,frozen.rows.youtube);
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
  await query('savepoint new_work');
  const slot=planned.slots[0];
  const work=await call('start_work',{businessId,requestId:id(),platform:'instagram',bindingId:row.bindingId,
    slotId:slot.id,expectedRevision:slot.revision,title:'新作品'});
  const rev=await scalar('select coalesce((select revision from opc_work_ui where work_item_id=$1),1)',[work.workItemId]);
  await rpc(c,'opc_work_ui_change',a,id(),work.workItemId,rev,'delete',null);
  const erased=(await detail(combined.stageId)).transition.previous;
  assert.equal(erased.items,null);
  assert.deepEqual(erased.rows,planned.transition.previous.rows);
  assert.equal((await detail()).transition.nextId,combined.stageId);
  assert.equal((await detail()).transition.nextRequest,null);
  await query('rollback to new_work');
  const changeId = await scalar('select change_id from growth_plan_changes where stage_id=$1',[combined.stageId]);
  const undo = {businessId,undoOf:changeId};
  const review = await call('plan_review',undo);
  await call('plan_confirm',{...undo,requestId:id(),previewHash:review.previewHash,trialIds:[]});
  assert.equal((await detail(combined.stageId)).slots.length,0);
  await query('rollback');
  await query('begin');
  const both=await send({...input,choices:{...choices,youtube:{mode:'keep'}}});
  const prior=(await detail(both.stageId)).transition.previous;
  await query("select publish_monitor_provider_account_disconnected('ig-transition')");
  assert.equal(await scalar('select status from social_connections where id=$1',[connection]),'reauth_required');
  assert.deepEqual((await detail(both.stageId)).transition.previous,prior);
  await query("update social_connections set status='connected' where id=$1",[connection]);
  assert.deepEqual((await detail(both.stageId)).transition.previous,prior);
  await erase(c,{actor:a},'artifact',yt);
  const partial=(await detail(both.stageId)).transition.previous;
  assert.deepEqual(partial.rows.youtube,{unavailable:true});
  assert.deepEqual(partial.rows.instagram,prior.rows.instagram);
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
  assert.equal(current.transition.previous.rows.instagram.actual,13400);
  assert.equal(current.transition.previous.rows.youtube.mode,'omit');
  await query("update growth_requests set created_at=now()-interval '31 days' where request_id=$1",[input.requestId]);
  assert.deepEqual(await send(firstChoice),saved);
  await assert.rejects(send(input),/REQUEST_REUSED/);
  await query('begin');
  await query(`insert into social_posts(actor_id,connection_id,source,platform_post_id,posted_at)
      values($1,$2,'postforme','unrelated',now()-interval '50 days')`,[a,connection]);
  await query("update social_posts set work_erased=true where connection_id=$1 and platform_post_id='unrelated'",[connection]);
  assert.equal((await detail(saved.stageId)).transition.previous.rows.instagram.actual,13400);
  await query("update social_posts set work_erased=true where connection_id=$1 and platform_post_id<>'unrelated'",[connection]);
  assert.deepEqual((await detail(saved.stageId)).transition.previous.rows.instagram,{unavailable:true});
  await query('rollback');
  await query('begin');
  await rpc(c,'publish_monitor_disconnect',a,connection);
  assert.equal(await scalar('select status from social_connections where id=$1',[connection]),'deleting');
  await query('delete from social_connections where id=$1',[connection]);
  assert.equal(await scalar('select count(*)::int from social_connections where id=$1',[connection]),0);
  assert.deepEqual((await detail(saved.stageId)).transition.previous.rows.instagram,{unavailable:true});
  await query('rollback');
  await query('update social_connections set consent_read=false where id=$1',[connection]);
  assert.deepEqual((await detail(saved.stageId)).transition.previous.rows.instagram,{unavailable:true});
  await rpc(c,'growth_position_erasure',a,[ig],[]);
  await assert.rejects(send(firstChoice),/NOT_FOUND/);
  assert.equal((await detail(saved.stageId)).transition.previous.rows.youtube.mode,'omit');
  await rpc(c,'growth_position_erasure',a,[],[first.versionId]);
  assert.deepEqual((await detail(saved.stageId)).transition.previous,{unavailable:true});
  console.log('PASS stage transition: access, stale evidence, rollback, undo, concurrency, replay and redaction');
} finally { await db.close(); }
