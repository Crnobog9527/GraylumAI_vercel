-- Today's tasks, local workspace only. Repeatable, no grants or backfill.
-- Disable writes first on rollback. Retain task evidence and durable receipts.
BEGIN;
SET LOCAL lock_timeout = '5s';

CREATE OR REPLACE FUNCTION public.growth_position_erasure(a uuid, projects uuid[], versions uuid[])
 RETURNS void
 LANGUAGE plpgsql
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE link record;
BEGIN
 -- Sync receipts carry no work refs. Retire them with their active brand source.
 PERFORM public.growth_day_erase(a,o.id,NULL) FROM public.opc_businesses o
 WHERE o.actor_id=a AND o.current_source_version_id=ANY(versions);
 -- The source may be withdrawn before its binding is deleted. Keep other
 -- platforms even if the shared operation receipt becomes a tombstone.
 UPDATE growth_stages SET transition_basis='{"unavailable":true}'
 WHERE actor_id=a AND (transition_basis->>'brandVersionId')::uuid=ANY(versions);
 FOR link IN SELECT business_id,platform,id FROM growth_strategy_bindings
   WHERE actor_id=a AND (account_project_id=ANY(projects) OR effective_version_id=ANY(versions)
    OR root_version_id=ANY(versions) OR base_version_id=ANY(versions))
   -- A paused platform awaiting positioning review has no current binding.
   -- Match such rows only on actual account removal, not on a version change.
   UNION ALL SELECT business_id,platform,NULL::uuid FROM opc_accounts
    WHERE actor_id=a AND project_id=ANY(projects)
 LOOP
  UPDATE growth_stages SET transition_basis=jsonb_set(transition_basis,ARRAY['rows',link.platform],'{"unavailable":true}')
   WHERE actor_id=a AND business_id=link.business_id
    AND transition_basis->'rows'->link.platform->'bindingId'=coalesce(to_jsonb(link.id),'null'::jsonb);
 END LOOP;
 PERFORM public.growth_day_detach(a,l.business_id,NULL,l.platform,l.id)
 FROM public.growth_strategy_bindings l WHERE l.actor_id=a AND (l.account_project_id=ANY(projects)
  OR l.brand_version_id=ANY(versions) OR l.effective_version_id=ANY(versions) OR l.root_version_id=ANY(versions)
  OR l.base_version_id=ANY(versions));
 PERFORM public.growth_day_erase(a,owner.id,ARRAY(SELECT x FROM unnest(projects||versions) x
  WHERE NOT EXISTS (SELECT FROM opc_accounts ac WHERE ac.project_id=x AND ac.actor_id=a)))
 FROM opc_businesses owner WHERE owner.actor_id=a;

 -- Capture links before any cascades or automatic trial withdrawals.
 PERFORM growth_plan_erase(a,growth_plan_sources(a,projects,versions));
 -- Simulations have no external job. A deleted secondary account must not leave an orphaned pending lock.
 DELETE FROM growth_publications g USING growth_target_snapshots s
  WHERE g.actor_id=a AND g.simulated AND g.id=s.publication_id AND s.actor_id=a AND
   (s.account_project_id=ANY(projects) OR s.work_item_id=ANY(projects));
 DELETE FROM growth_work_origins WHERE actor_id=a AND work_item_id=ANY(projects);
 UPDATE growth_account_profile_versions SET bio='',sources=sources-'bio'||
  jsonb_build_object('bio',jsonb_build_object('kind','inherited','ref',account_project_id,'at',created_at))
 WHERE actor_id=a AND sources#>>'{bio,kind}'='simulated' AND (sources#>>'{bio,ref}')::uuid=ANY(versions);
 UPDATE growth_requests SET deleted=true,business_id=NULL,command=NULL,input_hash=NULL,result=NULL,object_ids='{}',created_at=NULL
 WHERE actor_id=a AND durable AND NOT deleted AND object_ids && (projects||versions);
END $function$;

CREATE OR REPLACE FUNCTION public.growth_day_before_loss()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'pg_temp'
AS $function$
DECLARE source uuid; b uuid;
BEGIN
 IF TG_TABLE_NAME='social_connections' THEN
  -- Keep evidence on closed days. Never replay a manual override for a disconnected account.
  IF OLD.business_id IS NOT NULL AND (TG_OP='DELETE' OR NEW.status IN ('deleting','disconnected')
     OR NEW.business_id IS DISTINCT FROM OLD.business_id OR NEW.account_project_id IS DISTINCT FROM OLD.account_project_id) THEN
   UPDATE public.growth_requests SET deleted=true,business_id=NULL,command=NULL,input_hash=NULL,result=NULL,
    object_ids='{}',created_at=NULL WHERE actor_id=OLD.actor_id AND business_id=OLD.business_id
    AND command='day_priority' AND OLD.id=ANY(object_ids);
   DELETE FROM public.growth_day_tasks WHERE actor_id=OLD.actor_id AND business_id=OLD.business_id
    AND day_end>statement_timestamp() AND OLD.id=ANY(refs);
  END IF;
 ELSIF TG_TABLE_NAME='growth_strategy_bindings' THEN
  PERFORM public.growth_day_detach(OLD.actor_id,OLD.business_id,NULL,OLD.platform,OLD.id);
 ELSIF TG_TABLE_NAME='growth_work_targets' THEN
  PERFORM public.growth_day_detach(OLD.actor_id,OLD.business_id,OLD.work_item_id,OLD.platform,OLD.id);
 ELSIF TG_TABLE_NAME='growth_target_snapshots' THEN
  PERFORM public.growth_day_erase(OLD.actor_id,OLD.business_id,ARRAY[OLD.publication_id,OLD.id]);
 ELSE
  IF TG_TABLE_NAME='opc_work_ui' THEN source:=OLD.work_item_id;
  ELSE source:=OLD.id;
  END IF;
  FOR b IN SELECT DISTINCT business_id FROM public.growth_day_tasks WHERE actor_id=OLD.actor_id AND source=ANY(refs)
   UNION SELECT business_id FROM public.growth_requests WHERE actor_id=OLD.actor_id AND command='day_priority' AND source=ANY(object_ids)
  LOOP
   PERFORM public.growth_day_erase(OLD.actor_id,b,ARRAY[source]);
  END LOOP;
 END IF;
 IF TG_OP='DELETE' THEN RETURN OLD; END IF;
 RETURN NEW;
END $function$;

CREATE OR REPLACE TRIGGER day_connection BEFORE DELETE OR UPDATE OF status,business_id,account_project_id
 ON public.social_connections FOR EACH ROW EXECUTE FUNCTION public.growth_day_before_loss();

COMMIT;
