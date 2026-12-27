/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
import { renderToStaticMarkup as render } from 'react-dom/server';
import { expect, it, vi } from 'vitest';
import type { LoopPageProps } from '../loop-page';
import { GoalCanvas } from './index';

const { entitlement, read } = vi.hoisted(() => ({ entitlement: vi.fn(), read: vi.fn() }));
vi.mock('@/trpc/client', () => ({ trpc: {
  user: { getEntitlements: { useQuery: entitlement } },
  workspaceV3: { access: { useQuery: () => ({ isFetchedAfterMount: true, data: { enabled: true } }) } },
  opc: {
    businesses: { useQuery: () => ({ isFetchedAfterMount: true, data: [
      { businessId: 'mine', currentSourceVersionId: 'current', drafts: [{ draftId: 'own' }] },
    ] }) },
    read: { useQuery: read },
  },
} }));

const today = '2026-12-27';
const props: LoopPageProps = {
  view: { brand: { id: 'mine', name: '手作', asOf: today, platforms: [], works: [] }, platform: 'all', tab: 'goals' },
  open: vi.fn(), slotId: null, onPick: vi.fn(),
  facts: {
    businessId: 'mine', contractVersion: 1, asOf: today + 'T08:00:00Z', today,
    stage: { id: 'stage', number: 1, timeZone: 'Asia/Shanghai', revision: 1, startsOn: today, planRevision: 1 },
    goals: (['x', 'instagram'] as const).map(platform => ({
      platform, id: platform, version: 1, weeks: [100, 200, 300, 400], source: 'suggested',
      positioningVersionId: 'current', confirmedAt: today + 'T08:00:00Z',
    })),
    slots: (['open', 'removed', 'taken', 'skipped'] as const).map(state => ({
      id: state, state, revision: 1, platforms: ['x'], title: state + '-title', direction: null,
      plannedOn: '2026-12-28', workItemId: state === 'taken' ? 'work' : null,
    })),
    days: [{ platform: 'x', metric: 'impressions', on: today, posts: 1, unread: 0, value: 150 }],
    daysFrom: today, connections: [], waiting: [], lessons: [], tries: [], undated: [],
    publications: [{ id: 'sim', jobId: 'job', workItemId: 'work', source: 'job', platform: 'x', revision: 1,
      state: 'published', simulated: true, connectionId: null, contentVersionId: null, postId: null, url: null, publishedAt: null }],
  },
};

it('keeps the four-week calendar and metrics separate and routes only active slots', () => {
  entitlement.mockReturnValue({ isFetchedAfterMount: true, data: { level: 'gold' } });
  const html = render(<GoalCanvas {...props} />);
  expect(html).toContain('2026-12-27 至 2027-01-23');
  expect(html).toContain('这周做这 2 条');
  expect(html).toContain('已模拟');
  expect(html).toContain('已登记发布 0 / 2 条');
  expect(html).toContain('150</strong> / 1,000 次展示');
  expect(html).toContain('—</strong> / 1,000 次播放');
  expect(html).toContain('数据还没读全');
  expect(html).not.toContain('达标 0%');
  expect(html).toContain('open-title');
  expect(html).not.toMatch(/removed-title|skipped-title/);
  const filtered = render(<GoalCanvas {...props} view={{ ...props.view, platform: 'instagram' }} />);
  expect(filtered).not.toMatch(/open-title|taken-title|次展示/);
});

it('rejects foreign accounts and cached grants but allows reading an existing plan after expiry', () => {
  entitlement.mockReturnValue({ isFetchedAfterMount: false, data: { level: 'pro' } });
  expect(render(<GoalCanvas {...props} />)).not.toContain('open-title');
  entitlement.mockReturnValue({ isFetchedAfterMount: true, data: { level: 'free' } });
  const expired = render(<GoalCanvas {...props} />);
  expect(expired).toContain('open-title');
  expect(expired).not.toContain('查看首月目标和计划');
  expect(render(<GoalCanvas {...props} facts={{ ...props.facts, stage: null }} />)).not.toContain('定位画布');
  entitlement.mockReturnValue({ isFetchedAfterMount: true, data: { level: 'pro' } });
  expect(render(<GoalCanvas {...props} facts={{ ...props.facts, businessId: 'other' }} />)).toBe('');
});

it('opens only the current draft in the canvas and never links out to the old conversation', () => {
  const page = () => render(<GoalCanvas {...props} facts={{ ...props.facts, stage: null, goals: [], slots: [] }} />);
  entitlement.mockReturnValue({ isFetchedAfterMount: true, data: { level: 'pro' } });
  const draft = (id: string) => ({ isFetchedAfterMount: true, data: {
    draftId: 'own', snapshot: { state: 'published' }, report: { available: true, id,
      report: { generatedReport: { data: { data: { summary: '手作日记', content: { pillars: ['步骤'] },
        platforms: [{ platform: 'Instagram', role: 'main' }], topics: [{ title: '工艺入门' }] } } } } },
  } });
  read.mockReturnValue(draft('old'));
  expect(page()).not.toContain('手作日记');
  read.mockReturnValue(draft('current'));
  expect(page()).toContain('手作日记');
  expect(page()).toContain('查看首月目标和计划');
  expect(page()).not.toContain('/app/positioning');
});
