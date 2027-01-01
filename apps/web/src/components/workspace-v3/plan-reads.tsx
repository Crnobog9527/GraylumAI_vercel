/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
import { createContext, useEffect, useMemo, useState, type ReactNode } from 'react';
import { isTransientReadError } from '@/trpc/read-retry';
import { restoredPlanOwner } from '@/lib/persisted-cache';
import { readSessionUserIdSync } from '@/lib/session-user';
import { trpc } from '@/trpc/client';
import { useDelayedRefresh, useGoalReads, useNavigationRefresh } from './account-reads';
import { DirectoryReads, useWorkLibrary, WorkLibrary } from './directory-reads';
import { WorkspaceLoading } from './workspace-loading';
import { withWorkNames } from './writing/model';
import { useWorkspaceHistory } from './workspace-history';
import type { WorkspaceView } from './workspace-url';

function usePlan(businessId: string, editing: boolean, speculative: boolean) {
  const query = trpc.growth.summary.useQuery({ businessId }, {
    // Use the separate directory batch while the first batch is pending. A stale hint must
    // never delay the real summary, and the library itself waits for a confirmed business.
    trpc: { context: { workspaceDirectory: speculative, workspacePlan: true } },
    refetchOnMount: 'always', refetchOnWindowFocus: 'always', retry: false,
  });
  const hasWorks = query.data?.businessId === businessId
    && (query.data.slots.some(slot => !!slot.workItemId) || !!query.data.independentWorks?.length);
  const library = useWorkLibrary(editing, !speculative);
  const delayed = useDelayedRefresh(library);
  const verified = library.isFetchedAfterMount && (!library.isError || delayed);
  const failed = hasWorks && !verified && library.isError;
  const names = !hasWorks ? undefined : verified && library.data ? library.data
    : failed ? '作品名暂不可用' : '正在读取作品名…';
  const facts = useMemo(() => query.data && withWorkNames(query.data, names), [query.data, names]);
  return { query, facts, library, retryNames: failed ? () => void library.refetch() : undefined };
}

export const Plan = createContext<ReturnType<typeof usePlan> | null>(null);

export function PlanReads({ businessId, view, admitted, speculative, children }: {
  businessId: string; view?: WorkspaceView; admitted: boolean; speculative: boolean; children: ReactNode;
}) {
  const { search } = useWorkspaceHistory();
  const editing = view?.tab === 'works' && !!new URLSearchParams(search).get('slot');
  const { membership, profile, brands, grant } = useGoalReads();
  const plan = usePlan(businessId, editing, speculative);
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
  useNavigationRefresh(visit, [membership, profile, brands, grant, query, library]);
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
