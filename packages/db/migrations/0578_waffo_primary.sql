-- PAY-WAFFO. Existing callers retain the old admission contract. New service calls opt
-- into test billing only. Repeatable function definitions, no rewrites of historical cash.
-- Recovery: switch new sales to Stripe, retain settlement for outstanding subscriptions,
-- restore previous definitions by forward migration after reconciliation. Never delete sales.
-- pay_waffo_purchase_v2(uuid,text,uuid,text,text,text,text,text,bigint,text,jsonb,text,uuid)
CREATE OR REPLACE FUNCTION public.pay_waffo_purchase_v2(p_user uuid, p_item_type text, p_item uuid, p_cycle text, p_method text, p_offer text, p_merchant text, p_mode text, p_version bigint, p_terms text, p_digests jsonb, p_transition text, p_prior uuid, p_primary boolean)
 RETURNS payment_orders
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE actor public.profiles; intent public.payment_orders; product jsonb; ref public.payment_provider_refs;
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
    IF cents IS DISTINCT FROM (CASE WHEN product->>'level'='pro' THEN
        CASE p_cycle WHEN 'monthly' THEN 2900 ELSE 27900 END ELSE
        CASE p_cycle WHEN 'monthly' THEN 6900 ELSE 62100 END END)
      OR credits IS DISTINCT FROM (CASE product->>'level' WHEN 'pro' THEN 3480 ELSE 8970 END) THEN
      RAISE EXCEPTION 'PAY_WAFFO_CATALOG_NOT_READY' USING ERRCODE='23514';
    END IF;
    IF p_cycle='yearly' AND (product->>'yearly_credits')::integer IS DISTINCT FROM credits*12 THEN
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
    discount:=CASE actor.membership_level WHEN 'pro' THEN 95 ELSE 90 END;
    cents:=floor((product->>'price')::numeric*discount/100/10)::integer*10;
    credits:=(product->>'credits_amount')::integer;
    bonus:=coalesce((product->>'bonus_credits')::integer,0);
    IF ((product->>'price')::integer,credits,bonus) NOT IN ((990,990,0),(2990,2990,0),(9990,9990,1000)) THEN
      RAISE EXCEPTION 'PAY_WAFFO_CATALOG_NOT_READY' USING ERRCODE='23514';
    END IF;
  END IF;
  FOR ref IN SELECT * FROM payment_provider_refs r WHERE r.channel=selected_channel AND r.merchant_namespace=p_merchant
    AND r.mode=p_mode AND r.object_type='price' AND r.billing_cycle=p_cycle AND r.offer_kind=(CASE WHEN first_coupon THEN 'standard' WHEN p_offer='founder_renewal' THEN 'founder' ELSE p_offer END)
    AND r.is_current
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
REVOKE ALL ON FUNCTION public.pay_waffo_purchase_v2(uuid,text,uuid,text,text,text,text,text,bigint,text,jsonb,text,uuid,boolean) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.pay_waffo_purchase_v2(uuid,text,uuid,text,text,text,text,text,bigint,text,jsonb,text,uuid,boolean) TO service_role;
-- pay_waffo_admit_purchase(uuid,text,uuid,text,text,text,text,text,bigint,text,jsonb,text,uuid)
CREATE OR REPLACE FUNCTION public.pay_waffo_admit_purchase(p_user uuid, p_item_type text, p_item uuid, p_cycle text, p_method text, p_offer text, p_merchant text, p_mode text, p_version bigint, p_terms text, p_digests jsonb, p_transition text, p_prior uuid)
 RETURNS payment_orders
 LANGUAGE sql SECURITY DEFINER SET search_path TO 'public','pg_temp'
AS $function$
 SELECT public.pay_waffo_purchase_v2(p_user,p_item_type,p_item,p_cycle,p_method,p_offer,p_merchant,p_mode,
   p_version,p_terms,p_digests,p_transition,p_prior,false);
