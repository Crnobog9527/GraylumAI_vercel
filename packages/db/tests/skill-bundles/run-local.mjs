// Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved.
// DB-PERF step 2: read_skill_packages answers several modules in one call with exactly what read_skill_package answers for
// each of them alone, a refusal as null in its place; only the service role may call it; malformed requests are refused whole.
import assert from 'node:assert/strict';
import { localDb, read } from '../runtime-view-perf/local-db.mjs';

const db = await localDb();
try {
  db.sql(read('packages/db/tests/workspace-positioning/fixture.sql'));
  db.sql(read('packages/db/tests/content-erasure/fixture.sql'));
  const { client } = db;
  const query = (sql, params) => client.query(sql, params);
  const value = async (sql, params) => Object.values((await query(sql, params)).rows[0])[0];
  const signature = 'read_skill_packages(uuid,jsonb,integer)';
  for (const [role, allowed] of [['anon', false], ['authenticated', false], ['service_role', true], ['public', false]]) {
    const granted = role === 'public'
      ? await value(`SELECT coalesce(bool_or(grantee=0),false) FROM pg_proc, aclexplode(proacl) WHERE oid=$1::regprocedure`, [signature])
      : await value('SELECT has_function_privilege($1,$2,\'execute\')', [role, signature]);
    assert.equal(granted, allowed, role);
  }
  const actor = await value('SELECT ws_test.actor()');
  const deleted = await value('SELECT ws_test.actor()');
  const seed = a => value('SELECT d7_test.artifacts($1)', [a]);
  const [live, other, inactive] = [await seed(actor), await seed(actor), await seed(actor)];
  await query('UPDATE modules SET active=false WHERE id=$1', [inactive.module]);
  await query("UPDATE profiles SET is_deleted='true' WHERE id=$1", [deleted]);
  const skillOf = async m => value('SELECT skill_id FROM modules WHERE id=$1', [m]);
  const item = async (w, revisionId) => ({ moduleId: w.module, skillId: await skillOf(w.module), ...(revisionId !== undefined ? { revisionId } : {}) });
  const items = [await item(live), await item(other, other.revision), await item(inactive), await item(live, other.revision),
    { moduleId: live.module, skillId: '00000000-0000-4000-8000-000000000000' }];
  // What each single read answers: its bundle, or null when it is refused.
  async function single(a, one, bundle) {
    await query('SAVEPOINT one');
    try {
      const answer = await value('SELECT read_skill_package($1,$2,$3,$4,NULL,NULL,$5)', [a, one.moduleId, one.skillId, one.revisionId ?? null, bundle]);
      await query('RELEASE SAVEPOINT one');
      return answer;
    } catch { await query('ROLLBACK TO SAVEPOINT one'); return null; }
  }
  await query('BEGIN');
  try {
    for (const bundle of [-1, -2]) {
      for (const a of [actor, deleted]) {
        const many = await value('SELECT read_skill_packages($1,$2,$3)', [a, JSON.stringify(items), bundle]);
        const alone = [];
        for (const one of items) alone.push(await single(a, one, bundle));
        assert.deepEqual(many, alone, `bundle ${bundle}`);
        if (a === actor) assert.deepEqual(many.map(x => x !== null), [true, true, false, false, false]);
        else assert.ok(many.every(x => x === null));
      }
    }
    assert.deepEqual(await value('SELECT read_skill_packages($1,\'[]\',-1)', [actor]), []);
  } finally { await query('ROLLBACK'); }
  const refused = async (items, bundle = -1) => {
    await assert.rejects(query('SELECT read_skill_packages($1,$2,$3)', [actor, items, bundle]), /resource unavailable/);
  };
  const one = JSON.stringify([await item(live)]);
  await refused(one, 2097152);
  await refused(one, 0);
  await refused(one, null);
  await refused('{"moduleId":"x"}');
  await refused(null);
  await refused(JSON.stringify(Array.from({ length: 65 }, () => ({ moduleId: live.module, skillId: live.module }))));
  await refused(JSON.stringify([{ moduleId: live.module }]));
  await refused(JSON.stringify([{ moduleId: live.module, skillId: 1 }]));
  await refused(JSON.stringify([{ moduleId: live.module, skillId: live.module, revisionId: 5 }]));
  await refused(JSON.stringify(['x']));
  console.log('skill-bundles: ok');
} finally {
  await db.close();
}
