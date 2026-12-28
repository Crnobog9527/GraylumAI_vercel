/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
import { PRICES_V2, q } from './catalog-core.mjs';

// A test merchant must already have a v1 mapping. Never retarget an external ID or retire a previous mapping.
function mapping(channel, merchant, external) {
  const pattern = channel === 'stripe' ? /^price_[A-Za-z0-9]+$/ : /^PROD_[A-Za-z0-9]+$/;
  if (!/^[A-Za-z0-9_-]{1,64}$/.test(merchant ?? '') || external.length !== 14
    || external.some(id => typeof id !== 'string' || id.length > 160 || !pattern.test(id))
    || new Set(external).size !== 14) throw new Error('Invalid merchant or incomplete/duplicate price IDs');
  const rows = PRICES_V2.map((p, i) => {
    const plan = p.pack ? 'null::uuid' : `(SELECT id FROM membership_plans WHERE level=${q(p.level)} AND is_active='true')`;
    const pack = p.pack ? `(SELECT id FROM credit_packages WHERE pricing_version=2 AND price=${p.pack.price})` : 'null::uuid';
    return `(${q(external[i])},${plan},${pack},${q(p.cycle)},${q(p.usage)},${q(p.tier ?? 'legacy')})`;
  });
  const packs = PRICES_V2.filter(p => p.tier === 'pro').map(({ pack }, i) =>
    `(${q(pack.name)},${pack.price},${pack.credits},${i + 1})`);
  return `BEGIN;
SET LOCAL lock_timeout='5s';
SET LOCAL search_path=public,pg_temp;
SELECT pg_advisory_xact_lock(7063,2);
LOCK TABLE membership_plans,credit_packages,payment_provider_refs IN SHARE ROW EXCLUSIVE MODE;
DO $$ BEGIN
 IF pricing_v2_active() OR EXISTS(SELECT FROM system_settings WHERE key='runtime_environment' AND value='"production"'::jsonb)
    OR EXISTS(SELECT FROM payment_provider_refs WHERE mode='live')
 OR EXISTS(SELECT FROM payment_orders WHERE payment_mode='live')
 OR NOT EXISTS(SELECT FROM payment_provider_refs WHERE channel=${q(channel)} AND mode='test'
   AND merchant_namespace=${q(merchant)} AND object_type='price' AND is_current AND pricing_version=1)
 THEN RAISE EXCEPTION 'NOT_LEGACY_TEST_MERCHANT'; END IF;
END $$;
INSERT INTO credit_packages(name,price,credits_amount,bonus_credits,sort_order,pricing_version,active)
 SELECT name,cents,credits,0,idx,2,'false' FROM (VALUES ${packs.join(',')}) v(name,cents,credits,idx)
 WHERE NOT EXISTS(SELECT FROM credit_packages WHERE pricing_version=2 AND price=v.cents);
DO $$ DECLARE n integer;
BEGIN
 INSERT INTO payment_provider_refs AS r(channel,merchant_namespace,mode,object_type,external_id,membership_plan_id,
   credit_package_id,billing_cycle,price_usage,package_tier,offer_kind,is_current,pricing_version)
 SELECT ${q(channel)},${q(merchant)},'test','price',v.*,'standard',${channel === 'stripe'},2
 FROM (VALUES
   ${rows.join(',\n   ')}
 ) v
 ON CONFLICT ON CONSTRAINT pay_common_ref_identity DO UPDATE SET is_current=excluded.is_current
 WHERE r.pricing_version=2 AND r.offer_kind='standard'
 AND (r.membership_plan_id,r.credit_package_id,r.billing_cycle,r.price_usage,r.package_tier)
 IS NOT DISTINCT FROM (excluded.membership_plan_id,excluded.credit_package_id,excluded.billing_cycle,excluded.price_usage,excluded.package_tier);
 GET DIAGNOSTICS n=ROW_COUNT;
 IF n<>14 THEN RAISE EXCEPTION 'CATALOG_MAPPING_CONFLICT'; END IF;
END $$;
COMMIT;`;
}

export function stripeMapping(state, account) {
  if (state.version !== 2 || state.problems.length || state.products.some(p => !p.found)
    || !/^acct_[a-zA-Z0-9]+$/.test(account)) throw new Error('Incomplete Stripe test catalog');
  const ids = PRICES_V2.map(p => state.prices.find(row => row.want.lookupKey === p.lookupKey)?.found?.id);
  return mapping('stripe', account, ids);
}

// Keys name an exact cycle, usage and tier. No dependence on the order of fields in the operator's JSON file.
export function waffoMapping(merchant, ids) {
  return mapping('waffo', merchant, PRICES_V2.map(p => ids[p.lookupKey]));
}
