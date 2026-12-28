/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
import assert from 'node:assert/strict';
import {randomUUID,randomBytes} from 'node:crypto';
import {createRequire} from 'node:module';
import {resolve} from 'node:path';
import {localDb,read,root} from '../runtime-view-perf/local-db.mjs';
const db=await localDb(),c=db.client;
const {Pool}=createRequire(resolve(root,'package.json'))('pg');
const pool=new Pool({host:c.host,port:c.port,user:'postgres',database:c.database,max:20});
const one=async(sql,args=[],client=c)=>(await client.query(sql,args)).rows[0]?.v;
const setting=(key,v)=>c.query('insert into system_settings(key,value) values($1,$2) on conflict(key) do update set value=excluded.value',[key,JSON.stringify(v)]);
async function user(){
 const id=randomUUID();
 await c.query('insert into profiles(id,credits) values($1,0)',[id]);
 await c.query('select opening_grant_claim($1,$2)',[id,JSON.stringify([{kind:'email',key_version:'one',digest:randomBytes(32).toString('hex')}])]);
 return id;
}
const balance=id=>one("select credit_available($1) v",[id]);
try{
 db.sql(read('packages/db/tests/content-erasure/fixture.sql'));
 db.sql(read('packages/db/tests/turn-core/report-fixture.sql'));
 await setting('signup_gift_daily_cap',100);
 const old=await user();
 assert.equal(await balance(old),500);
 const claim=id=>one("select opening_grant_claim($1,$2) v",
   [id,JSON.stringify([{kind:'email',key_version:'one',digest:randomBytes(32).toString('hex')}])]);
 const display=id=>one('select credit_display($1) v',[id]);
 assert.deepEqual(await display(old),{reserved:0,freeV2:false});
 await setting('pricing_v2_enabled',true);
 assert.equal((await claim(old)).granted,false);
 assert.equal(await balance(old),500);
 const fresh=randomUUID();
 await c.query('insert into profiles(id,credits) values($1,0)',[fresh]);
 const repeat=()=>one('select opening_grant_claim($1,$2) v',
   [fresh,JSON.stringify([{kind:'email',key_version:'one',digest:randomBytes(32).toString('hex')}])],pool);
 assert.equal((await Promise.all([repeat(),repeat()])).filter(x=>x.granted).length,1);
 assert.equal((await claim(fresh)).granted,false);
 assert.deepEqual(await display(fresh),{reserved:1000,available:1000,freeV2:true});
 await c.query("select atomic_pre_deduct($1,1000,'chat',$2)",[fresh,randomUUID()]);
 assert.equal(await balance(fresh),0);
 await assert.rejects(c.query("select atomic_pre_deduct($1,1,'chat',$2)",[fresh,randomUUID()]));
 assert.deepEqual(await display(fresh),{reserved:1000,available:0,freeV2:true});
 // Switch pricing exactly between grant insertion and earmarking in this isolated fixture.
 await c.query('begin');
 await c.query(`create function turn_test.flip_price() returns trigger language plpgsql as $$
 begin
  update system_settings set value=to_jsonb(not pricing_v2_active()) where 'pricing_v2_enabled'=key;
  return new;
 end $$;
 create trigger flip_price after insert on credit_transactions for each row
 when (new.idempotency_key like 'opening_grant:%') execute function turn_test.flip_price()`);
 for(const [total,available] of [[2000,1000],[500,500]]){
  const id=await user();
  assert.equal(await one('select credits v from profiles where id=$1',[id]),total);
  assert.equal(await balance(id),available);
 }
 await c.query('rollback');
 await setting('free_report_daily_limit',1);
 const cases=[];
 for(let i=0;i<20;i++){
  const id=await user(), request=randomUUID();
  assert.equal(await balance(id),1000);
  assert.equal(await one('select credits v from profiles where id=$1',[id]),2000);
  const s=await one('select turn_test.report_source($1) v',[id]);
  await c.query("update profiles set membership_level='free' where id=$1",[id]);
  const policy={reportV2:true,freeReport:true,q:100,gCredits:1000,minCredits:1000,fixedCredits:1000,uTurnUsd:4,uModelCredits:2000,
   historyItems:0,inputBytes:1000,limits:{model:1,paidTools:0,freeTools:0},
   stopLoss:{limitUsd:1000,p:8,poolSize:8,uFastUsd:1,uBigUsd:5},report:{projectId:s.project,roundId:s.round,moduleId:s.module}};
  cases.push({id,session:s.session,policy,open:()=>one("select turn_open($1,$2,$3,'report',$4) v",[id,s.session,request,policy],pool)});
 }
 const results=await Promise.allSettled(cases.map(x=>x.open()));
 const successes=results.filter(x=>x.status==='fulfilled');
 if(!successes.length) throw results[0].reason;
 assert.equal(successes.length,1);
 for(const r of results) if(r.status==='rejected')assert.match(r.reason.message,/REPORT_DAILY_LIMIT/);
 const winner=cases[results.indexOf(successes[0])],t=successes[0].value;
 assert.equal(t.reservedCredits,1000);
 assert.equal((await winner.open()).replay,true);
 assert.equal(await balance(winner.id),1000);
 assert.equal(await one('select count(*)::int v from report_reservations where slot is not null'),1);
 // Even an explicit confirmation cannot make a free user's undeliverable partial report chargeable.
 const stop=(actor,turn,confirmed)=>one('select turn_stop($1,$2,$3,1) v',[actor,turn,confirmed]);
 for(const confirmed of [false,true,true]){
  await assert.rejects(stop(winner.id,t.turnId,confirmed),/TURN_STOP_NOT_ALLOWED/);
  assert.equal(await one('select state v from turns where id=$1',[t.turnId]),'running');
  assert.equal(await balance(winner.id),1000);
  assert.equal(await one("select (report_allowance($1)->>'dailyRemaining')::int v",[winner.id]),0);
 }
 // A stale stop already marked chargeable must never take the free reader's earmark.
 assert.equal(await one(`select charge v from turns r cross join lateral turn_report_settlement(
   jsonb_populate_record(r,'{"policy":{"freeReport":true,"stopChargeable":true,"fixedCredits":1000}}'),
   'stopped',false,2000,1000,now()) where r.id=$1`,[t.turnId]),0);
 const close=()=>one("select turn_close($1,$2,'failed','[]',false,false,null) v",[winner.id,t.turnId]);
 await close();await close();
 assert.equal(await balance(winner.id),1000);
 assert.equal(await one('select count(*)::int v from report_reservations where slot is not null'),0);
 assert.equal(await one('select credits v from report_reservations where request_id is null and actor_id=$1',[winner.id]),1000);
 const identityOf=async(a,turn)=>{
  const {session_id:session,policy}=(await c.query('select session_id,policy from turns where id=$1',[turn])).rows[0];
  const source=await one('select report_source($1,$2,$3,$4) v',[a.actor,session,policy.report.projectId,policy.report.roundId]);
  return {version:1,projectId:policy.report.projectId,roundId:policy.report.roundId,evidenceIds:[],snapshotHash:source.snapshotHash,
   packageHash:'b'.repeat(64),workflowHash:'c'.repeat(64),templateHash:'d'.repeat(64),sections:['One','Two'],maxCharacters:12000};
 };
 const closeReport=async(a,turn,kind,{text=null,delivered=false}={})=>
  one("select turn_close($1,$2,$3,'[]',$4,false,null,$5) v",[a.actor,turn,kind,delivered,
   text===null?null:JSON.stringify({body:text,reportGeneration:await identityOf(a,turn)})]);
 const body='## One\nFirst part of the report.\n## Two\nSecond part.';

 const next=cases.find(x=>x!==winner),a={actor:next.id};
 await assert.rejects(c.query("select atomic_pre_deduct($1,1001,'test',$2)",[a.actor,randomUUID()]));
 const o=await next.open();
 await c.query("select turn_call_begin($1,$2,1,'model',$3,null,null,$4,4,5)",[a.actor,o.turnId,randomUUID(),'e'.repeat(64)]);
 await c.query("select turn_call_record($1,$2,1,'ok',0.5,0.5,'{}',null,$3,'ok')",[a.actor,o.turnId,'d'.repeat(64)]);
 await setting('pricing_v2_enabled',false);
 const done=await closeReport(a,o.turnId,'completed',{text:body,delivered:true});
 assert.equal(done.chargedCredits,1000);
 assert.deepEqual(await display(a.actor),{reserved:0,freeV2:false});
 assert.deepEqual(await display(winner.id),{reserved:1000,available:1000,freeV2:false});
 assert.equal(await balance(a.actor),1000);
 assert.equal(await one('select count(*)::int v from report_reservations where slot is not null'),1);

 assert.equal(await balance(winner.id),1000);
 // Membership keeps the ordinary two free stops and third-stop confirmation.
 await setting('pricing_v2_enabled',true);
 const member=cases.find(x=>x!==winner&&x!==next);
 member.policy.freeReport=false;
 await c.query("update profiles set membership_level='pro' where id=$1",[member.id]);
 for(let i=1;i<=3;i++){
  const o=await one("select turn_open($1,$2,$3,'report',$4) v",[member.id,member.session,randomUUID(),member.policy]);
  if(i===3) assert.equal((await stop(member.id,o.turnId,false)).state,'confirmation_required');
  assert.equal((await stop(member.id,o.turnId,true)).chargeable,i===3);
  await one("select turn_close($1,$2,'stopped','[]',false,false,null) v",[member.id,o.turnId]);
 }
 // The subscription part of a failed report hold cannot be returned after a refund.
 await setting('pricing_v2_enabled',true);
 for(const amount of [1000,400]){
  const test=cases.find(x=>x!==winner&&x!==next&&x.policy.freeReport);
  const actor=test.id,grant=randomUUID(),subscription='sub_'+randomUUID(),invoice='in_'+randomUUID();
  const day=24*3600e3,start=new Date(Date.now()-day).toISOString(),end=new Date(Date.now()+day).toISOString();
  await c.query(`insert into membership_plans(id,name,level,allow_fusion_review,allow_fusion_compare,library_storage_bytes)
   values($1,'Local fixture','pro',true,true,500000000) on conflict(level) do nothing`,[randomUUID()]);
  const plan=await one("select id v from membership_plans where level='pro'");
  await c.query(`insert into user_subscriptions(user_id,stripe_subscription_id,membership_plan_id,billing_cycle,current_period_start,
   current_period_end,status) values($1,$2,$3,'monthly',$4,$5,'active')`,[actor,subscription,plan,start,end]);
  await c.query(`insert into subscription_credit_grants(id,user_id,stripe_subscription_id,membership_plan_id,billing_cycle,grant_type,
   grant_period_key,period_start,period_end,total_periods,stripe_invoice_id,credits_granted,consumed_amount,idempotency_key)
   values($1,$2,$3,$4,'monthly','monthly_invoice',$5,$6,$7,1,$8,$10,0,$9)`,
  [grant,actor,subscription,plan,'invoice:'+invoice,start,end,invoice,'grant:'+invoice,amount]);
  await c.query("update profiles set membership_level='pro',credits=credits+$2 where id=$1",[actor,amount]);
  test.policy.freeReport=false;
  const o=await test.open();
  assert.equal(await one("select metadata->>'chargedGrantId' v from billing_history where id=(select (policy->>'holdId')::uuid from turns where id=$1)",[o.turnId]),grant);
  await pool.query("select atomic_pre_deduct($1,$2,'parallel spend',$3)",[actor,1000+amount,randomUUID()]);
  assert.equal(await balance(actor),0);
  await c.query("update subscription_credit_grants set status='reversed' where id=$1",[grant]);
  const fail=()=>one("select turn_close($1,$2,'failed','[]',false,false,null) v",[actor,o.turnId]);
  await fail();await fail();
  assert.equal(await balance(actor),0);
  assert.equal(await one("select credits v from profiles where id=$1",[actor]),1000-amount);
  assert.equal(await one("select (report_allowance($1)->>'reservedReportCredits')::int v",[actor]),1000-amount);
 }
 console.log('PASS intercepted full and partial refund with concurrent spend');
 console.log('PASS report quota x20, rollback, replay and earmark');
}finally{await pool.end();await db.close();}
