/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';

export async function recurringCases({admin,service,second,plan,actor,version}) {
 let user=randomUUID();
 await admin.query('INSERT INTO profiles(id,credits) VALUES($1,0)',[user]);
 const create=async(db,mode='test')=>(await db.query(`SELECT o.* FROM pay_waffo_purchase_v2(
  $1,'membership_plan',$2,'monthly','card','standard','fixture',$3,$4,'terms-v1','[]',NULL,NULL,true) o`,
  [user,plan,mode,version])).rows[0];
 await assert.rejects(()=>create(service,'live'),/METHOD_DENIED/);
 const [order,retry]=await Promise.all([create(service),create(second)]);
 assert.equal(order.id,retry.id);
 assert.equal(order.mode,'subscription');
 assert.equal(order.purchase_snapshot.tax_behavior,'exclusive');
 const price=(await admin.query('SELECT external_id FROM payment_provider_refs WHERE id=$1',[order.price_ref_id])).rows[0].external_id;
 const checkout='checkout_'+order.id,provider='ORD_'+order.id;
 const expiry=new Date(Date.now()+1800000);
 await service.query('SELECT pay_waffo_claim_checkout($1,$2,$3,$4,$5)',[user,order.id,'fixture',
  {orderId:order.id,userId:user,method:'card',merchant:'fixture',mode:'test',providerRequest:{productId:price}},expiry]);
 await service.query('SELECT pay_waffo_bind_checkout($1,$2,$3,$4,$5)',[user,order.id,'fixture',checkout,expiry]);
 await admin.query("UPDATE payment_orders SET created_at='2026-01-31 11:59Z' WHERE id=$1",[order.id]);
 const pay=async(db,period,id,amount=2900,tax=232)=>{
  const start=period===1?'2026-01-31 12:00Z':period===2?'2026-02-28 12:00:03Z':'2026-03-31 12:00Z';
  const end=period===1?'2026-02-28 12:00Z':period===2?'2026-03-31 12:00:03Z':'2026-04-30 12:00Z';
  return (await db.query(`SELECT pay_waffo_apply_charge($1,'fixture',$2,$3,'card',$4,'usd',$5,$5,$6,NULL,$7,$8,$9,$10) v`,
   [order.id,period===1?checkout:null,id,amount,start,end,provider,price,period,tax])).rows[0].v;
 };
 const first=await pay(service,1,'PAY_primary1');
 assert.equal(first.state,'fulfilled');
 await assert.rejects(()=>pay(service,2,'PAY_bad',2901),/RENEW_CONFLICT/);
 const paid=await Promise.all([pay(service,2,'PAY_primary2'),pay(second,2,'PAY_primary2')]);
 assert.equal(paid.filter(r=>r.duplicate===false).length,1);
 await assert.rejects(()=>pay(service,2,'PAY_primary2',2900,100),/TAX_CONFLICT/);
 await assert.rejects(()=>pay(service,2,'PAY_other'),/RENEW_CONFLICT/);
 assert.equal((await admin.query('SELECT credits FROM profiles WHERE id=$1',[user])).rows[0].credits,6960);
 assert.equal((await service.query("SELECT pay_waffo_sync_stop('fixture',$1,'canceling') v",[provider])).rows[0].v,true);
 assert.equal((await pay(service,3,'PAY_primary3')).state,'review');
 assert.equal((await admin.query('SELECT credits FROM profiles WHERE id=$1',[user])).rows[0].credits,6960);
 const dispute=await service.query(`SELECT pay_failover_dispute_observed($1,'fixture','test','PAY_primary2',
  'CHB_primary',2900,'usd',now()) v`,[paid[0].orderId]);
 assert.equal(dispute.rows[0].v.freeze_state,'frozen');
 user=randomUUID();
 await admin.query('INSERT INTO profiles(id,credits) VALUES($1,0)',[user]);
 const fresh=await create(service),ticket=randomUUID();
 const session='checkout_'+fresh.id;
 await service.query('SELECT pay_waffo_claim_checkout($1,$2,$3,$4,$5)',[user,fresh.id,'fixture',
  {orderId:fresh.id,userId:user,method:'card',merchant:'fixture',mode:'test',providerRequest:{productId:price}},expiry]);
 await service.query('SELECT pay_waffo_bind_checkout($1,$2,$3,$4,$5)',[user,fresh.id,'fixture',session,expiry]);
 const now=new Date(Date.now()-1000).toISOString();
 const delivered=await service.query(`SELECT pay_waffo_apply_charge($1,'fixture',$2,'PAY_tax','card',2900,'usd',
  $3,$3,$3::timestamptz+interval '1 month',NULL,'ORD_tax',$4,1,232) v`,[fresh.id,session,now,price]);
 assert.equal(delivered.rows[0].v.state,'fulfilled');
 // Waffo's simulation charges now for the next, still future, calendar period.
 await service.query('BEGIN');
 try {
  const simulate=async(n,id)=>(await service.query(`SELECT pay_waffo_apply_charge($1,'fixture',NULL,$2,'card',2900,'usd',
   $3,$3::timestamptz+make_interval(months=>$4::int-1),$3::timestamptz+make_interval(months=>$4::int),
   NULL,'ORD_tax',$5,$4,232) v`,[fresh.id,id,now,n,price])).rows[0].v;
  const advanced=await simulate(2,'PAY_early');
  assert.equal(advanced.state,'fulfilled');
  assert.equal(advanced.credits,0);
  assert.equal((await simulate(2,'PAY_early')).duplicate,true);
  const sub=(await service.query(`SELECT current_period_start<=now() AS active,
   current_period_end=$1::timestamptz+interval '2 months' AS extended FROM user_subscriptions WHERE id=$2`,
   [now,delivered.rows[0].v.subscriptionId])).rows[0];
  assert.deepEqual(sub,{active:true,extended:true});
  await assert.rejects(()=>simulate(4,'PAY_gap'),/RENEW_CONFLICT/);
 } finally {await service.query('ROLLBACK');}
 await admin.query("INSERT INTO tickets(id,user_id,title,description,category) VALUES($1,$2,'Test','Synthetic','billing')",[ticket,user]);
 const cash={orderId:fresh.id,merchant:'fixture',mode:'test',currency:'usd',paidMinor:2900,taxMinor:232,
  refundedMinor:0,refundCount:0,disputed:false,chargeId:'PAY_tax',paymentIntentId:'PAY_tax',paidAt:now};
 const quote=async facts=>(await service.query('SELECT pay_common_package_refund_quote($1,$2,$3,$4,$5,$6) v',
  [actor,fresh.id,ticket,facts,'confirmed','test-case'])).rows[0].v;
 await assert.rejects(()=>quote({...cash,taxMinor:0}),/CASH_EVIDENCE_INVALID/);
 const offer=await quote(cash);
 assert.equal(offer.netMinor,2900-174+232);
 const approved=(await service.query('SELECT pay_common_package_refund_decide($1,$2,$3,$4,$5,$6,$7,$8) v',
  [actor,fresh.id,ticket,cash,'confirmed','test-case',offer.versionHash,'approve'])).rows[0].v;
 await service.query('SELECT pay_common_package_refund_claim($1,$2,$3,$4)',[actor,fresh.id,approved.id,cash]);
 await service.query("SELECT pay_waffo_sync_stop('fixture','ORD_tax','canceling')");
 const refund={id:'REF_tax',intentId:approved.id,orderId:fresh.id,paymentIntentId:'PAY_tax',chargeId:'PAY_tax',
  currency:'usd',amount:approved.netMinor,mode:'test',merchant:'fixture',status:'succeeded'};
 for(let i=0;i<2;i++)await service.query('SELECT pay_common_package_refund_result($1,$2,$3)',[fresh.id,approved.id,refund]);
 assert.equal((await admin.query('SELECT credits FROM profiles WHERE id=$1',[user])).rows[0].credits,0);
 assert.equal((await admin.query('SELECT status FROM user_subscriptions WHERE id=$1',[delivered.rows[0].v.subscriptionId])).rows[0].status,'canceled');
 return ['waffo-simulated-next-term','waffo-tax-refund-replay','waffo-test-only','waffo-concurrent-checkout','waffo-renewal-tax-replay','waffo-stopped-renewal-review','waffo-subscription-dispute'];
}
