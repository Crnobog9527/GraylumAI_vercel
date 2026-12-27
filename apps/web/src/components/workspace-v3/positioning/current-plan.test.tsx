/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
import { renderToStaticMarkup as render } from 'react-dom/server';
import { expect, it, vi } from 'vitest';
import { CurrentPlan } from './current-plan';

const { summary, businesses } = vi.hoisted(() => ({ summary: vi.fn(), businesses: vi.fn() }));
vi.mock('@/trpc/client', () => ({ trpc: {
  growth: { summary: { useQuery: summary } }, opc: { businesses: { useQuery: businesses } },
} }));

const facts = {
  businessId: 'mine', stage: { startsOn: '2026-12-26', timeZone: 'Asia/Shanghai', planRevision: 1 },
  goals: [{ platform: 'x', weeks: [1000, 2000, 3000, 4000] }],
  slots: [{ id: 'a', platforms: ['x'], state: 'open', plannedOn: '2026-12-27', title: '我的第一条' },
    { id: 'b', platforms: ['x'], state: 'removed', plannedOn: '2026-12-28', title: '已移除' }],
};
const all = () => render(<CurrentPlan businessId="mine" scope="all" />);

it('reads saved weeks and dates, respecting the active platform and excluding removed entries', () => {
  summary.mockReturnValue({ isFetchedAfterMount: true, data: facts });
  const page = all();
  expect(page).toContain('四周展示目标 10,000 次');
  expect(page).toContain('12月26日 周六 至 1月22日 周五');
  expect(page).toContain('上海时间');
  expect(page).toContain('我的第一条');
  expect(page).not.toMatch(/播放|已移除/);
  expect(render(<CurrentPlan businessId="mine" scope="instagram" />)).not.toContain('我的第一条');
});

it('never shows a previous plan during account changes or a failed read', () => {
  summary.mockReturnValue({ isFetchedAfterMount: false, data: facts });
  expect(all()).not.toContain('我的第一条');
  summary.mockReturnValue({ isFetchedAfterMount: true, data: facts, isError: true });
  expect(all()).toContain('重试');
  summary.mockReturnValue({ isFetchedAfterMount: true, data: { ...facts, businessId: 'other' } });
  expect(all()).not.toContain('我的第一条');
});

it('only links directly to an unambiguous current brand draft', () => {
  summary.mockReturnValue({ isFetchedAfterMount: true, data: { businessId: 'mine', stage: null } });
  const brand = { businessId: 'mine', currentSourceVersionId: 'v', drafts: [{ draftId: 'abc' }] };
  businesses.mockReturnValue({ isFetchedAfterMount: true, data: [brand] });
  expect(all()).toContain('/app/positioning/abc#positioning-next-step');
  businesses.mockReturnValue({ isFetchedAfterMount: true, data: [{ ...brand, isArchived: true }] });
  expect(all()).not.toContain('abc');
});
