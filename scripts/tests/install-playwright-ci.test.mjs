/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
import test from 'node:test';
import assert from 'node:assert/strict';
import { aptTransfer, install, transferWatch } from '../install-playwright-ci.mjs';

test('only HTTP methods of the current installer qualify, and package installation is left alone', () => {
  const tree = '10 1 pnpm\n11 10 node\n12 11 sudo\n13 12 sh\n14 13 apt-get\n15 14 https\n90 1 apt-get\n91 90 http';
  assert.equal(aptTransfer(tree, 10), 14);
  assert.equal(aptTransfer(tree.replace('15 14 https', '15 14 store'), 10), null);
  assert.equal(aptTransfer(tree + '\n16 14 dpkg', 10), null);
  assert.equal(aptTransfer(tree + '\n16 14 sh\n17 16 dpkg-deb', 10), null);
  assert.equal(aptTransfer(tree, 20), null);
});

test('stalled and both historical slow rates trigger only after a continuous window', () => {
  for (const rate of [0, 35_300, 87_600]) {
    const watch = transferWatch();
    assert.equal(watch(1, 0, 0), false);
    assert.equal(watch(1, 89 * rate, 89_000), false);
    assert.equal(watch(1, 90 * rate, 90_000), true);
  }
});

test('healthy long downloads, new apt processes and the dpkg interval do not trigger', () => {
  const watch = transferWatch();
  assert.equal(watch(10, 0, 0), false);
  for (const sec of [90, 180, 270]) assert.equal(watch(10, sec * 140_000, sec * 1000), false);
  assert.equal(watch(null, 0, 500_000), false);
  assert.equal(watch(10, 40_000_000, 505_000), false);
  assert.equal(watch(20, 40_000_001, 590_000), false);
});

test('only interrupted APT retries, and a second interruption always fails', async () => {
  const ok = { code: 0, interrupted: false };
  const fail = { code: 7, interrupted: false };
  const stuck = { code: 1, interrupted: true };
  for (const [outcomes, expected, phases] of [
    [[ok, ok], 0, ['apt', 'browser']],
    [[fail], 7, ['apt']],
    [[ok, fail], 7, ['apt', 'browser']],
    [[stuck, ok, ok], 0, ['apt', 'apt', 'browser']],
    [[stuck, fail], 7, ['apt', 'apt']],
    [[stuck, { ...stuck, code: 0 }], 1, ['apt', 'apt']],
  ]) {
    const calls = [];
    assert.equal(await install(async (phase, args) => {
      calls.push(phase);
      assert.deepEqual(args, phase === 'apt' ? ['install-deps', 'chromium'] : ['install', '--only-shell', 'chromium']);
      return outcomes[calls.length - 1];
    }), expected);
    assert.deepEqual(calls, phases);
  }
});
