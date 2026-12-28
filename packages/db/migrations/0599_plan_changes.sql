/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
-- F-4a after work_versions. Existing callers retain publication and change guards.
-- No application grants. Keep writes closed until final assembly and v2 reads are verified.
-- Additive and repeatable. On rollback stop confirmations first, retain receipts,
-- existing withdrawals and guarded legacy functions. Never replay an old save over this.
BEGIN;
SET LOCAL lock_timeout='5s';
ALTER TABLE public.growth_plan_slots
 ADD COLUMN IF NOT EXISTS reminder_enabled boolean NOT NULL DEFAULT true,
 ADD COLUMN IF NOT EXISTS undone_add boolean NOT NULL DEFAULT false
   CHECK(NOT undone_add OR (state='removed' AND title IS NULL AND direction IS NULL AND work_item_id IS NULL));
ALTER TABLE public.opc_work_ui ADD COLUMN IF NOT EXISTS reminder_on date,
 ADD COLUMN IF NOT EXISTS reminder_revision bigint NOT NULL DEFAULT 1 CHECK(reminder_revision>0);

CREATE TABLE IF NOT EXISTS public.growth_plan_changes(
 change_id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
 actor_id uuid NOT NULL, business_id uuid NOT NULL, stage_id uuid, direct_work uuid,
 request_id uuid NOT NULL, undo_of uuid, kind text NOT NULL CHECK(kind IN ('plan','joint','reminder','undo')),
 applied_on date NOT NULL, zone text NOT NULL, rule_version int NOT NULL DEFAULT 1 CHECK(rule_version=1),
 created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 slots uuid[] NOT NULL, works uuid[] NOT NULL, trials uuid[] NOT NULL, publications uuid[] NOT NULL,
 accounts uuid[] NOT NULL, versions uuid[] NOT NULL, withdrawn uuid[] NOT NULL,
 before_state jsonb NOT NULL, after_state jsonb NOT NULL,
 CHECK((stage_id IS NULL)=(direct_work IS NOT NULL)),
 CHECK((kind='undo')=(undo_of IS NOT NULL) AND undo_of IS DISTINCT FROM change_id),
 CHECK(kind='undo' OR (kind='reminder')=(direct_work IS NOT NULL)),
 CHECK(cardinality(slots) BETWEEN 0 AND 100 AND (stage_id IS NULL)=(cardinality(slots)=0)),
 CHECK(octet_length(before_state::text)<=1000000 AND octet_length(after_state::text)<=1000000),
 FOREIGN KEY(actor_id,business_id) REFERENCES public.opc_businesses(actor_id,id) ON DELETE CASCADE,
 FOREIGN KEY(stage_id,business_id) REFERENCES public.growth_stages(id,business_id) ON DELETE CASCADE,
 UNIQUE(actor_id,request_id), UNIQUE(actor_id,business_id,change_id),
 FOREIGN KEY(actor_id,business_id,undo_of) REFERENCES public.growth_plan_changes(actor_id,business_id,change_id) ON DELETE CASCADE
);
CREATE UNIQUE INDEX IF NOT EXISTS growth_plan_once ON public.growth_plan_changes(undo_of) WHERE undo_of IS NOT NULL;
CREATE INDEX IF NOT EXISTS growth_plan_history ON public.growth_plan_changes(actor_id,business_id,stage_id,created_at,change_id);
CREATE INDEX IF NOT EXISTS growth_plan_direct ON public.growth_plan_changes(actor_id,business_id,direct_work,created_at,change_id)
 WHERE direct_work IS NOT NULL;
CREATE INDEX IF NOT EXISTS growth_plan_dependencies ON public.growth_plan_changes
 USING gin ((slots||works||trials||publications||accounts||versions));
ALTER TABLE public.growth_plan_changes ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.growth_plan_changes FROM PUBLIC,anon,authenticated,service_role;

-- Invoke before unlinking a source. A matching member removes the entire pair,
-- including both request payloads. NULL dependencies means account-wide erasure.
CREATE OR REPLACE FUNCTION public.growth_plan_erase(a uuid, deps uuid[])
RETURNS void LANGUAGE plpgsql SET search_path=public,pg_temp AS $$
DECLARE roots uuid[];
BEGIN
 SELECT array_agg(coalesce(undo_of,change_id)) INTO roots FROM growth_plan_changes
 WHERE actor_id=a AND (deps IS NULL OR business_id=ANY(deps) OR stage_id=ANY(deps)
   OR (slots||works||trials||publications||accounts||versions) && deps);
 -- A managed v1 action has no change row but can still refer to an erased work or trial.
 UPDATE growth_requests SET deleted=true,business_id=NULL,command=NULL,input_hash=NULL,result=NULL,object_ids='{}',created_at=NULL
 WHERE actor_id=a AND durable AND NOT deleted AND command IN ('save_slots','take_slot','decide_review','start_work','plan_direct')
   AND (deps IS NULL OR object_ids && deps);
 IF roots IS NULL THEN RETURN; END IF;
 UPDATE growth_requests SET deleted=true,business_id=NULL,command=NULL,input_hash=NULL,result=NULL,object_ids='{}',created_at=NULL
 WHERE actor_id=a AND request_id IN (SELECT c.request_id FROM growth_plan_changes c
  WHERE c.actor_id=a AND coalesce(c.undo_of,c.change_id)=ANY(roots));
 DELETE FROM growth_plan_changes WHERE actor_id=a AND change_id=ANY(roots);
END $$;

CREATE OR REPLACE FUNCTION public.growth_plan_guard()
RETURNS trigger LANGUAGE plpgsql SET search_path=public,pg_temp AS $$
BEGIN
 IF NEW.undo_of IS NOT NULL AND NOT EXISTS(SELECT FROM growth_plan_changes c WHERE c.change_id=NEW.undo_of
   AND c.actor_id=NEW.actor_id AND c.business_id=NEW.business_id AND c.undo_of IS NULL
   AND c.stage_id IS NOT DISTINCT FROM NEW.stage_id AND c.direct_work IS NOT DISTINCT FROM NEW.direct_work
   AND c.after_state=NEW.before_state AND c.slots=NEW.slots)
 THEN PERFORM growth_refuse('GROWTH_VERSION_CONFLICT'); END IF;
 RETURN NEW;
END $$;
CREATE OR REPLACE TRIGGER growth_plan_guard BEFORE INSERT ON public.growth_plan_changes
 FOR EACH ROW EXECUTE FUNCTION public.growth_plan_guard();

-- A work with no positively known safe release is never movable.
CREATE OR REPLACE FUNCTION public.growth_plan_locked(a uuid,w uuid)
RETURNS boolean LANGUAGE sql STABLE SET search_path=public,pg_temp AS $$
 SELECT EXISTS(SELECT FROM opc_work_ui WHERE actor_id=a AND work_item_id=w AND (archived OR deleted))
 OR EXISTS(SELECT FROM growth_work_origins o WHERE o.actor_id=a AND o.work_item_id=w AND NOT EXISTS(
   SELECT FROM growth_work_targets t WHERE t.work_item_id=w AND t.active))
 OR EXISTS(SELECT FROM growth_work_targets t WHERE t.actor_id=a AND t.work_item_id=w AND t.active
   AND growth_target_locked(w,t.platform))
 -- A new batch can be edited in G-2. It never makes a previously published plan movable.
 OR EXISTS(SELECT FROM growth_publications WHERE actor_id=a AND work_item_id=w AND state NOT IN ('failed','cancelled'))
 OR EXISTS(SELECT FROM social_publish_jobs WHERE actor_id=a AND work_item_id=w AND
    (state NOT IN ('failed','released') OR EXISTS(SELECT FROM jsonb_each(results) r
      WHERE coalesce(r.value->>'status','unknown') NOT IN ('failed','cancelled'))))
 OR EXISTS(SELECT FROM social_posts WHERE actor_id=a AND work_item_id=w AND NOT work_erased)
$$;

-- The public projection carries no text, media, request IDs or private version keys.
CREATE OR REPLACE FUNCTION public.growth_plan_publications(a uuid,w uuid)
RETURNS jsonb LANGUAGE sql STABLE SET search_path=public,pg_temp AS $$
 WITH jobs AS MATERIALIZED (
   SELECT x->>'platform' platform,j.state,j.id,coalesce(j.provider_post_id LIKE 'sim\_%',false) simulated
   FROM social_publish_jobs j CROSS JOIN LATERAL jsonb_array_elements(j.targets) x
    WHERE j.actor_id=a AND j.work_item_id=w AND j.state NOT IN ('released','failed')
     AND x->>'platform' IN ('x','youtube','instagram','tiktok')
 ), platforms AS (
   SELECT platform FROM jobs
   UNION SELECT platform FROM growth_work_targets WHERE actor_id=a AND work_item_id=w AND active
   UNION SELECT platform FROM growth_publications WHERE actor_id=a AND work_item_id=w
 ), states AS (
   SELECT p.platform,coalesce(j.simulated,g.simulated) simulated,CASE
    WHEN j.state='scheduled' THEN 'scheduled'
    WHEN j.state IN ('claimed','dispatching') THEN 'pending'
    WHEN j.id IS NOT NULL THEN 'unknown'
    WHEN g.state IN ('pending','unknown') AND g.cancel_requested_at IS NOT NULL THEN 'cancelling'
    WHEN g.state='pending' AND s.kind='schedule' THEN 'scheduled'
    WHEN g.state IS NOT NULL THEN g.state
    WHEN growth_target_locked(w,p.platform) THEN 'unknown' ELSE 'preparing' END status
   FROM platforms p LEFT JOIN LATERAL (
    SELECT j.* FROM jobs j WHERE j.platform=p.platform AND NOT EXISTS(
      SELECT FROM growth_publications g WHERE g.job_id=j.id AND g.platform=p.platform AND (g.state<>'pending' OR g.cancel_requested_at IS NOT NULL))
    ORDER BY j.state='unknown' DESC,j.state='scheduled' DESC,j.id LIMIT 1
   ) j ON true LEFT JOIN LATERAL (
    SELECT * FROM growth_publications pub WHERE pub.actor_id=a AND pub.work_item_id=w AND pub.platform=p.platform
    ORDER BY pub.state IN ('pending','unknown') DESC,pub.state='published' DESC,pub.created_at DESC,pub.id DESC LIMIT 1
   ) g ON true LEFT JOIN growth_target_snapshots s ON s.publication_id=g.id
 )
 SELECT coalesce(jsonb_agg(jsonb_build_object('platform',platform,'status',status,'simulated',coalesce(simulated,false))
   ORDER BY platform),'[]') FROM states
$$;

-- All trials occupying a slot, work or source/variable. No top-N summary, text or metrics.
CREATE OR REPLACE FUNCTION public.growth_plan_trials(a uuid,b uuid,ids uuid[],targets uuid[])
RETURNS jsonb LANGUAGE sql STABLE SET search_path=public,pg_temp AS $$
 WITH direct AS (
  SELECT * FROM growth_tries WHERE actor_id=a AND business_id=b AND
   (target_slot_id=ANY(ids) OR target_work_item_id=ANY(targets))
 ), related AS (
  SELECT t.* FROM growth_tries t WHERE t.actor_id=a AND t.business_id=b AND
   (t.target_slot_id=ANY(ids) OR t.target_work_item_id=ANY(targets)
    OR (t.publication_id,t.variable) IN (SELECT publication_id,variable FROM direct)
    OR t.target_slot_id IN (SELECT target_slot_id FROM direct)
    OR t.target_work_item_id IN (SELECT target_work_item_id FROM direct))
 )
 SELECT coalesce(jsonb_agg(jsonb_build_object('id',t.id,'revision',t.revision,'state',t.state,'platform',t.platform,
   'slot',t.target_slot_id,'work',t.target_work_item_id,'publication',t.publication_id,'variable',t.variable,
   'sourceWork',p.work_item_id,'sourceRevision',p.revision,'published',p.state='published' AND p.platform=t.platform AND NOT t.source_deleted
    AND EXISTS(SELECT FROM artifact_projects ap WHERE ap.id=p.work_item_id AND ap.actor_id=a AND ap.content_deleted_at IS NULL
      AND ap.erased_at IS NULL AND NOT EXISTS(SELECT FROM opc_work_ui u WHERE u.work_item_id=ap.id AND u.actor_id=a AND u.deleted)),
   'lesson',t.lesson_id,'lessonRevision',l.revision,'lessonLive',NOT l.source_deleted,
   'executed',t.outcome IS NOT NULL OR t.carried_out IS NOT NULL OR t.result_publication_id IS NOT NULL,
   'basisHash',encode(sha256(convert_to(jsonb_build_array(t.basis,t.change,t.metric,l.statement)::text,'utf8')),'hex'))
   ORDER BY t.id),'[]')
 FROM related t LEFT JOIN growth_publications p ON p.id=t.publication_id AND p.actor_id=a AND p.business_id=b
 LEFT JOIN growth_lessons l ON l.id=t.lesson_id AND l.actor_id=a AND l.business_id=b
$$;

CREATE OR REPLACE FUNCTION public.growth_plan_snapshot(a uuid,b uuid,sid uuid,ids uuid[],direct uuid)
RETURNS jsonb LANGUAGE plpgsql STABLE SET search_path=public,pg_temp AS $$
DECLARE s growth_stages; targets uuid[]; slot_map jsonb; goals jsonb; tries jsonb; works jsonb; bindings jsonb; src uuid;
BEGIN
 SELECT current_source_version_id INTO src FROM opc_businesses WHERE id=b AND actor_id=a AND strategy_version=1
   AND archived_at IS NULL AND erased_at IS NULL;
 IF NOT FOUND OR NOT publish_monitor_actor_open(a) THEN PERFORM growth_refuse('GROWTH_NOT_FOUND'); END IF;
 IF NOT growth_position_source(a,b,src) THEN PERFORM growth_refuse('GROWTH_POSITIONING_REQUIRED'); END IF;
 IF direct IS NULL THEN
  SELECT * INTO s FROM growth_stages WHERE id=sid AND actor_id=a AND business_id=b;
  IF NOT FOUND THEN PERFORM growth_refuse('GROWTH_NOT_FOUND'); END IF;
  SELECT coalesce(jsonb_object_agg(platform,jsonb_build_object('id',id,'version',version,'binding',binding_id,
    'position',positioning_version_id)),'{}') INTO goals
    FROM (SELECT DISTINCT ON(platform) * FROM growth_goals WHERE stage_id=sid AND actor_id=a AND business_id=b
     ORDER BY platform,version DESC) g;
  SELECT jsonb_object_agg(k::text,CASE WHEN sl.id IS NULL THEN 'null'::jsonb ELSE
    to_jsonb(sl)-ARRAY['actor_id','business_id','stage_id','updated_at','taken_at'] END),
    array_remove(array_agg(sl.work_item_id ORDER BY k),NULL)
  INTO slot_map,targets FROM unnest(ids) k LEFT JOIN growth_plan_slots sl ON sl.id=k
    AND sl.actor_id=a AND sl.business_id=b AND sl.stage_id=sid;
 ELSE
  IF EXISTS(SELECT FROM growth_plan_slots WHERE work_item_id=direct AND actor_id=a AND business_id=b)
   THEN PERFORM growth_refuse('GROWTH_WORK_PLANNED'); END IF;
  targets:=ARRAY[direct];
 END IF;
 tries:=growth_plan_trials(a,b,ids,targets);
 SELECT coalesce(jsonb_agg(jsonb_build_object('id',i.work_item_id,'account',i.account_project_id,'source',i.source_version_id,
   'platform',ac.platform,'revision',coalesce(u.reminder_revision,1),'reminder',u.reminder_on,
   'locked',growth_plan_locked(a,i.work_item_id),
   'origin',(SELECT jsonb_build_array(o.revision,o.source_kind,o.slot_id,o.brand_version_id,o.binding_id)
     FROM growth_work_origins o WHERE o.actor_id=a AND o.business_id=b AND o.work_item_id=i.work_item_id),
   'targets',(SELECT coalesce(jsonb_agg(jsonb_build_object('id',t.id,'account',t.account_project_id,'platform',t.platform,
      'binding',t.binding_id,'goal',t.goal_id,'active',t.active,'revision',t.revision,'batch',t.batch,'selected',t.selected_id,
      'locked',growth_target_locked(t.work_item_id,t.platform),
      'readable',t.selected_id IS NULL OR growth_platform_allowed(a,t.selected_id)) ORDER BY t.id),'[]')
     FROM growth_work_targets t WHERE t.actor_id=a AND t.business_id=b AND t.work_item_id=i.work_item_id),
   'jobs',(SELECT coalesce(jsonb_agg(jsonb_build_array(j.id,j.state,encode(sha256(convert_to(j.results::text,'utf8')),'hex')) ORDER BY j.id),'[]') FROM social_publish_jobs j
     WHERE j.actor_id=a AND j.work_item_id=i.work_item_id),
   'publications',(SELECT coalesce(jsonb_agg(jsonb_build_array(g.id,g.platform,g.state,g.revision,g.simulated,g.simulation_batch,g.cancel_requested_at) ORDER BY g.id),'[]') FROM growth_publications g
     WHERE g.actor_id=a AND g.business_id=b AND g.work_item_id=i.work_item_id),
   'content',(SELECT coalesce(jsonb_object_agg(kind,id),'{}') FROM (SELECT DISTINCT ON(kind) kind,id FROM opc_content_versions
     WHERE actor_id=a AND work_item_id=i.work_item_id AND erased_at IS NULL ORDER BY kind,version DESC) cv))
   ORDER BY i.work_item_id),'[]') INTO works
 FROM opc_items i JOIN opc_accounts ac ON ac.project_id=i.account_project_id AND ac.actor_id=a AND ac.business_id=b
 JOIN artifact_projects p ON p.id=i.work_item_id AND p.actor_id=a
 LEFT JOIN opc_work_ui u ON u.actor_id=a AND u.work_item_id=i.work_item_id
 WHERE i.work_item_id=ANY(targets) AND ac.erased_at IS NULL AND i.erased_at IS NULL AND p.erased_at IS NULL
  AND p.content_deleted_at IS NULL AND NOT coalesce(u.deleted OR u.archived,false) AND opc_source_allowed(a,i.source_version_id);
 IF jsonb_array_length(works)<>cardinality(targets) THEN PERFORM growth_refuse('GROWTH_NOT_FOUND'); END IF;
 SELECT coalesce(jsonb_object_agg(l.platform,jsonb_build_object('id',l.id,'account',l.account_project_id,
  'source',l.effective_version_id)),'{}') INTO bindings FROM growth_strategy_bindings l
 WHERE l.actor_id=a AND l.business_id=b AND l.current
   AND (direct IS NULL OR l.account_project_id IN (
     SELECT account_project_id FROM opc_items WHERE work_item_id=direct
     UNION SELECT account_project_id FROM growth_work_targets WHERE work_item_id=direct AND active))
   AND growth_position_valid(a,b,l.account_project_id,l.id);
 -- Existing works keep the original draft version. Check ownership and a live
 -- account binding without requiring the work to adopt a later positioning.
 IF EXISTS(SELECT FROM jsonb_array_elements(works) x
    WHERE bindings->(x->>'platform')->'account' IS DISTINCT FROM x->'account'
      OR EXISTS(SELECT FROM jsonb_array_elements(x->'targets') t WHERE t->'active'='true'
        AND (bindings->(t->>'platform')->'account' IS DISTINCT FROM t->'account' OR t->'readable' IS DISTINCT FROM 'true')))
 THEN PERFORM growth_refuse('GROWTH_POSITIONING_REQUIRED'); END IF;
 RETURN jsonb_build_object('stage',sid,'revision',s.revision,'planRevision',s.plan_revision,'starts',s.starts_on,'zone',s.time_zone,
   'position',src,'bindings',bindings,'slots',slot_map,'goals',goals,'works',works,'trials',tries,
   'occupancy',encode(sha256(convert_to(tries::text,'utf8')),'hex'));
END $$;

-- The same rounding and final-week remainder as reviseWeeks. Past weeks are immutable.
CREATE OR REPLACE FUNCTION public.growth_plan_weeks(old_weeks integer[],total integer,first_week int)
RETURNS integer[] LANGUAGE plpgsql IMMUTABLE SET search_path=public,pg_temp AS $$
DECLARE w int[]:=old_weeks; rest int; weight bigint; remaining int;
BEGIN
 IF total IS NULL OR total NOT BETWEEN 10 AND 1000000000 OR first_week NOT BETWEEN 1 AND 4
 THEN PERFORM growth_refuse('GROWTH_GOAL_INVALID'); END IF;
 rest:=round(total::numeric/10)*10;
 FOR i IN 1..first_week-1 LOOP
  total:=total-w[i]; rest:=rest-w[i];
  IF total<0 OR rest<0 THEN PERFORM growth_refuse('GROWTH_PAST_WEEK_CHANGED'); END IF;
 END LOOP;
 SELECT sum(v) INTO weight FROM unnest(w[first_week:4]) v;
 remaining:=rest;
 FOR i IN first_week..3 LOOP
  w[i]:=least(remaining,10*round(rest::numeric*(CASE WHEN weight>0 THEN old_weeks[i] ELSE 1 END)
    / (10*CASE WHEN weight>0 THEN weight ELSE 5-first_week END)));
  remaining:=remaining-w[i];
 END LOOP;
 w[4]:=remaining;
 IF (SELECT sum(v) FROM unnest(w) v)=(SELECT sum(v) FROM unnest(old_weeks) v) THEN PERFORM growth_refuse('GROWTH_GOAL_INVALID'); END IF;
 RETURN w;
END $$;

-- Changes carry a total, never arbitrary revised weeks for an existing goal.
-- For an undo, read the old immutable goal by ID, never trust client weeks.
CREATE OR REPLACE FUNCTION public.growth_plan_goals(s growth_stages,ctx jsonb,input jsonb,prior jsonb,today date)
RETURNS jsonb LANGUAGE plpgsql STABLE SET search_path=public,pg_temp AS $$
DECLARE item jsonb; plat text; cur growth_goals; original growth_goals; w int[]; result jsonb:='[]';
 first_week int:=greatest(1,1+(today-s.starts_on)/7); bid uuid;
