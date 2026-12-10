-- Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved.
-- DB-PERF J: same RPC signatures and ACLs for old and new callers.
-- Recovery: restore the two changed functions from the pre-migration full
-- definitions in packages/db/functions/opc, then drop session_messages_visible_activity.
BEGIN;
SET LOCAL lock_timeout = '5s';

-- Latest visible activity is ordered by created_at, whereas history is ordered by seq.
CREATE INDEX IF NOT EXISTS session_messages_visible_activity
 ON public.session_messages(session_id,created_at DESC) WHERE visible AND deleted_at IS NULL;

CREATE OR REPLACE FUNCTION public.opc_free_conversations(p_actor_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
-- 0232 conversation name; 0444 conversations of the turn path

DECLARE conversations jsonb;memo_opened boolean;
BEGIN
 -- DB-PERF PR-7b-B memo scope: identical permission sub-checks of this list are evaluated once (0367).
 memo_opened:=runtime_check_memo_open();
 PERFORM bill2_actor(p_actor_id);
 WITH ranked AS MATERIALIZED (
 SELECT s.id,s.scope,first_compare.id AS compare_id,first_compare.question AS compare_question,first_compare.created_at AS compare_at,
  first_msg.content AS message_text,first_msg.created_at AS message_at,activity.last_activity
 FROM runtime_sessions s
 -- FUSION-COMPARE first message: a conversation that so far holds only a compare
 LEFT JOIN LATERAL (
  SELECT c.id,c.question,c.created_at FROM fusion_compares c
  WHERE c.session_id=s.id AND c.actor_id=p_actor_id AND c.state<>'refused' AND NOT (c.state='admitting' AND c.created_at<=clock_timestamp()-interval '5 minutes')
  ORDER BY c.created_at,c.id LIMIT 1
 ) first_compare ON true
 -- CORE-PATH-V2: a conversation of the turn path has no execution; its first visible user message names it.
 LEFT JOIN LATERAL (
  SELECT m.content,m.created_at FROM session_messages m
  WHERE m.session_id=s.id AND m.role='user' AND m.visible AND m.deleted_at IS NULL
  ORDER BY m.seq LIMIT 1
 ) first_msg ON true
 CROSS JOIN LATERAL (
  SELECT greatest((SELECT max(c.created_at) FROM fusion_compares c
   WHERE c.session_id=s.id AND c.actor_id=p_actor_id AND c.state<>'refused' AND NOT (c.state='admitting' AND c.created_at<=clock_timestamp()-interval '5 minutes')),
   (SELECT max(greatest(t.opened_at,t.closed_at)) FROM turns t WHERE t.session_id=s.id AND t.actor_id=p_actor_id),
   (SELECT max(m.created_at) FROM session_messages m WHERE m.session_id=s.id AND m.visible AND m.deleted_at IS NULL)) AS last_activity
 ) activity
 WHERE s.actor_id=p_actor_id AND s.erased_at IS NULL AND s.content_deleted_at IS NULL
  AND s.scope->>'kind'='positioning_draft'
  AND NOT EXISTS (SELECT 1 FROM opc_drafts d WHERE d.session_id=s.id)
  AND NOT EXISTS (SELECT 1 FROM opc_topic_workspaces t WHERE t.session_id=s.id)
  AND (first_compare.id IS NOT NULL OR first_msg.created_at IS NOT NULL)
 ORDER BY activity.last_activity DESC,s.id
 ), recent AS MATERIALIZED (
 -- Check the ranked list until 100 allowed rows have been found. Empty sessions
 -- cannot contribute a result. A denied row never uses a place in the limit.
 SELECT * FROM ranked WHERE bill2_scope_allowed(p_actor_id,scope)
 ORDER BY last_activity DESC,id LIMIT 100
 )
 SELECT coalesce(jsonb_agg(jsonb_build_object(
  'sessionId',s.id,
  'title',coalesce((SELECT n.name FROM runtime_session_names n WHERE n.session_id=s.id AND n.actor_id=p_actor_id),
   CASE WHEN s.message_at IS NOT NULL AND (s.compare_at IS NULL OR s.message_at<=s.compare_at)
      THEN left(coalesce(nullif(btrim(s.message_text),''),'新对话'),80)
     WHEN s.compare_question IS NOT NULL THEN left(coalesce(nullif(btrim(s.compare_question),''),'新对话'),80) ELSE '对话记录' END),
  'lastActivityAt',s.last_activity
 ) ORDER BY s.last_activity DESC,s.id),'[]'::jsonb) INTO conversations
 FROM recent s;
 PERFORM runtime_check_memo_close(memo_opened);
 RETURN conversations;
END $function$;

-- Enrich the base library in one query. Previously every item ran three
-- separate SELECTs and copied the growing JSON array. Keep each live source
-- check at its own boundary and preserve the base function's array order.
CREATE OR REPLACE FUNCTION public.opc_library_before_account_strategy(
 p_actor_id uuid, p_search text DEFAULT ''::text, p_from date DEFAULT NULL::date, p_to date DEFAULT NULL::date)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE source jsonb; businesses jsonb;
BEGIN
 source:=opc_library_before_workspace_ui(p_actor_id,p_search,p_from,p_to);
 SELECT coalesce(jsonb_agg(jsonb_set(b.value,'{accounts}',accounts.value) ORDER BY b.ordinality),'[]'::jsonb)
 INTO businesses FROM jsonb_array_elements(source->'businesses') WITH ORDINALITY b
 CROSS JOIN LATERAL (
  SELECT coalesce(jsonb_agg(jsonb_set(a.value,'{items}',items.value) || jsonb_build_object(
   'displayName',coalesce(au.display_name,a.value->>'account'),'uiRevision',coalesce(au.revision,1),
   'sourceVersionId',v.id,'sourceVersion',v.version,'profile',CASE WHEN v.id IS NOT NULL THEN opc_profile(v.id) END)
   ORDER BY a.ordinality),'[]'::jsonb) AS value
  FROM jsonb_array_elements(b.value->'accounts') WITH ORDINALITY a
  LEFT JOIN opc_account_ui au ON au.actor_id=p_actor_id AND au.account_project_id=(a.value->>'projectId')::uuid
  LEFT JOIN opc_accounts ac ON ac.actor_id=p_actor_id AND ac.project_id=(a.value->>'projectId')::uuid
  LEFT JOIN LATERAL (
   SELECT av.id,av.version FROM artifact_versions av
   WHERE av.id=ac.source_version_id AND opc_source_allowed(p_actor_id,av.id) OFFSET 0
  ) v ON true
  CROSS JOIN LATERAL (
   SELECT coalesce(jsonb_agg(i.value || jsonb_build_object(
    'createdAt',p.created_at,'chatName',coalesce(ui.display_name,i.value->>'title'),'pinned',coalesce(ui.pinned,false),
    'archived',coalesce(ui.archived,false),'deleted',coalesce(ui.deleted,false),'uiRevision',coalesce(ui.revision,1),
    'publication',jsonb_build_object('revision',coalesce(pub.revision,1),'plannedDate',pub.planned_date,
     'status',coalesce(pub.status,'unpublished'),'publishedDate',pub.published_date,'publishedVersion',pub.published_version))
    ORDER BY i.ordinality),'[]'::jsonb) AS value
   FROM jsonb_array_elements(a.value->'items') WITH ORDINALITY i
   LEFT JOIN artifact_projects p ON p.id=(i.value->>'workItemId')::uuid AND p.actor_id=p_actor_id
   LEFT JOIN opc_work_ui ui ON ui.work_item_id=(i.value->>'workItemId')::uuid AND ui.actor_id=p_actor_id
   LEFT JOIN opc_publication_ui pub ON pub.work_item_id=(i.value->>'workItemId')::uuid AND pub.actor_id=p_actor_id
  ) items
 ) accounts;
 RETURN jsonb_set(source,'{businesses}',businesses);
END $function$;

COMMIT;
