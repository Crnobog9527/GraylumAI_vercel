-- Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved.
-- F5b: nullable, no historical backfill. Old reads and first-stage writes remain valid.
-- Managed brands must use the explicit transition after stage one. Repeatable.
-- Recovery: close new writes, retain the guard, history, receipts and redaction.
BEGIN;
SET LOCAL lock_timeout='5s';
ALTER TABLE public.growth_stages ADD COLUMN IF NOT EXISTS transition_basis jsonb
 CHECK (jsonb_typeof(transition_basis)='object' AND octet_length(transition_basis::text)<=16384);

-- Filter all derived numbers for a revoked platform, even after a later reconnect.
CREATE OR REPLACE FUNCTION public.stage_transition_redact()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE a uuid:=OLD.actor_id; b uuid; plat text; ref uuid; posted timestamptz;
BEGIN
 IF TG_TABLE_NAME='social_posts' THEN
  posted:=OLD.posted_at;
  SELECT business_id,platform INTO b,plat FROM social_connections WHERE id=OLD.connection_id AND actor_id=a AND role='own';
 ELSIF TG_TABLE_NAME='growth_requests' THEN
  b:=OLD.business_id;
  UPDATE growth_stages SET transition_basis='{"unavailable":true}'
   WHERE actor_id=a AND business_id=b AND transition_basis->>'requestId'=OLD.request_id::text;
  RETURN NULL;
 ELSE
  b:=OLD.business_id; plat:=OLD.platform;
  IF TG_TABLE_NAME='growth_strategy_bindings' THEN ref:=OLD.id; END IF;
 END IF;
 UPDATE growth_stages s SET transition_basis=jsonb_set(s.transition_basis,ARRAY['rows',plat],'{"unavailable":true}')
 WHERE s.actor_id=a AND s.business_id=b AND s.transition_basis->'rows'->plat?'goalId'
   AND (posted IS NULL OR EXISTS(SELECT FROM growth_stages prev
     WHERE prev.actor_id=a AND prev.business_id=b AND prev.id=(s.transition_basis->>'previousId')::uuid
       AND (posted AT TIME ZONE prev.time_zone)::date BETWEEN prev.starts_on AND prev.starts_on+27))
   AND (ref IS NULL OR s.transition_basis->'rows'->plat->>'bindingId'=ref::text);
 RETURN NULL;
END $$;
CREATE OR REPLACE TRIGGER stage_transition_consent AFTER UPDATE OF consent_read,status,role,business_id,account_project_id ON public.social_connections
 FOR EACH ROW WHEN (OLD.role='own' AND (NOT NEW.consent_read OR NEW.status<>'connected' OR NEW.role<>'own'
 OR OLD.business_id IS DISTINCT FROM NEW.business_id OR OLD.account_project_id IS DISTINCT FROM NEW.account_project_id))
 EXECUTE FUNCTION public.stage_transition_redact();
CREATE OR REPLACE TRIGGER stage_transition_connection BEFORE DELETE ON public.social_connections
 FOR EACH ROW WHEN (OLD.role='own') EXECUTE FUNCTION public.stage_transition_redact();
CREATE OR REPLACE TRIGGER stage_transition_post AFTER UPDATE OF work_erased ON public.social_posts
 FOR EACH ROW WHEN (NEW.work_erased AND NOT OLD.work_erased) EXECUTE FUNCTION public.stage_transition_redact();
CREATE OR REPLACE TRIGGER stage_transition_forget AFTER DELETE ON public.social_posts
 FOR EACH ROW WHEN (NOT OLD.work_erased) EXECUTE FUNCTION public.stage_transition_redact();
CREATE OR REPLACE TRIGGER stage_transition_binding AFTER DELETE ON public.growth_strategy_bindings
 FOR EACH ROW EXECUTE FUNCTION public.stage_transition_redact();
CREATE OR REPLACE TRIGGER stage_transition_request AFTER UPDATE OF deleted ON public.growth_requests
 FOR EACH ROW WHEN (NEW.deleted AND OLD.command='stage_transition') EXECUTE FUNCTION public.stage_transition_redact();

