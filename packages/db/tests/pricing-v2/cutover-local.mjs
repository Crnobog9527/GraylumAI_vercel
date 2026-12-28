/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { randomBytes, randomUUID } from 'node:crypto';
import { localDb, read } from '../runtime-view-perf/local-db.mjs';
import { addUtcMonths } from '../utc-months.mjs';
import { PRICES_V2 } from '../../../../scripts/pay-stripe-mp/catalog-core.mjs';
import { stripeMapping, waffoMapping } from '../../../../scripts/pay-stripe-mp/v2-mapping.mjs';

const db = await localDb();
const c = db.client;
const { Client } = createRequire(import.meta.url)('pg');
async function twice(script) {
  const peer = new Client({ host: c.host, port: c.port, user: 'postgres', database: c.database });
  await peer.connect();
  try { await Promise.all([c.query(script), peer.query(script)]); }
  finally { await peer.end(); }
}
const run = async (sql, params) => (await c.query(sql, params)).rows[0];
const enable = read('scripts/pay-stripe-mp/enable-v2.sql');
const restore = read('scripts/pay-stripe-mp/restore-v1.sql');
const stripe = stripeMapping({ version: 2, problems: [], products: [],
  prices: PRICES_V2.map((want, i) => ({ want, found: { id: 'price_' + i } })) }, 'acct_local');
const waffo = waffoMapping('wallet', Object.fromEntries(PRICES_V2.map((p, i) => [p.lookupKey, 'PROD_' + i])));
const setting = (key, value) => run('insert into system_settings(key,value) values($1,$2) on conflict(key) do update set value=excluded.value',
  [key, JSON.stringify(value)]);
// Version timestamps advance on every UPDATE (0170); compare all business fields, including inactive rows.
const config = () => run(`select
 (select jsonb_agg(to_jsonb(p)-'updated_at' order by id) from membership_plans p) plans,
 (select jsonb_agg(to_jsonb(p)-'updated_at' order by id) from credit_packages p) packs,
 (select jsonb_agg(r order by id) from payment_provider_refs r where object_type='price') refs,
 (select jsonb_object_agg(key,value) from system_settings where key in ('pricing_v2_restore','pricing_v2_enabled',
  'billing_token_price_multiplier','billing_credits_per_usd','fusion_settings')) settings`);
