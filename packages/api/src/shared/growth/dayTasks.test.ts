/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
import { expect, it } from 'vitest';
import { dayCommand, dayList, routeProgress } from './dayTasks';

it('excludes skips, caps each requirement, keeps an unknown denominator unknown', () => {
  expect(routeProgress([{ done: 2, total: 0 }])).toBeNull();
  expect(routeProgress([{ done: 8, total: 3 }, { done: 1, total: 4 }, { done: 0, total: 1, skipped: true }]))
    .toEqual({ percent: 62, denominator: 2 });
});

it('only sends an explicit change with the revision, never client evidence or identity', () => {
  const p = { op: 'priority', requestId: crypto.randomUUID(), businessId: crypto.randomUUID(),
    day: '2026-12-23', zone: 'UTC', taskKey: 'x', revision: 1, level: null };
  expect(dayCommand.parse(p)).toEqual(p);
  for (const delta of [{ level: undefined }, { revision: 0 }, { actorId: crypto.randomUUID() }, { done: true }, { day: '2026-02-31' }]) {
    expect(dayCommand.safeParse({ ...p, ...delta }).success).toBe(false);
  }
  expect(dayList.safeParse({ businessId: p.businessId, day: p.day, zone: p.zone, recorded: true,
    global: [1, 0], selected: [1, 0], simulated: [0, 0], tasks: [] }).success).toBe(false);
});
