/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {rpc} from '../erasure-b2a/cases.mjs';
import {hash} from '../platform-position/delivery.mjs';

// Existing writing voices follow the original pointer and switch rules, even on account-bound chats.
export async function legacyVoiceCases({c,one,rollback,a,businessId,ig}){
  const base={q:100,uTurnUsd:0.1,gCredits:15,minCredits:10,uModelCredits:10,historyItems:0,inputBytes:1000,
    limits:{model:3,paidTools:1,freeTools:1},stopLoss:{limitUsd:1000,p:8,poolSize:8,uFastUsd:1,uBigUsd:5}};
  const raw='{"choices":[{"message":{"content":"legacy"}}]}';
  const messages=JSON.stringify([{role:'user',content:'hello'},{role:'assistant',content:'legacy'}]);
  const begin=(id,seq=1)=>rpc(c,'turn_call_begin',a,id,seq,'model',randomUUID(),null,null,hash('request'),0.02,6);
  const record=id=>rpc(c,'turn_call_record',a,id,1,'ok',0.01,0.009,{tokens:1},'gen-'+id,hash(raw),raw);
  const balance=async()=>(await one('select credits from profiles where id=$1',a)).credits;
  const initial=await balance();
  const finish=async(id,charge,kind='completed')=>{
    const r=await rpc(c,'turn_close',a,id,'completed',messages,true);
    assert.equal(r.closeKind,kind);
    assert.equal(r.chargedCredits,charge);
    assert.equal(r.settlement,'done');
    assert.equal(await balance(),initial-charge);
    assert.equal((await one('select body from turn_call_raw where turn_id=$1 and seq=1',id)).body,raw);
    const roles=(await c.query('select role from session_messages where turn_id=$1 order by seq',[id])).rows.map(r=>r.role);
    assert.deepEqual(roles,kind==='completed'?['user','assistant']:['user']);
  };
  const scenario=fn=>rollback(async()=>{
    const {sid}=await one(`insert into runtime_sessions(actor_id,scope,start_request_id,start_payload,chat_account_id)
      values($1,jsonb_build_object('kind','positioning_draft','draftId',bill2_create_draft($1)),$2,'{}',$3) returning id sid`,
      a,randomUUID(),ig);
    const v=randomUUID();
    await c.query(`insert into voice_profile_versions(id,actor_id,request_id,version,status,profile,confirmed_at)
      values($1,$2,$3,1,'confirmed','{"tone":"legacy"}',now())`,[v,a,randomUUID()]);
    await c.query('insert into voice_profiles(actor_id,confirmed_version_id,enabled) values($1,$2,true)',[a,v]);
    const visible=async()=>(await one('select voice_visible(x,$2) ok from voice_profile_versions x where id=$1',v,sid)).ok;
    assert.equal(await visible(),true);
    const {turnId:id}=await rpc(c,'turn_open',a,sid,randomUUID(),'chat',{...base,voiceVersionId:v});
    assert.equal((await begin(id)).voiceSourceRevoked,false);
    await fn({id,sid,v,visible});
  });

  for(const [label,sql,key] of [
    ['archive brand','update opc_businesses set archived_at=now() where id=$1',businessId],
    ['remove account',"update opc_accounts set account_key='erased:'||project_id,erased_at=now() where project_id=$1",ig],
  ]) await scenario(async({id,visible})=>{
    await c.query(sql,[key]);
    assert.equal(await visible(),false,'a new chat cannot use the removed account');
    assert.equal((await record(id)).voiceSourceRevoked,false);
    await finish(id,6);
    console.log('PASS legacy',label,'completed, 6 credits');
  });

  const disable=()=>c.query('update voice_profiles set enabled=false where actor_id=$1',[a]);
  await scenario(async({id,sid,visible})=>{
    await c.query('update runtime_sessions set work_mapping_closed=true where id=$1',[sid]);
    assert.equal(await visible(),true);
    await disable();
    assert.equal((await record(id)).voiceSourceRevoked,true);
    await finish(id,6,'erased'); // Original pointer check still wins; the receipt body is retained.
  });

  for(const action of ['replace','disable']) await scenario(async({id,sid,v})=>{
    await record(id);
    assert.equal((await begin(id,2)).paused,true);
    const next={...base,limits:{...base.limits,model:2}};
    if(action==='replace'){
      next.voiceVersionId=randomUUID();
      await c.query("update voice_profile_versions set status='superseded' where id=$1",[v]);
      await c.query(`insert into voice_profile_versions(id,actor_id,request_id,version,status,profile,confirmed_at)
        values($1,$2,$3,2,'confirmed','{"tone":"new"}',now())`,[next.voiceVersionId,a,randomUUID()]);
      await c.query('update voice_profiles set confirmed_version_id=$2 where actor_id=$1',[a,next.voiceVersionId]);
    } else await disable();
    const replay=await rpc(c,'turn_resume_read',a,sid,id);
    assert.deepEqual(replay.calls.map(call=>call.body),[raw]);
    const {turnId:resumed}=await rpc(c,'turn_open',a,sid,randomUUID(),'chat',next,id);
    assert.equal((await one('select charged_credits from turns where id=$1',id)).charged_credits,0);
    await begin(resumed);
    await record(resumed);
    await finish(resumed,12); // Six carried from the pause and six for the new call, charged once.
    console.log('PASS legacy',action,'while paused, replayed once, completed, 0 + 12 credits');
  });
}
