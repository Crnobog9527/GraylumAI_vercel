/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
// BILL-ACTUAL (Owner 2026-12-08): a turn billed on its actual usage (policy.billing 'actual'). One call of these fixtures:
// q 100 x m 6 = 600 credits per USD; input estimate 0.005 (3 credits), true input bound 0.01, output 0.00001 per token,
// output limit 1000 tokens (6 credits): its whole need is 9 credits, its least need (100 tokens) 4.
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';

export async function actualCases(t){
 const {c,one,open,record,close,balance,account,policy,refusal,peer,hash,dayTotals,report}=t;
 const actual=(over={})=>{const {gCredits,uModelCredits,...base}=policy();
  return {...base,billing:'actual',overdraftCredits:20,minCredits:4,uTurnUsd:0,...over};};
 const begin=(a,turn,seq,{inBound=0.01,inEst=0.005,out=0.00001,limit=1000,min=100,cut=true,model=randomUUID(),
  request=hash('a'+turn+seq),client=c}={})=>
  one('select turn_call_begin($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16) v',
   [a.actor,turn,seq,'model',model,null,null,request,null,6,inBound,inEst,out,limit,min,cut],client);
 const oldBegin=(a,turn,seq,{kind,paid=null,upper})=>
  one('select turn_call_begin($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) v',
   [a.actor,turn,seq,kind,kind==='tool'?null:randomUUID(),kind==='tool'?'research_search':null,paid,hash('o'+turn+seq),upper,6]);
 const closeCut=(a,turn)=>one('select turn_close($1,$2,$3,$4,$5,$6,$7) v',[a.actor,turn,'completed',
  JSON.stringify([{role:'user',content:'hi'},{role:'assistant',content:'half'}]),true,false,'turn_balance_cut']);
 const turnOf=(a,id)=>c.query('select state,reserved_credits,reserved_usd,policy,charged_credits,absorbed_credits from turns where actor_id=$1 and id=$2',
  [a.actor,id]).then(r=>r.rows[0]);
 const callOf=(turn,seq)=>c.query('select upper_usd,granted_output,budget_conflict from turn_calls where turn_id=$1 and seq=$2',[turn,seq]).then(r=>r.rows[0]);
 const holds=a=>one("select count(*)::int v from billing_history where user_id=$1 and operation_type='pre_deduct'",[a.actor]);
 const spent=a=>one("select coalesce(sum(-amount),0)::int v from credit_transactions where user_id=$1 and reason_code='turn_spend'",[a.actor]);
 const records=a=>one('select sum(amount)::int v from credit_transactions where user_id=$1',[a.actor]);
 const secondSession=async a=>{const id=randomUUID();
  await c.query("insert into runtime_sessions(id,actor_id,scope,start_request_id,start_payload) values($1,$2,$3,$4,'{}')",
   [id,a.actor,JSON.stringify({kind:'positioning_draft',probe:randomUUID()}),randomUUID()]);return id;};

 // Shape checks: no G, no hold numbers, an overdraft of 0 to 100 whole credits (the admin setting, Owner 12-09, 0560; it was
 // at most 20), never on a fixed-price kind.
 {
  const a=await account(1000);
  for(const pol of [actual({gCredits:60}),actual({holdCredits:12}),actual({overdraftCredits:101}),actual({overdraftCredits:-1}),
   actual({overdraftCredits:1.5}),
   actual({billing:'other'}),{...actual(),overdraftCredits:undefined},actual({continueOf:'1'})])
   assert.match(await refusal(open(a,{pol})),/TURN_POLICY_INVALID/);
  assert.match(await refusal(open(a,{kind:'compare',pol:actual()})),/TURN_POLICY_INVALID/);
  assert.match(await refusal(open(a,{pol:actual({uTurnUsd:2})})),/TURN_STOP_LOSS_CONFIG/,'the open reservation stays within U_fast');
  for(const overdraftCredits of [0,21,100]){
   const b=await account(1000),o=await open(b,{pol:actual({overdraftCredits})});
   assert.equal((await turnOf(b,o.turnId)).policy.overdraftCredits,overdraftCredits,'the open keeps the overdraft it was given');
  }
 }
 // Normal: nothing frozen at the open; the call freezes its own estimate; the charge is the usage; records equal the balance.
 {
  const a=await account(1000),o=await open(a,{pol:actual()});
  assert.equal(o.reservedCredits,0);assert.equal(await balance(a),1000,'the open froze nothing');
  const b=await begin(a,o.turnId,1);
  assert.deepEqual([b.status,b.grantedOutput,b.balanceLimited,Number(b.upperUsd)],['dispatched',1000,false,0.02]);
  assert.equal(await balance(a),991,'the estimate of the input and the whole output (9) is frozen');
  const request=hash('a'+o.turnId+1);
  const again=await begin(a,o.turnId,1,{request});
  assert.deepEqual([again.replay,again.grantedOutput],[true,1000],'a repeated begin returns the same T');
  assert.equal(await holds(a),1,'and freezes nothing more');
  const r=await record(a,o.turnId,1,{n:0.008,actual:0.008});
  assert.equal(r.creditsLow,false);
  const closed=await close(a,o.turnId);
  assert.deepEqual([closed.chargedCredits,closed.absorbedCredits],[5,0],'N = ceil(100 x 0.008 x 6)');
  assert.equal(await balance(a),995);assert.equal(await spent(a),5);assert.equal(await records(a),995);
  assert.equal(await one("select count(*)::int v from credit_transactions where user_id=$1 and idempotency_key=$2",
   [a.actor,'turn:'+o.turnId+':spend']),1,'the first call freeze settles under the turn\'s first spend row (its searches are listed there)');
  assert.equal((await close(a,o.turnId)).replay,true);assert.equal(await balance(a),995,'settled once');
 }
 // A cost above the estimate: the part above the freeze comes from the balance, frozen when the receipt is recorded (once, under
 // the account lock), never from the platform when the balance has it; the close then pays D = min(N, H) as before.
 {
  const a=await account(1000),o=await open(a,{pol:actual()});
  await begin(a,o.turnId,1);await record(a,o.turnId,1,{n:0.02,actual:0.02});
  assert.equal((await turnOf(a,o.turnId)).reserved_credits,12,'9 frozen at the begin, 3 more at the receipt');
  assert.equal(await balance(a),988);assert.equal(await holds(a),2);
  await record(a,o.turnId,1,{n:0.02,actual:0.02});assert.equal(await holds(a),2,'a repeated receipt freezes nothing more');
  const closed=await close(a,o.turnId);
  assert.deepEqual([closed.chargedCredits,closed.absorbedCredits],[12,0]);
  assert.equal(await balance(a),988);assert.equal(await spent(a),12);assert.equal(await records(a),988);
 }
 // The money runs out mid-answer: T is what the balance and the overdraft pay for; the user pays what there was, never below zero,
 // and the rest (at most the overdraft plus the estimate's error) is the platform's.
 {
  const a=await account(6),o=await open(a,{pol:actual()});
  const b=await begin(a,o.turnId,1,{limit:10000});
  assert.deepEqual([b.grantedOutput,b.balanceLimited],[3833,true],'floor(((6 + 20) / 600 - 0.005) / 0.00001)');
  assert.equal(Number((await callOf(o.turnId,1)).upper_usd),0.04833,'the true bound: input bound + T x output price');
  assert.equal(await balance(a),0,'the freeze took what there was');
  await record(a,o.turnId,1,{n:0.04333,actual:0.04333});
  const closed=await closeCut(a,o.turnId);
  assert.deepEqual([closed.chargedCredits,closed.absorbedCredits],[6,20]);
  assert.equal(await balance(a),0,'never below zero');assert.equal(await records(a),0);
 }
 // A dropped attempt is sent again (0553): the retry reuses the freeze of the attempt it replaces, which stays the platform's.
 {
  const a=await account(1000),o=await open(a,{pol:actual()});
  await begin(a,o.turnId,1);assert.equal(await balance(a),991);
  const sup=await one('select turn_call_supersede($1,$2,$3) v',[a.actor,o.turnId,1]);
  assert.equal(sup.superseded,true,'an actual turn reserves each call as it goes');
  const b=await begin(a,o.turnId,2);
  assert.deepEqual([b.status,b.grantedOutput],['dispatched',1000]);
  assert.equal(await balance(a),991,'the replaced attempt\'s freeze is reused, nothing more is frozen');
  await record(a,o.turnId,2,{n:0.008,actual:0.008});
  assert.equal((await close(a,o.turnId)).chargedCredits,5,'only the answered attempt is the user\'s');
  report.checks.push('BILL-ACTUAL 0554: a dropped attempt of an actual turn is replaced, reusing its freeze; the user pays the answered one');
 }
 // Too little for the first call: refused, nothing written; the open itself is refused below minCredits.
 {
  const a=await account(3);
  assert.match(await refusal(open(a,{pol:actual({minCredits:4})})),/TURN_INSUFFICIENT_CREDITS/);
  const o=await open(a,{pol:actual({minCredits:3})});
  assert.match(await refusal(begin(a,o.turnId,1)),/TURN_INSUFFICIENT_CREDITS/,'input + 100 tokens need 4');
  assert.equal(await one('select count(*)::int v from turn_calls where turn_id=$1',[o.turnId]),0);
  assert.equal(await balance(a),3);
  assert.equal((await close(a,o.turnId,'failed',{messages:[],delivered:false,refundAll:true})).chargedCredits,0);
 }
 // 0556: a reply that may end short needs its input and a sentence or two (1024 tokens) in the balance; the thinking its reasoning
 // may spend first (minOutput 2048, as Sonnet low or Opus medium) is the overdraft's. Unit 600 credits a dollar: the whole
 // minOutput is ceil(600 x (0.005 + 0.02048)) = 16 credits, the input and 1024 tokens ceil(600 x 0.01524) = 10.
 for(const [od,low,enough,granted] of [[20,9,10,4500],[5,10,11,2166],[0,15,16,2166]]){
  const a=await account(low),o=await open(a,{pol:actual({overdraftCredits:od,minCredits:3})});
  assert.match(await refusal(begin(a,o.turnId,1,{min:2048,limit:10000})),/TURN_INSUFFICIENT_CREDITS/,`overdraft ${od}: ${low} is short`);
  assert.equal(await balance(a),low,'nothing frozen');
  await close(a,o.turnId,'failed',{messages:[],delivered:false,refundAll:true});
  await c.query('update profiles set credits=$2 where id=$1',[a.actor,enough]);
  const o2=await open(a,{pol:actual({overdraftCredits:od,minCredits:3})});
  const b=await begin(a,o2.turnId,1,{min:2048,limit:10000});
  assert.deepEqual([b.grantedOutput,b.balanceLimited],[granted,true],`overdraft ${od}: ${enough} opens, T = floor(((${enough} + ${od}) / 600 - 0.005) / 0.00001)`);
  assert.ok(b.grantedOutput>=2048,'T always leaves room for the thinking floor');
  assert.equal(await balance(a),0,'the freeze took what there was');
  await record(a,o2.turnId,1,{n:0.006,actual:0.006});await close(a,o2.turnId);
 }
 // Between two steps: paused for credits (V2-8), and a resume carries min(N, H) and freezes it from the balance.
 {
  const a=await account(12),o=await open(a,{pol:actual()});
  await begin(a,o.turnId,1);assert.equal(await balance(a),3);
  await record(a,o.turnId,1,{n:0.015,actual:0.015,raw:'{"choices":[]}'});
  const p=await begin(a,o.turnId,2);
  assert.equal(p.paused,true,'3 left of the balance < 4');
  assert.equal((await turnOf(a,o.turnId)).state,'paused');
  await c.query('update profiles set credits=credits+100 where id=$1',[a.actor]);
  const r=await open(a,{pol:actual({limits:{model:1,paidTools:0,freeTools:0}}),request:randomUUID()}).catch(e=>e.message);
  assert.match(String(r),/TURN_SESSION_BUSY/,'the paused turn holds the conversation');
  const resumed=await one('select turn_open($1,$2,$3,$4,$5,$6) v',[a.actor,a.session,randomUUID(),'chat',
   JSON.stringify(actual({limits:{model:1,paidTools:0,freeTools:0}})),o.turnId]);
  assert.equal((await turnOf(a,resumed.turnId)).policy.carriedCredits,9);
  assert.equal(await balance(a),103,'the prior freeze (9) came back and the carried 9 is frozen again');
  const closed=await close(a,resumed.turnId);
  assert.equal(closed.chargedCredits,9);assert.equal(await balance(a),103);assert.equal(await spent(a),9);
 }
 // Paused after the overdraft paid for part of an answer: a resume carries only what the user's freezes held; the overdraft stays
 // Graylum's (Owner 12-08), recorded as absorbed on the paused turn, never charged after the top-up.
 {
  const a=await account(6),o=await open(a,{pol:actual()});
  await begin(a,o.turnId,1,{limit:10000});assert.equal(await balance(a),0);
  await record(a,o.turnId,1,{n:0.04333,actual:0.04333,raw:'{"choices":[]}'});
  assert.equal((await turnOf(a,o.turnId)).reserved_credits,6,'N 26 > H 6: nothing left to take from the balance');
  assert.equal((await begin(a,o.turnId,2)).paused,true);
  await c.query('update profiles set credits=credits+100 where id=$1',[a.actor]);
  const resumed=await one('select turn_open($1,$2,$3,$4,$5,$6) v',[a.actor,a.session,randomUUID(),'chat',
   JSON.stringify(actual({limits:{model:1,paidTools:0,freeTools:0}})),o.turnId]);
  assert.equal((await turnOf(a,resumed.turnId)).policy.carriedCredits,6,'min(N 26, H 6)');
  assert.deepEqual([(await turnOf(a,o.turnId)).charged_credits,(await turnOf(a,o.turnId)).absorbed_credits],[0,20]);
  assert.equal((await close(a,resumed.turnId)).chargedCredits,6);
  assert.equal(await balance(a),100,'the 20 of overdraft were never charged');
 }
 // A delivered reply cut off mid-stream settles when recovery records its receipt: a cost above the freeze is taken from the
 // balance then too, as for a running turn (the user cannot drop the stream to pay only the estimate).
 {
  const a=await account(1000),o=await open(a,{pol:actual()});
  await begin(a,o.turnId,1);assert.equal(await balance(a),991);
  const closed=await close(a,o.turnId);
  assert.equal(closed.settlement,'pending','the call\'s cost is still unknown');
  await record(a,o.turnId,1,{n:0.02,actual:0.02});
  assert.equal((await turnOf(a,o.turnId)).reserved_credits,12,'9 frozen at the begin, 3 more at the receipt');
  const settled=await one('select turn_recover($1,$2,$3) v',[a.actor,o.turnId,'settle']);
  assert.deepEqual([settled.chargedCredits,settled.absorbedCredits],[12,0]);
  assert.equal(await balance(a),988);assert.equal(await records(a),988);
  // An answer never delivered (nothing was shown) takes nothing more from the balance: the whole freeze returns at recovery.
  const lost=await open(a,{pol:actual()});
  await begin(a,lost.turnId,1);
  await close(a,lost.turnId,'interrupted',{messages:[],delivered:false});
  await record(a,lost.turnId,1,{n:0.02,actual:0.02});
  assert.equal((await turnOf(a,lost.turnId)).reserved_credits,9);
 }
 // An overdrawn answer whose user is already charged, with a replaced attempt's receipt still to come: after a top-up that late
 // receipt (the platform's) freezes nothing, so no freeze is left that the settlement would never return.
 {
  const a=await account(6),o=await open(a,{pol:actual()});
  await begin(a,o.turnId,1,{limit:10000});assert.equal(await balance(a),0);
  assert.equal((await one('select turn_call_supersede($1,$2,$3) v',[a.actor,o.turnId,1])).superseded,true);
  await begin(a,o.turnId,2,{limit:10000});
  await record(a,o.turnId,2,{n:0.04333,actual:0.04333});
  const closed=await close(a,o.turnId);
  assert.deepEqual([closed.chargedCredits,closed.absorbedCredits,closed.settlement],[6,20,'pending'],
   'the user paid what the balance had; the replaced attempt\'s cost is still unknown');
  await c.query('update profiles set credits=credits+100 where id=$1',[a.actor]);
  const before=await holds(a);
  await record(a,o.turnId,1,{n:0.02,actual:0.02});
  assert.equal((await turnOf(a,o.turnId)).reserved_credits,6,'the replaced attempt\'s receipt takes nothing from the balance');
  assert.equal(await holds(a),before);assert.equal(await balance(a),100);
  const settled=await one('select turn_recover($1,$2,$3) v',[a.actor,o.turnId,'settle']);
  assert.deepEqual([settled.chargedCredits,settled.absorbedCredits,settled.settlement],[6,20,'done']);
  assert.equal(await balance(a),100);assert.equal(await spent(a),6);
 }
 // An old-shape turn without holdUsd (plan, report, ...) never replaces an attempt (0553): its retry would go unreserved.
 {
  const a=await account(1000),o=await open(a,{pol:policy(),session:await secondSession(a)});
  await oldBegin(a,o.turnId,1,{kind:'model',upper:0.02});
  assert.deepEqual(await one('select turn_call_supersede($1,$2,$3) v',[a.actor,o.turnId,1]),{superseded:false,reason:'no_hold'});
  await close(a,o.turnId,'failed',{messages:[],delivered:false,refundAll:true});
 }
 // An answer that cannot be cut short goes only when its whole output is paid for.
 {
  const a=await account(8),o=await open(a,{kind:'minutes',pol:actual({minCredits:3})});
  assert.match(await refusal(begin(a,o.turnId,1,{cut:false})),/TURN_INSUFFICIENT_CREDITS/,'9 needed, 8 there');
  await close(a,o.turnId,'failed',{messages:[],delivered:false,refundAll:true});
  await c.query('update profiles set credits=9 where id=$1',[a.actor]);
  const o2=await open(a,{kind:'minutes',pol:actual({minCredits:3})});
  const b=await begin(a,o2.turnId,1,{cut:false});
  assert.deepEqual([b.grantedOutput,b.balanceLimited],[1000,false],'never more than its limit, never the overdraft');
  await record(a,o2.turnId,1,{n:0.015,actual:0.015});await close(a,o2.turnId,'completed',{messages:[],delivered:true});
  assert.equal(await balance(a),0);
 }
 // One call within U_fast: refused when its input and least output pass it; T capped so its true bound stays within it.
 {
  const a=await account(100000),o=await open(a,{pol:actual()});
  assert.match(await refusal(begin(a,o.turnId,1,{inBound:0.9995,inEst:0.5})),/TURN_CALL_TOO_LARGE/);
  const b=await begin(a,o.turnId,1,{inBound:0.9,inEst:0.5,limit:100000});
  // Capped by U_fast as by the use's limit, not by the balance: an answer stopped there is not TURN_BALANCE_CUT.
  assert.deepEqual([b.grantedOutput,b.balanceLimited,Number(b.upperUsd)],[10000,false,1],'floor((1 - 0.9) / 0.00001)');
  const again=await begin(a,o.turnId,1,{inBound:0.9,inEst:0.5,limit:100000,request:hash('a'+o.turnId+1)});
  assert.deepEqual([again.replay,again.grantedOutput,again.balanceLimited],[true,10000,false]);
  report.checks.push('BILL-ACTUAL 0554: T capped by U_fast is not reported as cut by the balance');
  await record(a,o.turnId,1,{n:0.6,actual:0.6});await close(a,o.turnId);
 }
 // The stop-loss: each call reserves its true bound; the close keeps the known cost as spent and releases the rest.
 {
  const before=await dayTotals();
  const a=await account(1000),o=await open(a,{pol:actual()});
  await begin(a,o.turnId,1);
  const during=await dayTotals();
  assert.ok(Math.abs(Number(during.r)-Number(before.r)-0.02)<1e-9,'the call reserved its true bound 0.02');
  await record(a,o.turnId,1,{n:0.008,actual:0.008});await close(a,o.turnId);
  const after=await dayTotals();
  assert.ok(Math.abs(Number(after.r)-Number(before.r))<1e-9);assert.ok(Math.abs(Number(after.s)-Number(before.s)-0.008)<1e-9);
 }
 // A cost above the true bound blocks the model for everyone (the evidence a model once needed is this check now).
 {
  const a=await account(1000),model=randomUUID(),o=await open(a,{pol:actual()});
  await begin(a,o.turnId,1,{model});await record(a,o.turnId,1,{n:0.01,actual:0.03});
  assert.equal((await callOf(o.turnId,1)).budget_conflict,true);
  assert.match(await refusal(begin(a,o.turnId,2,{model})),/TURN_MODEL_METERING_BLOCKED/);
  await close(a,o.turnId);
 }
 // The positioning check and a paid tool go through the old begin: no freeze for the check, the tool bought whole.
 {
  const a=await account(1000),o=await open(a,{pol:actual({limits:{model:3,paidTools:1,freeTools:1,decisions:1},uTurnUsd:0.01})});
  assert.equal((await oldBegin(a,o.turnId,1,{kind:'decision',upper:0.01})).status,'dispatched');
  assert.equal(await balance(a),1000,'the check is never the user\'s');
  await record(a,o.turnId,1,{n:0.01,actual:0.01});
  await begin(a,o.turnId,2);await record(a,o.turnId,2,{n:0.015,actual:0.015});
  // A paid tool above U_fast is refused before anything is frozen or reserved (the open reserves nothing for it).
  const day=await dayTotals();
  assert.match(await refusal(oldBegin(a,o.turnId,3,{kind:'tool',paid:true,upper:1.5})),/TURN_CALL_TOO_LARGE/);
  assert.equal(await balance(a),991);assert.deepEqual(await dayTotals(),day);
  assert.equal(await one('select count(*)::int v from turn_calls where turn_id=$1 and seq=3',[o.turnId]),0);
  assert.equal((await oldBegin(a,o.turnId,3,{kind:'tool',paid:true,upper:0.01})).status,'dispatched');
  assert.equal(await balance(a),985,'9 for the model call, 6 for the tool');
  await record(a,o.turnId,3,{n:0.01,actual:0.01});
  assert.equal((await close(a,o.turnId)).chargedCredits,15,'the check is not charged');
 }
 // Two conversations of one account at once: the second waits on the account and sees the first one's freeze.
 {
  const a=await account(12),s2=await secondSession(a);
  const o1=await open(a,{pol:actual()}),o2=await open(a,{pol:actual(),session:s2});
  const p=await peer();
  try{
   await p.query('begin');
   await begin(a,o1.turnId,1,{client:p});
   const second=begin(a,o2.turnId,1).then(()=>'accepted',e=>e.message);
   await new Promise(r=>setTimeout(r,300));
   await p.query('commit');
   assert.match(await second,/TURN_INSUFFICIENT_CREDITS/,'3 left after the first freeze of 9');
  }finally{await p.end();}
  assert.equal(await balance(a),3);
  await record(a,o1.turnId,1,{n:0.015,actual:0.015});await close(a,o1.turnId);
  await close(a,o2.turnId,'failed',{messages:[],delivered:false,refundAll:true});
  assert.equal(await balance(a),3);assert.ok(await balance(a)>=0);
 }
 // Continue a reply cut where the money ran out: only that conversation's cut reply, while no later reply was delivered.
 {
  const a=await account(6),o=await open(a,{pol:actual()});
  await begin(a,o.turnId,1,{limit:10000});await record(a,o.turnId,1,{n:0.04333,actual:0.04333});await closeCut(a,o.turnId);
  await c.query('update profiles set credits=credits+100 where id=$1',[a.actor]);
  const other=await secondSession(a);
  assert.match(await refusal(open(a,{pol:actual({continueOf:o.turnId}),session:other})),/TURN_CONTINUE_DENIED/,'another conversation');
  assert.match(await refusal(open(a,{kind:'mentor',pol:actual({continueOf:o.turnId})})),/TURN_CONTINUE_DENIED/,'another kind');
  // A refused attempt in between (nothing delivered) does not end the right to continue.
  const failed=await open(a,{pol:actual()});
  await close(a,failed.turnId,'failed',{messages:[],delivered:false,refundAll:true});
  const cont=await open(a,{pol:actual({continueOf:o.turnId})});
  await begin(a,cont.turnId,1);await record(a,cont.turnId,1,{n:0.008,actual:0.008});
  assert.equal((await close(a,cont.turnId,'completed',{messages:[{role:'assistant',content:'rest'}]})).chargedCredits,5,
   'the cut part is not charged again');
  // A reload marks the cut reply (balanceCut), not the continuation that followed it, nor the user's message.
  await c.query(`update runtime_sessions set scope='{"kind":"free_chat"}' where id=$1`,[a.session]);
  const view=await one('select turn_session_view($1,$2,0) v',[a.actor,a.session]);
  assert.deepEqual(view.messages.map(m=>[m.content,m.balanceCut]),[['hi',null],['half',true],['rest',false]]);
  assert.match(await refusal(open(a,{pol:actual({continueOf:o.turnId})})),/TURN_CONTINUE_DENIED/,'a later reply was delivered');
  const plain=await open(a,{pol:actual()});await close(a,plain.turnId,'failed',{messages:[],delivered:false,refundAll:true});
  assert.match(await refusal(open(a,{pol:actual({continueOf:plain.turnId})})),/TURN_CONTINUE_DENIED/,'not a cut reply');
 }
 // The old begin passes a model call of such a turn on only with its request's numbers.
 {
  const a=await account(1000),o=await open(a,{pol:actual()});
  assert.match(await refusal(oldBegin(a,o.turnId,1,{kind:'model',upper:0.02})),/TURN_CALL_INVALID/);
  const old=await open(a,{pol:policy(),session:await secondSession(a)});
  assert.match(await refusal(begin(a,old.turnId,1)),/TURN_POLICY_INVALID/,'the new begin is only for the new shape');
  await close(a,o.turnId,'failed',{messages:[],delivered:false,refundAll:true});
  await close(a,old.turnId,'failed',{messages:[],delivered:false,refundAll:true});
 }
 report.checks.push('BILL-ACTUAL 0554: shape refused without billing actual, on a fixed-price kind, or with uTurnUsd above U_fast',
  'BILL-ACTUAL 0554: one freeze per call sized by its request, replay returns the same T, charge = usage, overrun taken from the balance',
  'BILL-ACTUAL 0554: balance short mid-reply gives a smaller T (balanceLimited), charge = what the balance had, the overdraft absorbed, never negative',
  'BILL-ACTUAL 0554: first call unaffordable refused with nothing written; later calls pause; resume carries min(N, H), the overdraft absorbed; a late receipt of a delivered reply tops up, a replaced attempt\'s late receipt after the user was charged never does; an old turn never replaces; non-cuttable needs its whole output',
  'BILL-ACTUAL 0556: a reply that may end short opens on its input and 1024 tokens; the thinking beyond is the overdraft\'s, T still leaves room for it',
  'BILL-ACTUAL 0554: TURN_CALL_TOO_LARGE, T capped by U_fast, stop-loss reserves and releases each call, budget_conflict blocks the model',
  'BILL-ACTUAL 0554: decision and paid tool on the old begin (a paid tool above U_fast refused), two sessions share one balance, continueOf accepted only after a balance cut',
  'BILL-ACTUAL 0554: the old begin refuses a model call on the new shape and the new begin refuses the old shape');
}
