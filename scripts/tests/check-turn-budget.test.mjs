/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { compare, loadScenarios, lockClass, measure } from '../check-turn-budget.mjs';

const entry = { roundTrips: 5, dbTimeMs: 60, relationLocks: 40, hotSeqScans: 0 };

test('the ratchet allows equal or smaller counts and 1.5x of the database time, nothing more', () => {
  assert.deepEqual(compare({ roundTrips: 5, dbTimeMs: 60, relationLocks: 40, hotSeqScans: 0 }, entry), []);
  assert.deepEqual(compare({ roundTrips: 4, dbTimeMs: 89, relationLocks: 12, hotSeqScans: 0 }, entry), []);
  assert.deepEqual(compare({ roundTrips: 6, dbTimeMs: 60, relationLocks: 40, hotSeqScans: 0 }, entry), ['roundTrips 6 > baseline 5']);
  assert.deepEqual(compare({ roundTrips: 5, dbTimeMs: 60, relationLocks: 41, hotSeqScans: 1 }, entry), ['relationLocks 41 > baseline 40',
    'hotSeqScans 1 > baseline 0']);
  assert.match(compare({ roundTrips: 5, dbTimeMs: 91, relationLocks: 40, hotSeqScans: 0 }, entry)[0], /dbTimeMs 91 > baseline 60/);
});

test('scenarios are read from the directory; an absent directory means none', async () => {
  assert.deepEqual(await loadScenarios(join(tmpdir(), 'no-such-turn-budget-dir')), []);
  const dir = mkdtempSync(join(tmpdir(), 'budget-'));
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, 'a.mjs'), "export default { name: 'a', path: 'old', tables: [], async setup() {}, async run() {} };");
  assert.deepEqual((await loadScenarios(dir)).map(s => s.name), ['a']);
});

test('measure counts each call as one round trip, takes the largest lock set and the functions\' own time', async () => {
  const queries = [];
  const client = {
    async query(sql, args) {
      queries.push(sql.trim().split(/\s+/).slice(0, 2).join(' '));
      if (/FROM pg_stat_user_functions/.test(sql)) return { rows: [{ funcid: 1, funcname: 'f', pronargs: 1, pronargdefaults: 0, total_time: queries.filter(q => q === 'SELECT f($1)').length * 2.5 }] };
      if (/FROM pg_stat_user_tables/.test(sql)) return { rows: [{ relname: 't', seq_scan: 3 }] };
      if (/pg_locks/.test(sql)) {
        const n = queries.filter(q => q === 'SELECT f($1)').length * 10;
        return { rows: Array.from({ length: n }, (_, i) => ({ relation: i, owner: i < 5 ? 'turns' : 'credit_transactions' })) };
      }
      if (/^\s*SELECT f/.test(sql)) return { rows: [{ v: 1 }] };
      return { rows: [] };
    },
  };
  const result = await measure({ name: 's', path: 'old', tables: ['t'], async setup() { return {}; }, async run({ call }) { await call('f',
    ['x']); await call('f', ['y']); } }, client);
  assert.equal(result.roundTrips, 2);
  assert.equal(result.relationLocks, 20);
  assert.deepEqual(result.lockClasses, { main: 5, ledger: 15 });
  assert.equal(result.dbTimeMs, 5);
  assert.equal(result.hotSeqScans, 0);
});

test('relation locks are classed as main path, ledger or the kind\'s own, and each class has its own ratchet', () => {
  assert.equal(lockClass('turns'), 'main');
  assert.equal(lockClass('public.session_messages_id_seq'), 'main');
  assert.equal(lockClass('subscription_credit_grants'), 'ledger');
  assert.equal(lockClass('credit_source_entries'), 'ledger');
  assert.equal(lockClass('research_plans'), 'mentor');
  const e = { ...entry, lockClasses: { main: 10, mentor: 20 } };
  assert.deepEqual(compare({ roundTrips: 5, dbTimeMs: 60, relationLocks: 30, hotSeqScans: 0, lockClasses: { main: 10, mentor: 20 } }, e), []);
  assert.deepEqual(compare({ roundTrips: 5, dbTimeMs: 60, relationLocks: 30, hotSeqScans: 0, lockClasses: { main: 11, mentor: 20 } }, e),
    ['main locks 11 > baseline 10']);
});

test('charge the called overload regardless of row order, including calls with default arguments', async () => {
  for (const arity of [10, 16]) {
    for (const reverse of [false, true]) {
      let after = false;
      const client = { async query(sql) {
        if (/FROM pg_stat_user_functions/.test(sql)) {
          const rows = [
            { funcid: 1, funcname: 'turn_call_begin', pronargs: 10, pronargdefaults: 0, total_time: 100 + (after && arity === 10 ? 7 : 0) },
            // The 10-argument version may delegate to the 16-argument one. Its total already includes the nested call.
            { funcid: 2, funcname: 'turn_call_begin', pronargs: 16, pronargdefaults: 0, total_time: 200 + (after ? 5 : 0) },
            { funcid: 3, funcname: 'turn_open', pronargs: 6, pronargdefaults: 1, total_time: after ? 30 : 2 },
          ];
          after = true;
          return { rows: reverse ? rows.reverse() : rows };
        }
        return { rows: [] };
      } };
      const result = await measure({ tables: [], async setup() {}, async run({ call }) {
        await call('turn_open', Array(5).fill(null));
        await call('turn_call_begin', Array(arity).fill(null));
      } }, client);
      assert.deepEqual(result.byFunction, { turn_open: 28, turn_call_begin: arity === 10 ? 7 : 5 });
      assert.equal(result.dbTimeMs, arity === 10 ? 35 : 33);
      assert.match(compare(result, { ...entry, dbTimeMs: 21.7 })[0], /dbTimeMs/);
    }
  }
});

test('missing or ambiguous function statistics cannot turn into a passing zero', async () => {
  for (const ids of [[], [1, 2]]) {
    const client = { async query(sql) {
      return { rows: /FROM pg_stat_user_functions/.test(sql)
        ? ids.map(funcid => ({ funcid, funcname: 'f', pronargs: 1, pronargdefaults: 0, total_time: 3 })) : [] };
    } };
    await assert.rejects(measure({ tables: [], async setup() {}, async run({ call }) { await call('f', [1]); } }, client),
      /Expected one function counter for f\/1/);
  }
});
