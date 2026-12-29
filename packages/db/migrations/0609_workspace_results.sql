-- Local workspace only. No backfill or grants. Reapplying replaces identical definitions.
-- Optional fields preserve existing reads. Disable the local gate and restore prior
-- canvas / schedule summary definitions before rolling the client back.
BEGIN;
SET LOCAL lock_timeout = '5s';

-- Do not trust a parent pointer alone. The original version and both works
-- must still belong to this actor and brand and be readable now.
CREATE OR REPLACE FUNCTION public.growth_work_source(a uuid, b uuid, w uuid)
 RETURNS jsonb
 LANGUAGE sql STABLE
 SET search_path TO 'public', 'pg_temp'
AS $function$
 SELECT jsonb_build_object('title',pr.work_title,'action',o.derivation,'workItemId',pr.id)
 FROM growth_work_origins o
 JOIN opc_businesses biz ON biz.id=b AND biz.actor_id=a AND biz.archived_at IS NULL AND biz.erased_at IS NULL
 JOIN artifact_projects pr ON pr.id=o.parent_work_id AND pr.actor_id=a
 JOIN growth_platform_versions v ON v.id=o.parent_version_id AND v.work_item_id=pr.id AND v.actor_id=a AND v.business_id=b
 WHERE o.work_item_id=w AND o.actor_id=a AND o.business_id=b AND publish_monitor_actor_open(a)
  AND growth_schedule_visible(a,b,w) AND growth_schedule_visible(a,b,pr.id)
  AND growth_platform_allowed(a,v.id)
$function$;

CREATE OR REPLACE FUNCTION public.growth_work_summary(a uuid, b uuid, p_from date, p_schedule boolean)
 RETURNS jsonb
 LANGUAGE plpgsql STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE result jsonb; works jsonb;
