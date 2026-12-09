/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
import assert from 'node:assert/strict';
import { resolve } from 'node:path';
import test from 'node:test';
import { onlyOneDeadline } from '../e2e-sim/warmup-reporter.mjs';

test('only the warm-up plus one known, runnable deadline journey can skip unrelated pages', () => {
  const root = resolve('apps/web/tests/e2e/sim');
  const entry = (file, title) => ({ location: { file: resolve(root, file) }, title, expectedStatus: 'passed' });
  const warm = entry('00-warmup.spec.ts', 'warm-up: compile the routes the journeys use');
  for (const title of [
    'provider timeout after its headers (240 s deadline): the turn closes, its freeze is held, then refunded once',
    'provider silent until the deadline: no identity is refunded once after 24 hours',
  ]) {
    const deadline = entry('02-failures.spec.ts', title);
    assert.ok(onlyOneDeadline(root, [deadline, warm]));
    for (const mixed of [[deadline], [warm, deadline, entry('other.spec.ts', title)],
      [warm, entry('nested/02-failures.spec.ts', title)], [warm, entry('02-failures.spec.ts', title + ' and profile')],
      [warm, { ...deadline, expectedStatus: 'skipped' }]]) {
      assert.equal(onlyOneDeadline(root, mixed), false);
    }
  }
});
