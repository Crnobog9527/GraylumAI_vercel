/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {Client} from 'pg';
import {localDb,read} from '../runtime-view-perf/local-db.mjs';
import {rpc} from '../erasure-b2a/cases.mjs';
import {v2} from './recovery-fixture.mjs';

export async function run(db){
  await db.query(read('packages/db/tests/erasure-b2a/fixture.sql'));
  await db.query(read('packages/db/tests/content-erasure/fixture.sql')
    .replace("gen_random_uuid(),'{}',repeat('b'",`gen_random_uuid(),'{"files":[{"path":"report.md"}]}',repeat('b'`));
  const f=await v2(db),{a,b,one,act,get,write}=f;
  // Explicit zero is still a goal. Do not silently manufacture an out-of-plan exception.
  const planned=(await f.open(await f.prepare(f.input))).workItemId;
  const inv=await f.inv();
  const bindingId=inv.accounts.find(t=>t.platform==='x').bindingId;
  const zero=await write('accept_goals',{stage:{number:1,startsOn:f.day,timeZone:'UTC',expectedRevision:1},
    goals:[{platform:'x',positioningVersionId:inv.brandId,weeks:[0,0,0,0],source:'user',expectedVersion:1,bindingId}]});
  for(const goalId of [null,zero.goals[0].id])await assert.rejects(
    f.change(planned,'x',true,'article',{goalId}),/GROWTH_VERSION_CONFLICT/);
  assert.equal(await get(planned,'x'),undefined);
  console.log('PASS zero goal and omitted goal cannot bypass the existing plan');
  const w=await f.create('youtube',{youtube:'video',tiktok:'video',x:'article'});
  const project=()=>rpc(db,'growth_target_preparation',a,b,w);
  const row=async p=>(await project()).targets.find(t=>t.platform===p);
  const review=async p=>(await row(p)).basisReview;
  const version=id=>one('select * from growth_platform_versions where id=$1',id);
  const origin=()=>one('select * from growth_work_origins where work_item_id=$1',w);
  const update=async (value,brand=false)=>f.confirm({reviewed:true,overrides:{fields:[{step:f.step,field:f.field,schema:f.schema,value}]},
    ...brand?{action:'brand',sourceId:(await f.inv()).brandId,include:[]}:{action:'bind',mode:'independent',accountId:f.tt}});
  const command=async p=>f.cmd(w,p,'rebase',{}, {previewHash:(await review(p)).previewHash,confirmed:true});
  const shared=await f.share(w,null,['generate']);
  const old=await act(w,'tiktok','simulate');
  const original=await version(old.versionId);
  const x=await act(w,'x','edit',{body:'保留我的正文'});
  const start=await origin();
  await update('CHANGED-A');
  await db.query('begin read only');
  const preview=await review('tiktok');
  assert.deepEqual(await review('tiktok'),preview);
  assert.doesNotMatch(JSON.stringify(preview),/TT-PRIVATE|CHANGED-A/);
  assert.ok(preview.changedFields.length>0);
  const detail={businessId:b,workItemId:w,targetId:preview.targetId,previewHash:preview.previewHash};
  const diff=await rpc(db,'growth_basis_detail',a,detail);
  assert.equal(diff.changes[0].before,'TT-PRIVATE');
  assert.equal(diff.changes[0].after,'CHANGED-A');
  assert.doesNotMatch(JSON.stringify(diff),/IG-PRIVATE/);
  await db.query('commit');
  await assert.rejects(rpc(db,'growth_basis_detail',a,{...detail,targetId:null}),/GROWTH_VERSION_CONFLICT/);
  await assert.rejects(rpc(db,'growth_basis_detail',randomUUID(),detail),/GROWTH_NOT_FOUND/);
  for(const role of ['anon','authenticated','service_role']){
    const privileges=await db.query(`select proname from pg_proc where pronamespace='public'::regnamespace
      and proname=any($1) and has_function_privilege($2,oid,'EXECUTE')`,
      [['growth_basis_detail','growth_shared_basis','growth_target_preparation','growth_refresh_material','growth_basis_fields','growth_map_direct',
        'growth_request_cancel','growth_resolve_target','growth_platform_save','growth_attempts','growth_derive_work'],role]);
    assert.deepEqual(privileges.rows,[]);
  }
  const stale=await command('tiktok');
  await db.query("update profiles set membership_level='free' where id=$1",[a]);
  assert.deepEqual(await rpc(db,'growth_basis_detail',a,detail),diff);
  await assert.rejects(f.save(stale),/MEMBER|SUBSCRIPTION|REPORT_PAID/);
  await db.query("update profiles set membership_level='gold' where id=$1",[a]);
  await update('CHANGED-B');
  await assert.rejects(rpc(db,'growth_basis_detail',a,detail),/GROWTH_VERSION_CONFLICT/);
  await assert.rejects(f.save(stale),/GROWTH_VERSION_CONFLICT/);
  const cmd=await command('tiktok');
  for(const bad of [{confirmed:false},{previewHash:null},{assets:[]},{fields:{body:'偷换'}}])
    await assert.rejects(f.save({...cmd,...bad}),/GROWTH_INPUT_INVALID/);
  await assert.rejects(f.save({...cmd,businessId:randomUUID()}),/GROWTH_NOT_FOUND/);
  await assert.rejects(rpc(db,'growth_platform_save',randomUUID(),cmd),/GROWTH_NOT_FOUND/);
  await assert.rejects(f.save({...cmd,targetId:(await get(w,'x')).id}),/GROWTH_VERSION_CONFLICT/);
  console.log('PASS read-only field differences, stale confirmation, target and actor boundaries');
  assert.equal(db.host,'127.0.0.1');
  const other=new Client({host:db.host,port:db.port,user:db.user,database:db.database});
  await other.connect();
  try {
    await other.query("select set_config('request.jwt.claim.sub',$1,false)",[a]);
    await other.query("set statement_timeout='12s'");
    const [first,duplicate]=await Promise.all([f.save(cmd),f.save(cmd,other)]);
    assert.deepEqual(first,duplicate);
    assert.deepEqual(await f.save(cmd),first);
    const next=await version(first.versionId);
    assert.equal(next.version,2);
    assert.equal(next.previous_id,original.id);
    assert.equal(next.root_id,next.id);
    assert.notEqual(next.turn_id,original.turn_id);
    assert.equal(next.status,'draft');
    assert.deepEqual(next.assets,[]);
    assert.deepEqual(await version(original.id),original);
    assert.equal((await row('tiktok')).basisReview,null);
    assert.equal((await get(w,'x')).selected_id,x.versionId);
    assert.equal((await one('select policy from turns where id=$1',next.turn_id)).policy.historyItems,0);
    const sid=await f.sess(w,'tiktok');
    const mat=await one('select * from runtime_scope_material where session_id=$1 order by revision desc limit 1',sid);
    assert.equal(Number(mat.revision),2);
    assert.match(mat.content.material,/CHANGED-B/);
    assert.doesNotMatch(mat.content.material,/TT-PRIVATE|CHANGED-A/);
    await assert.rejects(f.save({...cmd,requestId:randomUUID()}),/GROWTH_VERSION_CONFLICT/);
    const {workMaterial,limits,stopLoss,simulation}=(await one('select policy from turns where id=$1',next.turn_id)).policy;
    const frozen={q:1,uTurnUsd:0,workMaterial,limits,stopLoss,simulation,minCredits:0,historyItems:0};
    await assert.rejects(rpc(db,'turn_open',a,sid,randomUUID(),'chat',{...frozen,gCredits:0,historyItems:10},null),/TURN_SESSION_DENIED/);
    await assert.rejects(rpc(db,'turn_open',a,sid,randomUUID(),'chat',{...frozen,billing:'actual',overdraftCredits:0,continueOf:Number(original.turn_id)},null),/TURN_SESSION_DENIED/);
    await act(w,'tiktok','edit',{title:'新标题'});
    await db.query('begin');
    try{
      await db.query('delete from growth_strategy_bindings where actor_id=$1 and id=$2',[a,original.binding_id]);
      await db.query('set constraints all immediate');
      assert.equal((await version(original.id)).body,null);
      assert.equal((await version(next.id)).previous_id,original.id);
      assert.equal(await rpc(db,'growth_platform_allowed',a,next.id),true);
    }finally{await db.query('rollback');}
    console.log('PASS concurrent double confirmation, fresh video proof, retained history and new edit');
    await act(w,'x','final');
    const pid=(await f.fire(await f.conf(w,'x'))).publicationId;
    await update('NEW-BRAND',true);
    assert.equal((await row('x')).state,'locked');
    assert.equal(await review('x'),null);
    await assert.rejects(f.save({...await f.cmd(w,'x','rebase'),confirmed:true,previewHash:'0'.repeat(64)}),/GROWTH_TARGET_PUBLISHED/);
    const cancel={workItemId:w,publicationId:pid,revision:(await f.pub(pid)).revision,requestId:randomUUID()};
    for(const event of ['published','failed','unknown','cancelled'])
      await assert.rejects(write('request_cancel',{...cancel,event}),/GROWTH_INPUT_INVALID/);
    const waiting=await write('request_cancel',cancel);
    assert.deepEqual(await write('request_cancel',cancel),waiting);
    assert.equal((await row('x')).reason,'cancelling');
    await f.resolve(w,pid,'published');
    const pick=await command('x');
    const race=await Promise.allSettled([f.save(pick),f.save({...pick,requestId:randomUUID()},other)]);
    assert.equal(race.filter(r=>r.status==='fulfilled').length,1,JSON.stringify(race));
    assert.match(race.find(r=>r.status==='rejected').reason.message,/GROWTH_VERSION_CONFLICT/);
    const draft=await version((await get(w,'x')).selected_id);
    assert.equal(draft.body,'保留我的正文');
    assert.equal(draft.status,'draft');
    assert.equal(draft.brand_version_id,(await f.inv()).brandId);
    assert.equal((await f.receipt(pid)).state,'published');
    assert.equal((await f.receipt(pid)).body,draft.body);
    assert.equal((await row('x')).publicationId,null);
    await act(w,'x','edit',{body:'按新定位继续写'});
    await act(w,'x','final');
    assert.equal((await row('x')).state,'ready');
    console.log('PASS pending lock, published fork, conflicting windows, old receipt and new draft');
    const sharedReview=(await project()).sharedReview;
    const change={requestId:randomUUID(),workItemId:w,manifestRevision:await f.man(w),previewHash:sharedReview.previewHash,confirmed:true};
    const result=await write('shared_basis',change);
    assert.deepEqual(await write('shared_basis',change),result);
    assert.equal((await origin()).brand_version_id,start.brand_version_id);
    assert.equal((await project()).sharedReview,null);
    assert.equal((await f.sharePreview(w,null)).needsRoot,true);
    const fresh=await f.share(w,null,['generate']);
    assert.notEqual(fresh.bodyId,shared.bodyId);
    assert.equal(await rpc(db,'opc_content_allowed',a,shared.bodyId),true);
    assert.equal((await one('select shared_brand_id from opc_content_versions where id=$1',fresh.bodyId)).shared_brand_id,draft.brand_version_id);
    console.log('PASS shared basis confirmation, preserved creation source and separate shared video root');
  }finally{await other.end();}
}
if(process.argv[1]===import.meta.filename){
  const env=await localDb();
  try{await run(env.client);}finally{await env.close();}
}
