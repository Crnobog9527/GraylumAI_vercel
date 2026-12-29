/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
import { createContext, useContext, useEffect, useRef } from 'react';
import { trpc } from '@/trpc/client';

const fresh = { refetchOnMount: 'always', refetchOnWindowFocus: 'always', retry: false } as const;

// Mount alongside the plan, before its loading boundary. The observers belong to
// this visit only. A previous visit's cached result is not proof of access.
export function useAccountReads() {
  const membership = trpc.user.getEntitlements.useQuery(undefined, { ...fresh, refetchInterval: 60_000 });
  const profile = trpc.user.getUserProfile.useQuery(undefined, fresh);
  const brands = trpc.opc.businesses.useQuery(undefined, fresh);
  const grant = trpc.firstLoop.access.useQuery(undefined, { ...fresh, gcTime: 0, staleTime: 0 });
  return { membership, profile, brands, grant };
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
