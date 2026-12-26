-- REPORT_CREDITS. Deploy with no pricing_v2_enabled setting. Future admissions opt in only on an explicit boolean true.
-- Old clients retain the previous terms while disabled. Safe to replay without resetting reservations.
-- A failed transaction rolls back. After commit disable new admissions and fix forward, preserving outstanding holds.
BEGIN;
SET LOCAL lock_timeout = '5s';
CREATE TABLE IF NOT EXISTS public.report_reservations (
 actor_id uuid NOT NULL, request_id uuid,
 credits integer, gift_day date, slot integer,
 CHECK ((request_id IS NULL AND credits IS NOT NULL AND credits BETWEEN 1 AND 1000 AND gift_day IS NULL AND slot IS NULL)
 OR (request_id IS NOT NULL AND credits IS NULL AND gift_day IS NOT NULL AND slot IS NOT NULL AND slot>0)),
 UNIQUE NULLS NOT DISTINCT(actor_id,request_id), UNIQUE(gift_day,slot)
);
ALTER TABLE public.report_reservations ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.report_reservations FROM PUBLIC, anon, authenticated;
GRANT SELECT ON public.report_reservations TO service_role;
CREATE OR REPLACE FUNCTION public.pricing_v2_active() RETURNS boolean
LANGUAGE sql STABLE SET search_path=public,pg_temp AS $$
 SELECT EXISTS(SELECT 1 FROM public.system_settings WHERE 'pricing_v2_enabled'=key AND value='true'::jsonb)
