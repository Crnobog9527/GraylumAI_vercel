/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
import { GROWTH_METRICS, PLATFORM_METRIC, type GrowthMetric, type GrowthPlatform } from './platforms';
import { STAGE_WEEKS } from './calendar';

export type GoalWeeks = readonly [number, number, number, number];
export type PlatformGoal = { platform: GrowthPlatform; weeks: GoalWeeks };
/**
 * What the platform's own posts of the stage reached at the cut-off. `value` adds each post's latest cumulative number once.
 * `complete` is false when any of those posts has no number (missing is never zero); `value` is then only a lower bound.
 */
export type PlatformActual = { platform: GrowthPlatform; value: number | null; complete: boolean };

export type GoalState = 'met' | 'not_met' | 'unknown';
export type PlatformProgress = {
  platform: GrowthPlatform; metric: GrowthMetric; target: number; value: number | null; state: GoalState;
  /** Still to reach; null while it cannot be told. */
  missing: number | null;
};
export type MetricProgress = {
  metric: GrowthMetric; target: number; value: number | null;
  /** 0..1. One platform's surplus never fills another's gap; null while any platform cannot be told. */
  ratio: number | null; missing: number | null;
};
export type GoalProgress = {
  platforms: PlatformProgress[]; metrics: MetricProgress[]; met: number; total: number;
  /** Every platform met its own goal (Owner 2026-12-25). No goals at all is not a success. */
  state: GoalState | 'no_goal';
};

export const goalTotal = (weeks: GoalWeeks): number => weeks.reduce((sum, week) => sum + week, 0);

export function assertWeeks(weeks: readonly number[]): asserts weeks is GoalWeeks {
  if (weeks.length !== STAGE_WEEKS || weeks.some(week => !Number.isSafeInteger(week) || week < 0)) throw new Error('GROWTH_GOAL_INVALID');
}

function platformProgress(goal: PlatformGoal, actual: PlatformActual | undefined): PlatformProgress {
  const target = goalTotal(goal.weeks), value = actual?.value ?? null;
  const base = { platform: goal.platform, metric: PLATFORM_METRIC[goal.platform], target, value };
  // Cumulative numbers only grow, so a lower bound above the goal already proves it; below it nothing is proven.
  if (value !== null && value >= target) return { ...base, state: 'met', missing: 0 };
  if (value === null || !actual?.complete) return { ...base, state: 'unknown', missing: null };
  return { ...base, state: 'not_met', missing: target - value };
}

function metricProgress(metric: GrowthMetric, all: PlatformProgress[]): MetricProgress | null {
  const rows = all.filter(row => row.metric === metric);
  if (rows.length === 0) return null;
  const target = rows.reduce((sum, row) => sum + row.target, 0);
  const value = rows.some(row => row.value === null) ? null : rows.reduce((sum, row) => sum + (row.value ?? 0), 0);
  if (rows.some(row => row.state === 'unknown')) return { metric, target, value, ratio: null, missing: null };
  return { metric, target, value,
    ratio: rows.reduce((sum, row) => sum + Math.min(row.value ?? 0, row.target), 0) / target,
    missing: rows.reduce((sum, row) => sum + (row.missing ?? 0), 0) };
}

/** A platform stays in the count whether or not its connection still works: only a confirmed goal change takes it out. */
export function goalProgress(goals: readonly PlatformGoal[], actuals: readonly PlatformActual[]): GoalProgress {
  if (new Set(goals.map(goal => goal.platform)).size !== goals.length
    || new Set(actuals.map(actual => actual.platform)).size !== actuals.length) throw new Error('GROWTH_GOAL_INVALID');
  for (const goal of goals) assertWeeks(goal.weeks);
  const platforms = goals.filter(goal => goalTotal(goal.weeks) > 0)
    .map(goal => platformProgress(goal, actuals.find(actual => actual.platform === goal.platform)));
  const met = platforms.filter(row => row.state === 'met').length;
  const state = platforms.length === 0 ? 'no_goal' : met === platforms.length ? 'met'
    : platforms.some(row => row.state === 'not_met') ? 'not_met' : 'unknown';
  return { platforms, metrics: GROWTH_METRICS.flatMap(metric => metricProgress(metric, platforms) ?? []),
    met, total: platforms.length, state };
}

const toTen = (value: number): number => Math.round(value / 10) * 10;

/**
 * A new total for the stage (N20). Weeks that are over keep their numbers; the rest is spread over the open weeks by their old
 * weights, rounded to ten, and the last week takes the difference, so the weeks always add up to the confirmed total.
 */
export function reviseWeeks(weeks: GoalWeeks, newTotal: number, openWeek: number): GoalWeeks {
  assertWeeks(weeks);
  if (!Number.isFinite(newTotal) || newTotal < 0 || !Number.isInteger(openWeek) || openWeek < 1) throw new Error('GROWTH_GOAL_INVALID');
  if (openWeek > STAGE_WEEKS) throw new Error('GROWTH_STAGE_ENDED');
  const past = weeks.slice(0, openWeek - 1), open = weeks.slice(openWeek - 1);
  const rest = toTen(newTotal) - past.reduce((sum, week) => sum + week, 0);
  if (rest < 0) throw new Error('GROWTH_GOAL_BELOW_PAST');
  const weight = open.reduce((sum, week) => sum + week, 0);
  let left = rest;
  const next = open.map((week, index) => {
    const share = index === open.length - 1 ? left : Math.min(left, toTen(rest * (weight > 0 ? week / weight : 1 / open.length)));
    left -= share;
    return share;
  });
  const result = [...past, ...next];
  assertWeeks(result);
  return result;
}
