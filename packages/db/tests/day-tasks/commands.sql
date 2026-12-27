-- Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved.
-- Reconciliation is separate from the business transaction. A late completion may update an
-- existing past task. It must never insert a day that the user did not open.
CREATE OR REPLACE FUNCTION public.growth_day_reconcile(a uuid,b uuid,sid uuid,tz text,d date,ts timestamptz)
RETURNS void LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $$
DECLARE lo timestamptz:=d::timestamp AT TIME ZONE tz; hi timestamptz:=(d+1)::timestamp AT TIME ZONE tz;
BEGIN
 IF EXISTS(SELECT FROM public.growth_day_tasks t WHERE t.actor_id=a AND t.business_id=b AND t.local_day=d
   AND (t.zone,t.day_start,t.day_end) IS DISTINCT FROM (tz,lo,hi))
  THEN PERFORM public.growth_refuse('GROWTH_VERSION_CONFLICT'); END IF;
 WITH facts AS MATERIALIZED (SELECT * FROM public.growth_day_facts(a,b,sid,tz)),
 late AS (
  UPDATE public.growth_day_tasks t SET status='done',event_id=f.event_id,event_version=f.event_version,
   occurred_at=f.occurred_at,source_version=f.source_version,refs=f.refs,manual_level=NULL,revision=t.revision+1
  FROM facts f WHERE t.actor_id=a AND t.business_id=b AND t.task_key=f.task_key AND t.local_day<d
   AND f.status='done' AND f.occurred_at>=t.day_start AND f.occurred_at<t.day_end AND f.occurred_at<=ts
   AND t.status NOT IN ('done','withdrawn','replaced')
 ), active AS MATERIALIZED (
  SELECT f.*,p.* FROM facts f CROSS JOIN LATERAL public.growth_day_priority(f.due_on-d,f.remaining) p
   WHERE f.status<>'done' OR (f.occurred_at>=lo AND f.occurred_at<hi AND f.occurred_at<=ts)
 ), retire AS (
  UPDATE public.growth_day_tasks t SET
   status=CASE WHEN EXISTS(SELECT FROM facts f WHERE f.work_id=t.work_id AND f.node=t.node) THEN 'replaced' ELSE 'withdrawn' END,
   manual_level=NULL,event_id=NULL,event_version=NULL,occurred_at=NULL,revision=t.revision+1
  WHERE t.actor_id=a AND t.business_id=b AND t.local_day=d AND t.status NOT IN ('withdrawn','replaced')
   AND NOT EXISTS(SELECT FROM active f WHERE f.task_key=t.task_key)
 )
 INSERT INTO public.growth_day_tasks AS t(actor_id,business_id,local_day,zone,day_start,day_end,task_key,stage_id,slot_id,work_id,
  publication_id,platforms,node,source_id,source_version,refs,simulated,due_on,remaining,auto_level,reason,manual_level,
  status,event_id,event_version,occurred_at)
 SELECT a,b,d,tz,lo,hi,f.task_key,f.stage_id,f.slot_id,f.work_id,f.publication_id,f.platforms,f.node,
  f.source_id,f.source_version,f.refs,f.simulated,f.due_on,f.remaining,f.level,f.why,
  CASE WHEN f.status<>'done' AND prev.status NOT IN ('done','withdrawn','replaced') THEN prev.manual_level END,
  f.status,CASE WHEN f.status='done' THEN f.event_id END,CASE WHEN f.status='done' THEN f.event_version END,
  CASE WHEN f.status='done' THEN f.occurred_at END
 FROM active f LEFT JOIN LATERAL (
  SELECT h.manual_level,h.status FROM public.growth_day_tasks h WHERE h.actor_id=a AND h.business_id=b
   AND h.local_day<d AND h.task_key=f.task_key ORDER BY h.local_day DESC LIMIT 1
 ) prev ON true
 ON CONFLICT(actor_id,business_id,local_day,task_key) DO UPDATE SET
  work_id=excluded.work_id,publication_id=excluded.publication_id,platforms=excluded.platforms,source_id=excluded.source_id,source_version=excluded.source_version,
  refs=excluded.refs,due_on=excluded.due_on,remaining=excluded.remaining,auto_level=excluded.auto_level,reason=excluded.reason,
  manual_level=CASE WHEN excluded.status<>'done' THEN t.manual_level END,revision=t.revision+1,
  status=excluded.status,event_id=excluded.event_id,event_version=excluded.event_version,occurred_at=excluded.occurred_at
 WHERE (t.work_id,t.publication_id,t.platforms,t.source_id,t.source_version,t.refs,t.due_on,t.remaining,t.auto_level,t.reason,
        t.status,t.event_id,t.event_version,t.occurred_at) IS DISTINCT FROM
       (excluded.work_id,excluded.publication_id,excluded.platforms,excluded.source_id,excluded.source_version,excluded.refs,excluded.due_on,
        excluded.remaining,excluded.auto_level,excluded.reason,excluded.status,excluded.event_id,excluded.event_version,excluded.occurred_at);