$function$;
-- pay_waffo_renew_subscription(uuid,text,text,integer,text,timestamp with time zone,timestamp with time zone,timestamp with time zone)
CREATE OR REPLACE FUNCTION public.pay_waffo_renew_subscription(p_subscription uuid, p_merchant text, p_payment text, p_amount integer, p_currency text, p_paid timestamp with time zone, p_start timestamp with time zone, p_end timestamp with time zone)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE s user_subscriptions; original payment_orders; prior payment_orders; o payment_orders; actor uuid;
 snapshot jsonb; cents integer; term text; expected_end timestamptz; anchor_at timestamp; month_index integer;
 i integer; n integer:=0; review boolean;
BEGIN
 SELECT user_id INTO actor FROM user_subscriptions WHERE id=p_subscription;
 PERFORM 1 FROM profiles WHERE id=actor FOR UPDATE;
 SELECT * INTO s FROM user_subscriptions WHERE id=p_subscription FOR UPDATE;
 IF s.id IS NULL OR s.payment_channel IS DISTINCT FROM 'waffo' OR s.payment_mode IS DISTINCT FROM 'test'
  OR s.merchant_namespace IS DISTINCT FROM p_merchant THEN RAISE EXCEPTION 'PAY_WAFFO_RENEW_SCOPE'; END IF;
 SELECT * INTO original FROM payment_orders WHERE subscription_id=s.id AND payment_method='card' AND purchase_action='checkout' AND auto_renew
  AND fulfilled_at IS NOT NULL ORDER BY entitlement_start,created_at LIMIT 1 FOR UPDATE;
 IF original.id IS NULL THEN RAISE EXCEPTION 'PAY_WAFFO_RENEW_SCOPE'; END IF;
 SELECT po.* INTO prior FROM payment_provider_refs r JOIN payment_orders po ON po.id=r.order_id
  WHERE r.channel='waffo' AND r.merchant_namespace=p_merchant AND r.mode='test' AND r.object_type='payment' AND r.external_id=p_payment;
 IF prior.id IS NOT NULL THEN
  IF prior.subscription_id IS DISTINCT FROM s.id OR prior.amount_total IS DISTINCT FROM p_amount
    OR prior.currency IS DISTINCT FROM p_currency OR prior.entitlement_start IS DISTINCT FROM p_start
    OR prior.entitlement_end IS DISTINCT FROM p_end OR prior.qualified_paid_at IS DISTINCT FROM p_paid THEN
   RAISE EXCEPTION 'PAY_WAFFO_RENEW_CONFLICT'; END IF;
  RETURN jsonb_build_object('state',CASE WHEN prior.fulfilled_at IS NOT NULL THEN 'fulfilled' ELSE 'review' END,'duplicate',true,'orderId',prior.id);
 END IF;
 cents:=CASE WHEN original.offer_kind IN ('founder','founder_renewal') THEN 49600
  WHEN original.offer_kind='gold_first30' THEN 6900 ELSE original.amount_total END;
 term:=CASE original.entitlement_term WHEN 'days30' THEN 'month' ELSE original.entitlement_term END;
 anchor_at:=(CASE original.entitlement_term WHEN 'days30' THEN original.entitlement_end ELSE original.entitlement_start END) AT TIME ZONE 'UTC';
 month_index:=(extract(year FROM p_start AT TIME ZONE 'UTC')::integer-extract(year FROM anchor_at)::integer)*12
   +extract(month FROM p_start AT TIME ZONE 'UTC')::integer-extract(month FROM anchor_at)::integer;
 expected_end:=(anchor_at+make_interval(months=>month_index+CASE term WHEN 'year' THEN 12 ELSE 1 END)) AT TIME ZONE 'UTC';
 IF p_start IS NULL OR p_end IS DISTINCT FROM expected_end OR p_start<original.entitlement_end
  OR p_start IS DISTINCT FROM (anchor_at+make_interval(months=>month_index)) AT TIME ZONE 'UTC'
  OR term='year' AND month_index%12<>0
  OR p_paid IS NULL OR p_paid>=p_end OR p_paid>clock_timestamp()+interval '5 minutes'
  -- In the sandbox a simulated charge is made today for the next full calendar period.
  -- Only append to a contiguous paid term. Never grant credits before the period starts.
  OR (original.purchase_snapshot->>'tax_behavior'='exclusive' AND p_start IS DISTINCT FROM s.current_period_end)
  OR (p_paid<p_start-interval '5 minutes' AND (original.purchase_snapshot->>'tax_behavior' IS DISTINCT FROM 'exclusive'
    OR original.qualified_paid_at IS NULL OR p_paid<original.qualified_paid_at OR p_start IS DISTINCT FROM s.current_period_end))
  OR p_amount IS DISTINCT FROM cents OR p_currency IS DISTINCT FROM 'usd'
  OR coalesce(p_payment,'') !~ '^[A-Za-z0-9_:-]{1,160}$'
  OR EXISTS(SELECT 1 FROM payment_orders WHERE subscription_id=s.id AND payment_status='paid'
    AND entitlement_start<p_end AND entitlement_end>p_start) THEN RAISE EXCEPTION 'PAY_WAFFO_RENEW_CONFLICT'; END IF;
 snapshot:=original.purchase_snapshot||jsonb_build_object('price',(cents::numeric/100)::numeric(20,2)::text);
 review:=s.status='canceled' OR s.cancel_at_period_end='true'
  OR EXISTS(SELECT 1 FROM payment_disputes WHERE subscription_id=s.id AND freeze_state='frozen')
  OR s.method_cancel_requested_at IS NOT NULL OR s.credit_release_terminated_at IS NOT NULL
  OR EXISTS(SELECT 1 FROM account_erasure_requests WHERE profile_id=actor)
  OR NOT EXISTS(SELECT 1 FROM profiles WHERE id=actor AND status='active' AND is_deleted='false');
 INSERT INTO payment_orders(user_id,item_type,item_id,billing_cycle,amount_total,currency,mode,status,payment_status,
  payment_channel,merchant_namespace,payment_mode,purchase_request_id,purchase_payload_hash,purchase_snapshot,
  price_ref_id,purchase_action,purchase_membership_level,payment_method,auto_renew,entitlement_term,routing_version,
  terms_version,terms_accepted_at,offer_kind,qualification_state,subscription_id,source_order_id,qualified_paid_at,
  entitlement_start,entitlement_end,fulfilled_at,payment_amount_facts,method_review_reason)
 VALUES(actor,'membership_plan',original.item_id,original.billing_cycle,cents,'usd','subscription',
  CASE WHEN review THEN 'pending' ELSE 'completed' END,'paid','waffo',p_merchant,'test',gen_random_uuid(),
  encode(extensions.digest(p_payment,'sha256'),'hex'),snapshot,original.price_ref_id,'checkout',original.purchase_membership_level,
  'card',true,term,original.routing_version,original.terms_version,original.terms_accepted_at,
  CASE WHEN original.offer_kind IN ('founder','founder_renewal') THEN 'founder_renewal' ELSE 'standard' END,
  CASE WHEN review THEN 'review' ELSE 'sold' END,s.id,original.id,p_paid,p_start,p_end,
  CASE WHEN NOT review THEN clock_timestamp() END,jsonb_build_array(jsonb_build_object('kind','paid','amount',
  (cents::numeric/100)::numeric(20,2)::text,'currency','usd','unit','major','evidence_ref',p_payment)),
  CASE WHEN review THEN 'unexpected_renewal' END) RETURNING * INTO o;
 INSERT INTO payment_provider_refs(channel,merchant_namespace,mode,object_type,external_id,order_id)
 VALUES('waffo',p_merchant,'test','payment',p_payment,o.id);
 IF review THEN RETURN jsonb_build_object('state','review','orderId',o.id,'refundRequired',true); END IF;
 UPDATE user_subscriptions SET current_period_start=CASE WHEN p_start>clock_timestamp()
  THEN current_period_start ELSE p_start END,current_period_end=p_end,founder_failed_at=NULL
  WHERE id=s.id AND current_period_end<p_end;
 FOR i IN 1..CASE original.billing_cycle WHEN 'yearly' THEN 12 ELSE 1 END LOOP n:=n+pay_waffo_grant_period(o.id,i); END LOOP;
 IF p_start<=clock_timestamp() AND p_end>clock_timestamp() THEN
  UPDATE profiles SET membership_level=CASE WHEN membership_level='gold' OR original.purchase_membership_level='gold'
    THEN 'gold' ELSE original.purchase_membership_level END WHERE id=actor;
 END IF;
 RETURN jsonb_build_object('state','fulfilled','orderId',o.id,'credits',n,'duplicate',false);