BEGIN
 IF prior IS NOT NULL THEN
  SELECT coalesce(jsonb_agg(jsonb_build_object('platform',key) ORDER BY key),'[]') INTO input
   FROM jsonb_each(ctx->'goals') WHERE value IS DISTINCT FROM prior->'goals'->key;
 END IF;
 IF jsonb_typeof(input) IS DISTINCT FROM 'array' OR jsonb_array_length(input)>4 OR
   (SELECT count(DISTINCT x->>'platform') FROM jsonb_array_elements(input) x)<>jsonb_array_length(input)
 THEN PERFORM growth_refuse('GROWTH_GOAL_INVALID'); END IF;
 FOR item IN SELECT * FROM jsonb_array_elements(input) LOOP
  plat:=item->>'platform';
  bid:=(ctx->'bindings'->plat->>'id')::uuid;
  SELECT * INTO cur FROM growth_goals WHERE id=(ctx->'goals'->plat->>'id')::uuid AND stage_id=s.id;
  IF plat NOT IN ('instagram','youtube','tiktok','x') OR bid IS NULL OR (cur.id IS NOT NULL AND
    (cur.binding_id IS DISTINCT FROM bid OR cur.positioning_version_id IS DISTINCT FROM (ctx->>'position')::uuid))
  THEN PERFORM growth_refuse('GROWTH_POSITIONING_REQUIRED'); END IF;
  IF prior IS NOT NULL THEN
   SELECT * INTO original FROM growth_goals WHERE id=(prior->'goals'->plat->>'id')::uuid AND stage_id=s.id AND platform=plat;
   IF original.id IS NULL THEN
    IF prior->'goals'?plat THEN PERFORM growth_refuse('GROWTH_VERSION_CONFLICT'); END IF;
    w:=ARRAY[0,0,0,0];
   ELSE
    IF original.binding_id IS DISTINCT FROM bid OR original.positioning_version_id IS DISTINCT FROM cur.positioning_version_id
     THEN PERFORM growth_refuse('GROWTH_POSITIONING_REQUIRED'); END IF;
    w:=original.weeks;
   END IF;
  ELSE
   IF item->'version' IS DISTINCT FROM to_jsonb(coalesce(cur.version,0)) THEN PERFORM growth_refuse('GROWTH_VERSION_CONFLICT'); END IF;
   IF cur.id IS NULL THEN
    IF item-ARRAY['platform','version','weeks']<>'{}' OR jsonb_typeof(item->'weeks') IS DISTINCT FROM 'array'
      OR jsonb_array_length(item->'weeks')<>4 OR EXISTS(SELECT FROM jsonb_array_elements(item->'weeks') v
       WHERE v::text !~ '^[0-9]{1,10}$' OR v::text::bigint>1000000000)
     THEN PERFORM growth_refuse('GROWTH_GOAL_INVALID'); END IF;
    w:=ARRAY(SELECT v::int FROM jsonb_array_elements_text(item->'weeks') v);
    IF 0=ALL(w) THEN PERFORM growth_refuse('GROWTH_GOAL_INVALID'); END IF;
   ELSE
    IF item-ARRAY['platform','version','total']<>'{}' OR (item->'total')::text !~ '^[0-9]{1,10}$'
     OR item->'total'>'1000000000'::jsonb
     THEN PERFORM growth_refuse('GROWTH_GOAL_INVALID'); END IF;
    w:=growth_plan_weeks(cur.weeks,(item->>'total')::int,first_week);
   END IF;
  END IF;
  FOR i IN 1..first_week-1 LOOP
   IF w[i]<>coalesce(cur.weeks[i],0) THEN PERFORM growth_refuse('GROWTH_PAST_WEEK_CHANGED'); END IF;
  END LOOP;
  result:=result||jsonb_build_object('platform',plat,'expectedVersion',coalesce(cur.version,0),'weeks',w,'source','revision',
    'positioningVersionId',ctx->'position','bindingId',bid);
 END LOOP;
 RETURN result;
END $$;

-- Project one confirmed item. The only way to remove an ID is to reverse its original addition.
CREATE OR REPLACE FUNCTION public.growth_plan_item(x jsonb,old_row jsonb,original jsonb)
RETURNS jsonb LANGUAGE plpgsql IMMUTABLE SET search_path=public,pg_temp AS $$
DECLARE op text:=x->>'op'; f jsonb:=x->'slot'; r jsonb; state text:=old_row->>'state';
BEGIN
 IF original IS NOT NULL THEN
  IF original='null' THEN
   IF state<>'open' OR old_row->>'work_item_id' IS NOT NULL THEN PERFORM growth_refuse('GROWTH_SLOT_TAKEN'); END IF;
   RETURN old_row||'{"state":"removed","undone_add":true,"title":null,"direction":null,"reminder_enabled":false}'::jsonb;
  END IF;
  RETURN original;
 END IF;
 IF x-ARRAY['slotId','op','revision','slot']<>'{}' OR op IS NULL OR op NOT IN ('add','edit','skip','reopen')
  OR x->'revision' IS DISTINCT FROM coalesce(old_row->'revision','0')
 THEN PERFORM growth_refuse('GROWTH_VERSION_CONFLICT'); END IF;
 IF (op='add')<>(old_row='null') OR state='removed' OR (state='skipped' AND op<>'reopen')
   OR (op='reopen' AND state<>'skipped') OR (state='taken' AND op<>'edit')
 THEN PERFORM growth_refuse('GROWTH_INPUT_INVALID'); END IF;
 IF op IN ('skip','reopen') THEN
  IF f IS NOT NULL THEN PERFORM growth_refuse('GROWTH_INPUT_INVALID'); END IF;
  RETURN old_row||jsonb_build_object('state',CASE WHEN op='skip' THEN 'skipped' ELSE 'open' END);
 END IF;
 IF jsonb_typeof(f) IS DISTINCT FROM 'object' OR f-ARRAY['platforms','plannedOn','direction','title','reminderEnabled']<>'{}'
   OR NOT (f ?& ARRAY['platforms','plannedOn','direction','title','reminderEnabled'])
   OR jsonb_typeof(f->'platforms')<>'array' OR jsonb_array_length(f->'platforms') NOT BETWEEN 1 AND 4
   OR (SELECT count(DISTINCT v) FROM jsonb_array_elements_text(f->'platforms') v
       WHERE v IN ('youtube','instagram','tiktok','x'))<>jsonb_array_length(f->'platforms')
   OR jsonb_typeof(f->'reminderEnabled')<>'boolean' OR coalesce(f->>'plannedOn','') !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$'
   OR NOT pg_input_is_valid(f->>'plannedOn','date')
   OR jsonb_typeof(f->'title') NOT IN ('null','string') OR jsonb_typeof(f->'direction') NOT IN ('null','string')
   OR length(f->>'title')>200 OR btrim(f->>'title')='' OR length(f->>'direction')>80 OR btrim(f->>'direction')=''
 THEN PERFORM growth_refuse('GROWTH_INPUT_INVALID'); END IF;
 r:=jsonb_build_object('id',x->'slotId','platforms',ARRAY(SELECT v FROM jsonb_array_elements_text(f->'platforms') v ORDER BY v),
   'planned_on',f->'plannedOn','direction',f->'direction','title',f->'title','reminder_enabled',f->'reminderEnabled',
   'state',coalesce(state,'open'),'work_item_id',old_row->'work_item_id','undone_add',false);
 IF state='taken' AND (r-ARRAY['planned_on','reminder_enabled']) IS DISTINCT FROM
   (nullif(old_row,'null')-ARRAY['revision','planned_on','reminder_enabled']) THEN PERFORM growth_refuse('GROWTH_SLOT_TAKEN'); END IF;
 IF r=(CASE WHEN state IS NOT NULL THEN old_row-'revision' END) THEN PERFORM growth_refuse('GROWTH_INPUT_INVALID'); END IF;
 RETURN r;
END $$;


-- Full stage for the new calendar. A disabled reminder is still a commitment.
-- Keep the legacy summary strict and hide disabled dates there until clients upgrade.
-- Shared read guard for existing works. A reminder is never effective once
-- the work or its source is no longer readable.
CREATE OR REPLACE FUNCTION public.growth_plan_work_reason(a uuid,b uuid,w uuid,valid uuid[])
RETURNS text LANGUAGE sql STABLE SET search_path=public,pg_temp AS $$
 SELECT coalesce((SELECT CASE WHEN growth_plan_locked(a,w) THEN 'protected'
    WHEN NOT EXISTS(SELECT FROM growth_strategy_bindings l WHERE l.account_project_id=ac.project_id AND l.id=ANY(valid))
      OR EXISTS(SELECT FROM growth_work_targets t WHERE t.work_item_id=w AND t.active AND NOT EXISTS(
        SELECT FROM growth_strategy_bindings l WHERE l.account_project_id=t.account_project_id AND l.platform=t.platform AND l.id=ANY(valid)))
      THEN 'reconfirm'
    WHEN EXISTS(SELECT FROM growth_work_targets t WHERE t.work_item_id=w AND t.active AND t.selected_id IS NOT NULL
      AND growth_platform_allowed(a,t.selected_id) IS NOT TRUE) THEN 'unavailable'
    ELSE 'reminder_only' END
   FROM opc_items i JOIN opc_accounts ac ON ac.project_id=i.account_project_id AND ac.actor_id=a AND ac.business_id=b
   JOIN artifact_projects ap ON ap.id=i.work_item_id AND ap.actor_id=a
   WHERE i.work_item_id=w AND i.erased_at IS NULL AND ac.erased_at IS NULL AND ap.erased_at IS NULL
     AND ap.content_deleted_at IS NULL AND opc_source_allowed(a,i.source_version_id)), 'unavailable')
$$;

CREATE OR REPLACE FUNCTION public.growth_plan_calendar(a uuid,b uuid,sid uuid)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE valid uuid[]; s growth_stages; days jsonb; slots jsonb; today date; goals jsonb; last_change uuid;
BEGIN
 SELECT st.* INTO s FROM growth_stages st JOIN opc_businesses o ON o.id=st.business_id
  WHERE st.id=sid AND st.actor_id=a AND o.actor_id=a AND o.id=b AND o.archived_at IS NULL AND o.erased_at IS NULL;
 IF NOT FOUND OR NOT publish_monitor_actor_open(a) THEN PERFORM growth_refuse('GROWTH_NOT_FOUND'); END IF;
 today:=(statement_timestamp() AT TIME ZONE s.time_zone)::date;
 valid:=ARRAY(SELECT l.id FROM growth_strategy_bindings l WHERE l.actor_id=a AND l.business_id=b AND l.current
   AND growth_position_valid(a,b,l.account_project_id,l.id));
 SELECT coalesce(jsonb_agg(jsonb_build_object('platform',g.platform,'version',g.version,'weeks',g.weeks,
   'ready',EXISTS(SELECT FROM growth_strategy_bindings l WHERE l.id=g.binding_id AND l.platform=g.platform
     AND l.brand_version_id=g.positioning_version_id AND l.id=ANY(valid))) ORDER BY g.platform),'[]')
 INTO goals FROM (SELECT DISTINCT ON(platform) * FROM growth_goals WHERE actor_id=a AND business_id=b AND stage_id=sid
   ORDER BY platform,version DESC) g;
 WITH scoped AS MATERIALIZED (
  SELECT l.*,CASE WHEN l.state='removed' THEN 'removed' WHEN l.state='skipped' THEN 'skipped'
     WHEN l.state='taken' THEN growth_plan_work_reason(a,b,l.work_item_id,valid)
     WHEN EXISTS(SELECT FROM unnest(l.platforms) p WHERE NOT EXISTS(SELECT FROM jsonb_array_elements(goals) g
       WHERE g->>'platform'=p AND g->'ready'='true')) THEN 'reconfirm' END reason
  FROM growth_plan_slots l WHERE l.stage_id=sid AND l.actor_id=a AND l.business_id=b AND NOT l.undone_add
 )
 SELECT coalesce(jsonb_agg(jsonb_build_object('slotId',l.id,'title',l.title,'direction',l.direction,'platforms',l.platforms,
   'plannedOn',l.planned_on,'reminderEnabled',l.reminder_enabled,'state',l.state,'revision',l.revision,'workId',l.work_item_id,
   'effective',l.reminder_enabled AND l.state IN ('open','taken') AND coalesce(l.reason,'') NOT IN ('protected','unavailable'),
   'reason',l.reason,'publications',CASE WHEN l.state='taken' THEN growth_plan_publications(a,l.work_item_id)
     ELSE '[]'::jsonb END) ORDER BY l.planned_on,l.id),'[]') INTO slots FROM scoped l;
 WITH active AS MATERIALIZED (
  SELECT v FROM jsonb_array_elements(slots) v WHERE v->>'state' IN ('open','taken')
 )
 SELECT jsonb_agg(jsonb_build_object('day',s.starts_on+n,'weekend',extract(isodow FROM s.starts_on+n)>=6,
   'commitments',total,'reminders',reminders,'platforms',platforms) ORDER BY n) INTO days
 FROM generate_series(0,27) n CROSS JOIN LATERAL (
  SELECT count(*) total,count(*) FILTER(WHERE v->'effective'='true') reminders,
   ARRAY(SELECT DISTINCT jsonb_array_elements_text(v->'platforms') FROM active
    WHERE v->>'plannedOn'=(s.starts_on+n)::text ORDER BY 1) platforms
  FROM active WHERE v->>'plannedOn'=(s.starts_on+n)::text
 ) occupancy;
 SELECT change_id INTO last_change FROM growth_plan_changes WHERE actor_id=a AND business_id=b AND stage_id=sid
  AND undo_of IS NULL AND after_state->'planRevision'=to_jsonb(s.plan_revision) AND after_state->'revision'=to_jsonb(s.revision)
  ORDER BY created_at DESC,change_id DESC LIMIT 1;
 RETURN jsonb_build_object('businessId',b,'stageId',sid,'today',today,'zone',s.time_zone,'revision',s.revision,
   'planRevision',s.plan_revision,'slots',slots,'days',days,'goals',goals,'lastChange',last_change);
END $$;

-- Private projection used by preview and, again, under the confirmation locks.
CREATE OR REPLACE FUNCTION public.growth_plan_zone(a uuid,b uuid)
RETURNS text LANGUAGE sql STABLE SET search_path=public,pg_temp AS $$
 SELECT coalesce((SELECT g.time_zone FROM growth_stages g CROSS JOIN LATERAL
    (SELECT (statement_timestamp() AT TIME ZONE g.time_zone)::date d) local_day
    WHERE actor_id=a AND business_id=b ORDER BY CASE WHEN d BETWEEN starts_on AND starts_on+27 THEN 0
     WHEN d<starts_on THEN 1 ELSE 2 END,CASE WHEN d<starts_on THEN number ELSE -number END LIMIT 1),'UTC')
$$;

CREATE OR REPLACE FUNCTION public.growth_plan_reminder(a uuid,b uuid,w uuid)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE current_work jsonb; tz text; last_change uuid;
BEGIN
 IF w IS NULL THEN PERFORM growth_refuse('GROWTH_NOT_FOUND'); END IF;
 current_work:=growth_plan_snapshot(a,b,NULL,'{}',w)#>'{works,0}';
 IF current_work->'locked'='true' THEN PERFORM growth_refuse('GROWTH_TARGET_PUBLISHED'); END IF;
 tz:=growth_plan_zone(a,b);
 SELECT change_id INTO last_change FROM growth_plan_changes WHERE actor_id=a AND business_id=b AND direct_work=w
   AND undo_of IS NULL AND after_state#>'{works,0,revision}'=current_work->'revision'
   ORDER BY created_at DESC,change_id DESC LIMIT 1;
 RETURN jsonb_build_object('businessId',b,'workId',w,'zone',tz,'today',(statement_timestamp() AT TIME ZONE tz)::date,
   'revision',current_work->'revision','reminderOn',current_work->'reminder','lastChange',last_change);
END $$;

-- Keep only the accounts and goals used by either side of this change. Stage and plan
-- revisions still fence the entire stage. Removing a sibling account cannot erase unrelated history.
CREATE OR REPLACE FUNCTION public.growth_plan_scope(ctx jsonb,platforms text[])
RETURNS jsonb LANGUAGE sql IMMUTABLE SET search_path=public,pg_temp AS $$
 SELECT ctx||jsonb_build_object('bindings',coalesce((SELECT jsonb_object_agg(key,value)
   FROM jsonb_each(ctx->'bindings') WHERE key=ANY(platforms)),'{}'),
   'goals',coalesce((SELECT jsonb_object_agg(key,value) FROM jsonb_each(ctx->'goals') WHERE key=ANY(platforms)),'{}'))
$$;

CREATE OR REPLACE FUNCTION public.growth_plan_preview(a uuid,p jsonb)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE b uuid:=(p->>'businessId')::uuid; sid uuid:=(p->>'stageId')::uuid; direct uuid:=(p->>'workId')::uuid;
 c growth_plan_changes; ids uuid[]:='{}'; s growth_stages; ctx jsonb; result jsonb; x jsonb; k text; r jsonb;
 today date; tz text; additions int:=0; targets jsonb:='{}'; goals jsonb:='[]'; affected uuid[]:='{}'; reminder date;
 slots_used int; prior jsonb; t jsonb; plat text; changes jsonb:=p->'changes';
