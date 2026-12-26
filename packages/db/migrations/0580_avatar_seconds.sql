-- Avatar seconds are not fungible with model credits. Only completed payment events can issue lots.
BEGIN;
SET LOCAL lock_timeout='5s';
CREATE TABLE IF NOT EXISTS public.avatar_lots(
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(), actor_id uuid NOT NULL, order_id uuid NOT NULL,
 period integer NOT NULL CHECK(period BETWEEN 0 AND 12), -- 0 = purchased pack
 starts timestamptz NOT NULL, ends timestamptz NOT NULL CHECK(ends>starts),
 issued integer NOT NULL CHECK(issued IN(600,1800)), revoked timestamptz,
 UNIQUE(order_id,period)
);
CREATE INDEX IF NOT EXISTS avatar_lot_owner ON public.avatar_lots(actor_id,ends);
CREATE TABLE IF NOT EXISTS public.avatar_spends(
 intent uuid PRIMARY KEY, actor_id uuid NOT NULL, quality text NOT NULL CHECK(quality IN ('turbo','pro')),
 seconds integer NOT NULL CHECK(seconds>0), phase text NOT NULL CHECK(phase IN ('held','sent','unknown','released','settled')),
 receipt uuid UNIQUE, charged integer CHECK(charged BETWEEN 0 AND seconds),
 created_at timestamptz NOT NULL DEFAULT clock_timestamp(), updated_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE INDEX IF NOT EXISTS avatar_spend_owner ON public.avatar_spends(actor_id);
CREATE TABLE IF NOT EXISTS public.avatar_allocations(
 intent uuid NOT NULL REFERENCES public.avatar_spends, lot uuid NOT NULL REFERENCES public.avatar_lots,
 reserved integer NOT NULL CHECK(reserved>0), charged integer CHECK(charged BETWEEN 0 AND reserved),
 PRIMARY KEY(intent,lot)
);
CREATE INDEX IF NOT EXISTS avatar_allocation_balance ON public.avatar_allocations(lot);
ALTER TABLE public.avatar_lots ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.avatar_spends ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.avatar_allocations ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.avatar_lots,public.avatar_spends,public.avatar_allocations FROM PUBLIC,anon,authenticated,service_role;
GRANT SELECT ON public.avatar_lots,public.avatar_spends,public.avatar_allocations TO service_role;

-- Project expiring amounts from immutable grants. No midnight job or carry-over on a late reversal.
CREATE OR REPLACE FUNCTION public.avatar_balance(p_actor uuid)
RETURNS TABLE(lot uuid,pack boolean,expires timestamptz,available integer)
LANGUAGE sql STABLE SET search_path=public,pg_temp AS $$
 SELECT l.id,l.period=0,l.ends,l.issued-coalesce((
   SELECT sum(coalesce(a.charged,a.reserved)) FROM avatar_allocations a WHERE a.lot=l.id
 ),0)::int
 FROM avatar_lots l WHERE l.actor_id=p_actor AND l.revoked IS NULL
 AND l.starts<=statement_timestamp() AND l.ends>statement_timestamp()
 AND NOT EXISTS(SELECT FROM payment_orders o WHERE o.id=l.order_id AND
   (o.payment_status IS DISTINCT FROM 'paid' OR o.status IS DISTINCT FROM 'completed'
    OR coalesce(o.refund_approval->>'status','') IN ('dispatching','pending','review_required','succeeded')
    OR pay_dispute_order_frozen(o.id)))
$$;

-- Internal only. Called by the monthly release and paid pack triggers.
CREATE OR REPLACE FUNCTION public.avatar_issue(p_actor uuid,p_order uuid,p_period integer,p_from timestamptz,p_until timestamptz,p_seconds integer)
RETURNS void LANGUAGE plpgsql SET search_path=public,pg_temp SET timezone='UTC' AS $$
BEGIN
 PERFORM 1 FROM profiles WHERE id=p_actor FOR UPDATE;
 IF NOT FOUND THEN RAISE EXCEPTION 'AVATAR_ACCOUNT'; END IF;
 IF p_period=0 THEN
   IF p_seconds<>600 THEN RAISE EXCEPTION 'AVATAR_PACK_INVALID'; END IF;
   p_until:=p_from+interval '12 months';
 END IF;
 INSERT INTO avatar_lots(actor_id,order_id,period,starts,ends,issued)
 VALUES(p_actor,p_order,p_period,p_from,p_until,p_seconds) ON CONFLICT(order_id,period) DO NOTHING;
 IF NOT FOUND AND NOT EXISTS(SELECT FROM avatar_lots WHERE order_id=p_order AND period=p_period AND actor_id=p_actor
   AND starts=p_from AND ends=p_until AND issued=p_seconds) THEN RAISE EXCEPTION 'AVATAR_GRANT_CONFLICT'; END IF;
END $$;
REVOKE ALL ON FUNCTION public.avatar_issue(uuid,uuid,integer,timestamptz,timestamptz,integer) FROM PUBLIC,anon,authenticated,service_role;

CREATE OR REPLACE FUNCTION public.avatar_hold(p_actor uuid,p_intent uuid,p_quality text,p_duration integer,p_confirmed integer)
RETURNS text LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE need integer; j avatar_spends; b record; n integer;
BEGIN
 need:=p_duration*CASE p_quality WHEN 'turbo' THEN 1 WHEN 'pro' THEN 2 END;
 IF need IS NULL OR need<=0 OR p_confirmed IS DISTINCT FROM need THEN RAISE EXCEPTION 'AVATAR_CONFIRM'; END IF;
 PERFORM 1 FROM profiles WHERE id=p_actor AND status='active' AND is_deleted::text='false' FOR UPDATE;
 IF NOT FOUND THEN RAISE EXCEPTION 'AVATAR_ACCOUNT'; END IF;
 SELECT * INTO j FROM avatar_spends WHERE intent=p_intent;
 IF FOUND THEN
   IF (j.actor_id,j.quality,j.seconds) IS DISTINCT FROM (p_actor,p_quality,need) THEN RAISE EXCEPTION 'AVATAR_CONFLICT'; END IF;
   RETURN j.phase;
 END IF;
 IF NOT EXISTS(SELECT FROM system_settings WHERE 'pricing_v2_enabled'=key AND value='true'::jsonb)
 THEN RAISE EXCEPTION 'AVATAR_DISABLED'; END IF;
 INSERT INTO avatar_spends(intent,actor_id,quality,seconds,phase) VALUES(p_intent,p_actor,p_quality,need,'held');
 FOR b IN SELECT * FROM avatar_balance(p_actor) WHERE available>0 ORDER BY pack,expires,lot LOOP
   n:=least(need,b.available);
   INSERT INTO avatar_allocations(intent,lot,reserved) VALUES(p_intent,b.lot,n);
   need:=need-n;
   EXIT WHEN need=0;
 END LOOP;
 IF need>0 THEN RAISE EXCEPTION 'AVATAR_INSUFFICIENT'; END IF;
 RETURN 'held';
END $$;
-- Only the caller receiving dispatch=true may contact the provider. Unknown jobs require a verified outcome.
CREATE OR REPLACE FUNCTION public.avatar_transition(p_actor uuid,p_intent uuid,p_action text,p_duration integer DEFAULT NULL,p_receipt uuid DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE j avatar_spends; b record; remaining integer; send boolean:=false; n integer;
BEGIN
 PERFORM 1 FROM profiles WHERE id=p_actor FOR UPDATE;
 SELECT * INTO STRICT j FROM avatar_spends WHERE actor_id=p_actor AND intent=p_intent FOR UPDATE;
 IF p_action='send' AND j.phase='held' THEN
   IF NOT EXISTS(SELECT FROM profiles WHERE id=p_actor AND status='active' AND is_deleted::text='false')
      OR NOT EXISTS(SELECT FROM system_settings WHERE 'pricing_v2_enabled'=key AND value='true'::jsonb)
      OR EXISTS(SELECT FROM avatar_allocations a WHERE a.intent=p_intent AND NOT EXISTS(
        SELECT FROM avatar_balance(p_actor) b1 WHERE b1.lot=a.lot)) THEN RAISE EXCEPTION 'AVATAR_BLOCKED'; END IF;
   send:=true; j.phase:='sent';
 ELSIF p_action='timeout' AND j.phase='sent' THEN j.phase:='unknown';
 ELSIF p_action IN ('success','failure') THEN
   remaining:=CASE WHEN p_action='failure' THEN 0 ELSE p_duration*CASE j.quality WHEN 'pro' THEN 2 ELSE 1 END END;
   IF remaining IS NULL OR remaining>j.seconds OR (p_action='success' AND remaining<=0)
     OR (j.phase='held' AND p_action='success') OR (j.phase<>'held' AND j.charged IS NULL AND p_receipt IS NULL)
     THEN RAISE EXCEPTION 'AVATAR_EVIDENCE_OR_LIMIT'; END IF;
   IF j.charged IS NOT NULL THEN
     IF (j.charged,j.receipt) IS DISTINCT FROM (remaining,p_receipt) THEN RAISE EXCEPTION 'AVATAR_CONFLICT'; END IF;
     RETURN jsonb_build_object('phase',j.phase,'dispatch',false);
   END IF;
   j.phase:=CASE p_action WHEN 'success' THEN 'settled' ELSE 'released' END;
   j.receipt:=p_receipt; j.charged:=remaining;
   FOR b IN SELECT a.* FROM avatar_allocations a JOIN avatar_lots l ON l.id=a.lot
     WHERE a.intent=p_intent ORDER BY l.period=0,l.ends,l.id LOOP
     n:=least(remaining,b.reserved);
     UPDATE avatar_allocations SET charged=n WHERE lot=b.lot AND intent=p_intent;
     remaining:=remaining-n;
   END LOOP;
 ELSIF p_action IS NULL OR p_action NOT IN ('send','timeout') THEN RAISE EXCEPTION 'AVATAR_ACTION';
 ELSE RETURN jsonb_build_object('phase',j.phase,'dispatch',false);
 END IF;
 UPDATE avatar_spends SET phase=j.phase,charged=j.charged,receipt=j.receipt,updated_at=clock_timestamp() WHERE intent=p_intent;
 RETURN jsonb_build_object('phase',j.phase,'dispatch',send);
END $$;
REVOKE ALL ON FUNCTION public.avatar_balance(uuid),public.avatar_hold(uuid,uuid,text,integer,integer),
 public.avatar_transition(uuid,uuid,text,integer,uuid) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.avatar_balance(uuid),public.avatar_hold(uuid,uuid,text,integer,integer),
 public.avatar_transition(uuid,uuid,text,integer,uuid) TO service_role;

CREATE OR REPLACE FUNCTION public.avatar_period_grant() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER
 SET search_path=public,pg_temp AS $$
DECLARE o payment_orders; n int;
BEGIN
 SELECT * INTO o FROM payment_orders WHERE id=NEW.source_order_id;
 IF o.purchase_snapshot->>'pricingVersion' IS DISTINCT FROM '2' THEN RETURN NEW; END IF;
 n:=CASE NEW.credits_granted WHEN 10000 THEN 600 WHEN 30000 THEN 1800 END;
 IF n IS NULL OR n IS DISTINCT FROM (o.purchase_snapshot->>'avatarSeconds')::int OR NEW.user_id<>o.user_id
  OR o.item_type<>'membership_plan' THEN RAISE EXCEPTION 'AVATAR_PERIOD_INVALID'; END IF;
 -- Stripe can insert the grant before marking this invoice's checkout paid in the same transaction.
 IF o.payment_channel='stripe' AND o.payment_status='unpaid' AND NEW.stripe_invoice_id IS NOT NULL
   AND o.stripe_invoice_id=NEW.stripe_invoice_id THEN RETURN NEW; END IF;
 IF o.payment_status IS DISTINCT FROM 'paid' THEN RAISE EXCEPTION 'AVATAR_PERIOD_INVALID'; END IF;
 PERFORM avatar_issue(NEW.user_id,o.id,coalesce(NEW.period_index,1),NEW.period_start,NEW.period_end,n);
 RETURN NEW;
END $$;
CREATE OR REPLACE TRIGGER avatar_period_grant AFTER INSERT ON public.subscription_credit_grants
 FOR EACH ROW WHEN (NEW.source_order_id IS NOT NULL) EXECUTE FUNCTION public.avatar_period_grant();

CREATE OR REPLACE FUNCTION public.avatar_payment_event() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER
 SET search_path=public,pg_temp AS $$
DECLARE g subscription_credit_grants;
BEGIN
 IF NEW.payment_status='refunded' OR NEW.refund_approval->>'status'='succeeded' OR NEW.status='refunded' THEN
   PERFORM 1 FROM profiles WHERE id=NEW.user_id FOR UPDATE;
   UPDATE avatar_lots SET revoked=clock_timestamp() WHERE order_id=NEW.id AND revoked IS NULL;
 ELSIF TG_OP='UPDATE' AND OLD.payment_status='unpaid' AND NEW.payment_status='paid'
   AND NEW.payment_channel='stripe' AND NEW.item_type='membership_plan' AND NEW.stripe_invoice_id IS NOT NULL THEN
   -- Only the already validated grant for this exact invoice. Checkout-first uses avatar_period_grant directly.
   FOR g IN SELECT * FROM subscription_credit_grants WHERE source_order_id=NEW.id AND user_id=NEW.user_id
     AND stripe_invoice_id=NEW.stripe_invoice_id AND status='granted' LOOP
     PERFORM avatar_issue(g.user_id,NEW.id,coalesce(g.period_index,1),g.period_start,g.period_end,
       (NEW.purchase_snapshot->>'avatarSeconds')::int);
   END LOOP;
 ELSIF NEW.purchase_snapshot->>'packKind'='avatar' AND NEW.status='completed' AND NEW.payment_status='paid'
   AND NEW.qualification_state='sold' AND NEW.fulfilled_at IS NOT NULL THEN
   IF NEW.purchase_snapshot->>'credits' IS DISTINCT FROM '0' OR NEW.purchase_snapshot->>'bonus_credits' IS DISTINCT FROM '0'
      OR NEW.purchase_snapshot->>'avatarSeconds' IS DISTINCT FROM '600' THEN RAISE EXCEPTION 'AVATAR_PACK_INVALID'; END IF;
   PERFORM avatar_issue(NEW.user_id,NEW.id,0,NEW.qualified_paid_at,NULL,600);
 END IF;
 RETURN NEW;
END $$;
CREATE OR REPLACE TRIGGER avatar_payment_event AFTER INSERT OR UPDATE ON public.payment_orders
 FOR EACH ROW WHEN (NEW.purchase_snapshot->>'pricingVersion'='2') EXECUTE FUNCTION public.avatar_payment_event();

-- Keep financial evidence, prevent unstarted dispatch and revoke unused entitlements on account closure.
CREATE OR REPLACE FUNCTION public.avatar_erasure() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER
 SET search_path=public,pg_temp AS $$
DECLARE item record;
BEGIN
 FOR item IN SELECT intent FROM avatar_spends WHERE actor_id=NEW.id AND phase='held' LOOP
   PERFORM avatar_transition(NEW.id,item.intent,'failure');
 END LOOP;
 UPDATE avatar_lots SET revoked=clock_timestamp() WHERE actor_id=NEW.id AND revoked IS NULL;
 RETURN NEW;
END $$;
CREATE OR REPLACE TRIGGER avatar_erasure AFTER UPDATE OF status ON public.profiles FOR EACH ROW
 WHEN (NEW.status='deleted' AND NEW.status IS DISTINCT FROM OLD.status) EXECUTE FUNCTION public.avatar_erasure();
REVOKE ALL ON FUNCTION public.avatar_erasure(),public.avatar_period_grant(),public.avatar_payment_event() FROM PUBLIC,anon,authenticated;
COMMIT;
