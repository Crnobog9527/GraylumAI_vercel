/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it, vi } from 'vitest';
import { Reconfirm, reconfirmCommand } from './reconfirm';

const { save } = vi.hoisted(() => ({ save: vi.fn() }));
vi.mock('@/trpc/client', () => ({ trpc: {
  growth: { acceptGoals: { useMutation: () => ({ mutateAsync: save }) } }, useUtils: () => ({}),
} }));

const version = crypto.randomUUID();
const requestId = crypto.randomUUID();
const goal = { id: crypto.randomUUID(), platform: 'youtube' as const, weeks: [220, 0, 500, 900],
  source: 'suggested' as const, confirmedAt: '2026-12-19T02:00:00Z', positioningVersionId: crypto.randomUUID(), version: 3 };
const stage = { id: crypto.randomUUID(), number: 1, startsOn: '2026-12-19', timeZone: 'Asia/Shanghai', revision: 4, planRevision: 1 };
const facts = { businessId: crypto.randomUUID(), stage, today: '2026-12-28',
  goals: [goal, { ...goal, platform: 'x' as const, positioningVersionId: version }] };

it('offers a new confirmation on a previous plan, preserving all weeks, revision checks and unaffected goals', () => {
  const html = renderToStaticMarkup(<Reconfirm facts={facts} version={version} busy={false} />);
  expect(html).toContain('重新确认目标');
  expect(html).toContain('YouTube');
  expect(html).not.toContain('X ·');
  expect(save).not.toHaveBeenCalled();
  expect(reconfirmCommand(facts, version, requestId)).toEqual({ businessId: facts.businessId, requestId,
    stage: { number: 1, startsOn: stage.startsOn, timeZone: stage.timeZone, expectedRevision: 4 },
    goals: [{ platform: 'youtube', weeks: goal.weeks, expectedVersion: 3, positioningVersionId: version, source: 'revision' }] });
});

it('cannot start a new stage or edit a closed or already current goal through reconfirmation', () => {
  for (const patch of [{ stage: null }, { today: '2027-01-16' }, { goals: facts.goals.slice(1) }])
    expect(reconfirmCommand({ ...facts, ...patch }, version, requestId)).toBeNull();
});
