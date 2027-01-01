/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
import type { PlanCalendar } from '@repo/api/src/shared/growth';
import { monthOptions } from './month-replan';
import { editable, title } from './plan-proposal';
import { weeklyDates } from './weekly-dates';

type Option = ReturnType<typeof monthOptions>['options'][number];
export type Pace = Pick<Option, 'dates' | 'issue' | 'hint' | 'name' | 'skipped'>;

// Only preview custom constraints when the calendar has no matching card.
export function pacedMonth(base: PlanCalendar, weekend: boolean, limit: number): Pace {
  const name = '每周 ' + limit + ' 条';
  if (!weekend) {
    const card = monthOptions(base).options.find(o => o.name === name);
    if (card) return card;
  }

  const rows = base.slots.filter(r => r.state === 'open' || r.state === 'taken');
  const open = rows.filter(r => editable(r) && !r.workId && !r.publications?.length)
    .sort((a,b) => a.plannedOn.localeCompare(b.plannedOn) || a.slotId.localeCompare(b.slotId));
  const fixed = rows.filter(r => !open.includes(r));
  const days = base.days.filter(d => d.day > base.today);
  const occupied = fixed.map(r => r.plannedOn);
  const free = days.filter(d => (!weekend || d.weekend) && !occupied.includes(d.day));
  const capacity = weekend ? free.length : Math.max(1, Math.round(days.length * limit / 7));
  const end = Math.round((capacity - 1) * 7 / limit);
  const within = free.filter(d => days.indexOf(d) <= end);
  const pool = weekend || within.length < Math.min(open.length, capacity) ? free : within;
  const count = Math.min(open.length, capacity, pool.length);
  const targets = Array.from({length: count}, (_, i) =>
    pool[weekend ? i : Math.round(i * (pool.length - 1) / Math.max(1, count - 1))].day);
  const dates = weeklyDates(base.days[0].day, limit, occupied, free.map(d => d.day), targets);

  const seen = new Set(fixed.filter(r => r.state === 'taken').map(r => r.direction));
  const repeats = open.filter(r => {
    if (!r.direction) return false;
    if (seen.has(r.direction)) return true;
    seen.add(r.direction);
    return false;
  });
  const dropped = [...open.filter(r => !repeats.includes(r)), ...repeats].slice(dates.length);
  const kept = open.filter(r => !dropped.includes(r));
  const changes = dropped.length + kept.filter((r,i) => r.plannedOn !== dates[i]).length;
  const issue = !dates.length ? '没有空位' : !changes ? '与现有安排相同' : changes > 100 ? '无法整组应用' : '';
  return {name: (weekend ? '只排周末 · ' : '') + name, dates, skipped: dropped.length, issue,
    hint: '能排 ' + dates.length + ' 条' + (dropped.length ? '，舍弃 ' + dropped.map(title).join('、') : '，保留全部可调项')};
}
