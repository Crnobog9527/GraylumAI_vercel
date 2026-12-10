-- 0552 (ADMIN-OVERHAUL, Owner 2026-12-03 "做，没人用过就能删"): a module that was created by mistake and never used can be
-- deleted from the back office. Until now a module that ever published a Skill could not be deleted at all: each publication
-- writes a registration into artifact_workflows, which points at the module, and that table is closed to every API role.
--
-- admin_delete_unused_modules does the whole deletion in one transaction: it locks the modules, decides whether any of them was
-- ever used, and only when none was removes their publication registrations and the modules, then archives a Skill that no
-- module uses any more (the same archive the back office performs: nothing is deleted from skills or its packages).
-- "Used" means any of: a conversation, a project or an account under the module; a feature card pointing at it; a draft,
-- a slice pair or a reference configuration that points at one of its registrations; a turn whose policy names it (mentor
-- steps, a Skill pinned to a chat, a report); or a registration that the back office did not write (id not 'admin-…').
-- An ordinary chat is the one use that leaves no record of its module: the model may load any published Skill of the
-- catalog (load_skill writes no row), and a Skill the user picked is kept only while the turn waits for credits. So a module
-- that ever had a Skill counts as used as soon as any chat turn was opened after the module was created: before that no
-- chat can have loaded it, after that nobody can tell. This refuses more than was really used, never less.
-- When one module of the batch was used, nothing is deleted and the answer says which module and why.
--
-- Compatibility: this only adds a function. The old application never calls it and keeps working (it still refuses to delete a
-- published module, as before). The new application calls it and, on a database without it, falls back to the old plain
-- delete, so the code may be merged and deployed before or after this migration.
-- Repeatable: CREATE OR REPLACE gives the same function on reapplication; REVOKE and GRANT are idempotent. No table, column,
-- constraint or row is changed by the migration itself.
-- Recovery: REVOKE EXECUTE ON FUNCTION public.admin_delete_unused_modules(uuid,uuid[]) FROM service_role (the application
-- then falls back to the plain delete), or DROP FUNCTION. Modules already deleted through it were unused by definition; they
-- and their registrations are not restored by a rollback and are re-created by publishing again. A Skill it archived becomes
-- available again when it is published again.

BEGIN;

-- admin_delete_unused_modules(uuid,uuid[])
CREATE OR REPLACE FUNCTION public.admin_delete_unused_modules(p_actor_id uuid, p_module_ids uuid[])
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
 SET lock_timeout TO '3s'
AS $function$
DECLARE
 v_ids uuid[];
 v_blocked jsonb;
 v_skills uuid[];
 v_archived uuid[];
