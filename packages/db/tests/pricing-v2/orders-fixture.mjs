/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
import assert from 'node:assert/strict';
import {randomUUID,randomBytes} from 'node:crypto';
import {addUtcMonths} from '../utc-months.mjs';

export async function testOrders(c) {
 const run=async (sql,args=[]) => (await c.query(sql,args)).rows[0];
 const ids={};
 for (const level of ['free','pro','gold']) {
   await run('insert into membership_plans(level,name,allow_fusion_review,allow_fusion_compare,library_storage_bytes) select $1::text,$1,false,false,50000000 where not exists(select from membership_plans where level=$1)',[level]);
   ids[level]=(await run('select id from membership_plans where level=$1',[level])).id;
 }
 async function setting(name,value){
   await run('insert into system_settings(key,value) values ($1,$2) on conflict(key) do update set value=excluded.value',[name,JSON.stringify(value)]);
 }
 await setting('fusion_settings',{review:{fixedPriceCredits:1500}});
 await run('select prepare_pricing_catalog()');
 await run('select prepare_pricing_catalog()');
 await setting('pricing_v2_enabled',true);
 const routes=(await run("select value from system_settings where key='payment_method_routes'"))?.value;
 let version=routes?.version??0;
 async function route(channel) {
   const value={version:++version,newPurchaseChannel:channel,card:{enabled:true},card_cn:{enabled:true},
     wechat_pay:{enabled:false,annualVerified:false},alipay:{enabled:true,annualVerified:true}};
   if(version===1) await setting('payment_method_routes',value);
   else await run("update system_settings set value=$1 where key='payment_method_routes'",[value]);
 }
 await route('stripe');
 // Simulate an unavailable duration RPC, then restore it for the full payment matrix.
 {
   const buyer=randomUUID();
   await run('savepoint duration_ready');
   await run('insert into profiles(id,credits) values($1,0)',[buyer]);
   await run('alter function public.avatar_hold(uuid,uuid,text,integer,integer) rename to unavailable_avatar_hold');
   await run('savepoint no_ledger');
   await assert.rejects(checkout('stripe',buyer,ids.pro,'monthly',19900),/PAY_WAFFO_CATALOG_NOT_READY/);
   await run('rollback to no_ledger');
   assert.equal((await run('select count(*)::int n from payment_orders where user_id=$1',[buyer])).n,0);
   await c.query('ROLLBACK TO duration_ready; RELEASE duration_ready');
 }
 async function checkout(channel,user,id,cycle,amount,tier='legacy',prior=null,fresh=false){
   const pack=cycle==='one_time',method=channel==='waffo'&&pack?'alipay':'card';
   const kind=pack?'credit_package':'membership_plan';
   await run(`insert into payment_provider_refs(channel,merchant_namespace,mode,object_type,external_id,
     ${kind}_id,billing_cycle,is_current,offer_kind,price_usage,package_tier,pricing_version)
     values ($1,'fixture','test','price',$2,$3,$4,true,'standard',$5,$6,2)`,
    [channel,'price_'+randomUUID(),id,cycle,pack?'package':'subscription',tier]);
   if(!pack) await run(`insert into payment_provider_refs(channel,merchant_namespace,mode,object_type,external_id,
       membership_plan_id,billing_cycle,is_current,offer_kind,price_usage)
     values ($1,'fixture','test','price',$2,$3,$4,true,'standard','subscription')`,[channel,'price_'+randomUUID(),id,cycle]);
   const args=[user,kind,id,cycle,method,'standard',version,
    JSON.stringify([{kind:'email',key_version:'test-v1',digest:randomBytes(32).toString('hex')}]),channel==='waffo',prior?'upgrade':null,prior];
   const buy=()=>run("select o.* from pay_waffo_purchase_v2($1,$2,$3,$4,$5,$6,'fixture','test',$7,'terms-v1',$8,$10,$11,$9) o",args);
   const o=await buy();
   assert.equal((await run('select pricing_version n from payment_provider_refs where id=$1',[o.price_ref_id])).n,2);
   assert.equal(o.amount_total,amount);
   assert.equal(o.purchase_snapshot.pricingVersion,2);
   assert.equal((await buy()).id,o.id);
   const expiry=new Date(Date.now()+1800000),checkout='cs_'+o.id;
   await run('SELECT pay_waffo_claim_checkout($1,$2,$3,$4,$5)',[user,o.id,'fixture',
      {orderId:o.id,userId:user,method,merchant:'fixture',mode:'test',providerRequest:{fixture:true},
        ...(channel==='waffo'&&pack?{purchaseMode:'payment'}:{})},expiry]);
   await run('SELECT pay_waffo_bind_checkout($1,$2,$3,$4,$5)',[user,o.id,'fixture',checkout,expiry]);
   const annual=cycle==='yearly';
   const start=new Date(Math.floor(Date.now()/1000)*1000-(annual&&!fresh?35*86400000:60000));
   if(annual) await run("update payment_orders set created_at=$2 where id=$1",[o.id,new Date(start.getTime()-60000)]);
   const fulfill=()=>channel==='waffo' && pack ? run(
    "select pay_failover_fulfill($1,'fixture',$2,$3,'alipay',$4,'usd',$5,null,null) v",
    [o.id,checkout,'payment_'+o.id,amount,start]) : run('select pay_waffo_fulfill_payment($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) v',
    [o.id,'fixture',checkout,'payment_'+o.id,amount,'usd',start,pack?null:'sub_'+o.id,pack?null:start,
      pack?null:addUtcMonths(start,cycle==='yearly'?12:1)]);
   assert.equal((await fulfill()).v.state,'fulfilled');
   assert.equal((await fulfill()).v.duplicate,true);
   return o;
 }
 // Keep each matrix row inside its own savepoint so existing price references are untouched.
 for(const tier of ['pro','gold']) for(const cycle of ['monthly','yearly']){
   await c.query('SAVEPOINT card_case');
   const actor=randomUUID(),user=randomUUID(),seconds=tier==='pro'?600:1800;
   const amount=(tier==='pro'?19900:59900)*(cycle==='yearly'?10:1);
   await run("insert into profiles(id,role) values($1,'admin')",[actor]);
   await run('insert into profiles(id,credits) values($1,0)',[user]);
   const {id}=await checkout('stripe',user,ids[tier],cycle,amount,'legacy',null,true);
   const invoice='payment_'+id;
   await run("select pay_stripe_mp_record_tax($1,'fixture',$2,0)",[id,invoice]);
   const order=await run('select * from payment_orders where id=$1',[id]);
   const ticket=await run("insert into tickets(user_id,title,category) values($1,'refund','billing') returning id,created_at::text",[user]);
   const terms={kind:'monthly_first_purchase',orderId:id,userId:user,ticketId:ticket.id,subscriptionId:order.subscription_id,
     providerSubscriptionId:'sub_'+id,paymentIntentId:'pi_'+id,chargeId:'ch_'+id,invoiceId:invoice,merchant:'fixture',
     mode:'test',currency:'usd',plan:tier,paidAt:order.qualified_paid_at.toISOString(),submittedAt:ticket.created_at,
     periodEnd:order.entitlement_end.toISOString(),originalCancelAtPeriodEnd:false,paidMinor:amount,basisMinor:amount,
     feeMinor:0,taxMinor:0,netMinor:amount,credits:tier==='pro'?10000:30000,feePermitted:'not_permitted',
     feeEvidence:'legal:location-unknown:2026-10',evidenceRefs:['a','b','c','d'],snapshot:order.purchase_snapshot};
   const approve=async()=>{
     const args=[actor,id,terms,'a'.repeat(64)];
     const {q}=await run('select pay_common_monthly_refund_approve($1,$2,$3,$4) q',args);
     return (await run('select pay_common_monthly_refund_approve($1,$2,$3,$4,$5) i',[...args,q.localVersion])).i;
   };
   const claim=i=>run('select pay_common_monthly_refund_claim($1,$2,$3,$4) i',[actor,id,i.id,terms]);
   const block=async action=>{
     await c.query('SAVEPOINT rejected');
     await assert.rejects(action,/PAY_REFUND_GRANT_UNRESOLVED/);
     await c.query('ROLLBACK TO rejected; RELEASE rejected');
   };
   const hold=intent=>run("select avatar_hold($1,$2,'turbo',$3,$3)",[user,intent,seconds]);
   const change=(intent,action,n=null)=>run("select avatar_transition($1,$2,$3,$4,$5)",[user,intent,action,n,randomUUID()]);
   await c.query('SAVEPOINT unused');
   assert.equal((await claim(await approve())).i.hold,'held');
   await assert.rejects(hold(randomUUID()),/AVATAR_INSUFFICIENT/);
   await c.query('ROLLBACK TO unused');
   const job=randomUUID();
   await hold(job);
   await block(approve);
   await change(job,'send');
   await change(job,'success',seconds);
   await block(approve);
   await c.query('ROLLBACK TO unused');
   const approval=await approve();
   await hold(job);
   await block(()=>claim(approval));
   await change(job,'failure');
   assert.equal((await claim(approval)).i.hold,'held');
   await c.query('ROLLBACK TO card_case; RELEASE card_case');
 }
 console.log('PASS Stripe Pro/Gold monthly and annual unused, reserved, spent, post-approval hold and released');
 for(const channel of ['stripe','waffo']){
   if(channel==='waffo'){
     await run("select set_config('graylum.pay_failover_actor',$1,true)",[randomUUID()]);
     await route(channel);
   }
   for(const tier of ['pro','gold']){
     const user=randomUUID(),gold=tier==='gold';
     await run('insert into profiles(id,credits) values($1,0)',[user]);
     const membership=await checkout(channel,user,ids[tier],gold?'yearly':'monthly',gold?599000:19900);
     const balance=()=>run('select credits,(select sum(available)::int from avatar_balance($1)) seconds from profiles where id=$1',[user]);
     const credits=gold?60000:10000,seconds=gold?1800:600;
     assert.deepEqual(await balance(),{credits,seconds});
     if(gold){
       assert.equal((await run('select count(*)::int n from avatar_lots where order_id=$1',[membership.id])).n,2);
       assert.equal((await run('select pay_waffo_grant_period($1,2) n',[membership.id])).n,0);
     }
     const pack=async price=>(await run('select id from credit_packages where price=$1 and pricing_version=2',[price])).id;
     await checkout(channel,user,await pack(2900),'one_time',gold?2610:2900,tier);
     const addon=await checkout(channel,user,await pack(6900),'one_time',6900,tier);
     assert.deepEqual(await balance(),{credits:credits+2900,seconds:seconds+600});
     if(channel==='stripe'){
       const actor=randomUUID(),id=addon.id;
       await run("insert into profiles(id,role) values($1,'admin')",[actor]);
       const payment='payment_'+id;
       await run("select pay_stripe_mp_record_tax($1,'fixture',$2,0)",[id,payment]);
       const ticket=(await run("insert into tickets(user_id,title,category) values($1,'refund','billing') returning id",[user])).id;
       const paid=await run('select qualified_paid_at from payment_orders where id=$1',[id]);
       const cash={orderId:id,merchant:'fixture',mode:'test',currency:'usd',paymentIntentId:payment,chargeId:'ch_'+id,
          paidMinor:6900,taxMinor:0,paidAt:paid.qualified_paid_at.toISOString(),refundedMinor:0,refundCount:0,disputed:false};
       const args=[actor,id,ticket,cash];
       const {q}=await run("select pay_common_package_refund_quote($1,$2,$3,$4,'not_permitted','fixture') q",args);
       const {intent}=await run("select pay_common_package_refund_decide($1,$2,$3,$4,'not_permitted','fixture',$5,'approve') intent",
          [...args,q.versionHash]);
       await run('select pay_common_package_refund_claim($1,$2,$3,$4)',[actor,id,intent.id,cash]);
       assert.deepEqual(await balance(),{credits:credits+2900,seconds});
       const result={id:'re_'+id,intentId:intent.id,orderId:id,paymentIntentId:payment,chargeId:cash.chargeId,currency:'usd',
          amount:6900,mode:'test',merchant:'fixture',status:gold?'succeeded':'failed'};
       // Both refund.updated and charge.refunded can report this same result.
       for (let delivery=0;delivery<2;delivery++) {
         await run('select pay_common_package_refund_result($1,$2,$3)',[id,intent.id,result]);
       }
       assert.deepEqual(await balance(),{credits:credits+2900,seconds:seconds+(gold?0:600)});
     }
     if(!gold && channel==='stripe'){
       const {sub}=await run('select subscription_id sub from payment_orders where id=$1',[membership.id]);
       await run("select pay_stripe_mp_observe_subscription($1,'fixture')",[sub]);
       const upgrade=await checkout(channel,user,ids.gold,'monthly',59900,'legacy',sub);
       assert.equal(upgrade.source_order_id,membership.id);
       assert.equal((await run('select issued from avatar_lots where order_id=$1',[upgrade.id])).issued,1800);
     }
   }
 }
 return 'PASS simulated test-mode card and wallet, annual second period, upgrade, grants and refund outcomes';
}
