-- AVATAR-VIDEO: local simulation only. A preparation alone never authorizes dispatch.
-- Additive for 0572 readers. On failure roll back the transaction. Keep existing
-- receipts and results on application rollback, repair definitions forward.
BEGIN;
SET LOCAL lock_timeout='5s';
ALTER TABLE public.avatar_video_preparations
 ADD COLUMN IF NOT EXISTS simulation_state text NOT NULL DEFAULT 'idle'
   CHECK (simulation_state IN ('idle','running','completed','failed','manual')),
 ADD COLUMN IF NOT EXISTS simulation_started_at timestamptz,
 ADD COLUMN IF NOT EXISTS simulation_seconds integer CHECK (simulation_seconds>0);

-- One explicit claim after rechecking the same owner's selection. A lost response
-- never permits another dispatch. The caller may only poll or refer for review.
CREATE OR REPLACE FUNCTION public.avatar_video_simulation(
 p_actor uuid, p_request uuid, p_action text, p_seconds integer DEFAULT NULL
) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $fn$
DECLARE job avatar_video_preparations; claimed boolean:=false;
BEGIN
 IF p_action IS NULL OR p_action NOT IN ('claim','read','completed','failed','recover')
    OR (p_action='completed')<>(p_seconds IS NOT NULL) OR p_seconds<=0 THEN
   RAISE EXCEPTION 'AVATAR_SIMULATION_INVALID' USING ERRCODE='22023';
 END IF;
 PERFORM 1 FROM profiles WHERE id=p_actor AND status='active' AND is_deleted::text='false'
   FOR SHARE;
 IF NOT FOUND THEN RAISE EXCEPTION 'AVATAR_DENIED' USING ERRCODE='42501'; END IF;
 SELECT * INTO job FROM avatar_video_preparations WHERE actor_id=p_actor AND request_id=p_request;
 IF NOT FOUND THEN RAISE EXCEPTION 'AVATAR_SIMULATION_MISSING' USING ERRCODE='PT404'; END IF;
 IF p_action='claim' AND job.simulation_state='idle' THEN
   -- The prepare RPC locks the active profile and requires Pro/Gold only at admission.
   -- Completing an existing job must remain possible after a membership downgrade.
   PERFORM avatar_video_prepare(p_actor,p_request,job.work_item_id,job.version_id,job.avatar_kind,job.quality,job.aspect);
 END IF;
 SELECT * INTO job FROM avatar_video_preparations WHERE actor_id=p_actor AND request_id=p_request FOR UPDATE;
 IF NOT FOUND THEN RAISE EXCEPTION 'AVATAR_SIMULATION_MISSING' USING ERRCODE='PT404'; END IF;
 IF job.simulation_state='idle' AND p_action='claim' THEN
   UPDATE avatar_video_preparations SET simulation_state='running',simulation_started_at=clock_timestamp()
     WHERE actor_id=p_actor AND request_id=p_request RETURNING * INTO job;
   claimed:=true;
 ELSIF job.simulation_state='running' AND (p_action IN ('completed','failed')
     OR (p_action='recover' AND job.simulation_started_at<=clock_timestamp()-interval '24 hours')) THEN
   UPDATE avatar_video_preparations SET simulation_state=CASE WHEN p_action='recover' THEN 'manual' ELSE p_action END,
     simulation_seconds=p_seconds WHERE actor_id=p_actor AND request_id=p_request RETURNING * INTO job;
 END IF;
 RETURN jsonb_build_object('state',job.simulation_state,'claimed',claimed,'startedAt',job.simulation_started_at,
   'seconds',job.simulation_seconds,'rate',job.credits_per_second,'estimatedSeconds',job.estimated_seconds);
END $fn$;
REVOKE ALL ON FUNCTION public.avatar_video_simulation(uuid,uuid,text,integer) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.avatar_video_simulation(uuid,uuid,text,integer) TO service_role;
COMMIT;
