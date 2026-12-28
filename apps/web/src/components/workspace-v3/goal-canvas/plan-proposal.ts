/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
import type { PlanCalendar, PlanChange, PlanFields, PlanReview } from '@repo/api/src/shared/growth';
import { PLATFORMS } from '../platforms';
import { experiments } from '../positioning/cadence';

export type Row = PlanCalendar['slots'][number];
type PreviewRow = PlanReview['changes'][number];
export const names = (row: PlanFields) => row.platforms.map(p => PLATFORMS[p].name).join('、');
export const title = (row: PlanFields) => row.title || row.direction || '待定选题';
export const reason = {
  protected: '作品受保护，无法调整', reconfirm: '先核对该平台定位', unavailable: '作品或来源不可用',
  reminder_only: '已接手，只能改提醒', removed: '已移除', skipped: '已跳过',
};
export const activeGoal = (goal: PlanCalendar['goals'][number]) => goal.ready && goal.weeks.some(n => n > 0);
export const editable = (row: Row) => row.state === 'open' && !row.reason;

export function fields({ title, direction, platforms, reminderEnabled, plannedOn }: Row): PlanFields {
  return { title, direction, platforms, reminderEnabled, plannedOn };
}

export function move(row: Row, plannedOn: string): PlanChange {
  return { op: 'edit', revision: row.revision, slotId: row.slotId, slot: { ...fields(row), plannedOn } };
}

// A quiet commitment still occupies its date. Never move a work based on a missing publication.
export function fillGaps(base: PlanCalendar) {
  const choices: PlanChange[] = [];
  const reserved = new Map(base.days.map(d => [d.day, new Set(d.platforms)]));
  const omitted: string[] = [];
  for (const row of base.slots) {
    if (row.plannedOn >= base.today || row.state === 'removed') continue;
    const free = base.days.find(d => d.day >= base.today && row.platforms.every(p => !reserved.get(d.day)?.has(p)));
    if (!editable(row) || !free) {
      omitted.push(title(row) + ' · ' + (row.reason ? reason[row.reason] : '本阶段没有空位'));
      continue;
    }
    row.platforms.forEach(p => reserved.get(free.day)!.add(p));
    choices.push(move(row, free.day));
  }
  return { choices, omitted };
}

export function project(base: PlanCalendar, review?: PlanReview) {
  const active = (row: Row | PreviewRow) => row.state === 'open' || row.state === 'taken';
  const replaced = new Set(review?.changes.map(c => c.slotId));
  const rows = [...base.slots.filter(row => !replaced.has(row.slotId)), ...(review?.changes ?? [])]
    .filter(active).sort((a, b) => a.plannedOn.localeCompare(b.plannedOn) || a.slotId.localeCompare(b.slotId));
  const occupied = new Set(rows.map(r => r.plannedOn));
  const directions = new Set(rows.map(r => r.direction).filter(Boolean));
  const days = base.days.filter(d => d.day >= base.today);
  const free = days.filter(d => !occupied.has(d.day));
  const reminders = rows.filter(r => 'effective' in r ? r.effective : r.reminderEnabled).length;
  const weekends = days.filter(d => d.weekend && occupied.has(d.day)).length;
  const info = experiments(base.days[0].day, rows, directions.size === 1);
  const distribution = base.goals.map(g => {
    const weeks = review?.goals.find(v => v.platform === g.platform)?.weeks ?? g.weeks;
    const gaps = weeks.flatMap((target, i) => {
      const week = base.days.slice(i * 7, i * 7 + 7);
      return target && week[6].day >= base.today && !rows.some(r => r.platforms.includes(g.platform) &&
        r.plannedOn >= week[0].day && r.plannedOn <= week[6].day) ? [i + 1] : [];
    });
    return gaps.length ? PLATFORMS[g.platform].name + ' 第 ' + gaps.join('、') + ' 周有目标，尚未排题' : '';
  }).filter(Boolean);
  return { rows, free, reminders, weekends, distribution, directions: directions.size, intro: rows.length ? info.intro() : '' };
}
