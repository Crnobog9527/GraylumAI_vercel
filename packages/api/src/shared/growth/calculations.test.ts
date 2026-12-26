/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
import { describe, expect, it } from 'vitest';
import { addDays, countPublished, firstOpenWeek, goalGap, goalProgress, goalTotal, jobTargetState, lessonGrade, lessonInUse, localDate,
  mergePublicationState, reviseWeeks, stageDay, stageWeek, type GoalWeeks, type PlatformActual, type PublishJobView } from './index';

const START = '2026-12-01';
const ig = { platform: 'instagram' as const, weeks: [1000, 1500, 1500, 2000] as GoalWeeks };
const tt = { platform: 'tiktok' as const, weeks: [2000, 2000, 2500, 2500] as GoalWeeks };
const x = { platform: 'x' as const, weeks: [100, 100, 100, 100] as GoalWeeks };
const got = (platform: PlatformActual['platform'], value: number | null, complete = true): PlatformActual => ({ platform, value, complete });

describe('stage calendar', () => {
  it('counts four weeks from the first day and puts nothing after them in week 4', () => {
    expect(stageDay(START, START)).toBe(1);
    expect(['2026-12-01', '2026-12-07', '2026-12-08', '2026-12-28'].map(day => stageWeek(START, day))).toEqual([1, 1, 2, 4]);
    expect(stageWeek(START, '2026-12-29')).toBeNull();
    expect(stageWeek(START, '2026-11-30')).toBeNull();
    expect([firstOpenWeek(START, '2026-11-20'), firstOpenWeek(START, '2026-12-15'), firstOpenWeek(START, '2027-01-20')]).toEqual([1, 3, 5]);
    expect(addDays('2026-12-28', 7)).toBe('2027-01-04');
  });
  it('uses the stage time zone, also across a clock change', () => {
    expect(localDate('2026-12-02T04:30:00Z', 'America/New_York')).toBe('2026-12-01');
    expect(localDate('2026-12-02T04:30:00Z', 'Asia/Shanghai')).toBe('2026-12-02');
    expect(stageWeek('2026-10-26', '2026-11-02')).toBe(2);
  });
  it('refuses dates that do not exist', () => {
    expect(() => stageDay(START, '2026-02-30')).toThrow('GROWTH_DATE_INVALID');
    expect(() => localDate('soon', 'UTC')).toThrow('GROWTH_DATE_INVALID');
  });
});

describe('goal progress', () => {
  it('is met only when every platform met its own goal', () => {
    const result = goalProgress([ig, tt], [got('instagram', 10_000), got('tiktok', 5000)]);
    expect(result).toMatchObject({ met: 1, total: 2, state: 'not_met' });
    expect(result.metrics).toHaveLength(1);
    expect(result.metrics[0]).toMatchObject({ metric: 'views', target: 15_000, value: 15_000, missing: 4000 });
    expect(result.metrics[0]!.ratio).toBeCloseTo(0.7333, 4);
  });
  it('never adds impressions to plays', () => {
    const result = goalProgress([ig, x], [got('instagram', 6000), got('x', 400)]);
    expect(result.metrics.map(row => [row.metric, row.target, row.value])).toEqual([['views', 6000, 6000], ['impressions', 400, 400]]);
    expect(result.state).toBe('met');
  });
  it('does not guess when numbers are missing, but accepts a proven lower bound', () => {
    expect(goalProgress([ig], [got('instagram', 5000, false)])).toMatchObject({ state: 'unknown', met: 0, metrics: [{ ratio: null, missing: null }] });
    expect(goalProgress([ig], [got('instagram', null, false)]).platforms[0]).toMatchObject({ value: null, state: 'unknown' });
    expect(goalProgress([ig], []).state).toBe('unknown');
    expect(goalProgress([ig], [got('instagram', 6000, false)]).state).toBe('met');
    expect(goalProgress([ig, tt], [got('instagram', 6000), got('tiktok', 1, false)]).state).toBe('unknown');
  });
  it('keeps zero posts as a real zero and no goals as no success', () => {
    expect(goalProgress([ig], [got('instagram', 0)])).toMatchObject({ state: 'not_met', metrics: [{ ratio: 0, missing: 6000 }] });
    expect(goalProgress([], []).state).toBe('no_goal');
    expect(goalProgress([{ platform: 'youtube', weeks: [0, 0, 0, 0] }], [got('youtube', 0)])).toMatchObject({ state: 'no_goal', total: 0 });
  });
  it('refuses the same platform twice and broken weeks', () => {
    expect(() => goalProgress([ig, ig], [])).toThrow('GROWTH_GOAL_INVALID');
    expect(() => goalProgress([ig], [got('instagram', 1), got('instagram', 2)])).toThrow('GROWTH_GOAL_INVALID');
    expect(() => goalProgress([{ platform: 'x', weeks: [1.5, 0, 0, 0] }], [])).toThrow('GROWTH_GOAL_INVALID');
  });
});

