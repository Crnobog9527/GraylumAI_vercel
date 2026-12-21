/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
-- AVATAR-VIDEO. Deploy the dual-shape reader first. Do not roll back by dropping Vault data.
-- Compatible with the deployed #2196 reader. Repeat without changing existing rows.
-- Recovery: leave new records and both Vault slots intact, keep dispatch disconnected,
-- and reapply this transaction for definitions/grants. Do not roll back to an eight-slot reader.
-- On error the transaction rolls back. Never send this preparation directly to the provider.
BEGIN;
SET LOCAL lock_timeout = '5s';
ALTER TABLE public.platform_secrets DROP CONSTRAINT IF EXISTS platform_secrets_slot_check;
ALTER TABLE public.platform_secrets ADD CONSTRAINT platform_secrets_slot_check
  CHECK (slot IN ('openrouter','postforme','postforme_webhook','tikhub','parallel','firecrawl','resend','shotviva','heygen','heygen_webhook'));

-- platform_secret_check(text,uuid,bigint)
CREATE OR REPLACE FUNCTION public.platform_secret_check(p_slot text, p_actor uuid, p_revision bigint)
 RETURNS void
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
BEGIN
 IF p_slot IS NULL OR p_slot NOT IN ('openrouter','postforme','postforme_webhook','tikhub','parallel','firecrawl','resend','shotviva','heygen','heygen_webhook')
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
 FROM unnest(ARRAY['openrouter','postforme','postforme_webhook','tikhub','parallel','firecrawl','resend','shotviva','heygen','heygen_webhook']) WITH ORDINALITY s(slot,n)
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
 IF p_slot IS NULL OR p_slot NOT IN ('openrouter','postforme','postforme_webhook','tikhub','parallel','firecrawl','resend','shotviva','heygen','heygen_webhook')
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

INSERT INTO public.system_settings(key,value) VALUES('avatar_video_enabled','false'::jsonb)
ON CONFLICT(key) DO NOTHING;

-- No provider, credit or media operations. Only an immutable preparation receipt.
-- A draft request is not authorization to dispatch. Never store the script or recording here.
CREATE TABLE IF NOT EXISTS public.avatar_video_preparations (
 actor_id uuid NOT NULL REFERENCES public.profiles(id),
 request_id uuid NOT NULL,
 work_item_id uuid NOT NULL,
 version_id uuid NOT NULL REFERENCES public.opc_content_versions(id) ON DELETE CASCADE,
 avatar_kind text NOT NULL CHECK (avatar_kind IN ('photo','digital_twin')),
 quality text NOT NULL CHECK (quality IN ('turbo','standard')),
 aspect text NOT NULL CHECK (aspect IN ('9:16','16:9','1:1')),
 estimated_seconds integer NOT NULL CHECK (estimated_seconds>0),
 credits_per_second integer NOT NULL CHECK (credits_per_second>0),
 created_at timestamptz NOT NULL DEFAULT now(),
 PRIMARY KEY(actor_id,request_id)
);
CREATE INDEX IF NOT EXISTS avatar_video_preparations_version ON public.avatar_video_preparations(version_id);
ALTER TABLE public.avatar_video_preparations ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.avatar_video_preparations FROM PUBLIC,anon,authenticated,service_role;

-- Account pruning removes the parent. Content erasure can leave a redacted parent in place.
CREATE OR REPLACE FUNCTION public.avatar_video_content_erasure() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $fn$
BEGIN
 DELETE FROM avatar_video_preparations WHERE version_id=OLD.id AND actor_id=OLD.actor_id;
 RETURN NEW;
END $fn$;
REVOKE ALL ON FUNCTION public.avatar_video_content_erasure() FROM PUBLIC,anon,authenticated,service_role;
DROP TRIGGER IF EXISTS avatar_video_content_erasure ON public.opc_content_versions;
CREATE TRIGGER avatar_video_content_erasure AFTER UPDATE OF erased_at ON public.opc_content_versions
 FOR EACH ROW WHEN (OLD.erased_at IS NULL AND NEW.erased_at IS NOT NULL)
 EXECUTE FUNCTION public.avatar_video_content_erasure();

