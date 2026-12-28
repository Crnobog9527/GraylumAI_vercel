-- Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved.
-- Repeatable. No backfill or service grants. On rollback keep drafts and cleanup, disable callers.
BEGIN;
SET LOCAL lock_timeout='5s';
CREATE TABLE IF NOT EXISTS public.growth_schedule_drafts(
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
 actor_id uuid NOT NULL,business_id uuid NOT NULL,work_item_id uuid NOT NULL,
 account_project_id uuid NOT NULL,platform text NOT NULL,target_id uuid NOT NULL,
 batch int NOT NULL CHECK(batch>0),revision int NOT NULL CHECK(revision>0),
 state text NOT NULL CHECK(state IN ('active','discarded')),
 request_id uuid NOT NULL,updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 basis jsonb,overrides jsonb,local_day date,local_time time,zone text,offset_minutes int,instant timestamptz,
 UNIQUE(target_id,batch),
 FOREIGN KEY(actor_id,business_id,work_item_id,account_project_id,platform,target_id)
  REFERENCES public.growth_work_targets(actor_id,business_id,work_item_id,account_project_id,platform,id) ON DELETE CASCADE,
 CHECK(CASE WHEN state='discarded' THEN num_nonnulls(basis,overrides,local_day,local_time,zone,offset_minutes,instant)=0
  ELSE basis IS NOT NULL AND jsonb_typeof(basis)='object' AND overrides IS NOT NULL AND jsonb_typeof(overrides)='object'
   AND zone IS NOT NULL AND overrides-ARRAY['title','description']='{}' END),
 CHECK(num_nonnulls(local_time,offset_minutes,instant)=0 OR (num_nonnulls(local_day,local_time,offset_minutes,instant)=4
  AND offset_minutes BETWEEN -840 AND 840 AND instant=(local_day+local_time-make_interval(mins=>offset_minutes)) AT TIME ZONE 'UTC'))
);
CREATE INDEX IF NOT EXISTS growth_calendar_instant ON public.growth_schedule_drafts(actor_id,business_id,instant,target_id);
CREATE INDEX IF NOT EXISTS growth_calendar_account ON public.growth_schedule_drafts(actor_id,business_id,account_project_id,instant);
CREATE INDEX IF NOT EXISTS growth_calendar_work ON public.growth_schedule_drafts(actor_id,business_id,work_item_id);
ALTER TABLE public.growth_schedule_drafts ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.growth_schedule_drafts FROM PUBLIC,anon,authenticated,service_role;

-- Keep removal and erasure inside the upstream transaction, including cascade paths.
-- Only explicit overrides are stored. Inherited text is resolved on each authorized read.
CREATE OR REPLACE FUNCTION public.growth_schedule_erase()
 RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE ids uuid[]; owner_id uuid:=OLD.actor_id;
BEGIN
 IF TG_TABLE_NAME='growth_work_targets' THEN
  IF TG_OP='DELETE' THEN
   DELETE FROM growth_schedule_drafts WHERE target_id=OLD.id;
  ELSE
   UPDATE growth_schedule_drafts SET state='discarded',revision=revision+1,basis=NULL,overrides=NULL,
    local_day=NULL,local_time=NULL,zone=NULL,offset_minutes=NULL,instant=NULL,updated_at=clock_timestamp()
    WHERE target_id=OLD.id AND state='active';
  END IF;
  ids:=ARRAY[OLD.id];
 ELSIF TG_TABLE_NAME='opc_work_ui' THEN
  DELETE FROM growth_schedule_drafts WHERE actor_id=owner_id AND work_item_id=NEW.work_item_id;
  ids:=ARRAY[NEW.work_item_id];
 ELSE
  -- No document text, URLs or asset copies in the draft. Drop revoked references only.
  IF TG_TABLE_NAME='library_documents' THEN
   UPDATE growth_schedule_drafts SET basis=basis-'assets',revision=revision+1,updated_at=clock_timestamp()
    WHERE actor_id=owner_id AND basis->'assets' @> jsonb_build_array(jsonb_build_object('id',OLD.id));
  ELSIF TG_TABLE_NAME='growth_platform_versions' THEN
   -- A matching value still belongs to the erased version, even in a legacy draft.
   UPDATE growth_schedule_drafts SET basis='{}',revision=revision+1,updated_at=clock_timestamp(),
    overrides=overrides-array_remove(ARRAY[
      CASE WHEN btrim(overrides->>'title')=btrim(OLD.title) THEN 'title' END,
      CASE WHEN btrim(overrides->>'description')=btrim(OLD.description) THEN 'description' END],NULL)
    WHERE actor_id=owner_id AND basis->>'selectedId'=OLD.id::text;
  ELSE
   UPDATE growth_schedule_drafts SET basis='{}',revision=revision+1,updated_at=clock_timestamp()
    WHERE actor_id=owner_id AND (basis->>'selectedId'=OLD.id::text OR basis->>'sessionId'=OLD.id::text);
  END IF;
  ids:=ARRAY[OLD.id];
 END IF;
 UPDATE growth_requests SET deleted=true,business_id=NULL,command=NULL,input_hash=NULL,result=NULL,object_ids='{}',created_at=NULL
  WHERE actor_id=owner_id AND command='schedule_save' AND durable AND NOT deleted AND object_ids && ids;
 RETURN OLD;
