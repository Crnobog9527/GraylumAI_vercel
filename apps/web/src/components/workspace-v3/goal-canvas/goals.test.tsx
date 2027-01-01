/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
import { renderToStaticMarkup as render } from 'react-dom/server';
import { expect, it, vi } from 'vitest';
import type { LoopPageProps } from '../loop-page';
import { GoalTargetProvider } from '../position-start/goal-target';
import { PositionEdits } from '../position-start/edits';
import { GoalCanvas as Canvas } from './index';
import { AccountReads, useAccountReads } from '../account-reads';
import { GoalProgress } from './progress';
import { planProgress, updateStreak } from './tasks';

const { entitlement, read } = vi.hoisted(() => ({ entitlement: vi.fn(), read: vi.fn() }));
vi.mock('@/trpc/client', () => ({ trpc: {
  user: { getUserProfile: { useQuery: () => ({ isFetchedAfterMount: true, data: { id: 'owner' } }) }, getEntitlements: { useQuery: entitlement } },
  useUtils: () => ({}),
  growth: {
    summary: { useQuery: () => ({ isFetchedAfterMount: true, data: { businessId: 'mine', asOf: '2026-12-27T08:00:00Z', goals: [] } }) },
    acceptGoals: { useMutation: () => ({}) }, saveSlots: { useMutation: () => ({}) },
  },
  credits: { getBalance: { useQuery: () => ({ isLoading: true }) } },
  firstLoop: { access: { useQuery: () => ({ data: null }) } },
  workspaceV3: { access: { useQuery: () => ({ isFetchedAfterMount: true, data: { enabled: true } }) } },
  opc: {
    businesses: { useQuery: () => ({ isFetchedAfterMount: true, data: [
      { businessId: 'mine', currentSourceVersionId: 'current', drafts: [{ draftId: 'own' }] },
    ] }) },
    read: { useQuery: read },
  },
} }));

function GoalCanvas(page: LoopPageProps) {
  return <AccountReads.Provider value={useAccountReads(true)}><Canvas {...page} /></AccountReads.Provider>;
}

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
  expect(html).toContain('12月27日 – 1月23日');
  expect(html).toContain('这周要拿到 100 次播放、100 次展示，就做这 2 条');
  expect(html).toContain('已模拟');
  expect(html).toContain('同一作品跨平台只算一次');
  expect(html).toContain('12月28日 周一');
  expect(html).toContain('连着更新</dt><dd>0 周');
  expect(html).toContain('还差 2 条');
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
  expect(expired).not.toContain('确认目标，预览计划');
  expect(render(<GoalCanvas {...props} facts={{ ...props.facts, stage: null }} />)).not.toContain('定位画布');
  entitlement.mockReturnValue({ isFetchedAfterMount: true, data: { level: 'pro' } });
  expect(render(<GoalCanvas {...props} facts={{ ...props.facts, businessId: 'other' }} />)).toBe('');
});

it('opens only the current draft in the canvas and never links out to the old conversation', () => {
  const page = () => render(<GoalTargetProvider><PositionEdits>
    <GoalCanvas {...props} facts={{ ...props.facts, stage: null, goals: [], slots: [] }} />
  </PositionEdits></GoalTargetProvider>);
  entitlement.mockReturnValue({ isFetchedAfterMount: true, data: { level: 'pro' } });
  const draft = (id: string) => ({ isFetchedAfterMount: true, data: {
    draftId: 'own', snapshot: { state: 'published' }, report: { available: true, id,
      report: { generatedReport: { data: { data: { summary: '手作日记', content: { pillars: ['步骤'] },
        platforms: [{ platform: 'Instagram', role: 'main' }], topics: [{ title: '工艺入门' }] } } } } },
  } });
  read.mockReturnValue(draft('old'));
  expect(page()).not.toContain('手作日记');
  expect(page()).toContain('正在查找定位记录');
  read.mockReturnValue(draft('current'));
  expect(page()).toContain('手作日记');
  expect(page()).toContain('确认目标，预览计划');
  expect(page()).not.toContain('/app/positioning');
});

