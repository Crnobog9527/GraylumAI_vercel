/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
import {
  assertWeeks, firstOpenWeek, goalsAcceptInput, goalTotal, reviseWeeks, type GrowthSummary,
} from '@repo/api/src/shared/growth';

export type Goal = Pick<GrowthSummary['goals'][number], 'platform' | 'positioningVersionId' | 'bindingId' | 'version' | 'weeks'>;
export type Request = ReturnType<typeof goalsAcceptInput.parse>;
type Facts = Pick<GrowthSummary, 'businessId' | 'stage' | 'goals' | 'today' | 'bindings'>;

export const formatGoal = (n: number) => n.toLocaleString('zh-CN');
export const sum = (weeks: number[]) => weeks.reduce((total, n) => total + n, 0);

export function adjustment(facts: Facts, goal: Goal, total: string, version: string | null) {
  const { stage, businessId } = facts;
  const { platform, weeks, positioningVersionId, version: expectedVersion } = goal;
  if (!stage || !version || positioningVersionId !== version ||
      (facts.bindings && (!goal.bindingId || goal.bindingId !== facts.bindings[platform])))
    return { error: '请回到定位画布重新确认目标。' };
  const open = firstOpenWeek(stage.startsOn, facts.today);
  if (open > 4) return { error: '本阶段已结束，请在下一阶段设定新目标。' };
  assertWeeks(weeks);
  const digits = /^\d{1,3}(,\d{3})+$/.test(total) ? total.replaceAll(',', '') : total;
  const value = Number(digits);
  const past = sum(weeks.slice(0, open - 1));
  if (!/^\d{1,10}$/.test(digits) || value < 10 || value > 1_000_000_000)
    return { error: '请输入 10 到 10 亿之间的整数。' };
  if (value < past || Math.round(value / 10) * 10 < past)
    return { error: '新目标不能低于已结束各周的目标合计 ' + formatGoal(past) + ' 次。' };
  const next = reviseWeeks(weeks, value, open);
  if (goalTotal(next) === goalTotal(weeks)) return { error: '按十位取整后与原目标相同，请调整数字。' };
  return { input: {
    businessId,
    stage: { number: stage.number, startsOn: stage.startsOn, timeZone: stage.timeZone, expectedRevision: stage.revision },
    goals: [{ platform, weeks: [...next], expectedVersion, positioningVersionId,
      ...(goal.bindingId ? { bindingId: goal.bindingId } : {}), source: 'revision' as const }],
  } };
}

// growth_accept_goals locks the stage and requires the exact revision before writing.
// Once it advances the old request cannot write again, even if another platform changed.
export function resolution(facts: Facts, request: Request) {
  const { stage } = facts;
  if (facts.businessId !== request.businessId || stage?.number !== request.stage.number ||
      stage.revision <= request.stage.expectedRevision) return null;
  const [change] = request.goals;
  const actual = facts.goals.find(row => row.platform === change.platform);
  const matches = stage.startsOn === request.stage.startsOn && stage.timeZone === request.stage.timeZone &&
    actual?.version === change.expectedVersion + 1 && actual.positioningVersionId === change.positioningVersionId &&
    actual.bindingId === change.bindingId && actual.source === change.source && change.weeks.every((value, index) => value === actual.weeks[index]);
  return matches ? 'applied' : 'superseded';
}

export function changed(facts: Facts, request: Request, today: string) {
  const [change] = request.goals;
  const actual = facts.goals.find(row => row.platform === change.platform);
  const { stage } = facts;
  if (facts.businessId !== request.businessId || !stage || stage.number !== request.stage.number ||
      stage.revision !== request.stage.expectedRevision || stage.startsOn !== request.stage.startsOn ||
      stage.timeZone !== request.stage.timeZone || actual?.version !== change.expectedVersion ||
      actual.positioningVersionId !== change.positioningVersionId || actual.bindingId !== change.bindingId)
    return '目标或阶段已更新，请核对最新数字后重新预览。';
  if (facts.today !== today) return '日期已变化，请按新的日期重新预览。';
  return '';
}

// Keep only the submitted request for this tab and brand, never a second copy of the plan.
const key = (businessId: string) => 'growth:adjust-goal:' + businessId;
export function recover(businessId: string) {
  try {
    const data = goalsAcceptInput.parse(JSON.parse(sessionStorage.getItem(key(businessId)) ?? 'null'));
    const [goal] = data.goals;
    if (data.businessId === businessId && data.goals.length === 1 && goal.source === 'revision' &&
        goal.positioningVersionId && goal.expectedVersion > 0 && sum(goal.weeks) > 0) return data;
  } catch { /* No valid pending request, or storage unavailable. */ }
  return null;
}

export function remember(request: Request, done = false) {
  try {
    const name = key(request.businessId);
    if (!done) sessionStorage.setItem(name, JSON.stringify(request));
    else if (recover(request.businessId)?.requestId === request.requestId) sessionStorage.removeItem(name);
  } catch { /* The mounted canvas still holds the original request. */ }
}
