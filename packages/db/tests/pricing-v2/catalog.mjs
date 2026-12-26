/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
import assert from 'node:assert/strict';
import {createRequire} from 'node:module';

export async function testCatalog(c) {
  const {Client} = createRequire(import.meta.url)('pg');
  const peer = new Client({host:c.host, port:c.port, user:'postgres', database:c.database});
  const one = async (sql, params) => (await c.query(sql,params)).rows[0];
  await c.query(`insert into membership_plans(level,name,monthly_price,yearly_price,allow_fusion_review,allow_fusion_compare,library_storage_bytes)
    values('pro','Catalog',19900,199000,false,false,50000000)
    on conflict(level) do update set monthly_price=19900,yearly_price=199000,pricing_version=1`);
  const {id} = await one("select id from membership_plans where level='pro'");
  const save = (name, client=c, values={}) => client.query(
    "select pay_common_save_catalog('membership_plan',$1,$2,$3,'acct_catalog','test','pro')",
    [id, values, {monthly:name && {external_id:name,billing_cycle:'monthly',unit_amount:19900,currency:'usd',mode:'test'}}]);
  const current = async () => (await c.query(`select pricing_version,external_id from payment_provider_refs
    where membership_plan_id=$1 and merchant_namespace='acct_catalog' and is_current order by pricing_version`,[id])).rows
    .map(r=>[r.pricing_version,r.external_id]);
  await c.query(`insert into payment_provider_refs(channel,merchant_namespace,mode,object_type,external_id,
    membership_plan_id,billing_cycle,is_current,pricing_version) values
    ('stripe','acct_catalog','test','price','price_v2',$1,'monthly',true,2)`,[id]);
  await c.query('set role service_role');
  await save('price_v1');
  assert.deepEqual(await current(),[[1,'price_v1'],[2,'price_v2']]);
  await c.query('reset role');
  await c.query('update membership_plans set pricing_version=2 where id=$1',[id]);
  await c.query('set role service_role');
  await save('price_new');
  await save('price_new');
  assert.deepEqual(await current(),[[1,'price_v1'],[2,'price_new']]);
  await assert.rejects(save('price_v1',c,{name:'must roll back'}),/PAY_COMMON_PRICE_MAPPING_CONFLICT/);
  assert.notEqual((await one('select name from membership_plans where id=$1',[id])).name,'must roll back');
  assert.deepEqual(await current(),[[1,'price_v1'],[2,'price_new']]);
  await save(null);
  assert.deepEqual(await current(),[[1,'price_v1']]);
  await save('price_v2');
  await peer.connect();
  try {
    await peer.query('set role service_role');
    await Promise.all([save('price_left'),save('price_right',peer)]);
    const rows=await current();
    assert.equal(rows.length,2);
    assert.deepEqual(rows[0],[1,'price_v1']);
    assert.equal(rows[1][0],2);
    assert.match(rows[1][1],/^price_(left|right)$/);
    assert.equal((await one("select count(*)::int n from payment_provider_refs where membership_plan_id=$1 and merchant_namespace='acct_catalog'",[id])).n,5);
  } finally { await peer.end(); await c.query('reset role'); }
}
