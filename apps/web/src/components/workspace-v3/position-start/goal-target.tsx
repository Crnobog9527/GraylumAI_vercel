/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
'use client';
import { createContext, useCallback, useContext, useLayoutEffect, useMemo, useState, type ReactNode } from 'react';
import { WORKSPACE_PATH } from '../workspace-url';
import { useWorkspaceHistory } from '../workspace-history';

type Destination = { actor: string; businessId: string; draftId: string; sessionId: string; roundId: string };
type Attempt = Destination & { signature: string; requestId: string };
type Target = Destination & { origin: string; status: 'unknown' | 'opening' | 'failed'; acknowledged: boolean };
type Visit = { search: string; active: boolean; attempt?: Attempt };
type Opening = {
  target?: Target;
  begin: (destination: Destination, signature: string) => Attempt;
  current: (attempt: Attempt) => boolean;
  abandon: (unlessDraft?: string) => void;
  checkActor: (actor: string) => void;
  open: (destination: Destination, acknowledged?: boolean) => void;
  update: (target: Target, action: 'retry' | 'failed' | 'clear') => void;
};
const Context = createContext<Opening | null>(null);

function matches(a: Destination, b: Destination) {
  return a.actor === b.actor && a.businessId === b.businessId && a.draftId === b.draftId
    && a.sessionId === b.sessionId && a.roundId === b.roundId;
}

// A list refresh can unmount the publishing panel. Only an explicit choice, a new
// submission or leaving this visit retires its callbacks, including a late error.
export function GoalTargetProvider({ children }: { children: ReactNode }) {
  const { search } = useWorkspaceHistory();
  const [target, set] = useState<Target>();
  const visit = useMemo<Visit>(() => ({ search, active: false }), [search]);
  useLayoutEffect(() => {
    visit.active = true;
    return () => { visit.active = false; };
  }, [visit]);
  if (target && target.origin !== search) set(undefined);
  const abandon = useCallback((unlessDraft?: string) => {
    if (!visit.active || !visit.attempt || visit.attempt.draftId === unlessDraft) return;
    visit.attempt = undefined;
    set(undefined);
  }, [visit]);
  const checkActor = useCallback((actor: string) => {
    if (visit.attempt && visit.attempt.actor !== actor) abandon();
  }, [visit, abandon]);
  const begin = useCallback((destination: Destination, signature: string) => {
    const prior = visit.attempt;
    const retry = prior && matches(prior, destination) && prior.signature === signature;
    const requestId = retry ? prior.requestId : crypto.randomUUID();
    const attempt = { ...destination, signature, requestId };
    visit.attempt = attempt;
    // A retry can fail in preflight, before it has learned anything about the previous write.
    if (!retry) set(undefined);
    return attempt;
  }, [visit]);
  const current = useCallback((attempt: Attempt) => visit.active && visit.attempt === attempt
    && location.pathname === WORKSPACE_PATH && location.search === visit.search, [visit]);
  const open = useCallback((destination: Destination, acknowledged = true) => {
    if (!visit.active || location.pathname !== WORKSPACE_PATH || location.search !== visit.search) return;
    if (visit.attempt && !matches(visit.attempt, destination)) return;
    set(prev => prev && prev.status !== 'unknown' ? prev :
      { ...destination, origin: visit.search, acknowledged, status: acknowledged ? 'opening' : 'unknown' });
  }, [visit]);
  const update = useCallback<Opening['update']>((expected, action) => {
    set(prev => prev !== expected ? prev : action === 'clear' ? undefined : { ...prev, status: action === 'failed' ? 'failed' : 'opening' });
  }, []);
  return <Context.Provider value={{ target, begin, current, abandon, checkActor, open, update }}>{children}</Context.Provider>;
}

export function useGoalTarget() {
  const value = useContext(Context);
  if (!value) throw new Error('GoalTargetProvider missing');
  return value;
}