async function rejected(script, error) {
  const before = await config();
  await assert.rejects(c.query(script), error);
  await c.query('rollback');
  assert.deepEqual(await config(), before);
}
try {
  for (const [tier, monthly, yearly, credits] of [['free',0,0,0], ['pro',2900,27900,3480], ['gold',6900,62100,8970]]) {
    await run(`insert into membership_plans(level,name,monthly_price,yearly_price,monthly_credits,yearly_credits,
      allow_fusion_review,allow_fusion_compare,library_storage_bytes)
      values($1::text,$1,$2,$3,$4,$4*12,false,false,50000000) on conflict(level) do update set monthly_price=$2,
      yearly_price=$3,monthly_credits=$4,yearly_credits=$4*12`,[tier,monthly,yearly,credits]);
  }
  const { id } = await run("select id from membership_plans where level='pro'");
  await c.query(`insert into credit_packages(name,price,credits_amount,active) values('old',990,990,'true'),('hidden',100,100,'false');
    insert into payment_provider_refs(channel,merchant_namespace,mode,object_type,external_id,membership_plan_id,billing_cycle,is_current)
    select ch,m,'test','price','old',id,'monthly',true from membership_plans cross join
      (values ('stripe','acct_local'),('waffo','wallet')) v(ch,m) where level='pro'`);
  await setting('billing_token_price_multiplier', 6);
  await setting('fusion_settings', { review: { fixedPriceCredits: 1500 }, extra: true });
  const version = ((await run("select value from system_settings where key='payment_method_routes'"))?.value.version ?? 0) + 1;
  await setting('payment_method_routes', { version, newPurchaseChannel:'stripe', card:{enabled:true}, card_cn:{enabled:true},
    wechat_pay:{enabled:false,annualVerified:false}, alipay:{enabled:true,annualVerified:true} });
  async function buy(amount) {
    const actor = randomUUID();
    await run('insert into profiles(id,credits) values($1,0)',[actor]);
    const order = await run(`select o.* from pay_waffo_purchase_v2($1,'membership_plan',$2,'monthly','card','standard',
      'acct_local','test',$3,'terms-v1',$4,null,null,false) o`,
    [actor,id,version,JSON.stringify([{kind:'email',key_version:'v1',digest:randomBytes(32).toString('hex')}])]);
    assert.equal(order.amount_total, amount);
    assert.equal(order.purchase_snapshot.pricingVersion ?? 1, amount === 19900 ? 2 : 1);
    return order;
  }
  await buy(2900);
  await c.query(stripe);
  await c.query(stripe);
  await rejected(enable, /FREE_REPORT_LIMIT_REQUIRED/);
  await setting('free_report_daily_limit', 0);
  await rejected(enable, /FREE_REPORT_LIMIT_REQUIRED/);
  await setting('free_report_daily_limit', 1);
  await rejected(enable, /V2_MAPPING_REQUIRED/);
  await c.query(waffo);
  await c.query(waffo);
  await c.query("update payment_provider_refs set is_current=true where external_id='PROD_13'");
  await rejected(enable, /V2_MAPPING_REQUIRED/);
  await c.query(waffo);
  await setting('runtime_environment','production');
  await rejected(enable, /TEST_ONLY/);
  await setting('runtime_environment','test');
  const waffoReady = () => run(`select count(*)::int n from payment_provider_refs where channel='waffo'
    and is_current and price_usage='subscription' and membership_plan_id=$1 and billing_cycle='monthly'`,[id]);
  assert.equal((await waffoReady()).n,1);
  await buy(2900);
  const before = await config();
  await rejected(enable.replace('COMMIT;', "select 1/0; COMMIT;"), /division by zero/);
  await twice(enable);
  const active = await config();
  await c.query(enable);
  assert.deepEqual(await config(), active);
  assert.equal(active.refs.filter(r => r.is_current && r.pricing_version === 2).length,28);
  assert.equal(active.settings.billing_token_price_multiplier,5);
  assert.equal(active.settings.fusion_settings.review.fixedPriceCredits,3000);
  assert.equal(active.packs.filter(p => p.active === 'true').length,3);
  const o = await buy(19900);
  const expiry = new Date(Date.now()+1800000), checkout='cs_'+o.id;
  await run("select pay_waffo_claim_checkout($1,$2,'acct_local',$3,$4)",[o.user_id,o.id,
    {orderId:o.id,userId:o.user_id,method:'card',merchant:'acct_local',mode:'test',providerRequest:{fixture:true}},expiry]);
  await run("select pay_waffo_bind_checkout($1,$2,'acct_local',$3,$4)",[o.user_id,o.id,checkout,expiry]);
  const start = new Date(Math.floor(Date.now()/1000)*1000-60000);
  const paid = await run(`select pay_waffo_fulfill_payment($1,'acct_local',$2,$3,19900,'usd',$4,$5,$4,$6) v`,
    [o.id,checkout,'payment_'+o.id,start,'sub_'+o.id,addUtcMonths(start,1)]);
  assert.equal(paid.v.state,'fulfilled');
  const history = () => run(`select to_jsonb(o) as paid,(select sum(available)::int from avatar_balance(o.user_id)) seconds
    from payment_orders o where id=$1`,[o.id]);
  const saved = await history();
  assert.equal(saved.seconds,600);
  await rejected(restore.replace('COMMIT;', "select 1/0; COMMIT;"), /division by zero/);
  const edited = { review: { fixedPriceCredits: 3000, reviewerModelIds: ['new'], budget: 7 }, compare: ['new'] };
  await setting('fusion_settings', edited);
  before.settings.fusion_settings = { ...edited, review: { ...edited.review, fixedPriceCredits: 1500 } };
  await setting('pricing_v2_enabled',false);
  await twice(restore);
  await c.query(restore);
  assert.deepEqual(await config(),before);
  assert.deepEqual(await history(),saved);
  assert.equal((await waffoReady()).n,1);
  await buy(2900);
  // A missing legacy price stays absent, without reverting other edits.
  await setting('fusion_settings', { review: {} });
  await c.query(enable);
  await setting('fusion_settings', edited);
  await c.query(restore);
  assert.deepEqual((await config()).settings.fusion_settings, {
    review: { reviewerModelIds: ['new'], budget: 7 }, compare: ['new'],
  });
  console.log('PASS simulated v1/v2/v1 checkout, rollback, repeat, retained payment and 600 seconds');
} finally { await db.close(); }
