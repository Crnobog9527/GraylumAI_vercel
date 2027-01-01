/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
import { createContext, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import type { GrowthSummary } from '@repo/api/src/shared/growth';
import { isTransientReadError } from '@/trpc/read-retry';
import { restoredPlanOwner } from '@/lib/persisted-cache';
import { readSessionUserIdSync } from '@/lib/session-user';
import { trpc } from '@/trpc/client';
import { useDelayedRefresh, useGoalReads, useNavigationRefresh } from './account-reads';
import { DirectoryReads, useWorkLibrary, WorkLibrary } from './directory-reads';
import { liveReviewEnabled } from './delivery/plan';
import { WorkspaceLoading } from './workspace-loading';
import { withWorkNames } from './writing/model';
import { useWorkspaceHistory } from './workspace-history';
import type { WorkspaceView } from './workspace-url';

type Snapshot = { key: string; data: GrowthSummary; dataUpdatedAt: number };

function sameCapabilities(a: GrowthSummary, b: GrowthSummary) {
  return a.dayActorId === b.dayActorId && a.planActorId === b.planActorId
    && !!a.independentWorks === !!b.independentWorks && (a.calendarReady === true) === (b.calendarReady === true)
    && !!a.positionAvailable === !!b.positionAvailable && liveReviewEnabled(a) === liveReviewEnabled(b);
}

// Changing account providers or canvases would unmount the active editor. Keep the last
// compatible result and its clock together so daily tasks do not reload under it either.
function useEditingPlan(businessId: string, tab: WorkspaceView['tab'] | undefined, slot: string | null,
  read: { data?: GrowthSummary; dataUpdatedAt: number; isFetchedAfterMount: boolean; isError: boolean }) {
  const [last, remember] = useState<Snapshot>();
  const { data, dataUpdatedAt } = read;
  if (!slot || (tab !== 'works' && tab !== 'topics') || !read.isFetchedAfterMount || data?.businessId !== businessId) {
    if (last) remember(undefined);
    return;
  }
  const key = JSON.stringify([businessId, tab, slot]);
  const previous = last?.key === key ? last : undefined;
  const work = (plan: GrowthSummary) => plan.slots.find(item => item.id === slot)?.workItemId;
  const created = previous && !work(previous.data) && work(data);
  if (previous && !created && !sameCapabilities(previous.data, data)) return previous;
  if (!read.isError && (!previous || created || previous.dataUpdatedAt !== dataUpdatedAt)) {
    remember({ key, data, dataUpdatedAt });
  } else if (last && !previous) remember(undefined);
}

function usePlan(businessId: string, tab: WorkspaceView['tab'] | undefined, search: string, speculative: boolean) {
  const slot = new URLSearchParams(search).get('slot');
  const raw = trpc.growth.summary.useQuery({ businessId }, {
    // Use the separate directory batch while the first batch is pending. A stale hint must
    // never delay the real summary, and the library itself waits for a confirmed business.
    trpc: { context: { workspaceDirectory: speculative, workspacePlan: true } },
    refetchOnMount: 'always', refetchOnWindowFocus: 'always', retry: false,
  });
  // A newly linked work can also switch DayWorkspace. Keep the initiating topic's
  // receipt above that boundary until Choose verifies the work and navigates.
  const pendingStart = useRef<string | null>(null);
  useLayoutEffect(() => () => { pendingStart.current = null; }, [businessId, tab, search]);
  const startReceipt = useState<{ workItemId: string; origin: string }>();
  if (startReceipt[0] && (tab !== 'topics' || startReceipt[0].origin !== location.href)) startReceipt[1](undefined);
  const held = useEditingPlan(businessId, tab, slot, raw);
  const query = held ? { ...raw, data: held.data, dataUpdatedAt: held.dataUpdatedAt } : raw;
  // A save may finish after the capability changed. Never refresh a retained task
  // list for a different or disabled actor, as a refused read removes the open work.
  const dayActor = useRef<string | undefined>(undefined);
  useLayoutEffect(() => {
    dayActor.current = raw.data?.dayActorId;
    return () => { dayActor.current = undefined; };
  }, [raw.data?.dayActorId]);
  const canRefreshDay = () => !!dayActor.current && dayActor.current === query.data?.dayActorId;
  const hasWorks = query.data?.businessId === businessId
    && (query.data.slots.some(slot => !!slot.workItemId) || !!query.data.independentWorks?.length);
  const library = useWorkLibrary(tab === 'works' && !!slot, !speculative);
  const delayed = useDelayedRefresh(library);
  const verified = library.isFetchedAfterMount && (!library.isError || delayed);
  const failed = hasWorks && !verified && library.isError;
  const names = !hasWorks ? undefined : verified && library.data ? library.data
    : failed ? '作品名暂不可用' : '正在读取作品名…';
  const facts = useMemo(() => query.data && withWorkNames(query.data, names), [query.data, names]);
  const retryNames = failed ? () => void library.refetch() : undefined;
  return { raw, plan: { query, facts, library, retryNames, startReceipt, pendingStart, canRefreshDay } };
}

export const Plan = createContext<ReturnType<typeof usePlan>['plan'] | null>(null);

export function PlanReads({ businessId, view, admitted, speculative, children }: {
  businessId: string; view?: WorkspaceView; admitted: boolean; speculative: boolean; children: ReactNode;
}) {
  const { search } = useWorkspaceHistory();
  const { membership, profile, brands, grant } = useGoalReads();
  const { raw, plan } = usePlan(businessId, view?.tab, search, speculative);
  const { query, library } = plan;
  // PlanReads is keyed by business. A miss mounts a fresh, ordinary read. On a hit,
  // wait for both admission and the speculative result, in either order.
  const [opening, setOpening] = useState(speculative ? 'prefetch' : 'done');
  const settled = opening === 'prefetch' && admitted && !speculative && query.isFetchedAfterMount;
  const retry = settled && query.isError && isTransientReadError(query.error);
  const { refetch } = query;
  useEffect(() => {
    if (!settled) return;
    if (!retry) return setOpening('done');
    setOpening('retrying');
    void refetch({ cancelRefetch: false }).then(() => setOpening('done'));
  }, [settled, retry, refetch]);

  const visit = view ? view.tab + ':' + view.platform : '';
  useNavigationRefresh(visit, [membership, profile, brands, grant, raw, library]);
  const facts = query.isFetchedAfterMount && query.data?.businessId === businessId ? plan.facts : undefined;
  // A restored list is only for display. Details and editors still need this visit's plan.
  const owner = profile.isFetchedAfterMount && !profile.isError ? profile.data?.id : undefined;
  const preview = !query.isFetchedAfterMount && query.isFetching && !query.isError && admitted && !speculative
    && (view?.tab === 'schedule' || view?.tab === 'review') && !new URLSearchParams(search).has('slot')
    && view.brand.id === businessId && query.data?.businessId === businessId
    && !!owner && owner === restoredPlanOwner(query.data) && owner === readSessionUserIdSync()
    && brands.isFetchedAfterMount && !brands.isError && brands.data?.some(b => b.businessId === businessId && !b.isArchived)
    && !library.isError;
  const content = retry || opening === 'retrying' || (!preview && !query.isFetchedAfterMount && !query.isError)
    ? <WorkspaceLoading label="正在读取目标和计划…" /> : children;
  return <Plan.Provider value={plan}>
    <WorkLibrary.Provider value={library}>
      <DirectoryReads facts={facts} businessId={businessId} view={admitted ? view : undefined} visit={visit}
        speculative={speculative}>{view && admitted ? content : children}</DirectoryReads>
    </WorkLibrary.Provider>
  </Plan.Provider>;
}
