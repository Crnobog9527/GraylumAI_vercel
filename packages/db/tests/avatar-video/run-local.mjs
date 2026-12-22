/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
// Migration 0572. Disposable local PostgreSQL and synthetic Vault entries only.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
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
  // 0577 adds the 'openai' slot in place; reapplying 0572 alone would drop it.
  const preparation = read('packages/db/migrations/0572_avatar_video_preparation.sql')
    + read('packages/db/migrations/0577_openai_moderation_secret.sql');
  const audit = read('packages/db/tests/erasure-coverage-audit.sql');
  assert.deepEqual((await c.query(audit)).rows, []);
  const previous = await v('SELECT platform_secret_status() v');
  await c.query(preparation);
  const extended = await v('SELECT platform_secret_status() v');
  assert.deepEqual(extended, previous);
  assert.deepEqual(extended.slice(0, 8).map(row => row.slot),
    ['openrouter','postforme','postforme_webhook','tikhub','parallel','firecrawl','resend','shotviva']);
  assert.ok(extended.slice(8).every(row => !row.configured && row.revision === 0 && row.last4 === null));
  assert.deepEqual(extended.slice(8).map(row => row.slot), ['heygen', 'heygen_webhook', 'openai']);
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
  const receipts = () => c.query('SELECT * FROM avatar_video_preparations ORDER BY actor_id, request_id').then(result => result.rows);
  const saved = await receipts();
  assert.equal(saved.length, 1);
  await c.query(preparation);
  assert.deepEqual(await receipts(), saved);
  report.checks.push('repeat application preserves outstanding preparations');

  // Model the committed close request, then run the real account scrub on the remaining owner's script.
  await c.query("UPDATE profiles SET status='deleted',is_deleted='true',deleted_at=now() WHERE id=$1", [other]);
  await c.query(`INSERT INTO account_erasure_requests(profile_id,request_id,confirmed_at)
    VALUES($1,$2,now()-interval '1 minute')`, [other, randomUUID()]);
  const scrub = await v('SELECT account_erasure_scrub_content($1) v', [other]);
  assert.notEqual(scrub.retry, true);
  assert.equal(scrub.opc_content_versions, 1);
  assert.deepEqual(await receipts(), []);
  report.checks.push('account scrub removes all remaining preparations');

  console.log(JSON.stringify(report));
} finally { await db.close(); }
