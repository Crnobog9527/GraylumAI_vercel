/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
import { GROWTH_PLATFORMS, type GrowthPlatform } from '../growth/platforms';
import { coachScope, type ResolvedCoachScope } from './index';

type Goal = Extract<ResolvedCoachScope, { purpose: 'goal' }>;

// Server-only inputs. A frozen turn (or the page) is never evidence of current access.
// The resolver supplies the live goal revision and a stamp of the relevant bindings,
// positioning, strategy and upstream revisions, including every relevant platform for "all".
type Snapshot = {
  resolved: Goal;
  basisStamp: string;
};

export type GoalRead = Snapshot & {
  account: {
    actorId: string;
    businessId: string;
    accountProjectId: string;
    platform: GrowthPlatform;
    active: boolean;
  } | null;
  businessActive: boolean;
  sessionActive: boolean;
};

// One complete pair from the same turn. Visibility and source checks must be refreshed
// on every read. The caller joins by actor + session + turn before constructing these rows.
export type GoalPair = Snapshot & {
  seq: number;
  visible: boolean;
  sourcesReadable: boolean;
  question: string;
  answer: string;
};

function present(value: unknown): value is string {
  return typeof value === 'string' && value.trim().length > 0;
}

function validGoal(value: ResolvedCoachScope | undefined): value is Goal {
  return value?.purpose === 'goal' && present(value.actorId) && present(value.sessionId)
    && present(value.accountProjectId) && value.scope?.entry === 'goal'
    && coachScope.safeParse(value.scope).success;
}

function authorized(read: GoalRead) {
  const { account, resolved } = read;
  return validGoal(resolved) && read.businessActive === true && read.sessionActive === true
    && account?.active === true && account.actorId === resolved.actorId
    && account.businessId === resolved.scope.businessId
    && account.accountProjectId === resolved.accountProjectId
    && GROWTH_PLATFORMS.includes(account.platform)
    && (resolved.scope.view === 'all' || resolved.scope.view === account.platform);
}

function sameDiscussion(current: Goal, frozen: Goal) {
  return validGoal(frozen) && current.actorId === frozen.actorId
    && current.accountProjectId === frozen.accountProjectId
    && current.sessionId === frozen.sessionId
    && current.scope.businessId === frozen.scope.businessId
    && current.scope.view === frozen.scope.view
    && current.scope.stageId === frozen.scope.stageId
    && current.scope.node === frozen.scope.node
    && current.scope.segmentId === frozen.scope.segmentId;
}

// "current" only passes the read-side comparison. Adoption still requires a live transactional check.
export function goalPairStatus(read: GoalRead, pair: GoalPair): 'hidden' | 'history' | 'current' {
  if (!authorized(read) || !sameDiscussion(read.resolved, pair.resolved)
    || pair.visible !== true || pair.sourcesReadable !== true) return 'hidden';

  const revision = read.resolved.scope.seenGoalRevision;
  return revision !== null && revision === pair.resolved.scope.seenGoalRevision
    && present(read.basisStamp) && read.basisStamp === pair.basisStamp ? 'current' : 'history';
}

// Model memory and readable history have separate eligibility BEFORE the limit.
// SQL must apply the same predicates before LIMIT. Input order may reflect late delivery.
export function selectGoalPairs(
  read: GoalRead,
  pairs: readonly GoalPair[],
  mode: 'memory' | 'history',
  limit: number,
) {
  if (!Number.isSafeInteger(limit) || limit <= 0 || !authorized(read)) return [];
  return pairs.flatMap(pair => {
    if (!Number.isSafeInteger(pair.seq) || pair.seq < 0 || !present(pair.question) || !present(pair.answer)) return [];
    const status = goalPairStatus(read, pair);
    if (status === 'hidden' || (mode !== 'history' && status !== 'current')) return [];
    return [{ seq: pair.seq, question: pair.question, answer: pair.answer, status }];
  }).sort((a, b) => a.seq - b.seq).slice(-limit);
}