CREATE OR REPLACE FUNCTION public.avatar_video_prepare(
 p_actor_id uuid,p_request_id uuid,p_work_item_id uuid,p_version_id uuid,p_kind text,p_quality text,p_aspect text
) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $fn$
DECLARE
 src jsonb; receipt avatar_video_preparations; fresh boolean; body text;
BEGIN
 PERFORM 1 FROM profiles WHERE id=p_actor_id AND status='active' AND is_deleted::text='false'
  AND membership_level IN ('pro','gold') FOR SHARE;
 IF NOT FOUND THEN RAISE EXCEPTION 'AVATAR_DENIED' USING ERRCODE='42501'; END IF;
 IF NOT EXISTS (
  SELECT 1 FROM opc_items i JOIN opc_accounts a ON a.project_id=i.account_project_id AND a.actor_id=p_actor_id
  JOIN artifact_projects p ON p.id=i.work_item_id AND p.actor_id=p_actor_id
  WHERE a.erased_at IS NULL AND i.erased_at IS NULL AND p.erased_at IS NULL AND p.content_deleted_at IS NULL
   AND i.work_item_id=p_work_item_id AND opc_item_content_type(i.work_item_id)='video'
   AND opc_source_allowed(p_actor_id,a.source_version_id)
   AND NOT EXISTS(SELECT 1 FROM opc_work_ui u WHERE u.actor_id=p_actor_id AND u.work_item_id=i.work_item_id AND (u.archived OR u.deleted))
 ) THEN RAISE EXCEPTION 'AVATAR_SCRIPT_CHANGED' USING ERRCODE='PT409'; END IF;
 src:=opc_content_source_pick(p_actor_id,p_work_item_id,'script',NULL,true);
 -- Match String.trim() regardless of the server locale, including ideographic spaces.
 body:=btrim(src->>'body',U&'\0009\000A\000B\000C\000D\0020\00A0\1680\2000\2001\2002\2003\2004\2005\2006\2007\2008\2009\200A\2028\2029\202F\205F\3000\FEFF');
 IF src->>'status' IS DISTINCT FROM 'ready' OR (src->>'contentId')::uuid IS DISTINCT FROM p_version_id OR coalesce(body,'')='' THEN
  RAISE EXCEPTION 'AVATAR_SCRIPT_CHANGED' USING ERRCODE='PT409';
 END IF;
 INSERT INTO avatar_video_preparations(actor_id,request_id,work_item_id,version_id,avatar_kind,quality,aspect,estimated_seconds,credits_per_second)
 VALUES(p_actor_id,p_request_id,p_work_item_id,p_version_id,p_kind,p_quality,p_aspect,
  (char_length(body)+3)/4,CASE WHEN p_quality='turbo' THEN 15 ELSE 30 END)
 ON CONFLICT(actor_id,request_id) DO NOTHING RETURNING * INTO receipt;
 fresh:=FOUND;
 IF NOT fresh THEN
  SELECT * INTO STRICT receipt FROM avatar_video_preparations WHERE actor_id=p_actor_id AND request_id=p_request_id;
  IF (receipt.work_item_id,receipt.version_id,receipt.avatar_kind,receipt.quality,receipt.aspect)
   IS DISTINCT FROM (p_work_item_id,p_version_id,p_kind,p_quality,p_aspect) THEN
   RAISE EXCEPTION 'AVATAR_REQUEST_REUSED' USING ERRCODE='PT409';
  END IF;
 END IF;
 RETURN jsonb_build_object('created',fresh,'seconds',receipt.estimated_seconds,'rate',receipt.credits_per_second,
  'estimatedCredits',receipt.estimated_seconds*receipt.credits_per_second);
END $fn$;
REVOKE ALL ON FUNCTION public.avatar_video_prepare(uuid,uuid,uuid,uuid,text,text,text) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.avatar_video_prepare(uuid,uuid,uuid,uuid,text,text,text) TO service_role;
COMMIT;
