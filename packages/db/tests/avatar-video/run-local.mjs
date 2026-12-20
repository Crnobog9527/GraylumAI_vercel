/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
// Only the disposable database loads this unnumbered migration candidate. No deployment or real Vault credentials.
import assert from 'node:assert/strict';
import { localDb, read } from '../runtime-view-perf/local-db.mjs';
import { checkPreparations } from './preparations.mjs';

const db = await localDb(), c = db.client;
const report = { checks: [] };
const v = async (sql, args = []) => (await c.query(sql, args)).rows[0]?.v;
const profile = role => v('INSERT INTO profiles(id,credits,role) VALUES(gen_random_uuid(),0,$1) RETURNING id v', [role]);
const set = (slot, value, revision, actor) => v('SELECT platform_secret_set($1,$2,$3,$4) v', [slot, value, revision, actor]);
const readSecret = slot => v('SELECT platform_secret_read($1) v', [slot]);
const status = async slot => (await v('SELECT platform_secret_status() v')).find(row => row.slot === slot);
const audits = () => v("SELECT jsonb_agg(details) v FROM user_activity_logs WHERE action LIKE 'platform_secret_%'");
const code = (promise, expected) => assert.rejects(promise, e => e.code === expected);
const CANARY = 'LOCALAVATARCANARY';
const fake = tail => 'test-' + CANARY + '-only-' + tail;
try {
  const admin = await profile('admin'), user = await profile('user'), other = await profile('user');
  await c.query(read('packages/db/tests/platform-secrets/vault_stub.sql'));
  await set('openrouter', fake('e5f6'), 0, admin);
  const preparation = read('packages/db/tests/avatar-video/avatar_video_preparation.sql');
  const audit = read('packages/db/tests/erasure-coverage-audit.sql');
  assert.deepEqual((await c.query(audit)).rows, []);
  const previous = await v('SELECT platform_secret_status() v');
  await c.query(preparation);
  const extended = await v('SELECT platform_secret_status() v');
  assert.deepEqual(extended.slice(0, 8), previous);
  assert.deepEqual(extended.slice(8).map(row => row.slot), ['heygen', 'heygen_webhook']);
  await c.query('SET ROLE service_role');
  for (const slot of ['heygen', 'heygen_webhook']) {
    await code(set(slot, fake('abcd'), 0, user), '42501');
    const result = await set(slot, fake(slot.slice(-4)), 0, admin);
    assert.ok(!JSON.stringify(result).includes(CANARY));
    await code(set(slot, fake('efgh'), 0, admin), 'PT409');
  }
  await c.query('RESET ROLE');
  await c.query(preparation);
  for (const slot of ['heygen', 'heygen_webhook']) {
    assert.equal(await readSecret(slot), fake(slot.slice(-4)));
    assert.equal((await status(slot)).last4, slot.slice(-4));
  }
  assert.equal(await readSecret('openrouter'), fake('e5f6'));
  assert.ok(!JSON.stringify(await audits()).includes(CANARY));
  report.checks.push('HeyGen key and webhook stay separate and masked; replay preserves old and new Vault entries');
  assert.deepEqual((await c.query(audit)).rows, []);
  await checkPreparations(db, user, other, report);

  console.log(JSON.stringify(report));
} finally { await db.close(); }
