-- Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved.
-- ANALYTICS-A7S (Owner 2026-12-14: payments are reported to A7s from the server where they are delivered, with the
-- browser's A7s visitor id read once at checkout). The id rides the existing per-order statistics hand-off of 0280
-- (analytics_checkout_ids) instead of a new table (AGENTS §5): the same consent-withdrawal check, the same 45-minute
-- window, the same take-and-clear at fulfilment and the same account-erasure deletes already cover it.
--   * analytics_checkout_ids gains a7s_visitor (32 lowercase hex, A7s's own format; nothing else is stored). GA's
--     client_id/session_id become optional (GA is dormant), but they stay a pair, and a row holds at least one id.
--   * analytics_store_checkout_refs stores either or both ids with the checks of analytics_store_checkout_ids
--     (own unpaid order, account not closing, request not older than the last withdrawal).
--   * analytics_take_checkout_ids also returns a7sVisitor; GA's fields come back null when only A7s's id was kept.
-- Compatibility: analytics_store_checkout_ids (5 arguments) is unchanged, so code from before this migration still
-- stores GA ids; its readers of analytics_take_checkout_ids ignore the new a7sVisitor key and already treat null GA
-- fields as "nothing to report". New code calls analytics_store_checkout_refs, so it is deployed after this migration.
-- Repeatable: ADD COLUMN IF NOT EXISTS, constraints added only when missing, CREATE OR REPLACE, REVOKE/GRANT.
-- Recovery: rows are disposable statistics hand-offs (at most an hour old). To roll back: DROP FUNCTION
-- public.analytics_store_checkout_refs(uuid,uuid,text,text,text,timestamptz); DELETE FROM analytics_checkout_ids WHERE
-- client_id IS NULL; drop the two new constraints and the column; SET NOT NULL on client_id and session_id again; and
-- re-create analytics_take_checkout_ids from packages/db/functions/other/ as of 0568.
BEGIN;
SET LOCAL lock_timeout = '5s';

ALTER TABLE public.analytics_checkout_ids ADD COLUMN IF NOT EXISTS a7s_visitor text;
ALTER TABLE public.analytics_checkout_ids ALTER COLUMN client_id DROP NOT NULL;
ALTER TABLE public.analytics_checkout_ids ALTER COLUMN session_id DROP NOT NULL;

DO $$
BEGIN
 IF NOT EXISTS(SELECT 1 FROM pg_constraint WHERE conrelid='public.analytics_checkout_ids'::regclass
  AND conname='analytics_checkout_ids_a7s_visitor_check') THEN
  ALTER TABLE public.analytics_checkout_ids ADD CONSTRAINT analytics_checkout_ids_a7s_visitor_check
   CHECK (a7s_visitor ~ '^[a-f0-9]{32}$');
 END IF;
 IF NOT EXISTS(SELECT 1 FROM pg_constraint WHERE conrelid='public.analytics_checkout_ids'::regclass
  AND conname='analytics_checkout_ids_some_id_check') THEN
  ALTER TABLE public.analytics_checkout_ids ADD CONSTRAINT analytics_checkout_ids_some_id_check
   CHECK ((client_id IS NULL) = (session_id IS NULL) AND (client_id IS NOT NULL OR a7s_visitor IS NOT NULL));
 END IF;
END $$;

-- Checkout: keep the GA ids and/or the A7s visitor id for this user's own unpaid order. Malformed values are dropped
-- (GA's only as a pair); nothing valid, someone else's order, a fulfilled order or a closing account store nothing
-- (false). A repeated checkout of the same order replaces what was kept.
CREATE OR REPLACE FUNCTION public.analytics_store_checkout_refs(p_user uuid,p_order uuid,p_client text,p_session text,
 p_a7s text,p_requested_at timestamptz)
RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE ga_ok boolean; a7s_ok boolean;
BEGIN
 ga_ok := p_client IS NOT NULL AND p_session IS NOT NULL
  AND p_client ~ '^[0-9]{1,20}\.[0-9]{1,20}$' AND p_session ~ '^[0-9]{1,20}$';
 a7s_ok := p_a7s IS NOT NULL AND p_a7s ~ '^[a-f0-9]{32}$';
 IF p_user IS NULL OR p_order IS NULL OR p_requested_at IS NULL OR NOT (ga_ok OR a7s_ok)
  OR p_requested_at>clock_timestamp()+interval '1 minute' THEN RETURN false; END IF;
 -- One writer per account at a time (store and withdraw), so the withdrawal check and the insert are atomic.
 PERFORM pg_advisory_xact_lock(hashtextextended('analytics_consent:'||p_user::text,0));
 IF EXISTS(SELECT 1 FROM account_erasure_requests WHERE profile_id=p_user) THEN RETURN false; END IF;
 -- A request that began before the latest withdrawal must not bring the ids back.
 IF EXISTS(SELECT 1 FROM analytics_consent_withdrawals w WHERE w.user_id=p_user AND w.withdrawn_at>=p_requested_at)
  THEN RETURN false; END IF;
 INSERT INTO analytics_checkout_ids(order_id,user_id,client_id,session_id,a7s_visitor)
  SELECT o.id,o.user_id,CASE WHEN ga_ok THEN p_client END,CASE WHEN ga_ok THEN p_session END,
   CASE WHEN a7s_ok THEN p_a7s END FROM payment_orders o
  WHERE o.id=p_order AND o.user_id=p_user AND o.fulfilled_at IS NULL
 ON CONFLICT (order_id) DO UPDATE SET client_id=EXCLUDED.client_id,session_id=EXCLUDED.session_id,
  a7s_visitor=EXCLUDED.a7s_visitor,created_at=clock_timestamp()
  WHERE analytics_checkout_ids.user_id=EXCLUDED.user_id;
 RETURN FOUND;
END $$;

-- Fulfilment: take the ids out (always cleared) and return them only when they were written after the
-- account's last withdrawal, within the checkout's payable window (45 minutes) and the account is not closing.
-- At most one caller ever gets them.
CREATE OR REPLACE FUNCTION public.analytics_take_checkout_ids(p_order uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE taken analytics_checkout_ids;
BEGIN
 DELETE FROM analytics_checkout_ids WHERE order_id=p_order RETURNING * INTO taken;
 IF taken.order_id IS NULL THEN RETURN NULL; END IF;
 IF EXISTS(SELECT 1 FROM analytics_consent_withdrawals w WHERE w.user_id=taken.user_id
   AND w.withdrawn_at>=taken.created_at)
  OR taken.created_at<clock_timestamp()-interval '45 minutes'
  OR EXISTS(SELECT 1 FROM account_erasure_requests WHERE profile_id=taken.user_id) THEN RETURN NULL; END IF;
 RETURN jsonb_build_object('clientId',taken.client_id,'sessionId',taken.session_id,'a7sVisitor',taken.a7s_visitor);
END $function$;

REVOKE ALL ON FUNCTION public.analytics_store_checkout_refs(uuid,uuid,text,text,text,timestamptz),
 public.analytics_take_checkout_ids(uuid) FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.analytics_store_checkout_refs(uuid,uuid,text,text,text,timestamptz),
 public.analytics_take_checkout_ids(uuid) TO service_role;

COMMIT;