END $$;
CREATE OR REPLACE TRIGGER growth_schedule_drop BEFORE DELETE ON public.growth_work_targets
 FOR EACH ROW EXECUTE FUNCTION public.growth_schedule_erase();
CREATE OR REPLACE TRIGGER growth_schedule_close AFTER UPDATE ON public.growth_work_targets
 FOR EACH ROW WHEN (OLD.active AND (NOT NEW.active OR OLD.account_project_id<>NEW.account_project_id))
 EXECUTE FUNCTION public.growth_schedule_erase();
CREATE OR REPLACE TRIGGER growth_schedule_work AFTER UPDATE OF deleted ON public.opc_work_ui
 FOR EACH ROW WHEN (NEW.deleted AND NOT OLD.deleted) EXECUTE FUNCTION public.growth_schedule_erase();
CREATE OR REPLACE TRIGGER growth_schedule_media AFTER UPDATE OF deleted_at ON public.library_documents
 FOR EACH ROW WHEN (OLD.deleted_at IS NULL AND NEW.deleted_at IS NOT NULL) EXECUTE FUNCTION public.growth_schedule_erase();
CREATE OR REPLACE TRIGGER growth_schedule_copy AFTER UPDATE OF erased_at ON public.growth_platform_versions
 FOR EACH ROW WHEN (OLD.erased_at IS NULL AND NEW.erased_at IS NOT NULL) EXECUTE FUNCTION public.growth_schedule_erase();
CREATE OR REPLACE TRIGGER growth_schedule_session AFTER UPDATE OF content_deleted_at,erased_at ON public.runtime_sessions
 FOR EACH ROW WHEN (OLD.content_deleted_at IS NULL AND OLD.erased_at IS NULL AND
  (NEW.content_deleted_at IS NOT NULL OR NEW.erased_at IS NOT NULL) AND OLD.scope->>'audience'='target')
 EXECUTE FUNCTION public.growth_schedule_erase();

CREATE OR REPLACE FUNCTION public.growth_schedule_zone(a uuid,b uuid)
 RETURNS text LANGUAGE plpgsql SET search_path=public,pg_temp AS $$
DECLARE zone_name text;
BEGIN
 IF NOT publish_monitor_actor_open(a) OR NOT EXISTS(SELECT FROM opc_businesses WHERE id=b AND actor_id=a
  AND archived_at IS NULL AND erased_at IS NULL AND strategy_version=1)
 THEN PERFORM growth_refuse('GROWTH_NOT_FOUND'); END IF;
 SELECT x.time_zone INTO zone_name FROM (SELECT g.*,(clock_timestamp() AT TIME ZONE g.time_zone)::date AS today
  FROM growth_stages g WHERE g.actor_id=a AND g.business_id=b) x
 ORDER BY CASE WHEN today BETWEEN starts_on AND starts_on+27 THEN 0 WHEN today<starts_on THEN 1 ELSE 2 END,
  CASE WHEN today<starts_on THEN number ELSE -number END LIMIT 1;
 RETURN coalesce(zone_name,'UTC');
END $$;

CREATE OR REPLACE FUNCTION public.growth_schedule_conflicts(t growth_work_targets,at_time timestamptz)
 RETURNS text[] LANGUAGE sql STABLE SET search_path=public,pg_temp AS $$
 SELECT ARRAY(
  SELECT 'draft' WHERE EXISTS(SELECT FROM growth_schedule_drafts d JOIN growth_work_targets other
   ON other.id=d.target_id AND other.active AND other.batch>=d.batch
   WHERE d.actor_id=t.actor_id AND d.business_id=t.business_id AND d.account_project_id=t.account_project_id
    AND d.instant=at_time AND d.target_id<>t.id AND d.state='active'
    AND NOT EXISTS(SELECT FROM growth_target_snapshots x WHERE x.target_id=d.target_id AND x.batch>=d.batch))
  UNION SELECT 'snapshot' WHERE EXISTS(SELECT FROM growth_target_snapshots s JOIN growth_publications g ON g.id=s.publication_id
   WHERE s.actor_id=t.actor_id AND s.business_id=t.business_id AND s.account_project_id=t.account_project_id
    AND s.scheduled_at=at_time AND g.state NOT IN ('failed','cancelled'))
  UNION SELECT CASE WHEN c.account_project_id IS NULL THEN 'unknown' ELSE 'job' END
   FROM social_publish_jobs j LEFT JOIN LATERAL jsonb_array_elements(j.targets) e ON true
   LEFT JOIN social_connections c ON c.id::text=e->>'connectionId' AND c.actor_id=t.actor_id AND c.business_id=t.business_id
    AND c.role='own' AND c.platform=t.platform
   WHERE j.business_id=t.business_id AND j.actor_id=t.actor_id AND j.state NOT IN ('released','failed')
    AND coalesce(j.scheduled_at,j.dispatched_at,j.created_at)=at_time
    AND (e->>'platform'=t.platform OR e->>'platform' IS NULL)
    AND coalesce(j.results->(e->>'connectionId')->>'status','pending')<>'failed'
    AND (c.account_project_id IS NULL OR c.account_project_id=t.account_project_id)
  ORDER BY 1)
