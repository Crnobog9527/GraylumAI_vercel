/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it, vi } from 'vitest';
import { FirstPlan, firstPlan, planCommand } from './first-plan';

const businessId = crypto.randomUUID();
const positioningVersionId = crypto.randomUUID();
const asOf = '2026-12-26T01:30:00Z';
const stage = { id: crypto.randomUUID(), number: 1, revision: 1, planRevision: 0, startsOn: '2026-12-26', timeZone: 'Asia/Shanghai' };
const goal = { id: crypto.randomUUID(), platform: 'instagram' as const, weeks: [1200,1380,1620,1800],
  positioningVersionId, confirmedAt: asOf, source: 'suggested' as const, version: 1 };
const summary = { businessId, asOf, stage, goals: [goal], slots: [] };
const context = { summary, businessId, positioningVersionId, platform: goal.platform, goalVersion: 1,
  directions: ['过程', '问题'], firstTitle: '第一条', subscribed: true };
it('shows a read-only preview and creates twelve single-platform slots only for a confirmed plan', () => {
  const save = vi.fn();
  expect(renderToStaticMarkup(<FirstPlan {...context} save={save}/>)).toContain('采用这个安排');
  expect(save).not.toHaveBeenCalled();
  const command = planCommand(context)!;
  expect(command).toMatchObject({ businessId, stageId: stage.id, expectedPlanRevision: 0 });
  expect(new Set(command.changes.map(change => change.slotId)).size).toBe(12);
  const slots = firstPlan(context)!;
  expect(slots.map(s => s.plannedOn)).toEqual(['2026-12-27','2026-12-29','2026-12-31','2027-01-03','2027-01-05','2027-01-07',
    '2027-01-10','2027-01-12','2027-01-14','2027-01-17','2027-01-19','2027-01-21']);
  expect(slots[0]).toMatchObject({ platforms: ['instagram'], title: '第一条' });
  expect(slots.slice(6).every(s => s.direction === null && s.title === null)).toBe(true);
});
it('rejects absent, stale, expired, foreign or already used contexts before writing', () => {
  for (const patch of [{ subscribed: false }, { businessId: crypto.randomUUID() }, { goalVersion: 2 },
    { positioningVersionId: crypto.randomUUID() }, { directions: [] }, { firstTitle: ' ' },
    { summary: { ...summary, stage: null } }, { summary: { ...summary, goals: [] } },
    { summary: { ...summary, asOf: '2026-12-30T01:30:00Z' } },
    { summary: { ...summary, stage: { ...stage, planRevision: 1 } } }])
    expect(planCommand({ ...context, ...patch })).toBeNull();
});
