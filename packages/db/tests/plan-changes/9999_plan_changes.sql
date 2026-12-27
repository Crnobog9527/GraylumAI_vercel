/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
-- Pending F-4a after platform_position. Only the isolated suite installs this file.
-- No application grants. Keep writes closed until G-2 fencing, erasure and v2 reads are wired.
-- Additive and repeatable. On rollback stop confirmations first, retain receipts,
-- existing withdrawals and guarded legacy functions. Never replay an old save over this.
BEGIN;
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
 OR EXISTS(SELECT FROM growth_publications WHERE actor_id=a AND work_item_id=w AND state NOT IN ('failed','cancelled'))
 OR EXISTS(SELECT FROM social_publish_jobs WHERE actor_id=a AND work_item_id=w AND
    (state NOT IN ('failed','released') OR EXISTS(SELECT FROM jsonb_each(results) r
      WHERE coalesce(r.value->>'status','unknown') NOT IN ('failed','cancelled'))))
 OR EXISTS(SELECT FROM social_posts WHERE actor_id=a AND work_item_id=w AND NOT work_erased)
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
    to_jsonb(sl)-ARRAY['actor_id','business_id','stage_id','updated_at'] END),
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
   'jobs',(SELECT coalesce(jsonb_agg(jsonb_build_array(j.id,j.state) ORDER BY j.id),'[]') FROM social_publish_jobs j
     WHERE j.actor_id=a AND j.work_item_id=i.work_item_id),
   'publications',(SELECT coalesce(jsonb_agg(jsonb_build_array(g.id,g.state,g.revision) ORDER BY g.id),'[]') FROM growth_publications g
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
 WHERE l.actor_id=a AND l.business_id=b AND l.current AND growth_position_valid(a,b,l.account_project_id,l.id);
 -- Existing works keep the original draft version. Check ownership and a live
 -- account binding without requiring the work to adopt a later positioning.
 IF EXISTS(SELECT FROM jsonb_array_elements(works) x
    WHERE bindings->(x->>'platform')->'account' IS DISTINCT FROM x->'account')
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
CREATE OR REPLACE FUNCTION public.growth_plan_work_reason(a uuid,b uuid,w uuid)
RETURNS text LANGUAGE sql STABLE SET search_path=public,pg_temp AS $$
 SELECT coalesce((SELECT CASE WHEN growth_plan_locked(a,w) THEN 'protected'
    WHEN NOT EXISTS(SELECT FROM growth_strategy_bindings l WHERE l.account_project_id=ac.project_id
      AND l.platform=ac.platform AND l.current AND growth_position_valid(a,b,ac.project_id,l.id)) THEN 'reconfirm'
    ELSE 'reminder_only' END
   FROM opc_items i JOIN opc_accounts ac ON ac.project_id=i.account_project_id AND ac.actor_id=a AND ac.business_id=b
   JOIN artifact_projects ap ON ap.id=i.work_item_id AND ap.actor_id=a
   WHERE i.work_item_id=w AND i.erased_at IS NULL AND ac.erased_at IS NULL AND ap.erased_at IS NULL
     AND ap.content_deleted_at IS NULL AND opc_source_allowed(a,i.source_version_id)), 'unavailable')
$$;

CREATE OR REPLACE FUNCTION public.growth_plan_calendar(a uuid,b uuid,sid uuid)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE s growth_stages; days jsonb; slots jsonb; today date; goals jsonb; last_change uuid;
BEGIN
 SELECT st.* INTO s FROM growth_stages st JOIN opc_businesses o ON o.id=st.business_id
  WHERE st.id=sid AND st.actor_id=a AND o.actor_id=a AND o.id=b AND o.archived_at IS NULL AND o.erased_at IS NULL;
 IF NOT FOUND OR NOT publish_monitor_actor_open(a) THEN PERFORM growth_refuse('GROWTH_NOT_FOUND'); END IF;
 today:=(statement_timestamp() AT TIME ZONE s.time_zone)::date;
 SELECT coalesce(jsonb_agg(jsonb_build_object('platform',g.platform,'version',g.version,'weeks',g.weeks,
   'ready',EXISTS(SELECT FROM growth_strategy_bindings l WHERE l.id=g.binding_id AND l.platform=g.platform
     AND l.brand_version_id=g.positioning_version_id AND growth_position_valid(a,b,l.account_project_id,l.id))) ORDER BY g.platform),'[]')
 INTO goals FROM (SELECT DISTINCT ON(platform) * FROM growth_goals WHERE actor_id=a AND business_id=b AND stage_id=sid
   ORDER BY platform,version DESC) g;
 WITH scoped AS MATERIALIZED (
  SELECT l.*,CASE WHEN l.state='removed' THEN 'removed' WHEN l.state='skipped' THEN 'skipped'
     WHEN l.state='taken' THEN growth_plan_work_reason(a,b,l.work_item_id)
     WHEN EXISTS(SELECT FROM unnest(l.platforms) p WHERE NOT EXISTS(SELECT FROM jsonb_array_elements(goals) g
       WHERE g->>'platform'=p AND g->'ready'='true')) THEN 'reconfirm' END reason
  FROM growth_plan_slots l WHERE l.stage_id=sid AND l.actor_id=a AND l.business_id=b AND NOT l.undone_add
 )
 SELECT coalesce(jsonb_agg(jsonb_build_object('slotId',l.id,'title',l.title,'direction',l.direction,'platforms',l.platforms,
   'plannedOn',l.planned_on,'reminderEnabled',l.reminder_enabled,'state',l.state,'revision',l.revision,'workId',l.work_item_id,
   'effective',l.reminder_enabled AND l.state IN ('open','taken') AND coalesce(l.reason,'') NOT IN ('protected','unavailable'),
   'reason',l.reason) ORDER BY l.planned_on,l.id),'[]') INTO slots FROM scoped l;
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

CREATE OR REPLACE FUNCTION public.growth_plan_direct(a uuid,b uuid,w uuid)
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
  -- The taken item's immutable platforms do not create a new commitment.
  FOR plat IN SELECT DISTINCT v FROM (
    SELECT value FROM jsonb_each(targets) UNION ALL SELECT value FROM jsonb_each(ctx->'slots')
   ) y CROSS JOIN LATERAL jsonb_array_elements_text(y.value->'platforms') v
   WHERE y.value->>'state'<>'taken'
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

CREATE OR REPLACE FUNCTION public.growth_work_deleted()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE b uuid; r record; pubs uuid[];
BEGIN
 -- Before handoff the slot history has no work ID. Scrub it before unlinking the work.
 PERFORM growth_plan_erase(NEW.actor_id,ARRAY[NEW.id]||ARRAY(
   SELECT id FROM growth_plan_slots WHERE actor_id=NEW.actor_id AND work_item_id=NEW.id));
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
 UPDATE growth_plan_slots SET state='removed',work_item_id=NULL,title=NULL,revision=revision+1,updated_at=clock_timestamp() WHERE work_item_id=NEW.id;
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
 IF s.plan_revision IS DISTINCT FROM (p->>'expectedPlanRevision')::int THEN PERFORM growth_refuse('GROWTH_VERSION_CONFLICT'); END IF;
 IF (clock_timestamp() AT TIME ZONE s.time_zone)::date>=s.starts_on+28 THEN PERFORM growth_refuse('GROWTH_STAGE_ENDED'); END IF;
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

-- Called only from a future takeover after W and the slot were locked and the chosen date was confirmed.
CREATE OR REPLACE FUNCTION public.growth_plan_absorb(a uuid,b uuid,w uuid,sid uuid,expected bigint,keep_work boolean)
RETURNS void LANGUAGE plpgsql SET search_path=public,pg_temp AS $$
DECLARE u opc_work_ui; sl growth_plan_slots; st growth_stages;
BEGIN
 SELECT * INTO sl FROM growth_plan_slots WHERE id=sid AND actor_id=a AND business_id=b AND state='taken' AND work_item_id=w;
 IF NOT FOUND OR keep_work IS NULL THEN PERFORM growth_refuse('GROWTH_NOT_FOUND'); END IF;
 SELECT * INTO st FROM growth_stages WHERE id=sl.stage_id;
 SELECT * INTO u FROM opc_work_ui WHERE actor_id=a AND work_item_id=w FOR UPDATE;
 IF expected IS DISTINCT FROM coalesce(u.reminder_revision,1) OR u.deleted OR u.archived OR growth_plan_locked(a,w)
  THEN PERFORM growth_refuse('GROWTH_VERSION_CONFLICT'); END IF;
 IF keep_work THEN
  IF (u.reminder_on BETWEEN st.starts_on AND st.starts_on+27) IS NOT TRUE THEN PERFORM growth_refuse('GROWTH_INPUT_INVALID'); END IF;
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
 trials:=ARRAY(SELECT (v->>'id')::uuid FROM jsonb_array_elements(prev->'trials') v);
 publications:=ARRAY(SELECT DISTINCT (v->>'publication')::uuid FROM jsonb_array_elements(prev->'trials') v WHERE v->>'publication' IS NOT NULL);
 works:=ARRAY(SELECT (v->>'id')::uuid FROM jsonb_array_elements(prev->'works') v
  UNION SELECT (v->>'sourceWork')::uuid FROM jsonb_array_elements(prev->'trials') v WHERE v->>'sourceWork' IS NOT NULL
  UNION SELECT (v->>'work')::uuid FROM jsonb_array_elements(prev->'trials') v WHERE v->>'work' IS NOT NULL);
 accounts:=ARRAY(SELECT (value->>'account')::uuid FROM jsonb_each(prev->'bindings')
  UNION SELECT account_project_id FROM opc_items WHERE work_item_id=ANY(works));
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

DO $$ DECLARE fn regprocedure;
BEGIN
 FOR fn IN SELECT oid::regprocedure FROM pg_proc WHERE pronamespace='public'::regnamespace AND proname IN (
  'growth_plan_zone','growth_plan_direct','growth_plan_work_reason','growth_plan_review','growth_plan_erase','growth_plan_guard','growth_plan_locked','growth_plan_trials','growth_plan_snapshot',
  'growth_plan_weeks','growth_plan_goals','growth_plan_item','growth_plan_calendar','growth_plan_preview','growth_plan_apply_goals',
  'growth_plan_lock','growth_plan_write_slot','growth_plan_absorb','growth_plan_receipt','growth_plan_confirm') LOOP
  EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC,anon,authenticated,service_role',fn);
 END LOOP;
END $$;
COMMIT;
