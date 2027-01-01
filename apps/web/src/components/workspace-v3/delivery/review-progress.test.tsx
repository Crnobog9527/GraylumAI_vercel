/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it, vi } from 'vitest';
import type { LoopPageProps } from '../loop-page';
import { Review } from './review';
import { ReviewProgress, reviewProgress } from './review-progress';

function fixture(): LoopPageProps {
  const today = '2026-12-27', startsOn = '2026-12-21';
  const platform = 'instagram' as const;
  const asOf = today + 'T08:00:00Z';
  const works = [220, 36].map((reach,i) => ({ id: String(i), publications: [
    { platform, status: 'published' as const, publishedOn: startsOn, reach, likes: null },
  ] }));
  return {
    open: vi.fn(), slotId: null, onPick: vi.fn(),
    view: { brand: { id: 'b', name: '手作', asOf: today, platforms: [], works }, platform, tab: 'review' },
    facts: {
      businessId: 'b', contractVersion: 1, asOf, today,
      stage: { id: 'stage', number: 1, timeZone: 'Asia/Shanghai', revision: 1, startsOn, planRevision: 1 },
      goals: [{ platform, id: platform, version: 1, weeks: [600,690,810,900], source: 'suggested',
        positioningVersionId: 'current', confirmedAt: asOf }],
      slots: ['拉坯','杯把','试色'].map((title,i) => ({ id: String(i), state: i < 2 ? 'taken' : 'skipped',
        revision: 1, platforms: [platform], title, direction: null, plannedOn: startsOn, workItemId: i < 2 ? String(i) : null })),
      days: [{ platform, metric: 'views', on: startsOn, posts: 2, unread: 0, value: 256 }],
      daysFrom: startsOn, waiting: [], lessons: [], tries: [], undated: [],
      connections: [{ id: 'a', platform, status: 'connected', lastSuccessAt: asOf, readThrough: '2026-12-26' }],
      publications: works.map(({ id }) => ({ id, workItemId: id, platform, revision: 1, jobId: null,
        source: 'manual', state: 'published', simulated: false, connectionId: 'a', contentVersionId: null,
        postId: id, url: null, publishedAt: startsOn + 'T08:00:00Z' })),
    },
  };
}
const html = (page: LoopPageProps) => renderToStaticMarkup(<ReviewProgress page={page} scope="instagram" next={false} />);

it('decomposes the gap with two works on one day and retains missed slots', () => {
  const page = fixture();
  expect(reviewProgress(page, 'all')[0]?.gap).toMatchObject({ duePosts: 3, fromCount: -200, fromResult: -144 });
  expect(html(page)).toContain('比计划少 344 次播放');
  expect(html(page)).toContain('每条 128');
  expect(html(page)).toContain('差在条数');
  expect(html(page)).toContain('只统计本平台在该阶段读到的真实帖子');
  expect(html(page)).toContain('计划 3 条，发了 2 条');
  expect(html(page)).toContain('计划 200，实际 128');
  expect(html(page)).toContain('−200');
  expect(html(page)).toContain('−144');
  expect(html(page)).toContain('拉高 · 拉坯');
  expect(html(page)).toContain('拖低 · 杯把');
  expect(reviewProgress(page, 'x')).toEqual([]);
});

it('does not rank an incomplete calendar, an unresolved publish or a simulated practice', () => {
  const page = fixture();
  page.facts.waiting.push({ platform:'instagram', on: null, publications:1 });
  expect(html(page)).toContain('有真实数据后');
  page.facts.waiting = [];
  page.view.brand.works.pop();
  expect(html(page)).not.toContain('拉高');
  page.facts.days = [];
  page.facts.connections = [];
  page.view.brand.works = [];
  page.facts.publications.forEach(pub => { pub.simulated = true; });
  const preview = html(page);
  expect(preview).toContain('已模拟 2 条');
  expect(preview).toContain('<h2>模拟</h2>');
  expect(preview).not.toContain('先练');
  expect(preview.match(/data-state="done"/g)).toHaveLength(1);
});

it('shows two opposite contributions and the real per-work values in the review list', () => {
  const page = fixture();
  const { slots } = page.facts;
  // Four extra planned slots, one of them not due, give six due posts out of seven.
  slots.push(...['4', '5', '6', '7'].map((id, i) => ({
    ...slots[2]!, id, plannedOn: i < 3 ? '2026-12-22' : '2026-12-27',
  })));
  const markup = renderToStaticMarkup(<Review {...page} />);
  expect(markup).toContain('每条 128');
  expect(markup).toContain('差在条数');
  expect(markup).toContain('计划 6 条，发了 2 条');
  expect(markup).toContain('计划 86，实际 128');
  expect(markup).toContain('−343');
  expect(markup).toContain('+85');
  const list = markup.split('每条作品').at(-1)!;
  expect(list).toContain('220 次播放');
  expect(list).toContain('36 次播放');
});

it('counts reads across platforms independently of plan slots and calendar coverage', () => {
  const page = fixture();
  const { facts } = page;
  facts.slots = [];
  facts.publications = [];
  page.view.brand.works = [];
  facts.goals.push({ ...facts.goals[0]!, id: 'tiktok', platform: 'tiktok' });
  facts.connections.push({ ...facts.connections[0]!, id: 'b', platform: 'tiktok' });
  facts.days.push({ ...facts.days[0]!, platform: 'tiktok', posts: 1, value: 0 });
  const render = () => renderToStaticMarkup(<ReviewProgress page={page} scope="all" next={false} />);
  expect(render()).toContain('已读 3 条');
  facts.days = [];
  expect(render()).toContain('已读取');
  facts.waiting.push({ platform: 'tiktok', on: null, publications: 1 });
  expect(render()).toContain('等数据');
});
