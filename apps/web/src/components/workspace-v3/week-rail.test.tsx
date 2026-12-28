/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it } from 'vitest';
import type { LoopPageProps } from './loop-page';
import { WeekRail, weekAgenda, weekRows } from './week-rail';

const start = '2026-12-26';
const today = '2026-12-27';
const slot = (id: string, plannedOn: string, platforms = ['instagram']) =>
  ({ id, title: id, state: 'taken', workItemId: id, plannedOn, platforms });
const published = (id: string, simulated: boolean, platform = 'instagram') =>
  ({ workItemId: id, platform, state: 'published', simulated });
const props = (patch = {}) => ({
  view: { platform: 'all' },
  facts: {
    today, stage: { startsOn: start, number: 1 }, daysFrom: start, undated: [], waiting: [],
    goals: [{ platform: 'instagram', weeks: [2000,3000,4000,6000] }, { platform: 'x', weeks: [200,300,400,600] }],
    days: [{ platform: 'instagram', value: 2330, on: start, unread: 0 }, { platform: 'x', value: 90, on: start, unread: 0 }],
    connections: ['instagram', 'x'].map(platform => ({ platform, readThrough: today, status: 'connected' })),
    slots: [slot('A', start, ['instagram','x']), { ...slot('B', today), state: 'removed' }],
    publications: [], ...patch,
  },
} as unknown as LoopPageProps);
const render = (patch = {}) => renderToStaticMarkup(<WeekRail {...props(patch)} />);

it('compares only complete numbers against the plan due to date, keeping X separate', () => {
  const html = render();
  expect(html).toContain('2,330');
  expect(html).toContain('/ 15,000 播放');
  expect(html).toContain('比计划多 330');
  expect(html).toContain('/ 1,500 展示');
  expect(html).toContain('比计划少 110');
  expect(html).toContain('0 / 2 个平台达标');
  expect(html).toContain('width:6%');
  const incomplete = render({ waiting: [{ platform: 'instagram', on: start }] });
  expect(incomplete).toContain('暂无数据');
  expect(incomplete).not.toContain('比计划多');
  expect(incomplete).toContain('比计划少 110');
  expect(incomplete).not.toContain('width:6%');
  expect(render({ slots: [{ ...slot('A', start), state: 'skipped' }] })).toContain('比计划多 330');
});

it('keeps old dates, puts unfinished ones first, and counts beyond the visible three', () => {
  const slots = [slot('E', today), slot('D', start), slot('A', '2026-12-21'), slot('B', '2026-12-22'), slot('C', '2026-12-23')];
  const patch = { slots, publications: [published('E', true), { ...published('B', false), state: 'failed' }] };
  const { overdue, current, currentDone, currentTotal } = weekAgenda(props(patch));
  expect(overdue.map(row => row.id)).toEqual(['A', 'C', 'D']);
  expect(current.map(row => row.id)).toEqual(['A', 'B', 'E']);
  expect(currentDone).toBe(1);
  expect(currentTotal).toBe(5);
  expect(slots[0].plannedOn).toBe(today);
  expect(render(patch)).toContain('有 3 条过了计划日');
  expect(render({ slots: [slot('A','2026-12-28')] })).toContain('Instagram · 明天发');
});

it('separates simulations, real posts and empty days, and checks every platform in scope', () => {
  const patch = { slots: [slot('A', start), slot('B', today)], publications: [published('A', true), published('B', false)] };
  const html = render(patch);
  expect(html).toContain('data-state="simulated"');
  expect(html).toContain('data-state="published"');
  expect(html).toContain('12月28日没有安排');
  expect(html).toContain('发了 1 / 2 条');
  const { facts } = props({ publications: [published('A', false)] });
  expect(weekRows(facts, 'all')[0].done).toBe(false);
  expect(weekRows(facts, 'instagram')[0].published).toBe(true);
  const mixed = props({ publications: [published('A', false), published('A', true, 'x')] });
  expect(weekRows(mixed.facts, 'all')[0]).toMatchObject({ done: true, simulated: true, published: false });
});

it('reserves the last row for today with four overdue items', () => {
  const slots = [...['A', 'B', 'C', 'D'].map(id => slot(id, start)), slot('E', today)];
  const { current, overdue } = weekAgenda(props({ slots }));
  expect(overdue).toHaveLength(4);
  expect(current.map(row => row.id)).toEqual(['A', 'B', 'E']);
});

it('distinguishes publishing issues from overdue work using the same platform priority as the schedule', () => {
  const patch = {
    slots: [slot('A', start, ['instagram', 'x']), slot('B', start), slot('C', today)],
    publications: [
      { ...published('A', false), state: 'failed' },
      { ...published('A', false, 'x'), state: 'unknown' },
      { ...published('B', false), state: 'failed' },
      { ...published('C', false), state: 'pending' },
    ],
  };
  const { current, overdue } = weekAgenda(props(patch));
  expect(overdue).toHaveLength(0);
  expect(current.map(row => row.issue)).toEqual(['结果待核', '上次没成功', '结果待核']);
  expect(weekRows(props(patch).facts, 'instagram')[0].issue).toBe('上次没成功');
  const html = render(patch);
  expect(html).toContain('去核对');
  expect(html).toContain('去处理');
  expect(html).not.toMatch(/过了计划日|接着做/);
});

it('keeps the next action in view when simulated schedules occupy all three rows', () => {
  const ids = ['A','B','C'];
  const patch = {
    slots: [...ids.map(id => slot(id, today)), slot('D', '2026-12-28')],
    publications: ids.map(id => ({ ...published(id, true), state: 'pending', simulationScheduled: true })),
  };
  const { current, next, currentDone } = weekAgenda(props(patch));
  expect(current).toHaveLength(3);
  expect(next?.id).toBe('D');
  expect(currentDone).toBe(0);
  expect(render(patch)).toContain('接着做');
});
