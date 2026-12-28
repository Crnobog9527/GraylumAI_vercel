/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {rpc} from '../erasure-b2a/cases.mjs';

export async function admission(db,a,rows,brand,tt,ig){
  const policy={q:1,uTurnUsd:0,gCredits:0,minCredits:0,historyItems:20,limits:{model:1,paidTools:0,freeTools:0,decisions:0},
    stopLoss:{limitUsd:1000,p:1,poolSize:1,uFastUsd:1,uBigUsd:1}};
  const strategy=async account=>(await db.query(`select d.session_id from opc_account_strategy_drafts q join opc_drafts d using(draft_id)
    where q.actor_id=$1 and q.account_project_id=$2 and q.current`,[a,account])).rows[0].session_id;
  const attempt=async (sid,req,p,deny)=>{
    await db.query('savepoint probe');
    try{
      const run=rpc(db,'turn_open',a,sid,req,'chat',p,null);
      if(deny)await assert.rejects(run,/TURN_SESSION_DENIED/);
      else assert.ok((await run).turnId);
    }finally{await db.query('rollback to probe');}
  };
  for(const source of [brand,await strategy(tt),await strategy(ig),null]){
    await db.query('begin');
    try{
      const frozen=[];
      for(const {id,scope} of rows){
        const {work}=await rpc(db,'opc_work_check',a,id,false,null);
        const p={...policy,workMaterial:{revision:work.materialRevision,hash:work.materialHash}};
        const req=randomUUID();
        const opened=await rpc(db,'turn_open',a,id,req,'chat',p,null);
        await rpc(db,'turn_close',a,opened.turnId,'completed',JSON.stringify([{role:'user',content:'我的问题'},{role:'assistant',content:'旧消息'}]),true);
        frozen.push({id,req,p,scope});
      }
      if(source){
        const preview=await rpc(db,'opc_chat_delete',a,source,'preview',null);
        await rpc(db,'opc_chat_delete',a,source,source===brand?'discard':'empty',source===brand?preview.revision:null);
      }else await rpc(db,'runtime_material',a,rows[0].id,'revoke',null,1,null);
      let refused=0;
      for(const {id,req,p,scope} of frozen){
        const denied=source?!await rpc(db,'bill2_scope_allowed',a,scope):id===rows[0].id;
        if(denied)refused++;
        await attempt(id,randomUUID(),p,denied);
        await attempt(id,req,p,denied);
        await attempt(id,randomUUID(),policy,true);
        await attempt(id,randomUUID(),{...p,workMaterial:{revision:1,hash:'f'.repeat(64)}},true);
      }
      assert.ok(refused>0);
    }finally{await db.query('rollback');}
  }
  console.log('X01 scoped admission: revoked source, revoked material, missing/forged marker and replay denied, unrelated scope stays open');
}
