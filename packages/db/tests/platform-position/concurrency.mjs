/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {Client} from 'pg';
import {read} from '../runtime-view-perf/local-db.mjs';
import {rpc} from '../erasure-b2a/cases.mjs';
import {brand,original} from './delivery.mjs';
import {make,finishLegacy} from './recovery.mjs';

async function duringEdit(db,f,operate) {
  const {round}=await f.revise();
  const st=(await db.query('select steps from artifact_rounds where id=$1',[round])).rows[0].steps.s;
  // Pause a legacy edit after its first business KEY SHARE. The peer must not
  // wait for that lock while holding the profile/session locks needed by the edit.
  await db.query('begin');
  try {
    await rpc(db,'opc_assert_business_writable',f.actor,{draftId:f.draft});
    await operate();
    const values={...st.information,extra:{...st.information.extra,value:'新方向'}};
    const edit=await rpc(db,'opc_information',f.actor,f.draft,'s',randomUUID(),st.version,JSON.stringify(values));
    assert.equal(edit.values.extra.value,'新方向');
    await db.query('commit');
  } catch (err) { await db.query('rollback'); throw err; }
}

async function concurrentEdits(db,peer) {
  const f=await brand(db);
  await duringEdit(db,f,async()=>{
    const renamed=await rpc(peer,'opc_account_ui_change',f.actor,randomUUID(),f.yt,1,'新名称');
    assert.equal(renamed.displayName,'新名称');
  });
  console.log('PASS legacy rename during positioning edit');

  // Helpers close over their connection. Keep all account writes on the peer.
  const legacy=await make(peer);
  const {draftId}=await rpc(peer,'opc_account_strategy_begin',legacy.actor,legacy.ig,randomUUID());
  const [draft]=(await peer.query('select * from opc_drafts where draft_id=$1',[draftId])).rows;
  await duringEdit(db,legacy,async()=>{
    const saved=await finishLegacy(peer,legacy,draftId,draft);
    assert.equal(saved.destinationId,legacy.ig);
    assert.ok(saved.versionId);
  });
  console.log('PASS legacy account finalize during positioning edit');

  for(const mode of ['independent','adapt']) {
    const account=await make(peer);
    await account.apply({action:'enable'});
    const {step,field,schema}=(await account.read()).fields[0];
    await duringEdit(db,account,async()=>{
      const saved=await account.apply({action:'bind',mode,accountId:account.ig,reviewed:true,
        overrides:{fields:[{step,field,schema,value:'账号新定位'}]}});
      assert.equal(saved.applied,1);
    });
    const current=(await account.read()).accounts.find(x=>x.id===account.ig);
    assert.equal(current.mode,mode);
    assert.equal(current.fields[0].value,'账号新定位');
    console.log('PASS',mode,'during positioning edit');
  }
}

export async function concurrency(db) {
  assert.equal(db.host,'127.0.0.1');
  const peer=new Client({host:db.host,port:db.port,user:db.user,database:db.database});
  await peer.connect();
  const double=async fn=>{
    const [left,right]=await Promise.allSettled([fn(db),fn(peer)]);
    for (const r of [left,right]) if(r.status==='rejected') throw r.reason;
    assert.deepEqual(left.value,right.value);
  };
  try {
    await peer.query("set statement_timeout='10s'");
    await concurrentEdits(db,peer);
    await db.query('create schema if not exists turn_test;'+read('packages/db/tests/turn-core/report-fixture.sql'));
    const a=randomUUID(),request=randomUUID(),turn=randomUUID();
    await db.query('insert into profiles(id,credits) values($1,1000)',[a]);
    const s=(await db.query('select turn_test.topic_source($1) v',[a])).rows[0].v;
    const {platform,account}=s;
    const it={id:randomUUID(),platform,account,title:'T',brief:'B',day:'2026-12-28',contentType:'article'};
    const items=JSON.stringify([it]);
    const result=await db.query(`insert into turns(actor_id,session_id,request_id,kind,state,close_kind,policy,delivered,stopped_by_user,closed_at)
      values($1,$2,$3,'chat','closed','completed','{}',true,false,now()) returning id`,[a,s.topicSession,turn]);
    await db.query(`insert into session_messages(session_id,seq,role,turn_id,content,content_hash)
      values($1,(select coalesce(max(seq),0)+1 from session_messages where session_id=$1),'assistant',$2,$3,
      encode(sha256(convert_to($3,'utf8')),'hex'))`,[s.topicSession,result.rows[0].id,items]);
    const expectedRevision=(await db.query('select revision from opc_accounts where actor_id=$1',[a])).rows[0].revision;
    await double(c=>rpc(c,'opc_adopt_topics_with_source_session',a,s.draft,request,0,s.version,items,
      JSON.stringify([{platform,account,expectedRevision}]),JSON.stringify([{itemId:it.id,executionId:turn}]),null,s.topicSession));

    const f=await brand(db),rid=randomUUID(),apply=randomUUID();
    const proposal=await rpc(db,'report_revision',f.actor,f.draft,'propose',rid,null,f.first.versionId,
      original+'\n改',{s:{intro:'评审后的定位'}},null);
    await double(c=>rpc(c,'report_revision',f.actor,f.draft,'apply',apply,rid,null,null,null,proposal.diffHash));
    console.log('PASS concurrent legacy topic adoption and report revision application');
  } finally { await peer.end(); }
}
