/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { FirstGoal, firstGoal, firstWeeks } from './first-goal';

const businessId = crypto.randomUUID();
const id = crypto.randomUUID();
const input = { businessId, platform: 'instagram' as const, timeZone: 'America/Los_Angeles', subscribed: true,
  positioningVersionId: id, currentVersionId: id,
  summary: { businessId, asOf: '2026-12-26T03:00:00Z', stage: null, goals: [] } };
describe('first goal from a confirmed positioning version', () => {
  it('uses suggested values rounded to tens and calendar dates at the business', () => {
    expect(firstWeeks('instagram')).toEqual([1200, 1380, 1620, 1800]);
    expect(firstWeeks('tiktok')).toEqual([1800, 2070, 2430, 2700]);
    expect(firstWeeks('youtube')).toEqual([600, 690, 810, 900]);
    expect(firstWeeks('x')).toEqual([360, 410, 490, 540]);
    const command = firstGoal(input, 6000, crypto.randomUUID())!;
    expect(command.stage).toMatchObject({ startsOn: '2026-12-25', expectedRevision: 0 });
    expect(command.goals).toMatchObject([{ platform: 'instagram', source: 'suggested', expectedVersion: 0, positioningVersionId: id }]);
  });
  it('previews without mutating and keeps impressions separate', () => {
    const accept = vi.fn();
    const html = renderToStaticMarkup(<FirstGoal {...input} platform="x" accept={accept}/>);
    expect(html).toContain('次展示');
    expect(html).not.toContain('播放');
    expect(html).toContain('1月21日 周四');
    expect(accept).not.toHaveBeenCalled();
  });
  it('keeps the same editable form across reads but resets it for another positioning version', () => {
    const props = { ...input, accept: vi.fn() };
    const refreshed = { ...props, summary: { ...input.summary, asOf: '2026-12-26T03:01:00Z' } };
    const key = FirstGoal(props).key;
    expect(FirstGoal(refreshed).key).toBe(key);
    const next = crypto.randomUUID();
    expect(FirstGoal({ ...refreshed, positioningVersionId: next, currentVersionId: next }).key).not.toBe(key);
  });
  it('requires a new confirmation when a failed goal is rechecked on a different local day', () => {
    const later = (asOf: string) => firstGoal({ ...input, summary: { ...input.summary, asOf } }, 9000, crypto.randomUUID());
    expect(later('2026-12-26T07:59:59Z')?.stage.startsOn).toBe('2026-12-25');
    expect(later('2026-12-26T08:00:00Z')?.stage.startsOn).toBe('2026-12-26');
  });
  it('binds user adjustments to the preview and refuses stale, cross-brand or free starts', () => {
    const request = crypto.randomUUID();
    const command = firstGoal(input, 7250, request)!;
    expect(command.goals[0]!.weeks.reduce((a,b) => a+b)).toBe(7250);
    expect(command.goals[0]!.source).toBe('user');
    expect(firstGoal(input, 7250, request)).toEqual(command);
    for (const change of [{ businessId: crypto.randomUUID() }, { subscribed: false }, { currentVersionId: null },
      { positioningVersionId: null }, { currentVersionId: crypto.randomUUID() }])
      expect(firstGoal({ ...input, ...change }, 6000, request)).toBeNull();
    for (const bad of [0, 1.1, 99, 1e12, Infinity, NaN]) expect(firstGoal(input, bad, request)).toBeNull();
  });
});

it('requires every selected binding and submits all four goals in one request', () => {
  const platforms = ['instagram', 'x', 'tiktok', 'youtube'] as const;
  const bindings = Object.fromEntries(platforms.map(id => [id,crypto.randomUUID()]));
  const context = { ...input, platforms: [...platforms], summary: { ...input.summary, bindings } };
  const values = { instagram:'6000', x:'2000', tiktok:'9000', youtube:'3000' };
  const request = crypto.randomUUID();
  expect(firstGoal(context, values, request)?.goals.map(g => [g.platform, g.bindingId, g.source]))
    .toEqual(platforms.map(id => [id, bindings[id], id === 'x' ? 'user' : 'suggested']));
  expect(firstGoal(context, { ...values, x: '' }, request)).toBeNull();
  expect(firstGoal({ ...context, summary: { ...input.summary, bindings: { instagram: bindings.instagram } } }, values, request)).toBeNull();
});
