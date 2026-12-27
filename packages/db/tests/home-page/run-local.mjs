// Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved.
// DB-PERF step 2: opc_home answers the signed-in home page in one call. Its accounts carry the positioning draft
// opc_library reports for each account, its drafts are opc_query's result unchanged, for ordinary, other and system
// accounts, with withdrawn, erased, revoked and rebound positionings; a deleted actor is refused like the library.
import assert from 'node:assert/strict';
import { localDb, read } from '../runtime-view-perf/local-db.mjs';
import { erase } from '../content-erasure/cases.mjs';

const db = await localDb();
try {
  db.sql(read('packages/db/tests/workspace-positioning/fixture.sql'));
  db.sql(read('packages/db/tests/content-erasure/fixture.sql'));
  const { client } = db;
  const query = (sql, params) => client.query(sql, params);
  const value = async (sql, params) => Object.values((await query(sql, params)).rows[0])[0];
  await query('SET jit=off');

  const definition = await value(`SELECT jsonb_build_object('definer',prosecdef,'config',proconfig,'volatile',provolatile)
    FROM pg_proc WHERE oid='public.opc_home(uuid)'::regprocedure`);
  assert.deepEqual(definition, { definer: true, config: ['search_path=public, pg_temp'], volatile: 'v' });
  for (const [role, allowed] of [['anon', false], ['authenticated', false], ['public', false], ['service_role', true]]) {
    const granted = role === 'public'
      ? await value(`SELECT EXISTS(SELECT 1 FROM pg_proc, aclexplode(coalesce(proacl, acldefault('f', proowner))) acl
          WHERE oid='public.opc_home(uuid)'::regprocedure AND acl.grantee=0)`)
      : await value("SELECT has_function_privilege($1, 'public.opc_home(uuid)', 'execute')", [role]);
    assert.equal(granted, allowed, role);
  }

  const actor = await value('SELECT ws_test.actor()');
  const other = await value('SELECT ws_test.actor()');
  const empty = await value('SELECT ws_test.actor()');
  const deleted = await value('SELECT ws_test.actor()');
  const system = await value("SELECT id FROM profiles WHERE email='system-test@graylum.internal'");
  const seed = a => value('SELECT d7_test.artifacts($1)', [a]);
  const draftOf = f => value('SELECT draft_id FROM opc_drafts WHERE project_id=$1', [f.project]);
  const accountOf = f => value('SELECT project_id FROM opc_accounts WHERE source_version_id=$1', [f.version]);
  const live = await seed(actor);
  const withdrawn = await seed(actor);
  const erased = await seed(actor);
  const revoked = await seed(actor);
  const rebound = await seed(actor);
  const target = await seed(actor);
  await seed(other);
  await seed(system);
  await erase(client, withdrawn, 'artifact', withdrawn.project);
  await erase(client, erased, 'content', erased.content);
  await query('UPDATE bill2_drafts SET revoked=true WHERE id=$1', [await draftOf(revoked)]);
  // An account whose current strategy binding points at another draft reports that draft (opc_library's override).
  await query(`INSERT INTO opc_account_strategy_drafts(account_project_id,draft_id,actor_id,root_source_version_id,
    base_source_version_id,base_account_revision,current,ownership) VALUES($1,$2,$3,$4,$4,1,true,'revision')`,
  [await accountOf(rebound), await draftOf(target), actor, rebound.version]);
  await query("UPDATE profiles SET is_deleted='true' WHERE id=$1", [deleted]);

  const library = async a => (await value('SELECT opc_library($1)', [a])).businesses
    .flatMap(b => b.accounts.map(x => ({ projectId: x.projectId, strategyDraftId: x.strategyDraftId ?? null })));
  const byId = list => [...list].sort((x, y) => x.projectId.localeCompare(y.projectId));
  for (const a of [actor, other, system, empty]) {
    const home = await value('SELECT opc_home($1)', [a]);
    assert.deepEqual(Object.keys(home).sort(), ['accounts', 'drafts']);
    assert.deepEqual(byId(home.accounts), byId(await library(a)));
    assert.deepEqual(home.drafts, await value('SELECT opc_query($1)', [a]));
    assert.equal(await value("SELECT coalesce(current_setting('graylum.check_call',true),'')"), '');
  }
  const home = await value('SELECT opc_home($1)', [actor]);
  const strategy = async id => home.accounts.find(x => x.projectId === id)?.strategyDraftId;
  assert.equal(await strategy(await accountOf(live)), await draftOf(live));
  assert.equal(await strategy(await accountOf(withdrawn)), null);
  assert.equal(await strategy(await accountOf(revoked)), null);
  assert.equal(await strategy(await accountOf(rebound)), await draftOf(target));
  assert.equal(home.accounts.length, 6);
  assert.deepEqual((await value('SELECT opc_home($1)', [empty])).accounts, []);
  await assert.rejects(value('SELECT opc_home($1)', [deleted]), { code: '42501', message: 'BILL2_ACTOR_DENIED' });
  await assert.rejects(value('SELECT opc_library($1)', [deleted]), { code: '42501', message: 'BILL2_ACTOR_DENIED' });
  // An outer memo (a caller that opened it) stays open after the call, also after a refused one.
  await query('BEGIN');
  try {
    await value('SELECT runtime_check_memo_open()');
    const token = () => value("SELECT current_setting('graylum.check_call')");
    const outer = await token();
    await value('SELECT opc_home($1)', [actor]);
    assert.equal(await token(), outer);
    await query('SAVEPOINT refused');
    await assert.rejects(value('SELECT opc_home($1)', [deleted]), { code: '42501' });
    await query('ROLLBACK TO refused');
    assert.equal(await token(), outer);
  } finally { await query('ROLLBACK'); }
  console.log('PASS opc_home matches opc_library accounts and opc_query drafts; ACL, refusal and memo boundaries');

  // What the home page used to read (the whole library and the drafts) and what it reads now, on the same data.
  const perf = await value('SELECT ws_test.actor()');
  const fixture = await seed(perf);
  for (let i = 0; i < 2; i++) await seed(perf);
  let previous = 1;
  for (const scale of [20, 100]) {
    await query(`INSERT INTO opc_content_versions(actor_id,work_item_id,kind,version,status,body,request_id,created_at)
      SELECT $1,$2,'script',i,'final','benchmark',gen_random_uuid(),now()+i*interval '1 second'
      FROM generate_series($3::int,$4::int) i`, [perf, fixture.workItem, previous + 1, scale]);
    previous = scale;
    const median = async sql => {
      for (let i = 0; i < 2; i++) await query(sql, [perf]);
      const samples = [];
      for (let i = 0; i < 7; i++) { const start = performance.now(); await query(sql, [perf]); samples.push(performance.now() - start); }
      return Number(samples.sort((a, b) => a - b)[3].toFixed(2));
    };
    const before = await median('SELECT opc_library($1), opc_query($1)');
    const after = await median('SELECT opc_home($1)');
    console.log(JSON.stringify({ contentRows: scale, beforeMs: before, afterMs: after }));
  }
} finally { await db.close(); }
