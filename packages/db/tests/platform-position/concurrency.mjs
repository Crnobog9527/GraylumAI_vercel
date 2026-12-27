/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {Client} from 'pg';
import {read} from '../runtime-view-perf/local-db.mjs';
import {rpc} from '../erasure-b2a/cases.mjs';
import {brand,original} from './delivery.mjs';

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
