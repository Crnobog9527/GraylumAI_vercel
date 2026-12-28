/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
import { goalsAcceptInput, type GrowthSummary, type ReceiptPage } from '@repo/api/src/shared/growth';
import type { Request } from './adjustment';

type Stage = NonNullable<GrowthSummary['stage']>;
export type Scope = { actor: string; businessId: string; stage: Stage };
const original = (businessId: string) => 'growth:adjust-goal:' + businessId;
const prefix = ({ actor, businessId, stage }: Scope) => original(businessId) + ':' + actor + ':' + stage.id + ':';
const memory = new Map<string, Request>();

export function sameStage(stage: Stage, request: Request) {
  return stage.number === request.stage.number && stage.startsOn === request.stage.startsOn &&
    stage.timeZone === request.stage.timeZone;
}

function read(key: string) {
  try {
    const request = goalsAcceptInput.parse(JSON.parse(sessionStorage.getItem(key) ?? 'null'));
    const [goal] = request.goals;
    if (request.goals.length === 1 && goal.source === 'revision' && goal.positioningVersionId &&
        goal.expectedVersion > 0 && goal.weeks.some(n => n > 0)) return request;
  } catch { /* Invalid storage cannot authorize a retry. */ }
  return null;
}

// Positioning can also open directly from a report without the goal canvas.
export function hasCandidate(businessId: string) {
  const name = original(businessId);
  const matches = (key: string) => key === name || key.startsWith(name + ':');
  if ([...memory.keys()].some(matches)) return true;
  try { return Object.keys(sessionStorage).some(matches); } catch { return false; }
}

export function remember(scope: Scope, request: Request, done = false) {
  if (scope.businessId !== request.businessId || !sameStage(scope.stage, request)) return;
  const key = prefix(scope) + request.requestId;
  if (done) memory.delete(key);
  else memory.set(key, request);
  try {
    if (!done) sessionStorage.setItem(key, JSON.stringify(request));
    else {
      // A full store may have kept the legacy key even after the in-memory migration.
      for (const name of [key, original(scope.businessId)]) {
        const saved = read(name);
        if (saved?.requestId === request.requestId && saved.businessId === scope.businessId && sameStage(scope.stage, saved))
          sessionStorage.removeItem(name);
      }
    }
  } catch { /* Keep this tab's copy when storage is disabled. */ }
}

// The authenticated summary or history read must have resolved the brand and unique stage first.
export function recover(scope: Scope) {
  const start = prefix(scope);
  const found = new Map<string, Request>();
  for (const [key, request] of memory) if (key.startsWith(start)) found.set(request.requestId, request);
  try {
    for (const key of Object.keys(sessionStorage)) {
      if (!key.startsWith(start)) continue;
      const request = read(key);
      if (request && key === start + request.requestId) found.set(request.requestId, request);
    }
  } catch { /* The in-memory entries remain available. */ }
  const legacy = read(original(scope.businessId));
  if (legacy && !found.has(legacy.requestId)) found.set(legacy.requestId, legacy);
  return [...found.values()].filter(r => r.businessId === scope.businessId && sameStage(scope.stage, r));
}

export function migrate(scope: Scope) {
  const key = original(scope.businessId);
  const request = read(key);
  if (!request || request.businessId !== scope.businessId || !sameStage(scope.stage, request)) return;
  const target = prefix(scope) + request.requestId;
  if (!read(target) && !memory.has(target)) remember(scope, request);
  try {
    if (read(target)?.requestId === request.requestId && read(key)?.requestId === request.requestId)
      sessionStorage.removeItem(key);
  } catch { /* Never discard an unpersisted legacy request. */ }
}

export function receiptQuery(stageId: string, request: Request, bindings: GrowthSummary['bindings']) {
  const { businessId, requestId, stage: { expectedRevision } } = request;
  const { platform, positioningVersionId, bindingId, expectedVersion } = request.goals[0];
  const position = positioningVersionId && (bindingId || bindings)
    ? { platform, positioningVersionId, bindingId, expectedVersion, expectedRevision } : undefined;
  return { businessId, stageId, requestId, position };
}

export const obsolete = '定位已变化，之前那次调整未保存。请重新确认定位和目标。';

export function outcome(page: ReceiptPage, request: Request) {
  const { stage, goals, receipts } = page;
  if (page.businessId !== request.businessId || !sameStage(stage, request)) throw Error('Wrong stage');
  const change = request.goals[0];
  const receipt = receipts.find(r => r.stageId === stage.id && r.requestId === request.requestId);
  const saved = receipt?.goals.find(g => g.platform === change.platform);
  const matches = (g: ReceiptPage['goals'][number]) => g.platform === change.platform &&
    g.version === change.expectedVersion + 1 && g.positioningVersionId === change.positioningVersionId &&
    g.source === change.source && change.weeks.every((value, i) => value === g.weeks[i]);
  if (saved && receipt?.revision === request.stage.expectedRevision + 1 && receipt.goals.length === 1 &&
      goals.some(g => g.id === saved.id && g.version === saved.version && matches(g)))
    return '已保存 · 第 ' + saved.version + ' 版';
  if (receipt) return '原结果待查';
  if (stage.revision > request.stage.expectedRevision) {
    return goals.some(g => g.current && matches(g)) ? '现值一致，未查到原回执' : '已被更新';
  }
  if (stage.ended) return '已结束，原结果待查';
  if (stage.revision === request.stage.expectedRevision && page.obsoleteRequestId === request.requestId) return obsolete;
  return null;
}