END $function$;

-- Bind the charge to its original product and normalize provider clock drift against
-- the first paid UTC calendar anchor. A different payment for the same period still
-- hits the locked overlap check in pay_waffo_renew_subscription.
CREATE OR REPLACE FUNCTION public.pay_waffo_apply_charge(p_order uuid, p_merchant text, p_checkout text,
 p_payment text, p_method text, p_amount integer, p_currency text, p_paid_at timestamptz,
 p_start timestamptz, p_end timestamptz, p_review text, p_provider text, p_product text,
 p_period integer, p_tax integer)
 RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public','pg_temp'
AS $function$
DECLARE o payment_orders; result jsonb; anchor_ timestamp; m integer; n integer;
 start_ timestamptz; end_ timestamptz; target uuid;
BEGIN
 PERFORM pay_dispute_lock(p_merchant||':test:'||p_payment,NULL);
 PERFORM 1 FROM profiles WHERE id=(SELECT user_id FROM payment_orders WHERE id=p_order) FOR UPDATE;
 SELECT * INTO o FROM payment_orders WHERE id=p_order FOR UPDATE;
 IF o.id IS NULL OR o.payment_channel IS DISTINCT FROM 'waffo' OR o.payment_mode IS DISTINCT FROM 'test'
  OR o.merchant_namespace IS DISTINCT FROM p_merchant OR p_tax IS NULL OR p_tax<0
  OR o.purchase_snapshot->>'tax_behavior' IS DISTINCT FROM 'exclusive'
  OR NOT EXISTS(SELECT 1 FROM payment_provider_refs WHERE id=o.price_ref_id AND external_id=p_product
    AND object_type='price' AND mode='test' AND merchant_namespace=p_merchant AND channel='waffo')
 THEN RAISE EXCEPTION 'PAY_WAFFO_PAYMENT_SCOPE'; END IF;
 IF NOT o.auto_renew AND p_period IS NULL AND p_provider IS NULL THEN
  result:=pay_failover_fulfill(o.id,p_merchant,p_checkout,p_payment,p_method,p_amount,p_currency,p_paid_at,p_start,p_end,p_review);
 ELSIF o.auto_renew AND p_method='card' AND p_provider IS NOT NULL AND p_period BETWEEN 1 AND 1200
    AND p_start IS NOT NULL AND p_end IS NOT NULL AND p_review IS NULL THEN
  n:=CASE o.billing_cycle WHEN 'yearly' THEN 12 ELSE 1 END;
  m:=(p_period-1)*n;
  anchor_:=(CASE WHEN p_period=1 THEN p_start ELSE o.entitlement_start END) AT TIME ZONE 'UTC';
  start_:=(anchor_+make_interval(months=>m)) AT TIME ZONE 'UTC';
  end_:=(anchor_+make_interval(months=>m+n)) AT TIME ZONE 'UTC';
  IF anchor_ IS NULL OR abs(extract(epoch from p_start-start_))>300
    OR abs(extract(epoch from p_end-end_))>300 THEN RAISE EXCEPTION 'PAY_WAFFO_TERM_INVALID'; END IF;
  IF p_period=1 THEN
   result:=pay_waffo_fulfill_payment(o.id,p_merchant,p_checkout,p_payment,p_amount,p_currency,p_paid_at,p_provider,start_,end_);
  ELSE
   IF NOT EXISTS(SELECT 1 FROM payment_provider_refs WHERE channel='waffo' AND mode='test'
     AND merchant_namespace=p_merchant AND object_type='subscription' AND subscription_id=o.subscription_id
     AND external_id=p_provider) THEN RAISE EXCEPTION 'PAY_WAFFO_RENEW_SCOPE'; END IF;
   result:=pay_waffo_renew_subscription(o.subscription_id,p_merchant,p_payment,p_amount,p_currency,p_paid_at,start_,end_);
  END IF;
 ELSE RAISE EXCEPTION 'PAY_WAFFO_PAYMENT_SCOPE'; END IF;
 IF result->>'state'='fulfilled' THEN
  target:=coalesce((result->>'orderId')::uuid,o.id);
  IF NOT EXISTS(SELECT 1 FROM payment_provider_refs WHERE order_id=target AND channel='waffo'
   AND merchant_namespace=p_merchant AND mode='test' AND object_type='payment' AND external_id=p_payment)
   THEN RAISE EXCEPTION 'PAY_WAFFO_PAYMENT_SCOPE'; END IF;
  UPDATE payment_orders SET payment_amount_facts=payment_amount_facts||jsonb_build_array(jsonb_build_object(
   'kind','tax','amount',(p_tax::numeric/100)::numeric(20,2)::text,'currency','usd','unit','major','evidence_ref',p_payment))
   WHERE id=target AND NOT EXISTS(SELECT 1 FROM jsonb_array_elements(payment_amount_facts) x WHERE x->>'kind'='tax');
  IF NOT EXISTS(SELECT 1 FROM payment_orders po, jsonb_array_elements(po.payment_amount_facts) x
   WHERE po.id=target AND x->>'kind'='tax' AND x->>'evidence_ref'=p_payment AND (x->>'amount')::numeric*100=p_tax)
   THEN RAISE EXCEPTION 'PAY_WAFFO_TAX_CONFLICT'; END IF;
 END IF;
 RETURN result;