describe('changing a goal', () => {
  it('keeps the weeks that are over and adds up to the new total', () => {
    expect(reviseWeeks(ig.weeks, 9000, 3)).toEqual([1000, 1500, 2790, 3710]);
    expect(goalTotal(reviseWeeks(ig.weeks, 9004, 2))).toBe(9000);
    expect(reviseWeeks([1000, 0, 0, 0], 4000, 2)).toEqual([1000, 1000, 1000, 1000]);
  });
  it('holds for every total and week: no negative week, exact sum, past untouched', () => {
    for (const weeks of [ig.weeks, tt.weeks, [7, 13, 1, 999] as GoalWeeks, [0, 0, 0, 5] as GoalWeeks]) for (let open = 1; open <= 4; open += 1) {
      const past = weeks.slice(0, open - 1), floor = past.reduce((sum, week) => sum + week, 0);
      for (let total = Math.ceil(floor / 10) * 10; total < 20_000; total += 370) {
        const next = reviseWeeks(weeks, total, open);
        expect(next.slice(0, open - 1)).toEqual(past);
        expect(goalTotal(next)).toBe(Math.round(total / 10) * 10);
        expect(Math.min(...next)).toBeGreaterThanOrEqual(0);
      }
    }
  });
  it('refuses to go below what is already over, or to change an ended stage', () => {
    expect(() => reviseWeeks(ig.weeks, 1000, 3)).toThrow('GROWTH_GOAL_BELOW_PAST');
    expect(() => reviseWeeks(ig.weeks, 9000, 5)).toThrow('GROWTH_STAGE_ENDED');
  });
});

describe('gap', () => {
  const base = { startsOn: START, today: '2026-12-15', weeks: [900, 900, 900, 900] as GoalWeeks, complete: true,
    slots: ['2026-12-02', '2026-12-04', '2026-12-06', '2026-12-09', '2026-12-11', '2026-12-13', '2026-12-16'] };
  it('splits a shortfall into fewer posts and weaker posts', () => {
    const gap = goalGap({ ...base, posts: [{ value: 200 }, { value: 200 }, { value: 200 }, { value: 200 }] });
    expect(gap).toEqual({ dueValue: 1800, duePosts: 6, published: 4, fromCount: -600, fromResult: -400 });
  });
  it('leaves a breakout out of the usual level together with its slot', () => {
    expect(goalGap({ ...base, posts: [{ value: 50_000, breakout: true }, ...Array.from({ length: 5 }, () => ({ value: 300 }))] }))
      .toMatchObject({ published: 6, fromCount: 0, fromResult: 0 });
  });
  it('does not split without a due post or with a missing number', () => {
    expect(goalGap({ ...base, posts: [{ value: null }] })).toMatchObject({ dueValue: 1800, fromCount: null, fromResult: null });
    expect(goalGap({ ...base, today: START, posts: [] })).toMatchObject({ dueValue: 0, duePosts: 0, fromCount: null });
  });
  it('never calls data that has not arrived "posted too few"', () => {
    expect(goalGap({ ...base, posts: [], complete: false })).toEqual({ dueValue: 1800, duePosts: 6, published: 0, fromCount: null, fromResult: null });
  });
  it('still expects a finished week that had no slots', () => {
    expect(goalGap({ ...base, slots: [], posts: [] }).dueValue).toBe(1800);
  });
});

describe('publications', () => {
  const job = (state: PublishJobView['state'], results: PublishJobView['results'] = {}): PublishJobView => ({ state, results });
  it('reads each target from its own receipt', () => {
    const partly = job('failed', { a: { status: 'published', url: 'https://example.com/1' } });
    expect([jobTargetState(partly, 'a'), jobTargetState(partly, 'b')]).toEqual(['published', 'failed']);
    expect((['claimed', 'dispatching', 'scheduled', 'unknown', 'completed', 'released'] as const).map(state => jobTargetState(job(state), 'a')))
      .toEqual(['pending', 'pending', 'pending', 'unknown', 'unknown', 'cancelled']);
  });
  it('never takes a success back, in any order of receipts', () => {
    expect(mergePublicationState('published', 'failed')).toBe('published');
    expect(mergePublicationState('published', 'pending')).toBe('published');
    expect(mergePublicationState('failed', 'unknown')).toBe('failed');
    expect(mergePublicationState('failed', 'published')).toBe('published');
    expect(mergePublicationState('unknown', 'published')).toBe('published');
  });
  it('counts one work on several platforms once and waiting or failed ones never', () => {
    const row = (workItemId: string, state: 'published' | 'failed' | 'pending', simulated = false) => ({ workItemId, state, simulated });
    expect(countPublished([row('a', 'published'), row('a', 'published'), row('b', 'failed'), row('c', 'pending'), row('d', 'published', true)]))
      .toEqual({ works: 1, publications: 2 });
  });
});

describe('lessons', () => {
  it('needs three real results before it says anything', () => {
    expect(lessonGrade({ better: 2, same: 0, worse: 0 })).toBe('testing');
    expect(lessonGrade({ better: 3, same: 0, worse: 0 })).toBe('usable');
    expect(lessonGrade({ better: 1, same: 0, worse: 2 })).toBe('not_working');
    expect(lessonGrade({ better: 2, same: 1, worse: 1 })).toBe('testing');
  });
  it('lets the user decide against the evidence', () => {
    const good = { better: 4, same: 0, worse: 0 }, none = { better: 0, same: 0, worse: 0 };
    expect([lessonInUse(good, 'auto'), lessonInUse(good, 'off'), lessonInUse(none, 'on'), lessonInUse(none, 'auto')]).toEqual([true, false, true, false]);
  });
});
