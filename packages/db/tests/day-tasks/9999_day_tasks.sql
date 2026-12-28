-- Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved.
-- Pending F5b. Install only in the isolated suite, together with facts.sql and commands.sql.
-- No grants or old entry point changes. Stop commands first on rollback. Keep evidence and receipts.
CREATE TABLE IF NOT EXISTS public.growth_day_tasks (
 task_id uuid UNIQUE NOT NULL DEFAULT gen_random_uuid(),
 actor_id uuid NOT NULL, business_id uuid NOT NULL, local_day date NOT NULL, task_key text NOT NULL,
 zone text NOT NULL, day_start timestamptz NOT NULL, day_end timestamptz NOT NULL CHECK(day_end>day_start),
 stage_id uuid, slot_id uuid, work_id uuid, publication_id uuid,
 platforms text[] NOT NULL CHECK(cardinality(platforms) BETWEEN 1 AND 4
   AND platforms <@ ARRAY['instagram','youtube','x','tiktok']),
 node text NOT NULL CHECK(node IN ('start','final','schedule','publish','review')),
 source_id uuid NOT NULL, source_version bigint NOT NULL CHECK(source_version>0),
 refs uuid[] NOT NULL, simulated boolean NOT NULL,
 due_on date, remaining int NOT NULL CHECK(remaining>0),
 auto_level text NOT NULL CHECK(auto_level IN ('P0','P1','P2')),
 reason text NOT NULL CHECK(reason IN ('no_date','imminent','steps','soon','later')),
 manual_level text CHECK(manual_level IN ('P0','P1','P2')),
 revision bigint NOT NULL DEFAULT 1 CHECK(revision>0), included_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 status text NOT NULL CHECK(status IN ('open','failed','paused','unknown','time_pending','await_review','done','withdrawn','replaced')),
 event_id uuid, event_version bigint, occurred_at timestamptz,
 CHECK(CASE WHEN status='done' THEN event_id IS NOT NULL AND event_version IS NOT NULL AND event_version>0
  AND occurred_at IS NOT NULL AND occurred_at>=day_start AND occurred_at<day_end
  ELSE event_id IS NULL AND event_version IS NULL AND occurred_at IS NULL END),
 PRIMARY KEY(actor_id,business_id,local_day,task_key),
 FOREIGN KEY(actor_id,business_id) REFERENCES public.opc_businesses(actor_id,id) ON DELETE CASCADE,
 FOREIGN KEY(stage_id,business_id) REFERENCES public.growth_stages(id,business_id) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS growth_day_stage ON public.growth_day_tasks(actor_id,business_id,stage_id,local_day);
CREATE INDEX IF NOT EXISTS growth_day_source ON public.growth_day_tasks(source_id);
CREATE INDEX IF NOT EXISTS growth_day_refs ON public.growth_day_tasks USING gin(refs);
CREATE INDEX IF NOT EXISTS growth_day_previous ON public.growth_day_tasks(actor_id,business_id,task_key,local_day DESC);
ALTER TABLE public.growth_day_tasks ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.growth_day_tasks FROM PUBLIC,anon,authenticated,service_role;

CREATE OR REPLACE FUNCTION public.growth_day_priority(d integer,steps integer)
RETURNS TABLE(level text,why text) LANGUAGE sql IMMUTABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT CASE WHEN r IN ('imminent','steps') THEN 'P0' WHEN r='soon' THEN 'P1' ELSE 'P2' END,r
 FROM (SELECT CASE WHEN d IS NULL THEN 'no_date' WHEN d<=1 THEN 'imminent'
  WHEN steps>2::bigint*d THEN 'steps' WHEN d<=3 THEN 'soon' ELSE 'later' END r) x
$$;

CREATE OR REPLACE FUNCTION public.growth_day_scope(a uuid,b uuid,at_time timestamptz)
RETURNS TABLE(sid uuid,tz text,day date) LANGUAGE plpgsql STABLE SET search_path=pg_catalog,pg_temp AS $$
DECLARE cfg jsonb; last_day public.growth_day_tasks;
BEGIN
 BEGIN
  SELECT value::jsonb INTO cfg FROM public.system_settings WHERE key='workspace_v3';
  IF jsonb_typeof(cfg)='string' THEN cfg:=(cfg#>>'{}')::jsonb; END IF;
  IF cfg->'enabled' IS DISTINCT FROM 'true' OR cfg->'version' IS DISTINCT FROM '1'
    OR cfg-ARRAY['version','enabled','userIds']<>'{}' OR jsonb_typeof(cfg->'userIds') IS DISTINCT FROM 'array'
    OR jsonb_array_length(cfg->'userIds')>50 OR NOT EXISTS(SELECT FROM jsonb_array_elements_text(cfg->'userIds') u WHERE lower(u)=a::text)
    OR EXISTS(SELECT FROM jsonb_array_elements_text(cfg->'userIds') u WHERE u IS NULL OR lower(u)<>u::uuid::text)
   THEN PERFORM public.growth_refuse('GROWTH_OFF'); END IF;
 EXCEPTION WHEN data_exception THEN PERFORM public.growth_refuse('GROWTH_OFF'); END;
 IF NOT public.publish_monitor_actor_open(a) OR NOT EXISTS(
  SELECT FROM public.opc_businesses o WHERE o.id=b AND o.actor_id=a AND o.archived_at IS NULL AND o.erased_at IS NULL
   AND o.strategy_version=1 AND public.growth_position_source(a,b,o.current_source_version_id))
  THEN PERFORM public.growth_refuse('GROWTH_NOT_FOUND'); END IF;
 -- Same local-day choice as growth_summary. Explicitly keep UTC when no stage exists.
 SELECT x.id,x.time_zone INTO sid,tz FROM (
  SELECT g.*,(at_time AT TIME ZONE g.time_zone)::date t FROM public.growth_stages g WHERE g.actor_id=a AND g.business_id=b
 ) x ORDER BY CASE WHEN x.t BETWEEN x.starts_on AND x.starts_on+27 THEN 0 WHEN x.t<x.starts_on THEN 1 ELSE 2 END,
   CASE WHEN x.t<x.starts_on THEN x.number ELSE -x.number END LIMIT 1;
 tz:=coalesce(tz,'UTC'); day:=(at_time AT TIME ZONE tz)::date;
 -- A new stage may switch zones mid-day. Do not split an already opened day or reuse its date.
 SELECT * INTO last_day FROM public.growth_day_tasks t WHERE t.actor_id=a AND t.business_id=b
   AND t.day_start<=at_time ORDER BY t.local_day DESC LIMIT 1;
 IF FOUND THEN
  IF at_time<last_day.day_end THEN tz:=last_day.zone; day:=last_day.local_day;
  ELSIF day<=last_day.local_day THEN day:=last_day.local_day+1;
  END IF;
 END IF;
 RETURN NEXT;
END $$;

-- The schedule row's updated_at also changes on polling. Capture only the actual acceptance
-- transition, never backfill old jobs. No task writes, queries or additional locks on this path.
ALTER TABLE public.social_publish_jobs ADD COLUMN IF NOT EXISTS schedule_confirmed_at timestamptz;
CREATE OR REPLACE FUNCTION public.growth_day_schedule_stamp()
RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 IF NEW.business_id IS NULL OR NEW.work_item_id IS NULL OR NEW.state='released' THEN NEW.schedule_confirmed_at:=NULL;
 ELSIF OLD.state IN ('dispatching','unknown') AND NEW.state='scheduled'
   AND NEW.provider_post_id IS NOT NULL AND NEW.scheduled_at IS NOT NULL THEN
  NEW.schedule_confirmed_at:=coalesce(OLD.schedule_confirmed_at,clock_timestamp());
 END IF;
 RETURN NEW;
END $$;
CREATE OR REPLACE TRIGGER growth_day_stamp BEFORE UPDATE OF state,business_id,work_item_id ON public.social_publish_jobs
 FOR EACH ROW EXECUTE FUNCTION public.growth_day_schedule_stamp();

-- A take_slot retry can create another receipt, and a reminder edit rewrites updated_at.
-- Preserve the original transition on the slot, including takes after any number of edits.
ALTER TABLE public.growth_plan_slots ADD COLUMN IF NOT EXISTS taken_at timestamptz;
CREATE OR REPLACE FUNCTION public.growth_day_take_stamp()
RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 IF NEW.state<>'taken' OR NEW.work_item_id IS NULL THEN NEW.taken_at:=NULL;
 ELSIF OLD.state='open' AND OLD.work_item_id IS NULL THEN NEW.taken_at:=clock_timestamp();
 END IF;
 RETURN NEW;
END $$;
CREATE OR REPLACE TRIGGER growth_day_take BEFORE UPDATE OF state,work_item_id ON public.growth_plan_slots
 FOR EACH ROW EXECUTE FUNCTION public.growth_day_take_stamp();
