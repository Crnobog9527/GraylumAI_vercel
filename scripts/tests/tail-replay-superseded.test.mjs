import assert from 'node:assert/strict';
import { test } from 'node:test';
import { ANCHORED_REFUSAL, withoutPatchBlock } from '../../packages/db/tests/content-erasure/tail-replay.mjs';

// The nightly migration suites replay old migrations on the final catalog (packages/db/tests/content-erasure/tail-replay.mjs).
// From 2026-12-10 to 2026-12-19 they stayed red because 0564 rewrote opc_free_conversations whole without 0365's marker, and 0365's
// refusal code was not one the replay tolerates; 0522 did the same to the wallet-pack patches of 0308 and 0310 (pay-replay).

test('0365 refusing on the final catalog is a tolerated anchored refusal; an unrelated business error is not', () => {
  assert.equal(ANCHORED_REFUSAL.exec('ERROR:  DB_PERF_FREE_CONVERSATIONS_MISMATCH\nCONTEXT:  PL/pgSQL function inline_code_block')?.[1],
    'DB_PERF_FREE_CONVERSATIONS_MISMATCH');
  assert.equal(ANCHORED_REFUSAL.exec('ERROR:  PAY_DISPUTE_WALLET_PATCH')?.[1], 'PAY_DISPUTE_WALLET_PATCH');
  for (const error of ['ERROR:  ACCOUNT_ERASURE_REFUND_PENDING', 'ERROR:  relation "x" does not exist', 'ERROR:  DB_PERF_OTHER_MISMATCH'])
    assert.equal(ANCHORED_REFUSAL.exec(error), null, error);
});

const migration = [
  'BEGIN;',
  "DO $patch$ BEGIN IF position('-- one' IN d)=0 THEN RAISE EXCEPTION 'ONE_PATCH'; END IF; END $patch$;",
  "DO $patch$ BEGIN IF position('-- two' IN d)=0 THEN RAISE EXCEPTION 'TWO_PATCH'; END IF; END $patch$;",
  'COMMIT;',
].join('\n');

test('withoutPatchBlock leaves out exactly the DO $patch$ block that names the needle', () => {
  assert.equal(withoutPatchBlock(migration, "RAISE EXCEPTION 'TWO_PATCH'"), [
    'BEGIN;',
    "DO $patch$ BEGIN IF position('-- one' IN d)=0 THEN RAISE EXCEPTION 'ONE_PATCH'; END IF; END $patch$;",
    '',
    'COMMIT;',
  ].join('\n'));
  assert.equal(withoutPatchBlock(migration, "RAISE EXCEPTION 'ONE_PATCH'").includes('ONE_PATCH'), false);
});

test('withoutPatchBlock refuses a needle that is missing, repeated or outside a patch block', () => {
  assert.throws(() => withoutPatchBlock(migration, 'THREE_PATCH'));
  assert.throws(() => withoutPatchBlock(migration, '$patch$'));
  assert.throws(() => withoutPatchBlock(migration, 'COMMIT;'));
});
