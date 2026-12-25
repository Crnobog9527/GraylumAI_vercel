/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
import { describe, expect, it } from 'vitest';
import { normalizePost } from './postForMe/normalize';
import { BREAKDOWNS_TRUNCATED, toRow } from './refresh';
import { alignedReview } from './reviewData';
import { scoreboard } from './coach/scoreboard';
import { conclude, freezeBaseline } from './coach/ledger';
import { withDerived } from './coach/funnel';
import { day7Metric } from './coach/stats';
import { gaps } from './coach/sections';
import type { Experiment, Fact, PackRows } from './coach/rows';
import { trendSeries } from './trend';

const x = { public_metrics: { impression_count: 100, retweet_count: 3, quote_count: 9, reply_count: 2, like_count: 0, bookmark_count: 4 },
  organic_metrics: { impression_count: 9999, like_count: 200 } };
const tiktok = { view_count: 100, like_count: 0, comment_count: 2, share_count: 3 };
const parts = { likes: 0, comments: 2, shares: 3 };
const receipt = (platform: string, metrics: unknown, extra = {}) => normalizePost({ platform_post_id: 'p', metrics, ...extra }, platform)!;
const now = Date.parse('2026-12-26T12:00:00Z');
const postedAt = '2026-12-16T00:00:00Z';
const fact = (platform: string, day7: Record<string, number>) => ({ postId: 'p', postedAt, pillarKey: 'a', platform, day7 } as Fact);

// Synthetic PlatformPostDto from https://api.postforme.dev/openapi.json. No connected accounts.
describe('platform receipts', () => {
  it.each([
    ['x', x, { impressions: 100, ...parts, saves: 4 }],
    ['tiktok', tiktok, { views: 100, ...parts }],
    ['tiktok_business', { video_views: 100, ...parts, favorites: 4, average_time_watched: 5 }, { views: 100, ...parts, saves: 4, avg_watch_seconds: 5 }],
    ['instagram', { views: 100, ...parts, saved: 0, ig_reels_avg_watch_time: 1500 }, { views: 100, ...parts, saves: 0, avg_watch_seconds: 1.5 }],
    ['youtube', { views: 100, ...parts, averageViewPercentage: 65, averageViewDuration: 6 }, { views: 100, ...parts, avg_watch_pct: 0.65, avg_watch_seconds: 6 }],
    ['facebook', { video_views: 100, reactions_like: 0, comments: 2, shares: 3 }, { views: 100, ...parts }],
    ['threads', { views: 100, likes: 0, replies: 2, shares: 3 }, { views: 100, ...parts }],
    ['linkedin', { videoView: 10, impressionCount: 100, commentCount: 2, likeCount: 0, shareCount: 3 }, { impressions: 100, views: 10, ...parts }],
    ['pinterest', { lifetime_metrics: { impression: 100, save: 2, video_views: 10 }, '90d': { impression: 25 } }, { impressions: 100, saves: 2, views: 10 }],
    ['bluesky', { likeCount: 0, replyCount: 2, repostCount: 3 }, parts],
  ] as const)('maps %s without guessing completion', (platform, raw, expected) => {
    const m = receipt(platform, raw).metrics;
    expect(m).toMatchObject(expected);
    expect(m).not.toHaveProperty('completion_rate');
    expect(m).not.toHaveProperty('complete_rate');
  });
  it('keeps task and platform IDs distinct and never truncates invalid task IDs', () => {
    const row = (social_post_id?: string) => toRow(receipt('x', x, { social_post_id, social_post_result_id: 'r', external_post_id: 'ext' }));
    expect(row('sp_1')).toMatchObject({ providerPublishId: 'sp_1', platformPostId: 'p' });
    for (const id of [undefined, 'a'.repeat(129), 'bad id']) expect(row(id).providerPublishId).toBeNull();
  });
  it('keeps original paths and does not substitute organic metrics or zeros', () => {
    const m = receipt('x', { organic_metrics: x.organic_metrics, public_metrics: { like_count: null } });
    expect(m.metrics).not.toHaveProperty('impressions');
    expect(m.metrics).not.toHaveProperty('likes');
    expect(m.missingFields).toContain('likes');
    expect(receipt('x', x).metrics['public_metrics.quote_count']).toBe(9);
    expect(receipt('youtube', tiktok).metrics).not.toHaveProperty('views');
  });
  it.each([99, 100, 101, 600, 10000])('retains the endpoints of %i points and flags any truncation', length => {
    const points = Array.from({ length }, (_, i) => ({ second: String(i), percentage: 100 - i / length }));
    const row = toRow(receipt('tiktok_business', { video_view_retention: points }));
    const kept = row.breakdowns.video_view_retention!;
    if (length <= 600) expect(kept).toEqual(points);
    else {
      expect(kept[0]).toEqual(points[0]);
      expect(kept.at(-1)).toEqual(points.at(-1));
      expect(row.missingFields).toContain(BREAKDOWNS_TRUNCATED);
      expect(Buffer.byteLength(JSON.stringify(row.breakdowns))).toBeLessThanOrEqual(48000);
    }
  });
});

