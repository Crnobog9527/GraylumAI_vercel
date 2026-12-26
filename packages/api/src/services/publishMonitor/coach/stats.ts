/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
/** REVIEW-COACH RC-2: the few numbers every coach module shares. Numbers are code; the model only judges them. */
import { reviewMetrics } from '../../../shared/publishMonitorMetrics';
import { PLATFORM_METRIC, type GrowthPlatform } from '../../../shared/growth/platforms';
import type { Fact } from './rows';

export const DAY_MS = 86_400_000;
/** Bytes of the review pack tool result (the model reads this, plus the Skill). */
export const REVIEW_PACK_RESERVE = 16_000;
/** Long-run windows, in weeks. */
export const SCORE_WEEKS = 8;
export const MONTHLY_SCORE_WEEKS = 12;
/** Ledger thresholds (tech plan v1 section 5). */
export const DEFAULT_TARGET_MULT = 1.3;
export const FAILED_AT_OR_BELOW = 0.8;
export const MIN_SAMPLES = 3;
export const LOW_VOLUME_PER_WEEK = 3;
export const SHIFT_RATIO = 0.3;

/**
 * Owner decisions A-E (2026-10-27, recorded in #1482). Only B touches this module; A, C, D and E belong to the screenshot
 * reader and billing (RC-2b, RC-3).
 */
export const COACH_PENDING = {
  /** B: when basics fail, still at most 2 experiments, basics practice only, recorded in the ledger. */
  basicsFailExperiments: 2,
};

export const round = (value: number, digits = 3) => Number(value.toFixed(digits));
export function median(values: number[]): number | null {
  if (!values.length) return null;
  const a = values.toSorted((x, y) => x - y), mid = Math.floor(a.length / 2);
  return a.length % 2 ? a[mid]! : (a[mid - 1]! + a[mid]!) / 2;
}
export const utcDay = (iso: string) => Math.floor(Date.parse(iso.slice(0, 10) + 'T00:00:00Z') / DAY_MS);
export const isoDay = (dayNumber: number) => new Date(dayNumber * DAY_MS).toISOString().slice(0, 10);

export const audienceMetric = (platform: string) =>
  PLATFORM_METRIC[platform as GrowthPlatform] ?? (platform === 'linkedin' || platform === 'pinterest' ? 'impressions' : 'views');

type Values = Record<string, number>;
const valid = (v: number | undefined): v is number => v !== undefined && Number.isFinite(v) && v >= 0;
export function engagement(values: Values | null, denominator: 'views' | 'impressions' = 'views', includeSaves = values?.saves !== undefined) {
  if (!values) return null;
  const { likes, comments, shares, saves } = values, total = values[denominator];
  if (!valid(total) || total <= 0 || !valid(likes) || !valid(comments) || !valid(shares) || (includeSaves && !valid(saves))) return null;
  const rate = (likes + comments + shares + (includeSaves ? saves! : 0)) / total;
  return Number.isFinite(rate) ? { rate, includeSaves, denominator } : null;
}

export function engagementRate(values: Values | null): number | null {
  return engagement(values)?.rate ?? null;
}

/** Only like-for-like rates enter a median. Return both groups if the provider changed coverage. */
export function rateMedians(values: Values[], platform: string) {
  const withSaves: number[] = [], withoutSaves: number[] = [];
  for (const v of values) {
    const er = engagement(v, audienceMetric(platform));
    if (er) (er.includeSaves ? withSaves : withoutSaves).push(er.rate);
  }
  const mid = (a: number[]) => a.length ? round(median(a)!, 4) : null;
  return { withSaves: mid(withSaves), withoutSaves: mid(withoutSaves),
    withCount: withSaves.length, withoutCount: withoutSaves.length };
}

// Earlier snapshots only have the provider keys. Never use merged day-7/day-30 gaps to erase a day-7 value.
export function day7Values(fact: Fact) {
  return fact.day7 ? reviewMetrics(fact.platform, fact.day7).metrics : null;
}

export function day7Metric(fact: Fact, metric: string): number | null {
  const values = day7Values(fact);
  if (!values) return null;
  if (metric === 'engagement_rate') return engagement(values, audienceMetric(fact.platform))?.rate ?? null;
  return valid(values[metric]) ? values[metric] : null;
}
