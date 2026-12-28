/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {setTimeout as sleep} from 'node:timers/promises';
import {Client} from 'pg';
import {rpc} from '../erasure-b2a/cases.mjs';
import {erase} from '../content-erasure/cases.mjs';

// Hold the actor so both commands queue in a known order. No timing assumptions about which arrives first.
export async function replayRaces(db,a,command,w){
  assert.equal(db.host,'127.0.0.1');
  const connect=async()=>{
    const c=new Client({host:db.host,port:db.port,user:db.user,database:db.database});
    await c.connect();
    await c.query("select set_config('request.jwt.claim.sub',$1,false)",[a]);
    await c.query("set statement_timeout='12s'");
    return c;
  };
  const first=await connect(), second=await connect();
  const waiting=async c=>{
    for(let n=0;n<250;n++){
      const {rows}=await db.query('select cardinality(pg_blocking_pids($1))>0 as waiting',[c.processID]);
      if(rows[0].waiting)return;
      await sleep(15);
    }
    assert.fail('command did not reach the interleaving');
  };
  const {businessId,slotId}=command;
  const replay=c=>rpc(c,'growth_work_create',a,command);
  const take=c=>rpc(c,'growth_take_slot',a,{businessId,slotId,requestId:randomUUID(),expectedRevision:2,workItemId:w});
  const review=c=>rpc(c,'growth_decide_review',a,{businessId,requestId:randomUUID(),decision:'accepted',publicationId:randomUUID(),
    variable:'opening',change:'change',metric:'views',basis:{},target:{kind:'work',id:w}});
  try {
    for(const other of [take,review])for(const order of [[replay,other],[other,replay]]){
      const pending=[];
      await db.query('begin');
      try {
        await db.query('select id from profiles where id=$1 for update',[a]);
        for(const [i,c] of [first,second].entries()){
          pending.push(order[i](c).catch(e=>e));
          await waiting(c);
        }
      } finally {await db.query('rollback');}
      const results=await Promise.all(pending);
      for(const [i,value] of results.entries()){
        // A missing source publication is refused only after acquiring the relevant locks.
        if(order[i]===review)assert.equal(value.message,'GROWTH_NOT_FOUND');
        else {
          if(value instanceof Error)throw value;
          assert.equal(value.workItemId,w);
        }
      }
    }
  } finally {await Promise.all([first.end(),second.end()]);}
  console.log('X02 replay vs take and review in both orders');
}

export async function conversationDeletion(db,a,w,rows,brandSession,accountId){
  const strategy=(await db.query(`select d.session_id from opc_account_strategy_drafts q join opc_drafts d using(draft_id)
    where q.actor_id=$1 and q.account_project_id=$2 and q.current`,[a,accountId])).rows[0].session_id;
  const sessionIds=rows.map(row=>row.id);
  const messages=async()=> (await db.query(`select session_id,content,visible from session_messages
    where session_id=any($1) and content<>'' order by session_id,seq`,[sessionIds])).rows;
  for(const sid of [brandSession,strategy]){
    await db.query('begin');
    try {
      for(const {id} of rows){
        await db.query(`with inserted as (
          insert into turns(actor_id,session_id,request_id,kind,state,close_kind,policy,delivered,stopped_by_user,closed_at)
          values($1,$2,gen_random_uuid(),'chat','closed','completed','{}',true,false,now()) returning id
        ) insert into session_messages(session_id,seq,role,turn_id,content,content_hash,visible)
          select $2,n,role,inserted.id,role,encode(sha256(convert_to(role,'utf8')),'hex'),true
          from inserted cross join (values (1,'user'),(2,'assistant')) msg(n,role)`,[a,id]);
      }
      const before=await messages();
      assert.equal(before.length,6);
      const preview=await rpc(db,'opc_chat_delete',a,sid,'preview',null);
      if(sid===strategy)await rpc(db,'opc_chat_delete',a,sid,'empty',null);
      else await rpc(db,'opc_chat_delete',a,sid,'discard',preview.revision);
      assert.deepEqual(await messages(),before);
      for(const {id,content} of rows){
        assert.deepEqual((await db.query('select content from runtime_scope_material where session_id=$1',[id])).rows[0].content,content);
        const allowed=(await db.query('select bill2_scope_allowed($1,scope) ok from runtime_sessions where id=$2',[a,id])).rows[0].ok;
        assert.equal(allowed,false);
      }
      await erase(db,{actor:a},'artifact',w);
      assert.deepEqual(await messages(),[]);
    } finally {await db.query('rollback');}
  }
  console.log('X01 brand and empty strategy conversation deletion preserve unrelated messages, work deletion clears them');
}
