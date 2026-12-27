/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
import {
  addDays, localDate, PLATFORM_METRIC, reviewDecideInput, type GrowthPublication, type GrowthSummary,
} from '@repo/api/src/shared/growth';
import type { PlatformScope } from '../workspace-types';

export type Slot = GrowthSummary['slots'][number];

const monday = (day: string) => addDays(day, -((new Date(day).getUTCDay() + 6) % 7));
const monthStart = (day: string) => day.slice(0, 8) + '01';

export function shift(day: string, weekly: boolean, dir: 1 | -1) {
  if (weekly) return addDays(day, dir * 7);
  return monthStart(addDays(monthStart(day), dir === 1 ? 31 : -1));
}

export function calendar(day: string, weekly: boolean) {
  const start = monday(weekly ? day : monthStart(day));
  const end = weekly ? start : monday(addDays(shift(day, false, 1), -1));
  const days: string[] = [];
  for (let at = start; at <= end; at = addDays(at, 7)) {
    for (let i = 0; i < 7; i++) days.push(addDays(at, i));
  }
  return days;
}

export function planSlots(facts: Pick<GrowthSummary, 'slots'>, scope: PlatformScope) {
  return facts.slots.filter(slot => (slot.state === 'open' || slot.state === 'taken')
    && (scope === 'all' || slot.platforms.includes(scope)))
    .sort((a, b) => a.plannedOn.localeCompare(b.plannedOn));
}

export const slotName = (slot: Slot) => slot.title || slot.direction || '待定选题';

export function reviewSources(facts: GrowthSummary, scope: PlatformScope) {
  const slots = planSlots(facts, scope);
  return facts.publications.flatMap(pub => {
    if (!pub.simulated || pub.state !== 'published' || (scope !== 'all' && scope !== pub.platform)) return [];
    const source = slots.find(slot => slot.state === 'taken' && slot.workItemId === pub.workItemId && slot.platforms.includes(pub.platform));
    return source ? [{ source, pub }] : [];
  });
}

export function priorDecision(facts: GrowthSummary, pub: GrowthPublication) {
  const matches = facts.tries.filter(t => !t.sourceDeleted && t.publicationId === pub.id && t.platform === pub.platform && t.variable === 'opening');
  return matches.find(t => t.state === 'accepted') ?? matches.at(0);
}

export function nextSlots(facts: GrowthSummary, pub: GrowthPublication) {
  if (!pub.simulated || pub.state !== 'published') return [];
  const source = facts.slots.find(slot => slot.state === 'taken' && slot.workItemId === pub.workItemId && slot.platforms.includes(pub.platform));
  if (!source) return [];
  return planSlots(facts, pub.platform).filter(slot => slot.plannedOn >= source.plannedOn
    && slot.id !== source.id && slot.workItemId !== pub.workItemId
    && !facts.tries.some(t => t.state === 'accepted' &&
      (t.targetSlotId === slot.id || (slot.workItemId && t.targetWorkItemId === slot.workItemId)))
    && !facts.publications.some(p => p.workItemId === slot.workItemId && p.platform === pub.platform
      && (p.state === 'published' || p.state === 'unknown' || p.state === 'pending')));
}

export const change = '开头先说观众能得到什么，再解释怎么做到';
export function decision(facts: GrowthSummary, pub: GrowthPublication, target: Slot | null, requestId: string,
  versions?: { contentVersionId: string | null; copyVersionId: string | null }) {
  if (!reviewSources(facts, pub.platform).some(row => row.pub.id === pub.id && row.pub.workItemId === pub.workItemId)
    || (target?.workItemId && !versions)
    || (target && !nextSlots(facts, pub).some(slot => slot.id === target.id && slot.revision === target.revision && slot.workItemId === target.workItemId))) {
    throw new Error('PLAN_CHANGED');
  }
  return reviewDecideInput.parse({
    requestId, businessId: facts.businessId, publicationId: pub.id, variable: 'opening',
    change, metric: PLATFORM_METRIC[pub.platform], lessonId: null, decision: target ? 'accepted' : 'rejected',
    basis: { watchedVideo: false, comparedPosts: 0, asOf: facts.asOf, facts: [] },
    target: target ? { kind: 'slot', id: target.id, expectedRevision: target.revision,
      contentVersionId: versions?.contentVersionId ?? null, copyVersionId: versions?.copyVersionId ?? null } : null,
  });
}

/** A pending write or existing publication must never offer another simulation. */
export function deliveryRows(facts: GrowthSummary, slot: Slot, scope: PlatformScope) {
  return slot.platforms.filter(p => scope === 'all' || p === scope).map(platform => {
    const records = slot.workItemId
      ? facts.publications.filter(p => p.workItemId === slot.workItemId && p.platform === platform) : [];
    const receipt = records.find(p => p.state === 'pending' || p.state === 'unknown')
      ?? records.find(p => p.state === 'published' && !p.simulated)
      ?? records.find(p => p.state === 'published')
      ?? records.find(p => p.state === 'failed');
    const status = receipt?.state === 'published' ? receipt.simulated ? '模拟成功' : '已发布'
      : receipt?.state === 'failed' ? '上次没成功' : receipt ? '结果待核' : '计划';
    return { platform, receipt, status } as const;
  });
}

export function priorityRow(rows: ReturnType<typeof deliveryRows>) {
  const priority = ['结果待核', '上次没成功', '计划', '模拟成功', '已发布'];
  return [...rows].sort((a, b) => priority.indexOf(a.status) - priority.indexOf(b.status))[0];
}

type CalendarEntry = {
  date: string; hour: number | null; clock: string; slot: Slot; targets: ReturnType<typeof deliveryRows>;
};

/** A simulated receipt's timestamp is practice time. Keep it with its plan, away from actual posts. */
export function calendarEntries(facts: GrowthSummary, scope: PlatformScope, weekly: boolean) {
  const timeZone = facts.stage?.timeZone ?? 'UTC';
  const clock = new Intl.DateTimeFormat('en-GB', { timeZone, hourCycle: 'h23', hour: '2-digit', minute: '2-digit' });
  const entries: CalendarEntry[] = [];
  for (const slot of planSlots(facts, scope)) {
    const targets = deliveryRows(facts, slot, scope);
    const untimed = targets.filter(target => {
      if (!weekly || target.status !== '已发布' || !target.receipt?.publishedAt) return true;
      const stamp = new Date(target.receipt.publishedAt);
      const time = clock.format(stamp);
      const hour = Math.max(8, Math.min(22, Number(time.slice(0, 2))));
      entries.push({ slot, targets: [target], date: localDate(stamp, timeZone), hour, clock: time });
      return false;
    });
    if (untimed.length) entries.push({ slot, targets: untimed, date: slot.plannedOn, hour: null, clock: '' });
  }
  return entries.sort((a,b) => a.date.localeCompare(b.date) || a.clock.localeCompare(b.clock));
}
