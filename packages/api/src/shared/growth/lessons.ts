/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
/** How one accepted change turned out. `insufficient` = not carried out, no comparable posts, or the window passed without data. */
export const TRY_OUTCOMES = ['better', 'same', 'worse', 'insufficient'] as const;
export type TryOutcome = (typeof TRY_OUTCOMES)[number];
export type LessonCounts = { better: number; same: number; worse: number };
export type LessonGrade = 'testing' | 'usable' | 'not_working';

/** Fewer than three real results prove nothing (N13); an insufficient result is never counted as a win or a loss. */
export function lessonGrade(counts: LessonCounts): LessonGrade {
  const samples = counts.better + counts.same + counts.worse;
  if (samples < 3) return 'testing';
  const share = counts.better / samples;
  return share > 0.7 ? 'usable' : share < 0.34 ? 'not_working' : 'testing';
}

/** The user's own choice wins over the evidence, in both directions; a lesson still being tested is not used as a rule. */
export const lessonInUse = (counts: LessonCounts, choice: 'auto' | 'on' | 'off'): boolean =>
  choice === 'on' || (choice === 'auto' && lessonGrade(counts) === 'usable');
