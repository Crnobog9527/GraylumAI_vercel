-- Separate versioned quotes from historical price references. No catalog change on deploy.
-- Existing terms default to v1. Safe to repeat. A failed migration rolls back atomically.
-- Keep new purchases off during recovery and preserve order snapshots and price references.
BEGIN;
SET LOCAL lock_timeout='5s';
ALTER TABLE public.membership_plans ADD COLUMN IF NOT EXISTS pricing_version integer NOT NULL DEFAULT 1 CHECK(pricing_version IN (1,2));
ALTER TABLE public.credit_packages ADD COLUMN IF NOT EXISTS pricing_version integer NOT NULL DEFAULT 1 CHECK(pricing_version IN (1,2));
ALTER TABLE public.payment_provider_refs ADD COLUMN IF NOT EXISTS pricing_version integer NOT NULL DEFAULT 1 CHECK(pricing_version IN (1,2));

-- Standard wallet renewals retain the old plan id and price reference across cutover.
DROP INDEX IF EXISTS public.pay_common_current_plan_price;
CREATE UNIQUE INDEX pay_common_current_plan_price ON public.payment_provider_refs
 (channel,merchant_namespace,mode,membership_plan_id,billing_cycle,offer_kind,price_usage,pricing_version)
 WHERE object_type='price' AND is_current AND membership_plan_id IS NOT NULL;

-- pay_common_snapshot_valid(jsonb)
CREATE OR REPLACE FUNCTION public.pay_common_snapshot_valid(v jsonb)
 RETURNS boolean
 LANGUAGE plpgsql
 IMMUTABLE
 SET search_path TO 'public', 'pg_temp'
AS $function$
BEGIN
  IF v ? 'pricingVersion' THEN
    IF v->'pricingVersion' IS DISTINCT FROM '2'::jsonb OR v->'bonus_credits' IS DISTINCT FROM '0'::jsonb
       OR v->>'currency' IS DISTINCT FROM 'usd' OR v->'price' IS NULL OR v->'discount' IS NULL THEN RETURN false; END IF;
    IF v->>'item_type'='membership_plan' THEN
      IF NOT (coalesce((v->'avatarSeconds',v->'credits') IN (
          ('600'::jsonb, to_jsonb(CASE v->>'billing_cycle' WHEN 'yearly' THEN 120000 ELSE 10000 END)),
          ('1800'::jsonb,to_jsonb(CASE v->>'billing_cycle' WHEN 'yearly' THEN 360000 ELSE 30000 END))),false)) THEN RETURN false; END IF;
    ELSIF v->>'packKind'='avatar' THEN
      IF v->'avatarSeconds' IS DISTINCT FROM '600'::jsonb OR v->'credits' IS DISTINCT FROM '0'::jsonb
       OR (v->>'price')::numeric<>69 OR (v->>'discount')::numeric<>0 THEN RETURN false; END IF;
      v:=v-'packKind';
    ELSIF v ? 'avatarSeconds' OR coalesce(v->>'credits','') NOT IN ('2900','9900') THEN RETURN false;
    END IF;
    v:=v-'pricingVersion'-'avatarSeconds';
  END IF;
  IF v IS NULL THEN RETURN true; END IF;
  IF jsonb_typeof(v) <> 'object' OR NOT v ?& ARRAY['version','item_type','item_id','item_updated_at','billing_cycle',
    'currency','unit','price','discount','tax_behavior','credits','bonus_credits']
    OR (SELECT count(*) FROM jsonb_object_keys(v)) <> 12 THEN RETURN false; END IF;
  IF v->'version' <> '1'::jsonb OR v->>'item_type' NOT IN ('credit_package','membership_plan')
    OR v->>'billing_cycle' NOT IN ('one_time','monthly','yearly')
    OR ((v->>'item_type' = 'credit_package') <> (v->>'billing_cycle' = 'one_time'))
    OR v->>'item_id' !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
    OR v->>'item_updated_at' !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}(\.[0-9]+)?Z$'
    OR v->>'currency' !~ '^[a-z]{3}$' OR v->>'unit' <> 'major'
    OR v->>'tax_behavior' NOT IN ('inclusive','exclusive','unspecified') THEN RETURN false; END IF;
  IF EXISTS (SELECT 1 FROM jsonb_each(v) x WHERE x.key NOT IN ('version','credits','bonus_credits')
    AND jsonb_typeof(x.value) <> 'string') THEN RETURN false; END IF;
  IF jsonb_typeof(v->'credits') <> 'number' OR jsonb_typeof(v->'bonus_credits') <> 'number'
    OR v->>'credits' !~ '^(0|[1-9][0-9]*)$' OR v->>'bonus_credits' !~ '^(0|[1-9][0-9]*)$'
    OR (v->>'credits')::numeric > 2147483647 OR (v->>'bonus_credits')::numeric > 2147483647
    OR v->>'price' !~ '^(0|[1-9][0-9]{0,17})(\.[0-9]{1,12})?$'
    OR v->>'discount' !~ '^(0|[1-9][0-9]{0,17})(\.[0-9]{1,12})?$' THEN RETURN false; END IF;
  PERFORM (v->>'item_updated_at')::timestamptz;
  RETURN true;
EXCEPTION WHEN invalid_datetime_format OR datetime_field_overflow OR invalid_text_representation OR numeric_value_out_of_range THEN RETURN false;
END $function$;
-- pay_waffo_purchase_v2(uuid,text,uuid,text,text,text,text,text,bigint,text,jsonb,text,uuid,boolean)
CREATE OR REPLACE FUNCTION public.pay_waffo_purchase_v2(p_user uuid, p_item_type text, p_item uuid, p_cycle text, p_method text, p_offer text, p_merchant text, p_mode text, p_version bigint, p_terms text, p_digests jsonb, p_transition text, p_prior uuid, p_primary boolean)
 RETURNS payment_orders
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE v2 boolean; is_pack boolean:=false; old_term boolean; actor public.profiles; intent public.payment_orders; product jsonb; ref public.payment_provider_refs;
  routes jsonb; selected_channel text; cents integer; credits integer; bonus integer:=0; discount integer:=100;
  snapshot jsonb; term text; ref_count integer:=0; gold jsonb; prior payment_orders; old_sub user_subscriptions;
  recurring boolean; list_cents integer; first_coupon boolean:=false; coupon_count integer:=0;
