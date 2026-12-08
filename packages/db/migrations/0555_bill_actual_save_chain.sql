-- 0555 BILL-ACTUAL PR-2b (Owner 2026-12-08, "内容对话中断后的保存选 B"): in a content conversation, a reply cut where the balance
-- ran out and the replies that continued it after a top-up are saved as one. opc_content_from_turn, given any turn of such a chain,
-- saves the whole chain's text in order, and a storyboard or editing advice reads the sources the first reply was given (a
-- continuation carries none, so it was refused with OPC_CONTENT_SOURCE before). The chain is read from what turn_open (0554)
-- checked when each continuation opened: policy.continueOf names a reply of the same conversation cut where the balance ran out
-- (failure_code turn_balance_cut, delivered), with no later reply delivered; only delivered completed continuations join it.
--
-- Compatibility: a turn outside a chain (every turn before 0554, every reply not cut) saves exactly what it saved before: its own
-- assistant messages, its own sources. The function's signature, grants and errors are unchanged; the application is unchanged.
-- Repeatable: one whole CREATE OR REPLACE (copied from packages/db/functions and edited there, no text patch).
-- Recovery: re-apply packages/db/functions/opc/opc_content_from_turn.sql as of 0554; versions already saved keep their body.

BEGIN;
SET LOCAL lock_timeout='5s';

-- opc_content_from_turn(uuid,uuid,uuid,bigint,text,text,bigint,uuid)
CREATE OR REPLACE FUNCTION public.opc_content_from_turn(p_actor_id uuid, p_work_item_id uuid, p_request_id uuid, p_expected_version bigint, p_kind text, p_status text, p_turn_id bigint, p_source_content_id uuid DEFAULT NULL::uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE i opc_items;s runtime_sessions;t turns;c opc_content_versions;n bigint;source opc_content_versions;body text;frozen uuid;
  head turns;step turns;chain bigint[];k integer;
BEGIN
 PERFORM opc_assert_business_writable(p_actor_id,jsonb_build_object('workItemId',p_work_item_id));
 IF EXISTS(SELECT 1 FROM opc_content_versions WHERE actor_id=p_actor_id AND request_id=p_request_id AND kind=p_kind AND erased_at IS NOT NULL) THEN RAISE EXCEPTION 'CONTENT_ERASED' USING ERRCODE='42501'; END IF;
 PERFORM bill2_actor(p_actor_id);
 SELECT wi.* INTO i FROM opc_items wi JOIN artifact_projects p ON p.id=wi.work_item_id WHERE wi.work_item_id=p_work_item_id AND p.actor_id=p_actor_id;
 -- The session first, then the turn (turn_open's order): a delete that marked this conversation is seen below, one that waits
 -- sees the version committed and cleans it (opc_work_result_turn).
 SELECT * INTO s FROM runtime_sessions WHERE actor_id=p_actor_id AND scope=jsonb_build_object('kind','work_item','projectId',i.account_project_id,'workItemId',i.work_item_id) FOR SHARE;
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
  INSERT INTO opc_content_versions(actor_id,work_item_id,kind,version,status,body,source_content_id,turn_actor_id,turn_id,request_id)
   VALUES(p_actor_id,p_work_item_id,p_kind,n+1,p_status,body,p_source_content_id,p_actor_id,p_turn_id,p_request_id) RETURNING * INTO c;
 END IF;
 RETURN jsonb_build_object('id',c.id,'kind',c.kind,'version',c.version,'status',c.status,'body',c.body);
END $function$;

COMMIT;