it('groups view platforms without letting one platform absorb another’s gap or adding X impressions', () => {
  const goals = [...props.facts.goals, { ...props.facts.goals[1], platform: 'youtube' as const }];
  const facts = { ...props.facts, goals,
    connections: goals.map(({ platform }) => ({ id: platform, platform, status: 'connected', readThrough: today, lastSuccessAt: props.facts.asOf })),
    days: [...props.facts.days, { ...props.facts.days[0], platform: 'youtube' as const, metric: 'views' as const, value: 2500 }],
  };
  const html = render(<GoalProgress facts={facts} scope="all" />);
  expect(html).toContain('3 个平台，1 个达标');
  expect(html).toContain('2,500</strong> / 2,000 次播放');
  expect(html).toContain('150</strong> / 1,000 次展示');
  expect(html).toContain('还差 1,000 次');
  expect(html.match(/<ol/g)).toHaveLength(2);
  expect(html).toContain('width:50%');
  for (const stop of [10, 30, 60]) expect(html).toContain('left:' + stop + '%');
});

it('does not award real publication, streak or direction credit for simulations', () => {
  const { facts } = props;
  const slots = facts.slots.map(slot => ({ ...slot, direction: '手作' }));
  expect(planProgress({ ...facts, slots }, 'all')).toMatchObject({ published: 0, simulated: 1, tested: 0, directions: 1 });
  const published = { ...facts.publications[0], simulated: false, publishedAt: facts.asOf };
  const real = { ...facts, slots, today: '2027-01-10', publications: [
    published, { ...published, id: 'again', publishedAt: '2027-01-03T01:00:00Z' },
  ] };
  expect(planProgress(real, 'all')).toMatchObject({ published: 1, tested: 1 });
  expect(updateStreak(real, 'all')).toBe(2);
  expect(updateStreak(real, 'instagram')).toBe(0);
  expect(updateStreak({ ...real, publications: [{ ...published, publishedAt: null }] }, 'all')).toBeNull();
  expect(updateStreak({ ...real, publications: Array(200).fill(published) }, 'all')).toBeNull();
});

it('does not count a partly delivered multi-platform work as done for all platforms', () => {
  const { facts } = props;
  const slots: typeof facts.slots = facts.slots.map(slot => ({ ...slot, platforms: ['instagram', 'x'], direction: '手作' }));
  const real = { ...facts.publications[0], simulated: false, publishedAt: facts.asOf };
  const partial = { ...facts, slots, publications: [real] };
  expect(planProgress(partial, 'all')).toMatchObject({ published: 0, tested: 0 });
  expect(planProgress(partial, 'x')).toMatchObject({ published: 1, tested: 1 });
  const simulated = { ...facts.publications[0], platform: 'instagram' as const };
  expect(planProgress({ ...partial, publications: [real, simulated] }, 'all')).toMatchObject({ published: 0, simulated: 1 });
});

it('credits a live post once alongside a scheduled simulation on the same work and platform', () => {
  const { facts } = props;
  const slots: typeof facts.slots = [{ ...facts.slots[2], direction: '手作', platforms: ['x', 'instagram'] }];
  const scheduled = { ...facts.publications[0], state: 'pending' as const, simulationScheduled: true as const };
  const live = { ...facts.publications[0], id: 'live', simulated: false, publishedAt: facts.asOf };
  const other = { ...live, id: 'other', platform: 'instagram' as const };
  const mixed = { ...facts, slots, publications: [scheduled, live, { ...live, id: 'repeat' }] };
  expect(planProgress(mixed, 'x')).toMatchObject({ published: 1, simulated: 0, tested: 1 });
  expect(planProgress(mixed, 'instagram').published).toBe(0);
  expect(planProgress(mixed, 'all').published).toBe(0);
  const complete = { ...mixed, publications: [other, live, scheduled] };
  expect(planProgress(complete, 'all')).toMatchObject({ published: 1, simulated: 0, tested: 1 });
  expect(planProgress({ ...mixed, publications: [scheduled, { ...live, workItemId: 'unrelated' }] }, 'x').published).toBe(0);
});
