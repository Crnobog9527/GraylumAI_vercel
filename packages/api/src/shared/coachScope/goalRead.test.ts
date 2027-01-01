/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
import { expect, it } from 'vitest';
import { goalPairStatus, selectGoalPairs, type GoalPair, type GoalRead } from './goalRead';

const id = (n: number) => '00000000-0000-4000-8000-' + String(n).padStart(12, '0');
const account = { actorId: id(1), businessId: id(2), accountProjectId: id(3), platform: 'youtube', active: true } as const;
const all: GoalRead = {
  resolved: {
    actorId: id(1), accountProjectId: id(3), sessionId: id(4), purpose: 'goal',
    scope: { entry: 'goal', node: 'goal', businessId: id(2), stageId: id(5),
      view: 'all', seenGoalRevision: 1 },
  },
  account, businessActive: true, sessionActive: true, basisStamp: 'binding-A/strategy-1',
};
const { resolved } = all;
const { scope } = resolved;
const youtube: GoalRead = { ...all, resolved: { ...resolved, scope: { ...scope, view: 'youtube' } } };
const tiktok: GoalRead = {
  ...all, account: { ...account, platform: 'tiktok', accountProjectId: id(7) },
  resolved: { ...resolved, accountProjectId: id(7), sessionId: id(8), scope: { ...scope, view: 'tiktok' } },
};

function pair(seq: number, read = all): GoalPair {
  return {
    seq, resolved: read.resolved, basisStamp: read.basisStamp, visible: true, sourcesReadable: true,
    question: 'q' + seq, answer: read.resolved.scope.view + seq,
  };
}

it.each([
  { actorId: id(9) }, { sessionId: id(9) }, { purpose: 'work' },
  { scope: { ...scope, entry: 'report' } }, { scope: { ...scope, businessId: id(9) } },
  { scope: { ...scope, node: 'title' } },
  { scope: { ...scope, segmentId: id(9) } },
  { scope: { ...scope, view: 'youtube' } }, { scope: { ...scope, seenGoalRevision: undefined } },
  { scope: { ...scope, bindingId: id(9) } }, { scope: undefined },
])('isolates one changed or invalid field before reading %#', change => {
  const other = { ...pair(2), resolved: { ...resolved, ...change } } as GoalPair;
  expect(goalPairStatus(all, other)).toBe('hidden');
  expect(selectGoalPairs(all, [pair(1), other], 'history', 1).map(p => p.answer)).toEqual(['all1']);
});

it('keeps all, single-platform and late replies separate even with a shared carrier', () => {
  const rows = Object.freeze([pair(4), pair(2, youtube), pair(3, tiktok), pair(1)]);
  const answers = (r: GoalRead) => selectGoalPairs(r, rows, 'memory', 2).map(p => p.answer);
  expect(answers(all)).toEqual(['all1', 'all4']);
  expect(answers(youtube)).toEqual(['youtube2']);
  expect(answers(tiktok)).toEqual(['tiktok3']);
  expect(answers(all)).toEqual(['all1', 'all4']);
  expect(rows.map(p => p.seq)).toEqual([4, 2, 3, 1]);
});

it.each([
  { account: null }, { businessActive: false }, { sessionActive: false },
  { account: { ...account, active: false } }, { account: { ...account, actorId: id(10) } },
  { account: { ...account, businessId: id(10) } }, { account: { ...account, accountProjectId: id(10) } },
] as Partial<GoalRead>[])('withdraws even readable old replies on loss of access %#', change => {
  const read = { ...all, ...change };
  expect(selectGoalPairs(read, [pair(1), { ...pair(2), basisStamp: 'old' }], 'history', 2)).toEqual([]);
  expect(selectGoalPairs(read, [pair(1)], 'memory', 2)).toEqual([]);
});

it('rejects a carrier of the wrong platform and a missing turn scope', () => {
  expect(goalPairStatus({ ...youtube, account: { ...account, platform: 'x' } }, pair(1, youtube))).toBe('hidden');
  expect(goalPairStatus(all, { ...pair(1), resolved: undefined } as unknown as GoalPair)).toBe('hidden');
});

it('filters 201 unrelated rows, invisible or incomplete pairs, then takes the newest in sequence order', () => {
  const unrelated = Array.from({ length: 201 }, (_, i) => pair(i + 10, youtube));
  const rows = [pair(3), ...unrelated, pair(2), pair(1), { ...pair(5), sourcesReadable: false },
    { ...pair(6), visible: false }, { ...pair(7), answer: '' }, { ...pair(8), question: ' ' }, pair(NaN)];
  for (const mode of ['memory', 'history'] as const) {
    expect(selectGoalPairs(all, rows, mode, 2)).toEqual([
      { seq: 2, question: 'q2', answer: 'all2', status: 'current' },
      { seq: 3, question: 'q3', answer: 'all3', status: 'current' },
    ]);
  }
});

it.each([
  { ...all, basisStamp: 'binding-B/strategy-1' },
  { ...all, basisStamp: 'binding-A/strategy-2' },
  { ...all, resolved: { ...resolved, scope: { ...scope, seenGoalRevision: 2 } } },
])('keeps a late stale suggestion readable but marked as history in memory %#', read => {
  const rows = [pair(3), pair(2, read)];
  expect(selectGoalPairs(read, rows, 'history', 1)).toEqual([
    { seq: 3, question: 'q3', answer: 'all3', status: 'history' },
  ]);
  expect(selectGoalPairs(read, rows, 'memory', 1).map(p => [p.seq,p.status])).toEqual([[3,'history']]);
  expect(goalPairStatus(read, { ...pair(3), sourcesReadable: false })).toBe('hidden');
});

it('does not treat two absent versions or empty stamps as current', () => {
  const empty = { ...all, resolved: { ...resolved, scope: { ...scope, stageId: null, seenGoalRevision: null } } };
  expect(goalPairStatus(empty, pair(1, empty))).toBe('history');
  expect(goalPairStatus(empty, pair(1))).toBe('history');
  const blank = { ...all, basisStamp: ' ' };
  expect(goalPairStatus(blank, pair(1, blank))).toBe('history');
});

it.each([0, -1, 1.5, Infinity, NaN])('does not unbound a malformed limit %s', limit => {
  expect(selectGoalPairs(all, [pair(1)], 'history', limit)).toEqual([]);
});

it('retains the same discussion through stage and carrier changes', () => {
  const before = { ...resolved, accountProjectId: id(9), scope: { ...scope, stageId: id(10) } };
  expect(goalPairStatus(all, { ...pair(1), resolved: before })).toBe('history');
});
