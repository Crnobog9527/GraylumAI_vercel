-- Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved.
BEGIN;
SET LOCAL track_functions='all';
DO $$
DECLARE
 actor uuid:=ws_test.actor();
 other_actor uuid:=ws_test.actor();
 sessions uuid[]:='{}';
 session uuid;
 i integer;
 result jsonb;
 expected jsonb;
 checked bigint;
BEGIN
 FOR i IN 1..145 LOOP
  session:=ws_test.free_session(CASE WHEN i=145 THEN other_actor ELSE actor END);
  sessions:=array_append(sessions,session);
  IF i<=140 OR i=145 THEN
   INSERT INTO session_messages(session_id,seq,role,turn_id,content,content_hash,created_at)
    VALUES(session,1,'user',1,'chat '||i,repeat('a',64),'2026-01-01'::timestamptz+i*interval '1 second');
  END IF;
 END LOOP;
 -- The most recent session belongs to someone else. Among this actor's newest
 -- sessions, four are empty and the newest nonempty one has been revoked.
 UPDATE bill2_drafts b SET revoked=true FROM runtime_sessions s
 WHERE s.id=sessions[140] AND b.id=(s.scope->>'draftId')::uuid;
 SELECT jsonb_agg(jsonb_build_object('sessionId',sessions[n],'title','chat '||n,
  'lastActivityAt','2026-01-01'::timestamptz+n*interval '1 second') ORDER BY n DESC)
 INTO expected FROM generate_series(40,139) n;
 result:=opc_free_conversations(actor);
 IF result IS DISTINCT FROM expected THEN RAISE EXCEPTION 'conversation fields, ordering, limit or authorization changed'; END IF;
 SELECT calls INTO checked FROM pg_stat_xact_user_functions WHERE funcid='bill2_scope_allowed(uuid,jsonb)'::regprocedure;
 IF checked IS DISTINCT FROM 101 THEN
  RAISE EXCEPTION 'expected 101 current checks (100 allowed, one denied), observed %',checked;
 END IF;
END $$;
ROLLBACK;

-- A full archive search includes old, renamed conversations and ignores hidden messages.
BEGIN;
DO $$
DECLARE a uuid:=ws_test.actor(); b uuid:=ws_test.actor(); sid uuid; rows jsonb; req uuid:=gen_random_uuid();
 account_id uuid; project jsonb;
BEGIN
 INSERT INTO session_messages(session_id,seq,role,turn_id,content,content_hash)
 SELECT ws_test.free_session(a),1,'user',1,'discussion '||i,repeat('a',64) FROM generate_series(1,1000) i;
 SELECT session_id INTO sid FROM session_messages WHERE content='discussion 1';
 PERFORM opc_conversation_rename(a,sid,'历史记录');
 PERFORM opc_chat_flag(a,sid,'archived',true);
 INSERT INTO session_messages(session_id,seq,role,turn_id,content,content_hash,visible)
 VALUES(sid,2,'assistant',1,'hidden phrase',repeat('a',64),false);
 rows:=opc_chat_history(a,NULL);
 IF jsonb_array_length(rows)<>8 THEN RAISE EXCEPTION 'unbounded recent list'; END IF;
 rows:=opc_chat_history(a,'discussion 1');
 IF jsonb_array_length(rows)<>1000 OR NOT rows @> jsonb_build_array(jsonb_build_object(
   'sessionId',sid,'title','历史记录','hit',true,'archived',true)) THEN RAISE EXCEPTION 'incomplete history'; END IF;
 IF opc_chat_history(a,'hidden phrase') @> '[{"hit":true}]' OR opc_chat_history(b,'')<>'[]' THEN
  RAISE EXCEPTION 'hidden message or wrong actor'; END IF;
 project:=d7_test.artifacts(a);
 SELECT account_project_id INTO account_id FROM opc_items WHERE work_item_id=(project->>'workItem')::uuid;
 sid:=(opc_account_chat_start(a,req,account_id)->>'sessionId')::uuid;
 IF (runtime_session_scope(a,sid)->'scope'->>'chatAccountName') IS DISTINCT FROM
  (SELECT account_key FROM opc_accounts WHERE project_id=account_id) THEN RAISE EXCEPTION 'missing account label'; END IF;
 IF (opc_account_chat_start(a,req,account_id)->>'sessionId')::uuid<>sid THEN RAISE EXCEPTION 'duplicate start'; END IF;
 BEGIN
  PERFORM opc_account_chat_start(b,req,account_id);
  RAISE EXCEPTION 'foreign account';
 EXCEPTION WHEN raise_exception THEN IF SQLERRM<>'RUNTIME_SCOPE_DENIED' THEN RAISE; END IF; END;
 INSERT INTO session_messages(session_id,seq,role,turn_id,content,content_hash)
 VALUES(sid,1,'user',1,'account question',repeat('a',64));
 IF NOT opc_chat_history(a,NULL) @> jsonb_build_array(jsonb_build_object('sessionId',sid,'accountId',account_id))
 THEN RAISE EXCEPTION 'wrong account'; END IF;
END $$;
ROLLBACK;