$$;

-- A full local time always includes the chosen UTC offset. Round trip rejects gaps and invented offsets.
CREATE OR REPLACE FUNCTION public.growth_schedule_instant(z text,s jsonb)
 RETURNS timestamptz LANGUAGE plpgsql STABLE SET search_path=public,pg_temp AS $$
DECLARE day_value date; wall timestamp; mins int; result_time timestamptz;
BEGIN
 IF jsonb_typeof(s) IS DISTINCT FROM 'object' OR s-ARRAY['day','time','offset']<>'{}' OR NOT s?&ARRAY['day','time','offset']
  OR (s->>'day' IS NOT NULL AND s->>'day'!~'^[0-9]{4}-[0-9]{2}-[0-9]{2}$')
 THEN PERFORM growth_refuse('GROWTH_INPUT_INVALID'); END IF;
 day_value:=(s->>'day')::date;
 IF s->>'time' IS NULL AND s->>'offset' IS NULL THEN RETURN NULL; END IF;
 IF day_value IS NULL OR coalesce(s->>'time','')!~'^([01][0-9]|2[0-3]):[0-5][0-9]$'
  OR jsonb_typeof(s->'offset')<>'number' OR s->>'offset'!~'^-?[0-9]{1,3}$'
 THEN PERFORM growth_refuse('GROWTH_INPUT_INVALID'); END IF;
 wall:=day_value+(s->>'time')::time;
 mins:=(s->>'offset')::int;
 result_time:=(wall-make_interval(mins=>mins)) AT TIME ZONE 'UTC';
 IF mins NOT BETWEEN -840 AND 840 OR result_time AT TIME ZONE z<>wall THEN PERFORM growth_refuse('GROWTH_INPUT_INVALID'); END IF;
 RETURN result_time;
EXCEPTION WHEN data_exception THEN PERFORM growth_refuse('GROWTH_INPUT_INVALID');
END $$;

-- The same projection is used for the editor, read-only preview and final locked validation.
CREATE OR REPLACE FUNCTION public.growth_schedule_row(t growth_work_targets,z text,change jsonb)
 RETURNS jsonb LANGUAGE plpgsql SET search_path=public,pg_temp AS $$
DECLARE d growth_schedule_drafts; v growth_platform_versions; prior growth_platform_versions; o growth_work_origins;
 a uuid:=t.actor_id; b uuid:=t.business_id; w uuid:=t.work_item_id; stamp jsonb; safe_text boolean;
 valid_position boolean; locked boolean; stale boolean; problems text[]:='{}'; proposed jsonb; fields jsonb;
 at_time timestamptz; token text; discard boolean:=change->>'action'='discard'; media_ok boolean; brand uuid;
