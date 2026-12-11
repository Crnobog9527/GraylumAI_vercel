-- Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved.
-- DB-PERF (library): the library shows only how many strategy versions an account has, but it built the account's
-- whole strategy history for that (a profile and the information of every step of every version) and took the array
-- length. This moves "which versions this actor may see for this account" into one internal function,
-- opc_account_strategy_versions, with the exact checks and filter the history used: the project lock, the
-- erased/content-deleted refusal, the active-actor check, the live-source check and opc_source_allowed on every
-- version. opc_account_strategy_history builds its details from that set, unchanged in output; opc_library only
-- counts the same set. History details are still built only when the history itself is opened.
-- Compatibility: signatures and outputs of opc_library and opc_account_strategy_history are unchanged, so code on
-- either side of this migration reads the same values. Repeatable (CREATE OR REPLACE, REVOKE/GRANT).
-- Recovery: re-create opc_library and opc_account_strategy_history from packages/db/functions/opc/ as of 0567 (git
-- show <0567 commit>:packages/db/functions/opc/<name>.sql), then DROP FUNCTION
-- public.opc_account_strategy_versions(uuid,uuid). No data is written, so nothing else needs restoring.
BEGIN;
SET LOCAL lock_timeout = '5s';

CREATE OR REPLACE FUNCTION public.opc_account_strategy_versions(p_actor_id uuid, p_account_project_id uuid)
 RETURNS TABLE(version_id uuid, source_version integer, version_created_at timestamptz, version_source text, ordinal integer)
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE a opc_accounts;binding opc_account_strategy_drafts;root artifact_versions;
BEGIN
 -- D7 account strategy boundary
 PERFORM 1 FROM artifact_projects WHERE id=p_account_project_id AND actor_id=p_actor_id FOR SHARE;
 IF EXISTS(SELECT 1 FROM artifact_projects WHERE id=p_account_project_id AND actor_id=p_actor_id
  AND (erased_at IS NOT NULL OR content_deleted_at IS NOT NULL))
 THEN RAISE EXCEPTION 'CONTENT_ERASED' USING ERRCODE='42501'; END IF;

 PERFORM bill2_actor(p_actor_id);
 SELECT * INTO a FROM opc_accounts WHERE project_id=p_account_project_id AND actor_id=p_actor_id;
 IF a.project_id IS NULL OR NOT opc_source_allowed(p_actor_id,a.source_version_id) THEN RAISE EXCEPTION 'OPC_DENIED';END IF;
 SELECT * INTO binding FROM opc_account_strategy_drafts WHERE account_project_id=a.project_id AND current;
 SELECT * INTO root FROM artifact_versions WHERE id=coalesce(binding.root_source_version_id,a.source_version_id);
 RETURN QUERY
  SELECT v.id,v.version,v.created_at,CASE WHEN v.project_id=root.project_id THEN 'shared' ELSE 'account' END,
   (row_number() OVER (ORDER BY v.created_at,v.id))::integer
  FROM artifact_versions v WHERE opc_source_allowed(p_actor_id,v.id) AND
   (v.project_id=root.project_id AND v.version<=root.version OR
    v.project_id IN (SELECT d.project_id FROM opc_account_strategy_drafts h JOIN opc_drafts d ON d.draft_id=h.draft_id
      WHERE h.account_project_id=a.project_id AND h.actor_id=p_actor_id));
END $function$;

CREATE OR REPLACE FUNCTION public.opc_account_strategy_history(p_actor_id uuid, p_account_project_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE result jsonb;
BEGIN
 -- Which versions are visible, and every refusal, live in opc_account_strategy_versions (shared with opc_library).
 SELECT coalesce(jsonb_agg(jsonb_build_object('id',history.version_id,'version',history.ordinal,'sourceVersion',history.source_version,
  'source',history.version_source,'profile',opc_profile(history.version_id),'createdAt',history.version_created_at,
  'information',(SELECT jsonb_object_agg(step->>'id',jsonb_build_object('title',step->>'title','schema',step->'information','values',r.steps->(step->>'id')->'information'))
   FROM artifact_versions v JOIN artifact_rounds r ON r.id=v.round_id CROSS JOIN LATERAL jsonb_array_elements(r.workflow->'steps') step WHERE v.id=history.version_id))
  ORDER BY history.ordinal DESC),'[]'::jsonb) INTO result
 FROM opc_account_strategy_versions(p_actor_id,p_account_project_id) history;
 RETURN result;
END $function$;

CREATE OR REPLACE FUNCTION public.opc_library(p_actor_id uuid, p_search text DEFAULT ''::text, p_from date DEFAULT NULL::date, p_to date DEFAULT NULL::date)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE source jsonb;business jsonb;account jsonb;businesses jsonb:='[]';accounts jsonb;binding opc_account_strategy_drafts;d opc_drafts;r artifact_rounds;version_count integer;memo_opened boolean;
BEGIN
 memo_opened:=runtime_check_memo_open();
 source:=opc_library_before_account_strategy(p_actor_id,p_search,p_from,p_to);
 FOR business IN SELECT x.value FROM jsonb_array_elements(source->'businesses') x LOOP
  accounts:='[]';
  FOR account IN SELECT x.value FROM jsonb_array_elements(business->'accounts') x LOOP
   SELECT * INTO binding FROM opc_account_strategy_drafts WHERE account_project_id=(account->>'projectId')::uuid AND actor_id=p_actor_id AND current;
   -- The library remains readable with redacted content after a source is
   -- withdrawn. Direct strategy-history reads still require a live source.
   -- Only the number of versions is shown here: count the history's visible set without building its details.
   IF account->>'sourceVersionId' IS NOT NULL THEN
    SELECT count(*)::integer INTO version_count FROM opc_account_strategy_versions(p_actor_id,(account->>'projectId')::uuid);
   ELSE
    version_count:=0;
   END IF;
   account:=account||jsonb_build_object('sourceVersion',version_count,'pendingStrategyDraftId',NULL);
   IF binding.draft_id IS NOT NULL THEN
    SELECT * INTO d FROM opc_drafts WHERE draft_id=binding.draft_id;
    SELECT * INTO r FROM artifact_rounds WHERE id=d.round_id;
    account:=account||jsonb_build_object('strategyDraftId',d.draft_id,
     'pendingStrategyDraftId',CASE WHEN r.state='draft' THEN d.draft_id ELSE NULL END);
   END IF;
   accounts:=accounts||account;
  END LOOP;
  businesses:=businesses||jsonb_set(business,'{accounts}',accounts);
 END LOOP;
 PERFORM runtime_check_memo_close(memo_opened);
 RETURN jsonb_set(source,'{businesses}',businesses);
EXCEPTION WHEN OTHERS THEN
 PERFORM runtime_check_memo_close(memo_opened);
 RAISE;
END $function$;

-- Internal only: called by the two SECURITY DEFINER functions above, never by an API role.
REVOKE ALL ON FUNCTION public.opc_account_strategy_versions(uuid,uuid) FROM PUBLIC,anon,authenticated,service_role;
REVOKE ALL ON FUNCTION public.opc_account_strategy_history(uuid,uuid) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.opc_account_strategy_history(uuid,uuid) TO service_role;
REVOKE ALL ON FUNCTION public.opc_library(uuid,text,date,date) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.opc_library(uuid,text,date,date) TO service_role;

COMMIT;
