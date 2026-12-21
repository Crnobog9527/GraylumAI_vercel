// Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved.
import assert from 'node:assert/strict';
import { appendFileSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { snapshotInputs } from './developer-snapshot.mjs';

test('frozen database inputs and their local image ID determine the cache key', t => {
  const copy = mkdtempSync(join(tmpdir(), 'graylum-snapshot-key-'));
  t.after(() => rmSync(copy, { recursive: true, force: true }));
  const cold = snapshotInputs('first image', copy);
  const key = () => snapshotInputs('first image', undefined, copy);
  assert.equal(key(), cold);
  assert.notEqual(snapshotInputs('another image', undefined, copy), cold);
  const added = join(copy, 'packages/db/migrations/9999_test_only.sql');
  writeFileSync(added, 'SELECT 1;');
  assert.notEqual(key(), cold, 'new working-tree SQL invalidates the snapshot');
  rmSync(added);
  assert.equal(key(), cold);
  for (const file of ['packages/db/tests/baseline/platform-local.sql', 'packages/db/tests/baseline/pg_cron_stub.sql',
    'packages/db/tests/runtime-view-perf/local-db.mjs', 'packages/db/tests/baseline/build-from-files.mjs']) {
    const previous = key();
    appendFileSync(join(copy, file), '\n');
    assert.notEqual(key(), previous, file);
  }
});
