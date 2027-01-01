/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
import { createContext, useContext, useLayoutEffect, useMemo, useReducer, type ReactNode } from 'react';
import { AccountReads, useDelayedRefresh } from '../account-reads';
import { Plan } from '../plan-reads';
import type { PlatformScope } from '../workspace-types';
import type { Draft } from './use-goal-chat';

type Drafts = Record<PlatformScope, Draft>;
export const CoachDrafts = createContext<Drafts | null>(null);

// The workspace outlives its tabs. Keep only one authorized account in memory.
export function CoachVisit({ actor, children }: { actor?: string; children: ReactNode }) {
  const reads = useContext(AccountReads);
  const plan = useContext(Plan)?.query;
  const profile = reads?.profile;
  const brands = reads?.brands;
  const businessId = plan?.data?.businessId;
  const delayedProfile = useDelayedRefresh(profile ?? empty);
  const delayedPlan = useDelayedRefresh(plan ?? empty);
  const allowed = actor && profile?.isFetchedAfterMount && (!profile.isError || delayedProfile) && profile.data?.id === actor
    && businessId && plan.isFetchedAfterMount && (!plan.isError || delayedPlan)
    && brands?.isFetchedAfterMount && !brands.isError
    && brands.data?.some(b => b.businessId === businessId && !b.isArchived && b.currentSourceVersionId);
  const [generation, discard] = useReducer(n => n + 1, 0);
  const scope = allowed ? JSON.stringify([actor, businessId, generation]) : null;
  const drafts = useMemo<Drafts | null>(() => {
    if (!scope) return null;
    const create = (): Draft => ({ text: '', discard, scope });
    return { all: create(), youtube: create(), instagram: create(), x: create(), tiktok: create() };
  }, [scope]);
  useLayoutEffect(() => {
    if (!drafts) return;
    for (const draft of Object.values(drafts)) draft.active = true;
    return () => {
      for (const draft of Object.values(drafts)) {
        draft.active = false;
        draft.attempt?.controller.abort();
      }
    };
  }, [drafts]);
  return <CoachDrafts.Provider value={drafts}>{children}</CoachDrafts.Provider>;
}

const empty = { data: undefined, isFetchedAfterMount: false, isError: false, error: null };
