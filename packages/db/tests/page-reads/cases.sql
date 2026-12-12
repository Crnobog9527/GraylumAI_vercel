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
