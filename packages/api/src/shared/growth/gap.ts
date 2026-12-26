/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
import { STAGE_WEEKS, firstOpenWeek, stageWeek } from './calendar';
import { assertWeeks, type GoalWeeks } from './goals';

export type GapInput = {
  startsOn: string; today: string; weeks: GoalWeeks;
  /** Planned days of this platform's slots, whatever became of them: skipping a post does not lower what was due. */
  slots: readonly string[];
  /** This platform's published posts; `breakout` posts count for the goal but say nothing about the usual level. */
  posts: readonly { value: number | null; breakout?: boolean }[];
  /** `platformActual(...).complete`: false when posts may be missing altogether, which must never read as "posted too few". */
  complete: boolean;
};
export type Gap = {
  dueValue: number; duePosts: number; published: number;
  /** Difference explained by posting fewer (or more) than planned, and by how each post did. Null when it cannot be split. */
  fromCount: number | null; fromResult: number | null;
};

/** What should be there by now, and why it is not (N08). A slot is due once its day is over, weighted by its own week. */
export function goalGap(input: GapInput): Gap {
  assertWeeks(input.weeks);
  const open = firstOpenWeek(input.startsOn, input.today);
  let dueValue = 0, duePosts = 0;
  for (let week = 1; week <= STAGE_WEEKS; week += 1) {
    const planned = input.slots.filter(day => stageWeek(input.startsOn, day) === week);
    const due = planned.filter(day => day < input.today).length;
    duePosts += due;
    if (planned.length > 0) dueValue += input.weeks[week - 1]! * due / planned.length;
    else if (week < open) dueValue += input.weeks[week - 1]!;
  }
  const usual = input.posts.filter(post => !post.breakout), breakouts = input.posts.length - usual.length;
  const base = { dueValue: Math.round(dueValue), duePosts, published: input.posts.length };
  if (duePosts === 0 || !input.complete || usual.some(post => post.value === null)) return { ...base, fromCount: null, fromResult: null };
  const each = dueValue / duePosts, expected = Math.max(0, duePosts - breakouts);
  const actual = usual.reduce((sum, post) => sum + (post.value ?? 0), 0);
  const fromCount = (usual.length - expected) * each;
  return { ...base, fromCount: Math.round(fromCount), fromResult: Math.round(actual - expected * each - fromCount) };
}
