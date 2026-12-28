/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
// Disposable PostgreSQL only. Exercise the real close and the legacy recovery RPC. No model or remote writes.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { read } from '../runtime-view-perf/local-db.mjs';

const commands = [
  'voice_import_selected(uuid,uuid,uuid,jsonb,uuid,text[])',
  'voice_selection_preview(uuid,uuid,uuid,jsonb)', 'voice_generation_begin(uuid,uuid,uuid,uuid,jsonb)',
  'voice_state(uuid,uuid)', 'voice_profile_confirm(uuid,uuid,integer,jsonb,uuid,boolean)',
  'voice_profile_delete(uuid,uuid,uuid,integer)',
];
export async function selectedCases({ c, one, account, peer, report }, { profile, openVoice, closeVoice, call }) {
  for (const role of ['anon', 'authenticated', 'service_role']) {
    for (const f of commands) assert.equal(await one("select has_function_privilege($1,$2,'execute') v", [role, f]), false);
  }
  await c.query(read('packages/db/tests/voice/fixture.sql'));
  // Only this test database can issue selected commands. Restore its grants even on failure.
  await c.query('grant execute on function ' + commands.join(',') + ' to service_role');
  try {
    const actor = await account(), a = actor.actor, other = await account();
    const sql = (query, args) => c.query(query, args);
    const svc = async (query, args, client = c) => {
      await client.query('set role service_role');
      try { return await one('select ' + query + ' v', args, client); }
      finally { await client.query('reset role').catch(error => { if (error.code !== '25P02') throw error; }); }
    };
    const f = await one('select d7_test.artifacts($1) v', [a]);
    const ac = await one('select account_project_id v from opc_items where work_item_id=$1', [f.workItem]);
    const b = await one('select business_id v from opc_accounts where project_id=$1', [ac]);
    await sql("update artifact_projects set work_kind='script',source_project_id=$1 where id=$2", [ac, f.workItem]);
    const b2 = await one("insert into opc_businesses(actor_id,name) values($1,'across') returning id v", [a]);
    const extra = async business => {
      const id = randomUUID();
      await sql(`insert into artifact_projects(id,actor_id,module_id,skill_id,account,work_title,current_version)
        values($1::uuid,$2,$3,$4,'account-'||$1::text,'sample',0)`, [id, a, f.module, f.skill]);
      await sql(`insert into opc_accounts(project_id,actor_id,platform,account_key,source_version_id,business_id)
        values($1::uuid,$2,'fixture','acct-'||$1::text,$3,$4)`, [id, a, f.version, business]);
      return id;
    };
    const chat = id => one("select opc_account_chat_start($1,$2,$3)->>'sessionId' v", [a, randomUUID(), id]);
    const same = await chat(ac), across = await chat(await extra(b2)), sibling = await extra(b);
    const free = await one(`insert into runtime_sessions(actor_id,scope,start_request_id,start_payload)
      values($1,jsonb_build_object('kind','positioning_draft','draftId',bill2_create_draft($1)),$2,'{}') returning id v`, [a, randomUUID()]);
    const doc = (name, purpose = 'authored', count = 2, bytes = 40) =>
      one('select voice_test.doc($1,$2,$3,$4,$5) v', [a, name, purpose, count, bytes]);
    const bind = (id, brand = b, targets = null) => sql(`insert into library_item_scopes
      (actor_id,source_kind,source_id,document_id,business_id,source_version,source_purpose,access_mode,targets)
      values($1,'document',$2,$2,$3,1,'authored',$4,$5)`, [a, id, brand, targets ? 'targets' : 'shared', targets ?? {}]);
    const change = (id, set, args = []) => sql(`update library_item_scopes set revision=revision+1,
      access_revision=access_revision+1,${set} where source_id=$1`, [id, ...args]);
    const chosen = (id, rev = '1') => ({ documentId: id, contentVersion: 1, accessRevision: rev });
    const state = (sid = same) => svc('voice_state($1,$2)', [a, sid]);
    const current = sid => svc('voice_profile_current($1,$2)', [a, sid]).then(r => r.versionId);
    const compareScope = async (version, sid, expected) => {
      const { rows: [result] } = await sql(`select voice_visible(x,$2) as entry,
        voice_turn_visible(x,$2,null) as checkpoint from voice_profile_versions x where x.id=$1`, [version, sid]);
      assert.deepEqual(result, { entry: expected, checkpoint: expected });
    };
    const get = (id, sid) => svc('voice_profile_read($1,$2,$3)', [a, id, sid]);
    const begin = (items, r = randomUUID(), sid = same, client = c) =>
      svc('voice_generation_begin($1,$2,$3,$4,$5)', [a, r, sid, b, JSON.stringify(items)], client);
    const confirm = (id, revision, result = profile, restore = false, client = c) =>
      svc('voice_profile_confirm($1,$2,$3,$4,$5,$6)', [a, id, revision, result, same, restore], client);
    const finish = id => svc('voice_generation_finish($1,$2,$3,null,false)', [a, id, profile]);
    const remove = (id, rev) => svc('voice_profile_delete($1,$2,$3,$4)', [a, id, same, rev]);
    const erase = id => svc('library_delete($1,$2)', [a, id]);
    const enabled = (rev, on) => svc('voice_profile_set_enabled($1,$2,$3)', [a, rev, on]);
    await sql("update profiles set membership_level='gold' where id=$1", [a]);
    // Claiming a legacy source while generating or waiting for confirmation never costs a second reading.
    for (const during of [true, false]) {
      await sql('begin');
      try {
        const d = await doc('old'), v = (await svc('voice_generation_begin($1,$2)', [a, randomUUID()])).version.id;
        if (during) await bind(d);
        assert.equal((await finish(v)).status, 'draft');
        if (!during) await bind(d);
        assert.equal((await svc('voice_state($1)', [a])).latest.status, 'draft');
        assert.equal((await svc('voice_profile_confirm($1,$2,1,$3)', [a, v, profile])).needsUpdate, false);
        await change(d, 'business_id=$2', [b2]);
        assert.equal((await svc('voice_state($1)', [a])).needsUpdate, false);
        assert.equal(await current(free), v);
      } finally { await sql('rollback'); }
    }
    const seed = await doc('selected');
    const legacy = (await svc('voice_generation_begin($1,$2)', [a, randomUUID()])).version.id;
    await finish(legacy);
    await svc('voice_profile_confirm($1,$2,1,$3)', [a, legacy, profile]);
    await bind(seed);
    assert.equal((await svc('voice_state($1)', [a])).needsUpdate, false);
    const ignored = await doc('ignored'), ref = await doc('ref', 'reference'), wrong = await doc('across');
    const second = await doc('second'), big = await doc('big', 'authored', 20, 4000);
    await bind(ignored, b, { [ac]: 'fixture' });
    await bind(second, b, { [sibling]: 'fixture' });
    await bind(wrong, b2);
    await bind(big);
    assert.equal(await current(same), legacy);
    for (const sid of [free, same, across, f.session]) await compareScope(legacy, sid, true);
    assert.equal(await current(null), legacy);
    assert.equal((await svc('voice_state($1)', [a])).documents.length, 0);
    await assert.rejects(svc('voice_generation_begin($1,$2,$3)', [a, randomUUID(), [seed]]), /VOICE_NO_CORPUS/);
    for (const items of [[chosen(ref)], [chosen(wrong)], [chosen(ignored), chosen(second)], [chosen(seed, '2')],
      [chosen(seed), chosen(seed)], [{ ...chosen(seed), contentVersion: 2 }]]) await assert.rejects(begin(items), /VOICE_STALE/);
    await assert.rejects(begin([chosen(seed)], randomUUID(), across), /VOICE_INVALID/);
    const preview = await svc('voice_selection_preview($1,$2,$3,$4)', [a, same, b, JSON.stringify([chosen(big)])]);
    assert.equal(preview.material[0].truncated, true);
    assert.equal(preview.material[0].text, undefined);
    await sql('begin');
    try {
      const picks = [];
      for (let i = 0; i < 10; i++) {
        const id = await doc('eight-' + i, 'authored', 1, 8000);
        await bind(id);
        picks.push(chosen(id));
      }
      const plan = await svc('voice_selection_preview($1,$2,$3,$4)', [a, same, b, JSON.stringify(picks)]);
      assert.equal(plan.bytes, 56000);
      assert.equal(plan.material.length, 7);
      assert.equal(plan.skipped.length, 3);
      assert.ok(plan.skipped.every(d => d.reason === 'limit'));
      assert.ok(plan.material.every(d => !('text' in d)));
      const skipped = plan.skipped[0].documentId;
      await change(skipped, "access_mode='targets',targets=$2", [{ [ac]: 'fixture' }]);
      const exact = picks.map(d => d.documentId === skipped ? chosen(skipped, '2') : d);
      const r = randomUUID(), learned = await begin(exact, r);
      assert.equal(learned.version.shared, true);
      assert.deepEqual(learned.version.sources.map(d => d.documentId), plan.material.map(d => d.documentId));
      assert.equal(learned.material.reduce((n, d) => n + Buffer.byteLength(d.text), 0), plan.bytes);
      await erase(skipped);
      assert.equal((await finish(learned.version.id)).status, 'draft');
      assert.equal((await begin(exact, r)).replayed, true);
    } finally { await sql('rollback'); }
    assert.ok(preview.bytes <= 60000 && preview.replaces);
    await sql("update profiles set membership_level='free' where id=$1", [a]);
    await assert.rejects(begin([chosen(seed)]), /MEMBERSHIP_REQUIRED/);
    assert.equal(await current(free), legacy);
    await sql("update profiles set membership_level='gold' where id=$1", [a]);
    // Keep a real legacy draft open while a selected version becomes current. A refresh cannot
    // resolve that conflict, and the old signature must never replace the selected version.
    await sql('begin');
    try {
      await doc('legacy-only');
      const old = (await svc('voice_generation_begin($1,$2)', [a, randomUUID()])).version.id;
      await finish(old);
      const selected = (await begin([chosen(seed)])).version.id;
      await finish(selected);
      const adopted = await confirm(selected, (await state()).revision);
      assert.equal((await svc('voice_state($1)', [a])).latest.id, old);
      await sql('savepoint old_page');
      await assert.rejects(svc('voice_profile_confirm($1,$2,$3,$4)', [a, old, adopted.revision, profile]), /VOICE_SELECTED_ACTIVE/);
      await sql('rollback to old_page');
      assert.equal(await current(same), selected);
    } finally { await sql('rollback'); }

    // Rename and learning both lock profiles first. Hold the UI write until learning queues.
    const request = randomUUID(), gate = await peer(), renamer = await peer();
    const versionCount = r => one('select count(*)::int v from voice_profile_versions where actor_id=$1 and request_id=$2', [a, r]);
    const waitForBlock = async (blocker, blocked, table) => {
      for (let i = 0; i < 100; i++) {
        if (await one(`select $1=any(pg_blocking_pids($2)) and exists(
          select from pg_locks where pid=$2 and relation=$3::regclass) v`,
          [blocker.processID, blocked.processID, table], gate)) return;
        await new Promise(resolve => setTimeout(resolve, 10));
      }
      assert.fail('expected blocking on ' + table);
    };
    const learnDuringRename = async () => {
      await waitForBlock(gate, renamer, 'opc_account_ui');
      const [learned] = await Promise.all([
        begin([chosen(seed)], request),
        waitForBlock(renamer, c, 'profiles').then(() => gate.query('rollback')),
      ]);
      return learned;
    };
    let first;
    try {
      await gate.query('begin');
      await gate.query('lock table opc_account_ui in share mode');
      await sql("set statement_timeout='2s'");
      const [renamed, learned] = await Promise.all([
        svc('opc_account_ui_change($1,$2,$3,$4,$5)', [a, randomUUID(), ac, 1, '新名字'], renamer),
        learnDuringRename(),
      ]);
      assert.equal(renamed.displayName, '新名字');
      first = learned;
    } finally {
      await gate.end();
      await renamer.end();
      await sql('reset statement_timeout');
    }
    const id = first.version.id;
    assert.equal(first.replayed, false);
    assert.equal(await versionCount(request), 1);
    assert.equal(await current(same), legacy);
    report.checks.push('selected: legacy draft cannot overwrite, learning queues behind rename and creates one version');
    assert.deepEqual(first.material.map(d => d.documentId), [seed]);
    await sql("update voice_profile_versions set created_at=now()-interval '31 days' where id=$1", [id]);
    assert.equal((await begin([chosen(seed)], request)).material, undefined);
    await assert.rejects(begin([chosen(ignored)], request), /VOICE_REQUEST_CONFLICT/);
    await assert.rejects(svc('voice_generation_begin($1,$2)', [a, request]), /VOICE_REQUEST_CONFLICT/);
    const turn = await openVoice(actor, id);
    await call(actor, turn.turnId);
    const labels = [seed, ignored].map(documentId => ({ documentId, type: 'post', topics: ['topic'] }));
    await closeVoice(actor, turn.turnId, 'completed', { result: { versionId: id, profile, documents: labels } });
    const draft = await state();
    assert.equal(draft.latest.status, 'draft');
    assert.deepEqual(draft.latest.documents, labels.slice(0, 1));
    assert.equal(draft.confirmed.id, legacy);
    assert.equal((await state(across)).latest, null);
    assert.equal((await svc('voice_state($1)', [a])).latest, null);
    await assert.rejects(svc('voice_profile_confirm($1,$2,$3,$4)', [a, id, draft.revision, profile]), /VOICE_VERSION_GONE/);
    await assert.rejects(confirm(id, draft.revision, {}), /VOICE_INVALID/);
    await sql("update profiles set membership_level='free' where id=$1", [a]);
    assert.equal((await begin([chosen(seed)], request)).replayed, true);
    const p = await peer();
    try {
      const results = await Promise.allSettled([confirm(id, draft.revision), confirm(id, draft.revision, profile, false, p)]);
      assert.equal(results.filter(r => r.status === 'fulfilled').length, 1);
      assert.match(results.find(r => r.status === 'rejected').reason.message, /VOICE_REVISION_CONFLICT/);
    } finally { await p.end(); }
    for (const sid of [free, same, f.session]) {
      await compareScope(id, sid, true);
      assert.equal(await current(sid), id);
      assert.deepEqual((await get(id, sid)).profile, profile);
      assert.equal((await svc('voice_examples_read($1,$2,$3,$4)', [a, id, [seed, ignored], sid])).length, 1);
    }
    for (const sid of [across, randomUUID(), other.session, actor.session, null]) {
      await compareScope(id, sid, false);
      assert.equal(await current(sid), null);
      assert.equal(await get(id, sid), null);
      assert.deepEqual(await svc('voice_examples_read($1,$2,$3,$4)', [a, id, [seed], sid]), []);
    }
    assert.equal(await svc('voice_profile_read($1,$2)', [a, id]), null);
    assert.equal((await svc('voice_profile_current($1)', [a])).versionId, null);
    assert.deepEqual(await svc('voice_examples_read($1,$2,$3)', [a, id, [seed]]), []);
    assert.equal((await state()).needsUpdate, false);
    report.checks.push('selected: locked subset, byte cap, actual turn close, one concurrent confirmation, free/brand/work/legacy access');
    const edited = await confirm(id, (await state()).revision, { ...profile, tone: 'edited' });
    assert.notEqual(edited.confirmed.id, id);
    assert.equal(edited.history[0].id, id);
    assert.ok(!(await state(across)).history.some(v => v.id === id));
    assert.equal((await svc('voice_profile_current($1,$2)', [a, across])).applicable, false);
    await assert.rejects(svc('voice_generation_begin($1,$2)', [a, randomUUID()]), /VOICE_SELECTED_ACTIVE/);
    await sql("update profiles set membership_level='gold' where id=$1", [a]);
    const restored = await confirm(id, edited.revision, profile, true);
    assert.notEqual(restored.confirmed.id, id);
    assert.equal(restored.confirmed.businessId, b);
    const off = await enabled(restored.revision, false);
    assert.equal(await current(free), null);
    assert.equal(await get(restored.confirmed.id, free), null);
    await enabled(off.revision, true);
    await sql('begin');
    try {
      const two = await doc('two');
      await bind(two, b, { [ac]: 'fixture', [sibling]: 'fixture' });
      const v = (await begin([chosen(two)])).version.id;
      await finish(v);
      await confirm(v, (await state()).revision);
      await sql('savepoint before_narrow');
      await sql("update voice_profile_versions set allowed_targets=$2 where id=$1", [v, { [ac]: 'wrong' }]);
      await compareScope(v, f.session, false);
      await sql('rollback to before_narrow');
      for (const revoke of [
        () => sql("update opc_accounts set account_key='erased:'||project_id,erased_at=now() where project_id=$1", [sibling]),
        () => change(two, 'targets=$2', [{ [ac]: 'fixture' }]),
      ]) {
        await revoke();
        await compareScope(v, f.session, true);
        assert.equal(await current(f.session), v);
        assert.deepEqual((await state()).confirmed.targets, { [ac]: 'fixture' });
        const copy = await confirm(v, (await state()).revision, { ...profile, tone: 'retained' });
        assert.deepEqual(copy.confirmed.targets, { [ac]: 'fixture' });
        await sql('rollback to before_narrow');
      }
    } finally { await sql('rollback'); }
    const restricted = (await begin([chosen(ignored), chosen(seed)])).version;
    assert.deepEqual(restricted.targets, { [ac]: 'fixture' });
    assert.equal(restricted.shared, false);
    await finish(restricted.id);
    await remove(restricted.id, (await state()).revision);
    const pending = (await begin([chosen(ignored)])).version.id;
    assert.equal((await finish(pending)).status, 'draft');
    const abandoned = await remove(pending, (await state()).revision);
    assert.equal(abandoned.confirmed.id, restored.confirmed.id);
    const during = (await begin([chosen(ignored)])).version.id;
    await sql("update library_documents set purpose='reference' where id=$1", [ignored]);
    assert.equal((await finish(during)).status, 'stale');
    await assert.rejects(confirm(during, abandoned.revision), /VOICE_STALE/);
    assert.equal((await state()).needsUpdate, false);
    await change(seed, 'archived_at=now()');
    assert.equal((await state()).needsUpdate, true);
    assert.equal(await current(same), restored.confirmed.id);
    assert.deepEqual(await svc('voice_examples_read($1,$2,$3,$4)', [a, restored.confirmed.id, [seed], same]), []);
    await change(seed, 'archived_at=null');
    const late = (await begin([chosen(seed, '3')])).version.id;
    const live = await openVoice(actor, late);
    await call(actor, live.turnId);
    await change(seed, 'business_id=$2', [b2]);
    assert.equal(await current(free), null);
    assert.equal((await state()).revision, abandoned.revision + 1);
    assert.equal(await get(restored.confirmed.id, free), null);
    assert.deepEqual((await get(legacy, same)).profile, profile);
    assert.equal((await closeVoice(actor, live.turnId, 'completed', { result: { versionId: late, profile } })).closeKind, 'erased');
    assert.equal((await finish(late)).status, 'stale');
    assert.equal(await one('select profile v from voice_profile_versions where id=$1', [late]), null);
    await erase(seed);
    assert.equal(await one('select count(*)::int v from voice_profile_versions where actor_id=$1 and sources @> $2',
      [a, JSON.stringify([{ documentId: seed }])]), 0);
    assert.equal((await finish(late)).status, 'deleted');
    assert.ok(await one('select deleted_at is null v from library_documents where id=$1', [ignored]));
    const imported = await doc('imported');
    const conn = await one(`insert into social_connections(actor_id,business_id,account_project_id,role,source,
      platform,profile_ref,status,consent_read) values($1,$2,$3,'own','tikhub','fixture','sample','connected',false) returning id v`, [a, b, ac]);
    await sql(`insert into library_document_imports(document_id,actor_id,connection_id,platform,platform_post_id)
      values($1,$2,$3,'fixture','sample')`, [imported, a, conn]);
    await bind(imported);
    await assert.rejects(begin([chosen(imported)]), /VOICE_STALE/);
    await sql('update social_connections set consent_read=true where id=$1', [conn]);
    // A pre-existing synthetic cache, no supplier or billing operation.
    await sql('begin');
    try {
      await sql("insert into system_settings(key,value) values('library_upload_enabled','true') on conflict(key) do update set value='true'");
      await sql(`insert into membership_plans(name,level,allow_fusion_review,allow_fusion_compare,library_storage_bytes)
        select 'Gold','gold',false,false,50000000 where not exists(select from membership_plans where level='gold')`);
      await sql("update membership_plans set library_storage_bytes=50000000 where level='gold'");
      const rid = randomUUID();
      await sql(`insert into social_billed_reads(id,actor_id,connection_id,refresh_id,request_key,model,run_id,state,token,result)
        values($1,$2,$3,gen_random_uuid(),repeat('a',64),'tikhub:/posts',gen_random_uuid(),'answered',gen_random_uuid(),$4)`,
        [rid, a, conn, { route: '/posts', items: [{ fields: { id: 'post', title: 'example' } }] }]);
      const take = (sid, cached, ids) => svc('voice_import_selected($1,$2,$3,$4,$5,$6)', [a, sid, conn, { fixture: '/posts' }, cached, ids]);
      assert.deepEqual(await take(same, rid, ['post']), { imported: 1, skipped: 0 });
      assert.deepEqual(await take(same, rid, ['post']), { imported: 0, skipped: 1 });
      assert.equal(await one(`select d.voice_restricted v from library_document_imports i join library_documents d on d.id=i.document_id
        where i.actor_id=$1 and i.connection_id=$2 and i.platform_post_id='post'`, [a, conn]), true);
      for (const args of [[across, rid, ['post']], [same, randomUUID(), ['post']], [same, rid, ['missing']]]) {
        await sql('savepoint before_refusal');
        await assert.rejects(take(...args), /VOICE_IMPORT_NOTHING/);
        await sql('rollback to before_refusal');
      }
    } finally { await sql('rollback'); }
    // The server-side statement timeout is just a test guard. A lock timeout would itself
    // raise lock_not_available and could hide a missing NOWAIT clause.
    const holder = await peer(), importRequest = randomUUID();
    try {
      await sql("set statement_timeout='2s'");
      for (const [query, key] of [
        ['select project_id from opc_accounts where project_id=$1 for update', ac],
        ['select id from opc_businesses where id=$1 for update', b],
        ['select id from social_connections where id=$1 for update', conn],
      ]) {
        await holder.query('begin');
        assert.equal((await holder.query(query, [key])).rowCount, 1);
        await assert.rejects(begin([chosen(imported)], importRequest), /VOICE_GRANT_BUSY/);
        assert.equal(await versionCount(importRequest), 0);
        await holder.query('rollback');
      }
    } finally { await holder.end(); await sql('reset statement_timeout'); }
    const retry = await begin([chosen(imported)], importRequest);
    assert.equal(retry.replayed, false);
    assert.equal(await versionCount(importRequest), 1);
    report.checks.push('selected: account, brand and connection locks return busy without a version, same request succeeds');
    const own = retry.version;
    assert.deepEqual(own.targets, { [ac]: 'fixture' });
    assert.equal(own.shared, false);
    await finish(own.id);
    await confirm(own.id, (await state()).revision);
    await sql('update social_connections set consent_read=false where id=$1', [conn]);
    assert.equal(await current(free), null);
    await sql('update social_connections set consent_read=true where id=$1', [conn]);
    assert.equal(await get(own.id, same), null);
    const active = (await begin([chosen(second)])).version.id;
    await finish(active);
    await confirm(active, (await state()).revision);
    assert.equal(await current(free), active);
    assert.equal(await current(f.session), null);
    // Hiding an archived brand must not strand its current profile or disclose its contents elsewhere.
    await sql('begin');
    try {
      await sql('update opc_businesses set archived_at=now() where id=$1', [b]);
      const personal = await state(free);
      assert.equal(personal.confirmed, null);
      const item = personal.archived.find(x => x.id === active);
      assert.deepEqual(item, { id: active, version: item.version });
      assert.equal(await get(active, free), null);
      assert.deepEqual((await state(across)).archived, []);
      assert.equal((await svc('voice_state($1)', [a])).archived, undefined);
      await sql('savepoint hidden');
      await assert.rejects(svc('voice_profile_delete($1,$2,$3,$4)', [a, active, across, personal.revision]), /VOICE_VERSION_GONE/);
      await sql('rollback to hidden');
      await svc('voice_profile_delete($1,$2,$3,$4)', [a, active, free, personal.revision]);
      assert.equal(await one('select count(*)::int v from voice_profile_versions where id=$1', [active]), 0);
      assert.equal(await one('select confirmed_version_id v from voice_profiles where actor_id=$1', [a]), null);
    } finally { await sql('rollback'); }
    assert.equal(await current(free), active);
    for (const [changeSql, key] of [
      ["update opc_accounts set account_key='erased:'||project_id,erased_at=now() where project_id=$1", sibling],
      ['update opc_businesses set name=null,erased_at=now() where id=$1', b],
    ]) {
      await sql('begin');
      try {
        await sql(changeSql, [key]);
        assert.equal(await current(free), null);
        assert.equal(await one('select confirmed_version_id v from voice_profiles where actor_id=$1', [a]), null);
        assert.equal(await one('select deleted_at is null v from library_documents where id=$1', [second]), true);
        if (key === b) assert.equal(await one('select origin_business_id v from voice_profile_versions where id=$1', [active]), null);
      } finally { await sql('rollback'); }
      assert.equal(await current(free), active);
    }
    await sql("update library_documents set purpose='reference' where id=$1", [second]);
    assert.equal((await state()).needsUpdate, true);
    assert.equal(await current(free), active);
    await change(second, "access_mode='private',targets='{}'");
    assert.equal(await current(free), null);
    assert.equal(await get(active, free), null);
    await sql('begin');
    try {
      await sql("update profiles set status='deleted',is_deleted='true' where id=$1", [a]);
      await sql(`insert into account_erasure_requests(profile_id,request_id,executor_token,confirmed_at)
        values($1,$2,$3,clock_timestamp()-interval '1 minute')`, [a, randomUUID(), randomUUID()]);
      for (const d of [ignored, second, imported, wrong, ref, big]) await svc('library_delete($1,$2,true)', [a, d]);
      for (const table of ['voice_profile_versions', 'library_document_imports', 'library_item_scopes', 'library_document_segments'])
        assert.equal(await one(`select count(*)::int v from ${table} where actor_id=$1`, [a]), 0);
    } finally { await sql('rollback'); }
    // Avoid relying on the future grants writer taking the account lock. Roll the withdrawal
    // back after verifying its effects, so each interleaving starts with the same live grant.
    const raceDoc = await doc('race');
    await bind(raceDoc, b, { [ac]: 'fixture' });
    const writer = await peer(), observer = await peer();
    const withdrawals = [
      () => change(raceDoc, "access_mode='private',targets='{}'"),
      () => sql('delete from library_item_scopes where source_id=$1', [raceDoc]),
      () => sql('update social_connections set consent_read=false where id=$1', [conn]),
      () => sql("update opc_accounts set account_key='erased:'||project_id,erased_at=now() where project_id=$1", [ac]),
      () => sql('update opc_businesses set name=null,erased_at=now() where id=$1', [b]),
    ];
    try {
      for (const [i, withdraw] of withdrawals.entries()) {
        const picks = [chosen(i === 2 ? imported : raceDoc)];
        const original = (await begin(picks)).version.id;
        await finish(original);
        const before = await confirm(original, (await state()).revision);
        for (const edit of [true, false]) {
          await sql('begin');
          try {
            await writer.query('begin');
            const id = edit
              ? (await confirm(original, before.revision, { ...profile, tone: 'race' }, false, writer)).confirmed.id
              : (await begin(picks, randomUUID(), same, writer)).version.id;
            const pending = withdraw();
            let waiting = false;
            for (let n = 0; n < 100 && !waiting; n++) {
              waiting = await one('select $1=any(pg_blocking_pids($2)) v', [writer.processID, c.processID], observer);
              if (!waiting) await new Promise(resolve => setTimeout(resolve, 10));
            }
            await writer.query('commit');
            await pending;
            assert.ok(waiting, 'withdrawal ' + i + ' did not wait for ' + (edit ? 'edit' : 'begin'));
            assert.equal(await current(free), null);
            assert.equal(await get(id, free), null);
            if (!edit) assert.equal((await finish(id)).status, 'stale');
            const personal = await state(free);
            const revoked = personal.revoked.find(v => v.id === id);
            assert.deepEqual(revoked, { id, version: revoked.version });
            assert.deepEqual((await state(same)).revoked, []);
            await svc('voice_profile_delete($1,$2,$3,$4)', [a, id, free, personal.revision]);
          } finally { await sql('rollback'); }
          if (!edit) {
            const latest = (await state()).latest;
            await finish(latest.id);
            await remove(latest.id, (await state()).revision);
          }
        }
      }
    } finally { await writer.end(); await observer.end(); }
    report.checks.push('selected: archived brand cleanup, 5 withdrawals racing both edit and generation start');
    report.checks.push('selected: over limit, legacy claims, partial withdrawal, lapse after learning, withdrawal racing edit');
    report.checks.push('selected: target and brand erasure, rollback, account source cleanup');
    report.checks.push('selected: membership, 31-day retry, import consent, target intersection and narrowing');
    report.checks.push('selected: edit, restore, disable, discard, stale recovery, revoke while running, late close, delete both modes');
  } finally {
    await c.query('revoke execute on function ' + commands.join(',') + ' from service_role');
  }
}
