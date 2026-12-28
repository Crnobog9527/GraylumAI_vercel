/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
// CORE-PATH-V2 V2-7b: compare, jury and jury adoption on the per-turn core (turn_fusion_open / turn_fusion_begin /
// turn_fusion_record / turn_fusion_close, fusion_review_turn_step, fusion_compare_turn_adopt, turn_fusion_recovery).
// The fusion suites' money and admission scenarios on turns (plan 6.1 V2-7b: normal, duplicate, concurrent, failure, 24 hours):
// Gold gate, fixed price and its delivery rule, the group's temporary bound, the wait between groups, the 24-hour end, the
// 3-unfinished version rule, deleted reviews, compare bounds <= 500 with per-column rounding, adoption, one jury adoption.
import assert from 'node:assert/strict';
import {randomUUID,createHash} from 'node:crypto';
import {createRequire} from 'node:module';
import {resolve} from 'node:path';
import {localDb,root} from '../runtime-view-perf/local-db.mjs';
const db=await localDb(),c=db.client,report={build:db.build,checks:[]};
const one=async(sql,args=[],client=c)=>(await client.query(sql,args)).rows[0]?.v;
const hash=text=>createHash('sha256').update(text).digest('hex');
const {Client}=createRequire(resolve(root,'package.json'))('pg');
const peer=async()=>{const p=new Client({host:c.host,port:c.port,user:'postgres',database:c.database});await p.connect();return p;};
const refusal=async(promise)=>{try{await promise;}catch(e){return e.message;}assert.fail('accepted');};
const q=100,m=6,FIXED=1500;
const stopLoss={limitUsd:1000,p:8,poolSize:8,uFastUsd:1,uBigUsd:5};
// A jury: the fixed price plus the largest group's bound (3 seats x ceil(100 x 0.1 x 6) = 180) in the freeze.
const juryPolicy=(over={})=>({q,uTurnUsd:0.7,gCredits:FIXED+180,minCredits:FIXED+180,fixedCredits:FIXED,uModelCredits:60,historyItems:0,
 inputBytes:1000,limits:{model:7,paidTools:0,freeTools:0,decisions:0},stopLoss,...over});
const comparePolicy=(over={})=>({q,uTurnUsd:0.2,gCredits:120,minCredits:120,uModelCredits:60,historyItems:0,inputBytes:1000,
 limits:{model:2,paidTools:0,freeTools:0,decisions:0},stopLoss,...over});
await c.query(`insert into membership_plans(id,name,level,allow_fusion_review,allow_fusion_compare,library_storage_bytes)
 values($1,'Gold fixture','gold',true,true,500000000) on conflict(level) do update set allow_fusion_review=true,allow_fusion_compare=true`,[randomUUID()]);
await c.query(`insert into membership_plans(id,name,level,allow_fusion_review,allow_fusion_compare,library_storage_bytes)
 values($1,'Pro fixture','pro',true,true,500000000) on conflict(level) do update set allow_fusion_review=true,allow_fusion_compare=true`,[randomUUID()]);
async function account(credits=3000,level='gold'){
 const actor=randomUUID(),session=randomUUID();
 await c.query('insert into profiles(id,credits,membership_level) values($1,$2,$3)',[actor,credits,level]);
 await c.query(`insert into credit_transactions(user_id,amount,type,ledger_type,reason_code,source_type,idempotency_key,balance_before,balance_after)
  values($1,$2::int,'addition','grant','opening_grant','system',$3,0,$2::int)`,[actor,credits,'opening_grant:'+actor]);
 await c.query("insert into runtime_sessions(id,actor_id,scope,start_request_id,start_payload) values($1,$2,$3,$4,'{}')",
  [session,actor,JSON.stringify({kind:'positioning_draft',probe:randomUUID()}),randomUUID()]);
 return {actor,session,credits,version:randomUUID()};
}
async function review(a,{state='running',version=a.version,outcome=null,adoption=null}={}){
 const id=randomUUID();
 await c.query(`insert into fusion_reviews(id,actor_id,request_id,draft_id,project_id,source_session_id,source_version_id,version_hash,
  materials,materials_hash,config,state,round,phase,attempt,outcome,adoption,ended_at) values($1,$2,$3,$4,$5,$6,$7,'h','{}',$8,
  '{"maxRounds":2,"path":"turn"}',$9,1,'review',1,$10,$11,case when $9 in ('running','paused') then null else now() end)`,
 [id,a.actor,randomUUID(),randomUUID(),randomUUID(),a.session,version,hash('m'),state,outcome&&JSON.stringify(outcome),adoption&&JSON.stringify(adoption)]);
 return id;
}
const open=(a,{kind='jury',request=randomUUID(),pol=juryPolicy(),product={},session=a.session,client=c}={})=>
 one('select turn_fusion_open($1,$2,$3,$4,$5,$6) v',[a.actor,session,request,kind,JSON.stringify(pol),JSON.stringify(product)],client);
const begin=(a,turn,seq,{upper=0.1,client=c}={})=>one('select turn_fusion_begin($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) v',
 [a.actor,turn,seq,'model',randomUUID(),null,null,hash('r'+turn+seq),upper,m],client);
const record=(a,turn,seq,{status='ok',n=0.05,actual=0.05,output,deliverable=false,client=c}={})=>
 one('select turn_fusion_record($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11) v',[a.actor,turn,seq,status,status==='ok'?n:status==='unusable'?0:null,
  ['ok','unusable'].includes(status)?actual:null,JSON.stringify(deliverable?{deliverable:true}:{}),null,hash('p'+turn+seq),null,
  output===undefined?null:JSON.stringify(output)],client);
const close=(a,turn,kind='completed',{delivered=false,refundAll=false,failure=null,product={}}={})=>
 one('select turn_fusion_close($1,$2,$3,$4,$5,$6,$7) v',[a.actor,turn,kind,delivered,refundAll,failure,JSON.stringify(product)]);