BEGIN
 IF NOT EXISTS(SELECT 1 FROM profiles WHERE id=p_actor_id AND role='admin' AND status='active' AND is_deleted='false') THEN
  RAISE EXCEPTION 'administrator required' USING ERRCODE='42501';
 END IF;
 IF p_module_ids IS NULL OR cardinality(p_module_ids) NOT BETWEEN 1 AND 100 THEN
  RAISE EXCEPTION 'between 1 and 100 modules' USING ERRCODE='22023';
 END IF;

 -- Lock the modules, in id order so two deletions cannot deadlock. A conversation, project, account, registration or card
 -- that starts to reference one of them meanwhile needs a key lock on the same row: it waits for this transaction and then
 -- fails its foreign key, so nothing can become "used" between the check below and the delete. A module that another
 -- deletion removed while this one waited is simply no longer found.
 SELECT coalesce(array_agg(locked.id), '{}') INTO v_ids
 FROM (SELECT m.id FROM modules m WHERE m.id=ANY(p_module_ids) ORDER BY m.id FOR UPDATE) locked;

 SELECT jsonb_agg(jsonb_build_object('id', used.id, 'reason', used.reason) ORDER BY used.id) INTO v_blocked
 FROM (
  SELECT m.id, CASE
    WHEN EXISTS(SELECT 1 FROM conversations c WHERE c.module_id=m.id) THEN 'conversations'
    WHEN EXISTS(SELECT 1 FROM turns t WHERE m.id::text IN (t.policy->'mentor'->>'moduleId',
      t.policy->'workSkill'->>'moduleId', t.policy->'report'->>'moduleId')) THEN 'conversations'
    WHEN EXISTS(SELECT 1 FROM artifact_projects p WHERE p.module_id=m.id) THEN 'projects'
    WHEN EXISTS(SELECT 1 FROM artifact_accounts a WHERE a.module_id=m.id) THEN 'accounts'
    WHEN EXISTS(SELECT 1 FROM opc_drafts d JOIN artifact_workflows w ON w.id=d.registration WHERE w.module_id=m.id) THEN 'drafts'
    WHEN EXISTS(SELECT 1 FROM agent_slice_pairs s JOIN artifact_workflows w ON w.id IN (s.script_workflow, s.title_workflow)
      WHERE w.module_id=m.id) THEN 'drafts'
    WHEN EXISTS(SELECT 1 FROM artifact_reference_configs r JOIN artifact_workflows w ON w.id IN (r.source_workflow, r.target_workflow)
      WHERE w.module_id=m.id) THEN 'drafts'
    -- A card of the same batch goes with it; any other card still needs the module.
    WHEN EXISTS(SELECT 1 FROM modules card WHERE card.link_module_id=m.id AND NOT (card.id=ANY(v_ids))) THEN 'cards'
    -- A registration the back office did not write (a seeded one): not this function's to remove.
    WHEN EXISTS(SELECT 1 FROM artifact_workflows w WHERE w.module_id=m.id AND w.id NOT LIKE 'admin-%') THEN 'other'
    -- An ordinary chat records no module (see the header): any chat turn opened since a module with a Skill was created
    -- may have loaded it. A chat reads its catalog before it opens its turn, so a chat that could see the module opened later.
    WHEN (m.skill_id IS NOT NULL OR EXISTS(SELECT 1 FROM artifact_workflows w WHERE w.module_id=m.id))
      AND EXISTS(SELECT 1 FROM turns t WHERE t.kind='chat' AND t.opened_at>=m.created_at) THEN 'chat'
   END reason
  FROM modules m WHERE m.id=ANY(v_ids)
 ) used WHERE used.reason IS NOT NULL;

 IF v_blocked IS NOT NULL THEN
  RETURN jsonb_build_object('deleted', '[]'::jsonb, 'blocked', v_blocked, 'archivedSkills', '[]'::jsonb);
 END IF;

 SELECT coalesce(array_agg(DISTINCT m.skill_id), '{}') INTO v_skills FROM modules m WHERE m.id=ANY(v_ids) AND m.skill_id IS NOT NULL;
 DELETE FROM artifact_workflows w WHERE w.module_id=ANY(v_ids);
 -- Cards of the batch first (a card points at its module), then the rest.
 DELETE FROM modules m WHERE m.id=ANY(v_ids) AND m.link_module_id IS NOT NULL;
 DELETE FROM modules m WHERE m.id=ANY(v_ids);

 -- A Skill left without any module is taken out of service the way the back office archives one; its packages stay.
 WITH archived AS (
  UPDATE skills s SET status='archived', archived_by=p_actor_id, archived_at=clock_timestamp(), updated_by=p_actor_id
  WHERE s.id=ANY(v_skills) AND s.status='published' AND NOT EXISTS(SELECT 1 FROM modules m WHERE m.skill_id=s.id)
  RETURNING s.id
 ) SELECT coalesce(array_agg(id), '{}') INTO v_archived FROM archived;

 RETURN jsonb_build_object('deleted', to_jsonb(v_ids), 'blocked', '[]'::jsonb, 'archivedSkills', to_jsonb(v_archived));
END $function$;

REVOKE ALL ON FUNCTION public.admin_delete_unused_modules(uuid,uuid[]) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.admin_delete_unused_modules(uuid,uuid[]) TO service_role;

COMMIT;
