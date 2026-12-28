/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
import { createContext, useContext } from 'react';
import { trpc } from '@/trpc/client';

const fresh = { refetchOnMount: 'always', refetchOnWindowFocus: 'always', retry: false } as const;

// Mount alongside the plan, before its loading boundary. The observers belong to
// this visit only. A previous visit's cached result is not proof of access.
export function useAccountReads(goals: boolean, report = goals) {
  const membership = trpc.user.getEntitlements.useQuery(undefined, fresh);
  const profile = trpc.user.getUserProfile.useQuery(undefined, { ...fresh, enabled: goals });
  const brands = trpc.opc.businesses.useQuery(undefined, { ...fresh, enabled: goals });
  const grant = trpc.firstLoop.access.useQuery(undefined, { ...fresh, enabled: report, gcTime: 0, staleTime: 0 });
  return { membership, profile, brands, grant };
}

export const AccountReads = createContext<ReturnType<typeof useAccountReads> | null>(null);

export function useGoalReads() {
  const reads = useContext(AccountReads);
  if (!reads) throw new Error('Missing account reads');
  return reads;
}