$$;
CREATE OR REPLACE FUNCTION public.free_report_cap() RETURNS integer
LANGUAGE sql STABLE SET search_path=public,pg_temp AS $$
 SELECT coalesce((SELECT (value#>>'{}')::int FROM public.system_settings WHERE key='free_report_daily_limit'
 AND (value#>>'{}') ~ '^[0-9]{1,6}$'),0)
$$;
CREATE OR REPLACE FUNCTION public.report_allowance(p_actor_id uuid) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=public,pg_temp AS $$
 SELECT jsonb_build_object('pricingV2',pricing_v2_active(),
 'reservedReportCredits',coalesce((SELECT credits FROM report_reservations WHERE request_id IS NULL AND actor_id=p_actor_id),0),
 'dailyRemaining',CASE WHEN pricing_v2_active() AND (SELECT membership_level FROM profiles WHERE id=p_actor_id)='free'
 THEN greatest(0,free_report_cap()-(SELECT count(*) FROM report_reservations WHERE gift_day=signup_gift_day())) END)
$$;
REVOKE ALL ON FUNCTION public.pricing_v2_active(),public.free_report_cap(),public.report_allowance(uuid) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.pricing_v2_active(),public.free_report_cap(),public.report_allowance(uuid) TO service_role;

-- opening_grant_remember(uuid,jsonb,boolean,inet)
CREATE OR REPLACE FUNCTION public.opening_grant_remember(p_profile_id uuid, p_digests jsonb, p_allow_grant boolean, p_ip inet DEFAULT NULL::inet)
 RETURNS boolean
 LANGUAGE plpgsql
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  item jsonb;
  lock_key text;
  first_grant timestamptz;
  prior_grant timestamptz;
  issued boolean := false;
  decided boolean;
  balance integer;
  gift jsonb;
  use_v2 boolean;
  refusal text;
BEGIN
  IF p_digests IS NULL OR jsonb_typeof(p_digests) <> 'array' THEN
    RAISE EXCEPTION 'OPENING_GRANT_DIGEST_INVALID' USING ERRCODE = '22023';
  END IF;
  IF jsonb_array_length(p_digests) NOT BETWEEN 1 AND 128 THEN
    RAISE EXCEPTION 'OPENING_GRANT_DIGEST_INVALID' USING ERRCODE = '22023';
  END IF;
  FOR item IN SELECT value FROM jsonb_array_elements(p_digests) LOOP
    IF jsonb_typeof(item) <> 'object'
      OR (item - ARRAY['kind', 'key_version', 'digest']) <> '{}'::jsonb
      OR coalesce(item->>'kind', '') NOT IN ('email', 'oauth')
      OR coalesce(item->>'key_version', '') !~ '^[A-Za-z0-9_-]{1,32}$'
      OR coalesce(item->>'digest', '') !~ '^[0-9a-f]{64}$'
      OR jsonb_typeof(item->'kind') IS DISTINCT FROM 'string'
      OR jsonb_typeof(item->'key_version') IS DISTINCT FROM 'string'
      OR jsonb_typeof(item->'digest') IS DISTINCT FROM 'string' THEN
      RAISE EXCEPTION 'OPENING_GRANT_DIGEST_INVALID' USING ERRCODE = '22023';
    END IF;
  END LOOP;
  -- Forgetting a retained version must fail closed instead of silently making old facts invisible.
  -- Seek one row per distinct version, never walk all identities for the all-versions-present case.
  IF EXISTS (WITH RECURSIVE retained_versions(key_version) AS (
    (SELECT key_version FROM public.opening_grant_identity_digests
      WHERE purpose = 'opening_grant' ORDER BY key_version LIMIT 1)
    UNION ALL
    SELECT next_version.key_version FROM retained_versions v CROSS JOIN LATERAL (
      SELECT key_version FROM public.opening_grant_identity_digests
      WHERE purpose = 'opening_grant' AND key_version > v.key_version ORDER BY key_version LIMIT 1
    ) next_version
  ) SELECT 1 FROM retained_versions v
    WHERE NOT EXISTS (SELECT 1 FROM jsonb_array_elements(p_digests) i
      WHERE i->>'key_version' = v.key_version)) THEN
    RAISE EXCEPTION 'OPENING_GRANT_KEY_VERSION_MISSING' USING ERRCODE = '22023';
  END IF;
  FOR lock_key IN SELECT DISTINCT 'opening_grant:' || (value->>'kind') || ':'
    || (value->>'key_version') || ':' || (value->>'digest')
    FROM jsonb_array_elements(p_digests) ORDER BY 1 LOOP
    PERFORM pg_advisory_xact_lock(hashtextextended(lock_key, 0));
  END LOOP;

  -- The exact account ledger decision is authoritative, including a zero-value denial.
  -- Prefer its earliest positive grant; only accounts without one fall back to the decision time.
  SELECT coalesce(min(created_at) FILTER (WHERE amount > 0), min(created_at)), count(*) > 0
    INTO first_grant, decided FROM public.credit_transactions
    WHERE user_id = p_profile_id AND idempotency_key = 'opening_grant:' || p_profile_id::text;
  SELECT min(d.first_granted_at) INTO prior_grant
    FROM public.opening_grant_identity_digests d JOIN jsonb_array_elements(p_digests) i
      ON d.purpose = 'opening_grant' AND d.kind = i->>'kind'
      AND d.key_version = i->>'key_version' AND d.digest = i->>'digest';
  first_grant := least(first_grant, prior_grant);
  IF first_grant IS NULL AND p_allow_grant AND NOT decided THEN
    -- BOT-GUARD gift gate: one site-wide lock, taken last and only by a claim that is about to grant.
    -- Same IP: at most signup_gift_ip_limit grants per IP in 24 hours (0528, Owner 2026-11-13: 5).
    PERFORM pg_advisory_xact_lock(hashtextextended('opening_grant:gift_gate', 0));
    gift := public.signup_gift_settings();
    IF (gift->>'paused')::boolean THEN
      refusal := 'paused';
    ELSIF p_ip IS NOT NULL AND (SELECT count(*) FROM public.signup_gift_ips g
      WHERE g.ip = p_ip AND g.granted_at > now() - interval '24 hours') >= (gift->>'ip_limit')::int THEN
      refusal := 'same_ip';
    ELSIF coalesce((SELECT d.granted FROM public.signup_gift_days d WHERE d.day = public.signup_gift_day()), 0)
      >= (gift->>'cap')::int THEN
      refusal := 'daily_cap';
    END IF;
    IF refusal IS NOT NULL THEN
      -- Permanent: the zero-value decision below means this account is never granted later.
      SELECT credits INTO balance FROM public.profiles WHERE id = p_profile_id;
      INSERT INTO public.credit_transactions(user_id, amount, type, description, idempotency_key,
        balance_before, balance_after, ledger_type, reason_code, source_type, metadata)
      VALUES (p_profile_id, 0, 'addition', CASE refusal WHEN 'paused' THEN 'Opening grant refused: paused'
        WHEN 'same_ip' THEN 'Opening grant refused: same IP' ELSE 'Opening grant refused: daily cap' END,
        'opening_grant:' || p_profile_id::text, balance, balance, 'adjustment', 'opening_grant_ineligible', 'system',
        jsonb_build_object('refusal', refusal));
      INSERT INTO public.signup_gift_days(day, refused_paused, refused_same_ip, refused_daily_cap)
      VALUES (public.signup_gift_day(), (refusal = 'paused')::int, (refusal = 'same_ip')::int, (refusal = 'daily_cap')::int)
      ON CONFLICT (day) DO UPDATE SET refused_paused = public.signup_gift_days.refused_paused + excluded.refused_paused,
        refused_same_ip = public.signup_gift_days.refused_same_ip + excluded.refused_same_ip,
        refused_daily_cap = public.signup_gift_days.refused_daily_cap + excluded.refused_daily_cap;
      RETURN false;
    END IF;
    -- Existing monetary writer, same transaction; no change to purchases/refunds/settlement.
    use_v2 := public.pricing_v2_active();
    PERFORM * FROM public.atomic_apply_credit_ledger_entry(p_profile_id, CASE WHEN use_v2 THEN 1700 ELSE 500 END, 'addition',
      'Opening grant for new user profile bootstrap', 'opening_grant:' || p_profile_id::text);
    IF use_v2 THEN
      INSERT INTO report_reservations(actor_id,credits) VALUES(p_profile_id,1000);
    END IF;
    SELECT created_at INTO first_grant FROM public.credit_transactions
      WHERE user_id = p_profile_id AND idempotency_key = 'opening_grant:' || p_profile_id::text;
    IF first_grant IS NULL THEN RAISE EXCEPTION 'OPENING_GRANT_LEDGER_MISSING'; END IF;
    INSERT INTO public.signup_gift_days(day, granted) VALUES (public.signup_gift_day(), 1)
      ON CONFLICT (day) DO UPDATE SET granted = public.signup_gift_days.granted + 1;
    IF p_ip IS NOT NULL THEN
      INSERT INTO public.signup_gift_ips(ip) VALUES (p_ip);
      DELETE FROM public.signup_gift_ips g WHERE g.id IN (SELECT o.id FROM public.signup_gift_ips o
        WHERE o.granted_at < now() - interval '2 days' ORDER BY o.granted_at LIMIT 200);
    END IF;
    issued := true;
    decided := true;
  END IF;
  IF p_allow_grant AND NOT issued AND NOT decided THEN
    -- A zero-value decision in the existing ledger prevents bootstrap recovery after an email
    -- change from turning a denied opening grant into a new grant. No balance is changed.
    SELECT credits INTO balance FROM public.profiles WHERE id = p_profile_id;
    INSERT INTO public.credit_transactions(user_id, amount, type, description, idempotency_key,
      balance_before, balance_after, ledger_type, reason_code, source_type)
    VALUES (p_profile_id, 0, 'addition', 'Opening grant already claimed by this identity',
      'opening_grant:' || p_profile_id::text, balance, balance, 'adjustment', 'opening_grant_ineligible', 'system');
    decided := true;
  END IF;
  IF decided AND first_grant IS NOT NULL THEN
    INSERT INTO public.opening_grant_identity_digests(kind, key_version, digest, first_granted_at)
    SELECT DISTINCT i->>'kind', i->>'key_version', i->>'digest', date_trunc('month', first_grant, 'UTC')
    FROM jsonb_array_elements(p_digests) i ON CONFLICT DO NOTHING;
  END IF;
  RETURN issued;
END $function$;

-- credit_available(uuid)
CREATE OR REPLACE FUNCTION public.credit_available(p_user uuid)
 RETURNS integer
 LANGUAGE plpgsql
 STABLE
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE balance integer;held bigint;
BEGIN
 -- An untrusted grant (review required) stops every spend until it is explicitly transitioned.
 IF EXISTS(SELECT 1 FROM subscription_credit_grants WHERE user_id=p_user AND accounting_state<>'trusted') THEN
  RAISE EXCEPTION 'PRE_DEDUCT_GRANT_ACCOUNTING_REVIEW_REQUIRED';END IF;
 SELECT credits INTO balance FROM profiles WHERE id=p_user;
 -- Remainder of quarantined grants (terminated subscription, first-purchase refund hold); no period filter.
 -- A dispute-frozen grant is not counted here: its remainder is out of the balance or in pay_dispute_pending_hold.
 SELECT coalesce(sum(greatest(g.credits_granted-g.consumed_amount,0)),0) INTO held
 FROM subscription_credit_grants g WHERE g.user_id=p_user AND NOT g.dispute_frozen AND g.status='granted'
  AND g.accounting_state='trusted' AND credit_grant_quarantined(g);
 -- Held refund packs and in-flight dispute holds. A new kind of hold is added here, and only here.
 held:=held+credit_package_refund_hold(p_user)+pay_dispute_pending_hold(p_user);
 -- A grant's restriction survives a rollout pause. Only admission removes the earmark, under the profile lock.
 RETURN (balance-held-coalesce((SELECT credits FROM public.report_reservations WHERE request_id IS NULL AND actor_id=p_user),0))::integer;
END $function$;

-- report_fixed_price()
CREATE OR REPLACE FUNCTION public.report_fixed_price()
 RETURNS integer
 LANGUAGE plpgsql
 STABLE
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE v text;
BEGIN
  IF public.pricing_v2_active() THEN RETURN 1000; END IF;
  SELECT value#>>'{}' INTO v FROM system_settings WHERE key='report_fixed_price_credits';
  v:=coalesce(nullif(v,''),'500');
  IF v!~'^[1-9][0-9]{0,5}$' THEN RAISE EXCEPTION 'REPORT_PRICE_INVALID'; END IF;
  RETURN v::int;
END $function$;

-- turn_report_admit(uuid,uuid,jsonb)
CREATE OR REPLACE FUNCTION public.turn_report_admit(p_actor_id uuid, p_session_id uuid, p_policy jsonb)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE rep jsonb := p_policy->'report'; fixed integer; lvl text; draft uuid; use_v2 boolean;
BEGIN
  -- The stop's frozen fields are written by turn_stop only.
  IF rep IS NULL OR jsonb_typeof(rep) <> 'object' OR p_policy ?| ARRAY['stoppedAt','stopChargeable','stopAt']
    OR rep->>'projectId' !~ '^[0-9a-f-]{36}$' OR rep->>'roundId' !~ '^[0-9a-f-]{36}$' OR rep->>'moduleId' !~ '^[0-9a-f-]{36}$' THEN
    RAISE EXCEPTION 'TURN_POLICY_INVALID' USING ERRCODE='22023';
  END IF;
  IF (SELECT value::jsonb FROM system_settings WHERE key = 'runtime_report_generation') IS DISTINCT FROM '{"enabled":true}'::jsonb THEN
    RAISE EXCEPTION 'REPORT_DISABLED' USING ERRCODE='P0001';
  END IF;
  -- The price the button showed (acceptedCredits, checked by Node against fixedCredits) must be today's price.
  SELECT public.report_fixed_price(), public.pricing_v2_active() INTO fixed, use_v2;
  IF jsonb_typeof(p_policy->'fixedCredits') <> 'number' OR (p_policy->>'fixedCredits')::numeric <> fixed THEN
    RAISE EXCEPTION 'REPORT_PRICE_CHANGED' USING ERRCODE='P0001';
  END IF;
  -- One model call, no tools, no history; the whole price and the call's bound are frozen or nothing opens (0295 REPORT_CREDITS).
  IF (p_policy->'limits'->>'model')::int <> 1 OR (p_policy->'limits'->>'paidTools')::int <> 0
    OR (p_policy->'limits'->>'freeTools')::int <> 0 OR coalesce((p_policy->'limits'->>'decisions')::int, 0) <> 0
    OR (p_policy->>'historyItems')::int <> 0 OR (p_policy->>'gCredits')::int < fixed
    OR (p_policy->>'minCredits')::int <> (p_policy->>'gCredits')::int THEN
    RAISE EXCEPTION 'TURN_POLICY_INVALID' USING ERRCODE='22023';
  END IF;
  -- Membership (Pro or Gold), from the account row turn_open holds: the same cached level as the jury's Gold gate (V2-7b).
  SELECT membership_level INTO lvl FROM profiles WHERE id = p_actor_id;
  IF use_v2 IS DISTINCT FROM (p_policy->'reportV2' IS NOT DISTINCT FROM 'true'::jsonb) THEN
    RAISE EXCEPTION 'REPORT_PRICE_CHANGED';
  END IF;
  IF use_v2 THEN
    IF (p_policy->>'gCredits')::int IS DISTINCT FROM fixed OR p_policy ? 'holdCredits'
       OR (p_policy->>'minCredits')::int IS DISTINCT FROM fixed THEN RAISE EXCEPTION 'TURN_POLICY_INVALID'; END IF;
    IF (lvl = 'free') IS DISTINCT FROM (p_policy->'freeReport' IS NOT DISTINCT FROM 'true'::jsonb)
       OR lvl NOT IN ('free','pro','gold') OR lvl IS NULL THEN RAISE EXCEPTION 'REPORT_MEMBERSHIP_REQUIRED'; END IF;
  ELSIF lvl IS DISTINCT FROM 'pro' AND lvl IS DISTINCT FROM 'gold' THEN RAISE EXCEPTION 'REPORT_MEMBERSHIP_REQUIRED' USING ERRCODE='42501'; END IF;
  -- The round is this conversation's draft and of the module Node quoted (the model, so the call's bound, is the module's).
  -- Its confirmed facts and benchmarks were read by Node just before (report_source, research_benchmark_rows) and are not read
  -- again here (controller 10-30, B1): turn_open re-checks only what its locks must hold.
  SELECT d.draft_id INTO draft FROM opc_drafts d JOIN artifact_projects p ON p.id = d.project_id AND p.actor_id = p_actor_id
    WHERE d.actor_id = p_actor_id AND d.session_id = p_session_id AND d.project_id = (rep->>'projectId')::uuid
      AND d.round_id = (rep->>'roundId')::uuid AND p.module_id = (rep->>'moduleId')::uuid AND p.erased_at IS NULL;
  IF draft IS NULL THEN RAISE EXCEPTION 'REPORT_SOURCE_CONFLICT' USING ERRCODE='P0001'; END IF;
  -- An archived business is read-only (0324, as opc_assert_business_writable on the old path): no new paid report for its draft.
  IF EXISTS (SELECT 1 FROM opc_draft_businesses db JOIN opc_businesses b ON b.id = db.business_id AND b.actor_id = p_actor_id
      WHERE db.draft_id = draft AND b.archived_at IS NOT NULL) THEN
    RAISE EXCEPTION 'OPC_BUSINESS_ARCHIVED' USING ERRCODE='42501';
  END IF;
  -- One paid report per round: one still going, or a complete one delivered, blocks a new start (a stopped, failed or cut-off
  -- one does not: a new start pays again, Owner 10-17).
  IF EXISTS (SELECT 1 FROM turns r WHERE r.session_id = p_session_id AND r.actor_id = p_actor_id AND r.kind = 'report'
      AND r.policy#>>'{report,roundId}' = rep->>'roundId'
      AND (r.state <> 'closed' OR (r.close_kind = 'completed' AND r.delivered))) THEN
    RAISE EXCEPTION 'REPORT_ALREADY_EXISTS' USING ERRCODE='P0001';
  END IF;
END $function$;

-- turn_open(uuid,uuid,uuid,text,jsonb,bigint)
CREATE OR REPLACE FUNCTION public.turn_open(p_actor_id uuid, p_session_id uuid, p_request_id uuid, p_kind text, p_policy jsonb, p_resume_of bigint DEFAULT NULL::bigint)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  s runtime_sessions; t turns; prof profiles; existing turns;
  v_day date := (now() AT TIME ZONE 'UTC')::date; v_bucket smallint; total numeric; band numeric;
  u_turn numeric; g integer; h integer; available integer; hold uuid; frozen jsonb; history jsonb;
  slot_no integer; cap integer; earmark integer;
  carried integer := 0; account_archived boolean;
BEGIN
  IF p_kind NOT IN ('chat','mentor','report','plan','compare','jury','jury_adopt','review','voice','minutes') THEN
    RAISE EXCEPTION 'TURN_KIND_INVALID' USING ERRCODE='22023';
  END IF;
  IF jsonb_typeof(p_policy) <> 'object'
    OR jsonb_typeof(p_policy->'q') <> 'number' OR (p_policy->>'q')::numeric <= 0
    OR jsonb_typeof(p_policy->'uTurnUsd') <> 'number' OR (p_policy->>'uTurnUsd')::numeric < 0
    -- BILL-ACTUAL (Owner 12-08): a turn billed on its actual usage (policy.billing 'actual') has no G: it freezes nothing at the open
    -- and each model call freezes what its own request needs (turn_call_begin). Every other turn keeps G (the old shape).
    OR (p_policy->>'billing' IS NULL AND (jsonb_typeof(p_policy->'gCredits') IS DISTINCT FROM 'number'
      OR (p_policy->>'gCredits')::numeric <> floor((p_policy->>'gCredits')::numeric) OR (p_policy->>'gCredits')::numeric < 0))
    OR (p_policy ? 'billing' AND (p_policy->>'billing' IS DISTINCT FROM 'actual'
      OR p_kind NOT IN ('chat','mentor','plan','review','voice','minutes')
      OR p_policy ?| ARRAY['gCredits','holdCredits','holdUsd','fixedCredits']
      -- The overdraft a call's output may use beyond the balance, borne by Graylum: the admin setting billing_overdraft_credits,
      -- whole credits 0-100 (Owner 12-09), frozen by the application at the open.
      OR jsonb_typeof(p_policy->'overdraftCredits') IS DISTINCT FROM 'number'
      OR (p_policy->>'overdraftCredits')::numeric <> floor((p_policy->>'overdraftCredits')::numeric)
      OR (p_policy->>'overdraftCredits')::numeric NOT BETWEEN 0 AND 100))
    -- continueOf: a reply cut where the balance ran out (failure_code turn_balance_cut) is continued by a new turn (checked below).
    OR (p_policy ? 'continueOf' AND (p_policy->>'billing' IS DISTINCT FROM 'actual' OR p_kind NOT IN ('chat','mentor')
      OR p_resume_of IS NOT NULL OR jsonb_typeof(p_policy->'continueOf') IS DISTINCT FROM 'number'))
    OR jsonb_typeof(p_policy->'minCredits') <> 'number' OR (p_policy->>'minCredits')::numeric < 0
    OR jsonb_typeof(p_policy->'historyItems') <> 'number' OR (p_policy->>'historyItems')::numeric NOT BETWEEN 0 AND 200
    OR jsonb_typeof(p_policy->'limits') <> 'object'
    OR coalesce((p_policy->'limits'->>'model')::numeric, 0) < 1
    OR coalesce((p_policy->'limits'->>'paidTools')::numeric, -1) < 0
    OR coalesce((p_policy->'limits'->>'freeTools')::numeric, -1) < 0
    OR coalesce((p_policy->'limits'->>'decisions')::numeric, 0) < 0
    OR jsonb_typeof(p_policy->'stopLoss') <> 'object'
    OR coalesce((p_policy->'stopLoss'->>'limitUsd')::numeric, 0) <= 0
    OR coalesce((p_policy->'stopLoss'->>'p')::numeric, 0) < 1
    OR coalesce((p_policy->'stopLoss'->>'poolSize')::numeric, 0) < 1
    OR coalesce((p_policy->'stopLoss'->>'uFastUsd')::numeric, -1) < 0
    OR coalesce((p_policy->'stopLoss'->>'uBigUsd')::numeric, -1) < 0
    -- holdCredits: only a chat or mentor turn freezes less than G and tops up (turn_call_begin); a fixed-price kind keeps H = G.
    OR (p_policy ? 'holdCredits' AND (p_kind NOT IN ('chat','mentor') OR jsonb_typeof(p_policy->'holdCredits') <> 'number'
      OR (p_policy->>'holdCredits')::numeric <> floor((p_policy->>'holdCredits')::numeric)
      OR (p_policy->>'holdCredits')::numeric < 1 OR (p_policy->>'holdCredits')::numeric > (p_policy->>'gCredits')::numeric))
    -- holdUsd: the same for the stop-loss; only with holdCredits, never above U_turn.
    OR (p_policy ? 'holdUsd' AND (NOT p_policy ? 'holdCredits' OR jsonb_typeof(p_policy->'holdUsd') <> 'number'
      OR (p_policy->>'holdUsd')::numeric < 0 OR (p_policy->>'holdUsd')::numeric > (p_policy->>'uTurnUsd')::numeric))
    OR p_policy ?| ARRAY['day','bucket','holdId','heldCredits','carriedCredits','topUps'] THEN
    RAISE EXCEPTION 'TURN_POLICY_INVALID' USING ERRCODE='22023';
  END IF;

  -- 1. The account row first, then the session: one turn at a time per conversation (3a). The account comes first as in the
  -- erasure functions (they hold it before the session), so an open and a deletion of the same conversation never deadlock.
  SELECT * INTO prof FROM profiles WHERE id = p_actor_id FOR UPDATE;
  -- A voice generation (V2-12 B7) belongs to the account, not to a conversation: it has no session, and one is refused.
  IF p_kind = 'voice' THEN
    IF p_session_id IS NOT NULL THEN RAISE EXCEPTION 'TURN_SESSION_DENIED' USING ERRCODE='42501'; END IF;
  ELSE
    SELECT * INTO s FROM runtime_sessions WHERE id = p_session_id AND actor_id = p_actor_id FOR UPDATE;
    IF s.id IS NULL THEN RAISE EXCEPTION 'TURN_SESSION_DENIED' USING ERRCODE='42501'; END IF;
    -- CONTENT-CONVERSATION-2 (0542): minutes are taken of a conversation the page offers them on (a free conversation or a topic
    -- window, both of these two scope kinds); no other scope. The session row alone decides, so no other table is read here.
    IF p_kind = 'minutes' AND s.scope->>'kind' NOT IN ('work_item', 'positioning_draft') THEN
      RAISE EXCEPTION 'TURN_SESSION_DENIED' USING ERRCODE='42501';
    END IF;
  END IF;
  -- 2. The same request again: the turn it opened, unchanged.
  SELECT * INTO existing FROM turns WHERE actor_id = p_actor_id AND request_id = p_request_id;
  IF existing.id IS NOT NULL THEN
    IF existing.session_id IS DISTINCT FROM p_session_id OR existing.kind <> p_kind
      OR existing.resume_of IS DISTINCT FROM p_resume_of THEN
      RAISE EXCEPTION 'TURN_REQUEST_CONFLICT' USING ERRCODE='22023';
    END IF;
    -- A replay reads the history too: a deleted conversation or an erasing account is refused here as for a new request,
    -- so the same old request can never read back deleted content (as runtime_session_context).
    IF s.content_deleted_at IS NOT NULL OR s.erased_at IS NOT NULL THEN RAISE EXCEPTION 'TURN_SESSION_ERASED' USING ERRCODE='42501'; END IF;
    IF prof.id IS NULL OR prof.status IS DISTINCT FROM 'active' OR prof.is_deleted::text IS DISTINCT FROM 'false'
      OR EXISTS (SELECT 1 FROM account_erasure_requests WHERE profile_id = p_actor_id) THEN
      RAISE EXCEPTION 'TURN_ACCOUNT_ERASING' USING ERRCODE='42501';
    END IF;
    t := existing;
  ELSE
    IF s.content_deleted_at IS NOT NULL OR s.erased_at IS NOT NULL THEN RAISE EXCEPTION 'TURN_SESSION_ERASED' USING ERRCODE='42501'; END IF;
    IF EXISTS (SELECT 1 FROM account_erasure_requests WHERE profile_id = p_actor_id) THEN
      RAISE EXCEPTION 'TURN_ACCOUNT_ERASING' USING ERRCODE='42501';
    END IF;
    -- Account chats retain their ordinary billing scope. The profile lock serializes admission
    -- with opc_business_archive. Guard every new turn (including resume) before any reserve.
    IF s.chat_account_id IS NOT NULL THEN
      SELECT b.archived_at IS NOT NULL INTO account_archived
        FROM opc_accounts ac JOIN opc_businesses b ON b.id=ac.business_id
        WHERE ac.project_id=s.chat_account_id AND ac.actor_id=p_actor_id AND b.actor_id=p_actor_id
          AND ac.erased_at IS NULL AND b.erased_at IS NULL;
      IF NOT FOUND THEN RAISE EXCEPTION 'TURN_SESSION_DENIED' USING ERRCODE='42501'; END IF;
      IF account_archived THEN RAISE EXCEPTION 'OPC_BUSINESS_ARCHIVED'; END IF;
    END IF;
    IF p_resume_of IS NULL THEN
      -- A jury (or its adoption) runs on the report's draft conversation without occupying it (V2-7b): the conversation stays
      -- usable while a review advances or waits, as before; one review per user is the review record's own rule.
      IF s.active_turn_id IS NOT NULL AND p_kind NOT IN ('jury','jury_adopt') THEN RAISE EXCEPTION 'TURN_SESSION_BUSY' USING ERRCODE='55P03'; END IF;
      -- V2-5c: the mentor's read before this turn is bound to it: a turn that closed since then makes that read stale (it could pay
      -- again for what that turn fetched, or use a grant it spent). Under this session's lock, so no close can slip in after it.
      IF p_kind = 'mentor' AND p_policy->'mentor'->>'preparedAt' IS NOT NULL AND EXISTS (SELECT 1 FROM turns x
          WHERE x.actor_id = p_actor_id AND x.session_id = p_session_id AND x.closed_at > (p_policy->'mentor'->>'preparedAt')::timestamptz) THEN
        RAISE EXCEPTION 'TURN_PREPARE_STALE' USING ERRCODE='55P03';
      END IF;
      -- BILL-ACTUAL: a continuation continues this conversation's reply that was cut where the balance ran out, with no time limit
      -- (Owner 12-08), as long as no later reply was delivered after it. Under this session's lock.
      IF p_policy ? 'continueOf' AND (NOT EXISTS (SELECT 1 FROM turns x WHERE x.actor_id = p_actor_id
            AND x.id = (p_policy->>'continueOf')::bigint AND x.session_id = p_session_id AND x.kind = p_kind
            AND x.state = 'closed' AND x.failure_code = 'turn_balance_cut')
          OR EXISTS (SELECT 1 FROM turns x WHERE x.actor_id = p_actor_id AND x.session_id = p_session_id
            AND x.id > (p_policy->>'continueOf')::bigint AND x.kind IN ('chat','mentor') AND x.delivered)) THEN
        RAISE EXCEPTION 'TURN_CONTINUE_DENIED' USING ERRCODE='55000';
      END IF;
    ELSE
      -- Resume (V2-8): the paused turn is checked, locked and priced by turn_resume_carry.
      carried := public.turn_resume_carry(p_actor_id, p_session_id, s.active_turn_id, p_resume_of, p_kind, p_policy);
    END IF;
    -- The same account check as bill2_actor: active and not deleted.
    IF prof.id IS NULL OR prof.status IS DISTINCT FROM 'active' OR prof.is_deleted::text IS DISTINCT FROM 'false' THEN
      RAISE EXCEPTION 'TURN_ACCOUNT_DENIED' USING ERRCODE='42501';
    END IF;

    -- 3. Stop-loss (2.5.1): reserve the first reservation (U_turn, or one call's holdUsd where the turn tops up, Owner 11-01) on the
    -- own bucket row first, then read the day's sum, then check with the band B.
    -- On a resume the paused turn's reservation is still counted here (it is released by its close below): refusing earlier,
    -- never later.
    -- The band's proof needs U_fast to bound what one transaction adds, so a holdUsd above it is a configuration fault.
    -- A turn billed on its actual usage reserves only what its open needs (the positioning check's bound, uTurnUsd); each call
    -- reserves its own true bound in turn_call_begin.
    IF (p_policy->'stopLoss'->>'p')::int < (p_policy->'stopLoss'->>'poolSize')::int
      OR coalesce((p_policy->>'holdUsd')::numeric, 0) > (p_policy->'stopLoss'->>'uFastUsd')::numeric
      OR (p_policy->>'billing' = 'actual' AND (p_policy->>'uTurnUsd')::numeric > (p_policy->'stopLoss'->>'uFastUsd')::numeric) THEN
      RAISE EXCEPTION 'TURN_STOP_LOSS_CONFIG' USING ERRCODE='22023';
    END IF;
    u_turn := coalesce((p_policy->>'holdUsd')::numeric, (p_policy->>'uTurnUsd')::numeric);
    v_bucket := CASE WHEN p_kind IN ('report','compare','jury','jury_adopt') THEN -1 ELSE abs(hashtext(p_actor_id::text)) % 16 END;
    INSERT INTO daily_spend AS d (day, bucket, reserved_usd) VALUES (v_day, v_bucket, u_turn)
      ON CONFLICT (day, bucket) DO UPDATE SET reserved_usd = d.reserved_usd + excluded.reserved_usd;
    SELECT sum(reserved_usd + spent_usd) INTO total FROM daily_spend WHERE daily_spend.day = v_day;
    band := ((p_policy->'stopLoss'->>'p')::numeric - 1) * (p_policy->'stopLoss'->>'uFastUsd')::numeric
      + (p_policy->'stopLoss'->>'uBigUsd')::numeric;
    IF total + band > (p_policy->'stopLoss'->>'limitUsd')::numeric THEN
      RAISE EXCEPTION 'STOP_LOSS_REACHED' USING ERRCODE='P0001';
    END IF;

    -- The paused turn closes before the new freeze is sized: its whole freeze comes back (refund_all; what it would have charged
    -- is carried above) and counts in the balance read below. Its receipts stay its own for the stop-loss. Not delivered, no
    -- messages: the turn that continues it saves the conversation.
    IF p_resume_of IS NOT NULL THEN
      PERFORM public.turn_resume_close(p_actor_id, p_resume_of, carried);
    END IF;

    -- 4. Credits: H = min(the first freeze, available), the first freeze being G_turn, or one call's bound where the turn tops up
    -- (Owner 11-01: "选 A 补冻"); below the start threshold the turn does not open. The balance is read under the
    -- account lock taken first: two sessions of one account in different stop-loss buckets never size H on the same balance.
    -- The account is checked again here (same lock) before anything is frozen.
    SELECT * INTO prof FROM profiles WHERE id = p_actor_id;
    IF prof.status IS DISTINCT FROM 'active' OR prof.is_deleted::text IS DISTINCT FROM 'false'
      OR EXISTS (SELECT 1 FROM account_erasure_requests WHERE profile_id = p_actor_id) THEN
      RAISE EXCEPTION 'TURN_ACCOUNT_ERASING' USING ERRCODE='42501';
    END IF;
    -- The freeze covers the carried credits too (the continuation settles them).
    IF p_kind = 'report' THEN PERFORM public.turn_report_admit(p_actor_id, p_session_id, p_policy); END IF;
    -- A turn billed on its actual usage freezes only the credits it carried from the paused turn it continues.
    IF p_kind = 'report' AND p_policy->'reportV2' = 'true'::jsonb THEN
      IF prof.membership_level = 'free' THEN
        cap := public.free_report_cap();
        -- Claim one numbered slot. A rollback releases it, no global counter or advisory lock.
        SELECT count(*)+1 INTO slot_no FROM public.report_reservations WHERE gift_day=public.signup_gift_day();
        IF slot_no>cap THEN RAISE EXCEPTION 'REPORT_DAILY_LIMIT'; END IF;
        LOOP
          SELECT i INTO slot_no FROM generate_series(1,cap) i
           WHERE (SELECT count(*) FROM public.report_reservations WHERE gift_day=public.signup_gift_day()) < cap AND NOT EXISTS (SELECT 1 FROM public.report_reservations f WHERE f.gift_day=public.signup_gift_day() AND f.slot=i)
           ORDER BY i LIMIT 1;
          IF slot_no IS NULL THEN RAISE EXCEPTION 'REPORT_DAILY_LIMIT'; END IF;
          INSERT INTO public.report_reservations(gift_day,slot,actor_id,request_id) VALUES(public.signup_gift_day(),slot_no,p_actor_id,p_request_id)
            ON CONFLICT(gift_day,slot) DO NOTHING;
          EXIT WHEN FOUND;
        END LOOP;
      END IF;
      DELETE FROM public.report_reservations WHERE request_id IS NULL AND actor_id=p_actor_id RETURNING credits INTO earmark;
    END IF;
    g := CASE WHEN p_policy->>'billing' = 'actual' THEN 0
      ELSE coalesce((p_policy->>'holdCredits')::int, (p_policy->>'gCredits')::int) END + carried;
    available := greatest(public.credit_available(p_actor_id), 0);
    -- BILL-ACTUAL: minCredits is what the first call needs at least (its input and a sentence or two of output, Owner 12-08), not a
    -- fixed threshold; the first turn_call_begin checks it again on the exact request.
    -- The balance, not the freeze, is held against the start threshold L (as bill2_payg_claim): a balance that covers one
    -- normal turn starts it, and the freeze H may be below L when one call's bound G is (Owner 10-28, restating 10-01).
    -- On a resume the carried credits are owed already: the balance left after them must still cover one normal turn.
    IF available - carried < (p_policy->>'minCredits')::int THEN RAISE EXCEPTION 'TURN_INSUFFICIENT_CREDITS' USING ERRCODE='P0001'; END IF;
    h := least(g, available);
    IF h > 0 THEN
      SELECT pre_deduct_id INTO hold FROM public.atomic_pre_deduct(p_actor_id, h, 'AI turn freeze', p_request_id);
    END IF;

    frozen := (p_policy - 'reportEarmark') || CASE WHEN earmark IS NULL THEN '{}'::jsonb ELSE jsonb_build_object('reportEarmark',earmark) END || jsonb_build_object('day', v_day, 'bucket', v_bucket, 'holdId', hold, 'heldCredits', h)
      || CASE WHEN carried > 0 THEN jsonb_build_object('carriedCredits', carried) ELSE '{}'::jsonb END;
    INSERT INTO turns (actor_id, session_id, request_id, kind, state, resume_of, policy, reserved_credits, reserved_usd, input_bytes)
      -- reserved_credits is the freeze this turn's calls may use (turn_call_begin pauses on it); the carried part is added back
      -- at the close (turn_close), and the hold itself is the whole H (policy.heldCredits).
      VALUES (p_actor_id, p_session_id, p_request_id, p_kind, 'running', p_resume_of, frozen, h - carried, u_turn,
        (p_policy->>'inputBytes')::int)
      RETURNING * INTO t;
    IF p_kind NOT IN ('jury','jury_adopt','voice') THEN UPDATE runtime_sessions SET active_turn_id = t.id WHERE id = s.id; END IF;
  END IF;

  -- 5. The visible history, newest N in order.
  SELECT coalesce(jsonb_agg(jsonb_build_object('seq', m.seq, 'role', m.role, 'content', m.content, 'contentHash', m.content_hash)
    ORDER BY m.seq), '[]'::jsonb) INTO history
  FROM (SELECT seq, role, content, content_hash FROM session_messages
        WHERE session_id = p_session_id AND visible AND deleted_at IS NULL
        ORDER BY seq DESC LIMIT (t.policy->>'historyItems')::int) m;
  -- 6. What the turn's prompt needs from the account, read here instead of in more round trips: the reply language and, for a
  -- free chat, the positioning gate (confirmed positioning; refusals in 24 hours, counted on the turns refused for it).
  RETURN jsonb_build_object('turnId', t.id, 'state', t.state, 'replay', existing.id IS NOT NULL,
    'reservedCredits', t.reserved_credits, 'reservedUsd', t.reserved_usd, 'history', history, 'resumeOf', t.resume_of,
    'replyLanguage', prof.reply_language,
    'positioning', CASE WHEN p_kind = 'chat' THEN jsonb_build_object(
      'positioned', public.turn_positioned(p_actor_id),
      'refusals24h', (SELECT count(*) FROM turns r WHERE r.actor_id = p_actor_id AND r.failure_code = 'positioning_required'
        AND r.closed_at > now() - interval '24 hours')) END,
    -- Per-kind context for the prompt (2.7). Each kind reads its input from p_policy->'<kind>' and adds its own branch here
    -- (CASE p_kind WHEN '<kind>' THEN public.turn_<kind>_context(...) END); no kind has one yet.
    'kindContext', CASE p_kind WHEN 'mentor' THEN public.turn_mentor_context(p_actor_id, p_session_id, p_policy->'mentor')
      WHEN 'plan' THEN public.turn_plan_context(p_actor_id, p_session_id, p_policy)
      WHEN 'voice' THEN public.turn_voice_context(p_actor_id, p_policy) END);
END $function$;

-- turn_settle_holds(uuid,turns,integer)
CREATE OR REPLACE FUNCTION public.turn_settle_holds(p_actor_id uuid, t turns, p_charge integer)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE left_charge integer := p_charge; part integer; idx integer := 0; hold jsonb; returned integer := 0; restore integer;
BEGIN
 -- The charge fills the first freeze, then each top-up in order: the same split every time, so a repeat settles the same parts.
 IF t.policy->>'holdId' IS NOT NULL THEN
  part := least(left_charge, (t.policy->>'heldCredits')::int);
  SELECT settlement.difference INTO returned FROM public.turn_settle_credits(p_actor_id, (t.policy->>'holdId')::uuid, part, t.id, 0) settlement;
  left_charge := left_charge - part;
 END IF;
 FOR hold IN SELECT value FROM jsonb_array_elements(coalesce(t.policy->'topUps', '[]'::jsonb)) LOOP
  idx := idx + 1;
  part := least(left_charge, (hold->>'credits')::int);
  -- BILL-ACTUAL: a turn billed on its actual usage freezes nothing at the open, so its first call's freeze is its first freeze and
  -- settles under the turn's first spend row (turn:<id>:spend), where the credit records list the turn's searches.
  PERFORM public.turn_settle_credits(p_actor_id, (hold->>'holdId')::uuid, part, t.id,
    CASE WHEN idx = 1 AND t.policy->>'holdId' IS NULL AND t.policy->>'billing' = 'actual' THEN 0 ELSE idx END);
  left_charge := left_charge - part;
 END LOOP;
 IF t.kind = 'report' AND t.policy->'reportV2'='true'::jsonb THEN
  IF p_charge=0 THEN DELETE FROM report_reservations WHERE actor_id=p_actor_id AND request_id=t.request_id; END IF;
  -- Refunded or terminated subscription grants can intercept part or all of this freeze.
  -- Re-lock only the actual restoration, never another session's balance.
  restore := least(coalesce((t.policy->>'reportEarmark')::int,0)-p_charge,coalesce(returned,0));
  IF restore>0 AND EXISTS(SELECT FROM profiles WHERE id=p_actor_id AND status<>'deleted') THEN
    INSERT INTO report_reservations(actor_id,credits) VALUES(p_actor_id,restore);
  END IF;
 END IF;
 IF left_charge > 0 THEN RAISE EXCEPTION 'TURN_SETTLE_INVALID' USING ERRCODE='22023'; END IF; -- D <= H, always
END $function$;

-- Keep only anonymous slot occupancy for the daily ceiling.
CREATE OR REPLACE FUNCTION public.report_erasure() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER
 SET search_path=public,pg_temp AS $$
BEGIN
 DELETE FROM report_reservations WHERE actor_id=NEW.id AND (request_id IS NULL OR gift_day < signup_gift_day());
 UPDATE report_reservations SET actor_id=gen_random_uuid(), request_id=gen_random_uuid() WHERE actor_id=NEW.id;
 RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION public.report_erasure() FROM PUBLIC,anon,authenticated;
CREATE OR REPLACE TRIGGER report_erasure AFTER UPDATE OF status ON public.profiles
 FOR EACH ROW WHEN (NEW.status='deleted' AND OLD.status IS DISTINCT FROM NEW.status) EXECUTE FUNCTION public.report_erasure();

-- turn_stop(uuid,bigint,boolean,integer)
CREATE OR REPLACE FUNCTION public.turn_stop(p_actor_id uuid, p_turn_id bigint, p_confirmed boolean, p_stop_at integer)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE t turns; n integer;
BEGIN
  IF p_stop_at IS NOT NULL AND p_stop_at < 0 THEN RAISE EXCEPTION 'TURN_STOP_INVALID' USING ERRCODE='22023'; END IF;
  SELECT * INTO t FROM turns WHERE actor_id = p_actor_id AND id = p_turn_id;
  IF t.id IS NULL THEN RAISE EXCEPTION 'TURN_DENIED' USING ERRCODE='42501'; END IF;
  -- Free readers only receive the diagnosis on completion. Closing the UI leaves generation running.
  IF t.kind <> 'report' OR t.policy->'freeReport' = 'true'::jsonb THEN RAISE EXCEPTION 'TURN_STOP_NOT_ALLOWED' USING ERRCODE='42501'; END IF;
  -- Lock order as turn_open, turn_close and the erasure functions: the account, the session, the turn. The account row also
  -- serializes this account's stops, so two stops at once never both count as free.
  PERFORM 1 FROM profiles WHERE id = p_actor_id FOR UPDATE;
  IF t.session_id IS NOT NULL THEN PERFORM 1 FROM runtime_sessions WHERE id = t.session_id FOR UPDATE; END IF;
  SELECT * INTO t FROM turns WHERE actor_id = p_actor_id AND id = p_turn_id FOR UPDATE;
  -- Pressed again, or the report ended first: what happened, unchanged.
  IF t.state IN ('stopping','closed') THEN
    RETURN jsonb_build_object('turnId', t.id, 'state', t.state, 'closeKind', t.close_kind, 'chargedCredits', t.charged_credits,
      'chargeable', coalesce((t.policy->>'stopChargeable')::boolean, false), 'replay', true);
  END IF;
  IF t.state <> 'running' THEN RAISE EXCEPTION 'TURN_NOT_RUNNING' USING ERRCODE='55000'; END IF;
  SELECT count(*) INTO n FROM turns r WHERE r.actor_id = p_actor_id AND r.kind = 'report' AND r.stopped_by_user AND r.id <> p_turn_id
    AND coalesce(r.closed_at, (r.policy->>'stoppedAt')::timestamptz) > now() - interval '24 hours';
  IF n >= 2 AND NOT coalesce(p_confirmed, false) THEN
    RETURN jsonb_build_object('turnId', t.id, 'state', 'confirmation_required', 'chargeable', true,
      'fixedCredits', (t.policy->>'fixedCredits')::int, 'replay', false);
  END IF;
  UPDATE turns SET state = 'stopping', stopped_by_user = true, updated_at = now(),
      policy = policy || jsonb_build_object('stoppedAt', now(), 'stopChargeable', n >= 2)
        || CASE WHEN p_stop_at IS NULL THEN '{}'::jsonb ELSE jsonb_build_object('stopAt', p_stop_at) END
    WHERE actor_id = p_actor_id AND id = p_turn_id;
  RETURN jsonb_build_object('turnId', t.id, 'state', 'stopping', 'closeKind', NULL, 'chargedCredits', NULL,
    'chargeable', n >= 2, 'replay', false);
END $function$;

-- turn_report_settlement(turns,text,boolean,integer,integer,timestamp with time zone)
CREATE OR REPLACE FUNCTION public.turn_report_settlement(t turns, p_kind text, p_delivered boolean, p_credits integer, p_held integer, p_at timestamp with time zone, OUT charge integer, OUT settle_now boolean)
 RETURNS record
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE fixed integer := coalesce((t.policy->>'fixedCredits')::int, p_held); chargeable boolean := (t.policy->>'stopChargeable')::boolean;
BEGIN
  IF p_kind = 'completed' THEN charge := CASE WHEN p_delivered THEN least(fixed, p_held) ELSE 0 END; settle_now := true;
  -- Also cover in-flight stops recorded before admission of stops was disabled.
  ELSIF p_kind <> 'stopped' OR t.policy->'freeReport' = 'true'::jsonb THEN charge := 0; settle_now := true;
  ELSIF chargeable IS NULL THEN
    charge := public.turn_user_charge(t.actor_id, t.id, 'stopped', false, false, p_credits, p_held, fixed, p_at); settle_now := false;
  ELSE charge := CASE WHEN chargeable THEN least(p_credits, p_held, fixed) ELSE 0 END; settle_now := NOT chargeable;
  END IF;
END $function$;
COMMIT;
