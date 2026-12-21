'use client';
/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
import { trpc } from '@/trpc/client';
import { READ_RETRY } from '@/trpc/read-retry';

/** Whether 发布排期 and 数据复盘 are open to this user (PUBLISH-MONITOR PR-7's admin switch): the top bar shows them only then. */
export function useDataReviewOn() {
  return trpc.publishMonitor.features.useQuery(undefined, { staleTime: 300_000, ...READ_RETRY }).data?.ownData === true;
}