BEGIN
 SELECT * INTO STRICT o FROM growth_work_origins WHERE work_item_id=w;
 -- An unconsumed draft keeps its original batch until explicit adoption. A removed
 -- target, a discarded draft or a snapshot ends the chain. New batches start at 0.
 SELECT * INTO d FROM growth_schedule_drafts draft WHERE draft.target_id=t.id AND draft.batch<=t.batch
  AND NOT EXISTS(SELECT FROM growth_target_snapshots s WHERE s.target_id=t.id AND s.batch>=draft.batch)
  ORDER BY draft.batch DESC LIMIT 1;
 IF d.batch<t.batch THEN d.revision:=0; END IF;
 SELECT * INTO v FROM growth_platform_versions WHERE target_id=t.id AND id=t.selected_id AND erased_at IS NULL;
 -- The binding in use decides. growth_position_valid already ties it to the current brand version.
 valid_position:=growth_position_valid(a,b,t.account_project_id,t.binding_id);
 SELECT brand_version_id INTO brand FROM growth_strategy_bindings WHERE id=t.binding_id;
 safe_text:=v.id IS NOT NULL AND growth_platform_text_allowed(a,v.id) IS TRUE
  AND v.form=t.form AND v.binding_id=t.binding_id AND v.brand_version_id=brand;
 media_ok:=safe_text AND growth_media_allowed(t,v.assets) IS TRUE;
 locked:=growth_target_locked(w,t.platform) OR EXISTS(SELECT FROM growth_target_snapshots WHERE target_id=t.id AND batch=t.batch);
 stamp:=jsonb_build_object('manifestRevision',o.revision,'revision',t.revision,'bindingId',t.binding_id,'form',t.form,
  'sessionId',t.target_session_id,'brandId',brand,'selectedId',t.selected_id,'version',v.version,
  'sources',CASE WHEN safe_text THEN v.dependencies->'sources' END,'rootId',CASE WHEN safe_text THEN v.root_id END,
  'assets',CASE WHEN media_ok THEN v.assets END,'mediaOk',media_ok,'readable',safe_text);
 stale:=d.state='active' AND (d.batch<>t.batch OR d.basis<>stamp OR d.zone<>z OR
  (d.instant IS NOT NULL AND d.instant AT TIME ZONE d.zone<>d.local_day+d.local_time));
 token:=encode(sha256(convert_to(jsonb_build_array(stamp,t.id,t.batch,valid_position,locked,z)::text,'utf8')),'hex');
 IF d.state='active' AND d.basis->>'selectedId' IS NOT NULL THEN
  SELECT * INTO prior FROM growth_platform_versions WHERE id=(d.basis->>'selectedId')::uuid AND target_id=t.id
   AND growth_platform_text_allowed(a,id) IS TRUE;
 END IF;
 IF change IS NOT NULL THEN
  IF jsonb_typeof(change)<>'object' OR change-ARRAY['targetId','token','revision','action','schedule','overrides','adopt']<>'{}'
   OR NOT change?&ARRAY['targetId','token','revision','action','schedule','overrides','adopt']
   OR jsonb_typeof(change->'adopt')<>'boolean' OR coalesce(change->>'action','') NOT IN ('save','discard')
   OR jsonb_typeof(change->'revision')<>'number' OR change->>'revision'!~'^[0-9]{1,10}$'
  THEN PERFORM growth_refuse('GROWTH_INPUT_INVALID'); END IF;
  IF change->>'token' IS DISTINCT FROM token OR change->>'revision'<>coalesce(d.revision,0)::text
   OR (discard AND d.state IS DISTINCT FROM 'active') OR (stale AND NOT discard AND change->'adopt'<>'true')
  THEN PERFORM growth_refuse('GROWTH_VERSION_CONFLICT'); END IF;
  IF locked THEN PERFORM growth_refuse('GROWTH_TARGET_PUBLISHED'); END IF;
  IF NOT valid_position THEN PERFORM growth_refuse('GROWTH_POSITIONING_REQUIRED'); END IF;
  fields:=change->'overrides';
  IF jsonb_typeof(fields)<>'object' OR fields-ARRAY['title','description']<>'{}'
   OR EXISTS(SELECT FROM jsonb_each(fields) WHERE jsonb_typeof(value) NOT IN ('string','null')
    OR length(value#>>'{}')>CASE key WHEN 'title' THEN 160 ELSE 5000 END OR (value#>>'{}')~'^[[:space:]]*$')
   OR (discard AND (fields<>'{}' OR change->'schedule'<>'null'))
  THEN PERFORM growth_refuse('GROWTH_INPUT_INVALID'); END IF;
  IF NOT discard THEN
   -- Normalize in the common preview/save projection. JSON null is an explicit clear.
   IF safe_text AND btrim(fields->>'title')=btrim(v.title) THEN fields:=fields-'title'; END IF;
   IF safe_text AND btrim(fields->>'description')=btrim(v.description) THEN fields:=fields-'description'; END IF;
   at_time:=growth_schedule_instant(z,change->'schedule');
   proposed:=change->'schedule';
  END IF;
 ELSE
  proposed:=jsonb_build_object('day',d.local_day,'time',to_char(d.local_time,'HH24:MI'),'offset',d.offset_minutes);
  at_time:=d.instant;
  fields:=coalesce(d.overrides,'{}');
 END IF;
 IF NOT valid_position THEN problems:=array_append(problems,'position'); END IF;
 IF v.id IS NULL OR v.status<>'final' THEN problems:=array_append(problems,'final'); END IF;
 IF NOT safe_text THEN
  problems:=array_append(problems,CASE WHEN t.form='video' THEN 'script' ELSE 'copy' END);
 ELSIF (fields?'title' AND fields->>'title' IS NULL) THEN problems:=array_append(problems,'title'); END IF;
 IF NOT media_ok AND t.form<>'article' THEN
  problems:=array_append(problems,CASE WHEN t.form='video' THEN 'video' ELSE 'slides' END);
 END IF;
 IF at_time IS NULL THEN problems:=array_append(problems,'time');
 ELSIF at_time<=clock_timestamp() THEN problems:=array_append(problems,'past'); END IF;
 IF stale AND change IS NULL THEN problems:=array_append(problems,'basis'); END IF;
 RETURN jsonb_build_object('manifestRevision',o.revision,'targetId',t.id,'platform',t.platform,'batch',t.batch,'token',token,
  'revision',coalesce(d.revision,0),'active',coalesce(d.state='active',false),'locked',locked,'stale',coalesce(stale,false),
  'changes',CASE WHEN stale THEN array_remove(ARRAY[
   CASE WHEN d.basis->'selectedId' IS DISTINCT FROM stamp->'selectedId' THEN 'version' END,
   CASE WHEN d.basis->'assets' IS DISTINCT FROM stamp->'assets' THEN 'assets' END,
   CASE WHEN d.basis->'bindingId' IS DISTINCT FROM stamp->'bindingId' THEN 'binding' END,
   CASE WHEN d.basis->'sources' IS DISTINCT FROM stamp->'sources' THEN 'sources' END,
   CASE WHEN d.zone<>z OR (d.instant IS NOT NULL AND d.instant AT TIME ZONE d.zone<>d.local_day+d.local_time) THEN 'zone' END
  ],NULL) ELSE '{}'::text[] END,
  'oldVersion',d.basis->'version','version',v.version,'oldZone',d.zone,
  'oldSchedule',jsonb_build_object('day',d.local_day,'time',to_char(d.local_time,'HH24:MI'),'offset',d.offset_minutes),
  'oldOverrides',coalesce(d.overrides,'{}'),'oldSource',jsonb_build_object('title',prior.title,'description',prior.description),
  'source',jsonb_build_object('title',CASE WHEN safe_text THEN v.title END,'description',CASE WHEN safe_text THEN v.description END),
  'selected',change IS NOT NULL,'schedule',proposed,'overrides',fields,'instant',at_time,'missing',problems,
  'conflicts',growth_schedule_conflicts(t,at_time),'basis',stamp);
END $$;

-- 0598 definition plus schedule_save: like platform_save, the target binding decides.
CREATE OR REPLACE FUNCTION public.growth_work_begin(a uuid, p jsonb, op text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE w uuid:=(p->>'workItemId')::uuid; b uuid:=(p->>'businessId')::uuid; done jsonb;
BEGIN
 PERFORM 1 FROM opc_items i JOIN growth_work_origins o USING(work_item_id)
  WHERE o.actor_id=a AND o.business_id=b AND o.work_item_id=w FOR NO KEY UPDATE OF i;
 IF NOT FOUND THEN PERFORM growth_refuse('GROWTH_NOT_FOUND'); END IF;
 PERFORM growth_position_lock(a,b);
 done:=growth_begin(a,p,op);
 PERFORM growth_copy_access(a,b,w);
 IF done IS NOT NULL THEN RETURN done; END IF;
 PERFORM report_membership_check(a);
 PERFORM 1 FROM growth_work_origins o JOIN opc_businesses ob ON ob.id=b
  WHERE o.work_item_id=w AND o.revision=(p->>'manifestRevision')::int AND (coalesce(o.working_brand_id,o.brand_version_id)=ob.current_source_version_id
    OR op IN ('shared_basis','platform_save','confirm_target','reopen_session','derive_work','schedule_save')
    OR (op='target_change' AND p->'active'='false'::jsonb))
   AND growth_position_source(a,b,o.brand_version_id) FOR UPDATE OF o;
 IF NOT FOUND THEN PERFORM growth_refuse('GROWTH_VERSION_CONFLICT'); END IF;
 RETURN NULL;
END $function$;

CREATE OR REPLACE FUNCTION public.growth_schedule_visible(a uuid,b uuid,w uuid)
 RETURNS boolean LANGUAGE sql STABLE SET search_path=public,pg_temp AS $$
 SELECT EXISTS(SELECT FROM growth_work_origins o JOIN opc_items i USING(work_item_id)
  JOIN artifact_projects p ON p.id=o.work_item_id AND p.actor_id=a
  JOIN opc_accounts c ON c.project_id=i.account_project_id AND c.actor_id=a AND c.business_id=b
  WHERE o.actor_id=a AND o.business_id=b AND o.work_item_id=w AND i.erased_at IS NULL AND c.erased_at IS NULL
   AND p.erased_at IS NULL AND p.content_deleted_at IS NULL AND opc_source_allowed(a,i.source_version_id)
   AND growth_position_source(a,b,o.brand_version_id)
   AND NOT EXISTS(SELECT FROM opc_work_ui WHERE actor_id=a AND work_item_id=w AND deleted))
$$;

-- A bounded calendar window, plus a paged work picker including works which do not yet have a draft.
CREATE OR REPLACE FUNCTION public.growth_schedule_read(a uuid,p jsonb)
 RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp SET timezone='UTC' AS $$
DECLARE b uuid; z text; lo date; hi date; w uuid; picked uuid[]; works jsonb; events jsonb; rows_out jsonb;
BEGIN
 IF jsonb_typeof(p) IS DISTINCT FROM 'object' OR octet_length(p::text)>200000
  OR p-ARRAY['businessId','from','to','workItemId','after']<>'{}'
  OR coalesce(p->>'from','')!~'^[0-9]{4}-[0-9]{2}-[0-9]{2}$' OR coalesce(p->>'to','')!~'^[0-9]{4}-[0-9]{2}-[0-9]{2}$'
 THEN PERFORM growth_refuse('GROWTH_INPUT_INVALID'); END IF;
 b:=(p->>'businessId')::uuid; w:=(p->>'workItemId')::uuid;
 z:=growth_schedule_zone(a,b); lo:=(p->>'from')::date; hi:=(p->>'to')::date;
 IF hi-lo NOT BETWEEN 1 AND 42 THEN PERFORM growth_refuse('GROWTH_INPUT_INVALID'); END IF;
 picked:=ARRAY(SELECT o.work_item_id FROM growth_work_origins o WHERE actor_id=a AND business_id=b
  AND (p->>'after' IS NULL OR o.work_item_id>(p->>'after')::uuid) AND growth_schedule_visible(a,b,o.work_item_id)
  AND EXISTS(SELECT FROM growth_work_targets t WHERE t.work_item_id=o.work_item_id AND t.active
   AND growth_session_read_source(a,t.target_session_id) IS NOT NULL)
  ORDER BY o.work_item_id LIMIT 51);
 SELECT coalesce(jsonb_agg(jsonb_build_object('workItemId',id,'title',work_title) ORDER BY id),'[]') INTO works
  FROM artifact_projects WHERE id=ANY(picked[1:50]);
 SELECT coalesce(jsonb_agg(jsonb_build_object('workItemId',d.work_item_id,'targetId',t.id,'title',ap.work_title,
  'platform',t.platform,'day',coalesce((d.instant AT TIME ZONE z)::date,d.local_day),
  'time',to_char(d.instant AT TIME ZONE z,'HH24:MI'),'conflicts',growth_schedule_conflicts(t,d.instant))
  ORDER BY d.instant,d.id),'[]') INTO events
 FROM growth_schedule_drafts d JOIN growth_work_targets t ON t.id=d.target_id AND t.active AND t.batch>=d.batch
 JOIN artifact_projects ap ON ap.id=d.work_item_id
 WHERE d.actor_id=a AND d.business_id=b AND d.state='active'
  AND ((d.instant>=lo::timestamp AT TIME ZONE z AND d.instant<hi::timestamp AT TIME ZONE z)
    OR (d.instant IS NULL AND d.local_day>=lo AND d.local_day<hi))
  AND growth_schedule_visible(a,b,d.work_item_id) AND growth_session_read_source(a,t.target_session_id) IS NOT NULL
  AND NOT EXISTS(SELECT FROM growth_target_snapshots s WHERE s.target_id=t.id AND s.batch>=d.batch);
 IF w IS NOT NULL THEN
  IF NOT growth_schedule_visible(a,b,w) THEN PERFORM growth_refuse('GROWTH_NOT_FOUND'); END IF;
  SELECT jsonb_agg(growth_schedule_row(t,z,NULL)-'basis' ORDER BY t.platform) INTO rows_out
   FROM growth_work_targets t WHERE t.actor_id=a AND t.business_id=b AND t.work_item_id=w AND t.active
    AND growth_session_read_source(a,t.target_session_id) IS NOT NULL;
  IF rows_out IS NULL THEN PERFORM growth_refuse('GROWTH_NOT_FOUND'); END IF;
 END IF;
 RETURN jsonb_build_object('zone',z,'today',(clock_timestamp() AT TIME ZONE z)::date,'works',works,
  'next',CASE WHEN cardinality(picked)>50 THEN picked[50] END,'events',events,'rows',coalesce(rows_out,'[]'));
EXCEPTION WHEN data_exception THEN PERFORM growth_refuse('GROWTH_INPUT_INVALID');
END $$;

CREATE OR REPLACE FUNCTION public.growth_schedule_preview(a uuid,p jsonb)
 RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp SET timezone='UTC' AS $$
DECLARE b uuid; w uuid; z text; r jsonb; rows_out jsonb:='[]'; chosen jsonb:='[]';
 t growth_work_targets; change jsonb; n int; today date;
BEGIN
 IF jsonb_typeof(p) IS DISTINCT FROM 'object' OR octet_length(p::text)>200000
  OR p-ARRAY['businessId','workItemId','manifestRevision','zone','today','changes']<>'{}'
  OR jsonb_typeof(p->'changes') IS DISTINCT FROM 'array' OR jsonb_array_length(p->'changes') NOT BETWEEN 1 AND 4
  OR jsonb_typeof(p->'manifestRevision') IS DISTINCT FROM 'number'
 THEN PERFORM growth_refuse('GROWTH_INPUT_INVALID'); END IF;
 b:=(p->>'businessId')::uuid; w:=(p->>'workItemId')::uuid;
 z:=growth_schedule_zone(a,b); today:=(clock_timestamp() AT TIME ZONE z)::date;
 IF NOT growth_schedule_visible(a,b,w) THEN PERFORM growth_refuse('GROWTH_NOT_FOUND'); END IF;
 IF p->>'today' IS DISTINCT FROM today::text OR p->>'zone' IS DISTINCT FROM z OR NOT EXISTS(
  SELECT FROM growth_work_origins WHERE work_item_id=w AND revision::text=p->>'manifestRevision')
 THEN PERFORM growth_refuse('GROWTH_VERSION_CONFLICT'); END IF;
 SELECT count(DISTINCT e->>'targetId') INTO n FROM jsonb_array_elements(p->'changes') e;
 IF n<>jsonb_array_length(p->'changes') THEN PERFORM growth_refuse('GROWTH_INPUT_INVALID'); END IF;
 FOR t IN SELECT * FROM growth_work_targets WHERE actor_id=a AND business_id=b AND work_item_id=w AND active
  AND growth_session_read_source(a,target_session_id) IS NOT NULL ORDER BY id LOOP
  SELECT e INTO change FROM jsonb_array_elements(p->'changes') e WHERE e->>'targetId'=t.id::text;
  r:=growth_schedule_row(t,z,change)-'basis';
  rows_out:=rows_out||r;
  IF change IS NOT NULL THEN chosen:=chosen||r; END IF;
 END LOOP;
 IF jsonb_array_length(chosen)<>n THEN PERFORM growth_refuse('GROWTH_NOT_FOUND'); END IF;
 -- A work has at most one active target per platform and one platform per actual account.
 -- Include only selected rows in the digest so an unrelated draft edit cannot invalidate this preview.
 RETURN jsonb_build_object('rows',rows_out,'previewHash',encode(sha256(convert_to(jsonb_build_array(a,p,chosen)::text,'utf8')),'hex'));
EXCEPTION WHEN data_exception THEN PERFORM growth_refuse('GROWTH_INPUT_INVALID');
END $$;

CREATE OR REPLACE FUNCTION public.growth_schedule_receipt(a uuid,p jsonb)
 RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE b uuid; w uuid; saved growth_requests;
BEGIN
 IF jsonb_typeof(p) IS DISTINCT FROM 'object' OR p-ARRAY['businessId','workItemId','requestId']<>'{}'
  OR p->>'requestId' IS NULL THEN PERFORM growth_refuse('GROWTH_INPUT_INVALID'); END IF;
 b:=(p->>'businessId')::uuid; w:=(p->>'workItemId')::uuid;
 PERFORM growth_schedule_zone(a,b);
 IF NOT growth_schedule_visible(a,b,w) THEN PERFORM growth_refuse('GROWTH_NOT_FOUND'); END IF;
 SELECT * INTO saved FROM growth_requests WHERE actor_id=a AND request_id=(p->>'requestId')::uuid;
 IF NOT FOUND THEN RETURN NULL; END IF;
 IF saved.deleted OR saved.business_id<>b OR saved.command<>'schedule_save' OR saved.result->>'workItemId' IS DISTINCT FROM w::text
  OR EXISTS(SELECT FROM jsonb_array_elements(saved.result->'items') it WHERE NOT EXISTS(
   SELECT FROM growth_work_targets t WHERE t.actor_id=a AND t.business_id=b AND t.work_item_id=w AND t.active
    AND t.id::text=it->>'targetId' AND growth_session_read_source(a,t.target_session_id) IS NOT NULL))
 THEN PERFORM growth_refuse('GROWTH_NOT_FOUND'); END IF;
 RETURN saved.result;
EXCEPTION WHEN data_exception THEN PERFORM growth_refuse('GROWTH_INPUT_INVALID');
END $$;

CREATE OR REPLACE FUNCTION public.growth_schedule_save(a uuid,p jsonb)
 RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp SET timezone='UTC' AS $$
DECLARE b uuid; w uuid; prior jsonb; reviewed jsonb; c jsonb; t growth_work_targets; item growth_schedule_drafts;
 row_data jsonb; refs uuid[]:='{}'; results jsonb:='[]'; selected_ids uuid[]; keeping boolean;
BEGIN
 IF jsonb_typeof(p) IS DISTINCT FROM 'object' OR octet_length(p::text)>200000 OR p->>'requestId' IS NULL
  OR coalesce(p->>'previewHash','')!~'^[a-f0-9]{64}$' OR jsonb_typeof(p->'changes') IS DISTINCT FROM 'array'
 THEN PERFORM growth_refuse('GROWTH_INPUT_INVALID'); END IF;
 b:=(p->>'businessId')::uuid; w:=(p->>'workItemId')::uuid;
 prior:=growth_work_begin(a,p,'schedule_save');
 IF prior IS NOT NULL THEN
  RETURN growth_schedule_receipt(a,jsonb_build_object('businessId',b,'workItemId',w,'requestId',p->'requestId'));
 END IF;
 selected_ids:=ARRAY(SELECT (e->>'targetId')::uuid FROM jsonb_array_elements(p->'changes') e);
 PERFORM id FROM growth_work_targets WHERE actor_id=a AND work_item_id=w AND id=ANY(selected_ids) ORDER BY id FOR UPDATE;
 PERFORM id FROM growth_schedule_drafts WHERE actor_id=a AND work_item_id=w AND target_id=ANY(selected_ids) ORDER BY id FOR UPDATE;
 reviewed:=growth_schedule_preview(a,p-ARRAY['requestId','previewHash']);
 IF reviewed->>'previewHash'<>p->>'previewHash' THEN PERFORM growth_refuse('GROWTH_VERSION_CONFLICT'); END IF;
 FOR t IN SELECT * FROM growth_work_targets WHERE actor_id=a AND business_id=b AND work_item_id=w AND id=ANY(selected_ids) ORDER BY id LOOP
  SELECT e INTO STRICT c FROM jsonb_array_elements(p->'changes') e WHERE e->>'targetId'=t.id::text;
  row_data:=growth_schedule_row(t,p->>'zone',c);
  IF NOT EXISTS(SELECT FROM jsonb_array_elements(reviewed->'rows') r WHERE r=row_data-'basis')
   THEN PERFORM growth_refuse('GROWTH_VERSION_CONFLICT'); END IF;
  keeping:=c->>'action'='save';
  UPDATE growth_schedule_drafts SET state='discarded',revision=revision+1,basis=NULL,overrides=NULL,
   local_day=NULL,local_time=NULL,zone=NULL,offset_minutes=NULL,instant=NULL,updated_at=clock_timestamp()
   WHERE target_id=t.id AND batch<t.batch AND state='active';
  INSERT INTO growth_schedule_drafts AS d(actor_id,business_id,work_item_id,account_project_id,platform,target_id,
   batch,revision,state,request_id,basis,overrides,zone,local_day,local_time,offset_minutes,instant)
  VALUES(a,b,w,t.account_project_id,t.platform,t.id,t.batch,1,CASE WHEN keeping THEN 'active' ELSE 'discarded' END,
   (p->>'requestId')::uuid,CASE WHEN keeping THEN row_data->'basis' END,CASE WHEN keeping THEN row_data->'overrides' END,
   CASE WHEN keeping THEN p->>'zone' END,(c#>>'{schedule,day}')::date,(c#>>'{schedule,time}')::time,
   (c#>>'{schedule,offset}')::int,(row_data->>'instant')::timestamptz)
  ON CONFLICT(target_id,batch) DO UPDATE SET revision=d.revision+1,updated_at=clock_timestamp(),request_id=excluded.request_id,
   state=excluded.state,basis=excluded.basis,overrides=excluded.overrides,zone=excluded.zone,local_day=excluded.local_day,
   local_time=excluded.local_time,offset_minutes=excluded.offset_minutes,instant=excluded.instant
  WHERE d.revision=(c->>'revision')::int RETURNING * INTO item;
  IF NOT FOUND OR item.revision<>(c->>'revision')::int+1 THEN PERFORM growth_refuse('GROWTH_VERSION_CONFLICT'); END IF;
  results:=results||jsonb_build_object('targetId',t.id,'id',item.id,'revision',item.revision,'state',item.state);
  refs:=refs||array_remove(ARRAY[t.id,t.account_project_id,t.binding_id,t.selected_id,t.target_session_id,
    (row_data#>>'{basis,brandId}')::uuid,growth_session_read_source(a,t.target_session_id)],NULL)
   ||ARRAY(SELECT (x->>'id')::uuid FROM jsonb_array_elements(nullif(row_data#>'{basis,assets}','null')) x)
   ||ARRAY(SELECT value::uuid FROM jsonb_each_text(nullif(row_data#>'{basis,sources}','null')));
 END LOOP;
 RETURN growth_work_finish(a,p,'schedule_save',jsonb_build_object('workItemId',w,'items',results),refs);
EXCEPTION WHEN data_exception THEN PERFORM growth_refuse('GROWTH_INPUT_INVALID');
END $$;
REVOKE ALL ON FUNCTION public.growth_schedule_erase,public.growth_schedule_zone,public.growth_schedule_visible,
 public.growth_schedule_conflicts,public.growth_schedule_instant,public.growth_schedule_row,
 public.growth_schedule_read,public.growth_schedule_preview,public.growth_schedule_save,public.growth_schedule_receipt
 FROM PUBLIC,anon,authenticated,service_role;

CREATE OR REPLACE FUNCTION public.account_erasure_body_remaining(p_profile_id uuid)
 RETURNS bigint
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
-- 0338 account results proof

-- 0232 account name proof

-- R9 account proof

DECLARE entry record; n bigint; total bigint:=(SELECT count(*) FROM growth_schedule_drafts WHERE actor_id=p_profile_id)+(SELECT count(*) FROM growth_day_tasks WHERE actor_id=p_profile_id)+(SELECT count(*) FROM growth_plan_changes WHERE actor_id=p_profile_id)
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

CREATE OR REPLACE FUNCTION public.publish_monitor_erasure_remaining(a uuid)
 RETURNS bigint
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
 SELECT (SELECT count(*) FROM growth_plan_changes WHERE actor_id=a)+(SELECT count(*) FROM growth_schedule_drafts WHERE actor_id=a)+(SELECT count(*) FROM growth_day_tasks WHERE actor_id=a)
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
 FOREACH t IN ARRAY ARRAY['growth_schedule_drafts','growth_day_tasks','growth_plan_changes','growth_target_snapshots','growth_platform_versions','growth_work_targets','growth_work_origins','growth_tries','growth_lessons','growth_publications','growth_plan_slots','growth_goals','growth_stages',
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
 DELETE FROM growth_schedule_drafts WHERE actor_id=p_profile_id;
 DELETE FROM growth_target_snapshots WHERE actor_id=p_profile_id;
 DELETE FROM growth_day_tasks WHERE actor_id=p_profile_id;
 DELETE FROM growth_requests WHERE actor_id=p_profile_id AND command IN ('day_sync','day_priority');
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

COMMIT;
