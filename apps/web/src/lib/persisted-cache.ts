/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
import { dehydrate, hydrate, type DehydratedState, type Query, type QueryClient } from '@tanstack/react-query';
import { statusOf } from '@/trpc/read-retry';
import { cacheBuild } from '@/lib/site-config';

/*
 * UI-FINISH: what the logged-in pages read most (the conversation list, the open conversation, the profile and balance) is kept in this
 * browser's localStorage, per user, and shown at once after a reload while the same reads run again behind it and replace it. localStorage
 * is read synchronously, so the saved data is in place before the first paint; an asynchronous store could not do that.
 *
 * It is a convenience, never a source of truth, so every failure (full storage, unreadable data, another user's data, an older build)
 * means "nothing saved": no error, no page effect. Payment, checkout, admin and secret-bearing reads are not on the list below and are never
 * written. It is cleared when the user signs out (trpc/provider.tsx), and refused whenever its user is not the signed-in one.
 */
export const CACHE_KEY = 'graylum:cache:v1';
/** The last read of each recent conversation's messages (lib/persisted-chat.ts); cleared together with the reads above. */
export const CHAT_KEY = 'graylum:chat:v1';
export const CACHE_MAX_AGE_MS = 24 * 3600_000;
/** The saved reads, by procedure path. Nothing outside this list is ever written. */
export const PERSISTED_PATHS: ReadonlySet<string> = new Set([
  'opc.conversations', 'opc.list', 'opc.library', 'opc.home', 'opc.catalog', 'opc.businesses', 'opc.sessionResults',
  'runtime.view', 'runtime.choices', 'user.getUserProfile', 'user.getEntitlements', 'credits.getBalance', 'publishMonitor.features',
  // The data review page (Owner 2026-12-10: show the last read at once, then refresh). Only the user's own connections, post data
  // and weekly trend; no token or secret is in them. A refused re-read (membership ended, switch off) still wins over the copy.
  'publishMonitor.connections', 'publishMonitor.data', 'publishMonitor.trend', 'growth.summary',
]);
/** The reads that are per conversation: only the most recent ones are kept. */
const PER_CONVERSATION = new Set(['runtime.view', 'opc.sessionResults']);
export const MAX_CONVERSATIONS = 20;
export const MAX_BYTES = 1_500_000;

/**
 * Reads put back from storage and not read again yet. They are marked invalid so the first mount reads them again whatever staleTime
 * says (the copy is shown meanwhile), and they are still saved: invalid here means "not confirmed yet", not "gone". An invalidation that
 * comes later (a deleted conversation or result; the provider wraps invalidateQueries) takes the hash out (forgetPending), and the read is no longer saved.
 */
// Only a snapshot restored for this login may stand in for the first delivery read.
const restoredPlans = new WeakMap<object, string>();
export const restoredPlanOwner = (data: object) => restoredPlans.get(data);
const restoredPending = new Set<string>();
export const forgetPending = (hash: string) => { restoredPending.delete(hash); };
const worthSaving = (query: { queryHash: string; state: { isInvalidated: boolean } }) => !query.state.isInvalidated || restoredPending.has(query.queryHash);

type Saved = { v: 1; build: string; userId: string; savedAt: number; queries: DehydratedState['queries'] };
export type Options = { storage?: Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>; now?: number; build?: string };

export const buildOf = cacheBuild;
export const storageOf = (options?: Options) => { try { return options?.storage ?? globalThis.localStorage ?? null; } catch { return null; } };

/** `opc.conversations` for a tRPC key `[['opc','conversations'], {...}]`; null for anything else. */
export function queryPath(key: readonly unknown[]): string | null {
  const path = key[0];
  return Array.isArray(path) && path.length > 0 && path.every(part => typeof part === 'string') ? path.join('.') : null;
}

export function clearPersistedCache(options?: Options) {
  for (const key of [CACHE_KEY, CHAT_KEY]) {
    try { storageOf(options)?.removeItem(key); } catch { /* nothing saved either way */ }
  }
}

type Queries = DehydratedState['queries'];

/** The listed reads, the per-conversation ones limited to the newest, nothing older than a day. */
export function limitQueries(queries: Queries, now: number): Queries {
  const live = queries.filter(query => PERSISTED_PATHS.has(queryPath(query.queryKey) ?? '') && now - query.state.dataUpdatedAt <= CACHE_MAX_AGE_MS);
  const newest = new Map<string, number[]>();
  for (const query of live) {
    const path = queryPath(query.queryKey) ?? '';
    if (PER_CONVERSATION.has(path)) newest.set(path, [...(newest.get(path) ?? []), query.state.dataUpdatedAt].sort((a, b) => b - a));
  }
  return live.filter(query => {
    const times = newest.get(queryPath(query.queryKey) ?? '');
    return !times || query.state.dataUpdatedAt >= (times[MAX_CONVERSATIONS - 1] ?? 0);
  });
}

/**
 * What is in the client now: the listed reads that succeeded and are still valid. A read marked invalid (a deleted conversation or result
 * invalidates the reads that showed it) is not saved, even when nothing has read it again yet.
 */
export function selectQueries(client: QueryClient, now: number = Date.now()): Queries {
  return limitQueries(dehydrate(client, { shouldDehydrateQuery: query => query.state.status === 'success' && worthSaving(query) }).queries, now);
}

