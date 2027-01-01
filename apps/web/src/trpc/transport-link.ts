/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
import { httpBatchLink, httpLink, splitLink, type HTTPHeaders, type TRPCLink } from '@trpc/client';
import type { AppRouter } from '@repo/api/src/root';
import { openingFetch } from './workspace-opening';
import { trpcLinkKind } from '@/trpc/link-routing';

/** What every way of sending needs: the address, the login header, the largest batch the proxy accepts (and, in tests, the fetch to use). */
export type TransportOptions = {
  url: string;
  maxItems: number;
  headers: () => HTTPHeaders | Promise<HTTPHeaders>;
  fetch?: typeof fetch;
};

/**
 * How a call reaches /api/trpc (link-routing.ts decides which way): on its own, in the batch of slow reads, or in the
 * shared batch. The two batches are separate requests, so the shared one no longer waits for the slow reads.
 * Every way uses the same options.
 */
export function transportLink(options: TransportOptions): TRPCLink<AppRouter> {
  const { url, maxItems, headers, fetch } = options;
  // An async inline module can execute after the app. Never start a second read in that case.
  if (typeof window !== 'undefined' && window.location.pathname === '/app/workspace') {
    window.__workspaceTransportReady = true;
  }
  const single = { url, headers, ...(fetch ? { fetch } : {}) };
  const batch = { ...single, maxItems };
  // Keep the exact opening shapes independent of subscription order. After hydration, batch as usual.
  const shared = !fetch && typeof window !== 'undefined' && window.__takeWorkspaceOpening
    ? { ...batch, fetch: openingFetch } : batch;
  return splitLink({
    condition: op => trpcLinkKind(op.path) === 'single',
    true: httpLink(single),
    false: splitLink({
      // Workspace preloads can take longer than the plan. Keep other pages' batching unchanged.
      condition: op => trpcLinkKind(op.path) === 'slow' || op.context.workspaceDirectory === true,
      true: shared === batch ? httpBatchLink(batch) : splitLink({
        condition: op => !!window.__takeWorkspaceOpening && op.path === 'opc.library' && op.context.workspaceDirectory === true,
        true: httpBatchLink(shared),
        false: httpBatchLink(batch),
      }),
      // An explicit plan in the head is independent of account admission. Keep both
      // request shapes stable regardless of React subscription order.
      false: shared === batch ? httpBatchLink(batch) : splitLink({
        condition: op => !!window.__takeWorkspaceOpening && op.path === 'growth.summary',
        true: httpBatchLink(shared),
        false: httpBatchLink(shared),
      }),
    }),
  });
}
