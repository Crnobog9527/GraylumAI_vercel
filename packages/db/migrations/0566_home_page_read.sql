-- Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved.
-- DB-PERF step 2 (Owner 2026-12-10, "首屏数据各合成一次取回"): the signed-in home page reads what its first screen
-- shows in one call. The page needs two things: whether any account of the actor carries a positioning
-- (businesses -> accounts -> strategyDraftId) and the actor's draft list. It used to read the whole library
-- (opc_library: every work item, every content version and its per-row permission checks) only for the first, plus
-- opc_query for the second, each behind its own access check.
--
-- opc_home returns {"accounts":[{"projectId","strategyDraftId"}],"drafts":<opc_query(actor) unchanged>}.
-- strategyDraftId follows opc_library exactly: the draft of the account's own source version when that version is
-- still readable and the draft is not revoked, replaced by the current account-strategy binding's draft when one
-- exists. Accounts are those opc_library lists (not erased, of the actor's businesses), in the same order.
--
-- Compatibility: this only adds a function. Old application code never calls it; new code calls it only through the
-- new opc.home read, and the library page and every other reader keep opc_library/opc_query. Deploy order does not
-- matter for existing pages; the home page needs this function before its new code serves traffic.
-- Repeatable: CREATE OR REPLACE gives the same function on reapplication; REVOKE and GRANT are idempotent. No table,
-- column, index, constraint or row is changed.
-- Recovery: DROP FUNCTION public.opc_home(uuid) after reverting the application (the old home page reads
-- opc_library and opc_query, which this migration does not touch). Nothing to restore in data.
BEGIN;
SET LOCAL lock_timeout = '5s';

CREATE OR REPLACE FUNCTION public.opc_home(p_actor_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE accounts jsonb; drafts jsonb; memo_opened boolean;
BEGIN
 memo_opened:=runtime_check_memo_open();
 PERFORM bill2_actor(p_actor_id);
 SELECT coalesce(jsonb_agg(jsonb_build_object('projectId',a.project_id,'strategyDraftId',
   CASE WHEN binding.draft_id IS NOT NULL THEN (SELECT d.draft_id FROM opc_drafts d WHERE d.draft_id=binding.draft_id)
   ELSE (SELECT d.draft_id FROM artifact_versions v JOIN opc_drafts d ON d.project_id=v.project_id AND d.actor_id=p_actor_id
    WHERE v.id=a.source_version_id AND opc_source_allowed(p_actor_id,v.id)
     AND NOT EXISTS(SELECT 1 FROM bill2_drafts retired WHERE retired.id=d.draft_id AND retired.revoked)
    LIMIT 1) END)
  ORDER BY b.created_at,a.platform,a.account_key),'[]'::jsonb)
 INTO accounts
 FROM opc_businesses b
 JOIN opc_accounts a ON a.business_id=b.id AND a.actor_id=p_actor_id AND a.erased_at IS NULL
 LEFT JOIN LATERAL (SELECT s.draft_id FROM opc_account_strategy_drafts s
  WHERE s.account_project_id=a.project_id AND s.actor_id=p_actor_id AND s.current LIMIT 1) binding ON true
 WHERE b.actor_id=p_actor_id;
 drafts:=opc_query(p_actor_id);
 PERFORM runtime_check_memo_close(memo_opened);
 RETURN jsonb_build_object('accounts',accounts,'drafts',drafts);
EXCEPTION WHEN OTHERS THEN
 PERFORM runtime_check_memo_close(memo_opened);
 RAISE;
END $function$;

REVOKE ALL ON FUNCTION public.opc_home(uuid) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.opc_home(uuid) TO service_role;

COMMIT;
