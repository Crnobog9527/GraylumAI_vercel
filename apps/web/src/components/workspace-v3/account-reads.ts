/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
import { createContext, useContext, useEffect, useRef, useState } from 'react';
import { useCreditsBalance } from '@/hooks/use-credits';
import { statusOf } from '@/trpc/read-retry';
import { trpc } from '@/trpc/client';

const fresh = { refetchOnMount: 'always', refetchOnWindowFocus: 'always', retry: false } as const;

export function temporaryFailure(error: unknown) {
  const code = (error as { data?: { code?: string } } | null)?.data?.code;
  const status = statusOf(error);
  return (status === undefined || status === 429 || status >= 500) && !['FORBIDDEN', 'NOT_FOUND', 'UNAUTHORIZED'].includes(code ?? '');
}

// Only retain a result seen successfully in this mounted account. A refusal
// revokes it, even if the next retry fails with a network error.
export function useDelayedRefresh(query: {
  data: unknown; isFetchedAfterMount: boolean; isError: boolean; error: unknown;
}) {
  const [verified, setVerified] = useState(!!(query.isFetchedAfterMount && query.data && !query.isError));
  const temporary = query.isError && temporaryFailure(query.error);
  const usable = !!(query.isFetchedAfterMount && query.data && (!query.isError || (temporary && verified)));
  if (usable !== verified) setVerified(usable);
  return !!(usable && temporary);
}

// Mount alongside the plan, before its loading boundary. The observers belong to
// this visit only. A previous visit's cached result is not proof of access.
export function useAccountReads(admitted: boolean) {
  const entitlements = trpc.user.getEntitlements.useQuery(undefined, { ...fresh, refetchInterval: 60_000 });
  const user = trpc.user.getUserProfile.useQuery(undefined, fresh);
  const profile = useDelayedRefresh(user) ? { ...user, isError: false as const } : user;
  const list = trpc.opc.businesses.useQuery(undefined, fresh);
  const brands = useDelayedRefresh(list) ? { ...list, isError: false as const } : list;
  const grant = trpc.firstLoop.access.useQuery(undefined, { ...fresh, gcTime: 0, staleTime: 0 });
  const memberDelayed = useDelayedRefresh(entitlements);
  // Keep every consumer, including the draft report editor, on the same verified result.
  const membership = memberDelayed ? { ...entitlements, isError: false as const } : entitlements;
  const checked = membership.isFetchedAfterMount && !membership.isError && !!membership.data;
  const credits = useCreditsBalance({ requireFresh: true, warn: admitted && checked });
  return { membership, profile, brands, grant, memberDelayed, checked, credits };
}

export const AccountReads = createContext<ReturnType<typeof useAccountReads> | null>(null);

export function useGoalReads() {
  const reads = useContext(AccountReads);
  if (!reads) throw new Error('Missing account reads');
  return reads;
}

// Refresh stale reads on navigation without replacing the mounted account or restarting in-flight reads.
export function useNavigationRefresh(visit: string, queries: ReadonlyArray<{
  dataUpdatedAt: number; errorUpdatedAt: number;
  isFetching: boolean; isEnabled: boolean; refetch: (options: { cancelRefetch: false }) => unknown;
}>) {
  const previous = useRef(visit);
  useEffect(() => {
    if (visit === previous.current) return;
    previous.current = visit;
    for (const query of queries) {
      if (query.isEnabled && !query.isFetching && Date.now() - Math.max(query.dataUpdatedAt, query.errorUpdatedAt) >= 30_000) {
        void query.refetch({ cancelRefetch: false });
      }
    }
  }, [queries, visit]);
}