describe('comparable rates', () => {
  it('reads older raw X facts without counting quotes or inventing plays', () => {
    const f = fact('x', { 'public_metrics.impression_count': 100, 'public_metrics.like_count': 0, 'public_metrics.reply_count': 2,
      'public_metrics.retweet_count': 3, 'public_metrics.quote_count': 9, 'public_metrics.bookmark_count': 4 });
    expect(day7Metric(f, 'engagement_rate')).toBe(0.09);
    expect(day7Metric(f, 'views')).toBeNull();
    expect(scoreboard([f], now, 8)[0]).toMatchObject({ views_median: null, impressions_median: 100, er_median: 0.09, er_includes_saves: true });
    const [s] = trendSeries({ windowDays: 30, connections: [{ platform: 'x', source: 'postforme', connectedAt: '2026-11-01', id: 'c',
      businessId: null, businessName: null, posts: [f], followers: [] }] }, now);
    expect(s!.weeks.at(-2)).toMatchObject({ viewsMedian: null, impressionsMedian: 100, engagementMedian: 0.09 });
  });
  it('computes on counts before rounding, marks three parts separately and never judges them against a four-part line', () => {
    const rates = { views: 3, likes: 1, comments: 1, shares: 1 };
    expect(withDerived({ rates, videoSeconds: null }).rates).toMatchObject({ engage_rate_without_saves: 1 });
    expect(withDerived({ rates: { ...rates, saves: 0 }, videoSeconds: null }).rates.engage_rate).toBe(1);
    expect(day7Metric(fact('youtube', { ...rates, views: 0 }), 'engagement_rate')).toBeNull();
    expect(day7Metric(fact('youtube', { ...rates, shares: -1 }), 'engagement_rate')).toBeNull();
  });
  it('keeps different formulas out of the same historical ranking and frozen baseline', () => {
    const a = { views: 100, ...parts }, b = { ...a, saves: 15 };
    const posts = [a, b].map((_, i) => ({ id: String(i), connectionId: 'c', postedAt, source: 'postforme' }));
    const review = alignedReview({ connections: [{ id: 'c', platform: 'instagram' }], posts, windowDays: 30 } as never,
      new Map([a,b].map((metrics, i) => [String(i), [{ capturedOn: '2026-12-23', metrics, source: 'postforme', missingFields: [] }]])), now);
    expect(review.rows.filter(r => r.ageDays === 7).map(r => r.metrics.engagement_rate)).toEqual([0.05, 0.2]);
    expect(review.rows.some(r => r.comparisons.engagement_rate)).toBe(false);
    const match = { pillar_key: 'a', platform: 'instagram' };
    const baseline = freezeBaseline(match, 'engagement_rate', [fact('instagram', a), fact('instagram', b)], '2026-12-25');
    expect(baseline).toMatchObject({ median: 0.05, samples: 2, basis: 'day7:views:without_saves' });
    const e = { metric: 'engagement_rate', layer: null, match, baseline: { basis: 'day7', median: 0.05 },
      period_start: '2026-12-13', period_end: '2026-12-18' } as Experiment;
    expect(conclude(e, [1,2,3].map(i => ({ ...fact('instagram', b), postId: String(i) })), []).verdict).not.toBe('worked');
  });
});

it('freezes all ten comparable three-part rates when only one post has saves, and counts both score samples', () => {
  const base = { views: 100, ...parts, likes: 10 };
  const facts = [...Array.from({ length: 9 }, () => fact('instagram', base)), fact('instagram', { ...base, likes: 1, saves: 2 })];
  const match = { pillar_key: 'a', platform: 'instagram' };
  const baseline = freezeBaseline(match, 'engagement_rate', facts, '2026-12-25');
  expect(baseline).toMatchObject({ median: 0.15, samples: 10, basis: 'day7:views:without_saves' });
  expect(scoreboard(facts, now, 8)[0]).toMatchObject({ samples: 10, er_samples: 1, er_without_saves_samples: 9 });
  const e = { metric: 'engagement_rate', layer: null, match, baseline, period_start: '2026-12-13', period_end: '2026-12-18' } as Experiment;
  const after = [1,2,3,4].map(i => ({ ...fact('instagram', { ...base, saves: 5 }), postId: String(i) }));
  expect(conclude(e, after, [])).toMatchObject({ verdict: 'inconclusive', vs_baseline: 1 });
  expect(freezeBaseline(match, 'engagement_rate', after, '2026-12-25')).toMatchObject({ median: 0.2, samples: 4 });
});

it('reads legacy X and LinkedIn counts without summing or reclassifying explicit video plays', () => {
  for (const platform of ['x', 'linkedin']) {
    const old = fact(platform, { views: 100, ...parts });
    expect(scoreboard([old], now, 8)[0]).toMatchObject({ impressions_median: 100, views_median: null, er_median: 0.05 });
    expect(day7Metric(fact(platform, { ...old.day7, impressions: 42 }), 'impressions')).toBe(42);
  }
  expect(day7Metric(fact('linkedin', { videoView: 10, views: 10 }), 'impressions')).toBeNull();
});

it('distinguishes provider omissions, unsupported metrics and unknown sources', () => {
  const missing = (platform: string, source?: string) => gaps({ accounts: [{ platform }], followers: [],
    facts: [{ ...fact(platform, { likes: 2 }), source, missing: [] }] } as unknown as PackRows).filter(g => g.platform);
  expect(missing('tiktok', 'postforme')).toEqual(expect.arrayContaining([
    expect.objectContaining({ note: '平台不提供', missing: expect.arrayContaining(['followers', 'saves']) }),
    expect.objectContaining({ note: '本次未取到', missing: expect.arrayContaining(['views']) })]));
  expect(missing('bluesky', 'postforme')).toContainEqual(expect.objectContaining({ note: '平台不提供', missing: expect.arrayContaining(['views']) }));
  expect(missing('tiktok')[0]?.note).toBe('未取到，原因未知');
  expect(missing('tiktok', 'manual').some(g => g.note === '平台不提供')).toBe(false);
});
