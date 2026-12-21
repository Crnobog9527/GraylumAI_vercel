/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { test } from 'node:test';
import { approved, backupRows, run, stagingStores } from '../storage-r2-staging.mjs';
import { STAGING_PROJECT_REF } from '../e2e-core-path/seed-lib.mjs';

const base = 'https://' + STAGING_PROJECT_REF + '.supabase.co';
const env = { NEXT_PUBLIC_SUPABASE_URL: base, SUPABASE_SERVICE_ROLE_KEY: 'test', R2_ACCOUNT_ID: 'a'.repeat(32),
  R2_BUCKET: 'graylum-staging-files', R2_ACCESS_KEY_ID: 'test', R2_SECRET_ACCESS_KEY: 'test' };
const digest = createHash('sha256').update('abc').digest('hex');
const rows = ['chat-photos/a/1.jpg', 'profile-avatars/a/2.png'].map(k => [k, 'image/test', 3, digest]);

test('staging only and no implicit approval', () => {
  assert.equal(approved([]), false);
  for (const args of [['--apply'], ['--apply-owner-approved-wrong'], ['--apply', 'yes']]) assert.throws(() => approved(args));
  for (const change of [{ NEXT_PUBLIC_SUPABASE_URL: base + '.invalid' }, { R2_BUCKET: 'other' }, { R2_ENDPOINT: base },
    { R2_ACCOUNT_ID: '../other' }, { SUPABASE_SERVICE_ROLE_KEY: '' }]) assert.throws(() => stagingStores({ ...env, ...change }));
  assert.throws(() => backupRows(undefined));
});

test('dry run reads both copies, no writes, only approved objects can be removed', async () => {
  const calls = [];
  const stores = stagingStores(env, async (url, options) => {
    const target = new URL(url);
    const { method, headers, body, redirect } = options;
    calls.push(method);
    assert.equal(redirect, 'error');
    if (method === 'DELETE') {
      assert.equal(target.origin, base);
      const [name] = JSON.parse(body).prefixes;
      assert.deepEqual(JSON.parse(body), { prefixes: [name] });
      assert.ok(rows.some(([key]) => target.pathname + '/' + name === '/storage/v1/object/' + key));
      return Response.json([{ name }]);
    }
    assert.equal(method, 'GET');
    assert.equal(headers['accept-encoding'], 'identity');
    if (target.origin === base) assert.ok(rows.some(([key]) => target.pathname === '/storage/v1/object/authenticated/' + key));
    else {
      assert.equal(target.hostname, env.R2_ACCOUNT_ID + '.r2.cloudflarestorage.com');
      assert.ok(rows.some(([key]) => target.pathname === '/' + env.R2_BUCKET + '/' + key));
      assert.equal(headers.apikey, undefined);
    }
    return new Response('abc');
  });
  assert.equal((await run(stores, rows)).mode, 'verified');
  assert.deepEqual(calls, Array(4).fill('GET'));
  calls.length = 0;
  await run(stores, rows, true);
  assert.deepEqual(calls, [...Array(6).fill('GET'), 'DELETE', 'GET', 'GET', 'DELETE']);
  for (const key of ['other/a', 'chat-photos/', 'chat-photos/../a']) await assert.rejects(stores.remove(key), /Invalid key/);
});

test('missing or same-size changed last copy blocks every removal, including a change after preflight', async () => {
  for (const side of ['source', 'copy']) {
    for (const failure of [2, 3]) {
      let n = 0, writes = 0;
      const stores = { source: () => 'abc', copy: () => 'abc', remove: () => writes++,
        [side]: () => ++n === failure ? 'abd' : 'abc' };
      await assert.rejects(run(stores, rows, true), /Content mismatch/);
      assert.equal(writes, 0);
    }
  }
  const stores = stagingStores(env, async () => new Response('', { status: 404 }));
  await assert.rejects(run(stores, rows, true), /Unexpected storage response/);
});

test('uncertain delete stops immediately without retrying or moving to next file', async () => {
  let count = 0;
  const stores = stagingStores(env, async (_, { method }) => {
    if (method === 'GET') return new Response('abc');
    count++;
    return Response.json([]);
  });
  await assert.rejects(run(stores, rows, true), /Unconfirmed removal/);
  assert.equal(count, 1);
});
