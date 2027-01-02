/* Copyright (c) 2027 Grayscale Luminary LLC. All rights reserved. */
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { copyFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

// Run the real CLI with a disposable fake database. No CI environment or Docker required.
function run(t, mode, over = false, flags = ['--ci']) {
  const root = mkdtempSync(join(tmpdir(), 'budget-stats-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const scripts = join(root, 'scripts');
  const db = join(root, 'packages/db/tests/runtime-view-perf');
  mkdirSync(join(scripts, 'turn-budget'), { recursive: true });
  mkdirSync(db, { recursive: true });
  for (const file of ['check-turn-budget.mjs', 'turn-budget-host-stats.mjs']) {
    copyFileSync(join(import.meta.dirname, '..', file), join(scripts, file));
  }
  if (mode === 'broken') writeFileSync(join(scripts, 'turn-budget-host-stats.mjs'), `
    export function reportStepTime() { throw Error('PRIVATE'); }
    export function startHostStats() { return reportStepTime; }`);
  writeFileSync(join(scripts, 'turn-budget/test.mjs'), `
    export default { name: 'sample', path: 'test', tables: [], setup() {}, run() {} };`);
  writeFileSync(join(scripts, 'turn-budget-baseline.json'), JSON.stringify({
    sample: { enforce: true, roundTrips: over ? -1 : 0, relationLocks: 0, hotSeqScans: 0, dbTimeMs: 0 },
  }));
  writeFileSync(join(db, 'local-db.mjs'), `
    let n = 0, misplaced = false;
    export function localDb() {
      return {
        client: { query() { if (n !== 1) misplaced = true; return { rows: [] }; } },
        close() {
          if (n && (n !== 2 || misplaced)) throw Error("probe order");
          if ('${mode}' === 'broken') console.log('closed');
        },
        exec([cmd, path]) {
        if ('${mode}' === 'error') throw Error('PRIVATE');
        if ('${mode}' === 'v1' && !path.endsWith('/cpu/cpu.stat')) throw Error('PRIVATE');
        n++;
        return ['PRIVATE', 'nr_throttled ' + (3*n), '${mode === 'v1' ? 'throttled_time ' : 'throttled_usec '}' + (4000*n)].join('\\n');
      }};
    }`);
  const result = spawnSync(process.execPath, ['scripts/check-turn-budget.mjs', ...flags],
    { cwd: root, encoding: 'utf8', timeout: 10000 });
  assert.equal(result.status, over ? 1 : 0, result.stderr);
  assert.doesNotMatch(result.stdout + result.stderr, /PRIVATE/);
  assert.equal(result.stderr.includes('BUDGET sample: roundTrips'), over);
  return result.stdout;
}

function records(output) {
  const rows = [...output.matchAll(/^Turn budget host (.+)$/gm)].map(m => JSON.parse(m[1]));
  assert.deepEqual(rows.map(r => r.phase), ['before', 'after', 'exit']);
  assert.match(output, /"before".*\nTiming samples sample: .*\n.*\nTurn budget host .*"after"/);
  return rows;
}

test('v2 and v1 deltas are in microseconds, collection is outside the loop', t => {
  for (const mode of ['v2', 'v1']) {
    const [before, after, exit] = records(run(t, mode));
    assert.ok(before.cpu.logicalCpus > 0 && before.cpu.model);
    assert.equal(before.loadAvg.length, 3);
    assert.deepEqual(after.throttlingDelta, { count: 3, us: mode === 'v1' ? 4 : 4000 });
    assert.ok(after.collectionMs >= 0);
    assert.ok(exit.stepMs >= after.collectionMs + after.scenariosMs - 1);
  }
});

test('unavailable counters never fail the check or report zero throttling', t => {
  assert.equal(records(run(t, 'error'))[1].throttlingDelta, null);
});

test('budget failure survives successful and failed probes', t => {
  for (const mode of ['v2', 'error']) records(run(t, mode, true));
});

test('unexpected diagnostics exceptions cannot prevent cleanup or change exit status', t => {
  for (const over of [true, false]) assert.match(run(t, 'broken', over), /closed/);
});

test('default local and JSON output stay unchanged', t => {
  for (const flags of [['--local-only'], ['--ci', '--json']]) {
    assert.doesNotMatch(run(t, 'v2', false, flags), /Turn budget host/);
  }
});
