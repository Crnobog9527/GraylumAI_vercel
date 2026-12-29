/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
import { monthDay } from '../display-date';
import { addDays, type GrowthPublication, type GrowthSummary } from '@repo/api/src/shared/growth';
import { deliveryRows, priorityRow, type Slot } from '../delivery/plan';
import type { PlatformPublication, PlatformScope } from '../workspace-types';
import type { Work } from './model';

// Adapt unplanned works for directory rows only. Never add them to plan or calendar slots.
export function independentRows(facts: GrowthSummary, scope: PlatformScope): Slot[] {
  return (facts.independentWorks ?? []).filter(row => scope === 'all' || row.platforms.includes(scope)).map(row => ({
    id: 'work-' + row.workItemId, workItemId: row.workItemId, title: row.title, platforms: row.platforms,
    plannedOn: row.createdOn, state: 'taken', revision: 1, direction: null,
  }));
}

export const topicState = (slot: Slot) => slot.workItemId ? '已做成作品' : slot.title?.trim() ? '定了没做' : '等你定';

export function weekOf(day: string) {
  return addDays(day, -((new Date(day).getUTCDay() + 6) % 7));
}

export function weekLabel(day: string, today: string) {
  const monday = weekOf(today);
  if (day === monday) return '本周';
  if (day === addDays(monday, -7)) return '上周';
  if (day === addDays(monday, 7)) return '下周';
  return monthDay(day) + ' – ' + monthDay(addDays(day, 6));
}

export function workState(slot: Slot, scope: PlatformScope, item: Work | undefined, publications: GrowthPublication[], history: PlatformPublication[]) {
  const platforms = slot.platforms.filter(p => scope === 'all' || p === scope);
  const records = publications.filter(p => p.workItemId === slot.workItemId && platforms.includes(p.platform));
  const confirmation = records.find(p => p.state === 'published' && p.simulated);
  const sent = records.some(p => p.state === 'published' && !p.simulated)
    || history.some(p => p.status === 'published' && platforms.includes(p.platform))
    || (slot.platforms.length === 1 && item?.publication?.status === 'published');
  // A planned date is only a reminder. Even a pending job need not have a scheduled send time.
  const scheduled = history.some(p => p.status === 'scheduled' && platforms.includes(p.platform));
  const targets = deliveryRows({ publications }, slot, scope);
  const waiting = targets.some(row => row.status === '结果待核');
  const simulatedSchedule = priorityRow(targets)?.status === '模拟已排';
  const status = sent ? '已发布' : confirmation ? '模拟成功' : scheduled || simulatedSchedule ? '已排期' : '正在做';
  const badge = sent ? confirmation ? '已发布 · 另有模拟成功' : '已发布'
    : confirmation ? '模拟成功' : simulatedSchedule ? '模拟已排' : waiting && !scheduled ? '待核对' : status;
  const kind = item?.contentType === 'video' ? 'script' : 'brief';
  const body = item?.content.filter(v => v.kind === kind).sort((a,b) => b.version - a.version)[0];
  // The library intentionally omits packaging versions. Count only verifiable steps: topic, final manuscript, publication.
  const progress = sent || confirmation ? 3 : !item?.sourceAvailable ? null : body?.contentAvailable && body.status === 'final' ? 2 : 1;
  const step = progress === 3 ? '复盘' : simulatedSchedule ? '查看排期' : scheduled ? '等待发布' : waiting ? '核对回执' : progress === 2 ? '发布准备'
    : progress === null ? '进度待核对' : body ? '改稿' : '包装与写稿';
  return { status, badge, progress, step, platforms, confirmation };
}
