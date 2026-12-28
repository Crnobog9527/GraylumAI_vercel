-- Repeatable replacement. Legacy clients keep 500 while v2 is off. Deploy the new UI before enabling v2.
-- No backfill. Roll back the grant by restoring the function from 0581.
-- Leave credit_display available to deployed clients and keep existing reservations intact.
BEGIN;
SET LOCAL lock_timeout='5s';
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
    PERFORM * FROM public.atomic_apply_credit_ledger_entry(p_profile_id, CASE WHEN use_v2 THEN 2000 ELSE 500 END, 'addition',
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

-- One snapshot for the split, including any refund holds. With no earmark, keep
-- the original user-scoped balance. A rollback does not release an existing earmark.
CREATE OR REPLACE FUNCTION public.credit_display(p_actor_id uuid)
 RETURNS jsonb
 LANGUAGE sql STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
 SELECT jsonb_build_object('reserved',coalesce(r.credits,0),
   'freeV2',p.membership_level='free' AND public.pricing_v2_active())
   || CASE WHEN r.credits>0 THEN jsonb_build_object('available',greatest(public.credit_available(p.id),0))
      ELSE '{}'::jsonb END
 FROM public.profiles p LEFT JOIN public.report_reservations r
   ON r.actor_id=p.id AND r.request_id IS NULL
 WHERE p.id=p_actor_id
$function$;
REVOKE ALL ON FUNCTION public.credit_display(uuid) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.credit_display(uuid) TO service_role;
COMMIT;
