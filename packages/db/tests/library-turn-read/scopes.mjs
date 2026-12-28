/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import pg from 'pg';
import { read } from '../runtime-view-perf/local-db.mjs';

// Only the disposable database owner seeds scope rows. The application has no scope writer.
export async function scopeCases({ db, account, doc, one, report }) {
  const c = db.client;
  const exec = (sql, args) => c.query(sql, args);
  const a = await account(), other = await account();
  await exec(read('packages/db/tests/content-erasure/fixture.sql'));
  const f = await one('select d7_test.artifacts($1) v', [a.actor]);
  const acct = await one('select account_project_id v from opc_items where work_item_id=$1', [f.workItem]);
  await exec("update artifact_projects set work_kind='script',source_project_id=$1 where id=$2", [acct, f.workItem]);
  const brand = await one('select business_id v from opc_accounts where project_id=$1', [acct]);
  const brand2 = await one("insert into opc_businesses(actor_id,name) values($1,'Second') returning id v", [a.actor]);
  const foreign = await one("insert into opc_businesses(actor_id,name) values($1,'Other') returning id v", [other.actor]);
  const chat = await one("select opc_account_chat_start($1,$2,$3)->>'sessionId' v", [a.actor, randomUUID(), acct]);
  const rpc = (session, query, refs = [], actor = a.actor) => one('select library_turn_read($1,$2,$3,$4) v',
    [actor, session, query, JSON.stringify(refs)]);
  const item = name => doc(a, name, [{ title: name, body: 'canary ' + name }]);
  const bind = (id, b, mode = 'private', targets = {}) => exec(`insert into library_item_scopes
    (actor_id,source_kind,source_id,document_id,business_id,source_version,source_purpose,access_mode,targets,detached)
    values($1,'document',$2,$2,$3,1,'reference',$4,$5,$3::uuid is null)`, [a.actor, id, b, mode, targets]);
  const adjust = (id, change, args = []) => exec(`update library_item_scopes set revision=revision+1,
    access_revision=access_revision+1, ${change} where source_id=$1`, [id, ...args]);
  const ref = (id, rev = '1') => [{ documentId: id, version: 1, ref: 'doc-1', accessRevision: rev }];
  const ids = rows => rows.map(r => r.documentId).sort();
  const names = async session => ids((await rpc(session, 'library')).documents);
  const visible = async (session, expected) => {
    assert.deepEqual(await names(session), [...expected].sort());
    assert.deepEqual(ids((await rpc(session, 'search:canary')).hits), [...expected].sort());
  };
  const counts = () => one(`select jsonb_build_array((select count(*) from credit_transactions),
    (select count(*) from social_connections),(select count(*) from social_publish_jobs),
    (select count(*) from turns),(select count(*) from turn_calls)) v`);
  const before = await counts();
  const old = await item('old'), mine = await item('private'), designated = await item('target');
  const shared = await item('shared'), second = await item('other'), detached = await item('detached');
  await bind(mine, brand);
  await bind(designated, brand, 'targets', { [acct]: 'fixture' });
  await bind(shared, brand, 'shared');
  await bind(second, brand2, 'shared');
  await bind(detached, null);
  const otherDoc = await doc(other, 'foreign', [{ body: 'canary' }]);
  await assert.rejects(bind(otherDoc, brand), { code: '23503' });
  await assert.rejects(bind(old, foreign), { code: '23503' });
  await assert.rejects(bind(old, brand, 'targets'), { code: '23514' });
  await assert.rejects(bind(old, null, 'shared'), { code: '23514' });
  await assert.rejects(bind(mine, brand2), { code: '23505' });
  await assert.rejects(adjust(mine, "tags=array['Ab','ab']"), { code: '23514' });
  await assert.rejects(adjust(mine, "tags=array[' ']"), { code: '23514' });
  await assert.rejects(adjust(mine, "tags=array['é']"), { code: '23514' });
  assert.equal(await one("select relrowsecurity v from pg_class where oid='library_item_scopes'::regclass"), true);
  for (const role of ['anon', 'authenticated', 'service_role']) {
    assert.equal(await one(`select has_table_privilege($1,'library_item_scopes','select,insert,update,delete,truncate')
      or has_any_column_privilege($1,'library_item_scopes','select,insert,update') v`, [role]), false);
    assert.equal(await one(`select bool_or(has_function_privilege($1,oid,'execute')) v from pg_proc
      where proname in ('library_turn_scope','library_readable_documents','library_scope_metadata_valid')`, [role]), false);
    assert.equal(await one("select has_function_privilege($1,'library_turn_read(uuid,uuid,text,jsonb)','execute') v", [role]), role === 'service_role');
  }
  await visible(a.session, [old, mine, designated, shared, second, detached]);
  await visible(chat, [old, mine, designated, shared]);
  await visible(f.session, [old, designated, shared]);
  assert.equal((await rpc(other.session, 'library')).kind, 'unavailable');
  assert.equal((await rpc(f.session, 'doc-1', ref(mine))).kind, 'unavailable');
  assert.equal((await rpc(chat, 'doc-1/segment-1', ref(second))).kind, 'unavailable');
  assert.equal((await rpc(chat, 'doc-1/page-1', ref(mine))).total, 1);
  assert.equal((await rpc(f.session, 'doc-1/segment-1', ref(designated))).body, 'canary target');
  assert.equal((await rpc(chat, 'doc-1', ref(mine, null))).kind, 'unavailable');
  assert.equal((await rpc(chat, 'admission', [...ref(old), ...ref(second)])).kind, 'unavailable');
  assert.deepEqual((await rpc(chat, 'admission', [...ref(old), ...ref(mine)])).revisions, [null, '1']);
  const scoped = (mode, platform = 'fixture') => one(`select array_agg(id::text order by id) v
    from library_readable_documents($1,$2,$3,$4,$5)`, [a.actor, mode, brand, acct, platform]);
  assert.deepEqual(await scoped('target'), [designated, shared].sort());
  assert.deepEqual(await scoped('shared'), [shared]);
  assert.equal(await scoped('target', 'wrong'), null);
  assert.equal(await scoped('unknown'), null);
  // Synthetic import, same actor. A scope cannot relabel an account-bound source into another brand.
  await exec('begin');
  try {
    const conn = await one(`insert into social_connections(actor_id,business_id,account_project_id,role,source,
      platform,profile_ref,status,consent_read) values($1,$2,$3,'own','tikhub','fixture','sample','connected',true)
      returning id v`, [a.actor, brand, acct]);
    await exec(`insert into library_document_imports(document_id,actor_id,connection_id,platform,platform_post_id)
      values($1,$2,$3,'fixture','sample')`, [designated, a.actor, conn]);
    await exec(`insert into library_document_imports(document_id,actor_id,connection_id,platform,platform_post_id)
      values($1,$2,$3,'fixture','old')`, [old, a.actor, conn]);
    const legacy = async session => {
      assert.ok((await names(session)).includes(old));
      assert.ok(ids((await rpc(session, 'search:old')).hits).includes(old));
      assert.equal((await rpc(session, 'doc-1/segment-1', ref(old, null))).body, 'canary old');
      assert.deepEqual((await rpc(session, 'admission', [...ref(old), ...ref(shared)])).revisions, [null, '1']);
    };
    const additionalAccount = async business => {
      const project = randomUUID();
      await exec(`insert into artifact_projects(id,actor_id,module_id,skill_id,account,work_title,current_version)
        values($1::uuid,$2,$3,$4,'account-'||$1::text,'sample',0)`, [project, a.actor, f.module, f.skill]);
      await exec(`insert into opc_accounts(project_id,actor_id,platform,account_key,source_version_id,business_id)
        values($1::uuid,$2,'fixture','acct-'||$1::text,$3,$4)`, [project, a.actor, f.version, business]);
      return project;
    };
    const sibling = await additionalAccount(brand), across = await additionalAccount(brand2);
    await exec('update social_connections set account_project_id=$2 where id=$1', [conn, sibling]);
    await legacy(f.session);
    assert.equal((await rpc(f.session, 'doc-1', ref(designated))).kind, 'unavailable');
    const crossChat = await one("select opc_account_chat_start($1,$2,$3)->>'sessionId' v", [a.actor, randomUUID(), across]);
    assert.equal((await rpc(crossChat, 'doc-1', ref(old, null))).kind, 'unavailable');
    await exec('savepoint archive_source');
    await exec('update opc_businesses set archived_at=now() where id=$1', [brand]);
    assert.equal((await rpc(a.session, 'doc-1', ref(old, null))).kind, 'library_directory');
    await exec('rollback to savepoint archive_source');
    await exec('update social_connections set account_project_id=$2 where id=$1', [conn, acct]);
    await exec("update social_connections set status='reauth_required' where id=$1", [conn]);
    for (const session of [a.session, chat, f.session]) await legacy(session);
    assert.equal((await rpc(f.session, 'doc-1', ref(designated))).kind, 'unavailable');
    await exec("update social_connections set status='connected' where id=$1", [conn]);
    assert.equal((await rpc(f.session, 'doc-1', ref(designated))).kind, 'library_directory');
    await adjust(designated, 'business_id=$2', [brand2]);
    assert.equal((await rpc(a.session, 'doc-1', ref(designated, '2'))).kind, 'unavailable');
    await adjust(designated, 'business_id=$2', [brand]);
    await exec('update social_connections set consent_read=false where id=$1', [conn]);
    assert.equal((await rpc(chat, 'doc-1', ref(designated, '3'))).kind, 'unavailable');

    await exec('set local role service_role');
    await exec('select publish_monitor_disconnect($1,$2)', [a.actor, conn]);
    await exec('reset role');
    for (const session of [a.session, chat, f.session]) await legacy(session);
    assert.equal((await rpc(chat, 'doc-1', ref(designated, '3'))).kind, 'unavailable');
    await adjust(shared, 'direction_id=gen_random_uuid(),direction_version_id=gen_random_uuid()');
    assert.equal((await rpc(f.session, 'doc-1', ref(shared, '2'))).kind, 'unavailable');
    assert.equal((await rpc(chat, 'doc-1', ref(shared, '2'))).kind, 'library_directory');
  } finally { await exec('rollback'); }
  const draft = await one('select session_id v from opc_drafts where project_id=$1', [f.project]);
  assert.equal((await rpc(draft, 'library')).kind, 'unavailable');
  await exec(`insert into opc_topic_workspaces(draft_id,actor_id,request_id,source_version_id,source_hash,module_id,
    skill_id,revision_id,package_hash,session_id,material_revision)
    select draft_id,actor_id,gen_random_uuid(),$2,repeat('a',64),$3,$4,$5,repeat('b',64),$6,1 from opc_drafts where session_id=$1`,
  [draft, f.version, f.module, f.skill, f.revision, a.session]);
  assert.equal((await rpc(a.session, 'library')).kind, 'unavailable');
  const invalid = async scope => one(`insert into runtime_sessions(actor_id,scope,start_request_id,start_payload)
    values($1,$2,gen_random_uuid(),'{}') returning id v`, [a.actor, scope]);
  for (const scope of [{ kind: 'unknown' }, { kind: 'positioning_draft' }, { kind: 'positioning_draft', draftId: randomUUID() },
    { kind: 'work_item', workItemId: f.workItem, projectId: randomUUID() }]) {
    assert.equal((await rpc(await invalid(scope), 'admission')).kind, 'unavailable');
  }
  report.checks.push('scopes: keys, ACL, preflight and free/legacy reads, internal G-2 target/shared predicate, invalid/draft/topic refused');

  for (let i = 0; i < 12; i++) await bind(await item('00hidden' + i), brand2, 'shared');
  await visible(f.session, [old, designated, shared]);
  await adjust(shared, 'archived_at=now()');
  await visible(f.session, [old, designated]);
  await adjust(shared, "archived_at=null, access_mode='private'");
  await visible(f.session, [old, designated]);
  await exec("update library_item_scopes set tags='{Coffee}',favorite=true,revision=revision+1 where source_id=$1", [designated]);
  assert.equal((await rpc(f.session, 'doc-1', ref(designated))).kind, 'library_directory');
  const peer = new pg.Client({ host: c.host, port: c.port, database: c.database, user: c.user });
  await peer.connect();
  try {
    const hit = (await rpc(f.session, 'search:target')).hits[0];
    assert.equal(hit.accessRevision, '1');
    await peer.query('begin');
    await peer.query(`update library_item_scopes set access_mode='private',targets='{}',
      revision=revision+1,access_revision=access_revision+1 where source_id=$1`, [designated]);
    assert.equal((await rpc(f.session, 'doc-1', ref(designated))).kind, 'library_directory');
    await peer.query('commit');
    for (const q of ['doc-1','doc-1/page-1','doc-1/segment-1']) {
      assert.equal((await rpc(f.session, q, ref(designated))).kind, 'unavailable');
    }
    await adjust(designated, "access_mode='shared'");
    assert.equal((await rpc(f.session, 'doc-1', ref(designated))).kind, 'unavailable');
    assert.equal((await rpc(f.session, 'doc-1', ref(designated, '3'))).kind, 'library_directory');
    await exec('update library_documents set content_version=2 where id=$1', [designated]);
    await visible(f.session, [old]);
    await peer.query('begin');
    await peer.query('set local role service_role');
    await peer.query('select library_delete($1,$2)', [a.actor, shared]);
    assert.equal((await rpc(chat, 'doc-1', ref(shared, '3'))).kind, 'library_directory');
    await peer.query('commit');
    assert.equal((await rpc(chat, 'doc-1', ref(shared, '3'))).kind, 'unavailable');
    assert.equal(await one('select count(*)::int v from library_item_scopes where source_id=$1', [shared]), 0);
  } finally { await peer.end(); }
  report.checks.push('filter before limits, archive, private restore, labels, concurrent revoke/delete and stale references');

  const voice = randomUUID();
  await exec(`insert into voice_profile_versions(id,actor_id,request_id,version,status,profile,confirmed_at,sources)
    values($1,$2,gen_random_uuid(),1,'confirmed','{"tone":"x"}',now(),
    jsonb_build_array(jsonb_build_object('documentId',$3::uuid,'contentVersion',1)))`, [voice, a.actor, mine]);
  await exec('insert into voice_profiles(actor_id,confirmed_version_id,enabled) values($1,$2,true)', [a.actor, voice]);
  await exec('update opc_businesses set archived_at=now() where id=$1', [brand]);
  assert.equal((await rpc(chat, 'library')).kind, 'unavailable');
  assert.equal((await rpc(f.session, 'library')).kind, 'unavailable');
  await adjust(mine, 'business_id=null,detached=true');
  await adjust(mine, 'business_id=$2,detached=false', [brand2]);
  await exec('update opc_businesses set archived_at=null where id=$1', [brand]);
  assert.equal((await rpc(chat, 'doc-1', ref(mine))).kind, 'unavailable');
  assert.equal((await rpc(chat, 'doc-1', ref(mine, '3'))).kind, 'unavailable');
  const current = () => one("select voice_profile_current($1)->>'versionId' v", [a.actor]);
  assert.equal(await current(), voice);
  await exec('set role service_role');
  try { await exec('select library_delete($1,$2)', [a.actor, mine]); } finally { await exec('reset role'); }
  assert.equal(await current(), null);
  assert.equal(await one('select count(*)::int v from voice_profile_versions where id=$1', [voice]), 0);
  await exec('insert into opc_work_ui(actor_id,work_item_id,deleted) values($1,$2,true)', [a.actor, f.workItem]);
  assert.equal((await rpc(f.session, 'library')).kind, 'unavailable');
  await exec('update runtime_sessions set chat_account_id=null where id=$1', [chat]);
  assert.equal((await rpc(chat, 'library')).kind, 'unavailable');
  assert.deepEqual(await counts(), before);
  report.checks.push('archived brand, synthetic detach/rebind keeps legacy voice, true deletion cleans it, no turn/billing/publish writes');
}