const step=(a,id,from,to)=>one('select fusion_review_turn_step($1,$2,$3,$4) v',[a.actor,id,JSON.stringify(from),JSON.stringify(to)]);
const balance=a=>one('select credits v from profiles where id=$1',[a.actor]);
const ledger=a=>one('select sum(amount)::int v from credit_transactions where user_id=$1',[a.actor]);
const turnRow=(a,id)=>c.query('select * from turns where actor_id=$1 and id=$2',[a.actor,id]).then(r=>r.rows[0]);
const seat=(body='opinion')=>({phase:'fusion_review',body,verdict:'usable'});
try{
 // 1. Gold only (record D, 10-20): Free and Pro are refused with nothing frozen, the review untouched; Gold opens.
 {
  for(const level of ['free','pro']){
   const a=await account(3000,level),rv=await review(a);
   assert.match(await refusal(open(a,{product:{reviewId:rv}})),/TURN_MEMBERSHIP_REQUIRED/);
   assert.match(await refusal(open(a,{kind:'compare',pol:comparePolicy(),product:{question:'q',questionHash:hash('q'),
    requestHash:hash('r'),snapshotHash:hash('s')}})),/TURN_MEMBERSHIP_REQUIRED/);
   assert.equal(await balance(a),3000);
   assert.equal(await one('select count(*)::int v from turns where actor_id=$1',[a.actor]),0);
   assert.equal(await one('select turn_id v from fusion_reviews where id=$1',[rv]),null);
  }
  const a=await account(),rv=await review(a),o=await open(a,{product:{reviewId:rv}});
  assert.equal(o.reservedCredits,FIXED+180);assert.equal(o.reviewId,rv);
  // #1522 review: a new jury waits for its first group (paused, awaiting_user), so the 24-hour rule covers a group never sent.
  assert.deepEqual(await one("select jsonb_build_array(state,pause_reason) v from turns where id=$1",[o.turnId]),['paused','awaiting_user']);
  await c.query("update turns set updated_at=now()-interval '25 hours' where id=$1",[o.turnId]);
  await one('select turn_fusion_recovery(50) v');
  assert.deepEqual([(await one('select close_kind v from turns where id=$1',[o.turnId])),await one('select charged_credits v from turns where id=$1',[o.turnId])],
   ['expired',0],'a first group never sent: ended at 24 hours, fixed price and bound refunded');
  assert.equal(await one('select credits v from profiles where id=$1',[a.actor]),3000);
  assert.equal(await one('select turn_id::int v from fusion_reviews where id=$1',[rv]),o.turnId);
  report.checks.push('Gold only: Free and Pro are refused for review and compare with nothing frozen and no turn; Gold freezes the fixed price plus the group bound; a new jury waits for its first group and ends refunded at 24 hours if it is never sent');
 }
 // 2. Normal jury: three seats in parallel (one begin each, in sequence), the wait between groups, the summary, the fixed
 // price once; the seats' costs are recorded for the platform only; the review record and its read model follow the turn.
 {
  const a=await account(),rv=await review(a),o=await open(a,{product:{reviewId:rv}}),t=o.turnId;
  await step(a,rv,{round:1,phase:'review',attempt:1},{state:'claim',fromSeq:1});
  for(const s of [1,2,3])assert.equal((await begin(a,t,s)).status,'dispatched');
  assert.equal(await balance(a),3000-FIXED-180,'the freeze is taken once at open, not per seat');
  await record(a,t,1,{output:seat('a')});await record(a,t,2,{status:'unusable',output:{...seat('bad'),verdict:'format_invalid'}});
  assert.equal((await turnRow(a,t)).state,'running','a seat still in flight keeps the turn running');
  await record(a,t,3,{output:seat('c')});
  assert.deepEqual([(await turnRow(a,t)).state,(await turnRow(a,t)).pause_reason],['paused','awaiting_user'],
   'nothing left in flight: the jury waits between groups');
  await step(a,rv,{round:1,phase:'review',attempt:1},{state:'running',round:1,phase:'summary',attempt:1});
  await step(a,rv,{round:1,phase:'summary',attempt:1},{state:'claim',fromSeq:4});
  assert.equal((await begin(a,t,4)).status,'dispatched');
  assert.equal((await turnRow(a,t)).state,'running','the next group resumes the turn');
  await record(a,t,4,{output:{phase:'fusion_summary',body:'revised',verdict:'usable'},deliverable:true});
  const view=await one('select fusion_review_read($1,$2) v',[a.actor,rv]);
  assert.deepEqual(view.calls.map(x=>[x.phase,x.verdict]),[['fusion_review','usable'],['fusion_review','format_invalid'],
   ['fusion_review','usable'],['fusion_summary','usable']]);
  assert.equal(view.calls[3].groupId,view.steps[1].groupId,'calls are grouped by the step whose first sequence they follow');
  assert.equal((await one('select fusion_call_output_read($1,$2) v',[a.actor,view.calls[0].callId])).body,'a');
  assert.equal(view.fee.state,'held');
  const closed=await close(a,t,'completed',{delivered:true,product:{state:'completed',outcome:{kind:'revised'}}});
  assert.equal(closed.chargedCredits,FIXED);
  assert.equal(await balance(a),3000-FIXED);assert.equal(await ledger(a),3000-FIXED,'the records add up to the balance');
  const after=await one('select fusion_review_read($1,$2) v',[a.actor,rv]);
  assert.deepEqual([after.state,after.fee.state,after.fee.chargedCredits],['completed','charged',FIXED]);
  assert.ok(Number(await one('select absorbed_credits v from turns where id=$1',[t]))>=0);
  assert.equal(await one("select count(*)::int v from runtime_sessions where id=$1 and active_turn_id is not null",[a.session]),0,
   'the jury never occupied its draft conversation');
  report.checks.push('normal jury: three seats begun in sequence and recorded in parallel, the wait between groups, the summary; the fixed price charged once; seats cost the user nothing on their own; review record and read model follow the turn');
 }
 // 3. Delivery rule (fusion_review_fee_settle_internal): no change, a failed revision and an incomplete review refund all; an
 // interruption pays the known usage, at most the fixed price; a deliverable summary pays the price however the turn ends.
 {
  const run=async(fn)=>{const a=await account(),rv=await review(a),o=await open(a,{product:{reviewId:rv}});return fn(a,rv,o.turnId);};
  const noChange=await run(async(a,rv,t)=>{await begin(a,t,1);await record(a,t,1,{output:seat()});
   return (await close(a,t,'completed',{product:{state:'completed',outcome:{kind:'no_change'}}})).chargedCredits;});
  const failed=await run(async(a,rv,t)=>{await begin(a,t,1);await record(a,t,1,{output:seat()});
   return (await close(a,t,'failed',{refundAll:true,failure:'revision_failed',product:{state:'revision_failed',outcome:{kind:'revision_failed'}}})).chargedCredits;});
  const small=await run(async(a,rv,t)=>{await begin(a,t,1);await record(a,t,1,{n:0.05});
   return (await close(a,t,'interrupted',{product:{state:'interrupted',outcome:{kind:'interrupted'}}})).chargedCredits;});
  const large=await run(async(a,rv,t)=>{for(const s of [1,2,3]){await begin(a,t,s);await record(a,t,s,{n:3});}
   return (await close(a,t,'interrupted')).chargedCredits;});
  const delivered=await run(async(a,rv,t)=>{await begin(a,t,1);await record(a,t,1,{n:0.01,deliverable:true});
   return (await close(a,t,'interrupted')).chargedCredits;});
  // #1522 review: a seat judged unusable before its cost was final, settled later by recovery (ok), is not in the usage paid.
  const late=await run(async(a,rv,t)=>{await begin(a,t,1);await record(a,t,1,{n:0.05,output:seat()});await begin(a,t,2);
   await one('select turn_call_identity($1,$2,$3,$4) v',[a.actor,t,2,'gen-late-seat']);
   await one('select turn_fusion_output($1,$2,$3,$4) v',[a.actor,t,2,JSON.stringify({phase:'fusion_review',body:'x',verdict:'format_invalid'})]);
   assert.equal((await close(a,t,'interrupted')).settlement,'pending');
   await one('select turn_call_record($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) v',[a.actor,t,2,'ok',0.05,0.05,'{}',null,hash('late-seat'),null]);
   return (await close(a,t,'interrupted')).chargedCredits;});
  // #1522 review: the report deleted while the summary runs; its revision arrives after: not kept, not charged (erased).
  const erased=await run(async(a,rv,t)=>{await begin(a,t,1);await c.query('delete from fusion_reviews where id=$1',[rv]);
   const r=await record(a,t,1,{n:0.05,deliverable:true,output:{phase:'fusion_summary',body:'revised',verdict:'usable'}});
   assert.equal(r.productGone,true);
   return (await close(a,t,'erased')).chargedCredits;});
  assert.deepEqual([noChange,failed,small,large,delivered,late,erased],[0,0,30,FIXED,FIXED,30,0]);
  report.checks.push('jury delivery rule: no change, revision failed and incomplete refund all; interrupted pays min(fixed, known usage) (30, capped at 1500), without a seat judged unusable whose cost came later; a deliverable summary pays the price however it ends');
 }
 // 4. The group's temporary bound (10-13): the freeze above the fixed price covers the calls in flight; a call that does not fit
 // waits for credits before it is sent; a finished group's bound is free again.
 {
  const a=await account(),rv=await review(a),o=await open(a,{product:{reviewId:rv},pol:juryPolicy({gCredits:FIXED+120,minCredits:FIXED+120})});
  await begin(a,o.turnId,1);await begin(a,o.turnId,2);
  assert.equal((await begin(a,o.turnId,3)).paused,true,'1500 + 60 + 60 in flight: a third seat (60) does not fit the 1620 freeze');
  assert.equal((await turnRow(a,o.turnId)).pause_reason,'waiting_credits');
  const b=await account(),rb=await review(b),ob=await open(b,{product:{reviewId:rb},pol:juryPolicy({gCredits:FIXED+120,minCredits:FIXED+120})});
  for(const s of [1,2]){await begin(b,ob.turnId,s);await record(b,ob.turnId,s,{n:2});}
  assert.equal((await begin(b,ob.turnId,3)).status,'dispatched','finished calls no longer count, whatever they cost');
  const short=await account(1600);
  assert.match(await refusal(open(short,{product:{reviewId:await review(short)}})),/TURN_INSUFFICIENT_CREDITS/,
   'below fee + temporary bound nothing opens');
  assert.equal(await balance(short),1600);
  report.checks.push('temporary bound: only calls in flight count against the freeze above the fixed price; a seat that does not fit pauses for credits before sending; below fee + bound nothing opens');
 }
 // 5. Duplicate: a repeated open is the same turn (one freeze); a repeated receipt with the same answer changes nothing, a
 // different answer conflicts; concurrent opens of one request make one turn; a second jury for the same review is refused.
 {
  const a=await account(),rv=await review(a),request=randomUUID();
  const p1=await peer(),p2=await peer();
  try{
   const [x,y]=await Promise.all([open(a,{request,product:{reviewId:rv},client:p1}),open(a,{request,product:{reviewId:rv},client:p2})]);
   assert.equal(x.turnId,y.turnId);assert.equal(x.replay!==y.replay,true);
  }finally{await p1.end();await p2.end();}
  const again=await open(a,{request,product:{reviewId:rv}});
  assert.equal(again.replay,true);assert.equal(await balance(a),3000-FIXED-180);
  assert.match(await refusal(open(a,{product:{reviewId:rv}})),/TURN_PRODUCT_CONFLICT/);
  await begin(a,again.turnId,1);await record(a,again.turnId,1,{output:seat('same')});
  await record(a,again.turnId,1,{output:seat('same')});
  assert.match(await refusal(record(a,again.turnId,1,{output:seat('other')})),/TURN_CALL_CONFLICT/);
  const first=await close(a,again.turnId,'completed',{product:{state:'completed',outcome:{kind:'no_change'}}});
  const repeat=await close(a,again.turnId,'completed',{product:{state:'completed',outcome:{kind:'no_change'}}});
  assert.equal(repeat.replay,true);assert.equal(repeat.chargedCredits,first.chargedCredits);
  assert.equal(await balance(a),3000);assert.equal(await ledger(a),3000);
  report.checks.push('duplicate: concurrent and repeated opens of one request make one turn and one freeze; a second jury for the review is refused; a repeated receipt is a no-op, a different answer conflicts; a repeated close replays');
 }
 // 6. Concurrent with the conversation: the jury does not occupy its draft conversation, a chat turn opens there meanwhile;
 // a compare does occupy its conversation, and only one compare runs per user.
 {
  const a=await account(),rv=await review(a),o=await open(a,{product:{reviewId:rv}});
  const chat=await one('select turn_open($1,$2,$3,$4,$5) v',[a.actor,a.session,randomUUID(),'chat',JSON.stringify({q,uTurnUsd:0.1,
   gCredits:60,minCredits:10,uModelCredits:30,historyItems:10,inputBytes:1000,limits:{model:1,paidTools:0,freeTools:0},stopLoss})]);
  assert.ok(chat.turnId&&o.turnId);
  const b=await account();
  const cp={question:'which?',questionHash:hash('which?'),requestHash:hash('r'),snapshotHash:hash('s')};
  const cmp=await open(b,{kind:'compare',pol:comparePolicy(),product:cp});
  assert.ok(cmp.compareId);
  const other=randomUUID();
  await c.query("insert into runtime_sessions(id,actor_id,scope,start_request_id,start_payload) values($1,$2,$3,$4,'{}')",
   [other,b.actor,JSON.stringify({kind:'positioning_draft',probe:randomUUID()}),randomUUID()]);
  assert.match(await refusal(open(b,{kind:'compare',session:other,pol:comparePolicy(),product:cp})),/TURN_COMPARE_ACTIVE/);
  assert.match(await refusal(one('select turn_open($1,$2,$3,$4,$5) v',[b.actor,b.session,randomUUID(),'chat',JSON.stringify({q,uTurnUsd:0.1,
   gCredits:60,minCredits:10,uModelCredits:30,historyItems:10,inputBytes:1000,limits:{model:1,paidTools:0,freeTools:0},stopLoss})])),
   /TURN_SESSION_BUSY/,'a compare is a turn of its conversation');
  // Two compares opened at the same time in two conversations of one account: one opens, the other is refused (#1522 review).
  const d=await account(),second=randomUUID();
  await c.query("insert into runtime_sessions(id,actor_id,scope,start_request_id,start_payload) values($1,$2,$3,$4,'{}')",
   [second,d.actor,JSON.stringify({kind:'positioning_draft',probe:randomUUID()}),randomUUID()]);
  const q1=await peer(),q2=await peer();
  try{
   await q1.query('begin');
   const first=await open(d,{kind:'compare',pol:comparePolicy(),product:cp,client:q1});
   const racing=open(d,{kind:'compare',session:second,pol:comparePolicy(),product:cp,client:q2}).then(v=>({v}),e=>({e:e.message}));
   await new Promise(r=>setTimeout(r,300));
   await q1.query('commit');
   assert.ok(first.turnId);
   assert.match((await racing).e??'',/TURN_COMPARE_ACTIVE/);
  }finally{await q1.end();await q2.end();}
  assert.equal(await one("select count(*)::int v from turns where actor_id=$1 and kind='compare'",[d.actor]),1);
  assert.equal(await one('select count(*)::int v from fusion_compares where actor_id=$1',[d.actor]),1);
  // #1522 review: a free chat closing in a conversation (turn_close locks the account, then the conversation) while a compare
  // opens there: the compare takes the account first too, so it waits instead of deadlocking.
  const k=await account(),closer=await peer(),opener=await peer();
  try{
   await closer.query('begin');
   await closer.query('select 1 from profiles where id=$1 for update',[k.actor]);
   const opening=open(k,{kind:'compare',pol:comparePolicy(),product:cp,client:opener}).then(v=>({v}),e=>({e:e.message}));
   await new Promise(r=>setTimeout(r,300));
   await closer.query("set local lock_timeout='3s'");
   await closer.query('select 1 from runtime_sessions where id=$1 for update',[k.session]);
   await closer.query('commit');
   const opened=await opening;
   assert.ok(opened.v?.turnId,'the compare opens after the close: '+JSON.stringify(opened));
  }finally{await closer.end();await opener.end();}
  report.checks.push('concurrency: a jury leaves its draft conversation free (a chat turn opens meanwhile); a compare occupies its conversation; one compare per user, also for two opened at once in two conversations; a compare opening while a chat closes waits, never deadlocks');
 }
 // 7. Compare: at least two models, bounds <= 500 credits; N columns; each column rounded on its own; a refused column costs
 // nothing; adoption appends the question and the chosen answer once; a conversation that moved on gets a quote.
 {
  const a=await account(),cp={question:'which?',questionHash:hash('which?'),requestHash:hash('r'),snapshotHash:hash('s')};
  assert.match(await refusal(open(a,{kind:'compare',pol:comparePolicy({gCredits:501,minCredits:501}),product:cp})),/TURN_COMPARE_LIMIT/);
  assert.match(await refusal(open(a,{kind:'compare',pol:comparePolicy({limits:{model:1,paidTools:0,freeTools:0,decisions:0}}),product:cp})),/TURN_POLICY_INVALID/);
  assert.equal(await one('select count(*)::int v from fusion_compares where actor_id=$1',[a.actor]),0,'a refused compare records nothing');
  const o=await open(a,{kind:'compare',pol:comparePolicy({limits:{model:3,paidTools:0,freeTools:0,decisions:0},gCredits:180,minCredits:180}),product:cp});
  for(const s of [1,2,3])await begin(a,o.turnId,s);
  // ceil(100 x 0.0011 x 6) = 1 per column: two delivered columns cost 2, where one rounding of the sum would be ceil(1.32) = 2;
  // with 0.0021: 2 + 2 = 4 against ceil(2.52) = 3.
  await record(a,o.turnId,1,{n:0.0021,output:{phase:'fusion_compare',body:'one',verdict:'usable'}});
  await record(a,o.turnId,2,{n:0.0021,output:{phase:'fusion_compare',body:'two',verdict:'usable'}});
  await record(a,o.turnId,3,{status:'unusable',actual:0.01});
  const closed=await close(a,o.turnId,'completed',{delivered:true});
  assert.equal(closed.chargedCredits,4,'each column is rounded on its own');
  assert.equal(await one('select state v from fusion_compares where id=$1',[o.compareId]),'finished');
  const adopted=await one('select fusion_compare_turn_adopt($1,$2,$3) v',[a.actor,o.compareId,2]);
  assert.equal(adopted.state,'adopted');
  assert.deepEqual((await c.query('select role,content from session_messages where session_id=$1 order by seq',[a.session])).rows,
   [{role:'user',content:'which?'},{role:'assistant',content:'two'}]);
  assert.equal((await one('select fusion_compare_turn_adopt($1,$2,$3) v',[a.actor,o.compareId,2])).replay,true);
  // The history a compare sizes on (read before the open): the owner's conversation only.
  const admit=(actor,deps=[])=>one('select fusion_compare_turn_admit($1,$2,10,$3) v',[actor,a.session,JSON.stringify(deps)]);
  assert.deepEqual((await admit(a.actor)).history.map(x=>x.content),['which?','two']);
  assert.deepEqual((await admit(randomUUID())).history,[]);
  assert.match(await refusal(one('select fusion_compare_turn_adopt($1,$2,$3) v',[a.actor,o.compareId,1])),/FUSION_COMPARE_ADOPTED/);
  assert.match(await refusal(one('select fusion_compare_turn_adopt($1,$2,$3) v',[a.actor,o.compareId,3])),/FUSION_COMPARE_ADOPTED|FUSION_COMPARE_INVALID/);
  const o2=await open(a,{kind:'compare',pol:comparePolicy(),product:cp});
  for(const s of [1,2]){await begin(a,o2.turnId,s);await record(a,o2.turnId,s,{n:0.001,output:{phase:'fusion_compare',body:'x'+s,verdict:'usable'}});}
  await close(a,o2.turnId,'completed',{delivered:true});
  await c.query(`insert into session_messages(session_id,seq,role,turn_id,content,content_hash) values($1,3,'user',$2,'later',$3)`,
   [a.session,o2.turnId,hash('later')]);
  assert.equal((await one('select fusion_compare_turn_adopt($1,$2,$3) v',[a.actor,o2.compareId,1])).state,'quoted',
   'the conversation moved on: the answer comes back as a quote, nothing recorded');
  assert.equal(await one('select count(*)::int v from session_messages where session_id=$1',[a.session]),3);
  // #1522 review: the compare deleted (a workspace source it read was deleted): its adopted copy leaves the history.
  await c.query('delete from fusion_compares where id=$1',[o.compareId]);
  assert.deepEqual((await c.query('select content,visible from session_messages where session_id=$1 and turn_id=$2 order by seq',
   [a.session,o.turnId])).rows,[{content:'',visible:false},{content:'',visible:false}]);
  assert.equal(await one('select content v from session_messages where session_id=$1 and seq=3',[a.session]),'later','other messages stay');
  report.checks.push('compare: >= 2 models and <= 500 credits or nothing is recorded; N columns each rounded on its own (4, not 3); a refused column is free; adoption appends question and answer once, replays, refuses another column; a moved-on conversation gets a quote');
 }
 // 7b. The compare cards of the turn path (0443): list and read, the owner's only, a column per model in order, each rounded on its own.
 {
  const a=await account(),b=await account(),models=[randomUUID(),randomUUID(),randomUUID()];
  const cp={question:'which?',questionHash:hash('which?'),requestHash:hash('r7b'),snapshotHash:hash('s'),config:{models}};
  const o=await open(a,{kind:'compare',pol:comparePolicy({limits:{model:3,paidTools:0,freeTools:0,decisions:0},gCredits:180,minCredits:180}),product:cp});
  const read=(actor,id=o.compareId)=>one('select fusion_compare_turn_read($1,$2) v',[actor,id]);
  const list=(actor,session)=>one('select fusion_compare_turn_list($1,$2) v',[actor,session]);
  const running=await read(a.actor);
  assert.deepEqual(running.columns.map(x=>[x.column,x.modelId,x.body,x.call,x.billing.closed]),models.map((id,i)=>[i,id,null,null,false]),'queued columns, nothing final');
  assert.equal(running.state,'running');assert.equal(running.chargedCredits,0);
  for(const [i,id] of models.entries())await one('select turn_fusion_begin($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) v',[a.actor,o.turnId,i+1,'model',id,null,null,hash('r7b'+i),0.1,m]);
  assert.equal((await read(a.actor)).columns[0].call.inFlight,true,'a dispatched column is in flight');
  await record(a,o.turnId,1,{n:0.0021,output:{phase:'fusion_compare',body:'one',verdict:'usable'}});
  await record(a,o.turnId,2,{n:0.0021,output:{phase:'fusion_compare',body:'two',verdict:'usable'}});
  await record(a,o.turnId,3,{status:'unusable',actual:0.01});
  await close(a,o.turnId,'completed',{delivered:true});
  const done=await read(a.actor);
  assert.deepEqual(done.columns.map(x=>[x.body,x.call.verdict,x.billing.closed,x.billing.chargedCredits]),
   [['one','usable',true,2],['two','usable',true,2],[null,'unusable',true,0]],'each column rounded on its own; a refused column is free and shows nothing');
  assert.equal(done.chargedCredits,4);assert.equal(done.state,'finished');assert.equal(done.turnId,o.turnId);
  const cards=await list(a.actor,a.session);
  assert.deepEqual(cards.map(x=>[x.compareId,x.turnId,x.question]),[[o.compareId,o.turnId,'which?']]);
  // A compare closed with a full refund (failed after answers were saved) charges nothing, and neither does any column.
  const f=await open(a,{kind:'compare',pol:comparePolicy({limits:{model:2,paidTools:0,freeTools:0,decisions:0}}),product:{...cp,requestHash:hash('r7c'),config:{models:models.slice(0,2)}}});
  for(const [i,id] of models.slice(0,2).entries())await one('select turn_fusion_begin($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) v',[a.actor,f.turnId,i+1,'model',id,null,null,hash('r7c'+i),0.1,m]);
  for(const s of [1,2])await record(a,f.turnId,s,{n:0.0021,output:{phase:'fusion_compare',body:'x'+s,verdict:'usable'}});
  await close(a,f.turnId,'failed',{refundAll:true,failure:'turn_failed'});
  const refunded=await read(a.actor,f.compareId);
  assert.equal(refunded.chargedCredits,0);
  assert.deepEqual(refunded.columns.map(x=>[x.billing.closed,x.billing.chargedCredits,x.billing.netChargedCredits]),[[true,0,0],[true,0,0]],'a refunded turn shows no column cost');
  // A receipt above the frozen amount is capped by the turn's charge: the columns together never show more than was charged.
  const g=await open(a,{kind:'compare',pol:comparePolicy({gCredits:120,minCredits:120}),product:{...cp,requestHash:hash('r7d'),config:{models:models.slice(0,2)}}});
  for(const [i,id] of models.slice(0,2).entries())await one('select turn_fusion_begin($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) v',[a.actor,g.turnId,i+1,'model',id,null,null,hash('r7d'+i),0.1,m]);
  for(const s of [1,2])await record(a,g.turnId,s,{n:0.15,output:{phase:'fusion_compare',body:'y'+s,verdict:'usable'}});
  const capped=await close(a,g.turnId,'completed',{delivered:true}),over=await read(a.actor,g.compareId);
  assert.equal(over.chargedCredits,capped.chargedCredits);
  assert.equal(over.columns.reduce((n,x)=>n+x.billing.chargedCredits,0),capped.chargedCredits,'the columns add up to the actual charge');
  assert.ok(over.columns[0].billing.chargedCredits>=over.columns[1].billing.chargedCredits&&over.columns[1].billing.chargedCredits<90,'the later column takes the shortfall');
  // Refused: another account reads nothing and lists nothing; an unknown compare reads nothing; a client role cannot call.
  assert.equal(await read(b.actor),null);
  assert.deepEqual(await list(b.actor,a.session),[]);
  assert.equal(await read(a.actor,randomUUID()),null);
  assert.match(await refusal(read(randomUUID())),/TURN_ACCOUNT_DENIED/);
  for(const f of ['fusion_compare_turn_read','fusion_compare_turn_list']){
   for(const role of ['anon','authenticated'])
    assert.equal(await one(`select bool_or(has_function_privilege($1,p.oid,'execute')) v from pg_proc p where proname=$2`,[role,f]),false,f+' '+role);
   assert.equal(await one(`select bool_or(has_function_privilege('service_role',p.oid,'execute')) v from pg_proc p where proname=$1`,[f]),true,f);
  }
  // A compare is stopped by nobody: turn_stop answers only reports.
  assert.match(await refusal(one('select turn_stop($1,$2,false,null) v',[a.actor,o.turnId])),/TURN_STOP_NOT_ALLOWED/);
  report.checks.push('compare cards: list and read return only the owner\'s compare, one column per model in order, each column rounded on its own, a refused column free and not shown; another account reads nothing; no client role; a compare cannot be stopped');
 }
 // 7c. The sidebar list (0444): a conversation of the turn path is listed from session_messages, once, by its first visible user
 // message; hidden, deleted and foreign conversations are not.
 {
  const a=await account(),b=await account(),list=actor=>one('select opc_free_conversations($1) v',[actor]);
  // A free conversation as the app starts it (its scope names the draft runtime_start makes); the fixture's session has none.
  const start=async actor=>(await one('select runtime_start($1,$2,$3) v',[actor,randomUUID(),JSON.stringify({scope:{kind:'positioning_draft'}})])).sessionId;
  a.session=await start(a.actor);
  const put=(session,seq,role,content,over='')=>c.query(`insert into session_messages(session_id,seq,role,turn_id,content,content_hash,visible,created_at)
   values($1,$2,$3,$4,$5,$6,${over||'true'},now())`,[session,seq,role,90000+seq,content,hash(content)]);
  assert.deepEqual(await list(a.actor),[],'no message, no compare: not listed');
  await put(a.session,1,'user','   ',"false");
  assert.deepEqual(await list(a.actor),[],'a hidden message does not list a conversation');
  await put(a.session,2,'user','  How should a coffee shop position itself?  ');
  await put(a.session,3,'assistant','Start with the buyer.');
  const first=await list(a.actor);
  assert.deepEqual(first.map(x=>[x.sessionId,x.title]),[[a.session,'How should a coffee shop position itself?']],'listed once, titled by the first visible user message');
  assert.ok(first[0].lastActivityAt);
  // Another account sees nothing of it; the old-path conversations keep listing beside it.
  assert.deepEqual(await list(b.actor),[]);
  const second=await start(a.actor);
  await put(second,1,'user','A second question');
  const both=await list(a.actor);
  assert.deepEqual(both.map(x=>x.title).sort(),['A second question','How should a coffee shop position itself?']);
  assert.equal(new Set(both.map(x=>x.sessionId)).size,2,'each conversation once');
  // Content deleted: the conversation leaves the list.
  await c.query('update runtime_sessions set content_deleted_at=now() where id=$1',[second]);
  assert.deepEqual((await list(a.actor)).map(x=>x.sessionId),[a.session]);
  report.checks.push('sidebar list: a conversation of the turn path is listed once from session_messages by its first visible user message; hidden-only, deleted and foreign conversations are not');
 }
 // 8. The 3-unfinished version rule (10-20) and jury adoption (once per adopted review, no fee).
 {
  const a=await account();
  for(let i=0;i<3;i++)await review(a,{state:'incomplete'});
  assert.match(await refusal(open(a,{product:{reviewId:await review(a)}})),/TURN_JURY_VERSION_BLOCKED/);
  const fresh=await account(),done=await review(fresh,{state:'completed',outcome:{kind:'revised'},adoption:{state:'recorded',versionId:randomUUID()}});
  const adoptPolicy=juryPolicy({gCredits:0,minCredits:0,fixedCredits:0,limits:{model:1,paidTools:0,freeTools:0,decisions:0}});
  const notAdopted=await review(fresh,{state:'completed',outcome:{kind:'revised'}});
  assert.match(await refusal(open(fresh,{kind:'jury_adopt',pol:adoptPolicy,product:{reviewId:notAdopted}})),/TURN_PRODUCT_CONFLICT/);
  const ad=await open(fresh,{kind:'jury_adopt',pol:adoptPolicy,product:{reviewId:done}});
  assert.equal(ad.reservedCredits,0);
  await begin(fresh,ad.turnId,1);await record(fresh,ad.turnId,1,{n:0.2});
  assert.equal((await close(fresh,ad.turnId,'completed',{delivered:true})).chargedCredits,0,'re-finalizing an adopted review is free');
  assert.match(await refusal(open(fresh,{kind:'jury_adopt',pol:adoptPolicy,product:{reviewId:done}})),/TURN_JURY_ADOPT_USED/);
  assert.equal(await balance(fresh),3000);
  report.checks.push('three incomplete or failed reviews of one version block the next; jury_adopt only after a recorded adoption, once, at no charge');
 }
 // 9. 24 hours (Owner 10-27): a jury waiting 23 hours is kept; at 25 hours recovery ends it (known usage, at most the price;
 // the review interrupted); a second run changes nothing; a deleted review refunds its turn; a closed turn ends its record.
 {
  const a=await account(),rv=await review(a),o=await open(a,{product:{reviewId:rv}});
  await step(a,rv,{round:1,phase:'review',attempt:1},{state:'claim',fromSeq:1});
  await begin(a,o.turnId,1);await record(a,o.turnId,1,{n:0.05,output:seat()});
  await c.query("update turns set updated_at=now()-interval '23 hours' where id=$1",[o.turnId]);
  assert.equal((await one('select turn_fusion_recovery(50) v')).expired,0);
  await c.query("update turns set updated_at=now()-interval '25 hours' where id=$1",[o.turnId]);
  // #1522 review: a relay resuming a jury while recovery runs. Recovery waits on the turn, reads it again and keeps it running.
  {
   const r=await account(),rr=await review(r),orr=await open(r,{product:{reviewId:rr}});
   await begin(r,orr.turnId,1);await record(r,orr.turnId,1,{output:seat()});
   await c.query("update turns set updated_at=now()-interval '25 hours' where id=$1",[orr.turnId]);
   const p=await peer();
   try{
    await p.query('begin');
    await begin(r,orr.turnId,2,{client:p});
    const recovering=one('select turn_fusion_recovery(50) v');
    await new Promise(res=>setTimeout(res,300));
    await p.query('commit');
    await recovering;
   }finally{await p.end();}
   const kept=await turnRow(r,orr.turnId);
   assert.deepEqual([kept.state,kept.close_kind],['running',null],'a jury resumed meanwhile is not ended');
   assert.equal(await one('select state v from fusion_reviews where id=$1',[rr]),'running');
  }
  const run1=await one('select turn_fusion_recovery(50) v');
  assert.equal(run1.failed,0);
  const t=await turnRow(a,o.turnId);
  assert.deepEqual([t.state,t.close_kind,t.charged_credits],['closed','expired',30]);
  assert.equal(await one('select state v from fusion_reviews where id=$1',[rv]),'interrupted');
  const run2=await one('select turn_fusion_recovery(50) v');
  assert.equal((await turnRow(a,o.turnId)).charged_credits,30,'a second run changes nothing');
  assert.equal(run2.failed,0);
  assert.equal(await balance(a),3000-30);assert.equal(await ledger(a),3000-30);
  // Draft deleted while the review waits: its review row goes, the turn is refunded in full.
  const b=await account(),rb=await review(b),ob=await open(b,{product:{reviewId:rb}});
  await begin(b,ob.turnId,1);
  await c.query('delete from fusion_reviews where id=$1',[rb]);
  assert.equal((await record(b,ob.turnId,1,{n:0.05,output:seat()})).productGone,true,'a deleted review stores no answer');
  assert.equal(await one('select count(*)::int v from fusion_turn_outputs where turn_id=$1',[ob.turnId]),0);
  assert.ok((await one('select turn_fusion_recovery(50) v')).orphaned>=1);
  assert.deepEqual([(await turnRow(b,ob.turnId)).close_kind,(await turnRow(b,ob.turnId)).charged_credits],['failed',0]);
  assert.equal(await balance(b),3000);
  // #1522 review: the review ended by another path (archived business) while its turn waits: the turn closes by the review's
  // end before the 24-hour end could charge it; an incomplete review refunds everything.
  const e=await account(),re=await review(e),oe=await open(e,{product:{reviewId:re}});
  await begin(e,oe.turnId,1);await record(e,oe.turnId,1,{n:0.05,output:seat()});
  await c.query(`update fusion_reviews set state='incomplete',outcome='{"kind":"source_archived"}',ended_at=now() where id=$1`,[re]);
  await c.query("update turns set updated_at=now()-interval '25 hours' where id=$1",[oe.turnId]);
  await one('select turn_fusion_recovery(50) v');
  assert.deepEqual([(await turnRow(e,oe.turnId)).close_kind,(await turnRow(e,oe.turnId)).charged_credits],['failed',0]);
  assert.equal(await balance(e),3000);
  // Another path closed the turn (the crash sweep): the review record ends on the next run.
  const d=await account(),rd=await review(d),od=await open(d,{product:{reviewId:rd}});
  await one('select turn_close($1,$2,$3,$4,$5,$6,$7) v',[d.actor,od.turnId,'interrupted','[]',false,false,null]);
  await one('select turn_fusion_recovery(50) v');
  assert.equal(await one('select state v from fusion_reviews where id=$1',[rd]),'interrupted');
  report.checks.push('24 hours: kept at 23 h, ended at 25 h with min(fixed, known usage) = 30 and the review interrupted; second run idempotent; a deleted review stores no answer and its turn is refunded; a turn closed elsewhere ends its review');
 }
 // 10. Erasure follows the product rows: deleting a review or a compare deletes its saved answers.
 {
  const a=await account(),rv=await review(a),o=await open(a,{product:{reviewId:rv}});
  await begin(a,o.turnId,1);await record(a,o.turnId,1,{output:seat('secret')});
  await close(a,o.turnId,'completed',{product:{state:'completed',outcome:{kind:'no_change'}}});
  await c.query('delete from fusion_reviews where id=$1',[rv]);
  assert.equal(await one('select count(*)::int v from fusion_turn_outputs where turn_id=$1',[o.turnId]),0);
  assert.equal(await one('select count(*)::int v from turn_calls where turn_id=$1',[o.turnId]),1,'the billing record stays');
  // #1522 review: the raw provider responses go with the review too, and a receipt arriving after the deletion stores none.
  const b=await account(),rb=await review(b),ob=await open(b,{product:{reviewId:rb}});
  const rawRecord=(seq)=>one('select turn_fusion_record($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11) v',[b.actor,ob.turnId,seq,'ok',0.01,0.01,'{}',null,
   hash('raw'+seq),'{"choices":[{"message":{"content":"secret"}}]}',JSON.stringify(seat('secret'))]);
  await begin(b,ob.turnId,1);await begin(b,ob.turnId,2);
  await rawRecord(1);
  assert.equal(await one('select count(*)::int v from turn_call_raw where turn_id=$1',[ob.turnId]),1);
  await c.query('delete from fusion_reviews where id=$1',[rb]);
  assert.equal(await one('select count(*)::int v from turn_call_raw where turn_id=$1',[ob.turnId]),0,'deleted with the review');
  assert.equal((await rawRecord(2)).productGone,true);
  assert.equal(await one('select count(*)::int v from turn_call_raw where turn_id=$1',[ob.turnId]),0,'a late receipt stores no raw response');
  assert.equal(await one("select count(*)::int v from turn_calls where turn_id=$1 and status='ok'",[ob.turnId]),2,'both receipts recorded');
  report.checks.push('deleting a review (draft deletion, account erasure) deletes its saved answers and its raw provider responses; a late receipt keeps billing only; the billing records stay');
 }
 // 12. #1522 review: the 7-day breaker counts the turn path's platform-borne cost (the read before the open returns it, the
 // service compares it with the settings); a compare's workspace sources are frozen with its record (content deletion finds it
 // by them) and a revoked source is refused by the read before the open.
 {
  const a=await account(),cp={question:'q',questionHash:hash('q'),requestHash:hash('r'),snapshotHash:hash('s')};
  const admit=(deps=[])=>one('select fusion_compare_turn_admit($1,$2,10,$3) v',[a.actor,a.session,JSON.stringify(deps)]);
  assert.match(await refusal(admit([{sourceVersionId:randomUUID()}])),/FUSION_COMPARE_SOURCE_REVOKED/);
  assert.match(await refusal(admit([{sourceVersionId:'x'}])),/TURN_POLICY_INVALID/);
  assert.equal((await admit()).positioned,false,'no confirmed positioning');
  assert.match(await refusal(open(a,{kind:'compare',pol:comparePolicy(),product:{...cp,workspaceDependencies:[{sourceVersionId:'x'}]}})),
   /TURN_POLICY_INVALID/);
  const o=await open(a,{kind:'compare',pol:comparePolicy(),product:{...cp,workspaceDependencies:[]}});
  assert.deepEqual(await one('select workspace_dependencies v from fusion_compares where id=$1',[o.compareId]),[]);
  // Both columns cost 1.5 USD and nothing was delivered: refunded, the platform bears 3 USD (>= the 2 USD default line).
  for(const s of [1,2]){await begin(a,o.turnId,s);await record(a,o.turnId,s,{status:'unusable',actual:1.5});}
  await close(a,o.turnId,'failed',{refundAll:true,failure:'compare_no_answer'});
  const usage=await one('select fusion_review_breaker_usage($1) v',[a.actor]);
  assert.ok(Number(usage.platformUsd)>=3,JSON.stringify(usage));
  assert.ok(Number((await admit()).breaker.platformUsd)>=3,'the read before the open returns the statistic');
  // A refunded jury counts too (no change: everything refunded, the seats' cost borne by the platform).
  const j=await account(),rv=await review(j),t=(await open(j,{product:{reviewId:rv}})).turnId;
  await begin(j,t,1);await record(j,t,1,{n:0.5,actual:0.5,output:seat()});
  await close(j,t,'completed',{product:{state:'completed',outcome:{kind:'no_change'}}});
  assert.ok(Number((await one('select fusion_review_breaker_usage($1) v',[j.actor])).platformUsd)>=0.5);
  report.checks.push('breaker: refunded compare and jury turns count as platform-borne, returned by the read before the open; a compare freezes its workspace sources; a revoked or malformed source is refused before the open, a malformed one by the open too');
 }
 // 13. #1522 review: a complete answer whose cost is not final yet is kept (turn_fusion_output) while the call stays open.
 {
  const a=await account(),rv=await review(a),o=await open(a,{product:{reviewId:rv}});
  await begin(a,o.turnId,1);await one('select turn_call_identity($1,$2,$3,$4) v',[a.actor,o.turnId,1,'gen-pending']);
  // Neither a report version nor a comparison is a writing voice. Narrow a confirmed grant
  // between cells and verify both the previous body and the new output survive.
  const narrowVoice=async(actor,id)=>{
   assert.equal(await one("select policy?'voiceVersionId' v from turns where id=$1",[id]),false);
   const version=randomUUID(),lost=randomUUID(),kept=randomUUID();
   await c.query(`insert into voice_profile_versions(id,actor_id,request_id,version,status,profile,confirmed_at,
    selection_mode,origin_business_id,allowed_targets) values($1,$2,$3,1,'confirmed','{"tone":"test"}',now(),
    'selected',$4,$5)`,[version,actor,randomUUID(),randomUUID(),{[lost]:'instagram',[kept]:'youtube'}]);
   await c.query('insert into voice_profiles(actor_id,confirmed_version_id) values($1,$2)',[actor,version]);
   await c.query('update voice_profile_versions set allowed_targets=allowed_targets-$2::text where id=$1',[version,lost]);
  };
  const saved=await one('select turn_fusion_output($1,$2,$3,$4) v',[a.actor,o.turnId,1,JSON.stringify(seat('kept'))]);
  assert.equal(saved.productGone,false);
  await narrowVoice(a.actor,o.turnId);
  assert.deepEqual((await c.query('select o.body,c.status from fusion_turn_outputs o join turn_calls c using(turn_id,seq) where o.turn_id=$1',[o.turnId])).rows,
   [{body:'kept',status:'identified'}]);
  const replay=await one('select turn_fusion_output($1,$2,$3,$4) v',[a.actor,o.turnId,1,JSON.stringify(seat('kept'))]);
  assert.equal(replay.voiceSourceRevoked,false);
  assert.match(await refusal(one('select turn_fusion_output($1,$2,$3,$4) v',[a.actor,o.turnId,1,JSON.stringify(seat('other'))])),/TURN_CALL_CONFLICT/);
  await begin(a,o.turnId,2);await record(a,o.turnId,2,{output:seat('done')});
  assert.deepEqual((await c.query('select body from fusion_turn_outputs where turn_id=$1 order by seq',[o.turnId])).rows,
    [{body:'kept'},{body:'done'}]);
  assert.match(await refusal(one('select turn_fusion_output($1,$2,$3,$4) v',[a.actor,o.turnId,2,JSON.stringify(seat('x'))])),/TURN_CALL_DENIED/,
   'a call with its final receipt keeps the answer of its receipt');
  // #1522 review: a deliverable revision saved before its cost was final still pays the fixed price once settled.
  const d=await account(),rd=await review(d),od=await open(d,{product:{reviewId:rd}});
  await begin(d,od.turnId,1);await one('select turn_call_identity($1,$2,$3,$4) v',[d.actor,od.turnId,1,'gen-summary']);
  await one('select turn_fusion_output($1,$2,$3,$4) v',[d.actor,od.turnId,1,
   JSON.stringify({phase:'fusion_summary',body:'revised',verdict:'usable',deliverable:true})]);
  const pending=await close(d,od.turnId,'completed',{delivered:true,product:{state:'completed',outcome:{kind:'revised'}}});
  assert.deepEqual([pending.settlement,pending.chargedCredits],['pending',null],'the cost is not known yet');
  // The receipt arrives later (no deliverable mark in its usage): the settlement still charges the price.
  await one('select turn_call_record($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) v',[d.actor,od.turnId,1,'ok',0.05,0.05,'{}',null,hash('late'),null]);
  assert.equal((await close(d,od.turnId,'completed')).chargedCredits,FIXED);
  // #1522 review: the same revision, its review deleted before the cost settles: delivered stays on the turn, the price is due.
  const y=await account(),ry=await review(y),oy=await open(y,{product:{reviewId:ry}});
  await begin(y,oy.turnId,1);await one('select turn_call_identity($1,$2,$3,$4) v',[y.actor,oy.turnId,1,'gen-summary-2']);
  await one('select turn_fusion_output($1,$2,$3,$4) v',[y.actor,oy.turnId,1,JSON.stringify({phase:'fusion_summary',body:'revised',verdict:'usable',deliverable:true})]);
  await close(y,oy.turnId,'completed',{delivered:true,product:{state:'completed',outcome:{kind:'revised'}}});
  await c.query('delete from fusion_reviews where id=$1',[ry]);
  await one('select turn_call_record($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) v',[y.actor,oy.turnId,1,'ok',0.05,0.05,'{}',null,hash('late-y'),null]);
  assert.equal((await close(y,oy.turnId,'completed')).chargedCredits,FIXED);
  // #1522 review: three seats answered and judged with their costs pending fill the bound (3 x 60 = 180); the summary still starts.
  const w=await account(),rw=await review(w),ow=await open(w,{product:{reviewId:rw}});
  for(const s of [1,2,3]){await begin(w,ow.turnId,s);await one('select turn_call_identity($1,$2,$3,$4) v',[w.actor,ow.turnId,s,'gen-pending-'+s]);
   await one('select turn_fusion_output($1,$2,$3,$4) v',[w.actor,ow.turnId,s,JSON.stringify(seat())]);}
  assert.deepEqual([(await turnRow(w,ow.turnId)).state,(await turnRow(w,ow.turnId)).pause_reason],['paused','awaiting_user'],
   'the whole group answered: the wait between groups, also with its costs pending');
  const next=await begin(w,ow.turnId,4);
  assert.deepEqual([next.state,next.status],['running','dispatched'],'the next group is not held by answers whose cost alone is pending');
  // #1522 review: a compare deleted while its columns run, answers after: dropped, and the erased close charges nothing.
  const x=await account(),ox=await open(x,{kind:'compare',pol:comparePolicy(),product:{question:'q',questionHash:hash('q'),requestHash:hash('r'),
   snapshotHash:hash('s'),workspaceDependencies:[]}});
  await begin(x,ox.turnId,1);await begin(x,ox.turnId,2);await c.query('delete from fusion_compares where id=$1',[ox.compareId]);
  assert.equal((await record(x,ox.turnId,1,{n:0.05,output:{phase:'fusion_compare',body:'a',verdict:'usable'}})).productGone,true);
  await record(x,ox.turnId,2,{n:0.05,output:{phase:'fusion_compare',body:'b',verdict:'usable'}});
  assert.equal((await close(x,ox.turnId,'erased')).chargedCredits,0);
  // #1522 review: a compare column refused under the positioning rule before its cost was final is saved as no_delivery; when
  // recovery settles its cost later (status ok), only the delivered column is charged, and the refusal is never readable.
  const k=await account(),cq={question:'q',questionHash:hash('q'),requestHash:hash('r'),snapshotHash:hash('s'),workspaceDependencies:[]};
  const ok=await open(k,{kind:'compare',pol:comparePolicy(),product:cq});
  await begin(k,ok.turnId,1);await begin(k,ok.turnId,2);
  await record(k,ok.turnId,1,{n:0.0021,output:{phase:'fusion_compare',body:'answer',verdict:'usable'}});
  await one('select turn_call_identity($1,$2,$3,$4) v',[k.actor,ok.turnId,2,'gen-refused']);
  await narrowVoice(k.actor,ok.turnId);
  const output=await one('select turn_fusion_output($1,$2,$3,$4) v',[k.actor,ok.turnId,2,JSON.stringify({phase:'fusion_compare',body:'refused',verdict:'no_delivery'})]);
  assert.equal(output.voiceSourceRevoked,false);
  assert.deepEqual((await c.query('select body from fusion_turn_outputs where turn_id=$1 order by seq',[ok.turnId])).rows,
    [{body:'answer'},{body:'refused'}]);
  assert.equal((await close(k,ok.turnId,'completed',{delivered:true})).settlement,'pending');
  await one('select turn_call_record($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) v',[k.actor,ok.turnId,2,'ok',0.0021,0.0021,'{}',null,hash('late2'),null]);
  assert.equal((await close(k,ok.turnId,'completed',{delivered:true})).chargedCredits,2,'only the delivered column (ceil(100 x 0.0021 x 6) = 2)');
  assert.equal(await one('select fusion_call_output_read($1,$2) v',[k.actor,await one('select call_id v from fusion_turn_outputs where turn_id=$1 and seq=2',[ok.turnId])]),null);
  // #1522 review: the same, with the compare deleted (a source erased) before recovery settles: the verdict stays on the receipt.
  const v=await account(),ov=await open(v,{kind:'compare',pol:comparePolicy(),product:cq});
  await begin(v,ov.turnId,1);await begin(v,ov.turnId,2);
  await record(v,ov.turnId,1,{n:0.0021,output:{phase:'fusion_compare',body:'answer',verdict:'usable'}});
  await one('select turn_call_identity($1,$2,$3,$4) v',[v.actor,ov.turnId,2,'gen-refused-2']);
  await one('select turn_fusion_output($1,$2,$3,$4) v',[v.actor,ov.turnId,2,JSON.stringify({phase:'fusion_compare',body:'refused',verdict:'no_delivery'})]);
  await close(v,ov.turnId,'completed',{delivered:true});
  await c.query('delete from fusion_compares where id=$1',[ov.compareId]);
  await one('select turn_call_record($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) v',[v.actor,ov.turnId,2,'ok',0.0021,0.0021,'{}',null,hash('late3'),null]);
  assert.equal((await close(v,ov.turnId,'completed',{delivered:true})).chargedCredits,2,'the refused column stays free');
  // #1522 review: a column broken off (no answer saved, cost settled later as ok) is not charged either, and the platform bears it.
  const b=await account(),ob=await open(b,{kind:'compare',pol:comparePolicy(),product:cq});
  await begin(b,ob.turnId,1);await begin(b,ob.turnId,2);
  await record(b,ob.turnId,1,{n:0.0021,output:{phase:'fusion_compare',body:'answer',verdict:'usable'}});
  await one('select turn_call_identity($1,$2,$3,$4) v',[b.actor,ob.turnId,2,'gen-broken']);
  await close(b,ob.turnId,'completed',{delivered:true});
  await one('select turn_call_record($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) v',[b.actor,ob.turnId,2,'ok',0.0021,0.0021,'{}',null,hash('late4'),null]);
  assert.equal((await close(b,ob.turnId,'completed',{delivered:true})).chargedCredits,2,'the broken column is not charged');
  assert.equal(Number((await one('select fusion_review_breaker_usage($1) v',[b.actor])).platformUsd),0.0021);
  // ...and the 7-day breaker still counts it, though its turn charged something and its receipt says ok.
  const borne=await one('select fusion_review_breaker_usage($1) v',[k.actor]);
  assert.deepEqual([borne.noDeliveryCalls,Number(borne.platformUsd)],[1,0.0021]);
  report.checks.push('a complete answer whose cost is not final is saved and judged while its call stays open; repeat is a no-op, a different body conflicts, a settled call refuses; a deliverable revision saved so still pays the fixed price; a refused compare column settled later is never charged nor shown');
 }
 // 11. Only the service role calls the new functions; clients cannot read the saved answers.
 {
  for(const f of ['turn_fusion_open','turn_fusion_begin','turn_fusion_record','turn_fusion_close','fusion_review_turn_step',
   'fusion_compare_turn_adopt','fusion_compare_turn_admit','fusion_review_turn_source','turn_fusion_recovery','turn_fusion_ended_review',
   'turn_fusion_output']){
   for(const role of ['anon','authenticated'])
    assert.equal(await one(`select bool_or(has_function_privilege($1,p.oid,'execute')) v from pg_proc p where proname=$2`,[role,f]),false,f+' '+role);
   assert.equal(await one(`select bool_or(has_function_privilege('service_role',p.oid,'execute')) v from pg_proc p where proname=$1`,[f]),true,f);
  }
  for(const role of ['anon','authenticated','service_role'])
   assert.equal(await one(`select has_table_privilege($1,'public.fusion_turn_outputs','select') v`,[role]),false);
  report.checks.push('the eleven functions are service role only; no client role reads fusion_turn_outputs');
 }
 console.log(JSON.stringify(report,null,1));
}finally{await db.close();}
