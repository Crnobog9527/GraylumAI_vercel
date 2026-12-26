/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
import type { SupabaseClient } from '@supabase/supabase-js';
import { z } from 'zod';
import { notProvided, reviewMetrics } from '../../shared/publishMonitorMetrics';
import { DAY_MS, audienceMetric, rateMedians, isoDay, median, utcDay } from './coach/stats';
import { DataError } from './data';

/**
 * PUBLISH-MONITOR block A (Owner 2026-10-27): the weekly trend behind the "数据复盘" charts, per own connection (platforms are never
 * mixed). Weeks are the 7-day periods ending yesterday (UTC), as in the review pack. Views and engagement are the medians of the
 * posts' settled day-7 numbers by publish week; followers are the week's last account-level point; frequency counts posts
 * (missing for an empty week before the connection, which was not recorded).
 * Missing is null with a reason, never zero.
 */
type Rpc = Pick<SupabaseClient, 'rpc'>;
const uuid = z.string().uuid();
const metrics = z.record(z.string(), z.number());
const rowsSchema = z.object({
  windowDays: z.number().int().min(1),
  connections: z.array(z.object({ id: uuid, platform: z.string(), source: z.enum(['postforme', 'tikhub', 'manual']),
    businessId: uuid.nullable(), businessName: z.string().nullable(), connectedAt: z.string(),
    followers: z.array(z.object({ date: z.string(), value: z.number() })),
    posts: z.array(z.object({ postedAt: z.string(), day7: metrics.nullable() })) })),
});
type Rows = z.infer<typeof rowsSchema>;

/** Why a week has no number: before the connection (data is recorded from that day), or its posts are not 7 days old yet. */
export type WeekNote = 'before_connected' | 'too_new' | null;
export type TrendWeek = { start: string; end: string; posts: number | null; viewsMedian: number | null; viewsSamples: number;
  impressionsMedian: number | null; impressionsSamples: number;
  engagementWithSaves: number | null; engagementWithoutSaves: number | null; engagementMedian: number | null; followers: number | null; note: WeekNote };
/** not_provided: the platform does not give it; accumulating: nothing recorded yet. */
export type Gap = 'not_provided' | 'accumulating' | 'missing';
export type TrendSeries = { source: string; metric: 'views' | 'impressions'; connectionId: string; platform: string;
  businessName: string | null; connectedOn: string;
  weeks: TrendWeek[]; gaps: Partial<Record<'followers' | 'views' | 'impressions' | 'engagement', Gap>> };

function gapOf(values: Array<number | null>, settled: number, provided: boolean): Gap | undefined {
  if (values.some(v => v !== null)) return undefined;
  return !provided ? 'not_provided' : settled > 0 ? 'missing' : 'accumulating';
}

export function trendSeries(rows: Rows, now: number): TrendSeries[] {
  const today = Math.floor(now / DAY_MS), last = today - 1;
  // Whole weeks inside the window only (Pro 30 days: 4, Gold 90 days: 12): a cut week would undercount its posts.
  const count = Math.max(1, Math.floor(rows.windowDays / 7));
  return rows.connections.map(c => {
    const metric = audienceMetric(c.platform);
    const connected = utcDay(c.connectedAt);
    const weeks: TrendWeek[] = [];
    for (let i = count - 1; i >= 0; i--) {
      const end = last - 7 * i, start = end - 6;
      const inWeek = c.posts.filter(p => utcDay(p.postedAt) >= start && utcDay(p.postedAt) <= end);
      const values = inWeek.flatMap(p => p.day7 ? [reviewMetrics(c.platform, p.day7).metrics] : []);
      const counts = (key: string) => values.map(v => v[key]).filter((v): v is number => v !== undefined && v >= 0);
      const views = counts('views'), impressions = counts('impressions');
      const rates = rateMedians(values, c.platform);
      const mid = (nums: number[]) => nums.length ? Math.round(median(nums)!) : null;
      const followers = c.followers.filter(f => utcDay(f.date) >= start && utcDay(f.date) <= end).at(-1)?.value ?? null;
      const note: WeekNote = end < connected ? 'before_connected' : end > today - 8 && inWeek.length > 0 && !values.length ? 'too_new' : null;
      // Before the connection an empty week is "not recorded", not "nothing posted": left missing, never drawn as 0.
      weeks.push({ start: isoDay(start), end: isoDay(end), posts: note === 'before_connected' && inWeek.length === 0 ? null : inWeek.length,
        viewsMedian: mid(views), viewsSamples: views.length, impressionsMedian: mid(impressions), impressionsSamples: impressions.length,
        engagementWithSaves: rates.withSaves, engagementWithoutSaves: rates.withoutSaves,
        engagementMedian: rates.withSaves ?? rates.withoutSaves, followers, note });
    }
    // Only posts inside the shown weeks decide a gap: a settled post in the window's cut-off first days says nothing about them.
    const shownFrom = last - 7 * count + 1;
    const settled = c.posts.filter(p => p.day7 && utcDay(p.postedAt) >= shownFrom && utcDay(p.postedAt) <= last).length;
    const gaps: TrendSeries['gaps'] = {};
    // Followers: whether the platform gives them depends on the source alone; a snapshot taken today (after the last week)
    // still means accumulating, not "not provided".
    const followers = gapOf(weeks.map(w => w.followers), 0, c.source !== 'postforme');
    const views = gapOf(weeks.map(w => metric === 'impressions' ? w.impressionsMedian : w.viewsMedian), settled, !notProvided(c.platform, c.source, metric));
    const engagement = gapOf(weeks.map(w => w.engagementMedian), settled,
      ![metric, 'likes', 'comments', 'shares'].some(key => notProvided(c.platform, c.source, key)));
    if (followers) gaps.followers = followers;
    if (views) gaps[metric] = views;
    if (engagement) gaps.engagement = engagement;
    return { metric, source: c.source, connectionId: c.id, platform: c.platform, businessName: c.businessName, connectedOn: isoDay(connected), weeks, gaps };
  });
}

export async function readTrend(db: Rpc, profileId: string, windowDays: number, now = Date.now()) {
  const result = await db.rpc('publish_monitor_trend_series', { a: uuid.parse(profileId), p_window_days: windowDays });
  if (result.error) {
    throw new DataError(result.error.message?.includes('PUBLISH_MONITOR_ACCOUNT_CLOSED') ? 'PUBLISH_MONITOR_ACCOUNT_CLOSED'
      : 'PUBLISH_MONITOR_UNAVAILABLE');
  }
  const parsed = rowsSchema.safeParse(result.data);
  if (!parsed.success) throw new DataError('PUBLISH_MONITOR_UNAVAILABLE');
  return { windowDays: parsed.data.windowDays, series: trendSeries(parsed.data, now) };
}
