-- GROWTH-LOOP: recheck the finalized source inside the write, after the brand lock.
-- No data changes. To roll back, restore the previous function body and its service-only grants.
CREATE OR REPLACE FUNCTION public.growth_accept_goals(a uuid, p jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE done jsonb:=growth_begin(a,p,'accept_goals'); b uuid:=(p->>'businessId')::uuid; st jsonb:=p->'stage'; s growth_stages; today date;
 starts date:=(st->>'startsOn')::date; tz text:=st->>'timeZone'; open_week integer; g jsonb; old growth_goals; w integer[]; positioning uuid; made jsonb:='[]';
BEGIN
 IF done IS NOT NULL THEN RETURN done; END IF;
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
  INSERT INTO growth_goals(actor_id,business_id,stage_id,platform,version,weeks,source,positioning_version_id)
  VALUES(a,b,s.id,g->>'platform',coalesce(old.version,0)+1,w,g->>'source',positioning) RETURNING * INTO old;
  made:=made||jsonb_build_object('id',old.id,'platform',old.platform,'version',old.version);
 END LOOP;
 RETURN growth_done(a,p,'accept_goals',jsonb_build_object('stageId',s.id,'revision',s.revision,'goals',made));
END $function$;
REVOKE ALL ON FUNCTION public.growth_accept_goals(uuid,jsonb) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.growth_accept_goals(uuid,jsonb) TO service_role;