END $$;

CREATE OR REPLACE FUNCTION public.growth_day_apply(a uuid,p jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE b uuid; req uuid; cmd text; edit boolean; ctx record; ts timestamptz; result jsonb;
 t public.growth_day_tasks; dependencies uuid[]:='{}'; expected bigint;
BEGIN
 IF jsonb_typeof(p) IS DISTINCT FROM 'object' OR octet_length(p::text)>200000
   OR NOT p ?& ARRAY['businessId','requestId','day','zone','op'] OR p->>'op' IS NULL
   OR p->>'op' NOT IN ('sync','priority') OR jsonb_typeof(p->'day') IS DISTINCT FROM 'string'
   OR jsonb_typeof(p->'zone') IS DISTINCT FROM 'string' THEN PERFORM public.growth_refuse('GROWTH_INPUT_INVALID'); END IF;
 edit:=p->>'op'='priority'; cmd:='day_'||(p->>'op');
 b:=(p->>'businessId')::uuid; req:=(p->>'requestId')::uuid;
 IF b IS NULL OR req IS NULL OR p->>'businessId'<>b::text OR p->>'requestId'<>req::text OR
  (p-ARRAY['businessId','requestId','day','zone','op']) IS DISTINCT FROM
   (CASE WHEN edit THEN jsonb_build_object('taskKey',p->'taskKey','revision',p->'revision','level',p->'level') ELSE '{}' END)
  OR edit AND (jsonb_typeof(p->'taskKey') IS DISTINCT FROM 'string' OR length(p->>'taskKey') NOT BETWEEN 1 AND 256
   OR jsonb_typeof(p->'revision') IS DISTINCT FROM 'number' OR p->>'revision' !~ '^[1-9][0-9]{0,14}$'
   OR p->>'level' IS NOT NULL AND p->>'level' NOT IN ('P0','P1','P2'))
  THEN PERFORM public.growth_refuse('GROWTH_INPUT_INVALID'); END IF;
 -- No writes or row locks on works, publications or jobs. Check them again from the snapshot after the actor lock.
 PERFORM public.growth_position_lock(a,b);
 PERFORM public.report_membership_check(a);
 ts:=clock_timestamp();
 SELECT * INTO ctx FROM public.growth_day_scope(a,b,ts);
 result:=public.growth_begin(a,p,cmd);
 IF edit THEN
  SELECT * INTO t FROM public.growth_day_tasks WHERE actor_id=a AND business_id=b AND local_day::text=p->>'day' AND task_key=p->>'taskKey';
  IF NOT FOUND OR NOT EXISTS(SELECT FROM public.growth_day_facts(a,b,coalesce(t.stage_id,ctx.sid),t.zone) f WHERE f.task_key=t.task_key)
   THEN PERFORM public.growth_refuse('GROWTH_NOT_FOUND'); END IF;
 END IF;
 IF result IS NOT NULL THEN RETURN result; END IF;
 IF (ctx.day::text,ctx.tz) IS DISTINCT FROM (p->>'day',p->>'zone')
  THEN PERFORM public.growth_refuse('GROWTH_VERSION_CONFLICT'); END IF;
 PERFORM public.growth_day_reconcile(a,b,ctx.sid,ctx.tz,ctx.day,ts);
 result:=jsonb_build_object('day',ctx.day,'op',p->>'op');
 IF edit THEN
  expected:=(p->>'revision')::bigint;
  UPDATE public.growth_day_tasks SET manual_level=p->>'level',revision=revision+1
   WHERE actor_id=a AND business_id=b AND local_day=ctx.day AND task_key=p->>'taskKey'
    AND revision=expected AND status NOT IN ('withdrawn','replaced','done') RETURNING * INTO t;
  IF NOT FOUND THEN PERFORM public.growth_refuse('GROWTH_VERSION_CONFLICT'); END IF;
  dependencies:=array_prepend(t.task_id,t.refs); result:=result||jsonb_build_object('revision',t.revision);
 END IF;
 PERFORM public.growth_done(a,p,cmd,result);
 UPDATE public.growth_requests SET durable=true,object_ids=dependencies WHERE actor_id=a AND request_id=req;
 RETURN result;
END $$;

-- Reading never initialises a day. Filter against current permissions even during a write outage.
CREATE OR REPLACE FUNCTION public.growth_day_read(a uuid,b uuid,platform_filter text DEFAULT NULL,history date DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE ctx record; d date; result jsonb;
BEGIN
 SELECT * INTO ctx FROM public.growth_day_scope(a,b,statement_timestamp());
 d:=coalesce(history,ctx.day);
 IF platform_filter NOT IN ('youtube','instagram','tiktok','x') OR d>ctx.day THEN PERFORM public.growth_refuse('GROWTH_INPUT_INVALID'); END IF;
 WITH visible AS MATERIALIZED (
  SELECT t.*,left(coalesce(
   (SELECT ap.work_title FROM public.artifact_projects ap WHERE ap.actor_id=a AND ap.id=t.work_id),
   (SELECT sl.title FROM public.growth_plan_slots sl WHERE sl.id=t.slot_id AND sl.actor_id=a AND sl.business_id=b)),200) label,
   platform_filter IS NULL OR platform_filter=ANY(t.platforms) matches
  FROM public.growth_day_tasks t JOIN public.growth_day_facts(a,b,ctx.sid,ctx.tz) f USING(task_key)
  WHERE t.actor_id=a AND t.business_id=b AND t.local_day=d AND t.status NOT IN ('withdrawn','replaced')
   AND t.platforms=f.platforms AND (t.status<>'done' OR f.status='done' AND t.event_id=f.event_id
    AND t.occurred_at=f.occurred_at)
 ), counts AS (
  SELECT count(*) FILTER(WHERE NOT simulated) total,count(*) FILTER(WHERE NOT simulated AND status='done') done,
   count(*) FILTER(WHERE NOT simulated AND matches) selected,count(*) FILTER(WHERE NOT simulated AND matches AND status='done') completed,
   count(*) FILTER(WHERE simulated AND matches) sims,count(*) FILTER(WHERE simulated AND matches AND status='done') simulated_done
  FROM visible
 )
 SELECT jsonb_build_object('businessId',b,'day',d,'zone',coalesce((SELECT zone FROM visible LIMIT 1),ctx.tz),
  'recorded',EXISTS(SELECT FROM visible),'global',jsonb_build_array(total,done),'selected',jsonb_build_array(selected,completed),
  'simulated',jsonb_build_array(sims,simulated_done),'tasks',coalesce((
    SELECT jsonb_agg(jsonb_build_object('taskKey',task_key,'label',label,'node',node,'platforms',platforms,'revision',revision,
      'slotId',slot_id,'workId',work_id,'publicationId',publication_id,'stageId',stage_id,
      'dueOn',due_on,'auto',auto_level,'manual',manual_level,'reason',reason,'remaining',remaining,
      'status',status,'simulated',simulated,'occurredAt',occurred_at)
      ORDER BY (status IN ('failed','paused')) DESC,status='done',coalesce(manual_level,auto_level),due_on NULLS LAST,task_key COLLATE "C")
    FROM visible WHERE matches),'[]')) INTO result FROM counts;
 IF octet_length(result::text)>200000 THEN PERFORM public.growth_refuse('GROWTH_INPUT_INVALID'); END IF;
 RETURN result;
END $$;

CREATE OR REPLACE FUNCTION public.growth_day_receipt(a uuid,b uuid,req uuid)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE r public.growth_requests; ctx record;
BEGIN
 SELECT * INTO ctx FROM public.growth_day_scope(a,b,statement_timestamp());
 SELECT * INTO r FROM public.growth_requests WHERE actor_id=a AND request_id=req;
 IF NOT FOUND THEN RETURN NULL; END IF;
 IF r.deleted OR r.business_id<>b OR NOT r.durable OR r.command NOT IN ('day_sync','day_priority')
   OR (r.command='day_priority' AND NOT EXISTS(SELECT FROM public.growth_day_tasks t
     JOIN public.growth_day_facts(a,b,ctx.sid,ctx.tz) f ON f.task_key=t.task_key AND f.platforms=t.platforms
     WHERE t.actor_id=a AND t.business_id=b AND t.task_id=r.object_ids[1]))
  THEN PERFORM public.growth_refuse('GROWTH_NOT_FOUND'); END IF;
 RETURN r.result;
END $$;

-- Called explicitly by isolated deletion tests only. The shared entry points remain unchanged.
CREATE OR REPLACE FUNCTION public.growth_day_erase(a uuid,b uuid,objects uuid[])
RETURNS void LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 UPDATE public.growth_requests SET deleted=true,business_id=NULL,command=NULL,input_hash=NULL,result=NULL,object_ids='{}',created_at=NULL
 WHERE actor_id=a AND business_id=b AND command IN ('day_sync','day_priority') AND (objects IS NULL OR object_ids && objects
   OR EXISTS(SELECT FROM public.growth_day_tasks t WHERE t.actor_id=a AND t.business_id=b AND t.refs && objects
    AND t.task_id=ANY(object_ids)));
 DELETE FROM public.growth_day_tasks WHERE actor_id=a AND business_id=b AND (objects IS NULL OR refs && objects);
END $$;
REVOKE ALL ON FUNCTION public.growth_day_take_stamp(),public.growth_day_receipt(uuid,uuid,uuid),
 public.growth_day_priority(integer,integer),public.growth_day_scope(uuid,uuid,timestamptz),
 public.growth_day_schedule_stamp(),public.growth_day_facts(uuid,uuid,uuid,text),public.growth_day_reconcile(uuid,uuid,uuid,text,date,timestamptz),
 public.growth_day_apply(uuid,jsonb),public.growth_day_read(uuid,uuid,text,date),public.growth_day_erase(uuid,uuid,uuid[])
 FROM PUBLIC,anon,authenticated,service_role;
