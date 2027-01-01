/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { Client } from 'pg';
import { localDb, read } from '../runtime-view-perf/local-db.mjs';
import { rpc } from '../erasure-b2a/cases.mjs';
import { erase } from '../content-erasure/cases.mjs';
import { brand } from '../platform-position/delivery.mjs';

async function run(db) {
  await db.query(read('packages/db/tests/erasure-b2a/fixture.sql'));
  await db.query(read('packages/db/tests/content-erasure/fixture.sql')
    .replace("gen_random_uuid(),'{}',repeat('b'", `gen_random_uuid(),'{"files":[{"path":"report.md"}]}',repeat('b'`));
  const { actor, business, first, ig, yt, draft } = await brand(db);
  const other = await brand(db);
  const goal = { businessId: business, view: 'instagram' };
  const session = (view, create = true, c = db) => rpc(c, 'goal_coach_session', actor, randomUUID(), business, view, create);
  assert.equal(await session('all', false), null);
  await db.query('begin');
  await db.query('update opc_businesses set current_source_version_id=null where id=$1',[business]);
  await assert.rejects(session('all'), /TURN_SESSION_DENIED/);
  await db.query('rollback');
  await assert.rejects(session('tiktok'), /TURN_SESSION_DENIED/);
  await assert.rejects(rpc(db, 'goal_coach_session', actor, randomUUID(), other.business, 'all', true), /TURN_SESSION_DENIED/);
  const peer = new Client({ host: db.host, port: db.port, user: db.user, database: db.database });
  await peer.connect();
  const [id, same] = await Promise.all([session('instagram'), session('instagram', true, peer)]).finally(() => peer.end());
  assert.ok(id);
  assert.equal(id, same);
  const all = await session('all');
  const youtube = await session('youtube');
  assert.equal(new Set([id, all, youtube]).size, 3);
  const carrier = async sid => (await db.query('select chat_account_id id from runtime_sessions where id=$1', [sid])).rows[0].id;
  assert.equal(await carrier(id), ig);
  assert.equal(await carrier(youtube), yt);
  // Legacy data can contain more than one account for a platform.
  const later = randomUUID();
  await db.query(`insert into artifact_projects(id,actor_id,module_id,skill_id,work_kind,work_title,created_at)
    select $2,actor_id,module_id,skill_id,'account','other',created_at+interval '1 hour' from artifact_projects where id=$1`,[ig,later]);
  await db.query(`insert into opc_accounts(project_id,actor_id,platform,account_key,source_version_id,business_id)
    select $2,actor_id,platform,'other',source_version_id,business_id from opc_accounts where project_id=$1`,[ig,later]);
  assert.equal(await session('instagram'), id);
  assert.equal(await carrier(id), ig);
  assert.equal(await session('all', false), all);
  await db.query("insert into growth_stages(actor_id,business_id,number,starts_on,time_zone) values($1,$2,1,current_date,'UTC')",[actor,business]);
  assert.equal(await session('instagram',false),id);
  await db.query(`insert into growth_goals(actor_id,business_id,stage_id,platform,version,weeks,source)
    select actor_id,business_id,id,'instagram',1,array[1,2,3,4],'user' from growth_stages where business_id=$1`,[business]);
  assert.equal(await session('instagram',false),id);
  await db.query("insert into growth_stages(actor_id,business_id,number,starts_on,time_zone) values($1,$2,2,current_date+28,'UTC')",[actor,business]);
  assert.equal(await session('instagram',false),id);
  for (const account of [ig,yt]) {
    await rpc(db,'growth_save_profile',actor,business,account,randomUUID(),{assignment:'primary'});
    assert.equal(await session('all',false),all);
    assert.equal(await carrier(all),account);
  }
  const plain = (await rpc(db, 'opc_account_chat_start', actor, randomUUID(), ig)).sessionId;
  const request = randomUUID();
  const policy = { q: 100, uTurnUsd: 0, billing: 'actual', overdraftCredits: 0, minCredits: 0, historyItems: 100, inputBytes: 1000,
    limits: { model: 1, paidTools: 0, freeTools: 0 }, stopLoss: { limitUsd: 1000, p: 8, poolSize: 8, uFastUsd: 1, uBigUsd: 5 } };
  const open = (sid, scope, kind = 'chat') => rpc(db, 'turn_open', actor, sid, request, kind, { ...policy, goalCoach: scope });
  const globalTurn = await rpc(db,'turn_open',actor,all,randomUUID(),'chat',{ ...policy,goalCoach:{ ...goal,view:'all' } });
  await rpc(db,'turn_close',actor,globalTurn.turnId,'failed','[]',false,true,'test',null);
  // A long conversation opens at the newest reply. Only tool receipts for this window may travel with it.
  await db.query('begin');
  const pageTurns = [];
  for (let i=0; i<3; ++i) {
    const {turnId:tid} = await rpc(db,'turn_open',actor,all,randomUUID(),'chat',{ ...policy,goalCoach:{ ...goal,view:'all' } });
    await rpc(db,'turn_close',actor,tid,'failed','[]',false,true,'test',null);
    await db.query(`insert into turn_calls(actor_id,turn_id,seq,call_kind,tool_name,status,request_hash,upper_usd,multiplier,nominal_usd,settled_at)
      values($1,$2,1,'tool','search','ok',repeat('b',64),1,1,0,now())`,[actor,tid]);
    pageTurns.push(tid);
  }
  const plainTurn = (await rpc(db,'turn_open',actor,plain,randomUUID(),'chat',policy)).turnId;
  await rpc(db,'turn_close',actor,plainTurn,'failed','[]',false,true,'test',null);
  for (const sid of [all,plain]) {
    await db.query(`insert into session_messages(session_id,seq,role,turn_id,content,content_hash,visible)
      select $1,i,'assistant',case when i<=20 then $2::bigint when i<=70 then $3::bigint else $4::bigint end,
      i::text,encode(sha256(convert_to(i::text,'UTF8')),'hex'),true from generate_series(1,120) i`,
      [sid,...(sid===all?pageTurns:[plainTurn,plainTurn,plainTurn])]);
  }
  const page = async (sid,cursor,firstSeq,count,call) => {
    const result = await rpc(db,'turn_session_view',actor,sid,cursor);
    assert.deepEqual(result.messages.map(m=>m.seq),Array.from({length:count},(_,i)=>firstSeq+i));
    assert.deepEqual(result.calls.map(c=>c.turnId),call?[call]:[]);
  };
  await page(all,0,71,50,pageTurns[2]);
  await page(all,-71,21,50,pageTurns[1]);
  await page(all,-21,1,20,pageTurns[0]);
  await page(all,-1,1,0);
  await page(all,118,119,2,pageTurns[2]);
  await page(plain,0,1,50);
  await page(plain,50,51,50);
  await db.query('rollback');
  console.log('PASS latest-first goal windows, receipts, forward deltas and ordinary history');
  await assert.rejects(open(plain, goal), /TURN_SESSION_DENIED/);
  for (const kind of ['minutes','mentor','plan','compare','jury','review','report']) {
    await assert.rejects(open(id, goal, kind), /TURN_SESSION_DENIED|TURN_POLICY_INVALID/);
  }
  const { turnId } = await open(id, goal);
  assert.equal((await open(id, goal)).replay, true);
  await assert.rejects(rpc(db,'opc_business_archive',actor,business), /OPC_BUSINESS_BUSY/);
  for (const invalid of [undefined, { ...goal, businessId: other.business }, { ...goal, view: 'all' }]) {
    await assert.rejects(open(id, invalid), /TURN_SESSION_DENIED/);
  }
  await rpc(db, 'turn_close', actor, turnId, 'failed', '[]', false, true, 'test', null);
  await assert.rejects(rpc(db, 'turn_session_view', other.actor, id), /TURN_SESSION_DENIED/);
  const { v: second } = (await db.query('select d7_test.artifacts($1) v', [actor])).rows[0];
  const index = await rpc(db, 'workspace_turn_read', actor, id, '', [first.versionId, second.version]);
  assert.ok(index.entries.some(row => row.id === ig));
  assert.ok(!JSON.stringify(index).includes(second.version));
  assert.ok(!JSON.stringify(index).includes(yt));
  assert.equal((await rpc(db, 'workspace_turn_read', actor, id, second.workItem, [second.version])).kind, 'unavailable');
  const makePost = async (owner, biz, account, platform, title) => {
    const connection = (await db.query(`insert into social_connections(actor_id,business_id,account_project_id,
      platform,role,status,consent_read,source) values($1,$2,$3,$4,'own','connected',true,'manual') returning id`,
      [owner,biz,account,platform])).rows[0].id;
    await db.query(`insert into social_posts(actor_id,connection_id,source,platform_post_id,posted_at,title_excerpt)
      values($1,$2,'manual',$3,now()-interval '1 day',$4)`, [owner,connection,randomUUID(),title]);
  };
  const another = (await db.query('select project_id,business_id from opc_accounts where source_version_id=$1', [second.version])).rows[0];
  await db.query("update opc_accounts set platform='instagram' where project_id=$1",[another.project_id]);
  await makePost(actor,business,ig,'instagram','ONLY_IG');
  await makePost(actor,business,yt,'youtube','ONLY_YT');
  await makePost(other.actor,other.business,other.ig,'instagram','OTHER_OWNER');
  await makePost(actor,another.business_id,another.project_id,'instagram','OTHER_BRAND');
  for (const read of [sid => rpc(db,'posts_turn_read',actor,sid,90,true,true), sid => rpc(db,'coach_pack_turn_read',actor,sid,null)]) {
    const scoped = JSON.stringify(await read(id));
    assert.match(scoped,/ONLY_IG/);
    assert.doesNotMatch(scoped,/ONLY_YT|OTHER_BRAND|OTHER_OWNER/);
    const global = JSON.stringify(await read(all));
    assert.match(global,/ONLY_YT/);
    assert.match(global,/ONLY_IG/);
    assert.doesNotMatch(global,/OTHER_BRAND|OTHER_OWNER/);
  }
  assert.equal((await rpc(db,'coach_pack_turn_read',actor,id,another.business_id)).kind,'unavailable');
  await assert.rejects(rpc(db,'opc_chat_plan',actor,ig,draft,first.versionId,id,randomUUID(),'test'), /OPC_DENIED/);
  const frozen = { ...policy, overdraftCredits:20, minCredits:4, goalCoach: goal, limits: { model: 2, paidTools: 0, freeTools: 0 } };
  const next = (sid, pol, prior=null) => rpc(db, 'turn_open', actor, sid, randomUUID(), 'chat', pol, prior);
  const words = JSON.stringify([{ role:'user',content:'unique_scope_question' },{ role:'assistant',content:'scope_answer' }]);
  const begin = (tid, seq) => rpc(db,'turn_call_begin',actor,tid,seq,'model',randomUUID(),null,null,
    'a'.repeat(64),null,6,0.01,0.005,0.00001,1000,100,true);
  const record = async tid => {
    await begin(tid,1);
    await rpc(db,'turn_call_identity',actor,tid,1,'gen-'+tid);
    await rpc(db,'turn_call_record',actor,tid,1,'ok',0.015,0.015,'{}',null,'b'.repeat(64),'{"choices":[]}');
  };
  const pause = async () => {
    await db.query('update profiles set credits=12 where id=$1',[actor]);
    const t = (await next(id, frozen)).turnId;
    await record(t);
    assert.equal((await begin(t,2)).paused,true);
    const input = {kind:'chat',text:'unique_scope_question',goal};
    assert.ok(await rpc(db,'turn_pause_save',actor,t,input));
    assert.deepEqual((await rpc(db,'turn_resume_read',actor,id,t)).input,input);
    await db.query('update profiles set credits=credits+100 where id=$1',[actor]);
    return t;
  };
  const paused = await pause();
  await assert.rejects(next(all,{...policy,goalCoach:goal},paused), /TURN_SESSION_DENIED/);
  const resumed = await next(id,{...policy,goalCoach:goal},paused);
  const close = tid => rpc(db,'turn_close',actor,tid,'completed',words,true,false,null);
  assert.equal((await close(resumed.turnId)).chargedCredits,9);
  await close(resumed.turnId);
  assert.equal((await db.query('select credits from profiles where id=$1',[actor])).rows[0].credits,103);
  const cut = await next(id,frozen);
  await record(cut.turnId);
  await rpc(db,'turn_close',actor,cut.turnId,'completed',words,true,false,'turn_balance_cut');
  const continued = await next(id,{...policy,goalCoach:goal,continueOf:cut.turnId});
  assert.match(JSON.stringify(continued.history),/unique_scope_question/);
  await close(continued.turnId);
  for (const data of [await rpc(db,'turn_session_view',actor,all), await rpc(db,'turn_session_view',actor,youtube),
    await rpc(db,'opc_free_conversations',actor),await rpc(db,'opc_chat_history',actor,'')]) {
    assert.doesNotMatch(JSON.stringify(data),new RegExp(id+'|unique_scope_question'));
  }
  // Only the global model sees delivered goal exchanges. No text is copied into policy or display history.
  await db.query('begin');
  const global = async () => {
    const opened = await next(all,{...policy,goalCoach:{...goal,view:'all'}});
    await rpc(db,'turn_close',actor,opened.turnId,'failed','[]',false,true,'test',null);
    return opened;
  };
  const interrupted = await next(id,frozen);
  await rpc(db,'turn_close',actor,interrupted.turnId,'completed',words,true,false,'turn_reply_cut');
  const longer = await next(id,frozen);
  await rpc(db,'turn_close',actor,longer.turnId,'completed',JSON.stringify([
    {role:'user',content:'平台方向？'},{role:'assistant',content:'先看数据'+'例'.repeat(1600)+'具体结论'},
  ]),true,false,null);
  const saved = await global();
  assert.match(saved.kindContext[0].recent[0].answer,/^先看数据例+…例+具体结论$/);
  assert.deepEqual(saved.kindContext[0].recent.map(pair=>pair.excerpt),[true,true,false,true,false]);
  assert.deepEqual(saved.history, []);
  assert.match(JSON.stringify(saved.kindContext), /unique_scope_question/);
  assert.match(JSON.stringify(saved.kindContext), /scope_answer/);
  const stored = (await db.query('select policy from turns where actor_id=$1 and id=$2',[actor,saved.turnId])).rows[0].policy;
  assert.doesNotMatch(JSON.stringify(stored), /unique_scope_question|scope_answer/);
  const affected = await rpc(db,'content_erasure_scope',actor,'session',id);
  assert.ok(affected.turns.includes(saved.turnId));
  assert.ok(!affected.turns.includes(globalTurn.turnId));
  const ytOnly = await next(youtube,{...policy,goalCoach:{...goal,view:'youtube'}});
  assert.equal(ytOnly.kindContext,null);
  await rpc(db,'turn_close',actor,ytOnly.turnId,'failed','[]',false,true,'test',null);
  for (const query of [
    "update session_messages set visible=false where role='user' and session_id=$1",
    "update session_messages set deleted_at=now() where role='assistant' and session_id=$1",
    'update runtime_sessions set content_deleted_at=now() where id=$1',
    "update bill2_drafts set revoked=true where id=(select (scope->>'draftId')::uuid from runtime_sessions where id=$1)",
    "update artifact_projects set content_deleted_at=now() where id=(select chat_account_id from runtime_sessions where id=$1)",
  ]) {
    await db.query('savepoint removed');
    await db.query(query,[id]);
    assert.equal((await global()).kindContext, null);
    await db.query('rollback to removed');
  }
  const strategy = await next(all,{...policy,goalCoach:{...goal,view:'all'}});
  await rpc(db,'turn_close',actor,strategy.turnId,'completed',JSON.stringify([
    {role:'user',content:'What next?'},{role:'assistant',content:'Derived from scope_answer'},
  ]),true,false,null);
  assert.match(JSON.stringify((await global()).history),/Derived from scope_answer/);
  await erase(db,{actor},'session',id);
  const afterErase = await global();
  assert.deepEqual(afterErase.history,[]);
  assert.equal(afterErase.kindContext,null);
  assert.deepEqual((await rpc(db,'turn_session_view',actor,all)).messages,[]);
  await db.query('rollback');
  console.log('PASS global-only model memory, paired visibility, revocation and erasure dependencies');
  await db.query('begin');
  await db.query('update artifact_projects set content_deleted_at=now() where id=$1',[ig]);
  assert.equal((await rpc(db,'posts_turn_read',actor,id,90,true,true)).kind,'unavailable');
  await assert.rejects(open(id,goal), /TURN_SESSION_DENIED/);
  await db.query('rollback');
  await db.query('update opc_businesses set archived_at=now() where id=$1', [business]);
  await assert.rejects(open(id, goal), /TURN_SESSION_DENIED/);
  await assert.rejects(session('instagram', false), /TURN_SESSION_DENIED/);
  await assert.rejects(rpc(db, 'turn_session_view', actor, id), /TURN_SESSION_DENIED/);
  await db.query('update opc_businesses set archived_at=null where id=$1', [business]);
  for (const revoke of ["update profiles set status='inactive' where id=$1",
    "insert into account_erasure_requests(profile_id,request_id) values($1,gen_random_uuid())"]) {
    await db.query('begin');
    await db.query(revoke,[actor]);
    await assert.rejects(rpc(db,'turn_session_view',actor,id), /TURN_ACCOUNT_DENIED|TURN_SESSION_DENIED/);
    await db.query('rollback');
    await db.query('begin');
    await db.query(revoke,[actor]);
    await assert.rejects(open(id,goal), /TURN_ACCOUNT_ERASING|TURN_ACCOUNT_DENIED/);
    await db.query('rollback');
  }
  const waiting = await pause();
  await db.query("update opc_accounts set account_key='erased:'||project_id,erased_at=now() where project_id=$1",[ig]);
  await assert.rejects(session('instagram',false), /TURN_SESSION_DENIED/);
  await assert.rejects(rpc(db,'turn_session_view',actor,id), /TURN_SESSION_DENIED/);
  await assert.rejects(open(id,goal), /TURN_SESSION_DENIED/);
  await assert.rejects(next(id,{...policy,goalCoach:goal},waiting), /TURN_SESSION_DENIED/);
  await rpc(db,'turn_close',actor,waiting,'expired','[]',false,true,'goal_access_revoked');
  assert.equal((await db.query('select credits from profiles where id=$1',[actor])).rows[0].credits,112);
  console.log('PASS tool scope, top-up, pause, carry, refund and history');
  await db.query('update runtime_sessions set content_deleted_at=now() where id=$1', [id]);
  assert.equal(await session('instagram', false), null);
  const recreated = await session('instagram');
  assert.notEqual(recreated, id);
  assert.equal(await carrier(recreated), later);
  assert.deepEqual((await rpc(db,'turn_session_view',actor,recreated)).messages,[]);
  const {rows} = await db.query(`select has_function_privilege(rolname,
    'goal_coach_session(uuid,uuid,uuid,text,boolean)','execute') ok,rolname from pg_roles where rolname in ('anon','authenticated','service_role')`);
  assert.equal(rows.length,3);
  for (const r of rows) assert.equal(r.ok,r.rolname==='service_role');
  console.log('PASS goal session concurrency, purpose, brand, platform, replay, archive and re-creation');
}
const local = await localDb();
try { await run(local.client); } finally { await local.close(); }
