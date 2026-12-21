// Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved.
import assert from 'node:assert/strict';
import { localDb, read } from '../runtime-view-perf/local-db.mjs';
import { compareScopePlans } from './scope-plans.mjs';
import { erase } from '../content-erasure/cases.mjs';

const names = ['opc_library', 'opc_free_conversations', 'opc_library_before_workspace_ui',
  'content_erasure_saved_readable', 'bill2_scope_allowed_before_library',
  'bill2_scope_allowed_before_memo', 'bill2_scope_allowed_before_topic', 'bill2_scope_allowed_before_opc'];
const functions = names.map(n => "'" + n + "'").join(',');
const catalog = `SELECT jsonb_object_agg(proname, jsonb_build_array(prosecdef, proconfig, proacl, proowner, provolatile))
  FROM pg_proc WHERE pronamespace='public'::regnamespace AND proname IN (${functions})`;
let original;
let privileges;
const db = await localDb({ beforeApply(path, sql) {
  if (path === 'packages/db/migrations/0565_permission_checks_once.sql') {
    privileges = JSON.parse(sql(catalog));
    original = JSON.parse(sql(`SELECT json_agg(pg_get_functiondef(oid) ORDER BY proname)
      FROM pg_proc WHERE pronamespace='public'::regnamespace AND proname IN (${functions})`));
  }
} });
try {
  assert.equal(original.length, names.length);
  db.sql(read('packages/db/tests/workspace-positioning/fixture.sql'));
  db.sql(read('packages/db/tests/content-erasure/fixture.sql'));
  const { client } = db;
  const query = (sql, params) => client.query(sql, params);
  const value = async (sql, params) => Object.values((await query(sql, params)).rows[0])[0];
  // Match the diagnosed database and avoid timing one-off JIT compilation.
  await query('SET jit=off');
  assert.deepEqual(await value(catalog), privileges);
  for (const role of ['anon', 'authenticated', 'service_role']) {
    assert.equal(await value("SELECT has_function_privilege($1, 'content_erasure_saved_fallback(uuid,uuid)', 'execute')", [role]), false);
  }
  const actor = await value('SELECT ws_test.actor()');
  const other = await value('SELECT ws_test.actor()');
  const system = await value("SELECT id FROM profiles WHERE email='system-test@graylum.internal'");
  const deleted = await value('SELECT ws_test.actor()');
  const seed = a => value('SELECT d7_test.artifacts($1)', [a]);
  const live = await seed(actor);
  const withdrawn = await seed(actor);
  const erased = await seed(actor);
  const denied = await seed(actor);
  const foreign = await seed(other);
  await seed(system);
  await erase(client, withdrawn, 'artifact', withdrawn.project);
  await erase(client, erased, 'content', erased.content);
  await erase(client, denied, 'artifact', denied.project);
  await query('UPDATE modules SET active=false WHERE id=$1', [denied.module]);
  await query("UPDATE profiles SET is_deleted='true' WHERE id=$1", [deleted]);
  const sessions = async (a, n) => query(`INSERT INTO session_messages(session_id,seq,role,turn_id,content,content_hash,created_at)
    SELECT ws_test.free_session($1),1,'user',1,'fixture '||i,repeat('a',64),clock_timestamp() FROM generate_series(1,$2) i`, [a,n]);
  await sessions(actor, 3);
  await sessions(other, 1);
  await sessions(system, 1);
  await query(`UPDATE bill2_drafts SET revoked=true WHERE id=(SELECT (scope->>'draftId')::uuid FROM runtime_sessions
    WHERE actor_id=$1 AND id IN (SELECT session_id FROM session_messages) LIMIT 1)`, [actor]);

  async function bothVersions(readResult) {
    async function run(version) {
      await query('BEGIN');
      try {
        if (version === 'before') {
          for (const definition of original) await query(definition);
        }
        return await readResult(version);
      } finally {
        await query('ROLLBACK');
      }
    }
    const before = await run('before');
    const after = await run('after');
    assert.deepEqual(after, before);
    return after;
  }
  await compareScopePlans(client, actor, other, live, bothVersions);
  const library = a => value('SELECT opc_library($1)', [a]);
  const chats = a => value('SELECT opc_free_conversations($1)', [a]);
  const content = result => result.businesses.flatMap(b => b.accounts.flatMap(a => a.items.flatMap(i => i.content)));
  const outputs = await bothVersions(async () => {
    const result = [];
    for (const a of [actor, other, system]) result.push([await library(a), await chats(a)]);
    const decisions = await query(`SELECT candidate, bill2_scope_allowed_before_library($1, candidate) AS allowed
      FROM unnest($2::jsonb[]) WITH ORDINALITY AS s(candidate,n) ORDER BY n`,
      [actor, [live.project, live.project.toUpperCase(), '{'+live.project+'}', 'invalid', null].map(projectId =>
        JSON.stringify({ kind: 'positioning_draft', draftId: live.project, projectId }))]);
    result.push(decisions.rows);
    for (const readList of [library, chats]) {
      await query('SAVEPOINT denied_actor');
      await assert.rejects(readList(deleted), { code: '42501', message: 'BILL2_ACTOR_DENIED' });
      await query('ROLLBACK TO SAVEPOINT denied_actor');
    }
    return result;
  });
  const rows = content(outputs[0][0]);
  const row = f => rows.find(c => c.id === f.content);
  assert.equal(row(live).sourceAvailable, true);
  assert.equal(row(withdrawn).sourceAvailable, false);
  assert.equal(row(withdrawn).contentAvailable, true);
  assert.equal(row(denied).body, null);
  assert.equal(row(erased), undefined);
  assert.equal(row(foreign), undefined);
  assert.equal(outputs[0][1].length, 2);
  assert.equal(content(outputs[2][0]).length, 1);
  console.log('PASS complete JSON equality for ordinary, other and system test accounts, deleted actor errors and content boundaries');

  await query('BEGIN');
  try {
    await value('SELECT runtime_check_memo_open()');
    const token = () => value("SELECT current_setting('graylum.check_call')");
    const outer = await token();
    await library(actor);
    assert.equal(await token(), outer);
    await query('SAVEPOINT failed_read');
    await assert.rejects(library(deleted), { code: '42501' });
    await query('ROLLBACK TO failed_read');
    assert.equal(await token(), outer);
    await value('SELECT runtime_check_memo_close(true)');
    assert.equal(await token(), '');
  } finally { await query('ROLLBACK'); }

  const perfActor = await value('SELECT ws_test.actor()');
  const fixture = await seed(perfActor);
  const measure = async (fn, scale, version) => {
    await fn(perfActor);
    await fn(perfActor);
    const samples = [];
    let output;
    for (let i = 0; i < 5; i++) {
      const start = performance.now();
      output = await fn(perfActor);
      samples.push(Number((performance.now()-start).toFixed(2)));
    }
    console.log(JSON.stringify({ version, rows: scale, list: fn.name, samples, median: [...samples].sort((a,b)=>a-b)[2] }));
    return output;
  };
  let previous = 0;
  for (const scale of [20,100]) {
    await query(`INSERT INTO opc_content_versions(actor_id,work_item_id,kind,version,status,body,request_id,created_at)
      SELECT $1,$2,'script',i,'final','benchmark',gen_random_uuid(),now()+i*interval '1 second'
      FROM generate_series($3::int,$4::int) i`, [perfActor,fixture.workItem,Math.max(2,previous+1),scale]);
    await sessions(perfActor, scale-previous);
    const [result, conversations] = await bothVersions(async version => [
      await measure(library, scale, version), await measure(chats, scale, version),
    ]);
    assert.equal(content(result).length, scale);
    assert.equal(conversations.length, scale);
    await query('BEGIN');
    try {
      const calls = async name => Number(await value(
        'SELECT coalesce((SELECT calls FROM pg_stat_xact_user_functions WHERE funcid=$1::regprocedure),0)', [name]));
      const contentCheck = 'opc_content_allowed(uuid,uuid)';
      const sourceCheck = 'opc_source_allowed_before_memo(uuid,uuid)';
      const priorContent = await calls(contentCheck);
      const priorSource = await calls(sourceCheck);
      await library(perfActor);
      assert.equal(await calls(contentCheck) - priorContent, scale);
      assert.equal(await calls(sourceCheck) - priorSource, 1);
      assert.equal(await value("SELECT coalesce(current_setting('graylum.check_call',true),'')"), '');
    } finally { await query('ROLLBACK'); }
    previous = scale;
  }
} finally { await db.close(); }