function savedQueries(storage: NonNullable<ReturnType<typeof storageOf>>, userId: string, now: number, build: string): Queries {
  try {
    const saved = JSON.parse(storage.getItem(CACHE_KEY) ?? 'null') as Partial<Saved> | null;
    return saved?.v === 1 && saved.build === build && saved.userId === userId && Array.isArray(saved.queries) ? limitQueries(saved.queries, now) : [];
  } catch { return []; }
}

export function persistQueryCache(client: QueryClient, userId: string | null, options?: Options) {
  const storage = storageOf(options);
  if (!storage) return;
  try {
    if (!userId) { clearPersistedCache(options); return; }
    // What is in memory replaces what was saved for the same read; the rest of what was saved stays (the page may not have asked for it).
    const now = options?.now ?? Date.now(), build = options?.build ?? buildOf();
    const merged = new Map(savedQueries(storage, userId, now, build).map(query => [query.queryHash, query]));
    // What was saved for a read that is invalid now goes too, not only what would be written.
    for (const query of client.getQueryCache().getAll()) if (!worthSaving(query)) merged.delete(query.queryHash);
    for (const query of selectQueries(client, now)) merged.set(query.queryHash, query);
    let queries = limitQueries([...merged.values()], now);
    const write = () => JSON.stringify({ v: 1, build, userId, savedAt: now, queries } satisfies Saved);
    let text = write();
    // Over the cap: drop the least recently updated conversation and plan reads first, then give up.
    while (text.length > MAX_BYTES) {
      const oldest = queries.filter(query => queryPath(query.queryKey) === 'growth.summary' || PER_CONVERSATION.has(queryPath(query.queryKey) ?? ''))
        .sort((a, b) => a.state.dataUpdatedAt - b.state.dataUpdatedAt)[0];
      if (!oldest) { clearPersistedCache(options); return; }
      queries = queries.filter(query => query !== oldest);
      text = write();
    }
    storage.setItem(CACHE_KEY, text);
  } catch {
    clearPersistedCache(options); // full or refused: nothing saved
  }
}

/** Puts the saved reads of `userId` into the client. False (and the saved data dropped) when there is nothing usable for this user. */
export function restoreQueryCache(client: QueryClient, userId: string | null, options?: Options): boolean {
  const storage = storageOf(options);
  if (!storage) return false;
  try {
    // The saved conversations belong to one user too: another user's (or nobody's) are dropped here, whatever the reads below find.
    const chat = storage.getItem(CHAT_KEY);
    if (chat && (userId === null || (JSON.parse(chat) as { userId?: unknown }).userId !== userId)) storage.removeItem(CHAT_KEY);
    const raw = storage.getItem(CACHE_KEY);
    if (!raw) return false;
    const saved = JSON.parse(raw) as Partial<Saved>;
    const usable = userId !== null && saved.v === 1 && saved.build === (options?.build ?? buildOf()) && saved.userId === userId
      && typeof saved.savedAt === 'number' && (options?.now ?? Date.now()) - saved.savedAt <= CACHE_MAX_AGE_MS && Array.isArray(saved.queries);
    if (!usable) { clearPersistedCache(options); return false; }
    const queries = limitQueries(saved.queries as Queries, options?.now ?? Date.now());
    // Mark only the saved snapshots stale. The provider treats invalidateQueries as
    // a real change (e.g. deletion) and discards inactive directories on that call.
    for (const query of queries) {
      query.state.isInvalidated = true;
      const data = query.state.data;
      if (queryPath(query.queryKey) === 'growth.summary' && data && typeof data === 'object') {
        restoredPlans.set(data, userId);
      }
    }
    hydrate(client, { mutations: [], queries });
    for (const query of queries) restoredPending.add(query.queryHash);
    return queries.length > 0;
  } catch {
    clearPersistedCache(options);
    return false;
  }
}

const directoryReads = new Set([
  'growth.summary', 'opc.library', 'opc.businesses', 'publishMonitor.data', 'publishMonitor.connections', 'publishMonitor.trend',
]);

// A deletion while away must not paint the old directory on the next mount.
// Active readers keep their normal invalidation/refetch behavior.
export function forgetInvalidatedRead<TError>(query: Query<unknown, TError>) {
  forgetPending(query.queryHash);
  if (query.state.data && typeof query.state.data === 'object') restoredPlans.delete(query.state.data);
  if (!query.getObserversCount() && directoryReads.has(queryPath(query.queryKey) ?? '')) {
    void query.cancel({ silent: true });
    query.setState({ data: undefined, dataUpdatedAt: 0, status: 'pending', fetchStatus: 'idle', isInvalidated: true });
  }
}

// Query errors normally retain the last successful data. An explicit refusal must
// also evict the previously persisted copy, even on the first read after hydration.
export function forgetRefusedRead<TError>(query: Query<unknown, TError>, error: unknown) {
  const path = queryPath(query.queryKey);
  if (!path || !directoryReads.has(path)) return;
  const code = (error as { data?: { code?: string } } | null)?.data?.code;
  if (![401, 403, 404].includes(statusOf(error) ?? 0) && !['UNAUTHORIZED', 'FORBIDDEN', 'NOT_FOUND'].includes(code ?? '')) return;
  forgetPending(query.queryHash);
  query.setState({ data: undefined, dataUpdatedAt: 0, isInvalidated: true });
}
