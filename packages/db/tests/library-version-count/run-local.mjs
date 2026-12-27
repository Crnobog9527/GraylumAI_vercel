// Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved.
// DB-PERF (0568): the library's per-account strategy version count must equal the length of that account's
// strategy history, under the same visibility rules, without building the history. Fixtures cover several accounts,
// several versions (shared root, a later shared version above the root, published account revisions, a revoked
// revision, an unpublished revision), a withdrawn source (its version erased) and an erased account.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { localDb, read } from '../runtime-view-perf/local-db.mjs';
import { erase } from '../content-erasure/cases.mjs';
import { rpc } from '../erasure-b2a/cases.mjs';

const db = await localDb();
try {
  db.sql(read('packages/db/tests/workspace-positioning/fixture.sql'));
  db.sql(read('packages/db/tests/content-erasure/fixture.sql'));
  const { client } = db;
  const actor = (await client.query('SELECT ws_test.actor() AS id')).rows[0].id;
  const seed = async () => {
    const f = (await client.query('SELECT d7_test.artifacts($1) AS f', [actor])).rows[0].f;
    const account = (await client.query('SELECT account_project_id id FROM opc_items WHERE work_item_id=$1', [f.workItem])).rows[0].id;
    const registration = (await client.query('SELECT registration FROM opc_drafts WHERE project_id=$1', [f.project])).rows[0].registration;
    return { ...f, account, registration };
  };
  const multi = await seed(), single = await seed(), withdrawn = await seed(), erased = await seed();

  // A later shared version above the account's root: outside the account's history.
  const laterRound = randomUUID();
  await client.query(`INSERT INTO artifact_rounds(id,project_id,revision_id,package_hash,workflow,workflow_hash,template_hash,state,steps)
    VALUES($1,$2,$3,$4,'{}',$5,$5,'published','{}')`, [laterRound, multi.project, multi.revision, 'b'.repeat(64), 'c'.repeat(64)]);
  await client.query(`INSERT INTO artifact_versions(id,project_id,round_id,version,report,report_hash,evidence_ids)
    VALUES($1,$2,$3,2,'{}',$4,'[]')`, [randomUUID(), multi.project, laterRound, 'e'.repeat(64)]);

  // Account strategy revisions of the multi-version account, each in its own draft project.
  const revision = async ({ published = true, revoked = false, current = false }) => {
    const project = randomUUID(), round = randomUUID(), request = randomUUID(), version = randomUUID();
    const draft = await rpc(client, 'bill2_create_draft', actor);
    await client.query(`INSERT INTO artifact_projects(id,actor_id,module_id,skill_id,work_kind)
      VALUES($1,$2,$3,$4,'positioning')`, [project, actor, multi.module, multi.skill]);
    const session = (await client.query(`INSERT INTO runtime_sessions(actor_id,scope,start_request_id,start_payload)
      VALUES($1,$2,$3,'{}') RETURNING id`, [actor, { kind: 'positioning_draft', draftId: draft }, request])).rows[0].id;
    await client.query(`INSERT INTO artifact_rounds(id,project_id,revision_id,package_hash,workflow,workflow_hash,template_hash,state,steps)
      VALUES($1,$2,$3,$4,'{}',$5,$5,$6,'{}')`,
      [round, project, multi.revision, 'b'.repeat(64), 'c'.repeat(64), published ? 'published' : 'draft']);
    await client.query("INSERT INTO opc_drafts VALUES($1,$2,$3,$4,$5,$6,$7,'mentor')",
      [draft, actor, project, round, session, request, multi.registration]);
    await client.query(`INSERT INTO artifact_versions(id,project_id,round_id,version,report,report_hash,evidence_ids)
      VALUES($1,$2,$3,1,'{}',$4,'[]')`, [version, project, round, 'e'.repeat(64)]);
    if (revoked) await client.query('UPDATE bill2_drafts SET revoked=true WHERE id=$1', [draft]);
    await client.query(`INSERT INTO opc_account_strategy_drafts(account_project_id,draft_id,actor_id,
      root_source_version_id,base_source_version_id,base_account_revision,current,ownership) VALUES($1,$2,$3,$4,$4,0,$5,'revision')`,
      [multi.account, draft, actor, multi.version, current]);
    return version;
  };
  await revision({});
  await revision({});
  await revision({ revoked: true });
  await revision({ published: false });
  await revision({ current: true });

  assert.equal((await erase(client, withdrawn, 'artifact', withdrawn.project)).status, 'deleted');
  assert.equal((await erase(client, erased, 'artifact', erased.account)).status, 'deleted');

  const library = (await client.query('SELECT opc_library($1) AS v', [actor])).rows[0].v;
  const accounts = library.businesses.flatMap(b => b.accounts);
  const counted = {};
  for (const account of accounts) {
    // The library value before 0568: the length of the account's history when its source is live, else 0.
    let expected = 0;
    if (account.sourceVersionId !== null) {
      const history = await rpc(client, 'opc_account_strategy_history', actor, account.projectId);
      const visible = (await client.query(
        'SELECT version_id FROM opc_account_strategy_versions($1,$2) ORDER BY ordinal DESC', [actor, account.projectId])).rows;
      assert.deepEqual(history.map(v => v.id), visible.map(v => v.version_id), 'history lists exactly the counted versions');
      expected = history.length;
    }
    assert.equal(account.sourceVersion, expected, `version count for ${account.projectId}`);
    counted[account.projectId] = account.sourceVersion;
  }
  // Root + three published, unrevoked revisions; the later shared version and the revoked and unpublished
  // revisions are not visible.
  assert.equal(counted[multi.account], 4);
  assert.equal(counted[single.account], 1);
  assert.equal(counted[withdrawn.account], 0, 'withdrawn source: the library stays readable and shows no versions');
  await assert.rejects(rpc(client, 'opc_account_strategy_history', actor, withdrawn.account), /OPC_DENIED/);
  await assert.rejects(rpc(client, 'opc_account_strategy_history', actor, erased.account), /CONTENT_ERASED/);
  if (erased.account in counted) assert.equal(counted[erased.account], 0);

  // The helper is internal: no API role may call it.
  for (const role of ['anon', 'authenticated', 'service_role']) {
    const allowed = (await client.query(
      "SELECT has_function_privilege($1,'public.opc_account_strategy_versions(uuid,uuid)','EXECUTE') v", [role])).rows[0].v;
    assert.equal(allowed, false, `${role} cannot execute opc_account_strategy_versions`);
  }
  console.log('PASS: library version counts equal history lengths across multi-account, multi-version, withdrawn and erased fixtures');
} finally {
  await db.close();
}
