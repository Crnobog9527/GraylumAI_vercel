/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
import { stageWeek } from '@repo/api/src/shared/growth';

// Keep the proposed spacing where possible. Fixed works count even before today.
export function weeklyDates(startsOn: string, limit: number, fixed: readonly string[],
  free: readonly string[], targets: readonly string[]) {
  const counts = new Map<number, number>();
  const reserve = (week: number) => counts.set(week, (counts.get(week) ?? 0) + 1);
  for (const day of fixed) {
    const week = stageWeek(startsOn, day);
    if (week !== null) reserve(week);
  }
  const available = free.map(day => ({ day, week: stageWeek(startsOn, day) }));
  const dates: string[] = [];
  for (const target of targets) {
    const room = available.filter(({ week }) => week !== null && (counts.get(week) ?? 0) < limit);
    const next = room.find(({ day }) => day >= target) ?? room.at(-1);
    if (!next || next.week === null) break;
    dates.push(next.day);
    reserve(next.week);
    available.splice(available.indexOf(next), 1);
  }
  return dates.sort();
}