-- N05: round a forecast according to its scale, not each partial week.
CREATE OR REPLACE FUNCTION public.stage_transition_estimate(n numeric)
RETURNS integer LANGUAGE sql IMMUTABLE STRICT SET search_path=public,pg_temp AS $$
 SELECT least(1000000000,greatest(20,round(n/step)*step))::int
 FROM (SELECT CASE WHEN n<1000 THEN 20 WHEN n<20000 THEN 100 ELSE 1000 END step) f
$$;

-- The same history snapshot feeds the readout and the proposal. Only complete
-- own-platform observations are usable for an adjustment. Never copy post text.
CREATE OR REPLACE FUNCTION public.stage_transition_row(d jsonb,g jsonb,link uuid)
RETURNS jsonb LANGUAGE plpgsql IMMUTABLE SET search_path=public,pg_temp AS $$
DECLARE pl text:=g->>'platform'; complete boolean; observed numeric; n numeric; normal numeric[]:='{}';
 typical numeric; baseline numeric; proposed int; target bigint; frequency int; sample int; outliers int:=0;
BEGIN
 SELECT sum(x::int) INTO target FROM jsonb_array_elements_text(g->'weeks') x;
 SELECT count(*)>0 AND bool_and(coalesce(c->>'status'='connected' AND (c->>'consentRead')::boolean AND
    (c->>'readThrough')::date >= (d#>>'{stage,endExclusive}')::date-1,false))
 INTO complete FROM jsonb_array_elements(d->'connections') c WHERE c->>'platform'=pl;
 complete:=complete AND NOT EXISTS(SELECT FROM jsonb_array_elements((d->'undated')||(d->'waiting')) w WHERE w->>'platform'=pl);
 FOR n IN SELECT (p->>'reach')::numeric FROM jsonb_array_elements(d->'posts') WITH ORDINALITY t(p,i)
    WHERE p->>'platform'=pl ORDER BY i LOOP
  IF n IS NULL THEN complete:=false; CONTINUE; END IF;
  observed:=coalesce(observed,0)+n;
  IF cardinality(normal)>=3 AND n>=3000 THEN
   SELECT percentile_cont(0.5) WITHIN GROUP(ORDER BY x) INTO typical FROM unnest(normal) x;
   IF typical>0 AND n>=5*typical THEN outliers:=outliers+1; CONTINUE; END IF;
  END IF;
  normal:=array_append(normal,n);
  IF cardinality(normal)>6 THEN normal:=normal[2:7]; END IF;
 END LOOP;
 sample:=cardinality(normal);
 typical:=NULL;
 frequency:=CASE pl WHEN 'youtube' THEN 2 WHEN 'x' THEN 8 ELSE 12 END;
 -- The confirmed four-week target includes previous adjustments. Long-range
 -- estimates never become new four-week goals without an explicit decision.
 baseline:=CASE WHEN (d#>>'{stage,number}')::int=1 THEN stage_transition_estimate(target*1.15)
    ELSE least(1000000000,greatest(10,round(target::numeric/10)*10)) END;
 IF complete AND sample>=3 THEN
  SELECT percentile_cont(0.5) WITHIN GROUP(ORDER BY x) INTO typical FROM unnest(normal) x;
  IF typical>0 THEN proposed:=stage_transition_estimate(typical*frequency*1.15/1.1); END IF;
 END IF;
 RETURN jsonb_build_object('goalId',g->'id','bindingId',link,'target',target,
  'actual',CASE WHEN complete THEN coalesce(observed,0) ELSE observed END,'complete',complete,
  'sample',sample,'outliers',outliers,'typical',typical,'baseline',baseline,'suggested',proposed,'frequency',frequency);
END $$;

CREATE OR REPLACE FUNCTION public.stage_transition_detail(a uuid,b uuid,sid uuid)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE s growth_stages:=stage_history_scope(a,b,sid); d jsonb:=stage_history_detail(a,b,sid);
 following growth_stages; rows jsonb:='{}'; g jsonb; link uuid; meta jsonb; token text; pl text;
BEGIN
 SELECT * INTO following FROM growth_stages WHERE actor_id=a AND business_id=b AND number=s.number+1;
 IF following.id IS NULL AND s.number<100 AND (d#>>'{stage,ended}')::boolean AND NOT EXISTS(
   SELECT FROM growth_stages WHERE business_id=b AND number>s.number)
   AND EXISTS(SELECT FROM opc_businesses WHERE actor_id=a AND id=b AND strategy_version=1)
 THEN
  FOR g IN SELECT v FROM jsonb_array_elements(d->'goals') v WHERE v->'current'='true'
    AND EXISTS(SELECT FROM jsonb_array_elements_text(v->'weeks') x WHERE x::int>0) LOOP
   pl:=g->>'platform';
   SELECT l.id INTO link FROM growth_strategy_bindings l
    WHERE l.business_id=b AND l.actor_id=a AND l.platform=pl AND growth_position_valid(a,b,l.account_project_id,l.id);
   rows:=rows||jsonb_build_object(pl,stage_transition_row(d,g,link));
  END LOOP;
  token:=encode(sha256(convert_to(jsonb_build_array(a,d-'asOf',rows)::text,'utf8')),'hex');
 END IF;
 meta:=jsonb_build_object('previous',s.transition_basis,'nextId',following.id,'nextRequest',following.transition_basis->'requestId',
  'options',rows,'previewHash',token);
 RETURN d||jsonb_build_object('transition',meta);
END $$;

-- Apply only explicit new items through the F4 plan validator and writer. The
-- change record supports undoing those additions without dropping the stage.
CREATE OR REPLACE FUNCTION public.stage_transition_plan(a uuid,b uuid,sid uuid,req uuid,items jsonb)
RETURNS uuid[] LANGUAGE plpgsql SET search_path=public,pg_temp AS $$
DECLARE changes jsonb:='[]'; item jsonb; v jsonb; prev jsonb; curr jsonb; sl growth_plan_slots;
 ids uuid[]:='{}'; key_id uuid; platforms text[]; accounts uuid[]; versions uuid[];
BEGIN
 IF items='null' THEN RETURN ids; END IF;
 IF jsonb_typeof(items) IS DISTINCT FROM 'array' OR jsonb_array_length(items) NOT BETWEEN 1 AND 100
 THEN PERFORM growth_refuse('GROWTH_INPUT_INVALID'); END IF;
 FOR item IN SELECT * FROM jsonb_array_elements(items) LOOP
  IF jsonb_typeof(item) IS DISTINCT FROM 'object' OR item-ARRAY['plannedOn','title','platforms']<>'{}'
    OR jsonb_typeof(item->'title') IS DISTINCT FROM 'string'
  THEN PERFORM growth_refuse('GROWTH_INPUT_INVALID'); END IF;
  key_id:=gen_random_uuid();
  ids:=array_append(ids,key_id);
  changes:=changes||jsonb_build_object('slotId',key_id,'op','add','revision',0,
    'slot',item||jsonb_build_object('direction',NULL,'reminderEnabled',true));
 END LOOP;
 -- Undo reads the change in slot-id order and verifies the identical set.
 ids:=ARRAY(SELECT x FROM unnest(ids) x ORDER BY x);
 v:=growth_plan_preview(a,jsonb_build_object('businessId',b,'stageId',sid,'revision',1,'planRevision',0,'changes',changes));
 prev:=v->'basis';
 FOR sl IN SELECT (jsonb_populate_record(NULL::growth_plan_slots,value)).* FROM jsonb_each(v->'targets') ORDER BY key LOOP
  PERFORM growth_plan_write_slot(a,b,sid,sl);
 END LOOP;
 UPDATE growth_stages SET plan_revision=1 WHERE id=sid;
 platforms:=ARRAY(SELECT jsonb_object_keys(prev->'bindings'));
 curr:=growth_plan_scope(growth_plan_snapshot(a,b,sid,ids,NULL),platforms);
 accounts:=ARRAY(SELECT (value->>'account')::uuid FROM jsonb_each(prev->'bindings'));
 versions:=ARRAY(SELECT (prev->>'position')::uuid UNION SELECT (value->>'source')::uuid FROM jsonb_each(prev->'bindings'));
 INSERT INTO growth_plan_changes(actor_id,business_id,stage_id,request_id,kind,applied_on,zone,slots,works,
   trials,publications,accounts,versions,withdrawn,before_state,after_state)
 VALUES(a,b,sid,req,'plan',(v->>'today')::date,v->>'zone',ids,'{}','{}','{}',accounts,versions,'{}',prev,curr);
 RETURN ids;
END $$;

CREATE OR REPLACE FUNCTION public.stage_transition_confirm(a uuid,p jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE b uuid:=(p->>'businessId')::uuid; sid uuid:=(p->>'stageId')::uuid; req uuid:=(p->>'requestId')::uuid;
 s growth_stages; d jsonb; meta jsonb; prior jsonb; done jsonb; today date; starts date; pos uuid;
 pl text; pick jsonb; opt jsonb; mode text; total int; goals jsonb:='[]'; frozen jsonb:='{}'; deps uuid[];
 result jsonb; next_id uuid; slots uuid[]; link growth_strategy_bindings; keys text[]:=ARRAY[
  'businessId','stageId','requestId','number','timeZone','today','previewHash','startsOn','choices','plan'];
BEGIN
 IF jsonb_typeof(p) IS DISTINCT FROM 'object' OR octet_length(p::text)>200000 OR p-keys<>'{}' OR NOT p?&keys
  OR b IS NULL OR sid IS NULL OR req IS NULL OR jsonb_typeof(p->'choices') IS DISTINCT FROM 'object'
  OR coalesce(p->>'startsOn','') !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$' OR NOT pg_input_is_valid(p->>'startsOn','date')
 THEN PERFORM growth_refuse('GROWTH_INPUT_INVALID'); END IF;
 PERFORM growth_position_lock(a,b);
 PERFORM report_membership_check(a);
 done:=growth_begin(a,p,'stage_transition');
 s:=stage_history_scope(a,b,sid);
 SELECT current_source_version_id INTO pos FROM opc_businesses WHERE id=b AND actor_id=a AND strategy_version=1;
 IF pos IS NULL THEN PERFORM growth_refuse('GROWTH_POSITIONING_REQUIRED'); END IF;
 IF done IS NOT NULL THEN
  IF NOT EXISTS(SELECT FROM growth_stages WHERE id=(done->>'stageId')::uuid AND actor_id=a AND business_id=b AND number=s.number+1)
   THEN PERFORM growth_refuse('GROWTH_NOT_FOUND'); END IF;
  RETURN done;
 END IF;
 PERFORM id FROM growth_strategy_bindings WHERE actor_id=a AND business_id=b AND current ORDER BY id FOR SHARE;
 -- Refresh and consent changes lock the connection before writing derived records.
 PERFORM id FROM social_connections WHERE actor_id=a AND business_id=b AND role='own' ORDER BY id FOR SHARE;
 PERFORM id FROM growth_stages WHERE actor_id=a AND business_id=b ORDER BY id FOR UPDATE;
 PERFORM id FROM growth_goals WHERE stage_id=sid ORDER BY id FOR SHARE;
 PERFORM id FROM growth_plan_slots WHERE stage_id=sid ORDER BY id FOR SHARE;
 PERFORM id FROM growth_tries WHERE actor_id=a AND business_id=b ORDER BY id FOR SHARE;
 PERFORM id FROM growth_publications WHERE actor_id=a AND business_id=b ORDER BY id FOR SHARE;
 d:=stage_transition_detail(a,b,sid);
 meta:=d->'transition';
 IF meta->>'nextId' IS NOT NULL THEN
  RETURN jsonb_build_object('stageId',meta->'nextId','created',false);
 END IF;
 today:=(clock_timestamp() AT TIME ZONE s.time_zone)::date;
 starts:=(p->>'startsOn')::date;
 IF s.number>=100 OR today<s.starts_on+28 OR starts NOT BETWEEN today AND today+60 OR p->'number' IS DISTINCT FROM to_jsonb(s.number+1)
  OR p->'timeZone' IS DISTINCT FROM to_jsonb(s.time_zone) OR p->'today' IS DISTINCT FROM to_jsonb(today)
  OR meta->>'previewHash' IS NULL OR p->'previewHash' IS DISTINCT FROM meta->'previewHash'
 THEN PERFORM growth_refuse('GROWTH_VERSION_CONFLICT'); END IF;
 deps:=ARRAY[sid,pos];
 IF (p->'choices')-ARRAY(SELECT jsonb_object_keys(meta->'options'))<>'{}'
 THEN PERFORM growth_refuse('GROWTH_GOAL_INVALID'); END IF;
 FOR pl,opt IN SELECT * FROM jsonb_each(meta->'options') LOOP
  pick:=p->'choices'->pl; mode:=pick->>'mode';
  IF mode IS NULL OR mode NOT IN ('keep','suggested','custom','omit') OR
    (mode='custom' AND (pick-ARRAY['mode','total']<>'{}' OR jsonb_typeof(pick->'total') IS DISTINCT FROM 'number'
       OR (pick->>'total') !~ '^[0-9]{1,10}$')) OR (mode<>'custom' AND pick-'mode'<>'{}')
  THEN PERFORM growth_refuse('GROWTH_GOAL_INVALID'); END IF;
  -- An expired read grant cannot be used to re-create a previously redacted summary.
  IF EXISTS(SELECT FROM social_connections c WHERE c.actor_id=a AND c.business_id=b AND c.role='own'
    AND c.platform=pl AND NOT c.consent_read)
  THEN frozen:=frozen||jsonb_build_object(pl,jsonb_build_object('unavailable',true));
  ELSE frozen:=frozen||jsonb_build_object(pl,opt||pick); END IF;
  IF mode='omit' THEN CONTINUE; END IF;
  SELECT * INTO link FROM growth_strategy_bindings WHERE id=(opt->>'bindingId')::uuid AND actor_id=a AND business_id=b AND current;
  IF NOT FOUND THEN PERFORM growth_refuse('GROWTH_POSITIONING_REQUIRED'); END IF;
  deps:=deps||ARRAY[link.account_project_id,link.effective_version_id,link.root_version_id,link.base_version_id];
  IF mode='custom' AND (pick->>'total')::bigint>1000000000 THEN PERFORM growth_refuse('GROWTH_GOAL_INVALID'); END IF;
  total:=CASE mode WHEN 'custom' THEN (pick->>'total')::int WHEN 'keep' THEN (opt->>'baseline')::int ELSE (opt->>'suggested')::int END;
  IF total IS NULL OR total%10<>0 THEN PERFORM growth_refuse('GROWTH_GOAL_INVALID'); END IF;
  goals:=goals||jsonb_build_object('platform',pl,'bindingId',link.id,'positioningVersionId',pos,
   'weeks',growth_plan_weeks(ARRAY[0,0,0,0],total,1),'expectedVersion',0,
   'source',CASE mode WHEN 'custom' THEN 'user' WHEN 'suggested' THEN 'own_history' ELSE 'suggested' END);
 END LOOP;
 IF goals='[]' THEN PERFORM growth_refuse('GROWTH_GOAL_INVALID'); END IF;
 result:=growth_plan_apply_goals(a,jsonb_build_object('businessId',b,'stage',jsonb_build_object(
  'number',s.number+1,'startsOn',starts,'timeZone',s.time_zone,'expectedRevision',0),'goals',goals),true);
 next_id:=(result->>'stageId')::uuid;
 slots:=stage_transition_plan(a,b,next_id,req,p->'plan');
 prior:=jsonb_build_object('requestId',req,'previousId',sid,'revision',s.revision,'planRevision',s.plan_revision,
  'asOf',d->'asOf','version',1,'rows',frozen,'items',cardinality(slots));
 UPDATE growth_stages SET transition_basis=prior WHERE id=next_id;
 done:=growth_done(a,p,'stage_transition',jsonb_build_object('stageId',next_id,'created',true));
 UPDATE growth_requests SET durable=true,object_ids=array_remove(deps||next_id||slots,NULL)
 WHERE actor_id=a AND request_id=req;
 RETURN done;
END $$;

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
 -- The v1 entry still supports the first stage, existing stages and legacy brands.
 IF managed AND (p#>>'{stage,number}')::int>1 AND NOT EXISTS(
  SELECT FROM growth_stages WHERE actor_id=a AND business_id=b AND number=(p#>>'{stage,number}')::int)
 THEN PERFORM growth_refuse('GROWTH_VERSION_CONFLICT'); END IF;
 RETURN growth_done(a,p,'accept_goals',growth_plan_apply_goals(a,p,managed));
END $function$;

REVOKE ALL ON FUNCTION public.stage_transition_redact(),public.stage_transition_estimate(numeric),
 public.stage_transition_row(jsonb,jsonb,uuid),public.stage_transition_plan(uuid,uuid,uuid,uuid,jsonb),
 public.stage_transition_detail(uuid,uuid,uuid),public.stage_transition_confirm(uuid,jsonb)
 FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.stage_transition_detail(uuid,uuid,uuid),public.stage_transition_confirm(uuid,jsonb)
 TO service_role;
COMMIT;
