/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
// BILL-ACTUAL PR-2b (Owner 12-08, option B): a content reply cut where the balance ran out and its continuations save as one.
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';

export async function saveChainCases(t){
 const {c,one,open,record,account,policy,refusal,hash,report}=t;
 const asService=async run=>{await c.query('set role service_role');try{return await run();}finally{await c.query('reset role');}};
 const call=(sql,args)=>asService(()=>one(`select ${sql} v`,args));
 const actual=(over={})=>{const {gCredits,uModelCredits,...base}=policy();
  return {...base,billing:'actual',overdraftCredits:20,minCredits:4,uTurnUsd:0,...over};};
 const workspace=async()=>{const a=await account(1000),f=await one('select d7_test.artifacts($1) v',[a.actor]);
  await c.query(`update artifact_projects w set source_project_id=i.account_project_id from opc_items i
   where i.work_item_id=w.id and w.id=$1`,[f.workItem]);
  return {a:{...a,session:f.session},actor:a.actor,item:f.workItem,session:f.session};};
 const begin=(w,turn)=>one('select turn_call_begin($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16) v',
  [w.actor,turn,1,'model',randomUUID(),null,null,hash('chain'+turn),null,6,0.01,0.005,0.00001,1000,100,true]);
 // One reply of the conversation: the user's words only on the first, the assistant's text, cut where the balance ran out or not.
 const reply=async(w,{text,user=null,cut=false,extra={},delivered=true})=>{
  const o=await open(w.a,{session:w.session,pol:actual(extra)});
  await begin(w,o.turnId);await record(w.a,o.turnId,1,{n:0.001,actual:0.001});
  const messages=delivered?[...(user?[{role:'user',content:user}]:[]),{role:'assistant',content:text}]:[];
  await one('select turn_close($1,$2,$3,$4,$5,$6,$7) v',[w.actor,o.turnId,delivered?'completed':'failed',JSON.stringify(messages),
   delivered,!delivered,cut?'turn_balance_cut':null]);
  return o.turnId;};
 const save=(w,{kind,id,expected,request=randomUUID()})=>
  call('opc_content_from_turn($1,$2,$3,$4,$5,$6,$7,$8)',[w.actor,w.item,request,expected,kind,'final',id,null]);
 const latest=async(w,kind)=>Number(await one('select coalesce(max(version),0) v from opc_content_versions where work_item_id=$1 and kind=$2',[w.item,kind]));
 const sourceOf=id=>one('select source_content_id v from opc_content_versions where id=$1',[id]);

 // Combined replies save two distinct sections, even across a continuation. Never fall back to an older storyboard.
 {
  const w=await workspace();
  const script=await save(w,{kind:'script',id:await reply(w,{text:'SCRIPT'}),expected:await latest(w,'script')});
  const workSources=[{kind:'script',contentId:script.id}];
  for(const [name,storyHeading,editHeading,advice='cut '+name] of [
   ['first','## 分镜','## 剪辑建议'],['second','### 分镜','### 剪辑建议'],
   ['bold','**分镜**','**剪辑建议**'],['table','## 分镜表','## 剪辑建议'],
   ['A\n### 分镜表\nB','## 分镜','## 剪辑建议'],
   ['A\n**分镜表**\nB','## 分镜','## 剪辑建议'],
   ['A\n**分镜表**：\nB','## 分镜','## 剪辑建议'],
   ['A','## 分镜','## 剪辑建议','cut\n**分镜**\nC'],
   ['A\n#### 分镜表\nB','### 分镜','### 剪辑建议'],
   ['colon','**分镜：**','**剪辑建议：**']
  ]){
   const first=await reply(w,{text:storyHeading+'\n'+name+'\n\n'+editHeading.slice(0,-2),cut:true,extra:{workSources}});
   const last=await reply(w,{text:editHeading.slice(-2)+'\n'+advice,extra:{continueOf:Number(first)}});
   const op={kind:'editing',id:last,expected:await latest(w,'editing'),request:randomUUID()};
   await assert.rejects(save(w,op),/OPC_CONTENT_SOURCE/);
   const story=await save(w,{kind:'storyboard',id:first,expected:await latest(w,'storyboard')});
   assert.equal(story.body,name);
   assert.equal(await sourceOf(story.id),script.id);
   const edit=await save(w,op);
   assert.equal(edit.body,advice);
   assert.equal(await sourceOf(edit.id),story.id);
   assert.deepEqual(await save(w,op),edit);
   workSources[1]={kind:'storyboard',contentId:story.id};
  }
  const partial=await reply(w,{text:'## 分镜\nready\n## 剪辑建议',cut:true,extra:{workSources}});
  const story=await save(w,{kind:'storyboard',id:partial,expected:await latest(w,'storyboard')});
  assert.equal(story.body,'ready');
  await assert.rejects(save(w,{kind:'editing',id:partial,expected:await latest(w,'editing')}),/OPC_CONTENT_INVALID/);
  const tail=await reply(w,{text:'\nfinish',extra:{continueOf:Number(partial)}});
  const edit=await save(w,{kind:'editing',id:tail,expected:await latest(w,'editing')});
  assert.equal(await sourceOf(edit.id),story.id);
  for(const text of ['## 剪辑建议\nB\n## 分镜\nA','## 分镜\nA\n## 剪辑建议\nB\n## 剪辑建议\nC']){
   const id=await reply(w,{text,extra:{workSources}});
   await assert.rejects(save(w,{kind:'editing',id,expected:await latest(w,'editing')}),/OPC_CONTENT_INVALID/);
  }
 }
 // Cut, continued, cut again, continued again: saved from any part, the storyboard is the whole text in order, from the script the
 // first part was given; a refused continuation in between and a later ordinary reply are not part of it.
 {
  const w=await workspace();
  const scriptTurn=await reply(w,{text:'SCRIPT',user:'写口播稿'});
  const script=await save(w,{kind:'script',id:scriptTurn,expected:await latest(w,'script')});
  const first=await reply(w,{text:'镜头一，',user:'写分镜',cut:true,extra:{workSource:{contentId:script.id,kind:'script'}}});
  await reply(w,{text:'',delivered:false,extra:{continueOf:Number(first)}});
  const second=await reply(w,{text:'镜头二，',cut:true,extra:{continueOf:Number(first)}});
  const third=await reply(w,{text:'镜头三。',extra:{continueOf:Number(second)}});
  await reply(w,{text:'OTHER',user:'别的问题'});
  for(const id of [first,second,third]){
   const story=await save(w,{kind:'storyboard',id,expected:await latest(w,'storyboard')});
   assert.equal(story.body,'镜头一，镜头二，镜头三。','the whole chain, in order, whichever part is saved');
   assert.equal(await sourceOf(story.id),script.id,'the first part\'s script is the source of the chain');
  }
  // Without the continuation's own sources the save was refused before (OPC_CONTENT_SOURCE); a repeat returns the same version.
  const request=randomUUID(),expected=await latest(w,'storyboard');
  const once=await save(w,{kind:'storyboard',id:third,expected,request});
  assert.deepEqual(await save(w,{kind:'storyboard',id:third,expected,request}),once);
  // An ordinary reply saves itself alone, as before.
  const plain=await reply(w,{text:'PLAIN',user:'再写一版'});
  assert.equal((await save(w,{kind:'script',id:plain,expected:await latest(w,'script')})).body,'PLAIN');
 }
 // Deleting a version saved from the chain's last part takes every part's reply (its text was copied in), not only the last part's
 // and later ones; a reply before the chain stays, and no part saves the text again.
 {
  const w=await workspace(),keep=await reply(w,{text:'KEEP_ME',user:'先聊聊'});
  const head=await reply(w,{text:'口播上半，',user:'写口播稿',cut:true});
  const tail=await reply(w,{text:'口播下半。',extra:{continueOf:Number(head)}});
  const e=await latest(w,'script'),script=await save(w,{kind:'script',id:tail,expected:e});
  assert.equal(script.body,'口播上半，口播下半。');
  const scope=(await one("select content_erasure_scope($1,'content',$2) v",[w.actor,script.id])).turns.map(Number);
  assert.ok(scope.includes(Number(head))&&scope.includes(Number(tail)),'the chain\'s first part is in the scope');
  assert.ok(!scope.includes(Number(keep)));
  const preview=(await one("select content_erasure_preview($1,'content',$2) v",[w.actor,script.id])).previewHash;
  await one("select content_erasure_confirm($1,'content',$2,$3) v",[w.actor,script.id,preview]);
  const texts=(await c.query("select turn_id,content,visible from session_messages where session_id=$1 and role='assistant' order by seq",[w.session])).rows;
  {const m=texts.find(x=>Number(x.turn_id)===Number(keep));assert.deepEqual([m.content,m.visible],['KEEP_ME',true]);}
  for(const id of [head,tail]){const m=texts.find(x=>Number(x.turn_id)===Number(id));assert.deepEqual([m.content,m.visible],['',false]);}
  assert.equal(Number(await one('select count(*) v from turn_call_raw where turn_id=any($1)',[[head,tail]])),0);
  assert.match(await refusal(save(w,{kind:'script',id:head,expected:e+1})),/OPC_CONTENT_DENIED|OPC_CONTENT_INVALID|CONTENT_ERASED/);
 }
 // Another conversation's cut reply is never part of a chain: its continuation cannot name it (turn_open), and a chain stops at
 // this conversation.
 {
  const w=await workspace(),other=await workspace();
  const cut=await reply(other,{text:'别人的',user:'写',cut:true});
  assert.match(await refusal(open(w.a,{session:w.session,pol:actual({continueOf:Number(cut)})})),/TURN_CONTINUE_DENIED|TURN_POLICY_INVALID/);
  assert.match(await refusal(save(w,{kind:'script',id:cut,expected:0})),/OPC_CONTENT_DENIED/);
 }
 report.checks.push('BILL-ACTUAL PR-2b: a content reply cut where the balance ran out and continued (cut, continue, cut, continue) saves as one storyboard from any part, in order, from the first part\'s sources; a refused attempt and a later reply are not joined; an ordinary reply saves alone; deleting a version saved from the last part takes every part');
}
