-- Test database only. Prepare both inactive catalogs first. Run with ON_ERROR_STOP.
BEGIN;
SET LOCAL lock_timeout='5s';
SET LOCAL search_path=public,pg_temp;
-- Exclusive counterpart of the checkout admission lock. Snapshot and flag share one transaction.
SELECT pg_advisory_xact_lock(7063,2);
LOCK TABLE membership_plans,credit_packages,payment_provider_refs,system_settings IN SHARE ROW EXCLUSIVE MODE;
DO $$
DECLARE
  provider text;
  merchant text;
  snapshot jsonb;
BEGIN
  IF EXISTS(SELECT FROM system_settings WHERE key='runtime_environment' AND value='"production"'::jsonb)
    OR EXISTS(SELECT FROM payment_provider_refs WHERE mode='live') OR EXISTS(SELECT FROM payment_orders WHERE payment_mode='live')
    THEN RAISE EXCEPTION 'TEST_ONLY'; END IF;
  IF free_report_cap()<=0 THEN RAISE EXCEPTION 'FREE_REPORT_LIMIT_REQUIRED'; END IF;
  IF to_regprocedure('public.avatar_hold(uuid,uuid,text,integer,integer)') IS NULL
    THEN RAISE EXCEPTION 'AVATAR_LEDGER_REQUIRED'; END IF;
  IF (SELECT count(*) FROM credit_packages WHERE pricing_version=2)<>3
    OR (SELECT count(DISTINCT price) FROM credit_packages WHERE pricing_version=2 AND coalesce(bonus_credits,0)=0
      AND (price,credits_amount) IN ((2900,2900),(9900,9900),(6900,0)))<>3
    THEN RAISE EXCEPTION 'V2_PACKS_REQUIRED'; END IF;
  FOREACH provider IN ARRAY ARRAY['stripe','waffo'] LOOP
    SELECT CASE WHEN count(DISTINCT merchant_namespace)=1 THEN min(merchant_namespace) END INTO merchant
     FROM payment_provider_refs WHERE channel=provider AND mode='test' AND object_type='price' AND is_current AND pricing_version=1;
    IF merchant IS NULL THEN RAISE EXCEPTION 'TEST_MERCHANT_REQUIRED %',provider; END IF;
    IF (SELECT count(*) FROM payment_provider_refs WHERE channel=provider AND mode='test'
        AND object_type='price' AND pricing_version=2)<>14 OR EXISTS(
      WITH required(plan,pack,cycle,usage,tier) AS (
        SELECT p.id,null::uuid,c,u,'legacy' FROM membership_plans p
          CROSS JOIN unnest(ARRAY['monthly','yearly']) c CROSS JOIN unnest(ARRAY['subscription','one_time']) u
          WHERE p.level IN ('pro','gold') AND p.is_active='true'
        UNION ALL
        SELECT null::uuid,p.id,'one_time','package',t FROM credit_packages p
          CROSS JOIN unnest(ARRAY['pro','gold']) t WHERE p.pricing_version=2
      ), actual AS (
        SELECT membership_plan_id,credit_package_id,billing_cycle,price_usage,package_tier
          FROM payment_provider_refs WHERE channel=provider AND merchant_namespace=merchant AND mode='test'
          AND object_type='price' AND offer_kind='standard' AND pricing_version=2
          AND is_current=(provider='stripe' OR pricing_v2_active())
          AND external_id ~ (CASE WHEN provider='stripe' THEN '^price_[A-Za-z0-9]+$' ELSE '^PROD_[A-Za-z0-9]+$' END)
      )
      SELECT * FROM required WHERE (SELECT count(*) FROM required)<>14 OR (SELECT count(*) FROM actual)<>14
      UNION ALL (TABLE required EXCEPT TABLE actual)
    ) THEN RAISE EXCEPTION 'V2_MAPPING_REQUIRED %',provider; END IF;
  END LOOP;
  SELECT value INTO snapshot FROM system_settings WHERE key='pricing_v2_restore';
  IF pricing_v2_active() THEN
    IF snapshot IS NULL THEN RAISE EXCEPTION 'NO_RESTORE_POINT'; END IF;
    RETURN;
  END IF;
  IF (SELECT count(*) FROM membership_plans WHERE is_active='true' AND pricing_version=1
      AND (level,monthly_price,yearly_price,monthly_credits,yearly_credits) IN
        (('pro',2900,27900,3480,41760),('gold',6900,62100,8970,107640)))<>2
    THEN RAISE EXCEPTION 'LEGACY_PLANS_REQUIRED'; END IF;
  IF snapshot IS NOT NULL OR EXISTS(SELECT FROM membership_plans WHERE pricing_version=2)
    OR EXISTS(SELECT FROM credit_packages WHERE pricing_version=2 AND active='true')
    THEN RAISE EXCEPTION 'NOT_LEGACY_CATALOG'; END IF;

  -- Only catalog data. No order, customer or merchant identifiers in the settings backup.
  INSERT INTO system_settings(key,value) SELECT 'pricing_v2_restore',jsonb_build_object(
    'plans',(SELECT jsonb_agg(to_jsonb(p)) FROM membership_plans p WHERE level IN ('free','pro','gold')),
    'packs',(SELECT jsonb_object_agg(id,active) FROM credit_packages),
    'settings',(SELECT jsonb_object_agg(key,value) FROM system_settings WHERE key IN
      ('fusion_settings','billing_token_price_multiplier','billing_credits_per_usd','pricing_v2_enabled')));
  -- The v1 Waffo readiness reader counts current refs across versions. Expose v2 only inside this transaction.
  UPDATE payment_provider_refs SET is_current=true
    WHERE channel='waffo' AND mode='test' AND pricing_version=2 AND object_type='price' AND offer_kind='standard'
      AND merchant_namespace IN (SELECT merchant_namespace FROM payment_provider_refs
        WHERE channel='waffo' AND mode='test' AND object_type='price' AND is_current AND pricing_version=1);
  PERFORM prepare_pricing_catalog();
  UPDATE credit_packages SET active='true' WHERE pricing_version=2;
  INSERT INTO system_settings(key,value) VALUES ('pricing_v2_enabled','true')
    ON CONFLICT(key) DO UPDATE SET value=excluded.value;
END $$;
COMMIT;
