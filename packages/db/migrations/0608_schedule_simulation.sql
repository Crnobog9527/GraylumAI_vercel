-- Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved.
BEGIN;
SET LOCAL lock_timeout='5s';
-- Calendar confirmation uses the immutable platform version plus its consumed override row.
-- No copied script or assets. Existing schedule erasure and target cascades own the override lifetime.
ALTER TABLE public.growth_schedule_drafts DROP CONSTRAINT IF EXISTS growth_schedule_drafts_state_check;
ALTER TABLE public.growth_schedule_drafts ADD CONSTRAINT growth_schedule_drafts_state_check
 CHECK(state IN ('active','discarded','consumed'));
ALTER TABLE public.growth_target_snapshots
 ADD COLUMN IF NOT EXISTS draft_id uuid,
 ADD COLUMN IF NOT EXISTS draft_revision int;
ALTER TABLE public.growth_target_snapshots DROP CONSTRAINT IF EXISTS growth_snapshot_draft_pair;
ALTER TABLE public.growth_target_snapshots ADD CONSTRAINT growth_snapshot_draft_pair CHECK(
 num_nonnulls(draft_id,draft_revision)=0 OR (num_nonnulls(draft_id,draft_revision)=2 AND draft_revision>0 AND kind='schedule'));

CREATE OR REPLACE FUNCTION public.growth_target_receipt(a uuid, b uuid, pid uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE s growth_target_snapshots; g growth_publications; v growth_platform_versions; d growth_schedule_drafts;
BEGIN
 SELECT * INTO s FROM growth_target_snapshots WHERE actor_id=a AND business_id=b AND publication_id=pid;
 IF NOT FOUND OR NOT publish_monitor_actor_open(a)
  OR NOT EXISTS(SELECT FROM opc_businesses WHERE id=b AND actor_id=a AND archived_at IS NULL AND erased_at IS NULL)
 THEN PERFORM growth_refuse('GROWTH_NOT_FOUND'); END IF;
 SELECT * INTO STRICT g FROM growth_publications WHERE id=pid;
 SELECT * INTO STRICT v FROM growth_platform_versions WHERE id=s.platform_version_id;
 IF s.draft_id IS NOT NULL THEN
  SELECT * INTO d FROM growth_schedule_drafts WHERE id=s.draft_id AND target_id=s.target_id AND batch=s.batch
   AND state='consumed' AND revision=s.draft_revision;
  IF d.overrides?'title' THEN v.title:=d.overrides->>'title'; END IF;
  IF d.overrides?'description' THEN v.description:=coalesce(d.overrides->>'description',''); END IF;
 END IF;
 RETURN jsonb_build_object('publicationId',pid,'snapshotId',s.id,'revision',g.revision,'simulated',true,
  'platform',s.platform,'accountId',s.account_project_id,'workItemId',s.work_item_id,'targetId',s.target_id,
  'batch',s.batch,'versionId',v.id,'form',v.form,'kind',s.kind,'state',g.state,
  'confirmedAt',s.confirmed_at,'scheduledAt',s.scheduled_at,'localTime',s.local_time,'zone',s.zone,
  'cancelRequestedAt',g.cancel_requested_at,'resolvedAt',g.outcome_at,
  'lockReason',CASE WHEN g.state='published' THEN 'published' WHEN g.state IN ('unknown','pending')
   THEN CASE WHEN g.cancel_requested_at IS NOT NULL THEN 'cancelling' ELSE g.state END END)
  || CASE WHEN (s.draft_id IS NULL OR d.id IS NOT NULL) AND growth_platform_allowed(a,v.id) IS TRUE THEN jsonb_build_object(
   'bindingId',v.binding_id,'brandId',v.brand_version_id,'body',v.body,'title',v.title,'description',v.description,
   'assets',v.assets,'sharedBodyId',v.shared_body_id,'sharedCopyId',v.shared_copy_id)
  ELSE jsonb_build_object('contentUnavailable',true) END;
END $function$;

-- This read can recover a lost acknowledgement even after another target succeeded.
CREATE OR REPLACE FUNCTION public.growth_schedule_result(a uuid,p jsonb)
 RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE b uuid:=(p->>'businessId')::uuid; w uuid:=(p->>'workItemId')::uuid; pid uuid;
BEGIN
 IF p-ARRAY['businessId','workItemId','targetId','requestId']<>'{}' OR p->>'requestId' IS NULL OR p->>'targetId' IS NULL
 THEN PERFORM growth_refuse('GROWTH_INPUT_INVALID'); END IF;
 PERFORM growth_schedule_zone(a,b);
 IF NOT growth_schedule_visible(a,b,w) THEN PERFORM growth_refuse('GROWTH_NOT_FOUND'); END IF;
 SELECT s.publication_id INTO pid FROM growth_target_snapshots s JOIN growth_requests r
  ON r.actor_id=s.actor_id AND r.request_id=s.request_id AND NOT r.deleted AND r.command='confirm_target'
 WHERE s.actor_id=a AND s.business_id=b AND s.work_item_id=w AND s.target_id=(p->>'targetId')::uuid
  AND s.request_id=(p->>'requestId')::uuid AND s.draft_id IS NOT NULL;
 IF NOT FOUND THEN RETURN NULL; END IF;
 RETURN growth_simulation_receipt(a,b,pid);
END $$;
REVOKE ALL ON FUNCTION public.growth_schedule_result FROM PUBLIC,anon,authenticated,service_role;

-- Read-only preview, calculated again under the account, target and media locks at confirmation.
CREATE OR REPLACE FUNCTION public.growth_schedule_inspect(t growth_work_targets,z text)
 RETURNS jsonb LANGUAGE plpgsql SET search_path=public,pg_temp AS $$
DECLARE r jsonb:=growth_schedule_row(t,z,NULL); v growth_platform_versions; d growth_schedule_drafts; ready boolean;
 last_id uuid;
BEGIN
 SELECT * INTO v FROM growth_platform_versions WHERE id=t.selected_id AND target_id=t.id AND erased_at IS NULL;
 SELECT * INTO d FROM growth_schedule_drafts WHERE target_id=t.id AND batch=t.batch AND state='active';
 SELECT publication_id INTO last_id FROM growth_target_snapshots WHERE target_id=t.id AND kind='schedule'
  ORDER BY batch DESC LIMIT 1;
 ready:=d.id IS NOT NULL AND r->'locked'='false' AND r->'stale'='false' AND r->'missing'='[]' AND r->'conflicts'='[]'
  AND v.status='final' AND cardinality(growth_review_fields(v))=0 AND growth_platform_allowed(t.actor_id,v.id) IS TRUE;
 RETURN (r-'basis')||jsonb_build_object('simulation',jsonb_build_object(
  'receipt',CASE WHEN last_id IS NOT NULL THEN growth_target_receipt(t.actor_id,t.business_id,last_id) END,
  'preview',CASE WHEN ready THEN jsonb_build_object('draftId',d.id,'selectedId',v.id,'targetRevision',t.revision,
   'body',v.body,'assets',jsonb_array_length(v.assets),'form',v.form) END));
END $$;
REVOKE ALL ON FUNCTION public.growth_schedule_inspect FROM PUBLIC,anon,authenticated,service_role;

CREATE OR REPLACE FUNCTION public.growth_schedule_read(a uuid, p jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
 SET "TimeZone" TO 'UTC'
AS $function$
DECLARE b uuid; z text; lo date; hi date; w uuid; picked uuid[]; works jsonb; events jsonb; rows_out jsonb;
BEGIN
 IF jsonb_typeof(p) IS DISTINCT FROM 'object' OR octet_length(p::text)>200000
  OR p-ARRAY['businessId','from','to','workItemId','after','simulation']<>'{}'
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
 IF p->'simulation'='true' THEN
  SELECT events||coalesce(jsonb_agg(jsonb_build_object('workItemId',s.work_item_id,'targetId',s.target_id,
   'title',ap.work_title,'platform',s.platform,'day',(s.scheduled_at AT TIME ZONE z)::date,
   'time',to_char(s.scheduled_at AT TIME ZONE z,'HH24:MI'),'conflicts','[]'::jsonb,'publicationId',s.publication_id,
   'status',CASE WHEN g.state='published' THEN 'published' WHEN g.cancel_requested_at IS NOT NULL THEN 'cancelling'
     ELSE g.state END) ORDER BY s.scheduled_at,s.id),'[]') INTO events
  FROM growth_target_snapshots s JOIN growth_publications g ON g.id=s.publication_id AND g.simulated
   JOIN growth_work_targets t ON t.id=s.target_id AND t.active
   JOIN artifact_projects ap ON ap.id=s.work_item_id
  WHERE s.actor_id=a AND s.business_id=b AND s.kind='schedule' AND g.state IN ('pending','unknown','published')
   AND s.scheduled_at>=lo::timestamp AT TIME ZONE z AND s.scheduled_at<hi::timestamp AT TIME ZONE z
   AND growth_schedule_visible(a,b,s.work_item_id) AND growth_session_read_source(a,t.target_session_id) IS NOT NULL;
 END IF;
 IF w IS NOT NULL THEN
  IF NOT growth_schedule_visible(a,b,w) THEN PERFORM growth_refuse('GROWTH_NOT_FOUND'); END IF;
  SELECT jsonb_agg(CASE WHEN p->'simulation'='true' THEN growth_schedule_inspect(t,z)
   ELSE growth_schedule_row(t,z,NULL)-'basis' END ORDER BY t.platform) INTO rows_out
   FROM growth_work_targets t WHERE t.actor_id=a AND t.business_id=b AND t.work_item_id=w AND t.active
    AND growth_session_read_source(a,t.target_session_id) IS NOT NULL;
  IF rows_out IS NULL THEN PERFORM growth_refuse('GROWTH_NOT_FOUND'); END IF;
 END IF;
 RETURN jsonb_build_object('zone',z,'today',(clock_timestamp() AT TIME ZONE z)::date,'works',works,
  'next',CASE WHEN cardinality(picked)>50 THEN picked[50] END,'events',events,'rows',coalesce(rows_out,'[]'));
EXCEPTION WHEN data_exception THEN PERFORM growth_refuse('GROWTH_INPUT_INVALID');
END $function$;
CREATE OR REPLACE FUNCTION public.growth_confirm_target(a uuid, p jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE b uuid:=(p->>'businessId')::uuid; w uuid:=(p->>'workItemId')::uuid; t growth_work_targets; v growth_platform_versions;
 d growth_schedule_drafts; reviewed jsonb; done jsonb; pid uuid; at_time timestamptz; zone_name text; local_at timestamp; action text:=p->>'kind';
BEGIN
 IF p-ARRAY['workItemId','businessId','requestId','manifestRevision','targetId','targetRevision','selectedId','batch','kind','schedule']<>'{}'
  OR action IS NULL OR action NOT IN ('schedule','submit') OR (action='schedule')<>(p?'schedule')
 THEN PERFORM growth_refuse('GROWTH_INPUT_INVALID'); END IF;
 done:=growth_work_begin(a,p,'confirm_target');
 IF done IS NOT NULL THEN
  PERFORM growth_target_receipt(a,b,(done->>'publicationId')::uuid);
  RETURN done;
 END IF;
 SELECT * INTO t FROM growth_work_targets WHERE actor_id=a AND business_id=b AND work_item_id=w AND id=(p->>'targetId')::uuid AND active FOR UPDATE;
 IF NOT FOUND THEN PERFORM growth_refuse('GROWTH_NOT_FOUND'); END IF;
 IF t.revision IS DISTINCT FROM (p->>'targetRevision')::int OR t.batch IS DISTINCT FROM (p->>'batch')::int
  OR t.selected_id IS NULL OR t.selected_id IS DISTINCT FROM (p->>'selectedId')::uuid
  OR NOT growth_position_valid(a,b,t.account_project_id,t.binding_id)
 THEN PERFORM growth_refuse('GROWTH_VERSION_CONFLICT'); END IF;
 IF growth_target_locked(w,t.platform) THEN PERFORM growth_refuse('GROWTH_TARGET_PUBLISHED'); END IF;
 SELECT * INTO STRICT v FROM growth_platform_versions WHERE id=t.selected_id AND target_id=t.id;
 IF v.status<>'final' OR cardinality(growth_review_fields(v))>0 OR v.binding_id<>t.binding_id OR v.form<>t.form OR growth_platform_allowed(a,v.id) IS NOT TRUE
  THEN PERFORM growth_refuse('GROWTH_VERSION_CONFLICT'); END IF;
 PERFORM growth_require_media(t,v.assets);
 -- A direct simulation must not silently consume, or bypass, an unreviewed calendar draft.
 SELECT * INTO d FROM growth_schedule_drafts dr WHERE dr.target_id=t.id AND dr.batch<=t.batch AND dr.state='active'
  AND NOT EXISTS(SELECT FROM growth_target_snapshots s WHERE s.target_id=t.id AND s.batch>=dr.batch)
  ORDER BY dr.batch DESC LIMIT 1 FOR UPDATE;
 IF d.id IS NOT NULL OR p->'schedule'?'draftId' THEN
  IF action<>'schedule' OR d.id IS NULL OR d.batch<>t.batch OR NOT growth_schedule_visible(a,b,w)
   OR growth_session_read_source(a,t.target_session_id) IS NULL
  THEN PERFORM growth_refuse('GROWTH_VERSION_CONFLICT'); END IF;
  zone_name:=growth_schedule_zone(a,b);
  reviewed:=growth_schedule_inspect(t,zone_name);
  IF reviewed#>>'{simulation,preview,draftId}' IS DISTINCT FROM d.id::text
   OR p->'schedule' IS DISTINCT FROM jsonb_build_object('draftId',d.id,'revision',d.revision,'token',reviewed->'token')
  THEN PERFORM growth_refuse('GROWTH_VERSION_CONFLICT'); END IF;
  local_at:=d.local_day+d.local_time;
  at_time:=d.instant;
 ELSIF action='schedule' THEN
  zone_name:=p#>>'{schedule,zone}';
  IF jsonb_typeof(p->'schedule') IS DISTINCT FROM 'object' OR (p->'schedule')-ARRAY['zone','local','utc']<>'{}'
   OR coalesce(p#>>'{schedule,utc}','')!~'^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:00Z$'
   OR coalesce(p#>>'{schedule,local}','')!~'^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}$'
   OR NOT EXISTS(SELECT FROM pg_timezone_names WHERE name=zone_name) THEN PERFORM growth_refuse('GROWTH_INPUT_INVALID'); END IF;
  BEGIN
   local_at:=(p#>>'{schedule,local}')::timestamp;
   at_time:=(p#>>'{schedule,utc}')::timestamptz;
  EXCEPTION WHEN datetime_field_overflow OR invalid_datetime_format THEN
   PERFORM growth_refuse('GROWTH_INPUT_INVALID');
  END;
  IF at_time<=clock_timestamp() OR at_time AT TIME ZONE zone_name<>local_at THEN PERFORM growth_refuse('GROWTH_INPUT_INVALID'); END IF;
 END IF;
 IF action='schedule' AND (at_time IS NULL OR at_time<=clock_timestamp()
  OR cardinality(growth_schedule_conflicts(t,at_time))>0)
 THEN PERFORM growth_refuse('GROWTH_VERSION_CONFLICT'); END IF;
 INSERT INTO growth_publications(actor_id,business_id,work_item_id,platform,content_version_id,copy_version_id,source,
  simulated,auto_match,state,simulation_batch)
 VALUES(a,b,w,t.platform,v.shared_body_id,v.shared_copy_id,'manual',true,false,'pending',t.batch) RETURNING id INTO pid;
 INSERT INTO growth_target_snapshots(actor_id,business_id,work_item_id,account_project_id,platform,target_id,platform_version_id,
  target_revision,manifest_revision,batch,publication_id,request_id,kind,local_time,zone,scheduled_at,draft_id,draft_revision)
 VALUES(a,b,w,t.account_project_id,t.platform,t.id,v.id,t.revision,(p->>'manifestRevision')::int,t.batch,pid,
  (p->>'requestId')::uuid,action,local_at,zone_name,at_time,d.id,d.revision);
 IF d.id IS NOT NULL THEN
  UPDATE growth_schedule_drafts SET state='consumed',updated_at=clock_timestamp() WHERE id=d.id;
 END IF;
 UPDATE growth_work_targets SET revision=revision+1 WHERE id=t.id;
 RETURN growth_work_finish(a,p,'confirm_target',jsonb_build_object('publicationId',pid),ARRAY[t.account_project_id,v.id,v.brand_version_id,pid]);
END $function$;

-- Only the local calendar client opts in. Legacy summaries and publication pages stay unchanged.
CREATE OR REPLACE FUNCTION public.growth_schedule_summary(a uuid,b uuid,p_from date)
 RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE result jsonb:=growth_summary(a,b,p_from,true);
BEGIN
 RETURN jsonb_set(result,'{publications}',(
  SELECT coalesce(jsonb_agg(CASE WHEN s.id IS NOT NULL THEN item || '{"simulationScheduled":true}'::jsonb
   ELSE item END ORDER BY n),'[]')
  FROM jsonb_array_elements(result->'publications') WITH ORDINALITY rows_in(item,n)
  LEFT JOIN growth_publications g ON g.id=(item->>'id')::uuid AND g.actor_id=a AND g.business_id=b
   AND g.simulated AND g.state='pending' AND g.cancel_requested_at IS NULL
  LEFT JOIN growth_target_snapshots s ON s.publication_id=g.id AND s.actor_id=a AND s.business_id=b AND s.kind='schedule'
 ));
END $$;
REVOKE ALL ON FUNCTION public.growth_schedule_summary FROM PUBLIC,anon,authenticated,service_role;
COMMIT;
