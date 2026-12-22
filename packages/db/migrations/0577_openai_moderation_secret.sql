/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
-- MODERATION (Owner 2026-12-22): one more key slot, 'openai', for the free content check. No row is written or changed.
-- The new code reads both the ten and the eleven slots; the code before it cannot show the admin key page once this is
-- applied (AI calls do not use that list), so deploy right after. Safe to repeat.
-- Recovery: clear the key in the admin page and the check is off; leave the slot in place.
BEGIN;
SET LOCAL lock_timeout = '5s';
ALTER TABLE public.platform_secrets DROP CONSTRAINT IF EXISTS platform_secrets_slot_check;
ALTER TABLE public.platform_secrets ADD CONSTRAINT platform_secrets_slot_check
  CHECK (slot IN ('openrouter','postforme','postforme_webhook','tikhub','parallel','firecrawl','resend','shotviva','heygen','heygen_webhook','openai'));

-- platform_secret_check(text,uuid,bigint)
CREATE OR REPLACE FUNCTION public.platform_secret_check(p_slot text, p_actor uuid, p_revision bigint)
 RETURNS void
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
BEGIN
 IF p_slot IS NULL OR p_slot NOT IN ('openrouter','postforme','postforme_webhook','tikhub','parallel','firecrawl','resend','shotviva','heygen','heygen_webhook','openai')
  OR p_actor IS NULL OR p_revision IS NULL OR p_revision<0 OR p_revision>=9999999999
 THEN RAISE EXCEPTION 'PLATFORM_SECRET_INPUT_INVALID' USING ERRCODE='23514';END IF;
 IF NOT EXISTS(SELECT 1 FROM profiles WHERE id=p_actor AND role='admin'
  AND status='active' AND is_deleted::text='false')
 THEN RAISE EXCEPTION 'PLATFORM_SECRET_ACTOR_DENIED' USING ERRCODE='42501';END IF;
 IF to_regclass('vault.secrets') IS NULL OR to_regclass('vault.decrypted_secrets') IS NULL
 THEN RAISE EXCEPTION 'PLATFORM_SECRET_VAULT_MISSING' USING ERRCODE='55000';END IF;
END $function$;

-- platform_secret_status()
CREATE OR REPLACE FUNCTION public.platform_secret_status()
 RETURNS jsonb
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
 SELECT jsonb_agg(jsonb_build_object('slot',s.slot,'configured',p.last4 IS NOT NULL,'last4',p.last4,
  'revision',coalesce(p.revision,0),'updatedBy',p.updated_by,
  'updatedAt',to_char(p.updated_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"')) ORDER BY s.n)
 FROM unnest(ARRAY['openrouter','postforme','postforme_webhook','tikhub','parallel','firecrawl','resend','shotviva','heygen','heygen_webhook','openai']) WITH ORDINALITY s(slot,n)
 LEFT JOIN platform_secrets p ON p.slot=s.slot
$function$;

-- platform_secret_read(text)
CREATE OR REPLACE FUNCTION public.platform_secret_read(p_slot text)
 RETURNS text
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE sid uuid;v text;
BEGIN
 IF p_slot IS NULL OR p_slot NOT IN ('openrouter','postforme','postforme_webhook','tikhub','parallel','firecrawl','resend','shotviva','heygen','heygen_webhook','openai')
 THEN RAISE EXCEPTION 'PLATFORM_SECRET_INPUT_INVALID' USING ERRCODE='23514';END IF;
 SELECT vault_secret_id INTO sid FROM platform_secrets WHERE slot=p_slot;
 IF sid IS NULL THEN RETURN NULL;END IF;
 IF to_regclass('vault.decrypted_secrets') IS NULL
 THEN RAISE EXCEPTION 'PLATFORM_SECRET_VAULT_MISSING' USING ERRCODE='55000';END IF;
 SELECT decrypted_secret INTO v FROM vault.decrypted_secrets WHERE id=sid;
 IF v IS NULL THEN RAISE EXCEPTION 'PLATFORM_SECRET_VAULT_ENTRY_MISSING' USING ERRCODE='55000';END IF;
 RETURN v;
END $function$;

REVOKE ALL ON FUNCTION public.platform_secret_check(text,uuid,bigint) FROM PUBLIC,anon,authenticated,service_role;
REVOKE ALL ON FUNCTION public.platform_secret_status(),public.platform_secret_read(text) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.platform_secret_status(),public.platform_secret_read(text) TO service_role;
COMMIT;
