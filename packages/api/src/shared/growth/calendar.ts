/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
/** Coaching time is a stage of four weeks counted from its own first day, not a calendar month (product rule 2). */
export const STAGE_WEEKS = 4;
export const STAGE_DAYS = STAGE_WEEKS * 7;
export type StageWeek = 1 | 2 | 3 | 4;

const DAY = /^\d{4}-\d{2}-\d{2}$/;
const DAY_MS = 86_400_000;

function dayNumber(date: string): number {
  const at = DAY.test(date) ? Date.parse(date + 'T00:00:00Z') : Number.NaN;
  if (Number.isNaN(at) || new Date(at).toISOString().slice(0, 10) !== date) throw new Error('GROWTH_DATE_INVALID');
  return at / DAY_MS;
}

/** The calendar day of a moment in the stage's own time zone; a post at 23:30 belongs to that evening, wherever it was read. */
export function localDate(at: Date | string, timeZone: string): string {
  const moment = typeof at === 'string' ? new Date(at) : at;
  if (Number.isNaN(moment.getTime())) throw new Error('GROWTH_DATE_INVALID');
  const parts = new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' }).formatToParts(moment);
  const part = (type: string) => parts.find(item => item.type === type)?.value ?? '';
  return [part('year'), part('month'), part('day')].join('-');
}

export function addDays(date: string, days: number): string {
  return new Date((dayNumber(date) + days) * DAY_MS).toISOString().slice(0, 10);
}

/** The first day is day 1; days before the start are zero or negative. */
export function stageDay(startsOn: string, date: string): number {
  return dayNumber(date) - dayNumber(startsOn) + 1;
}

/** Null outside the four weeks. Day 29 is not "week 4": it belongs to no week of this stage. */
export function stageWeek(startsOn: string, date: string): StageWeek | null {
  const day = stageDay(startsOn, date);
  return day < 1 || day > STAGE_DAYS ? null : (Math.floor((day - 1) / 7) + 1) as StageWeek;
}

/** 1 before the start, 5 after the end: weeks below this number are over and never rewritten. */
export function firstOpenWeek(startsOn: string, today: string): number {
  const day = stageDay(startsOn, today);
  return day < 1 ? 1 : Math.min(STAGE_WEEKS + 1, Math.floor((day - 1) / 7) + 1);
}
