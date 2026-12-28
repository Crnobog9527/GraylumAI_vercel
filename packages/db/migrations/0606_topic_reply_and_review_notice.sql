-- T-508: compatible with prior callers, no signature or data changes. Repeatable.
-- Restore by reapplying both preceding function definitions. Saved versions remain readable.
CREATE OR REPLACE FUNCTION public.opc_content_from_turn(p_actor_id uuid, p_work_item_id uuid, p_request_id uuid, p_expected_version bigint, p_kind text, p_status text, p_turn_id bigint, p_source_content_id uuid DEFAULT NULL::uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE scoped growth_work_origins; approved growth_platform_versions; i opc_items;s runtime_sessions;t turns;c opc_content_versions;n bigint;source opc_content_versions;body text;frozen uuid;
  head turns;step turns;chain bigint[];k integer;
  sections text[]; story_body text;
  story_heading constant text:='(?n)^[[:blank:]]*(?:#{1,6}[[:blank:]]+(?:\*\*)?|\*\*)分镜(?:表|脚本)?[：:]?(?:\*\*)?[：:]?[[:blank:]]*\r?$';
  edit_heading constant text:='(?n)^[[:blank:]]*(?:#{1,6}[[:blank:]]+(?:\*\*)?|\*\*)剪辑建议[：:]?(?:\*\*)?[：:]?[[:blank:]]*\r?$';
BEGIN
 SELECT * INTO scoped FROM growth_work_origins o WHERE o.actor_id=p_actor_id AND o.work_item_id=p_work_item_id;
 IF FOUND THEN
  IF p_request_id IS NULL OR current_setting('graylum.shared_save',true) IS DISTINCT FROM p_request_id::text
   OR p_kind IS DISTINCT FROM (CASE WHEN scoped.form='video' THEN 'script' ELSE 'brief' END)
   THEN RAISE EXCEPTION 'OPC_CONTENT_BINDING' USING ERRCODE='42501'; END IF;
  IF p_kind<>'script' OR NOT EXISTS(SELECT FROM turns tr WHERE tr.actor_id=p_actor_id
    AND tr.id=p_turn_id AND tr.session_id=scoped.shared_session_id AND tr.delivered AND tr.charged_credits=0
    AND tr.reserved_credits=0 AND tr.policy->>'brandId'=coalesce(scoped.working_brand_id,scoped.brand_version_id)::text AND tr.policy->>'simulation'='shared-script-v1')
    THEN RAISE EXCEPTION 'OPC_CONTENT_BINDING'; END IF;
 END IF;
 PERFORM opc_assert_business_writable(p_actor_id,jsonb_build_object('workItemId',p_work_item_id));
 IF EXISTS(SELECT 1 FROM opc_content_versions WHERE actor_id=p_actor_id AND request_id=p_request_id AND kind=p_kind AND erased_at IS NOT NULL) THEN RAISE EXCEPTION 'CONTENT_ERASED' USING ERRCODE='42501'; END IF;
 PERFORM bill2_actor(p_actor_id);
 SELECT wi.* INTO i FROM opc_items wi JOIN artifact_projects p ON p.id=wi.work_item_id WHERE wi.work_item_id=p_work_item_id AND p.actor_id=p_actor_id;
 -- The session first, then the turn (turn_open's order): a delete that marked this conversation is seen below, one that waits
 -- sees the version committed and cleans it (opc_work_result_turn).
 SELECT * INTO s FROM runtime_sessions WHERE actor_id=p_actor_id AND scope=jsonb_build_object('kind','work_item','projectId',i.account_project_id,'workItemId',i.work_item_id)||CASE WHEN scoped.work_item_id IS NULL THEN '{}'::jsonb ELSE jsonb_build_object('audience','shared') END
   AND (scoped.work_item_id IS NULL OR id=scoped.shared_session_id) FOR SHARE;
 SELECT * INTO t FROM turns WHERE actor_id=p_actor_id AND id=p_turn_id AND session_id=s.id FOR UPDATE;
 IF i.work_item_id IS NULL OR t.id IS NULL OR t.kind<>'chat' OR t.close_kind IS DISTINCT FROM 'completed'
   OR NOT opc_content_turn_available(p_actor_id,p_turn_id) THEN RAISE EXCEPTION 'OPC_CONTENT_DENIED';END IF;
 -- BILL-ACTUAL (Owner 12-08, option B): a reply cut where the balance ran out and the replies that continued it (policy.continueOf,
 -- each checked by turn_open: same conversation, only a cut reply, no later reply delivered) are one reply. Saved from any of them,
 -- the whole chain is saved: back to the first cut reply, then forward through each continuation delivered in this conversation,
 -- while the one before it was cut (a refused attempt in between delivered nothing and is skipped). Joined as written, as the
 -- model was given them (history.ts); the first reply's frozen sources stand for the chain. A turn outside a chain is itself alone.
 head:=t;
 FOR k IN 1..50 LOOP
  EXIT WHEN jsonb_typeof(head.policy->'continueOf') IS DISTINCT FROM 'number';
  SELECT * INTO step FROM turns WHERE actor_id=p_actor_id AND id=(head.policy->>'continueOf')::bigint AND session_id=s.id AND kind='chat'
   AND close_kind='completed' AND delivered AND failure_code='turn_balance_cut';
  EXIT WHEN step.id IS NULL;
  head:=step;
 END LOOP;
 chain:=ARRAY[head.id];step:=head;
 FOR k IN 1..50 LOOP
  EXIT WHEN step.failure_code IS DISTINCT FROM 'turn_balance_cut';
  SELECT * INTO step FROM turns WHERE actor_id=p_actor_id AND session_id=s.id AND kind='chat' AND policy->>'continueOf'=step.id::text
   AND close_kind='completed' AND delivered ORDER BY id LIMIT 1;
  EXIT WHEN step.id IS NULL;
  chain:=chain||step.id;
 END LOOP;
 SELECT string_agg(part,'' ORDER BY ord) INTO body FROM (
  SELECT x.ord,string_agg(m.content,E'\n\n' ORDER BY m.seq) part
  FROM unnest(chain) WITH ORDINALITY x(id,ord) JOIN session_messages m ON m.session_id=s.id AND m.turn_id=x.id AND m.role='assistant' AND m.visible
  GROUP BY x.ord) parts;
 IF p_kind NOT IN ('brief','script','storyboard','editing') OR p_status NOT IN ('draft','final') OR char_length(coalesce(body,'')) NOT BETWEEN 1 AND 20000 THEN RAISE EXCEPTION 'OPC_CONTENT_INVALID';END IF;
 -- A storyboard reads the script, editing the storyboard, as supplied to the turn that wrote it (policy.workSource; of a chain, its first).
 IF p_kind IN ('storyboard','editing') THEN
  frozen:=CASE WHEN head.policy#>>'{workSource,kind}'=CASE p_kind WHEN 'storyboard' THEN 'script' ELSE 'storyboard' END THEN (head.policy#>>'{workSource,contentId}')::uuid END;
  -- CONTENT-CONVERSATION-2 (0541): a topic-window turn was given its sources as a list (opc_work_check); the one of the kind this
  -- save needs is the frozen source. The single workSource of a turn that chose a derived method is read as before.
  frozen:=coalesce((SELECT (e->>'contentId')::uuid FROM jsonb_array_elements(CASE WHEN jsonb_typeof(head.policy->'workSources')='array' THEN head.policy->'workSources' ELSE '[]'::jsonb END) e
   WHERE e->>'kind'=CASE p_kind WHEN 'storyboard' THEN 'script' ELSE 'storyboard' END LIMIT 1),frozen);
  -- Parse standalone section headings only after joining continuations. Never infer intent from the user message.
  IF head.policy ? 'workSources' AND body ~ story_heading AND body ~ edit_heading THEN
    -- A storyboard can itself contain a "分镜表" subheading. Keep it and any storyboard references in the advice.
    sections:=regexp_split_to_array(body,edit_heading);
    IF cardinality(sections)<>2 OR sections[1] !~ story_heading THEN RAISE EXCEPTION 'OPC_CONTENT_INVALID'; END IF;
    story_body:=btrim(substr(sections[1],regexp_instr(sections[1],story_heading,1,1,1)),E' \n\t\r');
    body:=CASE p_kind WHEN 'storyboard' THEN story_body ELSE btrim(sections[2],E' \n\t\r') END;
    IF story_body='' OR body='' THEN
     RAISE EXCEPTION 'OPC_CONTENT_INVALID';
    END IF;
    IF p_kind='editing' THEN
     -- No fallback to a storyboard from before this reply. Replaying a request keeps its original version.
     SELECT v.id INTO frozen FROM opc_content_versions v
      WHERE v.actor_id=p_actor_id AND v.work_item_id=p_work_item_id AND v.kind='storyboard'
       AND v.turn_id=ANY(chain) AND v.body=story_body AND v.erased_at IS NULL
      ORDER BY (v.id=(SELECT e.source_content_id FROM opc_content_versions e
       WHERE e.actor_id=p_actor_id AND e.request_id=p_request_id AND e.kind='editing')) DESC, v.version DESC LIMIT 1;
    END IF;
  END IF;
  IF p_source_content_id IS NULL THEN p_source_content_id:=frozen;
  ELSIF p_source_content_id IS DISTINCT FROM frozen THEN RAISE EXCEPTION 'OPC_CONTENT_SOURCE';
  END IF;
  IF p_source_content_id IS NULL OR NOT opc_content_allowed(p_actor_id,p_source_content_id) THEN RAISE EXCEPTION 'OPC_CONTENT_SOURCE';END IF;
 END IF;
 SELECT * INTO c FROM opc_content_versions WHERE actor_id=p_actor_id AND request_id=p_request_id AND kind=p_kind;
 IF FOUND THEN
  IF c.work_item_id<>p_work_item_id OR c.turn_id IS DISTINCT FROM p_turn_id OR c.status<>p_status OR c.source_content_id IS DISTINCT FROM p_source_content_id OR c.version<>p_expected_version+1 THEN RAISE EXCEPTION 'OPC_REQUEST_CONFLICT';END IF;
 ELSE
  IF p_kind IN ('script','storyboard','editing') AND opc_item_content_type(p_work_item_id)<>'video' THEN RAISE EXCEPTION 'OPC_VIDEO_TYPE_REQUIRED';END IF;
  SELECT coalesce(max(version),0) INTO n FROM opc_content_versions WHERE work_item_id=p_work_item_id AND kind=p_kind;
  IF n<>p_expected_version THEN RAISE EXCEPTION 'OPC_VERSION_CONFLICT';END IF;
  IF p_source_content_id IS NOT NULL THEN SELECT * INTO source FROM opc_content_versions WHERE id=p_source_content_id AND work_item_id=p_work_item_id;IF source.id IS NULL THEN RAISE EXCEPTION 'OPC_CONTENT_SOURCE';END IF;END IF;
  INSERT INTO opc_content_versions(actor_id,work_item_id,kind,version,status,body,source_content_id,turn_actor_id,turn_id,request_id,shared_brand_id,shared_simulated)
   VALUES(p_actor_id,p_work_item_id,p_kind,n+1,p_status,body,p_source_content_id,p_actor_id,p_turn_id,p_request_id,coalesce(scoped.working_brand_id,scoped.brand_version_id),
     CASE WHEN scoped.work_item_id IS NOT NULL THEN true END) RETURNING * INTO c;
 END IF;
 RETURN jsonb_build_object('id',c.id,'kind',c.kind,'version',c.version,'status',c.status,'body',c.body);
END $function$;

CREATE OR REPLACE FUNCTION public.publish_monitor_reviews(a uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
BEGIN
 PERFORM publish_monitor_actor(a);
 RETURN coalesce((SELECT jsonb_agg(v ORDER BY v->>'createdAt' DESC) FROM (
  SELECT jsonb_build_object('id',r.id,'periodStart',r.period_start,'status',r.status,'skipReason',r.skip_reason,
   'createdAt',r.created_at,'sessionId',r.runtime_session_id,'executionId',r.turn_id::text,
   'cadence',r.cadence,'businessName',b.name,
   -- The body is the turn's saved assistant message; a deleted conversation or an erasing account shows nothing.
   'body',CASE WHEN r.status='completed' AND r.turn_id IS NOT NULL AND s.id IS NOT NULL AND s.content_deleted_at IS NULL AND s.erased_at IS NULL
      AND r.pack IS NOT NULL AND publish_monitor_pack_visible(a,r.pack) THEN
     (SELECT m.content FROM session_messages m WHERE m.session_id=s.id AND m.turn_id=r.turn_id AND m.role='assistant'
       AND m.deleted_at IS NULL ORDER BY m.seq DESC LIMIT 1)
    END,
   -- The numeric table comes only from the host's code-computed result saved with the review. Model text is never parsed into it.
   'tables',CASE WHEN r.status='completed' AND r.turn_id IS NOT NULL AND r.pack IS NOT NULL AND s.content_deleted_at IS NULL AND s.erased_at IS NULL
      AND publish_monitor_pack_visible(a,r.pack) THEN r.pack->'review'
 END,
   'notice',CASE WHEN r.status='completed' THEN pfx.v||'复盘已生成'
    WHEN r.status='claimed' AND t.close_kind='completed' AND t.delivered AND t.settlement='pending' THEN pfx.v||'复盘已生成，费用正在核对。'
    WHEN r.skip_reason='BALANCE_LOW' THEN '余额不足，未复盘'
    WHEN r.skip_reason='RUNTIME_INTERRUPTED' THEN CASE
     WHEN t.settlement='done' AND NOT t.delivered AND t.charged_credits=0 THEN pfx.v||'复盘生成中断，未扣积分。'
     WHEN t.id IS NULL OR t.settlement='done' THEN pfx.v||'复盘生成中断，已用积分按实际结算，未用部分已退回。'
     ELSE pfx.v||'复盘生成中断，费用正在核对；核对后退回未用部分。' END
    WHEN r.skip_reason='RUNTIME_ENDED' THEN CASE WHEN r.cadence='weekly' THEN '本周复盘生成未完成，这一周已结束，下周会正常安排。'
     ELSE pfx.v||'复盘生成未完成，这一期已结束，下一期会正常安排。' END END) v
  FROM social_review_runs r LEFT JOIN runtime_sessions s ON s.id=r.runtime_session_id AND s.actor_id=a
  LEFT JOIN opc_businesses b ON b.id=r.business_id AND b.actor_id=a
  CROSS JOIN LATERAL (SELECT CASE r.cadence WHEN 'monthly' THEN '本月' WHEN 'quarterly' THEN '本季度' WHEN 'chat' THEN '这次' ELSE '本周' END v) pfx
  LEFT JOIN turns t ON t.id=r.turn_id AND t.actor_id=a
  WHERE r.actor_id=a AND NOT (r.status='completed' AND r.turn_id IS NULL) ORDER BY r.created_at DESC LIMIT 52) q),'[]'::jsonb);
END $function$;