BEGIN
 IF jsonb_typeof(p) IS DISTINCT FROM 'object' OR b IS NULL OR octet_length(p::text)>200000
  THEN PERFORM growth_refuse('GROWTH_INPUT_INVALID'); END IF;
 IF NOT publish_monitor_actor_open(a) OR NOT EXISTS(SELECT FROM opc_businesses WHERE actor_id=a AND id=b
    AND strategy_version=1 AND archived_at IS NULL AND erased_at IS NULL)
 THEN PERFORM growth_refuse('GROWTH_NOT_FOUND'); END IF;
 IF p?'undoOf' THEN
  IF p-ARRAY['businessId','undoOf']<>'{}' THEN PERFORM growth_refuse('GROWTH_INPUT_INVALID'); END IF;
  SELECT * INTO c FROM growth_plan_changes WHERE actor_id=a AND business_id=b AND change_id=(p->>'undoOf')::uuid AND undo_of IS NULL;
  IF NOT FOUND THEN PERFORM growth_refuse('GROWTH_NOT_FOUND'); END IF;
  IF EXISTS(SELECT FROM growth_plan_changes WHERE undo_of=c.change_id) THEN PERFORM growth_refuse('GROWTH_ALREADY_UNDONE'); END IF;
  ids:=c.slots; sid:=c.stage_id; direct:=c.direct_work; prior:=c.before_state;
  SELECT jsonb_agg(jsonb_build_object('slotId',id) ORDER BY id) INTO changes FROM unnest(ids) id;
 ELSIF direct IS NOT NULL THEN
  IF p-ARRAY['businessId','workId','revision','reminderOn']<>'{}' OR NOT p?'reminderOn'
   OR (p->>'reminderOn' IS NOT NULL AND (p->>'reminderOn' !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$'
      OR NOT pg_input_is_valid(p->>'reminderOn','date')))
  THEN PERFORM growth_refuse('GROWTH_INPUT_INVALID'); END IF;
 ELSE
  IF p-ARRAY['businessId','stageId','planRevision','revision','changes','goals']<>'{}'
    OR jsonb_typeof(changes) IS DISTINCT FROM 'array' OR jsonb_array_length(changes) NOT BETWEEN 1 AND 100
   THEN PERFORM growth_refuse('GROWTH_INPUT_INVALID'); END IF;
  ids:=ARRAY(SELECT DISTINCT (v->>'slotId')::uuid FROM jsonb_array_elements(changes) v ORDER BY 1);
  IF cardinality(ids)<>jsonb_array_length(changes) OR array_position(ids,NULL) IS NOT NULL
   THEN PERFORM growth_refuse('GROWTH_INPUT_INVALID'); END IF;
 END IF;
 ctx:=growth_plan_snapshot(a,b,sid,ids,direct);
 IF octet_length(ctx::text)>1000000 THEN PERFORM growth_refuse('GROWTH_INPUT_INVALID'); END IF;
 IF prior IS NOT NULL AND direct IS NULL THEN
  ctx:=growth_plan_scope(ctx,ARRAY(SELECT jsonb_object_keys(c.after_state->'bindings')
    UNION SELECT jsonb_object_keys(c.after_state->'goals')));
 END IF;
 IF prior IS NOT NULL AND ctx IS DISTINCT FROM c.after_state THEN PERFORM growth_refuse('GROWTH_VERSION_CONFLICT'); END IF;
 IF EXISTS(SELECT FROM jsonb_array_elements(ctx->'works') w WHERE w->'locked'='true')
 THEN PERFORM growth_refuse('GROWTH_TARGET_PUBLISHED'); END IF;
 IF direct IS NOT NULL THEN
  tz:=growth_plan_zone(a,b);
  today:=(statement_timestamp() AT TIME ZONE tz)::date;
  IF prior IS NOT NULL THEN reminder:=(prior#>>'{works,0,reminder}')::date;
  ELSE
   IF p->'revision' IS DISTINCT FROM ctx#>'{works,0,revision}' THEN PERFORM growth_refuse('GROWTH_VERSION_CONFLICT'); END IF;
   reminder:=(p->>'reminderOn')::date;
  END IF;
  IF (prior IS NULL AND reminder<today) OR reminder IS NOT DISTINCT FROM (ctx#>>'{works,0,reminder}')::date
   THEN PERFORM growth_refuse('GROWTH_INPUT_INVALID'); END IF;
 ELSE
  SELECT * INTO s FROM growth_stages WHERE id=sid AND actor_id=a AND business_id=b;
  tz:=s.time_zone; today:=(statement_timestamp() AT TIME ZONE tz)::date;
  IF today>=s.starts_on+28 THEN PERFORM growth_refuse('GROWTH_STAGE_ENDED'); END IF;
  IF prior IS NULL AND (p->'revision' IS DISTINCT FROM ctx->'revision' OR p->'planRevision' IS DISTINCT FROM ctx->'planRevision')
   THEN PERFORM growth_refuse('GROWTH_VERSION_CONFLICT'); END IF;
  goals:=growth_plan_goals(s,ctx,coalesce(p->'goals','[]'),prior,today);
  FOR x IN SELECT * FROM jsonb_array_elements(changes) LOOP
   k:=x->>'slotId';
   IF NOT (ctx->'slots'?k) THEN PERFORM growth_refuse('GROWTH_INPUT_INVALID'); END IF;
   IF ctx->'slots'->k='null' THEN
    IF EXISTS(SELECT FROM growth_plan_slots WHERE id=k::uuid) THEN PERFORM growth_refuse('GROWTH_NOT_FOUND'); END IF;
    additions:=additions+1;
   END IF;
   r:=growth_plan_item(x,ctx->'slots'->k,prior->'slots'->k);
   IF r->>'state'='taken' AND r->>'work_item_id' IS NULL THEN PERFORM growth_refuse('GROWTH_NOT_FOUND'); END IF;
   IF (r->>'planned_on')::date NOT BETWEEN s.starts_on AND s.starts_on+27 OR
     (prior IS NULL AND (r->>'planned_on')::date<today AND r->>'planned_on' IS DISTINCT FROM ctx->'slots'->k->>'planned_on')
   THEN PERFORM growth_refuse('GROWTH_INPUT_INVALID'); END IF;
   IF r->'undone_add'='true' AND EXISTS(SELECT FROM growth_tries WHERE target_slot_id=k::uuid)
    THEN PERFORM growth_refuse('GROWTH_TARGET_TAKEN'); END IF;
   targets:=targets||jsonb_build_object(k,r||jsonb_build_object('revision',coalesce((ctx->'slots'->k->>'revision')::int,0)+1));
  END LOOP;
  SELECT count(*) INTO slots_used FROM growth_plan_slots WHERE stage_id=sid AND NOT undone_add;
  IF slots_used+additions>200 THEN PERFORM growth_refuse('GROWTH_INPUT_INVALID'); END IF;
  -- A removed account must not prevent dropping its platform or skipping the slot.
  -- Reopening or undoing the removal revalidates every platform in the restored commitment.
  FOR plat IN SELECT DISTINCT v FROM jsonb_each(targets) y
   CROSS JOIN LATERAL jsonb_array_elements_text(y.value->'platforms') v
   WHERE y.value->>'state'='open'
  LOOP
   IF NOT (ctx->'bindings'?plat) OR (NOT EXISTS(SELECT FROM jsonb_array_elements(goals) g WHERE g->>'platform'=plat)
     AND (ctx->'goals'->plat->'binding' IS DISTINCT FROM ctx->'bindings'->plat->'id'
     OR ctx->'goals'->plat->'position' IS DISTINCT FROM ctx->'position'))
   THEN PERFORM growth_refuse('GROWTH_POSITIONING_REQUIRED'); END IF;
  END LOOP;
  IF prior IS NULL THEN
   affected:=ARRAY(SELECT (v->>'id')::uuid FROM jsonb_array_elements(ctx->'trials') v
     WHERE v->>'state'='accepted' AND ctx->'slots'->(v->>'slot')->>'state'='open' AND
     (targets->(v->>'slot')->>'state'='skipped' OR NOT (targets->(v->>'slot')->'platforms'?(v->>'platform'))) ORDER BY 1);
  ELSE
   affected:=c.withdrawn;
   FOR t IN SELECT v FROM jsonb_array_elements(ctx->'trials') v WHERE (v->>'id')::uuid=ANY(affected) LOOP
    r:=targets->(t->>'slot');
    IF (t->>'state'='withdrawn' AND t->'published'='true' AND t->'lessonLive'='true' AND t->'executed'='false'
      AND r->>'state'='open' AND r->'platforms'?(t->>'platform') AND t->'work'=r->'work_item_id'
      AND t->>'sourceWork' IS DISTINCT FROM r->>'work_item_id'
      AND EXISTS(SELECT FROM jsonb_array_elements(prior->'trials') v WHERE v->'id'=t->'id' AND v->>'state'='accepted'
        AND (v->>'revision')::int+1=(t->>'revision')::int)
      AND NOT EXISTS(SELECT FROM growth_tries other WHERE other.state='accepted' AND
       (other.target_slot_id=(t->>'slot')::uuid OR other.target_work_item_id=(t->>'work')::uuid OR
        (other.publication_id=(t->>'publication')::uuid AND other.variable=t->>'variable')))) IS NOT TRUE
     THEN PERFORM growth_refuse('GROWTH_TARGET_TAKEN'); END IF;
   END LOOP;
  END IF;
 END IF;
 IF direct IS NULL AND prior IS NULL THEN
  ctx:=growth_plan_scope(ctx,ARRAY(
   SELECT jsonb_array_elements_text(value->'platforms') FROM jsonb_each(ctx->'slots')
   UNION SELECT jsonb_array_elements_text(value->'platforms') FROM jsonb_each(targets)
   UNION SELECT v->>'platform' FROM jsonb_array_elements(goals) v
   UNION SELECT v->>'platform' FROM jsonb_array_elements(ctx->'trials') v
   UNION SELECT v->>'platform' FROM jsonb_array_elements(ctx->'works') v
   UNION SELECT wt->>'platform' FROM jsonb_array_elements(ctx->'works') v CROSS JOIN LATERAL jsonb_array_elements(v->'targets') wt));
 END IF;
 result:=jsonb_build_object('basis',ctx,'targets',targets,'trialIds',affected,'goals',goals,'today',today,'zone',tz,
   'used',slots_used,'reminderOn',reminder,'undoOf',c.change_id);
 RETURN result||jsonb_build_object('previewHash',encode(sha256(convert_to(jsonb_build_array(a,p,result)::text,'utf8')),'hex'));
END $$;

-- Only display fields cross the application boundary, never private occupancy snapshots.
CREATE OR REPLACE FUNCTION public.growth_plan_review(a uuid,p jsonb)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE v jsonb:=growth_plan_preview(a,p); ctx jsonb:=v->'basis'; changes jsonb; affected jsonb;
BEGIN
 SELECT coalesce(jsonb_agg(jsonb_build_object('slotId',key,'plannedOn',value->'planned_on','platforms',value->'platforms',
  'title',value->'title','direction',value->'direction','state',value->'state','reminderEnabled',value->'reminder_enabled',
  'revision',value->'revision','workId',value->'work_item_id','remove',value->'undone_add') ORDER BY key),'[]')
 INTO changes FROM jsonb_each(v->'targets');
 SELECT coalesce(jsonb_agg(jsonb_build_object('id',t->'id','slotId',t->'slot','platform',t->'platform','variable',t->'variable')
   ORDER BY t->>'id'),'[]') INTO affected FROM jsonb_array_elements(ctx->'trials') t WHERE v->'trialIds'?(t->>'id');
 RETURN jsonb_build_object('businessId',p->'businessId','stageId',ctx->'stage','revision',ctx->'revision','planRevision',ctx->'planRevision',
  'today',v->'today','zone',v->'zone','previewHash',v->'previewHash','changes',changes,'trials',affected,'undoOf',v->'undoOf',
  'goals',(SELECT coalesce(jsonb_agg(jsonb_build_object('platform',g->'platform','weeks',g->'weeks')),'[]')
   FROM jsonb_array_elements(v->'goals') g),
  'reminder',CASE WHEN ctx->>'stage' IS NULL THEN jsonb_build_object('workId',ctx#>'{works,0,id}',
    'before',ctx#>'{works,0,reminder}','after',v->'reminderOn') END);
END $$;

CREATE OR REPLACE FUNCTION public.growth_plan_apply_goals(a uuid, p jsonb, managed boolean)
 RETURNS jsonb
 LANGUAGE plpgsql
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE b uuid:=(p->>'businessId')::uuid; st jsonb:=p->'stage'; s growth_stages; today date;
 starts date:=(st->>'startsOn')::date; tz text:=st->>'timeZone'; open_week integer; g jsonb; old growth_goals; w integer[]; positioning uuid; made jsonb:='[]';
BEGIN
 IF starts IS NULL OR tz IS NULL OR jsonb_typeof(p->'goals') IS DISTINCT FROM 'array' OR jsonb_array_length(p->'goals') NOT BETWEEN 1 AND 4 THEN
  PERFORM growth_refuse('GROWTH_INPUT_INVALID'); END IF;
 BEGIN today:=(clock_timestamp() AT TIME ZONE tz)::date;
 EXCEPTION WHEN invalid_parameter_value THEN PERFORM growth_refuse('GROWTH_INPUT_INVALID'); END;
 SELECT * INTO s FROM growth_stages WHERE business_id=b AND number=(st->>'number')::int FOR UPDATE;
 IF coalesce(s.revision,0) IS DISTINCT FROM (st->>'expectedRevision')::int THEN PERFORM growth_refuse('GROWTH_VERSION_CONFLICT'); END IF;
 IF s.id IS NULL OR (s.starts_on,s.time_zone) IS DISTINCT FROM (starts,tz) THEN
  -- A stage is set up from today on; once its first day has come its days are fixed, because finished weeks are counted from them.
  IF s.id IS NOT NULL AND (clock_timestamp() AT TIME ZONE s.time_zone)::date>=s.starts_on THEN PERFORM growth_refuse('GROWTH_PAST_WEEK_CHANGED'); END IF;
  IF starts NOT BETWEEN today-1 AND today+60 THEN PERFORM growth_refuse('GROWTH_INPUT_INVALID'); END IF;
  IF s.id IS NULL AND (st->>'number')::int<>(SELECT coalesce(max(number),0)+1 FROM growth_stages WHERE business_id=b) THEN
   PERFORM growth_refuse('GROWTH_INPUT_INVALID'); END IF;
  IF EXISTS(SELECT 1 FROM growth_stages o WHERE o.business_id=b AND o.id IS DISTINCT FROM s.id AND
    CASE WHEN o.number<(st->>'number')::int THEN o.starts_on+28>starts ELSE starts+28>o.starts_on END)
   OR EXISTS(SELECT 1 FROM growth_plan_slots WHERE stage_id=s.id AND state<>'removed' AND planned_on NOT BETWEEN starts AND starts+27) THEN
   PERFORM growth_refuse('GROWTH_STAGE_OVERLAP'); END IF;
 END IF;
 open_week:=CASE WHEN today<starts THEN 1 ELSE LEAST(5,(today-starts)/7+1) END;
 IF open_week>4 THEN PERFORM growth_refuse('GROWTH_STAGE_ENDED'); END IF;
 IF s.id IS NULL THEN
  INSERT INTO growth_stages(actor_id,business_id,number,starts_on,time_zone) VALUES(a,b,(st->>'number')::int,starts,tz) RETURNING * INTO s;
 ELSE
  UPDATE growth_stages SET starts_on=starts,time_zone=tz,revision=revision+1,updated_at=clock_timestamp() WHERE id=s.id RETURNING * INTO s;
 END IF;
 FOR g IN SELECT * FROM jsonb_array_elements(p->'goals') LOOP
  SELECT * INTO old FROM growth_goals WHERE stage_id=s.id AND platform=g->>'platform' ORDER BY version DESC LIMIT 1;
  IF coalesce(old.version,0) IS DISTINCT FROM (g->>'expectedVersion')::int THEN PERFORM growth_refuse('GROWTH_VERSION_CONFLICT'); END IF;
  w:=ARRAY(SELECT x::integer FROM jsonb_array_elements_text(g->'weeks') WITH ORDINALITY t(x,n) ORDER BY n);
  IF cardinality(w)<>4 OR 0>ANY(w) OR (old.id IS NULL AND 0=ALL(w)) THEN PERFORM growth_refuse('GROWTH_GOAL_INVALID'); END IF;
  FOR i IN 1..open_week-1 LOOP
   IF w[i]<>coalesce(old.weeks[i],0) THEN PERFORM growth_refuse('GROWTH_PAST_WEEK_CHANGED'); END IF;
  END LOOP;
  positioning:=(g->>'positioningVersionId')::uuid;
  -- growth_begin holds this brand FOR SHARE until commit. A linked draft alone may be obsolete.
  IF positioning IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM artifact_versions v JOIN artifact_projects ap ON ap.id=v.project_id
    WHERE v.id=positioning AND ap.actor_id=a
  ) THEN PERFORM growth_refuse('GROWTH_NOT_FOUND'); END IF;
  IF positioning IS NULL OR NOT EXISTS (
    SELECT 1 FROM opc_businesses o WHERE o.id=b AND o.actor_id=a AND o.erased_at IS NULL
      AND o.current_source_version_id=positioning
  ) OR opc_source_allowed(a,positioning) IS NOT TRUE THEN
    PERFORM growth_refuse('GROWTH_POSITIONING_REQUIRED');
  END IF;
  IF managed THEN
   IF NOT EXISTS(SELECT FROM growth_strategy_bindings l WHERE l.id::text=g->>'bindingId' AND l.platform=g->>'platform'
    AND growth_position_valid(a,b,l.account_project_id,l.id))
    OR (old.id IS NOT NULL AND old.binding_id IS DISTINCT FROM (g->>'bindingId')::uuid AND g->'reconfirm' IS DISTINCT FROM 'true')
   THEN PERFORM growth_refuse('GROWTH_POSITIONING_REQUIRED'); END IF;
  ELSIF g?'bindingId' THEN PERFORM growth_refuse('GROWTH_POSITIONING_REQUIRED'); END IF;
  INSERT INTO growth_goals(actor_id,business_id,stage_id,platform,version,weeks,source,positioning_version_id,binding_id)
  VALUES(a,b,s.id,g->>'platform',coalesce(old.version,0)+1,w,g->>'source',positioning,(g->>'bindingId')::uuid) RETURNING * INTO old;
  made:=made||jsonb_build_object('id',old.id,'platform',old.platform,'version',old.version);
 END LOOP;
 RETURN jsonb_build_object('stageId',s.id,'revision',s.revision,'goals',made);
END $function$;

CREATE OR REPLACE FUNCTION public.growth_accept_goals(a uuid, p jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE done jsonb; managed boolean; b uuid:=(p->>'businessId')::uuid;
BEGIN
 IF EXISTS(SELECT FROM opc_businesses WHERE id=b AND actor_id=a AND strategy_version=1) THEN
  PERFORM growth_position_lock(a,b);
  managed:=true;
 ELSE
  PERFORM publish_monitor_actor(a);
  PERFORM pg_advisory_xact_lock(hashtextextended(a::text,107));
  SELECT strategy_version IS NOT NULL INTO managed FROM opc_businesses WHERE id=b AND actor_id=a;
  IF managed THEN PERFORM growth_position_lock(a,b); END IF;
 END IF;
 done:=growth_begin(a,p,'accept_goals');
 IF managed AND done IS NULL THEN PERFORM report_membership_check(a); END IF;
 IF done IS NOT NULL THEN RETURN done; END IF;
 RETURN growth_done(a,p,'accept_goals',growth_plan_apply_goals(a,p,managed));
END $function$;

CREATE OR REPLACE FUNCTION public.growth_plan_sources(a uuid,projects uuid[],versions uuid[])
RETURNS uuid[] LANGUAGE sql STABLE SET search_path=public,pg_temp AS $$
 WITH affected AS (
  SELECT unnest(projects) id
  UNION SELECT t.work_item_id FROM growth_work_targets t JOIN growth_strategy_bindings l ON l.id=t.binding_id
   WHERE t.actor_id=a AND (t.account_project_id=ANY(projects) OR l.brand_version_id=ANY(versions)
    OR l.effective_version_id=ANY(versions) OR l.root_version_id=ANY(versions) OR l.base_version_id=ANY(versions))
  UNION SELECT i.work_item_id FROM opc_items i JOIN opc_accounts ac ON ac.project_id=i.account_project_id
   WHERE ac.actor_id=a AND (i.account_project_id=ANY(projects) OR i.source_version_id=ANY(versions))
 )
 SELECT ARRAY(SELECT id FROM affected
   UNION SELECT unnest(versions)
   UNION SELECT id FROM growth_plan_slots WHERE actor_id=a AND work_item_id IN (SELECT id FROM affected)
   UNION SELECT id FROM growth_publications WHERE actor_id=a AND work_item_id IN (SELECT id FROM affected)
   UNION SELECT id FROM growth_tries WHERE actor_id=a AND target_work_item_id IN (SELECT id FROM affected))
$$;


CREATE OR REPLACE FUNCTION public.growth_work_deleted()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE b uuid; r record; pubs uuid[];
BEGIN
 -- growth_position_erasure first scrubs history while the slot and trial IDs still exist.
 -- content_erasure_confirm removes the UI row. Its parent no longer permits updates here.
 PERFORM growth_position_erasure(NEW.actor_id,ARRAY[NEW.id],ARRAY[]::uuid[]);
 SELECT ac.business_id INTO b FROM opc_items i JOIN opc_accounts ac ON ac.project_id=i.account_project_id WHERE i.work_item_id=NEW.id;
 IF b IS NULL THEN RETURN NULL; END IF;
 FOR r IN SELECT s.platform_post_id,s.post_url,s.provider_publish_id,c.platform FROM social_posts s JOIN social_connections c ON c.id=s.connection_id
  WHERE s.actor_id=NEW.actor_id AND (s.work_item_id=NEW.id OR s.id IN (SELECT post_id FROM growth_publications WHERE work_item_id=NEW.id)) LOOP
  PERFORM growth_erase_ref(NEW.actor_id,b,'post',r.platform,r.platform_post_id);
  PERFORM growth_erase_ref(NEW.actor_id,b,'publish',NULL,r.provider_publish_id);
  PERFORM growth_erase_ref(NEW.actor_id,b,'url',NULL,r.post_url);
 END LOOP;
 FOR r IN SELECT provider_post_id AS ref,'publish' AS kind FROM social_publish_jobs WHERE actor_id=NEW.actor_id AND work_item_id=NEW.id
  UNION SELECT e.value->>'url','url' FROM social_publish_jobs j,jsonb_each(j.results) e WHERE j.actor_id=NEW.actor_id AND j.work_item_id=NEW.id
  UNION SELECT url,'url' FROM growth_publications WHERE work_item_id=NEW.id LOOP
  PERFORM growth_erase_ref(NEW.actor_id,b,r.kind,NULL,r.ref);
 END LOOP;
 pubs:=ARRAY(SELECT id FROM growth_publications WHERE work_item_id=NEW.id ORDER BY id FOR UPDATE);
 UPDATE growth_lessons SET source_deleted=true,revision=revision+1,updated_at=clock_timestamp()
  WHERE id IN (SELECT lesson_id FROM growth_tries WHERE publication_id=ANY(pubs)) AND NOT source_deleted;
 UPDATE growth_tries SET source_deleted=true,basis='{}',revision=revision+1,updated_at=clock_timestamp() WHERE publication_id=ANY(pubs);
 -- The next step itself is gone: the change was never tried there and can be planned again.
 UPDATE growth_tries SET state='withdrawn',revision=revision+1,updated_at=clock_timestamp()
  WHERE state='accepted' AND (target_work_item_id=NEW.id OR target_slot_id IN (SELECT id FROM growth_plan_slots WHERE work_item_id=NEW.id));
 UPDATE growth_tries SET target_work_item_id=NULL,revision=revision+1,updated_at=clock_timestamp() WHERE target_work_item_id=NEW.id;
 UPDATE growth_plan_slots SET state='removed',work_item_id=NULL,title=NULL,direction=NULL,revision=revision+1,updated_at=clock_timestamp() WHERE work_item_id=NEW.id;
 DELETE FROM growth_publications WHERE id=ANY(pubs);
 RETURN NULL;
END $function$;

CREATE OR REPLACE FUNCTION public.growth_summary(a uuid, b uuid, p_from date DEFAULT NULL::date)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE s growth_stages; tz text; today date; since date; days jsonb; undated jsonb;
BEGIN
 IF NOT publish_monitor_actor_open(a) OR NOT EXISTS(SELECT 1 FROM opc_businesses WHERE id=b AND actor_id=a)
  THEN PERFORM growth_refuse('GROWTH_NOT_FOUND'); END IF;
 -- The stage of today; else the next one; else the last one.
 SELECT x.* INTO s FROM (SELECT g.*,(now() AT TIME ZONE g.time_zone)::date AS t FROM growth_stages g WHERE g.business_id=b) x
 ORDER BY CASE WHEN x.t BETWEEN x.starts_on AND x.starts_on+27 THEN 0 WHEN x.t<x.starts_on THEN 1 ELSE 2 END,
  CASE WHEN x.t<x.starts_on THEN x.number ELSE -x.number END LIMIT 1;
 tz:=coalesce(s.time_zone,'UTC');today:=(now() AT TIME ZONE tz)::date;
 since:=GREATEST(coalesce(p_from,LEAST(s.starts_on,date_trunc('month',today)::date),date_trunc('month',today)::date),today-400);
 WITH own AS (
  SELECT DISTINCT ON (c.platform,p.platform_post_id) c.platform,coalesce(p.post_url,p.platform_post_id) AS link,(p.posted_at AT TIME ZONE tz)::date AS on_day,
   (SELECT m.metrics->>CASE WHEN c.platform='x' THEN 'impressions' ELSE 'views' END FROM social_metric_snapshots m WHERE m.post_id=p.id
     AND m.metrics ? CASE WHEN c.platform='x' THEN 'impressions' ELSE 'views' END ORDER BY m.captured_on DESC LIMIT 1)::numeric AS value,p.source
  FROM social_connections c JOIN social_posts p ON p.connection_id=c.id
  WHERE c.business_id=b AND c.actor_id=a AND c.role='own' AND c.platform IN ('instagram','tiktok','youtube','x') AND NOT p.work_erased
   AND (p.posted_at IS NULL OR p.posted_at>=(since-1)::timestamp AT TIME ZONE 'UTC')
   -- A pretend publish of a test site is never an actual.
   AND NOT EXISTS(SELECT 1 FROM growth_publications g WHERE g.post_id=p.id AND g.simulated)
  ORDER BY c.platform,p.platform_post_id,p.source='manual',p.updated_at DESC
 ), posts AS (SELECT DISTINCT ON (platform,link) * FROM own ORDER BY platform,link,source='manual',value DESC NULLS LAST)
 SELECT (SELECT coalesce(jsonb_agg(jsonb_build_object('platform',platform,'metric',CASE WHEN platform='x' THEN 'impressions' ELSE 'views' END,'on',on_day,
    'posts',n,'unread',unread,'value',total) ORDER BY on_day,platform),'[]')
   FROM (SELECT platform,on_day,count(*) AS n,count(*) FILTER (WHERE value IS NULL) AS unread,sum(value) AS total FROM posts
    WHERE on_day>=since GROUP BY platform,on_day) d),
  (SELECT coalesce(jsonb_agg(jsonb_build_object('platform',platform,'posts',n) ORDER BY platform),'[]')
   FROM (SELECT platform,count(*) AS n FROM posts WHERE on_day IS NULL GROUP BY platform) u)
 INTO days,undated;
 RETURN jsonb_build_object('contractVersion',1,'businessId',b,'asOf',now(),'today',today,
  'stage',CASE WHEN s.id IS NOT NULL THEN jsonb_build_object('id',s.id,'number',s.number,'startsOn',s.starts_on,'timeZone',s.time_zone,
   'revision',s.revision,'planRevision',s.plan_revision) END,
  'goals',(SELECT coalesce(jsonb_agg(jsonb_build_object('id',g.id,'platform',g.platform,'version',g.version,'weeks',to_jsonb(g.weeks),'source',g.source,
    'positioningVersionId',g.positioning_version_id,'confirmedAt',g.confirmed_at) ||
     CASE WHEN g.binding_id IS NULL THEN '{}'::jsonb ELSE jsonb_build_object('bindingId',g.binding_id) END ORDER BY g.platform),'[]')
   FROM (SELECT DISTINCT ON (platform) * FROM growth_goals WHERE stage_id=s.id ORDER BY platform,version DESC) g),
  'slots',(SELECT coalesce(jsonb_agg(jsonb_build_object('id',l.id,'revision',l.revision,'platforms',to_jsonb(l.platforms),'plannedOn',l.planned_on,
    'direction',l.direction,'title',l.title,'state',l.state,'workItemId',l.work_item_id) ORDER BY l.planned_on,l.id),'[]')
   FROM growth_plan_slots l WHERE l.stage_id=s.id AND NOT l.undone_add AND l.reminder_enabled),
  'days',days,'daysFrom',since,'undated',undated,
  'connections',(SELECT coalesce(jsonb_agg(jsonb_build_object('id',c.id,'platform',c.platform,'status',c.status,'lastSuccessAt',c.last_success_at,
    -- The last day that was over when the account was read to its end. None while older posts are still being read page by page.
    'readThrough',CASE WHEN c.refresh_cursor IS NULL THEN (c.last_success_at AT TIME ZONE tz)::date-1 END)
    ORDER BY c.platform,c.id),'[]') FROM social_connections c WHERE c.business_id=b AND c.actor_id=a AND c.role='own' AND c.status<>'deleting'
    AND c.platform IN ('instagram','tiktok','youtube','x')),
  'publications',(SELECT coalesce(jsonb_agg(growth_publication_view(x) ORDER BY x.created_at DESC,x.id DESC),'[]')
   FROM (SELECT * FROM growth_publications g WHERE g.business_id=b ORDER BY g.created_at DESC,g.id DESC LIMIT 200) x),
  -- Sent (or perhaps sent) without numbers yet: over all publications, not only the newest ones above. "on" is null while nobody can confirm it.
  'waiting',(SELECT coalesce(jsonb_agg(jsonb_build_object('platform',platform,'on',on_day,'publications',n) ORDER BY platform,on_day),'[]')
   FROM (SELECT platform,CASE WHEN state='published' THEN (published_at AT TIME ZONE tz)::date END AS on_day,count(*) AS n FROM growth_publications
    WHERE business_id=b AND NOT simulated AND post_id IS NULL AND (state='unknown' OR (state='published' AND published_at>=since::timestamp AT TIME ZONE tz))
    GROUP BY 1,2) w),
  'tries',(SELECT coalesce(jsonb_agg(jsonb_build_object('id',t.id,'revision',t.revision,'platform',t.platform,'variable',t.variable,'change',t.change,
    'metric',t.metric,'state',t.state,'sourceDeleted',t.source_deleted,'publicationId',t.publication_id,'targetSlotId',t.target_slot_id,
    'targetWorkItemId',t.target_work_item_id,'lessonId',t.lesson_id,'outcome',t.outcome,'decidedAt',t.decided_at) ORDER BY t.decided_at DESC,t.id),'[]')
   FROM (SELECT * FROM growth_tries WHERE business_id=b ORDER BY state='accepted' DESC,decided_at DESC,id LIMIT 100) t),
  'lessons',(SELECT coalesce(jsonb_agg(jsonb_build_object('id',l.id,'revision',l.revision,'platform',l.platform,'statement',l.statement,'origin',l.origin,
    'choice',l.choice,'better',l.better,'same',l.same,'worse',l.worse,'sourceDeleted',l.source_deleted) ORDER BY l.updated_at DESC,l.id),'[]')
   FROM (SELECT * FROM growth_lessons WHERE business_id=b ORDER BY updated_at DESC,id LIMIT 200) l));
END $function$;

-- Lock W before the actor. Never acquire a newly discovered work in reverse order.
CREATE OR REPLACE FUNCTION public.growth_plan_lock(a uuid,b uuid,ids uuid[],direct uuid)
RETURNS void LANGUAGE plpgsql SET search_path=public,pg_temp AS $$
DECLARE seen uuid[]; current_set uuid[];
BEGIN
 SELECT ARRAY(SELECT i.work_item_id FROM opc_items i JOIN opc_accounts ac ON ac.project_id=i.account_project_id
   WHERE ac.actor_id=a AND ac.business_id=b AND (i.work_item_id=direct OR i.work_item_id IN
    (SELECT work_item_id FROM growth_plan_slots WHERE actor_id=a AND business_id=b AND id=ANY(ids)))
   ORDER BY i.work_item_id FOR NO KEY UPDATE OF i) INTO seen;
 PERFORM growth_position_lock(a,b);
 current_set:=ARRAY(SELECT work_item_id FROM growth_plan_slots WHERE actor_id=a AND business_id=b
  AND id=ANY(ids) AND work_item_id IS NOT NULL UNION SELECT direct WHERE direct IS NOT NULL ORDER BY 1);
 IF current_set<>seen THEN PERFORM growth_refuse('GROWTH_VERSION_CONFLICT'); END IF;
END $$;

CREATE OR REPLACE FUNCTION public.growth_plan_write_slot(a uuid,b uuid,sid uuid,sl growth_plan_slots)
RETURNS void LANGUAGE plpgsql SET search_path=public,pg_temp AS $$
BEGIN
 IF sl.revision=1 THEN
  INSERT INTO growth_plan_slots(id,actor_id,business_id,stage_id,platforms,planned_on,direction,title,reminder_enabled)
    VALUES(sl.id,a,b,sid,sl.platforms,sl.planned_on,sl.direction,sl.title,sl.reminder_enabled)
    ON CONFLICT(id) DO NOTHING;
  IF NOT FOUND THEN PERFORM growth_refuse('GROWTH_INPUT_INVALID'); END IF;
 ELSE
  UPDATE growth_plan_slots SET platforms=sl.platforms,planned_on=sl.planned_on,direction=sl.direction,title=sl.title,
    reminder_enabled=sl.reminder_enabled,state=sl.state,undone_add=sl.undone_add,revision=revision+1,updated_at=clock_timestamp()
  WHERE actor_id=a AND business_id=b AND stage_id=sid AND id=sl.id AND revision=sl.revision-1
   AND work_item_id IS NOT DISTINCT FROM sl.work_item_id AND NOT undone_add;
  IF NOT FOUND THEN PERFORM growth_refuse('GROWTH_VERSION_CONFLICT'); END IF;
 END IF;
END $$;

-- v1 keeps its receipt and valid edits. It cannot consent to a trial withdrawal.
CREATE OR REPLACE FUNCTION public.growth_save_slots(a uuid,p jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE b uuid:=(p->>'businessId')::uuid; ids uuid[]; done jsonb; s growth_stages; sl growth_plan_slots;
 x jsonb; f jsonb; op text; platforms_new text[];
BEGIN
 IF NOT EXISTS(SELECT FROM opc_businesses WHERE actor_id=a AND id=b AND erased_at IS NULL)
  THEN PERFORM growth_refuse('GROWTH_NOT_FOUND'); END IF;
 -- An archived brand still permits v1 receipt recovery. This path never writes.
 IF EXISTS(SELECT FROM opc_businesses WHERE actor_id=a AND id=b AND archived_at IS NOT NULL) THEN
  done:=growth_begin(a,p,'save_slots');
  IF done IS NOT NULL THEN RETURN done; END IF;
  PERFORM growth_refuse('GROWTH_NOT_FOUND');
 END IF;
 IF octet_length(p::text)>200000 OR jsonb_typeof(p->'changes') IS DISTINCT FROM 'array'
   OR jsonb_array_length(p->'changes') NOT BETWEEN 1 AND 100 THEN PERFORM growth_refuse('GROWTH_INPUT_INVALID'); END IF;
 ids:=ARRAY(SELECT DISTINCT (v->>'slotId')::uuid FROM jsonb_array_elements(p->'changes') v);
 IF cardinality(ids)<>jsonb_array_length(p->'changes') THEN PERFORM growth_refuse('GROWTH_INPUT_INVALID'); END IF;
 PERFORM growth_plan_lock(a,b,ids,NULL);
 done:=growth_begin(a,p,'save_slots');
 IF done IS NOT NULL THEN RETURN done; END IF;
 SELECT * INTO s FROM growth_stages WHERE id=(p->>'stageId')::uuid AND business_id=b AND actor_id=a FOR UPDATE;
 IF NOT FOUND THEN PERFORM growth_refuse('GROWTH_NOT_FOUND'); END IF;
 IF EXISTS(SELECT FROM opc_businesses WHERE id=b AND strategy_version=1) THEN
  PERFORM report_membership_check(a);
 END IF;
 IF s.plan_revision IS DISTINCT FROM (p->>'expectedPlanRevision')::int THEN PERFORM growth_refuse('GROWTH_VERSION_CONFLICT'); END IF;
 IF (clock_timestamp() AT TIME ZONE s.time_zone)::date>=s.starts_on+28 THEN PERFORM growth_refuse('GROWTH_STAGE_ENDED'); END IF;
 -- growth_plan_lock already holds the work and positioning locks for the whole batch.
 -- Validate all managed works once. Keep the per-item lock, trial and reminder checks below.
 IF EXISTS(SELECT FROM opc_businesses WHERE id=b AND strategy_version=1) AND EXISTS(
   SELECT FROM growth_plan_slots WHERE actor_id=a AND stage_id=s.id AND id=ANY(ids) AND work_item_id IS NOT NULL)
 THEN PERFORM growth_plan_snapshot(a,b,s.id,ids,NULL); END IF;
 FOR x IN SELECT * FROM jsonb_array_elements(p->'changes') ORDER BY value->>'slotId' LOOP
  f:=x->'slot'; op:=x->>'op'; platforms_new:=ARRAY(SELECT jsonb_array_elements_text(f->'platforms') ORDER BY 1);
  SELECT * INTO sl FROM growth_plan_slots WHERE id=(x->>'slotId')::uuid AND stage_id=s.id AND actor_id=a FOR UPDATE;
  IF op='add' THEN
   IF sl.id IS NOT NULL THEN PERFORM growth_refuse('GROWTH_INPUT_INVALID'); END IF;
   sl.id:=(x->>'slotId')::uuid; sl.revision:=0; sl.reminder_enabled:=true;
  ELSE
   IF sl.id IS NULL THEN PERFORM growth_refuse('GROWTH_NOT_FOUND'); END IF;
   IF sl.state='taken' AND (op IS DISTINCT FROM 'edit' OR (platforms_new,f->>'direction',f->>'title')
      IS DISTINCT FROM (sl.platforms,sl.direction,sl.title)) THEN PERFORM growth_refuse('GROWTH_SLOT_TAKEN'); END IF;
   IF (CASE op WHEN 'edit' THEN sl.state NOT IN ('open','taken') WHEN 'skip' THEN sl.state<>'open'
    WHEN 'reopen' THEN sl.state<>'skipped' ELSE true END) THEN PERFORM growth_refuse('GROWTH_INPUT_INVALID'); END IF;
   IF growth_plan_locked(a,sl.work_item_id) OR NOT sl.reminder_enabled OR EXISTS(
     SELECT FROM growth_tries WHERE target_slot_id=sl.id AND state='accepted' AND
       (op<>'edit' OR (sl.state='open' AND platform<>ALL(platforms_new))))
    THEN PERFORM growth_refuse('GROWTH_VERSION_CONFLICT'); END IF;
  END IF;
  IF op IN ('add','edit') THEN
   sl.planned_on:=(f->>'plannedOn')::date;
   IF (sl.planned_on BETWEEN s.starts_on AND s.starts_on+27) IS NOT TRUE THEN PERFORM growth_refuse('GROWTH_INPUT_INVALID'); END IF;
   sl.platforms:=platforms_new; sl.direction:=f->>'direction'; sl.title:=f->>'title';
  ELSE
   sl.state:=CASE op WHEN 'skip' THEN 'skipped' ELSE 'open' END;
  END IF;
  sl.revision:=sl.revision+1;
  PERFORM growth_plan_write_slot(a,b,s.id,sl);
 END LOOP;
 IF (SELECT count(*) FROM growth_plan_slots WHERE stage_id=s.id AND NOT undone_add)>200 THEN PERFORM growth_refuse('GROWTH_INPUT_INVALID'); END IF;
 UPDATE growth_stages SET plan_revision=plan_revision+1,updated_at=clock_timestamp() WHERE id=s.id RETURNING * INTO s;
 RETURN growth_done(a,p,'save_slots',jsonb_build_object('stageId',s.id,'planRevision',s.plan_revision));
END $$;

-- No legacy caller may silently discard a saved date, including one cleared after preview.
-- Unmodified works can still use the original command. Only the first handoff consumes a revision.
CREATE OR REPLACE FUNCTION public.growth_plan_absorb(a uuid,b uuid,w uuid,sid uuid,expected bigint,keep_work boolean)
RETURNS void LANGUAGE plpgsql SET search_path=public,pg_temp AS $$
DECLARE u opc_work_ui; sl growth_plan_slots; st growth_stages;
BEGIN
 SELECT * INTO sl FROM growth_plan_slots WHERE id=sid AND actor_id=a AND business_id=b AND state='taken' AND work_item_id=w;
 IF NOT FOUND OR keep_work IS NULL THEN PERFORM growth_refuse('GROWTH_NOT_FOUND'); END IF;
 SELECT * INTO st FROM growth_stages WHERE id=sl.stage_id;
 SELECT * INTO u FROM opc_work_ui WHERE actor_id=a AND work_item_id=w FOR UPDATE;
 IF (expected=1 AND u.reminder_on IS NOT NULL) OR expected IS DISTINCT FROM coalesce(u.reminder_revision,1) OR u.deleted OR u.archived
  THEN PERFORM growth_refuse('GROWTH_VERSION_CONFLICT'); END IF;
 IF growth_plan_locked(a,w) THEN PERFORM growth_refuse('GROWTH_TARGET_PUBLISHED'); END IF;
 IF (clock_timestamp() AT TIME ZONE st.time_zone)::date>=st.starts_on+28 THEN PERFORM growth_refuse('GROWTH_STAGE_ENDED'); END IF;
 IF keep_work THEN
  IF (u.reminder_on BETWEEN greatest(st.starts_on,(clock_timestamp() AT TIME ZONE st.time_zone)::date) AND st.starts_on+27) IS NOT TRUE THEN PERFORM growth_refuse('GROWTH_INPUT_INVALID'); END IF;
  UPDATE growth_plan_slots SET planned_on=u.reminder_on,reminder_enabled=true,revision=revision+1,updated_at=clock_timestamp() WHERE id=sid;
  UPDATE growth_stages SET plan_revision=plan_revision+1,updated_at=clock_timestamp() WHERE id=st.id;
 END IF;
 INSERT INTO opc_work_ui(actor_id,work_item_id,reminder_revision) VALUES(a,w,2) ON CONFLICT(actor_id,work_item_id)
 DO UPDATE SET reminder_on=NULL,reminder_revision=opc_work_ui.reminder_revision+1;
END $$;

-- Explicit recovery after an unknown response. Never issue a second command.
CREATE OR REPLACE FUNCTION public.growth_plan_receipt(a uuid,b uuid,req uuid)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE r growth_requests; c growth_plan_changes;
BEGIN
 -- Recovery of one's own minimal result is read-only, including after plan expiry.
 IF NOT publish_monitor_actor_open(a) OR NOT EXISTS(SELECT FROM opc_businesses WHERE actor_id=a AND id=b
    AND strategy_version=1 AND archived_at IS NULL AND erased_at IS NULL)
 THEN PERFORM growth_refuse('GROWTH_NOT_FOUND'); END IF;
 SELECT * INTO r FROM growth_requests WHERE actor_id=a AND request_id=req;
 IF NOT FOUND THEN RETURN NULL; END IF;
 SELECT * INTO c FROM growth_plan_changes WHERE actor_id=a AND business_id=b AND request_id=req;
 IF NOT FOUND OR r.deleted OR NOT r.durable OR r.command<>'plan_change' OR r.business_id<>b
    OR (r.result->>'changeId')::uuid IS DISTINCT FROM c.change_id
    OR EXISTS(SELECT FROM unnest(c.versions) v WHERE NOT growth_position_source(a,b,v))
    OR EXISTS(SELECT FROM unnest(c.works||c.accounts) obj WHERE NOT EXISTS(SELECT FROM artifact_projects ap
       WHERE ap.id=obj AND ap.actor_id=a AND ap.erased_at IS NULL AND ap.content_deleted_at IS NULL)
       OR EXISTS(SELECT FROM opc_work_ui u WHERE u.actor_id=a AND u.work_item_id=obj AND u.deleted))
 THEN PERFORM growth_refuse('GROWTH_NOT_FOUND'); END IF;
 RETURN r.result;
END $$;

CREATE OR REPLACE FUNCTION public.growth_plan_confirm(a uuid,p jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE b uuid:=(p->>'businessId')::uuid; q jsonb:=p-ARRAY['requestId','previewHash','trialIds'];
 direct uuid:=(p->>'workId')::uuid; sid uuid:=(p->>'stageId')::uuid; undo_id uuid:=(p->>'undoOf')::uuid;
 ids uuid[]:='{}'; affected uuid[]; trials uuid[]; publications uuid[]; works uuid[]; accounts uuid[]; versions uuid[];
 view_data jsonb; probe jsonb; prev jsonb; curr jsonb; done jsonb; s growth_stages; key_id uuid; touched int; sl growth_plan_slots;
BEGIN
 IF jsonb_typeof(p) IS DISTINCT FROM 'object' OR octet_length(p::text)>200000 OR p->>'requestId' IS NULL THEN PERFORM growth_refuse('GROWTH_INPUT_INVALID'); END IF;
 IF undo_id IS NOT NULL THEN
  SELECT c.slots,c.stage_id,c.direct_work INTO ids,sid,direct FROM growth_plan_changes c
    WHERE c.change_id=undo_id AND c.actor_id=a AND c.business_id=b AND c.undo_of IS NULL;
  IF NOT FOUND THEN PERFORM growth_refuse('GROWTH_NOT_FOUND'); END IF;
 ELSIF direct IS NULL THEN
  IF jsonb_typeof(p->'changes') IS DISTINCT FROM 'array' THEN PERFORM growth_refuse('GROWTH_INPUT_INVALID'); END IF;
  ids:=ARRAY(SELECT (x->>'slotId')::uuid FROM jsonb_array_elements(p->'changes') x ORDER BY 1);
 END IF;
 PERFORM growth_plan_lock(a,b,ids,direct);
 PERFORM report_membership_check(a);
 done:=growth_begin(a,p,'plan_change');
 IF done IS NOT NULL THEN
  RETURN growth_plan_receipt(a,b,(p->>'requestId')::uuid);
 END IF;
 SELECT * INTO s FROM growth_stages WHERE actor_id=a AND business_id=b AND id=sid FOR UPDATE;
 PERFORM id FROM growth_plan_slots WHERE actor_id=a AND business_id=b AND stage_id=sid AND id=ANY(ids) ORDER BY id FOR UPDATE;
 IF direct IS NOT NULL THEN PERFORM 1 FROM opc_work_ui WHERE actor_id=a AND work_item_id=direct FOR UPDATE; END IF;
 -- Trials can be settled or detached without changing plan_revision. Publication
 -- receipts can arrive independently. Serialize their current rows before re-reading.
 works:=ARRAY(SELECT work_item_id FROM growth_plan_slots WHERE actor_id=a AND business_id=b AND id=ANY(ids)
   AND work_item_id IS NOT NULL UNION SELECT direct WHERE direct IS NOT NULL);
 probe:=growth_plan_trials(a,b,ids,works);
 PERFORM work_item_id FROM growth_work_origins WHERE actor_id=a AND business_id=b
  AND work_item_id=ANY(works) ORDER BY work_item_id FOR SHARE;
 PERFORM id FROM growth_work_targets WHERE actor_id=a AND business_id=b
  AND work_item_id=ANY(works) ORDER BY id FOR SHARE;
 PERFORM id FROM growth_tries WHERE actor_id=a AND business_id=b AND id IN
  (SELECT (v->>'id')::uuid FROM jsonb_array_elements(probe) v) ORDER BY id FOR UPDATE;
 PERFORM id FROM growth_lessons WHERE actor_id=a AND business_id=b AND id IN
  (SELECT (v->>'lesson')::uuid FROM jsonb_array_elements(probe) v) ORDER BY id FOR SHARE;
 PERFORM id FROM social_publish_jobs WHERE actor_id=a AND work_item_id=ANY(works) ORDER BY id FOR SHARE;
 PERFORM id FROM growth_publications WHERE actor_id=a AND business_id=b AND (work_item_id=ANY(works)
   OR id IN (SELECT (v->>'publication')::uuid FROM jsonb_array_elements(probe) v)) ORDER BY id FOR SHARE;
 view_data:=growth_plan_preview(a,q);
 IF probe IS DISTINCT FROM view_data#>'{basis,trials}' THEN PERFORM growth_refuse('GROWTH_VERSION_CONFLICT'); END IF;
 IF view_data->'previewHash' IS DISTINCT FROM p->'previewHash' OR view_data->'trialIds' IS DISTINCT FROM p->'trialIds'
   OR (clock_timestamp() AT TIME ZONE (view_data->>'zone'))::date IS DISTINCT FROM (view_data->>'today')::date
 THEN PERFORM growth_refuse('GROWTH_VERSION_CONFLICT'); END IF;
 prev:=view_data->'basis';
 affected:=ARRAY(SELECT v::uuid FROM jsonb_array_elements_text(view_data->'trialIds') v);
 IF direct IS NULL THEN
  IF jsonb_array_length(view_data->'goals')>0 THEN
   PERFORM growth_plan_apply_goals(a,jsonb_build_object('businessId',b,'stage',jsonb_build_object('number',s.number,
    'startsOn',s.starts_on,'timeZone',s.time_zone,'expectedRevision',s.revision),'goals',view_data->'goals'),true);
  END IF;
  FOR sl IN SELECT (jsonb_populate_record(NULL::growth_plan_slots,value)).* FROM jsonb_each(view_data->'targets') ORDER BY key LOOP
   PERFORM growth_plan_write_slot(a,b,sid,sl);
  END LOOP;
  UPDATE growth_tries SET state=CASE WHEN undo_id IS NULL THEN 'withdrawn' ELSE 'accepted' END,
    revision=revision+1,updated_at=clock_timestamp()
  WHERE actor_id=a AND business_id=b AND id=ANY(affected) AND state=CASE WHEN undo_id IS NULL THEN 'accepted' ELSE 'withdrawn' END;
  GET DIAGNOSTICS touched=ROW_COUNT;
  IF touched<>cardinality(affected) THEN PERFORM growth_refuse('GROWTH_VERSION_CONFLICT'); END IF;
  UPDATE growth_stages SET plan_revision=plan_revision+1,updated_at=clock_timestamp() WHERE id=sid;
 ELSE
  INSERT INTO opc_work_ui(actor_id,work_item_id,reminder_on,reminder_revision)
   VALUES(a,direct,(view_data->>'reminderOn')::date,2)
  ON CONFLICT(actor_id,work_item_id) DO UPDATE SET reminder_on=excluded.reminder_on,reminder_revision=opc_work_ui.reminder_revision+1;
 END IF;
 curr:=growth_plan_snapshot(a,b,sid,ids,direct);
 IF direct IS NULL THEN
  curr:=growth_plan_scope(curr,ARRAY(SELECT jsonb_object_keys(prev->'bindings') UNION SELECT jsonb_object_keys(prev->'goals')));
 END IF;
 trials:=ARRAY(SELECT (v->>'id')::uuid FROM jsonb_array_elements(prev->'trials') v);
 publications:=ARRAY(SELECT DISTINCT (v->>'publication')::uuid FROM jsonb_array_elements(prev->'trials') v WHERE v->>'publication' IS NOT NULL);
 works:=ARRAY(SELECT (v->>'id')::uuid FROM jsonb_array_elements(prev->'works') v
  UNION SELECT (v->>'sourceWork')::uuid FROM jsonb_array_elements(prev->'trials') v WHERE v->>'sourceWork' IS NOT NULL
  UNION SELECT (v->>'work')::uuid FROM jsonb_array_elements(prev->'trials') v WHERE v->>'work' IS NOT NULL);
 accounts:=ARRAY(SELECT (value->>'account')::uuid FROM jsonb_each(prev->'bindings')
  UNION SELECT account_project_id FROM opc_items WHERE work_item_id=ANY(works)
  UNION SELECT account_project_id FROM growth_work_targets WHERE actor_id=a AND work_item_id=ANY(works));
 versions:=ARRAY(SELECT (prev->>'position')::uuid UNION SELECT (value->>'source')::uuid FROM jsonb_each(prev->'bindings')
  UNION SELECT (value->>'source')::uuid FROM jsonb_array_elements(prev->'works'));
 INSERT INTO growth_plan_changes(actor_id,business_id,stage_id,direct_work,request_id,undo_of,kind,applied_on,zone,slots,works,
   trials,publications,accounts,versions,withdrawn,before_state,after_state)
 VALUES(a,b,sid,direct,(p->>'requestId')::uuid,undo_id,CASE WHEN undo_id IS NOT NULL THEN 'undo' WHEN direct IS NOT NULL THEN 'reminder'
  WHEN view_data->'goals'<>'[]' THEN 'joint' ELSE 'plan' END,(view_data->>'today')::date,view_data->>'zone',
  ids,works,trials,publications,accounts,versions,affected,prev,curr) RETURNING change_id INTO key_id;
 done:=growth_done(a,p,'plan_change',jsonb_build_object('changeId',key_id,'stageId',sid,'planRevision',curr->'planRevision',
   'revision',curr->'revision','reminderRevision',CASE WHEN direct IS NOT NULL THEN curr#>'{works,0,revision}' END));
 UPDATE growth_requests SET durable=true,object_ids=ids||works||trials||publications||accounts||versions
  WHERE actor_id=a AND request_id=(p->>'requestId')::uuid;
 RETURN done;
END $$;


CREATE OR REPLACE FUNCTION public.growth_done(a uuid, p jsonb, p_command text, p_result jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
BEGIN
 DELETE FROM growth_requests WHERE actor_id=a AND NOT durable AND created_at<clock_timestamp()-interval '30 days';
 INSERT INTO growth_requests(actor_id,request_id,business_id,command,input_hash,result)
 VALUES(a,(p->>'requestId')::uuid,(p->>'businessId')::uuid,p_command,encode(sha256(convert_to(p::text,'utf8')),'hex'),p_result);
 IF p_command IN ('start_work','accept_goals') AND EXISTS(SELECT FROM opc_businesses WHERE id=(p->>'businessId')::uuid AND strategy_version=1) THEN
  UPDATE growth_requests SET durable=true,object_ids=ARRAY(
    SELECT unnest(ARRAY[l.account_project_id,l.brand_version_id,l.effective_version_id]) FROM growth_strategy_bindings l
    WHERE l.actor_id=a AND l.business_id=(p->>'businessId')::uuid AND (l.id::text=p->>'bindingId' OR EXISTS(
     SELECT FROM jsonb_array_elements(p->'goals') g WHERE g->>'bindingId'=l.id::text))
    UNION SELECT (p_result->>'workItemId')::uuid WHERE p_result?'workItemId')
  WHERE actor_id=a AND request_id=(p->>'requestId')::uuid;
 END IF;
 IF p_command IN ('take_slot','save_slots','decide_review') AND EXISTS(
   SELECT FROM opc_businesses WHERE actor_id=a AND id=(p->>'businessId')::uuid AND strategy_version=1) THEN
  UPDATE growth_requests SET durable=true,object_ids=ARRAY(
    SELECT v FROM unnest(ARRAY[(p_result->>'workItemId')::uuid,(p_result->>'slotId')::uuid,(p_result->>'stageId')::uuid,
     (p_result->>'tryId')::uuid,(p_result->>'targetWorkItemId')::uuid,(p_result->>'targetSlotId')::uuid]) v WHERE v IS NOT NULL
    UNION SELECT (x->>'slotId')::uuid FROM jsonb_array_elements(CASE WHEN p_command='save_slots' THEN p->'changes' ELSE '[]' END) x
    UNION SELECT id FROM growth_publications WHERE actor_id=a AND id=(p->>'publicationId')::uuid AND p_command='decide_review'
    UNION SELECT work_item_id FROM growth_publications WHERE actor_id=a AND id=(p->>'publicationId')::uuid AND p_command='decide_review')
  WHERE actor_id=a AND request_id=(p->>'requestId')::uuid;
 END IF;
 RETURN p_result;
END $function$;

CREATE OR REPLACE FUNCTION public.growth_plan_direct(a uuid, p jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE w uuid:=(p->>'workItemId')::uuid; b uuid:=(p->>'businessId')::uuid; sl growth_plan_slots; done jsonb;
 o growth_work_origins; trial growth_tries; plat text; g growth_goals; t growth_work_targets; refs uuid[]:='{}';
BEGIN
 IF p-ARRAY['businessId','requestId','workItemId','manifestRevision','slotId','slotRevision','planRevision','targets','trial','reminderRevision','keepWork']<>'{}'
  OR jsonb_typeof(p->'targets') IS DISTINCT FROM 'object' OR NOT p?'trial' THEN PERFORM growth_refuse('GROWTH_INPUT_INVALID'); END IF;
 IF (p?'keepWork')<>(p?'reminderRevision') OR (p?'keepWork' AND
   (jsonb_typeof(p->'keepWork')<>'boolean' OR jsonb_typeof(p->'reminderRevision')<>'number'
    OR (p->>'reminderRevision')!~'^[1-9][0-9]{0,14}$')) THEN PERFORM growth_refuse('GROWTH_INPUT_INVALID'); END IF;
 done:=growth_work_begin(a,p,'plan_direct');
 IF done IS NOT NULL THEN
  IF NOT EXISTS(SELECT FROM growth_plan_slots ps WHERE ps.actor_id=a AND ps.business_id=b AND ps.work_item_id=w
    AND ps.state='taken' AND ps.id=(done->>'slotId')::uuid) THEN PERFORM growth_refuse('GROWTH_NOT_FOUND'); END IF;
  RETURN done;
 END IF;
 SELECT * INTO o FROM growth_work_origins WHERE actor_id=a AND business_id=b AND work_item_id=w AND source_kind='direct';
 IF NOT FOUND THEN PERFORM growth_refuse('GROWTH_NOT_FOUND'); END IF;
 SELECT ps.* INTO sl FROM growth_plan_slots ps JOIN growth_stages st ON st.id=ps.stage_id AND st.actor_id=a
  WHERE ps.actor_id=a AND ps.business_id=b AND ps.id=(p->>'slotId')::uuid AND ps.state='open'
   AND ps.revision=(p->>'slotRevision')::int AND st.plan_revision=(p->>'planRevision')::int FOR UPDATE OF ps;
 IF NOT FOUND OR EXISTS(SELECT FROM growth_plan_slots WHERE work_item_id=w) THEN PERFORM growth_refuse('GROWTH_VERSION_CONFLICT'); END IF;
 PERFORM growth_plan_snapshot(a,b,NULL,'{}',w);
 IF NOT (o.platform=ANY(sl.platforms)) OR NOT ((p->'targets')?&sl.platforms) OR (p->'targets')-sl.platforms<>'{}'
  THEN PERFORM growth_refuse('GROWTH_PLATFORM_MISMATCH'); END IF;
 FOREACH plat IN ARRAY sl.platforms LOOP
  SELECT * INTO g FROM growth_goals WHERE actor_id=a AND business_id=b AND stage_id=sl.stage_id AND platform=plat ORDER BY version DESC LIMIT 1;
  SELECT * INTO t FROM growth_work_targets WHERE actor_id=a AND business_id=b AND work_item_id=w AND active AND platform=plat;
  IF NOT FOUND OR g.id IS NULL OR g.id IS DISTINCT FROM (p->'targets'->plat->>'goalId')::uuid
   OR g.binding_id IS DISTINCT FROM t.binding_id OR g.weeks=ARRAY[0,0,0,0] OR g.positioning_version_id<>o.brand_version_id
   THEN PERFORM growth_refuse('GROWTH_VERSION_CONFLICT'); END IF;
  PERFORM growth_review_target(a,b,w,plat,(p->'targets'->plat)-'goalId');
  refs:=refs||t.account_project_id;
 END LOOP;
 IF (SELECT count(*) FROM growth_tries WHERE actor_id=a AND state='accepted' AND (target_work_item_id=w OR target_slot_id=sl.id))>1
  THEN PERFORM growth_refuse('GROWTH_TARGET_TAKEN'); END IF;
 SELECT * INTO trial FROM growth_tries WHERE actor_id=a AND state='accepted' AND (target_work_item_id=w OR target_slot_id=sl.id) FOR UPDATE;
 IF p->'trial' IS DISTINCT FROM (CASE WHEN trial.id IS NULL THEN 'null'::jsonb ELSE jsonb_build_object('id',trial.id,'revision',trial.revision) END)
  OR (trial.id IS NOT NULL AND (NOT (trial.platform=ANY(sl.platforms)) OR EXISTS(
   SELECT FROM growth_publications WHERE id=trial.publication_id AND work_item_id=w)))
  THEN PERFORM growth_refuse('GROWTH_VERSION_CONFLICT'); END IF;
 UPDATE growth_plan_slots SET state='taken',work_item_id=w,revision=revision+1,updated_at=clock_timestamp() WHERE id=sl.id;
 UPDATE growth_tries SET target_work_item_id=w,target_slot_id=sl.id,revision=revision+1,updated_at=clock_timestamp() WHERE id=trial.id;
 PERFORM growth_plan_absorb(a,b,w,sl.id,coalesce((p->>'reminderRevision')::bigint,1),coalesce((p->>'keepWork')::boolean,false));
 SELECT * INTO STRICT sl FROM growth_plan_slots WHERE id=(p->>'slotId')::uuid;
 UPDATE growth_work_origins SET revision=revision+1 WHERE work_item_id=w;
 RETURN growth_work_finish(a,p,'plan_direct',jsonb_build_object('slotId',sl.id,'revision',sl.revision,'workItemId',w),
  refs||ARRAY[sl.id,o.brand_version_id]);
END $function$;

CREATE OR REPLACE FUNCTION public.growth_take_slot(a uuid, p jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE done jsonb; b uuid:=(p->>'businessId')::uuid; sl growth_plan_slots; w uuid;
BEGIN
 IF p ?| ARRAY['keepWork','reminderRevision','targets','trial'] THEN PERFORM growth_refuse('GROWTH_INPUT_INVALID'); END IF;
 PERFORM 1 FROM opc_items i JOIN opc_accounts ac ON ac.project_id=i.account_project_id WHERE ac.actor_id=a
  AND ac.business_id=b AND i.work_item_id=(p->>'workItemId')::uuid FOR NO KEY UPDATE OF i;
 IF EXISTS(SELECT FROM opc_businesses WHERE actor_id=a AND id=b AND strategy_version=1) THEN PERFORM growth_position_lock(a,b); END IF;
 done:=growth_begin(a,p,'take_slot');
 IF done IS NOT NULL THEN
  PERFORM growth_copy_access(a,b,(done->>'workItemId')::uuid);
  RETURN done;
 END IF;
 w:=growth_work(a,b,(p->>'workItemId')::uuid);
 IF EXISTS(SELECT FROM opc_businesses WHERE id=b AND actor_id=a AND strategy_version=1) THEN
  PERFORM report_membership_check(a);
  IF NOT EXISTS(SELECT FROM opc_items i JOIN growth_strategy_bindings l ON l.account_project_id=i.account_project_id
   JOIN growth_plan_slots slot ON slot.id=(p->>'slotId')::uuid AND slot.business_id=b
   WHERE i.work_item_id=w AND i.source_version_id=l.effective_version_id AND l.platform=ANY(slot.platforms)
    AND l.id=(SELECT g.binding_id FROM growth_goals g WHERE g.stage_id=slot.stage_id AND g.platform=l.platform ORDER BY g.version DESC LIMIT 1)
    AND growth_position_valid(a,b,i.account_project_id,l.id))
  THEN PERFORM growth_refuse('GROWTH_POSITIONING_REQUIRED'); END IF;
 END IF;
 SELECT * INTO sl FROM growth_plan_slots WHERE id=(p->>'slotId')::uuid AND business_id=b FOR UPDATE;
 IF sl.id IS NULL THEN PERFORM growth_refuse('GROWTH_NOT_FOUND'); END IF;
 IF EXISTS(SELECT FROM growth_work_origins o WHERE o.work_item_id=w AND (o.slot_id IS DISTINCT FROM sl.id
  OR EXISTS(SELECT FROM growth_tries tr WHERE tr.target_slot_id=sl.id AND tr.state='accepted' AND NOT EXISTS(
   SELECT FROM growth_work_targets t WHERE t.work_item_id=w AND t.platform=tr.platform AND t.active))))
 THEN PERFORM growth_refuse('GROWTH_PLATFORM_MISMATCH'); END IF;
 IF sl.state='taken' AND sl.work_item_id=w THEN NULL;
 ELSE
  IF sl.state='taken' THEN PERFORM growth_refuse('GROWTH_SLOT_TAKEN'); END IF;
  IF sl.state<>'open' OR sl.revision IS DISTINCT FROM (p->>'expectedRevision')::int THEN PERFORM growth_refuse('GROWTH_VERSION_CONFLICT'); END IF;
  IF EXISTS(SELECT 1 FROM growth_plan_slots WHERE work_item_id=w) THEN PERFORM growth_refuse('GROWTH_WORK_PLANNED'); END IF;
  IF EXISTS(SELECT 1 FROM growth_tries WHERE target_slot_id=sl.id AND state='accepted')
   AND EXISTS(SELECT 1 FROM growth_tries WHERE target_work_item_id=w AND state='accepted') THEN PERFORM growth_refuse('GROWTH_TARGET_TAKEN'); END IF;
  -- The same rule as when advice is accepted: the reviewed work itself, or one already out there, cannot be the next step.
  IF EXISTS(SELECT 1 FROM growth_tries t JOIN growth_publications g ON g.work_item_id=w AND g.platform=t.platform AND g.state IN ('published','unknown')
    WHERE t.target_slot_id=sl.id AND t.state='accepted') THEN PERFORM growth_refuse('GROWTH_TARGET_PUBLISHED'); END IF;
  IF growth_plan_locked(a,w) THEN PERFORM growth_refuse('GROWTH_TARGET_PUBLISHED'); END IF;
  IF EXISTS(SELECT FROM opc_work_ui WHERE actor_id=a AND work_item_id=w AND reminder_on IS NOT NULL)
    THEN PERFORM growth_refuse('GROWTH_VERSION_CONFLICT'); END IF;
  UPDATE growth_plan_slots SET state='taken',work_item_id=w,revision=revision+1,updated_at=clock_timestamp() WHERE id=sl.id RETURNING * INTO sl;
  -- The change planned for this step goes with the work that takes it, and the other way round.
  UPDATE growth_tries SET target_work_item_id=w,target_slot_id=sl.id,revision=revision+1,updated_at=clock_timestamp()
   WHERE state='accepted' AND (target_slot_id=sl.id OR target_work_item_id=w);
 END IF;
 RETURN growth_done(a,p,'take_slot',jsonb_build_object('slotId',sl.id,'revision',sl.revision,'workItemId',w));
END $function$;

CREATE OR REPLACE FUNCTION public.growth_start_work(a uuid, p jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE done jsonb; managed boolean; b uuid:=(p->>'businessId')::uuid;
 sl growth_plan_slots; ac opc_accounts; draft uuid; src uuid; n bigint; plan jsonb; made jsonb;
 plat text:=p->>'platform'; title text:=btrim(p->>'title'); w uuid;
BEGIN
 IF p ?| ARRAY['forms','previewHash','reminderRevision','keepWork','targets','trial'] THEN
  -- Refuse a newer command on the old RPC rather than silently discarding its account choices.
  PERFORM growth_refuse('GROWTH_INPUT_INVALID');
 END IF;
 IF EXISTS(SELECT FROM opc_businesses WHERE id=b AND actor_id=a AND strategy_version=1) THEN
  PERFORM growth_position_lock(a,b);
  managed:=true;
 ELSE
  PERFORM publish_monitor_actor(a);
  PERFORM pg_advisory_xact_lock(hashtextextended(a::text,107));
  SELECT strategy_version IS NOT NULL INTO managed FROM opc_businesses WHERE id=b AND actor_id=a;
  IF managed THEN PERFORM growth_position_lock(a,b); END IF;
 END IF;
 done:=growth_begin(a,p,'start_work');
 IF managed AND done IS NULL THEN PERFORM report_membership_check(a); END IF;
 IF done IS NOT NULL THEN RETURN done; END IF;
 PERFORM pg_advisory_xact_lock(hashtextextended(a::text,107));
 SELECT * INTO sl FROM growth_plan_slots WHERE id=(p->>'slotId')::uuid AND business_id=b AND actor_id=a FOR UPDATE;
 IF sl.id IS NULL THEN PERFORM growth_refuse('GROWTH_NOT_FOUND'); END IF;
 IF sl.state<>'open' OR sl.revision IS DISTINCT FROM (p->>'expectedRevision')::int THEN PERFORM growth_refuse('GROWTH_VERSION_CONFLICT'); END IF;
 IF managed AND EXISTS(SELECT FROM growth_tries WHERE target_slot_id=sl.id AND state='accepted' AND platform<>plat)
 THEN PERFORM growth_refuse('GROWTH_PLATFORM_MISMATCH'); END IF;
 IF plat IS NULL OR plat<>ALL(sl.platforms) THEN PERFORM growth_refuse('GROWTH_PLATFORM_MISMATCH'); END IF;
 IF title IS NULL OR char_length(title) NOT BETWEEN 1 AND 160 THEN PERFORM growth_refuse('GROWTH_INPUT_INVALID'); END IF;
 SELECT o.current_source_version_id,d.draft_id INTO src,draft FROM opc_businesses o
  JOIN artifact_versions v ON v.id=o.current_source_version_id
  JOIN opc_drafts d ON d.project_id=v.project_id AND d.actor_id=a
  JOIN opc_draft_businesses db ON db.draft_id=d.draft_id AND db.business_id=o.id
  WHERE o.id=b AND o.actor_id=a AND o.erased_at IS NULL;
 IF draft IS NULL OR src IS DISTINCT FROM (SELECT g.positioning_version_id FROM growth_goals g
   WHERE g.stage_id=sl.stage_id AND g.platform=plat ORDER BY g.version DESC LIMIT 1) OR opc_source_allowed(a,src) IS NOT TRUE
  THEN PERFORM growth_refuse('GROWTH_POSITIONING_REQUIRED'); END IF;
 IF (SELECT count(*) FROM opc_accounts WHERE business_id=b AND actor_id=a AND platform=plat AND erased_at IS NULL)<>1
  THEN PERFORM growth_refuse('GROWTH_PLATFORM_MISMATCH'); END IF;
 SELECT * INTO ac FROM opc_accounts WHERE business_id=b AND actor_id=a AND platform=plat AND erased_at IS NULL
  FOR UPDATE;
 IF ac.project_id IS NULL THEN PERFORM growth_refuse('GROWTH_NOT_FOUND'); END IF;
 -- The brand goal is still tied to the brand's approved version. A platform can
 -- have its own newer final revision, but only on the same bound strategy.
 IF managed THEN
  IF NOT growth_position_valid(a,b,ac.project_id,(p->>'bindingId')::uuid) OR p->>'bindingId' IS DISTINCT FROM
    (SELECT g.binding_id::text FROM growth_goals g WHERE g.stage_id=sl.stage_id AND g.platform=plat ORDER BY g.version DESC LIMIT 1)
   THEN PERFORM growth_refuse('GROWTH_POSITIONING_REQUIRED'); END IF;
  SELECT d.draft_id INTO draft FROM artifact_versions v JOIN opc_drafts d ON d.project_id=v.project_id
   JOIN opc_draft_businesses m USING(draft_id) WHERE v.id=ac.source_version_id AND d.actor_id=a AND m.business_id=b;
  src:=ac.source_version_id;
 ELSIF p?'bindingId' THEN PERFORM growth_refuse('GROWTH_POSITIONING_REQUIRED');
 ELSIF ac.source_version_id IS DISTINCT FROM src THEN
  SELECT d.draft_id INTO draft FROM (SELECT * FROM opc_account_strategy_drafts WHERE ownership='revision') link
   JOIN opc_drafts d ON d.draft_id=link.draft_id AND d.actor_id=a
   JOIN artifact_versions v ON v.project_id=d.project_id AND v.id=ac.source_version_id
   JOIN opc_draft_businesses db ON db.draft_id=d.draft_id AND db.business_id=b
   WHERE link.account_project_id=ac.project_id AND link.actor_id=a AND link.current AND (link.root_source_version_id=src
    OR EXISTS(SELECT 1 FROM (SELECT * FROM opc_account_strategy_drafts WHERE ownership='revision') h JOIN opc_drafts hd ON hd.draft_id=h.draft_id AND hd.actor_id=a
     JOIN artifact_versions bv ON bv.project_id=hd.project_id AND bv.id=src WHERE h.account_project_id=ac.project_id AND h.actor_id=a));
  IF draft IS NULL OR opc_source_allowed(a,ac.source_version_id) IS NOT TRUE THEN PERFORM growth_refuse('GROWTH_POSITIONING_REQUIRED'); END IF;
  src:=ac.source_version_id;
 END IF;
 SELECT coalesce(max(version),0) INTO n FROM opc_plans WHERE draft_id=draft;
 plan:=opc_save_plan(a,draft,gen_random_uuid(),n,src,jsonb_build_array(jsonb_build_object(
   'id',sl.id,'title',title,'brief',coalesce(sl.direction,title),'day',sl.planned_on,
   'platform',plat,'account',ac.account_key,'contentType',
   CASE WHEN 'youtube'=ANY(sl.platforms) THEN 'video' ELSE 'image_text' END)));
 made:=opc_handoff_b1(a,draft,gen_random_uuid(),(plan->>'planId')::uuid,jsonb_build_array(jsonb_build_object(
   'platform',plat,'account',ac.account_key,'expectedRevision',ac.revision)));
 w:=(made#>>'{0,workItemId}')::uuid;
 IF w IS NULL OR (made#>>'{0,projectId}')::uuid IS DISTINCT FROM ac.project_id THEN PERFORM growth_refuse('GROWTH_NOT_FOUND'); END IF;
 -- Handoff re-saves the same positioning. Preserve the revision held by an
 -- in-progress account strategy under the account row lock.
 UPDATE opc_accounts SET revision=ac.revision WHERE project_id=ac.project_id AND source_version_id=src;
 IF NOT FOUND THEN PERFORM growth_refuse('GROWTH_POSITIONING_REQUIRED'); END IF;
 -- Use the topic the user actually confirmed on all pages, independent of later copy edits.
 UPDATE growth_plan_slots SET title=btrim(p->>'title') WHERE id=sl.id;
 PERFORM growth_take_slot(a,p||jsonb_build_object('requestId',gen_random_uuid(),'workItemId',w));
 RETURN growth_done(a,p,'start_work',jsonb_build_object('workItemId',w));
END $function$;

CREATE OR REPLACE FUNCTION public.growth_decide_review(a uuid, p jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE done jsonb; b uuid:=(p->>'businessId')::uuid; g growth_publications; sl growth_plan_slots; w uuid; l uuid;
 accepted boolean:=p->>'decision'='accepted'; said text; t growth_tries; target uuid:=(p#>>'{target,id}')::uuid;
 locked_work uuid; body_id uuid; copy_id uuid;
BEGIN
 -- Match manual saves, copy saves and publication: lock the target work before the actor.
 -- If an open slot gains a work in between, reject rather than use an unlocked snapshot.
 IF accepted AND p#>>'{target,kind}'='slot' THEN
  SELECT i.work_item_id INTO locked_work FROM growth_plan_slots s JOIN opc_items i ON i.work_item_id=s.work_item_id
   WHERE s.id=target AND s.actor_id=a AND s.business_id=b FOR NO KEY UPDATE OF i;
 END IF;
 IF accepted AND p#>>'{target,kind}'='work' THEN
  SELECT i.work_item_id INTO locked_work FROM opc_items i JOIN opc_accounts ac ON ac.project_id=i.account_project_id
   WHERE i.work_item_id=target AND ac.actor_id=a AND ac.business_id=b FOR NO KEY UPDATE OF i;
 END IF;
 IF accepted AND EXISTS(SELECT FROM opc_businesses WHERE actor_id=a AND id=b AND strategy_version=1) THEN
  PERFORM growth_position_lock(a,b);
 END IF;
 done:=growth_begin(a,p,'decide_review');
 IF done IS NOT NULL THEN RETURN done; END IF;
 IF accepted AND EXISTS(SELECT FROM opc_businesses WHERE actor_id=a AND id=b AND strategy_version=1) THEN
  PERFORM report_membership_check(a);
 END IF;
 IF accepted IS NULL OR accepted<>(target IS NOT NULL) OR (NOT accepted AND p->>'lessonId' IS NOT NULL)
  THEN PERFORM growth_refuse('GROWTH_INPUT_INVALID'); END IF;
 SELECT * INTO g FROM growth_publications WHERE id=(p->>'publicationId')::uuid AND business_id=b FOR UPDATE;
 -- Legacy first-loop simulations can still seed a rehearsal. New snapshots cannot seed evidence.
 IF g.id IS NULL OR g.simulation_batch IS NOT NULL OR EXISTS(
   SELECT FROM opc_work_ui WHERE actor_id=a AND work_item_id=g.work_item_id AND deleted) THEN PERFORM growth_refuse('GROWTH_NOT_FOUND'); END IF;
 IF g.state<>'published' THEN PERFORM growth_refuse('GROWTH_NOT_PUBLISHED'); END IF;
 -- The advice outlives the work, so it must not carry the work's title.
 IF EXISTS(SELECT 1 FROM (SELECT title FROM opc_item_edits WHERE work_item_id=g.work_item_id UNION SELECT work_title FROM artifact_projects
  WHERE id=g.work_item_id
   UNION SELECT title FROM growth_platform_versions WHERE work_item_id=g.work_item_id
   UNION SELECT title FROM opc_content_versions WHERE work_item_id=g.work_item_id
   UNION SELECT original_title FROM growth_work_origins WHERE work_item_id=g.work_item_id
   UNION SELECT title FROM growth_plan_slots WHERE work_item_id=g.work_item_id) x WHERE char_length(title)>=4 AND position(title IN p->>'change')>0) THEN
  PERFORM growth_refuse('GROWTH_TEXT_NAMES_WORK'); END IF;
 IF accepted THEN
  IF p#>>'{target,kind}'='slot' THEN
   SELECT * INTO sl FROM growth_plan_slots WHERE id=target AND business_id=b FOR UPDATE;
   IF sl.id IS NULL THEN PERFORM growth_refuse('GROWTH_NOT_FOUND'); END IF;
   IF sl.state NOT IN ('open','taken') OR sl.work_item_id IS DISTINCT FROM locked_work
    OR sl.revision IS DISTINCT FROM (p#>>'{target,expectedRevision}')::int THEN PERFORM growth_refuse('GROWTH_VERSION_CONFLICT'); END IF;
   IF NOT EXISTS(SELECT FROM growth_work_origins WHERE work_item_id=sl.work_item_id) AND g.platform<>ALL(sl.platforms) THEN PERFORM growth_refuse('GROWTH_PLATFORM_MISMATCH'); END IF;
   w:=sl.work_item_id;
   IF w IS NOT NULL THEN
    PERFORM growth_copy_access(a,b,w);
    SELECT id INTO body_id FROM opc_content_versions WHERE actor_id=a AND work_item_id=w
     AND kind=CASE WHEN opc_item_content_type(w)='video' THEN 'script' ELSE 'brief' END ORDER BY version DESC LIMIT 1;
    SELECT id INTO copy_id FROM opc_content_versions WHERE actor_id=a AND work_item_id=w AND kind='copy' ORDER BY version DESC LIMIT 1;
   END IF;
   -- Null is a snapshot of a missing version; omitting either field is not a snapshot.
   IF NOT EXISTS(SELECT FROM growth_work_origins WHERE work_item_id=w) AND (NOT ((p->'target') ?& ARRAY['contentVersionId','copyVersionId'])
    OR body_id IS DISTINCT FROM (p#>>'{target,contentVersionId}')::uuid
    OR copy_id IS DISTINCT FROM (p#>>'{target,copyVersionId}')::uuid) THEN PERFORM growth_refuse('GROWTH_VERSION_CONFLICT'); END IF;
  ELSE
   w:=growth_work(a,b,target);
   SELECT * INTO sl FROM growth_plan_slots WHERE work_item_id=w FOR UPDATE;
  END IF;
  IF w IS NOT NULL AND EXISTS(SELECT FROM opc_work_ui WHERE actor_id=a AND work_item_id=w AND (deleted OR archived))
   THEN PERFORM growth_refuse('GROWTH_NOT_FOUND'); END IF;
  IF EXISTS(SELECT FROM growth_work_origins o WHERE o.work_item_id=w) THEN
   IF locked_work IS DISTINCT FROM w THEN PERFORM growth_refuse('GROWTH_VERSION_CONFLICT'); END IF;
   PERFORM growth_review_target(a,b,w,g.platform,p#>'{target,proof}');
  END IF;
  IF w=g.work_item_id THEN PERFORM growth_refuse('GROWTH_INPUT_INVALID'); END IF;
  -- Advice can only be carried out by something that is not out yet.
  IF w IS NOT NULL AND NOT EXISTS(SELECT FROM growth_work_origins WHERE work_item_id=w) AND growth_target_locked(w,g.platform)
   THEN PERFORM growth_refuse('GROWTH_TARGET_PUBLISHED'); END IF;
  IF EXISTS(SELECT 1 FROM growth_tries WHERE state='accepted' AND (target_slot_id=sl.id OR target_work_item_id=w
    OR (publication_id=g.id AND variable=p->>'variable'))) THEN PERFORM growth_refuse('GROWTH_TARGET_TAKEN'); END IF;
  l:=(p->>'lessonId')::uuid;
  IF l IS NULL THEN
   INSERT INTO growth_lessons(id,actor_id,business_id,platform,statement,origin) VALUES(gen_random_uuid(),a,b,g.platform,p->>'change',
    'review') RETURNING id INTO l;
  ELSE
   SELECT statement INTO said FROM growth_lessons WHERE id=l AND business_id=b AND (platform IS NULL OR platform=g.platform);
   IF NOT FOUND THEN PERFORM growth_refuse('GROWTH_NOT_FOUND'); END IF;
   -- A lesson is only tested again by the very same change; anything else is another lesson.
   IF said IS DISTINCT FROM p->>'change' OR EXISTS(SELECT 1 FROM growth_tries WHERE lesson_id=l AND variable IS DISTINCT FROM p->>'variable') THEN
    PERFORM growth_refuse('GROWTH_LESSON_DIFFERS'); END IF;
  END IF;
 END IF;
 INSERT INTO growth_tries(actor_id,business_id,platform,publication_id,variable,change,metric,basis,state,target_slot_id,target_work_item_id,lesson_id)
 VALUES(a,b,g.platform,g.id,p->>'variable',p->>'change',p->>'metric',p->'basis',p->>'decision',sl.id,w,l) RETURNING * INTO t;
 RETURN growth_done(a,p,'decide_review',jsonb_build_object('tryId',t.id,'revision',t.revision,'lessonId',l,'targetSlotId',sl.id,'targetWorkItemId',w));
END $function$;

CREATE OR REPLACE FUNCTION public.growth_position_erasure(a uuid, projects uuid[], versions uuid[])
 RETURNS void
 LANGUAGE plpgsql
 SET search_path TO 'public', 'pg_temp'
AS $function$
BEGIN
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

CREATE OR REPLACE FUNCTION public.growth_business_tombstone()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
BEGIN
 PERFORM growth_plan_erase(OLD.actor_id,ARRAY[OLD.id]);
 UPDATE growth_requests SET deleted=true,business_id=NULL,command=NULL,input_hash=NULL,result=NULL,object_ids='{}',created_at=NULL
 WHERE actor_id=OLD.actor_id AND business_id=OLD.id AND durable;
 RETURN OLD;
END $function$;

CREATE OR REPLACE FUNCTION public.opc_work_ui_change(p_actor_id uuid, p_request_id uuid, p_work_item_id uuid, p_expected_revision bigint, p_action text, p_name text DEFAULT NULL::text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE saved opc_library_requests;payload jsonb;state opc_work_ui;result jsonb;item opc_items;ed opc_item_edits;s runtime_sessions;n bigint;
BEGIN
 IF p_action='rename' AND EXISTS(SELECT FROM growth_work_origins o WHERE o.actor_id=p_actor_id AND o.work_item_id=p_work_item_id)
  THEN RAISE EXCEPTION 'OPC_CONTENT_BINDING' USING ERRCODE='42501'; END IF;
 -- 0324 archived business guard
 IF true THEN PERFORM opc_assert_business_writable(p_actor_id,jsonb_build_object('workItemId',p_work_item_id)); END IF;

 PERFORM bill2_actor(p_actor_id);
 IF p_request_id IS NULL OR p_work_item_id IS NULL OR p_expected_revision IS NULL OR p_expected_revision<1 OR
    p_action NOT IN ('rename','pin','unpin','archive','restore','delete') OR
    (p_action='rename' AND char_length(trim(coalesce(p_name,''))) NOT BETWEEN 1 AND 160) OR
    (p_action<>'rename' AND p_name IS NOT NULL) THEN RAISE EXCEPTION 'OPC_LIBRARY_INVALID';END IF;
 PERFORM pg_advisory_xact_lock(hashtextextended(p_actor_id::text||p_request_id::text,116));
 payload:=jsonb_build_object('target','work_ui','workItemId',p_work_item_id,'expectedRevision',p_expected_revision,'action',p_action,'name',p_name);
 SELECT * INTO saved FROM opc_library_requests WHERE actor_id=p_actor_id AND request_id=p_request_id;
 IF FOUND THEN IF saved.payload<>payload THEN RAISE EXCEPTION 'OPC_REQUEST_CONFLICT';END IF;RETURN saved.result;END IF;
 SELECT i.* INTO item FROM opc_items i JOIN artifact_projects p ON p.id=i.work_item_id
  WHERE i.work_item_id=p_work_item_id AND p.actor_id=p_actor_id AND opc_source_allowed(p_actor_id,i.source_version_id) FOR NO KEY UPDATE OF i;
 IF NOT FOUND THEN RAISE EXCEPTION 'OPC_DENIED';END IF;
 -- A plan can depend on this work as a trial source without holding its item lock.
 IF p_action='delete' THEN PERFORM publish_monitor_actor(p_actor_id); END IF;
 SELECT * INTO state FROM opc_work_ui WHERE actor_id=p_actor_id AND work_item_id=p_work_item_id FOR UPDATE;
 IF FOUND THEN
  IF state.revision<>p_expected_revision THEN RAISE EXCEPTION 'OPC_VERSION_CONFLICT';END IF;
  IF state.deleted THEN RAISE EXCEPTION 'OPC_DENIED';END IF;
 ELSE
  IF p_expected_revision<>1 THEN RAISE EXCEPTION 'OPC_VERSION_CONFLICT';END IF;
  INSERT INTO opc_work_ui(actor_id,work_item_id) VALUES(p_actor_id,p_work_item_id) RETURNING * INTO state;
 END IF;
 IF p_action='delete' THEN
  PERFORM growth_plan_erase(p_actor_id,growth_plan_sources(p_actor_id,ARRAY[p_work_item_id],'{}'));
 END IF;
 UPDATE opc_work_ui SET
  reminder_on=CASE WHEN p_action='delete' THEN NULL ELSE reminder_on END,
  reminder_revision=reminder_revision+CASE WHEN p_action='delete' THEN 1 ELSE 0 END,
  display_name=CASE WHEN p_action='rename' THEN trim(p_name) ELSE display_name END,
  pinned=CASE WHEN p_action='pin' THEN true WHEN p_action IN ('unpin','archive','delete') THEN false ELSE pinned END,
  archived=CASE WHEN p_action='archive' THEN true WHEN p_action='restore' THEN false ELSE archived END,
  deleted=CASE WHEN p_action='delete' THEN true ELSE deleted END,
  revision=revision+1
 WHERE actor_id=p_actor_id AND work_item_id=p_work_item_id RETURNING * INTO state;
 IF p_action='rename' THEN
  SELECT * INTO ed FROM opc_item_edits WHERE work_item_id=p_work_item_id FOR UPDATE;
  IF FOUND THEN
   UPDATE opc_item_edits SET title=trim(p_name),revision=revision+1 WHERE work_item_id=p_work_item_id RETURNING * INTO ed;
  ELSE
   INSERT INTO opc_item_edits(work_item_id,revision,title,brief,day,content_type)
   VALUES(p_work_item_id,2,trim(p_name),item.brief,item.day,opc_item_content_type(p_work_item_id)) RETURNING * INTO ed;
  END IF;
  PERFORM 1 FROM profiles WHERE id=p_actor_id FOR KEY SHARE;
  UPDATE artifact_projects SET work_title=trim(p_name) WHERE id=p_work_item_id AND actor_id=p_actor_id;
  SELECT * INTO s FROM runtime_sessions WHERE actor_id=p_actor_id AND scope=jsonb_build_object('kind','work_item','projectId',item.account_project_id,'workItemId',item.work_item_id);
  SELECT coalesce(max(revision),0) INTO n FROM runtime_scope_material WHERE session_id=s.id;
  PERFORM runtime_material(p_actor_id,s.id,'save',p_request_id,n,jsonb_build_object('brief','内容类型：'||ed.content_type||E'\n标题：'||ed.title||E'\n简报：'||ed.brief,'material',coalesce(opc_profile(item.source_version_id)::text,''),'roundId',NULL));
 END IF;
 result:=jsonb_build_object('revision',state.revision,'displayName',state.display_name,'pinned',state.pinned,'archived',state.archived,'deleted',state.deleted);
 INSERT INTO opc_library_requests(actor_id,request_id,payload,result) VALUES(p_actor_id,p_request_id,payload,result);
 RETURN result;
END $function$;

CREATE OR REPLACE FUNCTION public.content_erasure_scope(a uuid, k text, target uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
-- R9 erasure preview

DECLARE sessions uuid[]:='{}'; executions uuid[]:='{}'; projects uuid[]:='{}'; versions uuid[]:='{}';
 content_ids uuid[]:='{}'; refs uuid[]:='{}'; turn_ids bigint[]:='{}';
 root_s runtime_sessions;root_p artifact_projects;root_c opc_content_versions;
 plan_deps uuid[]; deleted boolean:=false;more uuid[];n integer;preserved bigint;dependents jsonb;
BEGIN
 IF a IS NULL OR target IS NULL THEN RAISE EXCEPTION 'CONTENT_NOT_FOUND' USING ERRCODE='42501'; END IF;
 IF k='answer' THEN
  -- CORE-PATH-V2 V2-12 F: an answer was one old execution; none exists any more.
  RAISE EXCEPTION 'CONTENT_NOT_FOUND' USING ERRCODE='42501';
 ELSIF k='session' THEN
  SELECT * INTO root_s FROM runtime_sessions WHERE id=target AND actor_id=a;
  IF NOT FOUND THEN RAISE EXCEPTION 'CONTENT_NOT_FOUND' USING ERRCODE='42501'; END IF;
  sessions:=ARRAY[root_s.id];deleted:=root_s.content_deleted_at IS NOT NULL OR root_s.erased_at IS NOT NULL;
 ELSIF k='artifact' THEN
  SELECT * INTO root_p FROM artifact_projects WHERE id=target AND actor_id=a;
  IF NOT FOUND THEN RAISE EXCEPTION 'CONTENT_NOT_FOUND' USING ERRCODE='42501'; END IF;
  projects:=ARRAY[root_p.id];deleted:=root_p.content_deleted_at IS NOT NULL OR root_p.erased_at IS NOT NULL;
  -- Account-specific strategy drafts are private copies in separate projects.
  projects:=projects||ARRAY(SELECT d.project_id FROM opc_account_strategy_drafts b
   JOIN opc_drafts d ON d.draft_id=b.draft_id JOIN artifact_projects p ON p.id=d.project_id
   WHERE b.account_project_id=root_p.id AND b.actor_id=a AND d.actor_id=a AND p.actor_id=a
    AND (b.ownership='revision' OR (b.ownership='unresolved' AND EXISTS(
      SELECT FROM opc_accounts ac JOIN opc_businesses o ON o.id=ac.business_id AND o.actor_id=a
      JOIN opc_draft_businesses m ON m.draft_id=d.draft_id AND m.business_id=o.id
      JOIN artifact_versions v ON v.id=b.root_source_version_id AND v.project_id<>d.project_id
      JOIN opc_drafts origin ON origin.project_id=v.project_id AND origin.actor_id=a
      JOIN opc_draft_businesses om ON om.draft_id=origin.draft_id AND om.business_id=o.id
      WHERE ac.project_id=b.account_project_id AND ac.actor_id=a
       AND NOT EXISTS(SELECT FROM artifact_versions cv WHERE cv.project_id=d.project_id AND cv.id=o.current_source_version_id)
       AND EXISTS(SELECT FROM artifact_requests h WHERE h.project_id=d.project_id AND h.action='opc_account_inherit' AND h.erased_at IS NOT NULL)
       AND NOT EXISTS(SELECT FROM artifact_requests h WHERE h.project_id=d.project_id AND h.action='report_account' AND h.erased_at IS NULL AND h.response->>'destinationId' IS DISTINCT FROM b.account_project_id::text)
    ))));
  versions:=ARRAY(SELECT id FROM artifact_versions WHERE project_id=ANY(projects) ORDER BY id);
  sessions:=ARRAY(SELECT w.session_id FROM opc_topic_workspaces w WHERE w.actor_id=a AND w.source_version_id=ANY(versions));
  content_ids:=ARRAY(SELECT id FROM opc_content_versions WHERE actor_id=a AND work_item_id=ANY(projects) ORDER BY id);
 ELSIF k='content' THEN
  SELECT * INTO root_c FROM opc_content_versions WHERE id=target AND actor_id=a;
  IF NOT FOUND THEN RAISE EXCEPTION 'CONTENT_NOT_FOUND' USING ERRCODE='42501'; END IF;
  content_ids:=ARRAY(SELECT id FROM opc_content_versions WHERE actor_id=a AND work_item_id=root_c.work_item_id AND kind=root_c.kind);
  deleted:=NOT EXISTS(SELECT 1 FROM opc_content_versions WHERE id=ANY(content_ids) AND erased_at IS NULL);
 ELSE RAISE EXCEPTION 'CONTENT_TARGET_INVALID' USING ERRCODE='22023'; END IF;
 -- Include the exact sessions before discovering turns, raw responses and frozen materials.
 IF k='artifact' THEN
  -- Explicitly approved derivatives are tied to the selected account. Erase only their actual descendants.
  content_ids:=content_ids||ARRAY(
   WITH RECURSIVE linked(id) AS (
    SELECT c.id FROM opc_content_versions c JOIN growth_platform_versions v ON v.id=c.derived_platform_id
    JOIN growth_strategy_bindings l ON l.actor_id=a AND l.id=v.binding_id
    WHERE c.actor_id=a AND v.actor_id=a AND (v.account_project_id=ANY(projects) OR l.effective_version_id=ANY(versions)
     OR l.brand_version_id=ANY(versions) OR l.base_version_id=ANY(versions) OR l.root_version_id=ANY(versions))
    UNION SELECT c.id FROM opc_content_versions c WHERE c.actor_id=a AND c.shared_brand_id=ANY(versions)
    UNION
    SELECT c.id FROM opc_content_versions c JOIN linked ON linked.id=c.source_content_id
     WHERE c.actor_id=a AND c.shared_brand_id IS NOT NULL
   ) SELECT id FROM linked);
  sessions:=sessions||ARRAY(
   SELECT o.shared_session_id FROM growth_work_origins o JOIN growth_strategy_bindings l ON l.id=o.binding_id
   WHERE o.actor_id=a AND (o.work_item_id=ANY(projects) OR o.account_project_id=ANY(projects)
    OR o.brand_version_id=ANY(versions) OR o.working_brand_id=ANY(versions) OR l.effective_version_id=ANY(versions)
    OR EXISTS(SELECT FROM artifact_versions v JOIN opc_drafts d ON d.project_id=v.project_id
      WHERE v.id IN (o.brand_version_id,l.effective_version_id) AND d.actor_id=a AND d.session_id=ANY(sessions)))
   UNION
   SELECT t.target_session_id FROM growth_work_targets t JOIN growth_work_origins o USING(work_item_id)
   JOIN growth_strategy_bindings l ON l.id=t.binding_id JOIN growth_strategy_bindings m ON m.id=o.binding_id
   WHERE t.actor_id=a AND (o.work_item_id=ANY(projects) OR o.account_project_id=ANY(projects)
    OR t.account_project_id=ANY(projects) OR o.brand_version_id=ANY(versions) OR l.effective_version_id=ANY(versions)
    OR m.effective_version_id=ANY(versions) OR EXISTS(SELECT FROM artifact_versions v JOIN opc_drafts d ON d.project_id=v.project_id
      WHERE v.id IN (o.brand_version_id,l.effective_version_id,m.effective_version_id) AND d.actor_id=a AND d.session_id=ANY(sessions)))
  );
 END IF;
 -- The original producing execution predates the saved content UUID. Follow its
 -- persisted identity for the selected family only, not independent descendants.
 executions:=executions||ARRAY(SELECT execution_id FROM opc_content_versions
  WHERE actor_id=a AND id=ANY(content_ids) AND execution_id IS NOT NULL);
 -- Independent saved descendants stay intact, while their copied source contexts are invalidated.
 WITH RECURSIVE descendants(id) AS (
  SELECT id FROM opc_content_versions WHERE id=ANY(content_ids)
  UNION SELECT c.id FROM opc_content_versions c JOIN descendants d ON c.source_content_id=d.id WHERE c.actor_id=a
 ) SELECT coalesce(array_agg(id ORDER BY id),'{}') INTO refs FROM descendants;
 refs:=refs||executions||sessions||projects||versions||content_ids||
  ARRAY(SELECT id FROM artifact_evidence WHERE project_id=ANY(projects))||
  ARRAY(SELECT operation_id FROM artifact_evidence WHERE project_id=ANY(projects) AND operation_id IS NOT NULL)||
  ARRAY(SELECT draft_id FROM opc_drafts WHERE actor_id=a AND project_id=ANY(projects))||
  ARRAY(SELECT conversation_id FROM artifact_chats WHERE project_id=ANY(projects))||
  ARRAY(SELECT work_item_id FROM opc_items WHERE source_version_id=ANY(versions))||
  ARRAY(SELECT session_id FROM opc_topic_workspaces WHERE actor_id=a AND source_version_id=ANY(versions))||ARRAY(SELECT id FROM artifact_rounds WHERE project_id=ANY(projects));
 -- CORE-PATH-V2 V2-12 F: the executions are only the ids a saved version still names (rows of other tables keep them as plain values).
 -- CORE-PATH-V2 V2-10b C2: the turns of the same dependency, by what a turn can hold: the producing turn of a selected version, a turn
 -- given a script as material (any turn that read a claimed revision) or as source, every turn of a conversation in scope; then
 -- every later turn of those conversations, whose history held the reply.
 turn_ids:=ARRAY(SELECT t.id FROM turns t WHERE t.actor_id=a AND (t.session_id=ANY(sessions)
   OR t.id IN (SELECT c.turn_id FROM opc_content_versions c WHERE c.actor_id=a AND c.id=ANY(content_ids) AND c.turn_id IS NOT NULL)
   OR t.request_id IN (SELECT b.request_id FROM opc_video_material_bindings b WHERE b.actor_id=a AND b.source_script_id=ANY(refs))
   OR EXISTS(SELECT 1 FROM opc_video_material_bindings b WHERE b.actor_id=a AND b.session_id=t.session_id AND b.source_script_id=ANY(refs)
    AND b.material_revision::text=t.policy#>>'{workMaterial,revision}')
   OR t.policy#>>'{workSource,contentId}'=ANY(refs::text[])
   -- CONTENT-CONVERSATION-2 (0541): a topic-window turn given a script or storyboard among its sources.
   OR EXISTS(SELECT 1 FROM jsonb_array_elements(CASE WHEN jsonb_typeof(t.policy->'workSources')='array' THEN t.policy->'workSources' ELSE '[]'::jsonb END) e WHERE e->>'contentId'=ANY(refs::text[]))
   OR t.session_id IN (SELECT rs.id FROM runtime_sessions rs WHERE rs.actor_id=a AND content_erasure_references(rs.scope,refs)))
  ORDER BY t.id);
 -- A resumed turn's raw responses before the pause are on the turns it continues.
 -- BILL-ACTUAL PR-2b (0555): so is the text before the cut of a reply continued after a top-up (policy.continueOf, a reply of
 -- the same conversation): a version saved from any part of the chain holds the whole chain's text.
 WITH RECURSIVE chain(id,resume_of,continue_of,session_id) AS (SELECT t.id,t.resume_of,
    CASE WHEN jsonb_typeof(t.policy->'continueOf')='number' THEN (t.policy->>'continueOf')::bigint END,t.session_id
   FROM turns t WHERE t.actor_id=a AND t.id=ANY(turn_ids)
   UNION SELECT p.id,p.resume_of,CASE WHEN jsonb_typeof(p.policy->'continueOf')='number' THEN (p.policy->>'continueOf')::bigint END,p.session_id
   FROM chain c JOIN turns p ON p.actor_id=a AND (p.id=c.resume_of OR (p.id=c.continue_of AND p.session_id=c.session_id)))
 SELECT coalesce(array_agg(id ORDER BY id),'{}') INTO turn_ids FROM chain;
 turn_ids:=ARRAY(SELECT t.id FROM turns t WHERE t.actor_id=a AND EXISTS(SELECT 1 FROM turns src
   WHERE src.actor_id=a AND src.id=ANY(turn_ids) AND src.session_id=t.session_id AND src.id<=t.id) ORDER BY t.id);
 SELECT count(*) INTO preserved FROM opc_content_versions c0 WHERE c0.actor_id=a AND c0.erased_at IS NULL
  AND NOT c0.id=ANY(content_ids) AND (c0.execution_id=ANY(executions) OR c0.turn_id=ANY(turn_ids) OR c0.source_content_id=ANY(content_ids));
 preserved:=preserved+(SELECT count(*) FROM artifact_versions v WHERE NOT v.project_id=ANY(projects)
  AND EXISTS(SELECT 1 FROM artifact_projects p0 WHERE p0.id=v.project_id AND p0.actor_id=a)
  AND (EXISTS(SELECT 1 FROM artifact_work_references r WHERE r.project_id=v.project_id AND r.source_version_id=ANY(versions))
   OR EXISTS(SELECT 1 FROM opc_result_links l WHERE l.round_id=v.round_id AND l.execution_id=ANY(executions))
   -- CORE-PATH-V2 V2-7a2: the same for a report finalized from a turn of these conversations.
   OR EXISTS(SELECT 1 FROM opc_result_links l JOIN turns t ON t.actor_id=l.turn_actor_id AND t.id=l.turn_id
    WHERE l.round_id=v.round_id AND t.actor_id=a AND t.session_id=ANY(sessions))));
 SELECT coalesce(jsonb_agg(jsonb_build_object('kind',kind,'id',id) ORDER BY kind,id),'[]') INTO dependents FROM (
  SELECT 'account' kind,p.project_id id FROM opc_accounts p WHERE p.actor_id=a AND p.source_version_id=ANY(versions)
  UNION SELECT 'work_item',i.work_item_id FROM opc_items i JOIN artifact_projects p ON p.id=i.work_item_id
   WHERE p.actor_id=a AND i.source_version_id=ANY(versions)
  UNION SELECT 'work_item',i.work_item_id FROM opc_items i WHERE i.account_project_id=target AND k='artifact'
  UNION SELECT 'work_item',t.work_item_id FROM growth_work_targets t JOIN growth_strategy_bindings l ON l.id=t.binding_id
   WHERE t.actor_id=a AND (t.account_project_id=ANY(projects) OR l.effective_version_id=ANY(versions) OR l.brand_version_id=ANY(versions))
  UNION SELECT 'reference',d.project_id FROM opc_account_strategy_drafts l JOIN opc_drafts d USING(draft_id)
   WHERE k='artifact' AND l.actor_id=a AND d.actor_id=a AND l.account_project_id=target
   AND l.ownership='unresolved' AND NOT d.project_id=ANY(projects)
  UNION SELECT 'reference',r.project_id FROM artifact_work_references r JOIN artifact_projects p ON p.id=r.project_id
   WHERE p.actor_id=a AND r.source_version_id=ANY(versions)
  UNION SELECT 'content',c.id FROM opc_content_versions c WHERE c.actor_id=a AND NOT c.id=ANY(content_ids)
   AND (c.execution_id=ANY(executions) OR c.turn_id=ANY(turn_ids) OR c.id=ANY(refs))
 ) affected;
 -- Use the same field-level provenance for preview and erasure. Keep these details in the confirmation hash.
 IF k IN ('content','artifact') THEN
  WITH removed AS (
   SELECT t.id,t.work_item_id,t.platform FROM growth_work_targets t
   JOIN growth_work_origins o ON o.work_item_id=t.work_item_id
   JOIN growth_strategy_bindings l ON l.id IN (o.binding_id,t.binding_id)
   WHERE t.actor_id=a AND (t.account_project_id=ANY(projects) OR t.work_item_id=ANY(projects)
    OR o.account_project_id=ANY(projects) OR l.brand_version_id=ANY(versions) OR l.effective_version_id=ANY(versions)
    OR l.root_version_id=ANY(versions) OR l.base_version_id=ANY(versions))
  ), lost AS (
   SELECT id FROM growth_strategy_bindings WHERE actor_id=a AND
    (brand_version_id=ANY(versions) OR effective_version_id=ANY(versions)
      OR root_version_id=ANY(versions) OR base_version_id=ANY(versions))
  ), affected AS (
   SELECT v.id,jsonb_build_object('kind','platform_version','id',v.id,'workItemId',v.work_item_id,
    'platform',v.platform,'version',v.version,'published',EXISTS(
     SELECT FROM growth_target_snapshots snap JOIN growth_publications g ON g.id=snap.publication_id
      WHERE snap.platform_version_id=v.id AND g.state='published')) AS item
   FROM growth_platform_versions v WHERE v.actor_id=a AND v.erased_at IS NULL
    AND (v.target_id IN (SELECT id FROM removed) OR v.binding_id IN (SELECT id FROM lost) OR EXISTS(
     SELECT FROM jsonb_each_text(v.dependencies->'sources') d WHERE d.value::uuid=ANY(content_ids)))
   UNION ALL
   SELECT v.id,jsonb_build_object('kind',CASE WHEN carry.kept THEN 'retained_basis'
     WHEN v.dependencies->'priorBindings' ?| ARRAY(SELECT id::text FROM lost) THEN 'retained_revision' ELSE 'retained_rewrite' END,'id',v.id,'workItemId',v.work_item_id,
    'platform',v.platform,'version',v.version)
   FROM growth_platform_versions v
   CROSS JOIN LATERAL (SELECT EXISTS(
    SELECT FROM growth_platform_versions old WHERE old.actor_id=a AND old.target_id=v.target_id AND old.version<v.version
     AND old.binding_id IN (SELECT id FROM lost) AND old.erased_at IS NULL
     AND (old.body=v.body OR (old.description<>'' AND old.description=v.description)
       OR (old.title=v.title AND 'title'=ANY(old.manual)))) AS kept) carry
   WHERE v.actor_id=a AND v.erased_at IS NULL
    AND NOT EXISTS(SELECT FROM removed WHERE id=v.target_id) AND v.binding_id NOT IN (SELECT id FROM lost)
    AND (carry.kept OR v.dependencies->'priorBindings' ?| ARRAY(SELECT id::text FROM lost)
      OR EXISTS(SELECT FROM jsonb_array_elements_text(v.dependencies->'rewritten') d WHERE d::uuid=ANY(content_ids)))
    AND NOT EXISTS(SELECT FROM jsonb_each_text(v.dependencies->'sources') d WHERE d.value::uuid=ANY(content_ids))
   UNION ALL
   SELECT c.id,jsonb_build_object('kind','shared_version','id',c.id,'workItemId',c.work_item_id,
     'part',c.kind,'version',c.version)
   FROM opc_content_versions c WHERE k='artifact' AND c.actor_id=a AND c.erased_at IS NULL
    AND c.shared_brand_id IS NOT NULL AND c.id=ANY(content_ids)
   UNION ALL
   SELECT tr.id,jsonb_build_object('kind','trial','id',tr.id,'workItemId',tr.target_work_item_id,
    'platform',tr.platform,'revision',tr.revision) FROM growth_tries tr
    WHERE tr.actor_id=a AND tr.state='accepted' AND EXISTS(
     SELECT FROM removed t WHERE t.work_item_id=tr.target_work_item_id AND t.platform=tr.platform)
  ) SELECT dependents||coalesce(jsonb_agg(affected.item||CASE WHEN title.value IS NULL THEN '{}'::jsonb
     ELSE jsonb_build_object('workTitle',title.value) END ORDER BY affected.id),'[]'::jsonb)
    INTO dependents FROM affected LEFT JOIN LATERAL (
     SELECT nullif(btrim(coalesce(e.title,pr.work_title)),'') AS value
     FROM artifact_projects pr JOIN opc_items i ON i.work_item_id=pr.id
     LEFT JOIN opc_item_edits e ON e.work_item_id=pr.id
     WHERE pr.id=(affected.item->>'workItemId')::uuid AND pr.actor_id=a AND pr.erased_at IS NULL
      AND pr.content_deleted_at IS NULL AND i.erased_at IS NULL AND opc_source_allowed(a,i.source_version_id)
      AND NOT EXISTS(SELECT FROM opc_work_ui ui WHERE ui.actor_id=a AND ui.work_item_id=pr.id AND ui.deleted)
    ) title ON true;
 END IF;
 -- Canonical sets make the preview hash independent of query plans and physical row order.
 SELECT coalesce(array_agg(DISTINCT id ORDER BY id),'{}') INTO sessions FROM unnest(sessions) id WHERE id IS NOT NULL;
 SELECT coalesce(array_agg(DISTINCT id ORDER BY id),'{}') INTO executions FROM unnest(executions) id WHERE id IS NOT NULL;
 SELECT coalesce(array_agg(DISTINCT id ORDER BY id),'{}') INTO projects FROM unnest(projects) id WHERE id IS NOT NULL;
 SELECT coalesce(array_agg(DISTINCT id ORDER BY id),'{}') INTO versions FROM unnest(versions) id WHERE id IS NOT NULL;
 SELECT coalesce(array_agg(DISTINCT id ORDER BY id),'{}') INTO content_ids FROM unnest(content_ids) id WHERE id IS NOT NULL;
 SELECT coalesce(array_agg(DISTINCT id ORDER BY id),'{}') INTO refs FROM unnest(refs) id WHERE id IS NOT NULL;
 plan_deps:=growth_plan_sources(a,projects,versions||ARRAY(
   SELECT v.id FROM artifact_versions v JOIN opc_drafts d ON d.project_id=v.project_id WHERE d.actor_id=a AND d.session_id=ANY(sessions)));
 RETURN jsonb_build_object('planChanges',ARRAY(SELECT change_id FROM growth_plan_changes c WHERE actor_id=a
    AND (slots||works||trials||publications||accounts||c.versions) && plan_deps ORDER BY change_id),
'kind',k,'id',target,'alreadyDeleted',deleted,
  'sessions',to_jsonb(sessions),'executions',to_jsonb(executions),'turns',to_jsonb(turn_ids),'projects',to_jsonb(projects),
  'versions',to_jsonb(versions),'contents',to_jsonb(content_ids),'references',to_jsonb(refs),
  'affectedSources',dependents,'preservedSavedVersions',preserved,
  'dataEvents',coalesce((SELECT jsonb_agg(jsonb_build_array(request_id,item_key,created_at) ORDER BY request_id,item_key)
   FROM opc_data_events WHERE actor_id=a AND (execution_id=ANY(executions) OR project_id=ANY(projects)
    OR turn_id IN (SELECT t.id FROM turns t WHERE t.actor_id=a AND t.session_id=ANY(sessions))
    OR target_project_id=ANY(projects) OR source_version_id=ANY(versions))),'[]'::jsonb));
END $function$;

CREATE OR REPLACE FUNCTION public.account_erasure_scrub_content(p_profile_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
-- 0338 account results scrub

-- 0232 account name scrub

-- R9 account scrub

DECLARE
  now_at timestamptz := clock_timestamp(); counts jsonb := '{}'; n bigint;
BEGIN
  IF p_profile_id IS NULL OR NOT EXISTS (
    SELECT 1 FROM account_erasure_requests WHERE profile_id = p_profile_id) THEN
    RAISE EXCEPTION 'ACCOUNT_ERASURE_NOT_CLOSED' USING ERRCODE = '42501';
  END IF;
  IF NOT public.account_erasure_barrier() THEN
    RETURN jsonb_build_object('retry', true, 'reason', 'transactions_pending');
  END IF;
  -- confirm and scrub must use separate transactions. The service cannot backdate confirmed_at.
  -- Conservatively also retry a caller whose transaction predates a concurrent confirmation;
  -- this is not the barrier cutoff or proof of commit (the activity/prepared checks remain).
  IF EXISTS (SELECT 1 FROM account_erasure_requests WHERE profile_id = p_profile_id
    AND confirmed_at >= transaction_timestamp()) THEN
    RETURN jsonb_build_object('retry', true, 'reason', 'transactions_pending');
  END IF;

 PERFORM growth_plan_erase(p_profile_id,NULL);
 DELETE FROM growth_target_snapshots WHERE actor_id=p_profile_id;
  UPDATE growth_work_targets SET selected_id=NULL WHERE actor_id=p_profile_id AND selected_id IS NOT NULL;
  DELETE FROM growth_platform_versions WHERE actor_id=p_profile_id;
  DELETE FROM growth_work_origins WHERE actor_id=p_profile_id;
  DELETE FROM growth_account_profile_versions WHERE actor_id=p_profile_id;
  DELETE FROM growth_strategy_bindings WHERE actor_id=p_profile_id;
  CREATE TEMP TABLE IF NOT EXISTS erasure_scope(kind text, id uuid) ON COMMIT DROP;
  TRUNCATE TABLE pg_temp.erasure_scope;
  INSERT INTO pg_temp.erasure_scope SELECT 'project', id FROM artifact_projects WHERE actor_id = p_profile_id;
  INSERT INTO pg_temp.erasure_scope SELECT 'round', r.id FROM artifact_rounds r
    JOIN pg_temp.erasure_scope s ON s.kind = 'project' AND s.id = r.project_id;
  INSERT INTO pg_temp.erasure_scope SELECT 'draft', draft_id FROM opc_drafts WHERE actor_id = p_profile_id;
  INSERT INTO pg_temp.erasure_scope SELECT 'plan', p.id FROM opc_plans p
    JOIN pg_temp.erasure_scope s ON s.kind = 'draft' AND s.id = p.draft_id;
  INSERT INTO pg_temp.erasure_scope SELECT 'item', i.work_item_id FROM opc_items i
    JOIN pg_temp.erasure_scope s ON s.kind = 'plan' AND s.id = i.plan_id;

  -- artifact chat turns first: the generation guard compares a live instruction with its turn.
  UPDATE artifact_chat_turns t SET body = NULL, erased_at = now_at
  FROM artifact_chats c JOIN pg_temp.erasure_scope s ON s.kind = 'project' AND s.id = c.project_id
  WHERE t.conversation_id = c.conversation_id AND t.erased_at IS NULL;
  GET DIAGNOSTICS n = ROW_COUNT; counts := counts || jsonb_build_object('artifact_chat_turns', n);

  -- Result keeps only its money keys; provider_observations is financial evidence (PR-B2).
  UPDATE artifact_generations g SET input = NULL, erased_at = now_at,
    result = (SELECT jsonb_object_agg(e.key, e.value) FROM jsonb_each(
      CASE WHEN jsonb_typeof(g.result) = 'object' THEN g.result ELSE '{}'::jsonb END) e
      WHERE e.key IN ('credits', 'inputTokens', 'outputTokens', 'costUsd'))
  FROM pg_temp.erasure_scope s WHERE s.kind = 'project' AND s.id = g.project_id AND g.erased_at IS NULL
    AND g.state IN ('succeeded', 'refunded');
  GET DIAGNOSTICS n = ROW_COUNT; counts := counts || jsonb_build_object('artifact_generations', n);
  SELECT count(*) INTO n FROM artifact_generations g JOIN pg_temp.erasure_scope s ON s.kind = 'project' AND s.id = g.project_id
  WHERE g.erased_at IS NULL;
  counts := counts || jsonb_build_object('artifact_generations_skipped', n);

  UPDATE artifact_rounds r SET steps = NULL, erased_at = now_at
  FROM pg_temp.erasure_scope s WHERE s.kind = 'round' AND s.id = r.id AND r.erased_at IS NULL;
  GET DIAGNOSTICS n = ROW_COUNT; counts := counts || jsonb_build_object('artifact_rounds', n);
  UPDATE artifact_evidence e SET payload = NULL, content_hash = NULL, erased_at = now_at
  FROM pg_temp.erasure_scope s WHERE s.kind = 'project' AND s.id = e.project_id AND e.erased_at IS NULL;
  GET DIAGNOSTICS n = ROW_COUNT; counts := counts || jsonb_build_object('artifact_evidence', n);
  UPDATE artifact_confirmations c SET body = NULL, erased_at = now_at
  FROM pg_temp.erasure_scope s WHERE s.kind = 'round' AND s.id = c.round_id AND c.erased_at IS NULL;
  GET DIAGNOSTICS n = ROW_COUNT; counts := counts || jsonb_build_object('artifact_confirmations', n);
  UPDATE artifact_candidates c SET body = NULL, erased_at = now_at
  FROM pg_temp.erasure_scope s WHERE s.kind = 'round' AND s.id = c.round_id AND c.erased_at IS NULL;
  GET DIAGNOSTICS n = ROW_COUNT; counts := counts || jsonb_build_object('artifact_candidates', n);
  UPDATE artifact_versions v SET report = NULL, report_hash = NULL, erased_at = now_at
  FROM pg_temp.erasure_scope s WHERE s.kind = 'project' AND s.id = v.project_id AND v.erased_at IS NULL;
  GET DIAGNOSTICS n = ROW_COUNT; counts := counts || jsonb_build_object('artifact_versions', n);
  UPDATE artifact_requests q SET response = NULL, erased_at = now_at,
    payload = (SELECT jsonb_object_agg(e.key, e.value) FROM jsonb_each(
      CASE WHEN jsonb_typeof(q.payload) = 'object' THEN q.payload ELSE '{}'::jsonb END) e
      WHERE e.key IN ('sliceExecution', 'slicePhase'))
  FROM pg_temp.erasure_scope s WHERE s.kind = 'project' AND s.id = q.project_id AND q.erased_at IS NULL;
  GET DIAGNOSTICS n = ROW_COUNT; counts := counts || jsonb_build_object('artifact_requests', n);
  UPDATE artifact_work_references w SET creation_payload = NULL, source_hash = NULL, erased_at = now_at
  FROM pg_temp.erasure_scope s WHERE s.kind = 'project' AND s.id = w.project_id AND w.erased_at IS NULL;
  GET DIAGNOSTICS n = ROW_COUNT; counts := counts || jsonb_build_object('artifact_work_references', n);
  UPDATE agent_slice_links l SET source_hash = NULL, erased_at = now_at
  FROM pg_temp.erasure_scope s WHERE s.kind = 'round' AND s.id = l.round_id AND l.erased_at IS NULL;
  GET DIAGNOSTICS n = ROW_COUNT; counts := counts || jsonb_build_object('agent_slice_links', n);
  UPDATE agent_slice_executions x SET preference_refs = NULL, discussion_refs = NULL, input_hash = NULL, erased_at = now_at
  FROM pg_temp.erasure_scope s WHERE s.kind = 'project' AND s.id = x.project_id AND x.erased_at IS NULL;
  GET DIAGNOSTICS n = ROW_COUNT; counts := counts || jsonb_build_object('agent_slice_executions', n);
  UPDATE artifact_projects p SET work_title = NULL, erased_at = now_at,
    account = CASE WHEN p.account IS NULL THEN NULL ELSE 'erased:' || p.id END
  WHERE p.actor_id = p_profile_id AND p.erased_at IS NULL;
  GET DIAGNOSTICS n = ROW_COUNT; counts := counts || jsonb_build_object('artifact_projects', n);

  UPDATE research_operations o SET erased_at = now_at,
    result = (SELECT jsonb_object_agg(e.key, e.value) FROM jsonb_each(
      CASE WHEN jsonb_typeof(o.result) = 'object' THEN o.result ELSE '{}'::jsonb END) e WHERE e.key = 'cost')
  FROM research_plans p WHERE p.actor_id = p_profile_id AND o.plan_id = p.id AND o.erased_at IS NULL
    AND research_operation_settled(o);
  GET DIAGNOSTICS n = ROW_COUNT; counts := counts || jsonb_build_object('research_operations', n);
  SELECT count(*) INTO n FROM research_operations o JOIN research_plans p ON p.id = o.plan_id
  WHERE p.actor_id = p_profile_id AND o.erased_at IS NULL;
  counts := counts || jsonb_build_object('research_operations_skipped', n);
  UPDATE research_plans p SET operations = NULL, erased_at = now_at
  WHERE p.actor_id = p_profile_id AND p.erased_at IS NULL AND NOT EXISTS (
    SELECT 1 FROM research_operations o WHERE o.plan_id = p.id AND o.erased_at IS NULL);
  GET DIAGNOSTICS n = ROW_COUNT; counts := counts || jsonb_build_object('research_plans', n);

  UPDATE opc_turns t SET input_hash = NULL, erased_at = now_at
  FROM pg_temp.erasure_scope s WHERE s.kind = 'draft' AND s.id = t.draft_id AND t.erased_at IS NULL;
  GET DIAGNOSTICS n = ROW_COUNT; counts := counts || jsonb_build_object('opc_turns', n);
  UPDATE opc_plans p SET request = NULL, body = NULL, erased_at = now_at
  FROM pg_temp.erasure_scope s WHERE s.kind = 'draft' AND s.id = p.draft_id AND p.erased_at IS NULL;
  GET DIAGNOSTICS n = ROW_COUNT; counts := counts || jsonb_build_object('opc_plans', n);
  UPDATE opc_items i SET brief = NULL, erased_at = now_at
  FROM pg_temp.erasure_scope s WHERE s.kind = 'item' AND s.id = i.work_item_id AND i.erased_at IS NULL;
  GET DIAGNOSTICS n = ROW_COUNT; counts := counts || jsonb_build_object('opc_items', n);
  UPDATE opc_item_edits e SET title = NULL, brief = NULL, erased_at = now_at
  FROM pg_temp.erasure_scope s WHERE s.kind = 'item' AND s.id = e.work_item_id AND e.erased_at IS NULL;
  GET DIAGNOSTICS n = ROW_COUNT; counts := counts || jsonb_build_object('opc_item_edits', n);
  UPDATE opc_handoffs h SET payload = NULL, result = NULL, erased_at = now_at
  WHERE h.actor_id = p_profile_id AND h.erased_at IS NULL;
  GET DIAGNOSTICS n = ROW_COUNT; counts := counts || jsonb_build_object('opc_handoffs', n);
  UPDATE opc_topic_openings o SET input = NULL, erased_at = now_at
  FROM opc_topic_workspaces w WHERE w.actor_id = p_profile_id AND o.draft_id = w.draft_id AND o.erased_at IS NULL;
  GET DIAGNOSTICS n = ROW_COUNT; counts := counts || jsonb_build_object('opc_topic_openings', n);
  UPDATE opc_topic_workspaces w SET source_hash = NULL, erased_at = now_at
  WHERE w.actor_id = p_profile_id AND w.erased_at IS NULL;
  GET DIAGNOSTICS n = ROW_COUNT; counts := counts || jsonb_build_object('opc_topic_workspaces', n);
  UPDATE opc_topic_draft_versions v SET request = NULL, body = NULL, erased_at = now_at
  WHERE v.actor_id = p_profile_id AND v.erased_at IS NULL;
  GET DIAGNOSTICS n = ROW_COUNT; counts := counts || jsonb_build_object('opc_topic_draft_versions', n);
  UPDATE opc_library_requests r SET payload = NULL, result = NULL, erased_at = now_at
  WHERE r.actor_id = p_profile_id AND r.erased_at IS NULL;
  GET DIAGNOSTICS n = ROW_COUNT; counts := counts || jsonb_build_object('opc_library_requests', n);
  UPDATE opc_content_versions c SET body = NULL, title = NULL, erased_at = now_at
  WHERE c.actor_id = p_profile_id AND c.erased_at IS NULL;
  GET DIAGNOSTICS n = ROW_COUNT; counts := counts || jsonb_build_object('opc_content_versions', n);
  UPDATE opc_accounts a SET account_key = 'erased:' || a.project_id, erased_at = now_at
  WHERE a.actor_id = p_profile_id AND a.erased_at IS NULL;
  GET DIAGNOSTICS n = ROW_COUNT; counts := counts || jsonb_build_object('opc_accounts', n);
  UPDATE opc_businesses b SET name = NULL, erased_at = now_at
  WHERE b.actor_id = p_profile_id AND b.erased_at IS NULL;
  GET DIAGNOSTICS n = ROW_COUNT; counts := counts || jsonb_build_object('opc_businesses', n);

  -- Private settings with no inbound references are removed outright.
  DELETE FROM opc_work_ui WHERE actor_id = p_profile_id;
  GET DIAGNOSTICS n = ROW_COUNT; counts := counts || jsonb_build_object('opc_work_ui_deleted', n);
  DELETE FROM opc_account_ui WHERE actor_id = p_profile_id;
  GET DIAGNOSTICS n = ROW_COUNT; counts := counts || jsonb_build_object('opc_account_ui_deleted', n);
  DELETE FROM opc_publication_ui WHERE actor_id = p_profile_id;
  GET DIAGNOSTICS n = ROW_COUNT; counts := counts || jsonb_build_object('opc_publication_ui_deleted', n);
  -- 0271 legacy chat tables
  DELETE FROM artifact_accounts WHERE actor_id = p_profile_id;
  GET DIAGNOSTICS n = ROW_COUNT; counts := counts || jsonb_build_object('artifact_accounts_deleted', n);
  DELETE FROM opc_data_events WHERE actor_id=p_profile_id;
  GET DIAGNOSTICS n=ROW_COUNT;counts:=counts||jsonb_build_object('opc_data_events',n);
  DELETE FROM runtime_session_names WHERE actor_id=p_profile_id;
  GET DIAGNOSTICS n=ROW_COUNT;counts:=counts||jsonb_build_object('runtime_session_names_deleted',n);
  DELETE FROM fusion_call_outputs WHERE actor_id=p_profile_id;
  GET DIAGNOSTICS n=ROW_COUNT;counts := counts || jsonb_build_object('fusion_call_outputs', n);
  DELETE FROM fusion_reviews WHERE actor_id=p_profile_id;
  GET DIAGNOSTICS n=ROW_COUNT;
  counts := counts || jsonb_build_object('fusion_reviews', n);
  -- 0338 session results
  DELETE FROM runtime_session_results WHERE actor_id=p_profile_id;
  GET DIAGNOSTICS n=ROW_COUNT;counts:=counts||jsonb_build_object('runtime_session_results_deleted',n);
  -- 0320 shortfall
  DELETE FROM research_benchmark_shortfalls WHERE actor_id=p_profile_id;
  GET DIAGNOSTICS n=ROW_COUNT;counts:=counts||jsonb_build_object('research_benchmark_shortfalls_deleted',n);
  -- 0268 benchmarks
  DELETE FROM research_benchmarks WHERE actor_id=p_profile_id;
  GET DIAGNOSTICS n=ROW_COUNT;counts:=counts||jsonb_build_object('research_benchmarks_deleted',n);
  -- 0263 runtime research
  DELETE FROM research_selection_cards WHERE actor_id=p_profile_id;
  GET DIAGNOSTICS n=ROW_COUNT;counts:=counts||jsonb_build_object('research_selection_cards_deleted',n);
  DELETE FROM research_account_fetches WHERE actor_id=p_profile_id;
  GET DIAGNOSTICS n=ROW_COUNT;counts:=counts||jsonb_build_object('research_account_fetches_deleted',n);
  DELETE FROM research_refresh_grants WHERE actor_id=p_profile_id;
  GET DIAGNOSTICS n=ROW_COUNT;counts:=counts||jsonb_build_object('research_refresh_grants_deleted',n);
  DELETE FROM research_discoveries WHERE actor_id=p_profile_id;
  GET DIAGNOSTICS n=ROW_COUNT;counts:=counts||jsonb_build_object('research_discoveries_deleted',n);
  DELETE FROM fusion_compares WHERE actor_id=p_profile_id;
  GET DIAGNOSTICS n=ROW_COUNT;
  counts := counts || jsonb_build_object('fusion_compares', n);
  RETURN counts;
END $function$;

CREATE OR REPLACE FUNCTION public.account_erasure_body_remaining(p_profile_id uuid)
 RETURNS bigint
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
-- 0338 account results proof

-- 0232 account name proof

-- R9 account proof

DECLARE entry record; n bigint; total bigint:=(SELECT count(*) FROM growth_plan_changes WHERE actor_id=p_profile_id)
  +(SELECT count(*) FROM opc_work_ui WHERE actor_id=p_profile_id AND reminder_on IS NOT NULL)
  +(SELECT count(*) FROM growth_target_snapshots WHERE actor_id=p_profile_id)
  +(SELECT count(*) FROM growth_platform_versions WHERE actor_id=p_profile_id)
  +(SELECT count(*) FROM growth_work_origins WHERE actor_id=p_profile_id)+(SELECT count(*) FROM growth_account_profile_versions WHERE actor_id=p_profile_id)
  +(SELECT count(*) FROM growth_strategy_bindings WHERE actor_id=p_profile_id)
  +(SELECT count(*) FROM opc_data_events WHERE actor_id=p_profile_id)
  +(SELECT count(*) FROM fusion_call_outputs WHERE actor_id=p_profile_id)+(SELECT count(*) FROM fusion_reviews WHERE actor_id=p_profile_id)+(SELECT count(*) FROM fusion_compares WHERE actor_id=p_profile_id)
  +(SELECT count(*) FROM runtime_session_results WHERE actor_id=p_profile_id)
  +(SELECT count(*) FROM runtime_session_names WHERE actor_id=p_profile_id)
  -- CORE-PATH-V2 (account_erasure_scrub_turns): message text and provider response bodies still held.
  +(SELECT count(*) FROM session_messages m JOIN runtime_sessions s ON s.id=m.session_id
     WHERE s.actor_id=p_profile_id AND (m.content<>'' OR m.visible))
  +(SELECT count(*) FROM turn_call_raw r JOIN turn_calls c ON c.turn_id=r.turn_id AND c.seq=r.seq WHERE c.actor_id=p_profile_id);
BEGIN
 FOR entry IN SELECT * FROM (VALUES
  ('runtime_sessions','t.actor_id=$1'),
  ('artifact_projects','t.actor_id=$1'),
  ('opc_accounts','t.actor_id=$1'),
  ('opc_businesses','t.actor_id=$1'),
  ('opc_handoffs','t.actor_id=$1'),
  ('opc_content_versions','t.actor_id=$1'),
  ('opc_library_requests','t.actor_id=$1'),
  ('opc_topic_workspaces','t.actor_id=$1'),
  ('opc_topic_draft_versions','t.actor_id=$1'),
  ('research_plans','t.actor_id=$1'),
  ('conversations','t.user_id=$1'),
  -- 0271 legacy chat tables
  ('messages','EXISTS(SELECT 1 FROM conversations p WHERE p.id=t.conversation_id AND p.user_id=$1)'),
  ('conversation_context_snapshots','EXISTS(SELECT 1 FROM conversations p WHERE p.id=t.conversation_id AND p.user_id=$1)'),
  ('runtime_scope_material','EXISTS(SELECT 1 FROM runtime_sessions p WHERE p.id=t.session_id AND p.actor_id=$1)'),
  ('artifact_rounds','EXISTS(SELECT 1 FROM artifact_projects p WHERE p.id=t.project_id AND p.actor_id=$1)'),
  ('artifact_evidence','EXISTS(SELECT 1 FROM artifact_projects p WHERE p.id=t.project_id AND p.actor_id=$1)'),
  ('artifact_versions','EXISTS(SELECT 1 FROM artifact_projects p WHERE p.id=t.project_id AND p.actor_id=$1)'),
  ('artifact_requests','EXISTS(SELECT 1 FROM artifact_projects p WHERE p.id=t.project_id AND p.actor_id=$1)'),
  ('artifact_generations','EXISTS(SELECT 1 FROM artifact_projects p WHERE p.id=t.project_id AND p.actor_id=$1)'),
  ('artifact_work_references','EXISTS(SELECT 1 FROM artifact_projects p WHERE p.id=t.project_id AND p.actor_id=$1)'),
  ('agent_slice_executions','EXISTS(SELECT 1 FROM artifact_projects p WHERE p.id=t.project_id AND p.actor_id=$1)'),
  ('artifact_confirmations','EXISTS(SELECT 1 FROM artifact_rounds r JOIN artifact_projects p ON p.id=r.project_id WHERE r.id=t.round_id AND p.actor_id=$1)'),
  ('artifact_candidates','EXISTS(SELECT 1 FROM artifact_rounds r JOIN artifact_projects p ON p.id=r.project_id WHERE r.id=t.round_id AND p.actor_id=$1)'),
  ('agent_slice_links','EXISTS(SELECT 1 FROM artifact_rounds r JOIN artifact_projects p ON p.id=r.project_id WHERE r.id=t.round_id AND p.actor_id=$1)'),
  ('artifact_chat_turns','EXISTS(SELECT 1 FROM conversations p WHERE p.id=t.conversation_id AND p.user_id=$1)'),
  ('research_operations','EXISTS(SELECT 1 FROM research_plans p WHERE p.id=t.plan_id AND p.actor_id=$1)'),
  ('opc_plans','EXISTS(SELECT 1 FROM opc_drafts p WHERE p.draft_id=t.draft_id AND p.actor_id=$1)'),
  ('opc_turns','EXISTS(SELECT 1 FROM opc_drafts p WHERE p.draft_id=t.draft_id AND p.actor_id=$1)'),
  ('opc_topic_openings','EXISTS(SELECT 1 FROM opc_drafts p WHERE p.draft_id=t.draft_id AND p.actor_id=$1)'),
  ('opc_items','EXISTS(SELECT 1 FROM artifact_projects p WHERE p.id=t.work_item_id AND p.actor_id=$1)'),
  ('opc_item_edits','EXISTS(SELECT 1 FROM artifact_projects p WHERE p.id=t.work_item_id AND p.actor_id=$1)')
 ) AS v(tbl,predicate) LOOP
  EXECUTE format('SELECT count(*) FROM public.%I t WHERE (%s) AND t.erased_at IS NULL',entry.tbl,entry.predicate)
   INTO n USING p_profile_id;
  total:=total+n;
 END LOOP;
 RETURN total;
END $function$;

CREATE OR REPLACE FUNCTION public.publish_monitor_erasure_scrub(a uuid)
 RETURNS integer
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE n integer; total integer:=0; t text;
BEGIN
 PERFORM account_erasure_assert_closed(a);
 -- GROWTH-LOOP: goals, plans, lessons and what links them hold no money and no provider state, so they go at once instead of
 -- waiting for the brand row.
 UPDATE growth_work_targets SET selected_id=NULL WHERE actor_id=a AND selected_id IS NOT NULL;
 FOREACH t IN ARRAY ARRAY['growth_plan_changes','growth_target_snapshots','growth_platform_versions','growth_work_targets','growth_work_origins','growth_tries','growth_lessons','growth_publications','growth_plan_slots','growth_goals','growth_stages',
  'growth_requests','growth_erased_posts','growth_account_profile_versions','growth_strategy_bindings'] LOOP
  EXECUTE format('DELETE FROM public.%I WHERE actor_id=$1',t) USING a;
  GET DIAGNOSTICS n=ROW_COUNT;total:=total+n;
 END LOOP;
 -- Posts and snapshots go first through the prune loop; detach retained rows from the brand now. Deletion is a new
 -- cleanup episode (as in publish_monitor_disconnect): it must not inherit an exhausted takeover-disconnect retry count.
 UPDATE social_connections SET status='deleting',business_id=NULL,account_project_id=NULL,display_hint=NULL,
  profile_ref=NULL,consent_read=false,consent_auto_track=false,consent_publish=false,refresh_id=NULL,
  refresh_cursor=NULL,lease_owner=NULL,lease_expires_at=NULL,deletion_attempts=0,deletion_error=NULL,
  updated_at=clock_timestamp()
 WHERE actor_id=a AND provider_account_id IS NOT NULL AND status<>'deleting';
 GET DIAGNOSTICS n=ROW_COUNT;total:=total+n;
 UPDATE social_publish_jobs SET business_id=NULL,work_item_id=NULL,caption_preview=NULL,updated_at=clock_timestamp()
 WHERE actor_id=a AND state IN ('claimed','dispatching','scheduled','unknown')
  AND (business_id IS NOT NULL OR work_item_id IS NOT NULL OR caption_preview IS NOT NULL);
 GET DIAGNOSTICS n=ROW_COUNT;total:=total+n;
 UPDATE social_connect_requests SET business_id=NULL,target_account_project_id=NULL
 WHERE actor_id=a AND (state IN ('awaiting_callback','pending_confirm') OR cleaned_at IS NULL
   OR created_at>clock_timestamp()-interval '30 days')
  AND (business_id IS NOT NULL OR target_account_project_id IS NOT NULL);
 GET DIAGNOSTICS n=ROW_COUNT;total:=total+n;
 RETURN total;
END $function$;

CREATE OR REPLACE FUNCTION public.publish_monitor_erasure_remaining(a uuid)
 RETURNS bigint
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
 SELECT (SELECT count(*) FROM growth_plan_changes WHERE actor_id=a)
  +(SELECT count(*) FROM growth_target_snapshots WHERE actor_id=a)
  +(SELECT count(*) FROM growth_platform_versions WHERE actor_id=a)
  +(SELECT count(*) FROM growth_work_origins WHERE actor_id=a)
 +(SELECT count(*) FROM growth_work_targets WHERE actor_id=a)
 +(SELECT count(*) FROM growth_account_profile_versions WHERE actor_id=a)
 +(SELECT count(*) FROM growth_strategy_bindings WHERE actor_id=a)
 +(SELECT count(*) FROM social_monitor_settings WHERE actor_id=a)
 +(SELECT count(*) FROM social_review_runs WHERE actor_id=a)
 +(SELECT count(*) FROM social_metric_snapshots WHERE actor_id=a)
 +(SELECT count(*) FROM social_posts WHERE actor_id=a)
 +(SELECT count(*) FROM social_connections WHERE actor_id=a AND provider_account_id IS NULL)
 +(SELECT count(*) FROM social_connections WHERE actor_id=a AND provider_account_id IS NOT NULL
   AND (status<>'deleting' OR business_id IS NOT NULL))
 +(SELECT count(*) FROM social_publish_jobs WHERE actor_id=a
   AND (state NOT IN ('claimed','dispatching','scheduled','unknown') OR business_id IS NOT NULL OR caption_preview IS NOT NULL))
 +(SELECT count(*) FROM social_connect_requests WHERE actor_id=a
   AND (business_id IS NOT NULL OR target_account_project_id IS NOT NULL
    OR NOT (state IN ('awaiting_callback','pending_confirm') OR cleaned_at IS NULL
     OR created_at>clock_timestamp()-interval '30 days')))
 -- 0457: removed with their posts, review runs and brands (ON DELETE CASCADE); counted so erasure waits for them.
 +(SELECT count(*) FROM social_post_facts WHERE actor_id=a)
 +(SELECT count(*) FROM social_post_diagnostics WHERE actor_id=a)
 +(SELECT count(*) FROM social_review_experiments WHERE actor_id=a)
 +(SELECT count(*) FROM social_coach_profiles WHERE actor_id=a)
 -- GROWTH-LOOP: removed by publish_monitor_erasure_scrub.
 +(SELECT count(*) FROM growth_stages WHERE actor_id=a)+(SELECT count(*) FROM growth_goals WHERE actor_id=a)
 +(SELECT count(*) FROM growth_plan_slots WHERE actor_id=a)+(SELECT count(*) FROM growth_publications WHERE actor_id=a)
 +(SELECT count(*) FROM growth_tries WHERE actor_id=a)+(SELECT count(*) FROM growth_lessons WHERE actor_id=a)
 +(SELECT count(*) FROM growth_requests WHERE actor_id=a)+(SELECT count(*) FROM growth_erased_posts WHERE actor_id=a)
$function$;

DO $$ DECLARE fn regprocedure;
BEGIN
 FOR fn IN SELECT oid::regprocedure FROM pg_proc WHERE pronamespace='public'::regnamespace AND proname IN (
  'growth_plan_scope','growth_plan_sources','growth_plan_publications','growth_plan_zone','growth_plan_reminder','growth_plan_work_reason','growth_plan_review','growth_plan_erase','growth_plan_guard','growth_plan_locked','growth_plan_trials','growth_plan_snapshot',
  'growth_plan_weeks','growth_plan_goals','growth_plan_item','growth_plan_calendar','growth_plan_preview','growth_plan_apply_goals',
  'growth_plan_lock','growth_plan_write_slot','growth_plan_absorb','growth_plan_receipt','growth_plan_confirm') LOOP
  EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC,anon,authenticated,service_role',fn);
 END LOOP;
END $$;
CREATE OR REPLACE FUNCTION public.stage_history_detail(a uuid, b uuid, sid uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'pg_temp'
AS $function$
DECLARE s public.growth_stages:=public.stage_history_scope(a,b,sid);
BEGIN
 RETURN (WITH samples AS MATERIALIZED (
   SELECT * FROM public.stage_history_samples(s,statement_timestamp())
  ), posts AS (
   SELECT p.*,(p.posted_at AT TIME ZONE s.time_zone)::date AS day FROM samples p WHERE p.posted_at IS NOT NULL
  ), days AS (
   SELECT platform,metric,day,count(*) n,count(*)-count(reach) unread,sum(reach) value
   FROM posts GROUP BY platform,metric,day
  ), connections AS (
   SELECT c.id,c.platform,c.account_project_id,c.status,c.last_success_at,c.consent_read,
    CASE WHEN c.refresh_cursor IS NULL THEN (c.last_success_at AT TIME ZONE s.time_zone)::date-1 END read_through
   FROM public.social_connections c WHERE c.business_id=b AND c.actor_id=a AND c.role='own'
    AND c.status<>'deleting' AND c.platform IN ('instagram','tiktok','youtube','x')
  ), slots AS (
   SELECT * FROM public.growth_plan_slots WHERE actor_id=a AND business_id=b AND NOT undone_add
  ), publications AS (
   SELECT g.id,g.platform,g.work_item_id,g.post_id,g.state,g.simulated,g.revision,g.source,
    -- Unknown is not an actual. Bound it by the job's intended send time. If the
    -- job is gone there is no evidence to rule this stage out.
    g.state='unknown' AND NOT g.simulated AND g.post_id IS NULL AND (j.id IS NULL OR
     (coalesce(j.scheduled_at,j.dispatched_at,j.created_at) AT TIME ZONE s.time_zone)::date
       BETWEEN s.starts_on AND s.starts_on+27) unresolved,
    l.stage_id planned,coalesce(p.posted_at,g.published_at) published,
    CASE WHEN g.state='published' AND NOT g.simulated AND coalesce(p.posted_at,g.published_at)<=statement_timestamp()
     THEN (SELECT x.id FROM public.growth_stages x
      WHERE x.actor_id=a AND x.business_id=b AND (coalesce(p.posted_at,g.published_at) AT TIME ZONE x.time_zone)::date
       BETWEEN x.starts_on AND x.starts_on+27 ORDER BY x.number DESC LIMIT 1) END actual
   FROM public.growth_publications g LEFT JOIN slots l ON l.work_item_id=g.work_item_id
   LEFT JOIN public.social_publish_jobs j ON j.id=g.job_id AND j.actor_id=a AND j.business_id=b AND g.state='unknown'
   LEFT JOIN public.social_posts p ON p.id=g.post_id AND p.actor_id=a AND NOT p.work_erased
   WHERE g.actor_id=a AND g.business_id=b
  ), waiting AS (
   SELECT platform,CASE WHEN actual=sid THEN (published AT TIME ZONE s.time_zone)::date END AS day,count(*) n
   FROM publications WHERE unresolved OR (actual=sid AND post_id IS NULL)
   GROUP BY 1,2
  ), trials AS (
   SELECT t.*,src.simulated simulated_source,res.simulated simulated_result
   FROM public.growth_tries t LEFT JOIN publications src ON src.id=t.publication_id
   LEFT JOIN publications res ON res.id=t.result_publication_id
   WHERE t.actor_id=a AND t.business_id=b AND (src.planned=sid OR src.actual=sid OR EXISTS (
    SELECT FROM slots l WHERE l.stage_id=sid AND (l.id=t.target_slot_id OR l.work_item_id=t.target_work_item_id)))
  )
  SELECT jsonb_build_object('businessId',b,'asOf',statement_timestamp(),'stage',public.stage_history_header(s),
   'today',(statement_timestamp() AT TIME ZONE s.time_zone)::date,'daysFrom',s.starts_on,'dailyTasks',NULL,
   'goals',public.stage_history_goals(s),
   'slots',coalesce((SELECT jsonb_agg(jsonb_build_object('id',l.id,'revision',l.revision,'platforms',l.platforms,
    'plannedOn',l.planned_on,'direction',l.direction,'title',l.title,'state',l.state,'workItemId',l.work_item_id)
    ORDER BY l.planned_on,l.id) FROM slots l WHERE l.stage_id=sid),'[]'),
   'posts',coalesce((SELECT jsonb_agg(jsonb_build_object('id',post_id,'connectionId',connection_id,
    'accountProjectId',account_project_id,'platform',platform,'postedAt',posted_at,'metric',metric,'reach',reach,
    'likes',likes,'comments',comments,'shares',shares,'observedAt',observed_at,'hasSnapshot',has_snapshot)
    ORDER BY posted_at,post_id) FROM posts),'[]'),
   'days',coalesce((SELECT jsonb_agg(jsonb_build_object('platform',platform,'metric',metric,'on',day,'posts',n,
    'unread',unread,'value',value) ORDER BY day,platform) FROM days),'[]'),
   'connections',coalesce((SELECT jsonb_agg(jsonb_build_object('id',id,'platform',platform,'accountProjectId',account_project_id,
    'status',status,'consentRead',consent_read,'lastSuccessAt',last_success_at,'readThrough',read_through)
    ORDER BY platform,id) FROM connections),'[]'),
   'undated',coalesce((SELECT jsonb_agg(jsonb_build_object('platform',platform,'posts',n) ORDER BY platform)
    FROM (SELECT platform,count(*) n FROM samples WHERE posted_at IS NULL GROUP BY platform) u),'[]'),
   'waiting',coalesce((SELECT jsonb_agg(jsonb_build_object('platform',platform,'on',day,'publications',n)
    ORDER BY platform,day) FROM waiting),'[]'),
   'publications',coalesce((SELECT jsonb_agg(jsonb_build_object('id',id,'revision',revision,'platform',platform,
    'workItemId',work_item_id,'source',source,'state',state,'simulated',simulated,'postId',post_id,
    'publishedAt',published,'plannedStageId',planned,'actualStageId',actual)
    ORDER BY published,id) FROM publications WHERE planned=sid OR actual=sid OR unresolved),'[]'),
   'tries',coalesce((SELECT jsonb_agg(jsonb_build_object('id',t.id,'revision',t.revision,'platform',t.platform,
    'variable',t.variable,'change',t.change,'metric',t.metric,'state',t.state,'sourceDeleted',t.source_deleted,
    'publicationId',t.publication_id,'targetSlotId',t.target_slot_id,'targetWorkItemId',t.target_work_item_id,
    'lessonId',t.lesson_id,'outcome',t.outcome,'carriedOut',t.carried_out,'resultPublicationId',t.result_publication_id,
    'decidedAt',t.decided_at,'simulatedSource',t.simulated_source,'simulatedResult',t.simulated_result,
    'basis',CASE WHEN NOT t.source_deleted AND t.basis<>'{}' THEN jsonb_build_object('asOf',t.basis->'asOf',
     'comparedPosts',t.basis->'comparedPosts','watchedVideo',t.basis->'watchedVideo','facts',t.basis->'facts') END)
    ORDER BY t.decided_at,t.id) FROM trials t),'[]')));
END $function$;
COMMIT;
