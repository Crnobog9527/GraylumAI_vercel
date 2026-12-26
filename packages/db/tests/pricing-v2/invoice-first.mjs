/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';

// Pending order fixture, followed by the real Stripe invoice grant entry point, with no checkout notification.
export async function invoiceFirst(c) {
 const one=async(sql,args)=>(await c.query(sql,args)).rows[0];
 const user=randomUUID(),invoice='in_'+user;
 await c.query("insert into profiles(id,credits) values($1,0)",[user]);
 const plan=(await one(`insert into membership_plans(level,name,allow_fusion_review,allow_fusion_compare,library_storage_bytes)
  values('pro','pro',false,false,50000000) on conflict(level) do update set level=excluded.level returning id`)).id;
 const ref=(await one(`insert into payment_provider_refs(channel,merchant_namespace,mode,object_type,external_id,
  membership_plan_id,billing_cycle,is_current) values('stripe','fixture','test','price',$1,$2,'monthly',true) returning id`,
 ['price_'+user,plan])).id;
 // Before the catalog migration a versioned snapshot is deliberately invalid. Exercise both generations.
 const {v2}=await one("select to_regprocedure('public.prepare_pricing_catalog()') is not null v2");
 const snapshot={version:1,item_updated_at:'2026-12-01T00:00:00Z',tax_behavior:'unspecified',item_type:'membership_plan',item_id:plan,billing_cycle:'monthly',currency:'usd',unit:'major',
  price:'199.00',discount:'0.00',credits:10000,bonus_credits:0,...(v2?{pricingVersion:2,avatarSeconds:600}:{})};
 const {id}=await one(`insert into payment_orders(user_id,item_type,item_id,billing_cycle,amount_total,currency,mode,
  status,payment_status,payment_channel,merchant_namespace,payment_mode,purchase_request_id,purchase_payload_hash,
  purchase_snapshot,price_ref_id,purchase_action,purchase_membership_level)
  values($1,'membership_plan',$2,'monthly',19900,'usd','subscription','pending','unpaid','stripe','fixture','test',
  gen_random_uuid(),$3,$4,$5,'checkout','pro') returning id`,[user,plan,'d'.repeat(64),snapshot,ref]);
 const lots=()=>one('select count(*)::int n,sum(issued)::int seconds from avatar_lots where order_id=$1',[id]);
 assert.equal((await lots()).n,0);
 const grant=()=>one(`select * from atomic_grant_subscription_invoice_credits(
  p_user_id=>$1::uuid,p_membership_plan_id=>$2,p_stripe_subscription_id=>$3,p_stripe_invoice_id=>$4,
  p_source_order_id=>$5,p_amount_total=>19900,p_grant_period_key=>$6,p_period_start=>'2026-12-01',p_period_end=>'2027-01-01',
  p_credits_granted=>10000,p_billing_cycle=>'monthly',p_membership_level=>'pro',p_idempotency_key=>'first-invoice',
  p_metadata=>jsonb_build_object('stripeSubscriptionStatus','active','stripeSubscriptionUserId',$1::text))`,
 [user,plan,'sub_'+user,invoice,id,'invoice:'+invoice]);
 assert.equal((await grant()).granted,true);
 assert.equal((await one('select payment_status from payment_orders where id=$1',[id])).payment_status,'paid');
 assert.equal((await grant()).is_idempotent,true);
 assert.deepEqual(await lots(),v2?{n:1,seconds:600}:{n:0,seconds:null});
 console.log('PASS Stripe invoice first and replay',v2?'v2':'legacy');
}
