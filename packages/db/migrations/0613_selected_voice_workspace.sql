-- Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved.
-- Additive, no new grants. Rollback by disabling the local entrance, retaining receipts and scope fences.
BEGIN;
SET LOCAL lock_timeout = '5s';

-- Never accept a browser-provided chat identity. Only an existing personal free session can manage selections.
CREATE OR REPLACE FUNCTION public.voice_personal_session(a uuid)
RETURNS uuid LANGUAGE sql STABLE SET search_path=public,pg_temp AS $$
 SELECT s.id FROM runtime_sessions s CROSS JOIN LATERAL library_turn_scope(a,s.id) ctx
 WHERE s.actor_id=a AND s.chat_account_id IS NULL AND s.scope->>'kind'='positioning_draft'
  AND s.erased_at IS NULL AND s.content_deleted_at IS NULL AND NOT s.work_mapping_closed
  AND ctx.mode='free' AND ctx.business_id IS NULL AND ctx.account_id IS NULL
 ORDER BY s.created_at DESC,s.id DESC LIMIT 1
$$;

CREATE OR REPLACE FUNCTION public.voice_selection_workspace(a uuid,p jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE sid uuid; brands jsonb; rec opc_library_requests;
BEGIN
 PERFORM library_actor(a);
 IF p?'requestId' THEN
  SELECT * INTO rec FROM opc_library_requests WHERE actor_id=a AND request_id=(p->>'requestId')::uuid;
  IF NOT FOUND THEN RETURN NULL; END IF;
  IF rec.erased_at IS NOT NULL OR rec.payload->>'kind' IS DISTINCT FROM 'voice-selection'
   THEN RAISE EXCEPTION 'VOICE_REQUEST_CONFLICT'; END IF;
  IF rec.payload->>'hash' IS DISTINCT FROM encode(sha256(convert_to(p::text,'utf8')),'hex')
   THEN RAISE EXCEPTION 'VOICE_REQUEST_CONFLICT'; END IF;
  RETURN rec.result;
 END IF;
 sid:=voice_personal_session(a);
 IF p?'chosen' THEN
  IF sid IS NULL THEN RAISE EXCEPTION 'VOICE_STALE'; END IF;
  RETURN voice_selection_preview(a,sid,(p->>'businessId')::uuid,p->'chosen');
 END IF;
 IF sid IS NULL THEN RETURN NULL; END IF;
 SELECT coalesce(jsonb_agg(jsonb_build_object('id',ob.id,'name',ob.name,'accounts',
  (SELECT coalesce(jsonb_object_agg(ac.project_id,coalesce(u.display_name,ac.account_key)),'{}')
   FROM opc_accounts ac JOIN artifact_projects ap ON ap.id=ac.project_id AND ap.actor_id=a AND ap.erased_at IS NULL
   LEFT JOIN opc_account_ui u ON u.actor_id=a AND u.account_project_id=ac.project_id
   WHERE ac.actor_id=a AND ac.business_id=ob.id AND ac.erased_at IS NULL)) ORDER BY ob.id),'[]')
 INTO brands FROM opc_businesses ob WHERE ob.actor_id=a AND ob.archived_at IS NULL AND ob.erased_at IS NULL;
 RETURN voice_state(a,sid)||jsonb_build_object('brands',brands);
END $$;

-- Local simulation only. Keep selection, derivation and completion in one transaction.
-- No extracted text leaves this transaction except the bounded profile shown for confirmation.
CREATE OR REPLACE FUNCTION public.voice_selection_simulate(a uuid,req uuid,sid uuid,b uuid,chosen jsonb)
RETURNS void LANGUAGE plpgsql SET search_path=public,pg_temp AS $$
DECLARE generation jsonb; words text; style jsonb; avg_length int; outcome jsonb;
BEGIN
 generation:=voice_generation_begin(a,req,sid,b,chosen);
 IF (generation->>'replayed')::boolean THEN RAISE EXCEPTION 'VOICE_REQUEST_CONFLICT'; END IF;
 SELECT string_agg(trim(doc->>'text'),E'\n' ORDER BY ord) INTO words
  FROM jsonb_array_elements(generation->'material') WITH ORDINALITY t(doc,ord);
 IF length(trim(words))<2 THEN RAISE EXCEPTION 'VOICE_NO_CORPUS'; END IF;
 SELECT round(avg(length(trim(part)))) INTO avg_length FROM regexp_split_to_table(words,'[。！？.!?]+') part
  WHERE trim(part)<>'';
 style:=jsonb_build_object('tone',CASE WHEN words ~ '[？?]' THEN '使用问句' ELSE '以陈述为主' END,
  'sentenceLength','平均每句约 '||coalesce(avg_length,0)||' 字','openings','开头示例 · '||left(words,40),
  'stance','','platforms','样文不足以判断各平台差异','phrases','[]'::jsonb,'avoid','[]'::jsonb,
  'samples',jsonb_build_array(left(words,least(180,length(words)/2)),right(words,least(180,(length(words)+1)/2))));
 IF NOT voice_result_valid(style) THEN RAISE EXCEPTION 'VOICE_NO_CORPUS'; END IF;
 outcome:=voice_generation_finish(a,(generation->'version'->>'id')::uuid,style,NULL,true);
 IF outcome->>'status' IS DISTINCT FROM 'draft' THEN RAISE EXCEPTION 'VOICE_STALE'; END IF;
END $$;

CREATE OR REPLACE FUNCTION public.voice_selection_apply(a uuid,p jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE sid uuid; req uuid:=(p->>'requestId')::uuid; op text:=p->>'kind'; vid uuid:=(p->>'id')::uuid;
 rev integer:=(p->>'revision')::int; receipt jsonb; v voice_profile_versions;
BEGIN
 IF req IS NULL OR octet_length(p::text)>32768 THEN RAISE EXCEPTION 'VOICE_INVALID'; END IF;
 receipt:=voice_selection_workspace(a,p);
 IF receipt IS NOT NULL THEN RETURN receipt; END IF;
 sid:=voice_personal_session(a);
 IF op='start' THEN
  IF sid IS NULL THEN
   PERFORM runtime_start(a,req,'{"scope":{"kind":"positioning_draft"}}');
   IF voice_personal_session(a) IS NULL THEN RAISE EXCEPTION 'VOICE_INVALID'; END IF;
  END IF;
 ELSE
  IF sid IS NULL THEN RAISE EXCEPTION 'VOICE_STALE'; END IF;
  IF rev IS DISTINCT FROM coalesce((SELECT revision FROM voice_profiles WHERE actor_id=a),1)
    THEN RAISE EXCEPTION 'VOICE_REVISION_CONFLICT'; END IF;
  IF op NOT IN ('discard','delete') AND NOT (op='enable' AND p->'enabled'='false')
    THEN PERFORM report_membership_check(a); END IF;
  IF op='generate' THEN
   IF EXISTS(SELECT FROM voice_profile_versions WHERE actor_id=a AND status='draft' AND revoked_at IS NULL)
    THEN RAISE EXCEPTION 'VOICE_PENDING_RESULT'; END IF;
   PERFORM voice_selection_simulate(a,req,sid,(p->>'businessId')::uuid,p->'chosen');
  ELSIF op='enable' THEN
   PERFORM voice_profile_set_enabled(a,rev,(p->>'enabled')::boolean);
  ELSIF op IN ('discard','delete') THEN
   PERFORM voice_profile_delete(a,vid,sid,rev);
  ELSIF op IN ('adopt','edit','restore') THEN
   SELECT * INTO v FROM voice_profile_versions WHERE actor_id=a AND id=vid;
   IF NOT FOUND OR v.selection_mode<>'selected' OR v.status<>(CASE op WHEN 'adopt' THEN 'draft'
     WHEN 'edit' THEN 'confirmed' ELSE 'superseded' END) THEN RAISE EXCEPTION 'VOICE_STALE'; END IF;
   PERFORM voice_profile_confirm(a,vid,rev,p->'profile',sid,op='restore');
  ELSE RAISE EXCEPTION 'VOICE_INVALID'; END IF;
 END IF;
 receipt:=jsonb_build_object('saved',true);
 INSERT INTO opc_library_requests(actor_id,request_id,payload,result) VALUES(a,req,
  jsonb_build_object('kind','voice-selection','hash',encode(sha256(convert_to(p::text,'utf8')),'hex')),receipt);
 RETURN receipt;
END $$;
REVOKE ALL ON FUNCTION public.voice_personal_session(uuid), public.voice_selection_workspace(uuid,jsonb),
 public.voice_selection_simulate(uuid,uuid,uuid,uuid,jsonb), public.voice_selection_apply(uuid,jsonb)
 FROM PUBLIC,anon,authenticated,service_role;
COMMIT;
