/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {Client} from 'pg';
import {localDb,read} from '../runtime-view-perf/local-db.mjs';
import {brand,hash} from '../platform-position/delivery.mjs';
import {legacyVoiceCases} from './voice-legacy.mjs';
import {rpc} from '../erasure-b2a/cases.mjs';

const db=await localDb(), c=db.client;
const one=async (sql,...args)=>(await c.query(sql,args)).rows[0];
const rollback=async fn=>{
  await c.query('begin');
  try {await fn();} finally {await c.query('rollback');}
};
try {
  await c.query(read('packages/db/tests/erasure-b2a/fixture.sql'));
  await c.query(read('packages/db/tests/content-erasure/fixture.sql')
    .replace("gen_random_uuid(),'{}',repeat('b'",`gen_random_uuid(),'{"files":[{"path":"report.md"}]}',repeat('b'`));
  await c.query(read('packages/db/tests/voice/fixture.sql'));
  const {actor:a,business:businessId,ig,yt}=await brand(c);
  await c.query("select set_config('request.jwt.claim.sub',$1,false)",[a]);
  await c.query("update profiles set membership_level='gold' where id=$1",[a]);
  const change={action:'enable'};
  const {previewHash}=await rpc(c,'growth_position_preview',a,{businessId,change});
  await rpc(c,'growth_position_confirm',a,{businessId,requestId:randomUUID(),change,previewHash});
  const work={businessId,primary:'youtube',title:'陶艺',forms:{instagram:'image_text',youtube:'video'}};
  const sessions=async work=>{
    const {workItemId}=await rpc(c,'growth_work_create',a,{...work,requestId:randomUUID(),
      previewHash:(await rpc(c,'growth_work_preview',a,work)).previewHash});
    return (await c.query(`select id,scope,work_material_stamp as stamp from runtime_sessions
      where actor_id=$1 and scope->>'workItemId'=$2 and scope?'audience'`,[a,workItemId])).rows;
  };
  const rows=await sessions(work);
  assert.equal(rows.length,3);
  const [shared,A,B]=['shared','instagram','youtube'].map(key=>rows.find(s=>(s.scope.platform??s.scope.audience)===key));
  const doc=(await one("select voice_test.doc($1,'article') id",a)).id;
  await c.query(`insert into library_item_scopes(actor_id,source_kind,source_id,document_id,business_id,source_version,source_purpose,access_mode)
    values($1,'document',$2,$2,$3,1,'authored','shared')`,[a,doc,businessId]);
  await legacyVoiceCases({c,one,rollback,a,businessId,ig});
  const v=randomUUID(), both={[ig]:'instagram',[yt]:'youtube'}, onlyB={[yt]:'youtube'};
  await c.query(`insert into voice_profile_versions(id,actor_id,request_id,version,status,profile,confirmed_at,
    selection_mode,origin_business_id,sample_access,allow_shared)
    values($1,$2,$3,1,'confirmed','{"tone":"test"}',now(),'selected',$4,$5,true)`,[v,a,randomUUID(),businessId,{[doc]:1}]);
  await c.query('insert into voice_profiles(actor_id,confirmed_version_id,enabled) values($1,$2,true)',[a,v]);
  const narrow=(targets,client=c)=>client.query(`update library_item_scopes set revision=revision+1,
    access_revision=access_revision+1,access_mode='targets',targets=$2 where document_id=$1`,[doc,targets]);
  const policy=s=>({voiceVersionId:v,workMaterial:s.stamp});
  const tomb=(s,pol=policy(s))=>rpc(c,'turn_tombstones',a,s.id,pol);
  const check=async (s,want)=>{
    const pair=await one(`select voice_visible(x,$2) as entry,voice_turn_visible(x,$2,$3) as checkpoint
      from voice_profile_versions x where x.id=$1`,v,s.id,s.stamp);
    assert.deepEqual(pair,{entry:want,checkpoint:want});
    assert.equal((await tomb(s)).voiceSourceRevoked,!want,s.scope.audience+':'+s.scope.platform);
  };
  for(const role of ['anon','authenticated','service_role']){
    for(const name of ['turn_base_tombstones','voice_turn_selected','voice_scope_allowed','voice_turn_visible']){
      assert.equal((await one(`select has_function_privilege($1,p.oid,'execute') allowed from pg_proc p
        where p.pronamespace='public'::regnamespace and p.proname=$2`,role,name)).allowed,false);
    }
  }
  for (const s of rows) await check(s,true);
  await rollback(async()=>{
    // Even a grant open to the entire brand cannot authorize a stale target mapping.
    await c.query("update opc_accounts set account_key='erased:'||project_id,erased_at=now() where project_id=$1",[ig]);
    await check(A,false);
    await check(B,true);
  });
  await rollback(async()=>{
    await narrow(both);
    await check(shared,false);
    await check(A,true);
    await check(B,true);
    await narrow(onlyB);
    await check(A,false);
    await check(B,true);
    await narrow(both);
    await check(A,false);
    await narrow({[ig]:'instagram'});
    await check(B,false);
    assert.equal((await tomb(A,{})).voiceSourceRevoked,false);
  });
  console.log('PASS selected: shared -> A+B -> B, no resurrection, all revoked');
  await narrow(both);
  for(const sql of [
    "update opc_businesses set archived_at=now() where id=$1",
    "update runtime_sessions set work_mapping_closed=true where id=$1",
    "update runtime_sessions set start_payload=jsonb_build_object('scope','{}'::jsonb) where id=$1",
    "update runtime_sessions set work_material_stamp=null where id=$1",
    "update runtime_sessions set scope=scope||'{\"platform\":\"x\"}' where id=$1",
    "update runtime_sessions set content_deleted_at=now() where id=any(select unnest(work_basis_sessions) from runtime_sessions where id=$1)",
  ]) await rollback(async()=>{
    await c.query(sql,[sql.includes('opc_businesses')?businessId:A.id]);
    await check(A,false);
  });
  assert.equal((await tomb(A,{...policy(A),workMaterial:{revision:1,hash:'bad'}})).voiceSourceRevoked,true);
  assert.equal((await tomb(A,{voiceVersionId:v})).voiceSourceRevoked,true);
  assert.equal((await rpc(c,'turn_tombstones',randomUUID(),A.id,policy(A))).voiceSourceRevoked,true);
  await rollback(async()=>{
    await c.query("update voice_profile_versions set status='superseded' where id=$1",[v]);
    assert.equal((await tomb(A)).voiceSourceRevoked,true);
  });
  console.log('PASS selected: actor, archived brand, mapping, account/platform, material and status checks');

  const base={q:100,uTurnUsd:0.1,gCredits:60,minCredits:10,uModelCredits:30,historyItems:0,inputBytes:1000,
    limits:{model:3,paidTools:1,freeTools:1},stopLoss:{limitUsd:1000,p:8,poolSize:8,uFastUsd:1,uBigUsd:5}};
  const open=async(s,pol={})=>(await rpc(c,'turn_open',a,s.id,randomUUID(),'chat',{...base,...policy(s),...pol})).turnId;
  const begin=(id,seq=1)=>rpc(c,'turn_call_begin',a,id,seq,'model',randomUUID(),null,null,hash('request'),0.02,6);
  const actualPolicy={gCredits:undefined,uModelCredits:undefined,billing:'actual',overdraftCredits:20,minCredits:4,uTurnUsd:0};
  const beginActual=id=>rpc(c,'turn_call_begin',a,id,1,'model',randomUUID(),null,null,hash('actual'),
    null,6,0.01,0.005,0.00001,1000,100,true);
  const raw='{"choices":[{"message":{"content":"PRIVATE"}}]}';
  const record=(id,seq=1)=>rpc(c,'turn_call_record',a,id,seq,'ok',0.01,0.009,{tokens:123},'gen-'+id,hash(raw),raw);
  const messages=JSON.stringify([{role:'user',content:'我的问题'},{role:'assistant',content:'PRIVATE'}]);
  const close=(id,kind='completed')=>rpc(c,'turn_close',a,id,kind,messages,true,false,null,{steps:[{id:'1',tool:'other',state:'done'}]});
  const bodies=async id=>(await one('select count(*)::int n from turn_call_raw where turn_id=$1',id)).n;
  const roles=async id=>(await c.query('select role from session_messages where turn_id=$1 order by seq',[id])).rows.map(r=>r.role);
  await rollback(async()=>{
    const id=await open(A);
    await narrow(onlyB);
    assert.equal((await begin(id)).voiceSourceRevoked,true);
    await rpc(c,'turn_call_record',a,id,1,'not_sent',null,null,{},null,hash('none'),null);
    assert.equal((await close(id)).chargedCredits,0);
    assert.deepEqual(await roles(id),['user']);
    const result=await beginActual(await open(A,actualPolicy));
    assert.equal(result.voiceSourceRevoked,true);
  });
  console.log('PASS both call_begin overloads detect revocation; not_sent charges nothing');

  const balance=async()=>(await one('select credits from profiles where id=$1',a)).credits;
  const evidence=id=>one(`select status,usage,provider_id,payload_hash,nominal_usd,actual_usd,cost_pending,budget_conflict
    from turn_calls where turn_id=$1 and seq=1`,id);
  const spend=()=>one('select sum(reserved_usd) reserved,sum(spent_usd) spent from daily_spend');
  const ledger=async id=>(await c.query(`select amount,reason_code,ledger_type,balance_before,balance_after,idempotency_key
    from credit_transactions where user_id=$1 and source_id=$2 order by idempotency_key`,[a,String(id)])).rows;
  const settled=id=>one('select charged_credits,absorbed_credits,settlement,steps from turns where id=$1',id);
  const initial=await balance();
  for(const [policyOverride,dispatch] of [[{},begin],[actualPolicy,beginActual]]) await rollback(async()=>{
    const id=await open(A,policyOverride);
    await dispatch(id);
    await c.query('savepoint before_receipt');
    // Control: identical provider evidence, same turn and erased outcome, body allowed at receipt time.
    await record(id);
    assert.equal(await bodies(id),1);
    const receipt=await evidence(id);
    assert.equal(receipt.provider_id,'gen-'+id);
    assert.deepEqual(receipt.usage,{tokens:123});
    assert.equal(receipt.payload_hash,hash(raw));
    assert.equal(Number(receipt.nominal_usd),0.01);
    assert.equal(Number(receipt.actual_usd),0.009);
    assert.equal(receipt.cost_pending,false);
    await close(id,'erased');
    const fees=await settled(id), entries=await ledger(id), costs=await spend(), credits=await balance();
    assert.deepEqual(fees,{charged_credits:6,absorbed_credits:0,settlement:'done',steps:null});
    assert.equal(credits,initial-6);
    assert.ok(entries.length);
    assert.equal(Number(costs.reserved),0);

    await c.query('rollback to before_receipt');
    await narrow(onlyB);
    for(let n=0;n<2;n++){
      assert.equal((await record(id)).voiceSourceRevoked,true);
      assert.equal(await bodies(id),0);
      assert.deepEqual(await evidence(id),receipt);
    }
    for(let n=0;n<2;n++){
      const result=await close(id);
      assert.equal(result.closeKind,'erased');
      assert.equal(result.replay,n===1);
      assert.deepEqual(await roles(id),['user']);
      assert.deepEqual(await settled(id),fees);
      assert.deepEqual(await ledger(id),entries);
      assert.deepEqual(await spend(),costs);
      assert.equal(await balance(),credits);
    }
  });
  console.log('PASS both billing policies before receipt: all cost evidence, ledger, balance and holds identical, duplicate receipt/close safe');
  await rollback(async()=>{
    const id=await open(A);
    await begin(id);
    await narrow(onlyB);
    assert.equal((await close(id)).settlement,'pending');
    assert.equal((await evidence(id)).cost_pending,true);
    await record(id);
    assert.equal(await bodies(id),0);
    assert.equal((await evidence(id)).provider_id,'gen-'+id);
    assert.equal((await rpc(c,'turn_recover',a,id,'settle')).settlement,'done');
    assert.equal(Number((await spend()).reserved),0);
    assert.equal(await balance(),initial-6);
  });
  await rollback(async()=>{
    const id=await open(A,{gCredits:15,minCredits:10,uModelCredits:10});
    await begin(id);
    await record(id);
    assert.equal((await begin(id,2)).paused,true);
    const resume=()=>rpc(c,'turn_resume_read',a,A.id,id);
    assert.equal((await resume()).calls[0].body,raw);

    // The bound version decides, even if the current pointer no longer identifies it.
    await c.query('savepoint before_change');
    await c.query('update voice_profiles set enabled=false where actor_id=$1',[a]);
    await assert.rejects(resume(),/TURN_RESUME_DENIED/);
    await c.query('rollback to before_change');
    await c.query('select voice_delete_versions($1,array[$2::uuid])',[a,v]);
    assert.equal((await resume()).calls[0].body,raw,'deleted versions retain the original replay rule');
    await c.query('rollback to before_change');

    // A later segment can be unvoiced but its replay still includes the first segment's body.
    await c.query('savepoint first_pause');
    const continued={...base,workMaterial:A.stamp,gCredits:15,uModelCredits:10,limits:{...base.limits,model:2}};
    const {turnId:next}=await rpc(c,'turn_open',a,A.id,randomUUID(),'chat',continued,id);
    await begin(next);
    await record(next);
    assert.equal((await begin(next,2)).paused,true);
    const replay=()=>rpc(c,'turn_resume_read',a,A.id,next);
    assert.equal((await replay()).calls.length,2);
    await narrow(onlyB);
    await assert.rejects(replay(),/TURN_RESUME_DENIED/);
    await c.query('rollback to first_pause');

    await narrow(onlyB);
    await c.query('savepoint denied');
    await assert.rejects(resume(),/TURN_RESUME_DENIED/);
    await c.query('rollback to denied');
    await c.query("update turns set updated_at=now()-interval '25 hours' where id=$1",[id]);
    assert.equal((await rpc(c,'turn_recover',a,id,'expire')).closeKind,'expired');
    assert.equal(await bodies(id),0);
    assert.equal(await balance(),initial);
  });
  await rollback(async()=>{
    const id=await open(A);
    await begin(id);
    await c.query('select voice_delete_versions($1,array[$2::uuid])',[a,v]);
    assert.equal((await record(id)).voiceSourceRevoked,true);
    assert.equal((await close(id)).closeKind,'erased');
    assert.equal(await bodies(id),1,'deletion retains the original chat receipt behaviour');
    assert.equal(await balance(),initial-6);
  });
  console.log('PASS late receipt, resume refusal and expiration cleanup');

  const peer=new Client({host:c.host,port:c.port,user:c.user,database:c.database});
  await peer.connect();
  try {
    await peer.query("set statement_timeout='3s'");
    const draft=async s=>{
      const id=await open(s,{gCredits:24,uModelCredits:20});
      assert.equal((await begin(id)).voiceSourceRevoked,false);
      await record(id);
      assert.equal(await bodies(id),1);
      return id;
    };
    const history=await draft(A);
    assert.equal((await close(history)).closeKind,'completed');
    const second=(await sessions({...work,title:'陶艺二'})).find(s=>s.scope.platform==='instagram');
    const overlapping=await draft(A), retained=await draft(B), lost=await draft(second);
    await c.query('begin');
    assert.equal((await close(overlapping)).closeKind,'completed');
    // Revoke while the close still holds its locks. The checkpoint already saw a valid grant.
    await narrow(onlyB,peer);
    await c.query('commit');
    assert.equal((await close(retained)).closeKind,'completed');
    for(const id of [history,overlapping,retained]){
      assert.deepEqual(await roles(id),['user','assistant']);
      assert.equal(await bodies(id),1);
    }
    await check(second,false);
    await check(B,true);
    await c.query('begin');
    assert.equal((await close(lost)).closeKind,'erased');
    assert.equal(await bodies(lost),0);
    await c.query('rollback');
    assert.equal(await bodies(lost),1);
    assert.equal((await close(lost)).closeKind,'erased');
    assert.equal(await bodies(lost),0);
    assert.deepEqual(await roles(lost),['user']);
    assert.equal(await bodies(history),1);
  } finally {await peer.end();}
  console.log('PASS two connections: completed, overlapping, retained, and revoked before close; atomic cleanup');
} finally {await db.close();}