BEGIN
  IF p_primary AND (p_mode IS DISTINCT FROM 'test' OR p_method NOT IN ('card','card_cn','alipay')
    OR (p_transition IS NULL)<>(p_prior IS NULL)) THEN RAISE EXCEPTION 'PAY_WAFFO_METHOD_DENIED'; END IF;
  IF p_user IS NULL OR p_item IS NULL OR coalesce(p_item_type,'') NOT IN ('membership_plan','credit_package')
    OR coalesce(p_cycle,'') NOT IN ('monthly','yearly','one_time')
    OR (p_item_type='credit_package') IS DISTINCT FROM (p_cycle='one_time')
    OR coalesce(p_method,'') NOT IN ('card','card_cn','wechat_pay','alipay')
    OR coalesce(p_offer,'') NOT IN ('standard','gold_first30','founder','founder_renewal')
    OR coalesce(p_merchant,'') !~ '^[A-Za-z0-9_-]{1,64}$'
    OR coalesce(p_terms,'') !~ '^[A-Za-z0-9_.:-]{1,80}$' THEN
    RAISE EXCEPTION 'PAY_WAFFO_PURCHASE_INVALID' USING ERRCODE='23514';
  END IF;
  IF NOT pay_method_mode_allowed('stripe',p_mode) THEN
    RAISE EXCEPTION 'PAY_WAFFO_LIVE_DISABLED' USING ERRCODE='23514';
  END IF;
  -- Same lock used by setting saves, then account lock, then identity locks, then founder pool.
  PERFORM pg_advisory_xact_lock_shared(7063,2);
  SELECT * INTO actor FROM profiles WHERE id=p_user FOR UPDATE;
  IF NOT FOUND OR actor.status IS DISTINCT FROM 'active' OR actor.is_deleted::text IS DISTINCT FROM 'false'
    OR EXISTS(SELECT 1 FROM account_erasure_requests WHERE profile_id=p_user) THEN
    RAISE EXCEPTION 'PAY_WAFFO_ACCOUNT_CLOSED' USING ERRCODE='42501';
  END IF;
  -- PAY_COMMON_MEMBERSHIP_EXPIRY (0243): an ended paid term no longer keeps the cached level.
  -- Admission is granted to service_role only; the facts it settles from are service-readable.
  IF current_setting('role',true)='service_role' THEN
    IF public.pay_common_settle_membership_level(p_user) THEN SELECT * INTO actor FROM profiles WHERE id=p_user; END IF;
  END IF;
  IF p_transition IS NOT NULL THEN
    SELECT * INTO old_sub FROM user_subscriptions WHERE id=p_prior AND user_id=p_user FOR UPDATE;
    SELECT * INTO prior FROM payment_orders WHERE subscription_id=old_sub.id AND user_id=p_user
      AND payment_mode=p_mode AND payment_status='paid' AND status='completed' AND fulfilled_at IS NOT NULL
      ORDER BY entitlement_end DESC LIMIT 1 FOR UPDATE;
    IF prior.id IS NULL OR prior.payment_method IS NULL OR prior.entitlement_start IS NULL OR prior.entitlement_end IS NULL
      OR p_item_type<>'membership_plan' OR p_transition NOT IN ('upgrade','founder_renewal','wallet_renewal') THEN
      RAISE EXCEPTION 'PAY_WAFFO_TRANSITION_DENIED'; END IF;
    IF p_transition='upgrade' THEN
      IF prior.purchase_membership_level<>'pro' OR prior.entitlement_end<=now() OR p_offer NOT IN ('standard','gold_first30','founder')
        OR NOT EXISTS(SELECT 1 FROM membership_plans WHERE id=p_item AND level='gold')
        OR EXISTS(SELECT 1 FROM payment_orders WHERE user_id=p_user AND subscription_id<>old_sub.id
          AND purchase_membership_level='gold' AND payment_status='paid' AND entitlement_end>now())
        OR (prior.auto_renew AND (old_sub.status<>'active' OR old_sub.cancel_at_period_end<>'false'
          OR old_sub.method_cancel_requested_at IS NOT NULL OR old_sub.method_observed_at IS NULL
          OR old_sub.method_observed_at<now()-interval '5 minutes' OR old_sub.current_period_end<=now()+interval '48 hours 31 minutes')) THEN
        RAISE EXCEPTION 'PAY_WAFFO_UPGRADE_WAIT'; END IF;
    ELSIF p_transition='wallet_renewal' THEN
      IF NOT (prior.payment_channel='stripe' AND prior.payment_method IN ('wechat_pay','alipay')
          OR prior.payment_channel='waffo' AND prior.mode='payment' AND prior.payment_method IN ('card','card_cn','alipay'))
        OR NOT (p_method IN ('wechat_pay','alipay') OR p_method IN ('card','card_cn') AND
          (SELECT coalesce(value->>'newPurchaseChannel','stripe')='waffo' FROM system_settings WHERE key='payment_method_routes')) OR prior.auto_renew IS DISTINCT FROM false
        OR old_sub.status IS DISTINCT FROM 'active' OR old_sub.credit_release_terminated_at IS NOT NULL
        OR prior.qualification_state IS DISTINCT FROM 'sold' OR prior.entitlement_end<=now()
        OR prior.offer_kind IN ('founder','founder_renewal') OR p_offer NOT IN ('standard','founder')
        OR p_cycle NOT IN ('monthly','yearly') OR NOT EXISTS(SELECT 1 FROM membership_plans
          WHERE id=p_item AND level=prior.purchase_membership_level)
        OR EXISTS(SELECT 1 FROM payment_disputes WHERE order_id=prior.id AND freeze_state='frozen')
        OR EXISTS(SELECT 1 FROM payment_orders other WHERE other.user_id=p_user AND other.payment_mode=p_mode
          AND other.payment_status='paid' AND other.status='completed' AND other.fulfilled_at IS NOT NULL
          AND (other.purchase_membership_level=prior.purchase_membership_level AND other.entitlement_end>prior.entitlement_end
            OR prior.purchase_membership_level='pro' AND other.purchase_membership_level='gold' AND other.entitlement_end>now())) THEN
        RAISE EXCEPTION 'PAY_WAFFO_TRANSITION_DENIED'; END IF;
    ELSE
      IF p_offer<>'founder_renewal' OR p_cycle<>'yearly' OR p_item<>prior.item_id
        OR EXISTS(SELECT 1 FROM payment_orders WHERE source_order_id=prior.id AND method_transition='founder_renewal'
          AND fulfilled_at IS NOT NULL)
        OR pay_waffo_founder_deadline(prior.id) IS NULL OR now()>pay_waffo_founder_deadline(prior.id)
        OR (prior.auto_renew AND old_sub.status<>'canceled') THEN RAISE EXCEPTION 'PAY_WAFFO_FOUNDER_EXPIRED'; END IF;
      -- 0521 (deep review item 6; Owner 2026-10-21 "创始会员续买规则不变": one-time, appended to the paid term): a one-time
      -- founder renews only by a one-time method. A Stripe card here would open a self-renewing subscription counted from
      -- today. Same method rule as wallet_renewal: wallets, or a card while new purchases route to Waffo (one-time there).
      IF prior.auto_renew IS DISTINCT FROM true AND NOT (p_method IN ('wechat_pay','alipay') OR p_method IN ('card','card_cn') AND
        (SELECT coalesce(value->>'newPurchaseChannel','stripe')='waffo' FROM system_settings WHERE key='payment_method_routes')) THEN
        RAISE EXCEPTION 'PAY_WAFFO_TRANSITION_DENIED'; END IF;
    END IF;
  ELSIF p_prior IS NOT NULL OR p_offer='founder_renewal' THEN RAISE EXCEPTION 'PAY_WAFFO_TRANSITION_DENIED'; END IF;
  -- Any unresolved method/provider blocks switching; returning a new identity would risk a second charge.
  SELECT * INTO intent FROM payment_orders WHERE user_id=p_user AND fulfilled_at IS NULL
    AND purchase_closed_at IS NULL AND (purchase_action='checkout' OR payment_channel IS NULL)
    AND status NOT IN ('refunded','partially_refunded')
    AND (payment_channel IS NOT NULL OR status NOT IN ('failed','canceled','cancelled','expired')
      OR payment_status='paid') ORDER BY created_at LIMIT 1 FOR UPDATE;
  IF FOUND THEN
    IF intent.payment_channel='waffo' AND (intent.purchase_snapshot->>'tax_behavior'='exclusive') IS DISTINCT FROM p_primary
      OR p_primary AND (intent.payment_channel IS DISTINCT FROM 'waffo' OR intent.routing_version IS DISTINCT FROM p_version)
    THEN RAISE EXCEPTION 'PAY_WAFFO_PURCHASE_PENDING'; END IF;
    IF intent.item_id=p_item AND intent.item_type=p_item_type AND intent.billing_cycle=p_cycle
      AND intent.payment_method=p_method AND intent.offer_kind=p_offer
      AND intent.merchant_namespace=p_merchant AND intent.payment_mode=p_mode AND intent.terms_version=p_terms
      AND intent.method_transition IS NOT DISTINCT FROM p_transition AND intent.method_prior_subscription IS NOT DISTINCT FROM p_prior THEN
      RETURN intent;
    END IF;
    RAISE EXCEPTION 'PAY_WAFFO_PURCHASE_PENDING' USING ERRCODE='23514';
  END IF;
  SELECT value INTO routes FROM system_settings WHERE key='payment_method_routes';
  IF routes IS NULL OR (routes->p_method->>'enabled')::boolean IS DISTINCT FROM true THEN
    RAISE EXCEPTION 'PAY_WAFFO_SALES_DISABLED' USING ERRCODE='23514';
  END IF;
  IF (routes->>'version')::bigint IS DISTINCT FROM p_version THEN
    RAISE EXCEPTION 'PAY_WAFFO_ROUTE_VERSION_CONFLICT' USING ERRCODE='PT409';
  END IF;
  selected_channel:=coalesce(routes->>'newPurchaseChannel','stripe');
  IF p_primary AND selected_channel IS DISTINCT FROM 'waffo' THEN RAISE EXCEPTION 'PAY_WAFFO_ROUTE_VERSION_CONFLICT'; END IF;
  IF selected_channel='waffo' AND p_method NOT IN ('card','card_cn','alipay') THEN
    RAISE EXCEPTION 'PAY_WAFFO_METHOD_DENIED'; END IF;
  IF selected_channel='stripe' AND p_method NOT IN ('card','card_cn') AND p_cycle='yearly' AND
    (routes->p_method->>'annualVerified')::boolean IS DISTINCT FROM true THEN
    RAISE EXCEPTION 'PAY_WAFFO_ANNUAL_UNVERIFIED' USING ERRCODE='23514';
  END IF;
  -- Card credit packages are one-time Managed Payments sales; mainland users buy packs by wallet.
  IF selected_channel='stripe' AND p_method='card_cn' AND p_item_type='credit_package' THEN
    RAISE EXCEPTION 'PAY_WAFFO_METHOD_DENIED' USING ERRCODE='23514';
  END IF;
  old_term:=coalesce(p_transition IN ('wallet_renewal','founder_renewal')
    AND prior.purchase_snapshot->>'pricingVersion' IS DISTINCT FROM '2',false);
  v2:=NOT old_term AND EXISTS(SELECT FROM system_settings WHERE 'pricing_v2_enabled'=key AND value='true'::jsonb);
  IF v2 AND (p_mode IS DISTINCT FROM 'test' OR p_offer<>'standard'
    OR to_regprocedure('public.avatar_hold(uuid,uuid,text,integer,integer)') IS NULL)
    THEN RAISE EXCEPTION 'PAY_WAFFO_CATALOG_NOT_READY' USING ERRCODE='23514'; END IF;
  -- Existing fixed-term renewals append a single paid term, never start a second subscription.
  recurring:=(selected_channel='stripe' OR (p_primary AND p_method='card'
    AND coalesce(p_transition,'') NOT IN ('wallet_renewal','founder_renewal'))) AND p_item_type='membership_plan' AND p_method IN ('card','card_cn');
  IF p_item_type='membership_plan' THEN
    SELECT to_jsonb(p) INTO product FROM membership_plans p WHERE id=p_item AND is_active='true'
      AND level IN ('pro','gold') FOR SHARE;
    IF product IS NULL THEN RAISE EXCEPTION 'PAY_WAFFO_PRODUCT_UNAVAILABLE' USING ERRCODE='23514'; END IF;
    -- Existing tables remain the catalog authority; old staging prices are never silently charged.
    cents:=(product->>CASE p_cycle WHEN 'monthly' THEN 'monthly_price' ELSE 'yearly_price' END)::integer;
    credits:=(product->>'monthly_credits')::integer;
    IF old_term AND product->>'pricing_version'='2' THEN
      cents:=CASE product->>'level' WHEN 'pro' THEN CASE p_cycle WHEN 'monthly' THEN 2900 ELSE 27900 END
        ELSE CASE p_cycle WHEN 'monthly' THEN 6900 ELSE 62100 END END;
      credits:=CASE product->>'level' WHEN 'pro' THEN 3480 ELSE 8970 END;
    ELSIF v2 THEN
      IF product->>'pricing_version' IS DISTINCT FROM '2'
        OR credits IS DISTINCT FROM (CASE product->>'level' WHEN 'pro' THEN 10000 ELSE 30000 END)
        OR cents IS DISTINCT FROM (CASE product->>'level' WHEN 'pro' THEN 19900 ELSE 59900 END)
           *(CASE WHEN p_cycle='yearly' THEN 10 ELSE 1 END)
        THEN RAISE EXCEPTION 'PAY_WAFFO_CATALOG_NOT_READY' USING ERRCODE='23514'; END IF;
    ELSIF product->>'pricing_version'='2' OR cents IS DISTINCT FROM (CASE WHEN product->>'level'='pro' THEN
        CASE p_cycle WHEN 'monthly' THEN 2900 ELSE 27900 END ELSE
        CASE p_cycle WHEN 'monthly' THEN 6900 ELSE 62100 END END)
      OR credits IS DISTINCT FROM (CASE product->>'level' WHEN 'pro' THEN 3480 ELSE 8970 END) THEN
      RAISE EXCEPTION 'PAY_WAFFO_CATALOG_NOT_READY' USING ERRCODE='23514';
    END IF;
    IF NOT old_term AND p_cycle='yearly' AND (product->>'yearly_credits')::integer IS DISTINCT FROM credits*12 THEN
      RAISE EXCEPTION 'PAY_WAFFO_CATALOG_NOT_READY' USING ERRCODE='23514';
    END IF;
    IF p_offer<>'standard' AND product->>'level'<>'gold'
      OR p_offer='gold_first30' AND p_cycle<>'monthly'
      OR p_offer IN ('founder','founder_renewal') AND p_cycle<>'yearly' THEN
      RAISE EXCEPTION 'PAY_WAFFO_OFFER_INVALID' USING ERRCODE='23514';
    END IF;
    IF p_transition IS NULL AND (actor.membership_level<>'free' OR EXISTS(SELECT 1 FROM user_subscriptions s WHERE s.user_id=p_user
      AND (s.status IN ('active','trialing','past_due','incomplete','unpaid') OR s.current_period_end>coalesce((SELECT pay_stripe_test_clock_time(src.id) FROM payment_orders src WHERE src.subscription_id=s.id AND src.source_order_id IS NULL AND src.purchase_action='checkout' ORDER BY src.created_at LIMIT 1),now()))
      AND (s.status IS DISTINCT FROM 'canceled' OR s.credit_release_terminated_at IS NULL)
      AND NOT (s.stripe_subscription_id IS NULL AND s.payment_channel IS NOT NULL AND s.cancel_at_period_end='true' AND s.current_period_end<=coalesce((SELECT pay_stripe_test_clock_time(src.id) FROM payment_orders src WHERE src.subscription_id=s.id AND src.source_order_id IS NULL AND src.purchase_action='checkout' ORDER BY src.created_at LIMIT 1),now())))) THEN
      -- Upgrade and founder renewal require the controlled PR-2 transition, never a second ordinary checkout.
      RAISE EXCEPTION 'PAY_WAFFO_MEMBERSHIP_TRANSITION_REQUIRED' USING ERRCODE='23514';
    END IF;
    term:=CASE p_cycle WHEN 'monthly' THEN 'month' ELSE 'year' END;
    IF product->>'level'='gold' THEN
      PERFORM pay_waffo_lock_identities(p_digests,p_mode);
      gold:=pay_waffo_gold_digests(p_digests);
      PERFORM pay_waffo_lock_identities(gold,p_mode);
      IF EXISTS(SELECT 1 FROM payment_orders o CROSS JOIN LATERAL jsonb_array_elements(o.gold_identity_digests) d
        JOIN jsonb_array_elements(gold) i ON d=i WHERE o.payment_mode=p_mode
        AND o.qualification_state IN ('reserved','review')
        AND (p_offer='gold_first30' OR o.offer_kind='gold_first30')) THEN
        RAISE EXCEPTION 'PAY_WAFFO_GOLD_FIRST_INELIGIBLE' USING ERRCODE='23514';
      END IF;
      IF p_offer='gold_first30' AND (
        EXISTS(SELECT 1 FROM payment_orders o WHERE o.user_id=p_user
          AND (o.payment_mode=p_mode OR o.payment_mode IS NULL AND p_mode='live')
          AND (o.purchase_membership_level='gold' OR o.metadata->>'membershipLevel'='gold'
            OR EXISTS(SELECT 1 FROM membership_plans p WHERE p.id=o.item_id AND p.level='gold'))
          AND (o.payment_status IN ('paid','refunded','partially_refunded') OR o.fulfilled_at IS NOT NULL))
        OR EXISTS(SELECT 1 FROM opening_grant_identity_digests d JOIN jsonb_array_elements(gold) i
          ON d.kind=i->>'kind' AND d.key_version=i->>'key_version' AND d.digest=i->>'digest'
          WHERE d.purpose='gold_purchase_'||p_mode AND d.expires_at>now())
        OR EXISTS(SELECT 1 FROM payment_orders o CROSS JOIN LATERAL jsonb_array_elements(o.gold_identity_digests) d
          JOIN jsonb_array_elements(gold) i ON d=i
          WHERE o.payment_mode=p_mode AND (o.qualification_state IN ('reserved','review')
            OR o.qualification_state='sold' AND now()<date_trunc('year',coalesce(o.qualified_paid_at,o.created_at),'UTC')+interval '2 years'))
      ) THEN RAISE EXCEPTION 'PAY_WAFFO_GOLD_FIRST_INELIGIBLE' USING ERRCODE='23514'; END IF;
    END IF;
    -- Owner 2026-10-12: the first Gold period is one calendar month for every method (offer id kept).
    IF p_offer='gold_first30' THEN cents:=4900; END IF;
    -- Card subscriptions charge the standard Gold monthly price with a one-time coupon: the first
    -- invoice is 49, renewals stay on the 69 price. Wallets keep a one-time 49 price.
    IF p_offer='gold_first30' AND recurring AND selected_channel='stripe' THEN
      list_cents:=(product->>'monthly_price')::integer; first_coupon:=true;
    END IF;
    IF p_offer='founder_renewal' THEN cents:=49600; END IF;
    IF p_offer='founder' THEN
      PERFORM pg_advisory_xact_lock(7063,CASE p_mode WHEN 'test' THEN 3 ELSE 4 END);
      IF EXISTS(SELECT 1 FROM payment_orders WHERE user_id=p_user AND payment_mode=p_mode
        AND offer_kind IN ('founder','founder_renewal') AND qualification_state='sold') THEN
        RAISE EXCEPTION 'PAY_WAFFO_FOUNDER_RENEWAL_REQUIRED' USING ERRCODE='23514';
      END IF;
      IF (SELECT count(*) FROM payment_orders WHERE payment_mode=p_mode AND offer_kind='founder'
        AND (qualification_state IN ('reserved','sold')
          OR qualification_state='review' AND qualification_closed_ref IS NULL))>=50 THEN
        RAISE EXCEPTION 'PAY_WAFFO_FOUNDER_SOLD_OUT' USING ERRCODE='23514';
      END IF;
      cents:=49600;
    END IF;
  ELSE
    IF p_offer<>'standard' OR actor.membership_level NOT IN ('pro','gold') THEN
      RAISE EXCEPTION 'PAY_WAFFO_MEMBERSHIP_REQUIRED' USING ERRCODE='23514';
    END IF;
    IF NOT EXISTS(SELECT 1 FROM user_subscriptions sub JOIN membership_plans plan ON plan.id=sub.membership_plan_id
        JOIN payment_orders paid ON paid.subscription_id=sub.id AND paid.user_id=sub.user_id
        WHERE sub.user_id=p_user AND sub.payment_mode=p_mode AND sub.stripe_subscription_id IS NULL
          AND sub.current_period_start<=now() AND sub.current_period_end>now()
          AND sub.status IN ('active','canceled','cancelled') AND plan.level=actor.membership_level
          AND paid.payment_mode=p_mode AND paid.payment_channel=sub.payment_channel
          AND paid.merchant_namespace=sub.merchant_namespace AND paid.payment_status='paid'
          AND paid.status='completed' AND paid.fulfilled_at IS NOT NULL AND paid.qualification_state='sold'
          AND paid.entitlement_start<=now() AND paid.entitlement_end>now()) THEN
      -- Historical internal rows do not hide a valid membership from the original Stripe source.
      IF NOT EXISTS(SELECT 1 FROM user_subscriptions sub JOIN membership_plans plan ON plan.id=sub.membership_plan_id
        WHERE sub.user_id=p_user AND sub.payment_channel='stripe' AND sub.payment_mode=p_mode
          AND sub.stripe_subscription_id IS NOT NULL AND plan.level=actor.membership_level
          AND sub.current_period_start<=now() AND sub.current_period_end>now()
          AND sub.status IN ('active','trialing')) THEN
        RAISE EXCEPTION 'PAY_WAFFO_MEMBERSHIP_REQUIRED' USING ERRCODE='23514';
      END IF;
      PERFORM pay_common_assert_purchase_facts(p_user,p_item_type,actor.membership_level);
    END IF;
    SELECT to_jsonb(p) INTO product FROM credit_packages p WHERE id=p_item AND active='true' FOR SHARE;
    IF product IS NULL THEN RAISE EXCEPTION 'PAY_WAFFO_PRODUCT_UNAVAILABLE' USING ERRCODE='23514'; END IF;
    IF v2 IS DISTINCT FROM (product->>'pricing_version'='2') THEN RAISE EXCEPTION 'PAY_WAFFO_CATALOG_NOT_READY'; END IF;
    is_pack:=v2 AND product->>'price'='6900';
    discount:=CASE WHEN is_pack OR (v2 AND actor.membership_level='pro') THEN 100 WHEN actor.membership_level='pro' THEN 95 ELSE 90 END;

    cents:=floor((product->>'price')::numeric*discount/100/10)::integer*10;
    credits:=(product->>'credits_amount')::integer;
    bonus:=coalesce((product->>'bonus_credits')::integer,0);
    IF v2 THEN
      IF ((product->>'price')::integer,credits,bonus) NOT IN ((2900,2900,0),(9900,9900,0),(6900,0,0))
        THEN RAISE EXCEPTION 'PAY_WAFFO_CATALOG_NOT_READY' USING ERRCODE='23514'; END IF;
    ELSIF ((product->>'price')::integer,credits,bonus) NOT IN ((990,990,0),(2990,2990,0),(9990,9990,1000)) THEN
      RAISE EXCEPTION 'PAY_WAFFO_CATALOG_NOT_READY' USING ERRCODE='23514';
    END IF;
  END IF;
  FOR ref IN SELECT * FROM payment_provider_refs r WHERE r.channel=selected_channel AND r.merchant_namespace=p_merchant
    AND r.mode=p_mode AND r.object_type='price' AND r.billing_cycle=p_cycle AND r.offer_kind=(CASE WHEN first_coupon THEN 'standard' WHEN p_offer='founder_renewal' THEN 'founder' ELSE p_offer END)
    AND r.is_current AND r.pricing_version=(CASE WHEN v2 THEN 2 ELSE 1 END)
    AND r.price_usage=CASE WHEN p_item_type='credit_package' THEN 'package' WHEN recurring THEN 'subscription' ELSE 'one_time' END
    AND CASE p_item_type WHEN 'membership_plan' THEN r.membership_plan_id=p_item ELSE r.credit_package_id=p_item AND r.package_tier=actor.membership_level END
    FOR SHARE LOOP ref_count:=ref_count+1; END LOOP;
  IF ref_count<>1 THEN RAISE EXCEPTION 'PAY_WAFFO_PRICE_MAPPING_MISSING' USING ERRCODE='23514'; END IF;
  IF first_coupon THEN
    -- The checkout must apply this plan's current first-month coupon; without it the order is refused.
    SELECT count(*) INTO coupon_count FROM (SELECT 1 FROM payment_provider_refs c WHERE c.channel=selected_channel
      AND c.merchant_namespace=p_merchant AND c.mode=p_mode AND c.object_type='coupon' AND c.offer_kind='gold_first30'
      AND c.membership_plan_id=p_item AND c.billing_cycle='monthly' AND c.is_current FOR SHARE) c;
    IF coupon_count<>1 THEN RAISE EXCEPTION 'PAY_WAFFO_PRICE_MAPPING_MISSING' USING ERRCODE='23514'; END IF;
  END IF;
  IF p_item_type='membership_plan' AND p_cycle='yearly' THEN credits:=credits*12; END IF;
  snapshot:=jsonb_build_object('version',1,'item_type',p_item_type,'item_id',p_item,'item_updated_at',
    to_char((product->>'updated_at')::timestamptz AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
    'billing_cycle',p_cycle,'currency','usd','unit','major',
    -- price-discount is the pre-tax amount due (amount_total); a card first month records 69-20.
    'price',(coalesce(list_cents,cents)::numeric/100)::numeric(18,2)::text,
    'discount',((coalesce(list_cents,cents)-cents)::numeric/100)::numeric(18,2)::text,
    -- One Stripe price serves wallet, card and card_cn; only Managed Payments sessions add tax on top.
    'tax_behavior',CASE WHEN selected_channel='waffo' AND NOT p_primary THEN 'inclusive' ELSE 'exclusive' END,'credits',credits,'bonus_credits',bonus);
  IF v2 THEN
    snapshot:=snapshot||jsonb_build_object('pricingVersion',2);
    IF p_item_type='membership_plan' THEN
      snapshot:=snapshot||jsonb_build_object('avatarSeconds',CASE product->>'level' WHEN 'pro' THEN 600 ELSE 1800 END);
    ELSIF is_pack THEN snapshot:=snapshot||'{"avatarSeconds":600,"packKind":"avatar"}'::jsonb;
    END IF;
  END IF;
  INSERT INTO payment_orders(user_id,item_type,item_id,billing_cycle,amount_total,currency,mode,status,payment_status,
    payment_channel,merchant_namespace,payment_mode,purchase_request_id,purchase_payload_hash,purchase_snapshot,
    price_ref_id,purchase_action,purchase_membership_level,payment_method,auto_renew,entitlement_term,routing_version,
    terms_version,terms_accepted_at,offer_kind,qualification_state,gold_identity_digests,method_transition,method_prior_subscription,source_order_id,method_upgrade_charge_at,
    stripe_managed_payments)
  VALUES(p_user,p_item_type,p_item,p_cycle,cents,'usd',CASE WHEN recurring THEN 'subscription' ELSE 'payment' END,
    'pending','unpaid',selected_channel,p_merchant,p_mode,gen_random_uuid(),
    encode(extensions.digest(concat_ws(':',snapshot::text,p_method,p_offer,p_terms,ref.id::text),'sha256'),'hex'),
    snapshot,ref.id,'checkout',product->>'level',p_method,recurring,term,p_version,p_terms,clock_timestamp(),
    p_offer,'reserved',CASE WHEN product->>'level'='gold' THEN gold END,p_transition,p_prior,prior.id,
    CASE WHEN p_transition='upgrade' AND prior.auto_renew THEN old_sub.current_period_end END,
    CASE WHEN selected_channel='stripe' AND p_method IN ('card','card_cn') THEN p_method='card' END) RETURNING * INTO intent;
  RETURN intent;
END $function$;
-- pay_waffo_fulfill_payment(uuid,text,text,text,integer,text,timestamp with time zone,text,timestamp with time zone,timestamp with time zone)
CREATE OR REPLACE FUNCTION public.pay_waffo_fulfill_payment(p_order uuid, p_merchant text, p_checkout text, p_payment text, p_amount integer, p_currency text, p_paid_at timestamp with time zone, p_subscription text, p_start timestamp with time zone, p_end timestamp with time zone)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE o payment_orders; actor profiles; sub user_subscriptions; state text; expected_end timestamptz; ref payment_provider_refs;
 n integer:=0; tx uuid; i integer;
BEGIN
 SELECT user_id INTO actor.id FROM payment_orders WHERE id=p_order;
 SELECT * INTO actor FROM profiles WHERE id=actor.id FOR UPDATE;
 SELECT * INTO o FROM payment_orders WHERE id=p_order FOR UPDATE;
 IF o.id IS NULL OR NOT pay_method_mode_allowed(o.payment_channel,o.payment_mode) OR o.merchant_namespace IS DISTINCT FROM p_merchant
   OR o.payment_method IS NULL OR o.payment_channel='waffo' AND (
     o.auto_renew AND o.payment_mode<>'test' OR NOT o.auto_renew AND
     o.provider_payment_method IS NULL) THEN RAISE EXCEPTION 'PAY_WAFFO_PAYMENT_SCOPE'; END IF;
 -- Never let out-of-order paid events overwrite refund/quarantine state.
 IF o.payment_status IN ('refunded','partially_refunded') OR o.status IN ('refunded','partially_refunded') THEN
  RETURN jsonb_build_object('state','review','reason','refund_observed');
 END IF;
 state:=pay_waffo_observe_qualification(o.id,p_merchant,o.payment_mode,p_checkout,'paid',p_payment,p_amount,p_currency,p_paid_at);
 IF state<>'sold' THEN RETURN jsonb_build_object('state',state); END IF;
 IF o.fulfilled_at IS NOT NULL THEN RETURN jsonb_build_object('state','fulfilled','duplicate',true); END IF;
 IF actor.status IS DISTINCT FROM 'active' OR actor.is_deleted::text IS DISTINCT FROM 'false'
   OR EXISTS(SELECT 1 FROM account_erasure_requests WHERE profile_id=actor.id) THEN
  UPDATE payment_orders SET method_review_reason='account_closed' WHERE id=o.id;
  RETURN jsonb_build_object('state','review','reason','account_closed');
 END IF;
 IF o.method_transition='upgrade' AND o.method_upgrade_charge_at IS NOT NULL
   AND p_paid_at>=o.method_upgrade_charge_at-interval '48 hours' THEN
  UPDATE payment_orders SET method_review_reason='upgrade_payment_after_cutoff' WHERE id=o.id;
  RETURN jsonb_build_object('state','review','reason','upgrade_payment_after_cutoff');
 END IF;
 IF o.item_type='credit_package' THEN
  IF o.auto_renew OR p_subscription IS NOT NULL THEN RAISE EXCEPTION 'PAY_WAFFO_PAYMENT_CONFLICT'; END IF;
  n:=(o.purchase_snapshot->>'credits')::integer+(o.purchase_snapshot->>'bonus_credits')::integer;
  IF o.purchase_snapshot->>'packKind'='avatar' THEN
   IF n<>0 OR NOT EXISTS(SELECT FROM pg_trigger WHERE tgrelid='public.payment_orders'::regclass
     AND tgname='avatar_payment_event' AND tgenabled IN ('O','A')) THEN RAISE EXCEPTION 'AVATAR_GRANT_UNAVAILABLE'; END IF;
  ELSE
  INSERT INTO credit_transactions(user_id,amount,type,ledger_type,source_type,source_order_id,idempotency_key,
    balance_before,balance_after,description) VALUES(actor.id,n,'purchase','grant','payment_order',o.id,
    'method-package:'||o.id,actor.credits,actor.credits+n,'Paid credit package') RETURNING id INTO tx;
  UPDATE profiles SET credits=credits+n WHERE id=actor.id;
  END IF;
 ELSE
  IF p_start IS NULL OR p_end IS NULL OR p_end<=p_start THEN RAISE EXCEPTION 'PAY_WAFFO_TERM_INVALID'; END IF;
  IF o.method_transition='wallet_renewal' THEN
   IF NOT (o.payment_channel='stripe' AND o.payment_method IN ('wechat_pay','alipay')
       OR o.payment_channel='waffo' AND o.mode='payment' AND o.payment_method IN ('card','card_cn','alipay'))
     OR o.auto_renew IS DISTINCT FROM false OR o.offer_kind NOT IN ('standard','founder')
     OR p_start IS DISTINCT FROM (SELECT entitlement_end FROM payment_orders WHERE id=o.source_order_id)
     OR p_end<=p_paid_at THEN RAISE EXCEPTION 'PAY_WAFFO_TERM_INVALID'; END IF;
   -- Cash is authoritative, but a refunded/frozen source cannot authorize a new paid term silently.
   IF NOT EXISTS(SELECT 1 FROM payment_orders prior JOIN user_subscriptions s ON s.id=prior.subscription_id
     WHERE prior.id=o.source_order_id AND prior.user_id=o.user_id AND prior.payment_mode=o.payment_mode
       AND prior.subscription_id=o.method_prior_subscription AND (prior.payment_channel='stripe' AND prior.payment_method IN ('wechat_pay','alipay')
         OR prior.payment_channel='waffo' AND prior.mode='payment' AND prior.payment_method IN ('card','card_cn','alipay'))
       AND prior.auto_renew=false
       AND prior.offer_kind NOT IN ('founder','founder_renewal') AND prior.purchase_membership_level=o.purchase_membership_level
       AND prior.payment_status='paid' AND prior.status='completed' AND prior.qualification_state='sold'
       AND prior.fulfilled_at IS NOT NULL AND s.credit_release_terminated_at IS NULL
       AND NOT EXISTS(SELECT 1 FROM payment_disputes WHERE order_id=prior.id AND freeze_state='frozen')) THEN
    UPDATE payment_orders SET method_review_reason='wallet_renewal_source_unavailable' WHERE id=o.id;
    RETURN jsonb_build_object('state','review','reason','wallet_renewal_source_unavailable');
   END IF;
  END IF;
  IF o.method_transition='founder_renewal' AND ((NOT o.auto_renew AND p_start IS DISTINCT FROM
    (SELECT entitlement_end FROM payment_orders WHERE id=o.source_order_id))
   OR pay_waffo_founder_deadline(o.source_order_id) IS NULL OR p_paid_at>pay_waffo_founder_deadline(o.source_order_id)) THEN RAISE EXCEPTION 'PAY_WAFFO_FOUNDER_EXPIRED'; END IF;
  expected_end:=CASE o.entitlement_term WHEN 'days30' THEN p_start+interval '30 days'
    WHEN 'year' THEN ((p_start AT TIME ZONE 'UTC')+interval '1 year') AT TIME ZONE 'UTC'
    ELSE ((p_start AT TIME ZONE 'UTC')+interval '1 month') AT TIME ZONE 'UTC' END;
  IF expected_end IS DISTINCT FROM p_end
    OR (NOT o.auto_renew AND (o.method_transition IS NULL OR o.method_transition NOT IN ('founder_renewal','wallet_renewal')) AND p_start<>p_paid_at)
    OR (o.auto_renew AND (p_paid_at<p_start-interval '5 minutes' OR p_paid_at>=p_end)) THEN
   RAISE EXCEPTION 'PAY_WAFFO_TERM_INVALID';
  END IF;
  IF o.auto_renew AND coalesce(p_subscription,'') !~ '^[A-Za-z0-9_:-]{1,160}$'
    OR NOT o.auto_renew AND p_subscription IS NOT NULL THEN RAISE EXCEPTION 'PAY_WAFFO_SUBSCRIPTION_CONFLICT'; END IF;
  INSERT INTO user_subscriptions(user_id,membership_plan_id,billing_cycle,status,cancel_at_period_end,
    current_period_start,current_period_end,payment_channel,merchant_namespace,payment_mode,contract_snapshot)
  VALUES(actor.id,o.item_id,o.billing_cycle,'active',CASE WHEN o.auto_renew THEN 'false' ELSE 'true' END,
    p_start,p_end,o.payment_channel,p_merchant,o.payment_mode,o.purchase_snapshot) RETURNING * INTO sub;
  IF o.auto_renew THEN
   INSERT INTO payment_provider_refs(channel,merchant_namespace,mode,object_type,external_id,subscription_id)
   VALUES(o.payment_channel,p_merchant,o.payment_mode,'subscription',p_subscription,sub.id) ON CONFLICT DO NOTHING;
   SELECT * INTO ref FROM payment_provider_refs WHERE channel=o.payment_channel AND merchant_namespace=p_merchant
     AND mode=o.payment_mode AND object_type='subscription' AND external_id=p_subscription;
   IF ref.subscription_id IS DISTINCT FROM sub.id THEN RAISE EXCEPTION 'PAY_WAFFO_SUBSCRIPTION_CONFLICT'; END IF;
  END IF;
  UPDATE payment_orders SET subscription_id=sub.id,entitlement_start=p_start,entitlement_end=p_end WHERE id=o.id;
  -- Do not downgrade another still-paid membership; ordinary admission already serializes purchases.
  IF p_start<=pay_stripe_test_clock_now(o.id) AND p_end>pay_stripe_test_clock_now(o.id) THEN
   UPDATE profiles SET membership_level=CASE WHEN membership_level='gold' OR o.purchase_membership_level='gold'
     THEN 'gold' ELSE o.purchase_membership_level END WHERE id=actor.id;
  END IF;
 END IF;
 UPDATE payment_orders SET status='completed',fulfilled_at=clock_timestamp(),payment_amount_facts=
   coalesce(payment_amount_facts,'[]'::jsonb)||jsonb_build_array(jsonb_build_object('kind','paid','amount',
   (p_amount::numeric/100)::numeric(20,2)::text,'currency',p_currency,'unit','major','evidence_ref',p_payment)) WHERE id=o.id;
 IF o.method_transition='upgrade' THEN
  UPDATE user_subscriptions SET method_cancel_requested_at=coalesce(method_cancel_requested_at,clock_timestamp())
  WHERE id=o.method_prior_subscription AND user_id=actor.id AND cancel_at_period_end='false';
 END IF;
 IF o.item_type='membership_plan' THEN
  FOR i IN 1..CASE o.billing_cycle WHEN 'yearly' THEN 12 ELSE 1 END LOOP n:=n+pay_waffo_grant_period(o.id,i); END LOOP;
 END IF;
 RETURN jsonb_build_object('state','fulfilled','orderId',o.id,'subscriptionId',sub.id,'credits',n,'duplicate',false);
END $function$;

-- Dormant data preparation for isolated test catalogs only. The rollout owner must provision fresh
-- test-mode references and switch admission separately. No service/API execution permission.
CREATE OR REPLACE FUNCTION public.prepare_pricing_catalog() RETURNS void LANGUAGE plpgsql
 SET search_path=public,pg_temp AS $$
DECLARE n int;
BEGIN
 IF EXISTS(SELECT FROM payment_provider_refs WHERE mode='live')
    OR EXISTS(SELECT FROM payment_orders WHERE payment_mode='live')
    OR EXISTS(SELECT FROM system_settings WHERE 'pricing_v2_enabled'=key AND value='true'::jsonb)
    THEN RAISE EXCEPTION 'CATALOG_PREPARATION_DENIED'; END IF;
 LOCK TABLE membership_plans,credit_packages IN SHARE ROW EXCLUSIVE MODE;
 IF (SELECT count(DISTINCT level) FROM membership_plans WHERE level IN ('pro','gold') AND is_active='true')<>2
 THEN RAISE EXCEPTION 'CATALOG_PLANS_REQUIRED'; END IF;
 UPDATE membership_plans SET pricing_version=2,monthly_price=v.cents,yearly_price=v.cents*10,
   monthly_credits=v.credits,yearly_credits=v.credits*12,monthly_bonus_credits=0,package_discount=v.discount,
   allow_fusion_review=v.tier='gold',allow_fusion_compare=v.tier='gold',allow_publish=true,
   own_data_window_days=v.days,allow_benchmark_monitor=v.tier='gold',allow_weekly_auto_review=v.tier='gold',
   features=jsonb_build_array(v.credits::text||' 积分／月',v.minutes::text||' 分钟数字人／月，当月清零',
     v.days::text||' 天账号数据'),updated_at=clock_timestamp()
 FROM (VALUES('pro',19900,10000,100,30,10),('gold',59900,30000,90,90,30)) v(tier,cents,credits,discount,days,minutes)
 WHERE level=v.tier AND is_active='true';
 GET DIAGNOSTICS n=ROW_COUNT;
 IF n<>2 THEN RAISE EXCEPTION 'CATALOG_AMBIGUOUS'; END IF;
 UPDATE membership_plans SET pricing_version=2,allow_fusion_review=false,allow_fusion_compare=false,
   allow_publish=false,allow_benchmark_monitor=false,allow_weekly_auto_review=false,own_data_window_days=0
 WHERE level='free';
 UPDATE credit_packages SET active='false' WHERE pricing_version=1;
 INSERT INTO credit_packages(name,price,credits_amount,sort_order,pricing_version)
 SELECT name,price,credits,idx,2 FROM (VALUES ('2,900 积分',2900,2900,1),('9,900 积分',9900,9900,2),
 ('数字人加量包 · Turbo 10 分钟',6900,0,3)) v(name,price,credits,idx)
 WHERE NOT EXISTS(SELECT FROM credit_packages c WHERE c.pricing_version=2 AND c.price=v.price);
 UPDATE system_settings SET value=jsonb_set(value,'{review,fixedPriceCredits}','3000'::jsonb)
   WHERE key='fusion_settings' AND jsonb_typeof(value->'review')='object';
 IF NOT FOUND THEN RAISE EXCEPTION 'CATALOG_REVIEW_CONFIG_REQUIRED'; END IF;
 INSERT INTO system_settings(key,value) VALUES ('billing_token_price_multiplier','5'::jsonb),('billing_credits_per_usd','100'::jsonb)
   ON CONFLICT(key) DO UPDATE SET value=excluded.value;
END $$;
REVOKE ALL ON FUNCTION public.prepare_pricing_catalog() FROM PUBLIC,anon,authenticated,service_role;
-- pay_common_package_refund_quote(uuid,uuid,uuid,jsonb,text,text)
CREATE OR REPLACE FUNCTION public.pay_common_package_refund_quote(p_actor uuid, p_order uuid, p_ticket uuid, p_cash jsonb, p_fee text, p_fee_evidence text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE avatar_pack boolean; o payment_orders; t tickets; total integer; fee integer; result jsonb; paid_at timestamptz; tax integer:=0;
BEGIN
 IF NOT EXISTS(SELECT 1 FROM profiles WHERE id=p_actor AND role='admin' AND status='active'
   AND is_deleted='false') THEN RAISE EXCEPTION 'PAY_REFUND_ADMIN_REQUIRED'; END IF;
 PERFORM 1 FROM profiles WHERE id=(SELECT user_id FROM payment_orders WHERE id=p_order) FOR UPDATE;
 SELECT * INTO o FROM payment_orders WHERE id=p_order FOR UPDATE;
 IF NOT FOUND THEN RAISE EXCEPTION 'PAY_REFUND_ORDER_UNKNOWN'; END IF;
 SELECT * INTO t FROM tickets WHERE id=p_ticket FOR SHARE;
 IF NOT FOUND OR t.user_id IS DISTINCT FROM o.user_id OR t.category<>'billing'
   OR t.is_deleted IS DISTINCT FROM 'false' THEN RAISE EXCEPTION 'PAY_REFUND_TICKET_MISMATCH'; END IF;
 IF o.payment_channel='waffo' AND o.mode='subscription' AND o.payment_mode='test' AND o.auto_renew AND o.payment_method='card' THEN
  IF o.item_type IS DISTINCT FROM 'membership_plan' OR o.purchase_snapshot->>'tax_behavior' IS DISTINCT FROM 'exclusive'
    OR EXISTS(SELECT 1 FROM payment_orders earlier WHERE earlier.subscription_id=o.subscription_id
      AND earlier.entitlement_start<o.entitlement_start AND earlier.fulfilled_at IS NOT NULL)
    OR o.entitlement_end<=now() OR EXISTS(SELECT 1 FROM payment_orders later WHERE later.subscription_id=o.subscription_id
      AND later.entitlement_start>o.entitlement_start AND later.fulfilled_at IS NOT NULL)
   THEN RAISE EXCEPTION 'PAY_REFUND_ORDER_UNAVAILABLE'; END IF;
 ELSE
 IF o.item_type IS DISTINCT FROM 'credit_package' AND NOT (o.item_type='membership_plan' AND (o.payment_channel='stripe' AND o.payment_method IN ('wechat_pay','alipay') OR o.payment_channel='waffo'
     AND o.mode='payment' AND o.provider_payment_method IN ('card','alipay'))
   AND o.auto_renew IS NOT TRUE) THEN RAISE EXCEPTION 'PAY_REFUND_TYPE_NOT_IMPLEMENTED'; END IF;
 IF NOT (o.payment_channel='stripe' OR o.payment_channel='waffo' AND o.mode='payment'
     AND NOT o.auto_renew AND o.provider_payment_method IN ('card','alipay')) OR NOT pay_method_mode_allowed(o.payment_channel,o.payment_mode)
   OR o.merchant_namespace IS NULL THEN RAISE EXCEPTION 'PAY_REFUND_TEST_STRIPE_ONLY'; END IF;
 END IF;
 IF o.status IS DISTINCT FROM 'completed' OR o.payment_status IS DISTINCT FROM 'paid'
   OR o.fulfilled_at IS NULL OR o.purchase_snapshot IS NULL OR o.amount_total<=0
   OR o.refund_approval->>'status' IN ('dispatching','pending','succeeded','failed','review_required')
   THEN RAISE EXCEPTION 'PAY_REFUND_ORDER_UNAVAILABLE'; END IF;
 IF p_cash IS NULL OR p_cash->>'orderId' IS DISTINCT FROM o.id::text
   OR p_cash->>'merchant' IS DISTINCT FROM o.merchant_namespace OR p_cash->>'mode' IS DISTINCT FROM o.payment_mode
   OR p_cash->>'currency' IS DISTINCT FROM o.currency
   OR (p_cash->>'paidMinor')::integer IS DISTINCT FROM o.amount_total
   OR coalesce((p_cash->>'taxMinor')::integer,0)<>0 AND o.payment_method IS DISTINCT FROM 'card' AND o.payment_channel<>'waffo'
   OR p_cash->>'refundedMinor' IS DISTINCT FROM '0'
   OR p_cash->>'refundCount' IS DISTINCT FROM '0' OR p_cash->>'disputed' IS DISTINCT FROM 'false'
   OR nullif(p_cash->>'chargeId','') IS NULL
   OR o.payment_channel='waffo' AND p_cash->>'chargeId' IS DISTINCT FROM p_cash->>'paymentIntentId'
   OR NOT EXISTS(SELECT 1 FROM payment_provider_refs r WHERE r.order_id=o.id AND r.object_type='payment'
     AND r.external_id=p_cash->>'paymentIntentId' AND r.channel=o.payment_channel
     AND r.mode=o.payment_mode AND r.merchant_namespace=o.merchant_namespace)
   THEN RAISE EXCEPTION 'PAY_REFUND_CASH_EVIDENCE_INVALID'; END IF;
 -- PAY-STRIPE-MP: an international card pack (Managed Payments) charged the pre-tax amount plus the tax recorded
 -- for its payment (0237); the Stripe evidence must carry exactly that tax, and it is refunded in full.
 IF (o.payment_channel='stripe' AND o.payment_method='card') OR
    (o.payment_channel='waffo' AND o.purchase_snapshot->>'tax_behavior'='exclusive') THEN
  IF NOT EXISTS(SELECT 1 FROM jsonb_array_elements(coalesce(o.payment_amount_facts,'[]'::jsonb)) f
    WHERE f->>'kind'='tax' AND f->>'evidence_ref'=p_cash->>'paymentIntentId') THEN RAISE EXCEPTION 'PAY_REFUND_TAX_PENDING'; END IF;
  SELECT coalesce(sum(round((f->>'amount')::numeric*100)),0)::integer INTO tax
    FROM jsonb_array_elements(o.payment_amount_facts) f WHERE f->>'kind'='tax' AND f->>'evidence_ref'=p_cash->>'paymentIntentId';
 END IF;
 IF coalesce((p_cash->>'taxMinor')::integer,0) IS DISTINCT FROM tax THEN RAISE EXCEPTION 'PAY_REFUND_CASH_EVIDENCE_INVALID'; END IF;
 paid_at:=(p_cash->>'paidAt')::timestamptz;
 IF paid_at IS NULL OR paid_at>t.created_at OR t.created_at>clock_timestamp()
   OR t.created_at-paid_at>interval '168 hours' THEN RAISE EXCEPTION 'PAY_REFUND_WINDOW'; END IF;
 IF NOT EXISTS(SELECT 1 FROM profiles WHERE id=o.user_id AND status='active' AND is_deleted='false')
   THEN RAISE EXCEPTION 'PAY_REFUND_SUBJECT_UNAVAILABLE'; END IF;
 -- Every historical reservation is considered, including ones started before payment.
 IF EXISTS(SELECT 1 FROM billing_history h WHERE h.user_id=o.user_id AND h.operation_type='pre_deduct'
   AND NOT EXISTS(SELECT 1 FROM billing_history done WHERE done.user_id=h.user_id
     AND done.operation_type IN ('settle','refund','abort_settle') AND done.metadata->>'preDeductId'=h.id::text))
   THEN RAISE EXCEPTION 'PAY_REFUND_SETTLEMENT_UNRESOLVED'; END IF;
 -- Confirmed account-wide consumption is distinct from incomplete ledger evidence.
 IF EXISTS(SELECT 1 FROM credit_transactions c WHERE c.user_id=o.user_id AND c.created_at>=paid_at
   AND c.ledger_type='spend' AND c.amount<>0)
   THEN RAISE EXCEPTION 'PAY_REFUND_CREDITS_CONSUMED'; END IF;
 -- Canonical spend cannot be cancelled by a positive return. Unknown negative rows fail closed.
 IF EXISTS(SELECT 1 FROM credit_transactions c WHERE c.user_id=o.user_id AND c.created_at>=paid_at
   AND (c.ledger_type='spend' AND c.amount<>0 OR c.amount<0 AND
     (c.ledger_type IS NULL OR c.ledger_type NOT IN ('refund_clawback','adjustment','expiration','spend')
       OR c.ledger_type='adjustment' AND coalesce(c.source_type,'')<>'admin'
          AND coalesce(c.reason_code,'')<>'bill2_reserve' AND NOT pay_dispute_neutral_adjustment(c.id) -- PAY-D1 withdrawn-refund

          AND coalesce(c.idempotency_key,'') NOT LIKE 'admin_adjustment:%'
          AND coalesce(c.idempotency_key,'') NOT LIKE 'admin_credit_deduction:%')))
   THEN RAISE EXCEPTION 'PAY_REFUND_CONSUMPTION_OR_UNKNOWN'; END IF;
 -- R7 B3 (0298): a wallet one-time membership takes back every credit it granted so far (a yearly order: the months
 -- released); its subscription must still be active and releasing.
 total:=CASE WHEN o.item_type='membership_plan' THEN (SELECT coalesce(sum(c.amount),0) FROM credit_transactions c
   WHERE c.user_id=o.user_id AND c.source_order_id=o.id AND c.amount>0
     AND c.idempotency_key LIKE 'payment:'||o.id::text||':%')::integer
   ELSE (o.purchase_snapshot->>'credits')::integer+(o.purchase_snapshot->>'bonus_credits')::integer END;
 IF o.item_type='membership_plan' AND NOT EXISTS(SELECT 1 FROM user_subscriptions s WHERE s.id=o.subscription_id
   AND s.user_id=o.user_id AND s.status='active' AND s.credit_release_terminated_at IS NULL)
   THEN RAISE EXCEPTION 'PAY_REFUND_ORDER_UNAVAILABLE'; END IF;
 avatar_pack:=coalesce(o.purchase_snapshot->>'packKind'='avatar',false);
 IF o.purchase_snapshot->>'pricingVersion'='2' THEN
   IF EXISTS(SELECT FROM avatar_lots l JOIN avatar_allocations a ON a.lot=l.id
       WHERE l.order_id=o.id AND coalesce(a.charged,a.reserved)>0)
     OR avatar_pack AND NOT EXISTS(SELECT FROM avatar_lots WHERE order_id=o.id AND actor_id=o.user_id
       AND period=0 AND issued=600 AND revoked IS NULL)
     THEN RAISE EXCEPTION 'PAY_REFUND_GRANT_UNRESOLVED'; END IF;
 END IF;
 IF total IS NULL OR total<0 OR total=0 AND NOT avatar_pack AND (
     o.item_type IS DISTINCT FROM 'membership_plan' OR o.method_transition IS DISTINCT FROM 'wallet_renewal'
     OR o.entitlement_start IS NULL OR o.entitlement_start<=clock_timestamp()
     OR EXISTS(SELECT 1 FROM subscription_credit_grants WHERE source_order_id=o.id)
     OR EXISTS(SELECT 1 FROM credit_transactions WHERE source_order_id=o.id AND amount<>0))
   -- Method orders (card / wallet, 0211) grant the pack under 'method-package:' and carry no grantedCredits.
   OR (o.payment_method IS NULL AND ((SELECT count(*) FROM credit_transactions c WHERE c.user_id=o.user_id
     AND c.source_order_id=o.id AND c.amount=total AND c.idempotency_key='pay-common:package:'||o.id::text)<>1
     OR total IS DISTINCT FROM (o.metadata->>'grantedCredits')::integer))
   OR (NOT avatar_pack AND o.item_type='credit_package' AND o.payment_method IS NOT NULL
     AND (SELECT count(*) FROM credit_transactions c WHERE c.user_id=o.user_id
     AND c.source_order_id=o.id AND c.amount=total AND c.idempotency_key='method-package:'||o.id::text)<>1)
   OR (SELECT credits FROM profiles WHERE id=o.user_id)<total
   THEN RAISE EXCEPTION 'PAY_REFUND_GRANT_UNRESOLVED'; END IF;
 IF p_fee IS NULL OR p_fee NOT IN ('confirmed','not_permitted')
   OR nullif(btrim(p_fee_evidence),'') IS NULL OR length(p_fee_evidence)>160
   THEN RAISE EXCEPTION 'PAY_REFUND_FEE_EVIDENCE_REQUIRED'; END IF;
 fee:=CASE WHEN p_fee='confirmed' THEN (o.amount_total::bigint*6/100)::integer ELSE 0 END;
 result:=jsonb_build_object('version',1,'orderId',o.id,'ticketId',t.id,'subjectId',o.user_id,
   'submittedAt',t.created_at,'reason','ordinary','treatment',CASE WHEN o.item_type='membership_plan' THEN 'wallet_membership' ELSE 'credit_package' END,'currency',o.currency,
   -- Refund = pre-tax amount less the 6% fee (when the law permits it, floored) plus the full recorded tax.
   'basisMinor',o.amount_total,'feeMinor',fee,'taxMinor',tax,'netMinor',o.amount_total-fee+tax,'credits',total,
   'feePermitted',p_fee,'feeEvidence',p_fee_evidence,'cash',p_cash);
 RETURN result||jsonb_build_object('versionHash',md5(result::text));
END $function$;
-- pay_common_create_purchase(uuid,text,uuid,text,text,text,text)
CREATE OR REPLACE FUNCTION public.pay_common_create_purchase(p_user_id uuid, p_item_type text, p_item_id uuid, p_billing_cycle text, p_merchant_namespace text, p_payment_mode text, p_expected_level text)
 RETURNS payment_orders
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  mapping_count integer;
  actor public.profiles; intent public.payment_orders; product jsonb; mapped public.payment_provider_refs;
  snapshot jsonb; price_cents integer; discount integer:=100; final_cents integer;
  request_hash text; grant_credits integer; bonus integer; version_time text;
BEGIN
  -- Serialize selection and insertion against channel saves, including a missing settings row.
  PERFORM pg_advisory_xact_lock_shared(7063, 2);
  PERFORM pg_advisory_xact_lock_shared(7063, 1);
  IF p_user_id IS NULL OR p_item_id IS NULL OR p_item_type IS NULL OR p_item_type NOT IN ('credit_package','membership_plan')
    OR p_billing_cycle IS NULL OR p_billing_cycle NOT IN ('one_time','monthly','yearly')
    OR (p_item_type='credit_package') IS DISTINCT FROM (p_billing_cycle='one_time')
    OR p_merchant_namespace IS NULL OR p_merchant_namespace !~ '^[A-Za-z0-9_-]{1,64}$'
    OR p_payment_mode IS NULL OR p_payment_mode NOT IN ('test','live') THEN
    RAISE EXCEPTION 'PAY_COMMON_PURCHASE_INPUT_INVALID' USING ERRCODE='23514';
  END IF;
  SELECT * INTO actor FROM public.profiles WHERE id=p_user_id FOR UPDATE;
  IF NOT FOUND OR actor.status IS DISTINCT FROM 'active' OR actor.is_deleted::text IS DISTINCT FROM 'false'
    OR EXISTS(SELECT 1 FROM public.account_erasure_requests WHERE profile_id=p_user_id)
    OR p_expected_level IS NULL OR actor.membership_level IS DISTINCT FROM p_expected_level THEN
    RAISE EXCEPTION 'PAY_COMMON_PURCHASE_ACTOR_DENIED' USING ERRCODE='42501';
  END IF;
  IF EXISTS(SELECT 1 FROM public.payment_orders o WHERE o.user_id=p_user_id
    AND o.item_type=p_item_type AND o.payment_channel IS NULL AND o.fulfilled_at IS NULL
    AND (o.status NOT IN ('expired','canceled','cancelled','failed','refunded','partially_refunded')
      OR o.payment_status='paid')) THEN
    RAISE EXCEPTION 'PAY_COMMON_LEGACY_ORDER_UNRESOLVED' USING ERRCODE='23514';
  END IF;
  PERFORM public.pay_common_assert_purchase_facts(p_user_id,p_item_type,actor.membership_level);
  -- One unresolved action per subject. A browser cancellation or local timeout never retires it.
  SELECT * INTO intent FROM public.payment_orders o WHERE o.user_id=p_user_id
    AND o.payment_channel='stripe' AND o.item_type=p_item_type
    AND o.purchase_action='checkout'
    AND o.purchase_closed_at IS NULL
    AND o.fulfilled_at IS NULL ORDER BY o.created_at LIMIT 1 FOR UPDATE;
  IF FOUND THEN
    -- Same-scope previous intent is returned for authoritative retirement on explicit item switch.
    IF intent.merchant_namespace IS DISTINCT FROM p_merchant_namespace
      OR intent.payment_mode IS DISTINCT FROM p_payment_mode THEN
      RAISE EXCEPTION 'PAY_COMMON_PURCHASE_PENDING' USING ERRCODE='23514';
    END IF;
    IF intent.item_id IS DISTINCT FROM p_item_id OR intent.billing_cycle IS DISTINCT FROM p_billing_cycle THEN
      intent.metadata:=intent.metadata||jsonb_build_object('requoteRequired',true);
      RETURN intent;
    END IF;
  END IF;
  IF intent.id IS NULL AND EXISTS(SELECT 1 FROM public.system_settings
    WHERE key='payment_method_routes') THEN
    RAISE EXCEPTION 'PAY_WAFFO_LEGACY_NEW_PURCHASE_DISABLED' USING ERRCODE='23514';
  END IF;
  IF intent.id IS NULL THEN
    -- Only fresh intents consult the default. Existing intents above retain their frozen channel.
    SELECT value INTO snapshot FROM public.system_settings WHERE key='payment_new_purchase_channel';
    IF snapshot IS NULL THEN snapshot := '{"channel":"waffo","version":0}'::jsonb; END IF;
    IF snapshot->>'channel' NOT IN ('waffo','stripe') OR snapshot->>'channel' IS NULL THEN
      RAISE EXCEPTION 'PAY_COMMON_CHANNEL_SETTING_INVALID' USING ERRCODE='23514';
    END IF;
    IF snapshot->>'channel'='waffo' THEN
      RAISE EXCEPTION 'PAY_COMMON_CHANNEL_NOT_READY' USING ERRCODE='23514';
    END IF;
    IF p_payment_mode <> 'test' THEN
      RAISE EXCEPTION 'PAY_COMMON_LIVE_PURCHASE_DISABLED' USING ERRCODE='23514';
    END IF;
  END IF;
  BEGIN
    IF p_item_type='membership_plan' THEN
      IF intent.id IS NULL AND EXISTS(SELECT 1 FROM public.user_subscriptions s WHERE s.user_id=p_user_id
        AND (s.status IN ('active','trialing','past_due','incomplete','unpaid')
          OR s.current_period_end>now() AND s.status NOT IN ('canceled','cancelled'))) THEN
        RAISE EXCEPTION 'PAY_COMMON_SUBSCRIPTION_EXISTS' USING ERRCODE='23514';
      END IF;
      SELECT to_jsonb(p) INTO product FROM public.membership_plans p
        WHERE id=p_item_id AND is_active='true' AND level IN ('pro','gold') FOR SHARE;
      price_cents:=(product->>(CASE p_billing_cycle WHEN 'monthly' THEN 'monthly_price' ELSE 'yearly_price' END))::integer;
      grant_credits:=(product->>(CASE p_billing_cycle WHEN 'monthly' THEN 'monthly_credits' ELSE 'yearly_credits' END))::integer;
      bonus:=CASE p_billing_cycle WHEN 'monthly' THEN coalesce((product->>'monthly_bonus_credits')::integer,0) ELSE 0 END;
    ELSE
      SELECT to_jsonb(p) INTO product FROM public.credit_packages p WHERE id=p_item_id AND active='true' FOR SHARE;
      IF actor.membership_level<>'free' THEN
        SELECT package_discount INTO discount FROM public.membership_plans
          WHERE level=actor.membership_level AND is_active='true' FOR SHARE;
        IF NOT FOUND OR discount IS NULL OR discount<0 OR discount>100 THEN
          RAISE EXCEPTION 'PAY_COMMON_DISCOUNT_UNKNOWN' USING ERRCODE='23514';
        END IF;
      END IF;
      price_cents:=(product->>'price')::integer;
      grant_credits:=(product->>'credits_amount')::integer;
      bonus:=coalesce((product->>'bonus_credits')::integer,0);
    END IF;
    -- Legacy checkout has no versioned grant path. Never admit a new product through it.
    IF product->>'pricing_version'='2' OR product IS NULL OR price_cents IS NULL OR price_cents<=0 OR grant_credits IS NULL
      OR grant_credits<0 OR bonus<0 OR grant_credits::bigint+bonus<=0
      OR grant_credits::bigint+bonus>2147483647 THEN
      RAISE EXCEPTION 'PAY_COMMON_PRODUCT_UNAVAILABLE' USING ERRCODE='23514';
    END IF;
    -- Zero/ambiguous current mappings are domain failures, never P0002/P0003.
    FOR mapped IN SELECT * FROM public.payment_provider_refs r
      WHERE r.channel='stripe' AND r.merchant_namespace=p_merchant_namespace AND r.mode=p_payment_mode
      AND r.object_type='price' AND r.billing_cycle=p_billing_cycle AND r.is_current AND r.pricing_version=1 AND r.offer_kind='standard'
      AND CASE p_item_type WHEN 'membership_plan' THEN r.membership_plan_id=p_item_id ELSE r.credit_package_id=p_item_id AND r.package_tier='legacy' END
      FOR SHARE LOOP
      mapping_count:=coalesce(mapping_count,0)+1;
    END LOOP;
    IF coalesce(mapping_count,0)=0 THEN
      RAISE EXCEPTION 'PAY_COMMON_PRICE_MAPPING_MISSING' USING ERRCODE='23514';
    ELSIF mapping_count<>1 THEN
      RAISE EXCEPTION 'PAY_COMMON_PRICE_MAPPING_AMBIGUOUS' USING ERRCODE='23514';
    END IF;
    final_cents:=round(price_cents::numeric*discount/100)::integer;
    IF final_cents<=0 THEN RAISE EXCEPTION 'PAY_COMMON_AMOUNT_INVALID' USING ERRCODE='23514'; END IF;
    version_time:=to_char((product->>'updated_at')::timestamptz AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"');
    snapshot:=jsonb_build_object('version',1,'item_type',p_item_type,'item_id',p_item_id,
      'item_updated_at',version_time,'billing_cycle',p_billing_cycle,'currency','usd','unit','major',
      'price',(price_cents::numeric/100)::numeric(18,2)::text,'discount',((price_cents-final_cents)::numeric/100)::numeric(18,2)::text,
      'tax_behavior','unspecified','credits',grant_credits,'bonus_credits',bonus);
  EXCEPTION WHEN check_violation THEN
    -- An unavailable replacement must not strand a still-payable old quote.
    -- Return only the frozen attempt for verified retirement; the next admission
    -- reports this catalog error once the old attempt has safely closed.
    IF intent.id IS NULL OR SQLERRM NOT IN ('PAY_COMMON_PRODUCT_UNAVAILABLE',
      'PAY_COMMON_DISCOUNT_UNKNOWN','PAY_COMMON_PRICE_MAPPING_MISSING',
      'PAY_COMMON_PRICE_MAPPING_AMBIGUOUS','PAY_COMMON_AMOUNT_INVALID') THEN RAISE; END IF;
    intent.metadata:=intent.metadata||jsonb_build_object('requoteRequired',true);
    RETURN intent;
  END;
  -- Reuse the immutable request digest: no new storage or mutable metadata authority.
  -- Versioned pricing inputs detect even same-cent rounding and equal-discount tier changes.
  request_hash:=encode(extensions.digest(jsonb_build_object(
    'version',2,'snapshot',snapshot,'membership_level',actor.membership_level,
    'package_discount',discount,'price_ref_id',mapped.id,'price_id',mapped.external_id)::text,'sha256'),'hex');
  IF intent.id IS NOT NULL THEN
    -- Return a transient decision, never mutate the frozen attempt or its monetary facts.
    -- Legacy action-only hashes conservatively require verified retirement once.
    intent.metadata:=intent.metadata||jsonb_build_object('requoteRequired',
      intent.purchase_payload_hash IS DISTINCT FROM request_hash
      OR intent.purchase_snapshot IS DISTINCT FROM snapshot OR intent.price_ref_id IS DISTINCT FROM mapped.id);
    RETURN intent;
  END IF;
  INSERT INTO public.payment_orders(user_id,item_type,item_id,billing_cycle,amount_total,currency,mode,
    status,payment_status,payment_channel,merchant_namespace,payment_mode,
    purchase_request_id,purchase_payload_hash,purchase_snapshot,price_ref_id,purchase_action,purchase_membership_level,metadata)
  VALUES(p_user_id,p_item_type,p_item_id,p_billing_cycle,final_cents,'usd',
    CASE p_item_type WHEN 'membership_plan' THEN 'subscription' ELSE 'payment' END,
    'pending','unpaid','stripe',p_merchant_namespace,p_payment_mode,
    gen_random_uuid(),request_hash,snapshot,mapped.id,'checkout',product->>'level',
    jsonb_build_object('membershipLevel',product->>'level','productName',product->>'name'))
  RETURNING * INTO intent;
  intent.metadata:=intent.metadata||jsonb_build_object('requoteRequired',false);
  RETURN intent;
END $function$;

-- monthly_refund_validate(uuid,uuid,jsonb)
CREATE OR REPLACE FUNCTION public.monthly_refund_validate(p_actor uuid, p_order uuid, p_terms jsonb)
 RETURNS text
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE o payment_orders;s user_subscriptions;t tickets;g subscription_credit_grants;
 total bigint:=0;paid timestamptz;fee bigint;witness jsonb;card boolean;tax bigint:=0;
 prior payment_orders;old_sub user_subscriptions;upgraded boolean;annual boolean;grant_count integer:=0;
BEGIN
 PERFORM monthly_refund_assert_admin(p_actor);
 PERFORM 1 FROM profiles WHERE id=(SELECT user_id FROM payment_orders WHERE id=p_order) FOR UPDATE;
 SELECT * INTO o FROM payment_orders WHERE id=p_order FOR UPDATE;
 SELECT * INTO s FROM user_subscriptions WHERE id=o.subscription_id FOR UPDATE;
 SELECT * INTO t FROM tickets WHERE id=(p_terms->>'ticketId')::uuid FOR SHARE;
 -- PAY-STRIPE-MP: a card subscription (0222) stores no Stripe ids on its rows; its Stripe subscription is its
 -- 'subscription' reference and its first invoice its 'payment' reference.
 card:=coalesce(o.payment_method IN ('card','card_cn'),false);
 annual:=coalesce(o.billing_cycle='yearly',false);upgraded:=coalesce(o.method_transition='upgrade',false);
 IF upgraded THEN
  SELECT * INTO old_sub FROM user_subscriptions WHERE id=o.method_prior_subscription FOR UPDATE;
  SELECT * INTO prior FROM payment_orders WHERE id=o.source_order_id FOR UPDATE;
  IF NOT card OR old_sub.id IS NULL OR prior.id IS NULL OR prior.subscription_id IS DISTINCT FROM old_sub.id
   OR prior.user_id IS DISTINCT FROM o.user_id OR old_sub.user_id IS DISTINCT FROM o.user_id
   OR prior.item_type IS DISTINCT FROM 'membership_plan' OR prior.purchase_membership_level IS DISTINCT FROM 'pro'
   OR prior.qualification_state IS DISTINCT FROM 'sold' OR prior.method_review_reason IS NOT NULL
   OR old_sub.membership_plan_id IS DISTINCT FROM prior.item_id
   OR old_sub.contract_snapshot IS DISTINCT FROM prior.purchase_snapshot
   OR old_sub.status IS NULL OR old_sub.status NOT IN ('active','canceled','cancelled')
   OR o.purchase_membership_level IS DISTINCT FROM 'gold' OR prior.status IS DISTINCT FROM 'completed'
   OR prior.payment_status IS DISTINCT FROM 'paid' OR prior.fulfilled_at IS NULL
   OR old_sub.credit_release_terminated_at IS NOT NULL OR old_sub.cancel_at_period_end IS DISTINCT FROM 'true'
   OR old_sub.current_period_end IS DISTINCT FROM prior.entitlement_end
   OR p_terms->'priorPro' IS NULL OR jsonb_typeof(p_terms->'priorPro') IS DISTINCT FROM 'object'
   OR (p_terms->'priorPro')-ARRAY['orderId','subscriptionId','providerSubscriptionId','invoiceId','periodEnd','autoRenew']<>'{}'::jsonb
   OR jsonb_typeof(p_terms->'priorPro'->'autoRenew') IS DISTINCT FROM 'boolean'
   OR p_terms->'priorPro'->'autoRenew' IS DISTINCT FROM to_jsonb(prior.auto_renew)
   OR p_terms->'priorPro'->>'orderId' IS DISTINCT FROM prior.id::text
   OR p_terms->'priorPro'->>'subscriptionId' IS DISTINCT FROM old_sub.id::text
   OR (p_terms->'priorPro'->>'periodEnd')::timestamptz IS DISTINCT FROM prior.entitlement_end
   OR prior.payment_channel IS DISTINCT FROM 'stripe' OR old_sub.payment_channel IS DISTINCT FROM 'stripe'
   OR prior.payment_mode IS DISTINCT FROM o.payment_mode OR old_sub.payment_mode IS DISTINCT FROM o.payment_mode
   OR prior.merchant_namespace IS DISTINCT FROM o.merchant_namespace
   OR old_sub.merchant_namespace IS DISTINCT FROM o.merchant_namespace
   OR NOT EXISTS(SELECT 1 FROM payment_provider_refs WHERE order_id=prior.id AND object_type='payment'
    AND external_id=p_terms->'priorPro'->>'invoiceId' AND channel='stripe' AND mode=o.payment_mode
    AND merchant_namespace=o.merchant_namespace)
   OR prior.auto_renew IS NULL OR old_sub.stripe_subscription_id IS NOT NULL
   OR prior.auto_renew AND (prior.payment_method IS NULL OR prior.payment_method NOT IN ('card','card_cn')
    OR jsonb_typeof(p_terms->'priorPro'->'providerSubscriptionId') IS DISTINCT FROM 'string'
    OR NOT EXISTS(SELECT 1 FROM payment_provider_refs WHERE subscription_id=old_sub.id AND object_type='subscription'
     AND external_id=p_terms->'priorPro'->>'providerSubscriptionId' AND channel='stripe' AND mode=o.payment_mode
     AND merchant_namespace=o.merchant_namespace))
   OR prior.auto_renew IS FALSE AND (prior.payment_method IS NULL OR prior.payment_method NOT IN ('wechat_pay','alipay')
    OR p_terms->'priorPro'->'providerSubscriptionId' IS DISTINCT FROM 'null'::jsonb
    OR EXISTS(SELECT 1 FROM payment_provider_refs WHERE subscription_id=old_sub.id AND object_type='subscription'))
   OR pay_dispute_order_frozen(prior.id)
  THEN RAISE EXCEPTION 'PAY_REFUND_PRIOR_PRO_UNRESOLVED'; END IF;
 ELSIF p_terms ? 'priorPro' THEN RAISE EXCEPTION 'PAY_REFUND_PRIOR_PRO_UNRESOLVED'; END IF;
 IF o.id IS NULL OR s.id IS NULL OR t.id IS NULL OR p_terms IS NULL
 OR p_terms->>'kind' IS DISTINCT FROM 'monthly_first_purchase'
 OR p_terms->>'orderId' IS DISTINCT FROM o.id::text OR p_terms->>'userId' IS DISTINCT FROM o.user_id::text
 OR p_terms->>'subscriptionId' IS DISTINCT FROM s.id::text OR s.user_id IS DISTINCT FROM o.user_id
 OR t.user_id IS DISTINCT FROM o.user_id OR t.category IS DISTINCT FROM 'billing' OR t.is_deleted IS DISTINCT FROM 'false'
 OR o.item_type IS DISTINCT FROM 'membership_plan' OR o.billing_cycle IS NULL OR o.billing_cycle NOT IN ('monthly','yearly')
 OR s.billing_cycle IS DISTINCT FROM o.billing_cycle
 OR o.purchase_snapshot->>'billing_cycle' IS DISTINCT FROM o.billing_cycle OR annual AND NOT card
 OR o.source_order_id IS NOT NULL AND NOT upgraded
 OR card AND (o.method_transition IS NOT NULL AND NOT upgraded OR o.offer_kind='founder_renewal')
 OR o.status IS DISTINCT FROM 'completed' OR o.payment_status IS DISTINCT FROM 'paid' OR o.fulfilled_at IS NULL
 OR s.status IS DISTINCT FROM 'active' OR s.credit_release_terminated_at IS NOT NULL
 OR s.current_period_end IS DISTINCT FROM (p_terms->>'periodEnd')::timestamptz OR s.current_period_end<=clock_timestamp()
 OR s.cancel_at_period_end IS DISTINCT FROM p_terms->>'originalCancelAtPeriodEnd'
 OR o.purchase_snapshot IS NULL OR o.purchase_snapshot IS DISTINCT FROM p_terms->'snapshot'
 OR s.contract_snapshot IS DISTINCT FROM o.purchase_snapshot OR s.membership_plan_id IS DISTINCT FROM o.item_id
 OR o.payment_channel IS DISTINCT FROM 'stripe' OR NOT pay_method_mode_allowed(o.payment_channel,o.payment_mode)
 OR s.payment_channel IS DISTINCT FROM 'stripe' OR s.payment_mode IS DISTINCT FROM o.payment_mode
 OR o.merchant_namespace IS NULL OR o.merchant_namespace IS DISTINCT FROM s.merchant_namespace
 OR o.merchant_namespace IS DISTINCT FROM p_terms->>'merchant' OR p_terms->>'mode' IS DISTINCT FROM o.payment_mode
 OR NOT card AND s.stripe_subscription_id IS DISTINCT FROM p_terms->>'providerSubscriptionId'
 OR card AND (s.stripe_subscription_id IS NOT NULL OR o.qualification_state IS DISTINCT FROM 'sold')
 OR p_terms->>'plan' IS NULL OR p_terms->>'plan' NOT IN ('pro','gold')
 OR o.purchase_membership_level IS DISTINCT FROM p_terms->>'plan'
 OR NOT EXISTS(SELECT 1 FROM membership_plans WHERE id=s.membership_plan_id AND level=p_terms->>'plan')
 OR NOT EXISTS(SELECT 1 FROM profiles WHERE id=o.user_id AND status='active' AND is_deleted='false')
 OR o.refund_approval IS NOT NULL AND (o.refund_approval->>'kind' IS DISTINCT FROM 'monthly_first_purchase'
   OR o.refund_approval->>'status' IS DISTINCT FROM 'approved')
 THEN RAISE EXCEPTION 'PAY_MONTHLY_SCOPE_OR_STATE'; END IF;
 paid:=(p_terms->>'paidAt')::timestamptz;
 IF paid IS NULL OR paid>t.created_at OR t.created_at>clock_timestamp()
 OR t.created_at-paid>interval '168 hours' OR t.created_at IS DISTINCT FROM (p_terms->>'submittedAt')::timestamptz
 THEN RAISE EXCEPTION 'PAY_REFUND_WINDOW'; END IF;
 -- An international card (Managed Payments) charged the pre-tax amount plus the tax recorded for this invoice
 -- (0237); the refund adds that tax in full. Other orders carry no tax in their terms.
 IF o.payment_method='card' THEN
  IF NOT EXISTS(SELECT 1 FROM jsonb_array_elements(coalesce(o.payment_amount_facts,'[]'::jsonb)) f
   WHERE f->>'kind'='tax' AND f->>'evidence_ref'=p_terms->>'invoiceId') THEN RAISE EXCEPTION 'PAY_REFUND_TAX_PENDING'; END IF;
  SELECT coalesce(sum(round((f->>'amount')::numeric*100)),0)::bigint INTO tax FROM jsonb_array_elements(o.payment_amount_facts) f
   WHERE f->>'kind'='tax' AND f->>'evidence_ref'=p_terms->>'invoiceId';
 END IF;
 IF card IS DISTINCT FROM (p_terms ? 'taxMinor') OR card AND (p_terms->>'taxMinor')::bigint IS DISTINCT FROM tax
 THEN RAISE EXCEPTION 'PAY_MONTHLY_CASH'; END IF;
 IF o.amount_total IS NULL OR o.amount_total<=0 OR o.currency IS DISTINCT FROM p_terms->>'currency'
 OR o.amount_total IS DISTINCT FROM (p_terms->>'paidMinor')::bigint
 OR o.amount_total IS DISTINCT FROM (p_terms->>'basisMinor')::bigint
 OR p_terms->>'feePermitted' IS NULL OR p_terms->>'feePermitted' NOT IN ('confirmed','not_permitted')
 OR nullif(btrim(p_terms->>'feeEvidence'),'') IS NULL OR length(p_terms->>'feeEvidence')>160
 OR nullif(p_terms->>'chargeId','') IS NULL OR nullif(p_terms->>'paymentIntentId','') IS NULL
 THEN RAISE EXCEPTION 'PAY_MONTHLY_CASH'; END IF;
 fee:=CASE WHEN p_terms->>'feePermitted'='confirmed' THEN o.amount_total::bigint*6/100 ELSE 0 END;
 IF fee IS DISTINCT FROM (p_terms->>'feeMinor')::bigint
 OR o.amount_total-fee+tax IS DISTINCT FROM (p_terms->>'netMinor')::bigint
 THEN RAISE EXCEPTION 'PAY_MONTHLY_AMOUNT'; END IF;
 IF NOT EXISTS(SELECT 1 FROM payment_provider_refs WHERE order_id=o.id
 AND object_type=CASE WHEN card THEN 'payment' ELSE 'invoice' END
 AND external_id=p_terms->>'invoiceId' AND channel='stripe' AND mode=o.payment_mode AND merchant_namespace=o.merchant_namespace)
 OR NOT EXISTS(SELECT 1 FROM payment_provider_refs WHERE subscription_id=s.id AND object_type='subscription'
 AND external_id=CASE WHEN card THEN p_terms->>'providerSubscriptionId' ELSE s.stripe_subscription_id END
 AND channel='stripe' AND mode=o.payment_mode AND merchant_namespace=o.merchant_namespace)
 OR EXISTS(SELECT 1 FROM payment_provider_refs WHERE order_id=o.id AND object_type='refund')
 -- A card checkout row is created before payment. Only one Stripe confirmed closed unpaid (0204 'released') is left
 -- out of history; an open one may already be paid at Stripe before its webhook lands, so it still counts.
 OR (NOT upgraded AND (SELECT count(*) FROM payment_orders x WHERE x.user_id=o.user_id AND x.item_type='membership_plan'
  AND (NOT card OR x.payment_method IS NULL OR x.payment_method NOT IN ('card','card_cn')
   OR x.qualification_state IS DISTINCT FROM 'released'
   OR x.fulfilled_at IS NOT NULL OR x.payment_status IN ('paid','refunded','partially_refunded')
   OR EXISTS(SELECT 1 FROM payment_provider_refs r WHERE r.order_id=x.id AND r.object_type IN ('payment','invoice'))))<>1)
 OR upgraded AND EXISTS(SELECT 1 FROM payment_orders x WHERE x.user_id=o.user_id AND x.item_type='membership_plan'
  AND x.id<>o.id AND x.subscription_id IS DISTINCT FROM old_sub.id
  AND (x.qualification_state IS DISTINCT FROM 'released' OR x.fulfilled_at IS NOT NULL
   OR x.payment_status IN ('paid','refunded','partially_refunded') OR EXISTS(SELECT 1 FROM payment_provider_refs r
    WHERE r.order_id=x.id AND r.object_type IN ('payment','invoice'))))
 OR (SELECT count(*) FROM user_subscriptions WHERE user_id=o.user_id)<>(CASE WHEN upgraded THEN 2 ELSE 1 END)
 THEN RAISE EXCEPTION 'PAY_MONTHLY_HISTORY'; END IF;
 -- Approval and claim both hold the profile lock used by avatar_hold and avatar_transition.
 -- A confirmed failure releases its allocation (charged=0). Unresolved work still reserves it.
 IF o.purchase_snapshot->>'pricingVersion'='2' THEN
  IF EXISTS(SELECT FROM avatar_lots l JOIN avatar_allocations a ON a.lot=l.id
    WHERE l.order_id=o.id AND coalesce(a.charged,a.reserved)>0)
  THEN RAISE EXCEPTION 'PAY_REFUND_GRANT_UNRESOLVED'; END IF;
 END IF;
 IF EXISTS(SELECT 1 FROM billing_history h WHERE h.user_id=o.user_id AND h.operation_type='pre_deduct'
 AND NOT EXISTS(SELECT 1 FROM billing_history d WHERE d.user_id=h.user_id
 AND d.operation_type IN ('settle','refund','abort_settle') AND d.metadata->>'preDeductId'=h.id::text))
 THEN RAISE EXCEPTION 'PAY_REFUND_SETTLEMENT_UNRESOLVED'; END IF;
 IF EXISTS(SELECT 1 FROM credit_transactions c WHERE c.user_id=o.user_id AND c.created_at>=paid
 AND (c.counts_as_spend=true AND c.amount<>0 OR c.ledger_type='spend' AND c.amount<>0 OR c.amount<0 AND
 (c.ledger_type IS NULL OR c.ledger_type NOT IN ('refund_clawback','adjustment','expiration','spend')
 OR c.ledger_type='adjustment' AND coalesce(c.source_type,'')<>'admin'
 AND coalesce(c.reason_code,'')<>'bill2_reserve' AND NOT pay_dispute_neutral_adjustment(c.id) -- PAY-D1 withdrawn-refund
 AND coalesce(c.idempotency_key,'') NOT LIKE 'admin_adjustment:%'
 AND coalesce(c.idempotency_key,'') NOT LIKE 'admin_credit_deduction:%')))
 THEN RAISE EXCEPTION 'PAY_REFUND_CONSUMPTION_OR_UNKNOWN'; END IF;
 IF EXISTS(SELECT 1 FROM subscription_credit_grants x WHERE x.user_id=o.user_id
  AND x.source_order_id IS DISTINCT FROM o.id AND (NOT upgraded OR x.subscription_id IS DISTINCT FROM old_sub.id))
 THEN RAISE EXCEPTION 'PAY_REFUND_GRANT_UNRESOLVED'; END IF;
 FOR g IN SELECT * FROM subscription_credit_grants WHERE source_order_id=o.id ORDER BY id FOR UPDATE LOOP
  grant_count:=grant_count+1;
  IF g.source_order_id IS DISTINCT FROM o.id OR g.subscription_id IS DISTINCT FROM s.id
  OR g.status IS DISTINCT FROM 'granted' OR g.accounting_state IS DISTINCT FROM 'trusted' OR g.consumed_amount<>0
  OR g.grant_snapshot IS DISTINCT FROM o.purchase_snapshot OR g.billing_cycle IS DISTINCT FROM o.billing_cycle
  OR g.grant_type IS DISTINCT FROM (CASE WHEN annual THEN 'annual_monthly_release' ELSE 'monthly_invoice' END)
  OR g.stripe_invoice_id IS DISTINCT FROM (CASE WHEN card THEN NULL ELSE p_terms->>'invoiceId' END)
  OR g.stripe_subscription_id IS DISTINCT FROM s.stripe_subscription_id
  OR (NOT annual AND (g.period_start IS DISTINCT FROM s.current_period_start OR g.period_end IS DISTINCT FROM s.current_period_end))
  OR annual AND (g.total_periods IS DISTINCT FROM 12 OR g.period_index IS NULL OR g.period_index NOT BETWEEN 1 AND 12
   OR g.grant_period_key IS DISTINCT FROM 'payment:'||o.id||':'||lpad(g.period_index::text,2,'0')
   OR g.idempotency_key IS DISTINCT FROM g.grant_period_key
   OR g.period_start IS DISTINCT FROM ((o.entitlement_start AT TIME ZONE 'UTC')+make_interval(months=>g.period_index-1)) AT TIME ZONE 'UTC'
   OR g.period_end IS DISTINCT FROM least(o.entitlement_end,((o.entitlement_start AT TIME ZONE 'UTC')
    +make_interval(months=>g.period_index)) AT TIME ZONE 'UTC') OR g.period_start>clock_timestamp()
   OR g.credits_granted IS DISTINCT FROM (o.purchase_snapshot->>'credits')::integer/12
    +(CASE WHEN g.period_index<=(o.purchase_snapshot->>'credits')::integer%12 THEN 1 ELSE 0 END))
  OR g.credits_granted<=0 OR NOT EXISTS(SELECT 1 FROM credit_transactions c WHERE c.id=g.credit_transaction_id
   AND c.user_id=o.user_id AND c.source_order_id=o.id AND c.ledger_type='grant' AND c.amount=g.credits_granted)
  THEN RAISE EXCEPTION 'PAY_REFUND_GRANT_UNRESOLVED'; END IF;
  total:=total+g.credits_granted;
 END LOOP;
 IF total<=0 OR total IS DISTINCT FROM (p_terms->>'credits')::bigint
 OR NOT annual AND total IS DISTINCT FROM (o.purchase_snapshot->>'credits')::bigint+(o.purchase_snapshot->>'bonus_credits')::bigint
 OR annual AND (coalesce((o.purchase_snapshot->>'bonus_credits')::bigint,-1)<>0
  OR grant_count<>(SELECT count(*) FROM generate_series(1,12) idx WHERE
   ((o.entitlement_start AT TIME ZONE 'UTC')+make_interval(months=>idx-1)) AT TIME ZONE 'UTC'<=clock_timestamp())
  OR grant_count<>(SELECT count(DISTINCT period_index) FROM subscription_credit_grants WHERE source_order_id=o.id))
 OR (SELECT credits FROM profiles WHERE id=o.user_id)<total THEN RAISE EXCEPTION 'PAY_REFUND_GRANT_UNRESOLVED'; END IF;
 -- Bind approval to every local financial row, without retaining personal content.
 witness:=jsonb_build_object('order',to_jsonb(o)-ARRAY['refund_approval','updated_at','metadata','checkout_request'],
  'subscription',to_jsonb(s)-ARRAY['metadata','updated_at'],'ticket',jsonb_build_object('id',t.id,'at',t.created_at),
  'ledger',(SELECT jsonb_agg(jsonb_build_array(id,amount,ledger_type,counts_as_spend,source_type,reason_code,
   source_order_id,idempotency_key,created_at) ORDER BY id) FROM credit_transactions WHERE user_id=o.user_id),
  'grants',(SELECT jsonb_agg(to_jsonb(x)-ARRAY['metadata','updated_at'] ORDER BY id) FROM subscription_credit_grants x WHERE user_id=o.user_id),
  'holds',(SELECT jsonb_agg(jsonb_build_array(id,operation_type,metadata->>'preDeductId') ORDER BY id)
   FROM billing_history WHERE user_id=o.user_id));
 IF upgraded THEN witness:=witness||jsonb_build_object('priorPro',
  jsonb_build_object('order',to_jsonb(prior)-ARRAY['metadata','updated_at'],
   'subscription',to_jsonb(old_sub)-ARRAY['metadata','updated_at'])); END IF;
 RETURN md5(witness::text);
END $function$;
COMMIT;