BEGIN
 result:=CASE WHEN p_schedule THEN growth_schedule_summary(a,b,p_from) ELSE growth_summary(a,b,p_from,true) END;
 SELECT coalesce(jsonb_agg(jsonb_build_object('workItemId',o.work_item_id,'title',pr.work_title,
  'createdOn',(o.created_at AT TIME ZONE coalesce(result#>>'{stage,timeZone}','UTC'))::date,
  'source',growth_work_source(a,b,o.work_item_id),
  'platforms',ARRAY(SELECT t.platform FROM growth_work_targets t WHERE t.actor_id=a AND t.business_id=b
    AND t.work_item_id=o.work_item_id AND t.active ORDER BY t.platform))
  ORDER BY o.created_at DESC,o.work_item_id),'[]') INTO works
 FROM growth_work_origins o
 JOIN artifact_projects pr ON pr.id=o.work_item_id AND pr.actor_id=a
 JOIN opc_businesses biz ON biz.id=b AND biz.actor_id=a AND biz.archived_at IS NULL AND biz.erased_at IS NULL
 WHERE o.actor_id=a AND o.business_id=b AND o.slot_id IS NULL AND growth_schedule_visible(a,b,o.work_item_id)
  AND NOT EXISTS(SELECT FROM growth_plan_slots l WHERE l.business_id=b AND l.work_item_id=o.work_item_id);
 RETURN result||jsonb_build_object('independentWorks',works);
END $function$;

CREATE OR REPLACE FUNCTION public.growth_schedule_summary(a uuid, b uuid, p_from date)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE result jsonb:=growth_summary(a,b,p_from,true);
BEGIN
 result:=result||jsonb_build_object('calendarReady',EXISTS(SELECT FROM opc_businesses
  WHERE id=b AND actor_id=a AND strategy_version=1 AND archived_at IS NULL AND erased_at IS NULL));
 RETURN jsonb_set(result,'{publications}',(
  SELECT coalesce(jsonb_agg(CASE WHEN s.id IS NOT NULL THEN item || '{"simulationScheduled":true}'::jsonb
   ELSE item END ORDER BY n),'[]')
  FROM jsonb_array_elements(result->'publications') WITH ORDINALITY rows_in(item,n)
  LEFT JOIN growth_publications g ON g.id=(item->>'id')::uuid AND g.actor_id=a AND g.business_id=b
   AND g.simulated AND g.state='pending' AND g.cancel_requested_at IS NULL
  LEFT JOIN growth_target_snapshots s ON s.publication_id=g.id AND s.actor_id=a AND s.business_id=b AND s.kind='schedule'
 ));
END $function$;

CREATE OR REPLACE FUNCTION public.growth_work_canvas(a uuid, b uuid, w uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE prep jsonb:=growth_target_preparation(a,b,w); o growth_work_origins; t growth_work_targets; v growth_platform_versions;
 l growth_strategy_bindings; g growth_goals; body opc_content_versions; cp opc_content_versions;
 item jsonb; info jsonb; shared jsonb; offer jsonb; media jsonb; fields jsonb; details jsonb:='[]'; choices jsonb:='[]';
 live boolean; reopen boolean; same_brand boolean; args jsonb:=jsonb_build_object('businessId',b,'workItemId',w);
BEGIN
 SELECT * INTO STRICT o FROM growth_work_origins WHERE actor_id=a AND business_id=b AND work_item_id=w;
 SELECT current_source_version_id=coalesce(o.working_brand_id,o.brand_version_id) INTO same_brand FROM opc_businesses WHERE id=b;
 reopen:=same_brand AND growth_basis_reopen(a,o.shared_session_id,jsonb_build_object(
   'kind','work_item','projectId',o.account_project_id,'workItemId',w,'audience','shared'));
 IF same_brand AND growth_session_read_source(a,o.shared_session_id) IS NOT NULL THEN
  info:=growth_share_preview(a,args||jsonb_build_object('targetId',NULL));
  SELECT * INTO body FROM opc_content_versions WHERE id=(info->>'bodyId')::uuid;
  SELECT * INTO cp FROM opc_content_versions WHERE id=(info->>'copyId')::uuid;
  shared:=jsonb_build_object('bodyId',body.id,'copyId',cp.id,'bodyVersion',body.version,'copyVersion',cp.version,
    'title',cp.title,'description',cp.body,'body',body.body,'needsRoot',info->'needsRoot','previewHash',info->'previewHash',
    'simulated',coalesce(body.shared_simulated,false) OR coalesce(cp.shared_simulated,false));
 END IF;
 FOR item IN SELECT value FROM jsonb_array_elements(prep->'targets') LOOP
  SELECT * INTO STRICT t FROM growth_work_targets WHERE id=(item->>'targetId')::uuid AND work_item_id=w AND actor_id=a;
  SELECT * INTO v FROM growth_platform_versions WHERE id=t.selected_id AND target_id=t.id AND actor_id=a AND work_item_id=w;
  live:=v.id IS NOT NULL AND growth_platform_allowed(a,v.id) IS TRUE;
  fields:=NULL; offer:=NULL; media:='[]';
  IF live THEN
   fields:=jsonb_build_object('title',v.title,'description',v.description,'body',v.body,'status',v.status,
     'manual',v.manual,'assets',v.assets,'simulated',v.simulated,'outdated',growth_review_fields(v),
     'inherited',ARRAY(SELECT jsonb_object_keys(v.dependencies->'sources')));
   IF shared IS NOT NULL AND growth_position_valid(a,b,t.account_project_id,t.binding_id) THEN
    info:=growth_share_preview(a,args||jsonb_build_object('targetId',t.id));
    offer:=jsonb_build_object('previewHash',info->'previewHash','eligible',info->'eligible');
   END IF;
  END IF;
  IF t.form<>'article' AND growth_session_read_source(a,t.target_session_id) IS NOT NULL
    AND growth_position_valid(a,b,t.account_project_id,t.binding_id) THEN
   SELECT coalesce(jsonb_agg(jsonb_build_object('asset',candidate.ref,'name',candidate.filename)
     ORDER BY candidate.created_at DESC,candidate.id),'[]') INTO media FROM (
    SELECT d.id,d.created_at,d.filename,ref FROM library_documents d
     JOIN library_item_scopes x ON x.document_id=d.id AND x.actor_id=a AND x.business_id=b
     CROSS JOIN LATERAL (SELECT jsonb_build_object('id',d.id,'version',d.content_version,'accessRevision',x.access_revision,
      'order',1,'usage',CASE WHEN t.form='video' THEN 'finished_video' ELSE 'slide' END,'source','library',
      'accountId',t.account_project_id,'platform',t.platform) AS ref) r
    WHERE d.actor_id=a AND growth_media_allowed(t,jsonb_build_array(ref))
    ORDER BY (v.assets @> jsonb_build_array(jsonb_build_object('id',d.id))) DESC,d.created_at DESC,d.id LIMIT 50
   ) candidate;
  END IF;
  details:=details||jsonb_build_array(jsonb_build_object('targetId',t.id,'targetRevision',t.revision,'selectedId',t.selected_id,
    'bindingId',t.binding_id,'goalId',t.goal_id,'content',fields,'offer',offer,'media',media,
    'canFork',growth_fork_published(w,t.id,t.selected_id),
    'canReplaceMedia',NOT live AND growth_platform_text_allowed(a,v.id) IS TRUE,
    'final',coalesce(v.status='final',false),
    'withdraw',(SELECT jsonb_build_object('tryId',id,'revision',revision) FROM growth_tries
     WHERE actor_id=a AND business_id=b AND target_work_item_id=w AND platform=t.platform AND state='accepted')));
 END LOOP;
 FOR l IN SELECT * FROM growth_strategy_bindings WHERE actor_id=a AND business_id=b AND current
   AND platform IN ('instagram','youtube','tiktok','x') AND growth_position_valid(a,b,account_project_id,id) ORDER BY platform LOOP
  SELECT * INTO t FROM growth_work_targets WHERE work_item_id=w AND actor_id=a AND platform=l.platform;
  IF t.active OR t.account_project_id<>l.account_project_id THEN CONTINUE; END IF;
  SELECT * INTO g FROM growth_goals WHERE actor_id=a AND business_id=b AND platform=l.platform
   AND stage_id=coalesce(o.stage_id,(SELECT stage_id FROM growth_plan_slots WHERE work_item_id=w AND state='taken'))
   ORDER BY version DESC LIMIT 1;
  choices:=choices||jsonb_build_array(jsonb_build_object('platform',l.platform,'bindingId',l.id,'goalId',g.id,'form',t.form,
   'targetRevision',coalesce(t.revision,0),'mode',l.mode,'allowed',same_brand AND NOT growth_target_locked(w,l.platform)
    AND (g.id IS NULL OR (g.binding_id IS NOT DISTINCT FROM l.id AND g.weeks<>ARRAY[0,0,0,0]))));
 END LOOP;
 RETURN args||jsonb_build_object('source',growth_work_source(a,b,w),'view',prep,'originalTitle',o.original_title,
  'title',(SELECT work_title FROM artifact_projects WHERE id=w),'primary',o.platform,'form',o.form,'direction',o.direction,
  'shared',shared,'reopenShared',CASE WHEN reopen THEN o.shared_session_id END,'details',details,'choices',choices,
  'receipts',growth_attempts(a,b,w));
END $function$;

REVOKE ALL ON FUNCTION public.growth_work_summary(uuid,uuid,date,boolean),
 public.growth_work_source(uuid,uuid,uuid), public.growth_schedule_summary(uuid,uuid,date),
 public.growth_work_canvas(uuid,uuid,uuid) FROM PUBLIC,anon,authenticated,service_role;
COMMIT;
