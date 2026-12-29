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

-- Materialize the authorized rows once per list. Each page keeps its original size and snapshot.
CREATE OR REPLACE FUNCTION public.growth_day_pages(a uuid, b uuid, platform_filter text DEFAULT NULL::text, history date DEFAULT NULL::date, page_offset integer DEFAULT NULL)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET jit TO 'off'
 SET search_path TO 'pg_catalog', 'pg_temp'
AS $function$
DECLARE ctx record; d date; result jsonb;
BEGIN
 SELECT * INTO ctx FROM public.growth_day_scope(a,b,statement_timestamp());
 d:=coalesce(history,ctx.day);
 IF page_offset<0 OR page_offset%80<>0 OR platform_filter NOT IN ('youtube','instagram','tiktok','x') OR d>ctx.day THEN PERFORM public.growth_refuse('GROWTH_INPUT_INVALID'); END IF;
 WITH current_facts AS MATERIALIZED (
  SELECT * FROM public.growth_day_facts(a,b,ctx.sid,ctx.tz) WHERE d=ctx.day
 ), visible AS MATERIALIZED (
  SELECT t.*,left(coalesce(
   (SELECT ap.work_title FROM public.artifact_projects ap WHERE ap.actor_id=a AND ap.id=t.work_id),
   (SELECT sl.title FROM public.growth_plan_slots sl WHERE sl.id=t.slot_id AND sl.actor_id=a AND sl.business_id=b)),200) label,
   platform_filter IS NULL OR platform_filter=ANY(t.platforms) matches
  FROM public.growth_day_tasks t
  LEFT JOIN current_facts f ON f.task_key=t.task_key
  WHERE t.actor_id=a AND t.business_id=b AND t.local_day=d AND t.status NOT IN ('withdrawn','replaced')
   AND CASE WHEN d<ctx.day THEN public.growth_day_history_allowed(t)
     ELSE t.platforms=f.platforms AND (t.status<>'done' OR f.status='done' AND t.event_id=f.event_id
      AND t.occurred_at=f.occurred_at) END
 ), ranked AS MATERIALIZED (
  SELECT *,row_number() OVER (ORDER BY (status IN ('failed','paused')) DESC,status='done',
    coalesce(manual_level,auto_level),due_on NULLS LAST,task_key COLLATE "C") AS pos
  FROM visible WHERE matches
 ), counts AS (
  SELECT encode(sha256(convert_to(coalesce(string_agg(task_id::text||':'||revision::text,',' ORDER BY task_id),''),'utf8')),'hex') snapshot,
   count(*) FILTER(WHERE NOT simulated) total,count(*) FILTER(WHERE NOT simulated AND status='done') done,
   count(*) FILTER(WHERE NOT simulated AND matches) selected,count(*) FILTER(WHERE NOT simulated AND matches AND status='done') completed,
   count(*) FILTER(WHERE simulated AND matches) sims,count(*) FILTER(WHERE simulated AND matches AND status='done') simulated_done
  FROM visible
 )
 SELECT jsonb_agg(jsonb_build_object('businessId',b,'day',d,'zone',coalesce((SELECT zone FROM visible LIMIT 1),ctx.tz),
  'recorded',EXISTS(SELECT FROM visible),'global',jsonb_build_array(total,done),'selected',jsonb_build_array(selected,completed),
  'snapshot',snapshot,'nextOffset',CASE WHEN selected+sims>off+80 THEN off+80 END,
  'simulated',jsonb_build_array(sims,simulated_done),'tasks',coalesce((
    SELECT jsonb_agg(jsonb_build_object('taskKey',task_key,'label',label,'node',node,'platforms',platforms,'revision',revision,
      'slotId',slot_id,'workId',work_id,'publicationId',publication_id,'stageId',stage_id,
      'dueOn',due_on,'auto',auto_level,'manual',manual_level,'reason',reason,'remaining',remaining,
      'status',status,'simulated',simulated,'occurredAt',occurred_at)
      ORDER BY pos)
    FROM ranked WHERE pos>off AND pos<=off+80),'[]')) ORDER BY off) INTO result
 FROM counts CROSS JOIN LATERAL generate_series(coalesce(page_offset,0)::bigint,
   coalesce(page_offset,greatest(selected+sims-1,0)),80) off;
 IF EXISTS(SELECT FROM jsonb_array_elements(result) part WHERE octet_length(part::text)>200000) THEN PERFORM public.growth_refuse('GROWTH_INPUT_INVALID'); END IF;
 RETURN result;
END $function$;

CREATE OR REPLACE FUNCTION public.growth_day_read(a uuid, b uuid, platform_filter text DEFAULT NULL::text, history date DEFAULT NULL::date, page_offset integer DEFAULT 0)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET jit TO 'off'
 SET search_path TO 'pg_catalog', 'pg_temp'
AS $function$
BEGIN
 IF page_offset IS NULL THEN PERFORM public.growth_refuse('GROWTH_INPUT_INVALID'); END IF;
 RETURN public.growth_day_pages(a,b,platform_filter,history,page_offset)->0;
END $function$;

REVOKE ALL ON FUNCTION public.growth_day_pages(uuid,uuid,text,date,integer) FROM PUBLIC,anon,authenticated,service_role;
COMMIT;