END $function$;
REVOKE ALL ON FUNCTION public.pay_waffo_apply_charge(uuid,text,text,text,text,integer,text,timestamptz,timestamptz,timestamptz,text,text,text,integer,integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.pay_waffo_apply_charge(uuid,text,text,text,text,integer,text,timestamptz,timestamptz,timestamptz,text,text,text,integer,integer) TO service_role;
-- pay_failover_dispute_observed(uuid,text,text,text,text,integer,text,timestamp with time zone)
CREATE OR REPLACE FUNCTION public.pay_failover_dispute_observed(p_order uuid, p_merchant text, p_mode text, p_payment text, p_dispute text, p_amount integer, p_currency text, p_observed_at timestamp with time zone)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE o payment_orders; d payment_disputes; key_ text;
BEGIN
 IF coalesce(p_payment,'') !~ '^PAY_[A-Za-z0-9_-]{1,156}$'
  OR coalesce(p_dispute,'') !~ '^[A-Za-z0-9_:-]{1,160}$'
  OR p_observed_at IS NULL OR p_observed_at>clock_timestamp()+interval '5 minutes' THEN
  RAISE EXCEPTION 'PAY_FAILOVER_DISPUTE_INVALID'; END IF;
 key_:=p_merchant||':'||p_mode||':'||p_payment;
 -- Canonical payment, then profile/order: same lock order as fulfillment and refunds.
 PERFORM pay_dispute_lock(key_,NULL);
 PERFORM 1 FROM profiles WHERE id=(SELECT user_id FROM payment_orders WHERE id=p_order) FOR UPDATE;
 SELECT * INTO o FROM payment_orders WHERE id=p_order FOR UPDATE;
 IF o.id IS NULL OR o.payment_channel IS DISTINCT FROM 'waffo' OR o.payment_mode IS DISTINCT FROM p_mode
  OR o.merchant_namespace IS DISTINCT FROM p_merchant OR NOT (o.mode='payment' AND o.auto_renew=false OR o.mode='subscription' AND o.auto_renew
    AND o.payment_mode='test' AND o.payment_method='card') OR o.qualified_paid_at IS NULL
  OR p_amount IS NOT NULL AND (p_amount<=0 OR p_currency=o.currency AND p_amount>o.amount_total)
  OR p_currency IS NOT NULL AND p_currency !~ '^[a-z]{3}$'
  OR o.dispute_payment_key IS NOT NULL AND o.dispute_payment_key IS DISTINCT FROM key_
  OR NOT EXISTS(SELECT 1 FROM payment_provider_refs WHERE channel='waffo' AND merchant_namespace=p_merchant
    AND mode=p_mode AND order_id=o.id AND object_type='payment' AND external_id=p_payment) THEN
  RAISE EXCEPTION 'PAY_FAILOVER_DISPUTE_SCOPE'; END IF;
 UPDATE payment_orders SET dispute_payment_key=key_ WHERE id=o.id AND dispute_payment_key IS NULL;
 INSERT INTO payment_disputes(provider,merchant_namespace,mode,provider_dispute_id,payment_key,
  provider_charge_id,provider_payment_intent_id,original_payment_at,last_event_at,order_id,subscription_id,
  amount,currency,reason,status,opened_at,renewal_stop_state)
 VALUES('waffo',p_merchant,p_mode,p_dispute,key_,p_payment,p_payment,o.qualified_paid_at,p_observed_at,
  o.id,o.subscription_id,p_amount,p_currency,'waffo_chargeback_observed','under_review',p_observed_at,CASE WHEN o.auto_renew THEN 'pending' ELSE 'not_applicable' END)
 ON CONFLICT ON CONSTRAINT payment_disputes_identity DO NOTHING;
 SELECT * INTO d FROM payment_disputes WHERE merchant_namespace=p_merchant AND mode=p_mode
  AND provider_dispute_id=p_dispute FOR UPDATE;
 IF d.provider IS DISTINCT FROM 'waffo' OR d.order_id IS DISTINCT FROM o.id OR d.payment_key IS DISTINCT FROM key_
  OR d.amount IS NOT NULL AND p_amount IS NOT NULL AND d.amount IS DISTINCT FROM p_amount
  OR d.currency IS NOT NULL AND p_currency IS NOT NULL AND d.currency IS DISTINCT FROM p_currency THEN
  RAISE EXCEPTION 'PAY_FAILOVER_DISPUTE_IDENTITY_CONFLICT'; END IF;
 UPDATE payment_disputes SET last_event_at=greatest(last_event_at,p_observed_at),amount=coalesce(amount,p_amount),currency=coalesce(currency,p_currency) WHERE id=d.id;
 PERFORM pay_dispute_freeze(d.id);
 -- Missing supplier cash facts never prevent a conservative source hold or pretend a full loss.
 UPDATE payment_disputes SET source_review_required=true WHERE id=d.id
  AND (amount IS NULL OR currency IS NULL OR currency IS DISTINCT FROM o.currency);
 PERFORM pay_dispute_evidence(o.id);
 RETURN (SELECT to_jsonb(x) FROM payment_disputes x WHERE id=d.id);
END $function$;
-- pay_common_package_refund_quote(uuid,uuid,uuid,jsonb,text,text)
CREATE OR REPLACE FUNCTION public.pay_common_package_refund_quote(p_actor uuid, p_order uuid, p_ticket uuid, p_cash jsonb, p_fee text, p_fee_evidence text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE o payment_orders; t tickets; total integer; fee integer; result jsonb; paid_at timestamptz; tax integer:=0;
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
 IF total IS NULL OR total<0 OR total=0 AND (
     o.item_type IS DISTINCT FROM 'membership_plan' OR o.method_transition IS DISTINCT FROM 'wallet_renewal'
     OR o.entitlement_start IS NULL OR o.entitlement_start<=clock_timestamp()
     OR EXISTS(SELECT 1 FROM subscription_credit_grants WHERE source_order_id=o.id)
     OR EXISTS(SELECT 1 FROM credit_transactions WHERE source_order_id=o.id AND amount<>0))
   -- Method orders (card / wallet, 0211) grant the pack under 'method-package:' and carry no grantedCredits.
   OR (o.payment_method IS NULL AND ((SELECT count(*) FROM credit_transactions c WHERE c.user_id=o.user_id
     AND c.source_order_id=o.id AND c.amount=total AND c.idempotency_key='pay-common:package:'||o.id::text)<>1
     OR total IS DISTINCT FROM (o.metadata->>'grantedCredits')::integer))
   OR (o.item_type='credit_package' AND o.payment_method IS NOT NULL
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

CREATE OR REPLACE FUNCTION public.pay_waffo_sync_stop(p_merchant text,p_provider text,p_status text)
 RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public','pg_temp'
AS $function$
DECLARE sub_id uuid;
BEGIN
 IF coalesce(p_status,'') NOT IN ('past_due','canceling','canceled') THEN RAISE EXCEPTION 'PAY_WAFFO_CANCEL_CONFLICT'; END IF;
 SELECT subscription_id INTO sub_id FROM payment_provider_refs WHERE channel='waffo' AND mode='test'
   AND object_type='subscription' AND merchant_namespace=p_merchant AND external_id=p_provider;
 IF sub_id IS NULL THEN RETURN false; END IF;
 PERFORM 1 FROM profiles WHERE id=(SELECT user_id FROM user_subscriptions WHERE id=sub_id) FOR UPDATE;
 IF p_status='past_due' THEN
  -- Keep the owner's seven-day founder window anchored to the unpaid boundary.
  -- No change to paid time, credits, or the independent 24-hour access grace.
  UPDATE user_subscriptions SET founder_failed_at=coalesce(founder_failed_at,current_period_end)
   WHERE id=sub_id AND payment_channel='waffo' AND payment_mode='test' AND merchant_namespace=p_merchant
    AND method_cancel_requested_at IS NULL AND cancel_at_period_end='false' AND current_period_end<=now()+interval '5 minutes'
    AND EXISTS(SELECT 1 FROM payment_orders WHERE subscription_id=sub_id AND offer_kind IN ('founder','founder_renewal')
      AND fulfilled_at IS NOT NULL);
  RETURN true;
 END IF;
 UPDATE user_subscriptions SET cancel_at_period_end='true',method_cancel_confirmed_at=coalesce(method_cancel_confirmed_at,now()),
   status=CASE WHEN p_status='canceled' AND current_period_end<=now() THEN 'canceled' ELSE status END
   WHERE id=sub_id AND payment_channel='waffo' AND payment_mode='test' AND merchant_namespace=p_merchant;
 IF NOT FOUND THEN RAISE EXCEPTION 'PAY_WAFFO_CANCEL_CONFLICT'; END IF;
 UPDATE payment_disputes SET renewal_stop_state='confirmed' WHERE provider='waffo' AND mode='test'
   AND merchant_namespace=p_merchant AND subscription_id=sub_id AND renewal_stop_state IN ('pending','manual');
 RETURN true;
END $function$;
REVOKE ALL ON FUNCTION public.pay_waffo_sync_stop(text,text,text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.pay_waffo_sync_stop(text,text,text) TO service_role;

-- Release prepaid monthly card credits only when the paid month starts.
CREATE OR REPLACE FUNCTION public.pay_waffo_release_due(p_limit integer DEFAULT 100)
 RETURNS integer
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE row record; i integer; n integer:=0;
BEGIN
 IF p_limit<1 OR p_limit>500 THEN RAISE EXCEPTION 'PAY_WAFFO_LIMIT_INVALID'; END IF;
 FOR row IN SELECT o.id,o.billing_cycle FROM payment_orders o JOIN user_subscriptions s ON s.id=o.subscription_id
   WHERE o.payment_method IS NOT NULL AND pay_method_mode_allowed(o.payment_channel,o.payment_mode) AND (o.billing_cycle='yearly' OR o.billing_cycle='monthly' AND (o.method_transition='wallet_renewal'
     OR (o.payment_channel='waffo' AND o.payment_mode='test' AND o.auto_renew
       AND o.purchase_snapshot->>'tax_behavior'='exclusive')))
   AND o.payment_status='paid' AND o.status='completed' AND o.fulfilled_at IS NOT NULL
   AND s.credit_release_terminated_at IS NULL
   AND EXISTS(SELECT 1 FROM profiles p WHERE p.id=o.user_id AND p.status='active' AND p.is_deleted='false')
   AND NOT EXISTS(SELECT 1 FROM account_erasure_requests WHERE profile_id=o.user_id) AND EXISTS(SELECT 1 FROM generate_series(1,CASE o.billing_cycle WHEN 'yearly' THEN 12 ELSE 1 END) idx
     WHERE ((o.entitlement_start AT TIME ZONE 'UTC')+make_interval(months=>idx-1)) AT TIME ZONE 'UTC'<=pay_stripe_test_clock_now(o.id)
     AND NOT EXISTS(SELECT 1 FROM subscription_credit_grants g WHERE g.source_order_id=o.id AND (g.period_index=idx OR o.billing_cycle='monthly'
       AND g.grant_period_key='payment:'||o.id::text||':01')))
   ORDER BY o.entitlement_start,o.id LIMIT p_limit LOOP
  FOR i IN 1..CASE row.billing_cycle WHEN 'yearly' THEN 12 ELSE 1 END LOOP n:=n+pay_waffo_grant_period(row.id,i); END LOOP;
 END LOOP;
 RETURN n;
END $function$;
