-- One transaction, including the case where the flag alone was manually turned off.
BEGIN;
SET LOCAL lock_timeout='5s';
SET LOCAL search_path=public,pg_temp;
SELECT pg_advisory_xact_lock(7063,2);
LOCK TABLE membership_plans,credit_packages,payment_provider_refs,system_settings IN SHARE ROW EXCLUSIVE MODE;
DO $$
DECLARE
  snapshot jsonb;
  saved jsonb;
  setting text;
  n integer;
BEGIN
  IF EXISTS(SELECT FROM system_settings WHERE key='runtime_environment' AND value='"production"'::jsonb)
    OR EXISTS(SELECT FROM payment_provider_refs WHERE mode='live') OR EXISTS(SELECT FROM payment_orders WHERE payment_mode='live')
    THEN RAISE EXCEPTION 'TEST_ONLY'; END IF;
  SELECT value INTO snapshot FROM system_settings WHERE key='pricing_v2_restore';
  IF NOT FOUND THEN
    IF pricing_v2_active() OR EXISTS(SELECT FROM membership_plans WHERE pricing_version=2)
      OR EXISTS(SELECT FROM credit_packages WHERE pricing_version=2 AND active='true')
      THEN RAISE EXCEPTION 'NO_RESTORE_POINT'; END IF;
    RETURN;
  END IF;
  saved:=snapshot->'settings';
  IF (jsonb_array_length(snapshot->'plans')>=2 AND jsonb_typeof(snapshot->'packs')='object'
      AND saved ? 'fusion_settings') IS NOT TRUE THEN RAISE EXCEPTION 'BAD_RESTORE_POINT'; END IF;
  UPDATE membership_plans p SET
    (pricing_version,monthly_price,yearly_price,monthly_credits,yearly_credits,monthly_bonus_credits,package_discount,
     allow_fusion_review,allow_fusion_compare,allow_publish,own_data_window_days,allow_benchmark_monitor,
     allow_weekly_auto_review,features)=
    (v.pricing_version,v.monthly_price,v.yearly_price,v.monthly_credits,v.yearly_credits,v.monthly_bonus_credits,v.package_discount,
     v.allow_fusion_review,v.allow_fusion_compare,v.allow_publish,v.own_data_window_days,v.allow_benchmark_monitor,
     v.allow_weekly_auto_review,v.features)
    FROM jsonb_populate_recordset(null::membership_plans,snapshot->'plans') v WHERE p.id=v.id;
  GET DIAGNOSTICS n=ROW_COUNT;
  IF n<>jsonb_array_length(snapshot->'plans') THEN RAISE EXCEPTION 'PLAN_CHANGED'; END IF;
  UPDATE payment_provider_refs SET is_current=false
    WHERE channel='waffo' AND mode='test' AND pricing_version=2 AND object_type='price' AND is_current;
  UPDATE credit_packages SET active=(snapshot->'packs'->>id::text) WHERE (snapshot->'packs') ? id::text;
  GET DIAGNOSTICS n=ROW_COUNT;
  IF n<>(SELECT count(*) FROM jsonb_object_keys(snapshot->'packs')) THEN RAISE EXCEPTION 'PACK_CHANGED'; END IF;
  -- Only this price belongs to the catalog. Preserve concurrent model and budget changes.
  UPDATE system_settings SET value=CASE WHEN saved #> '{fusion_settings,review,fixedPriceCredits}' IS NULL
    THEN value #- '{review,fixedPriceCredits}'
    ELSE jsonb_set(value,'{review,fixedPriceCredits}',saved #> '{fusion_settings,review,fixedPriceCredits}') END
    WHERE key='fusion_settings' AND jsonb_typeof(value->'review')='object';
  IF NOT FOUND THEN RAISE EXCEPTION 'CATALOG_REVIEW_CONFIG_REQUIRED'; END IF;
  FOREACH setting IN ARRAY ARRAY['billing_token_price_multiplier','billing_credits_per_usd','pricing_v2_enabled'] LOOP
    IF saved ? setting THEN
      INSERT INTO system_settings(key,value) VALUES(setting,saved->setting) ON CONFLICT(key) DO UPDATE SET value=excluded.value;
    ELSE
      DELETE FROM system_settings WHERE key=setting;
    END IF;
  END LOOP;
  DELETE FROM system_settings WHERE key='pricing_v2_restore';
END $$;
COMMIT;
