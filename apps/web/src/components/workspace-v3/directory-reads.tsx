/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
import { createContext, useCallback, useContext, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { trpc } from '@/trpc/client';
import { temporaryFailure, useDelayedRefresh, useGoalReads, useNavigationRefresh } from './account-reads';
import type { GrowthSummary } from '@repo/api/src/shared/growth';
import type { ReviewResult } from './delivery/publication-result';
import { liveReviewEnabled, reviewSources } from './delivery/plan';
import { useWorkspaceHistory } from './workspace-history';
import type { WorkspaceView } from './workspace-url';

// Use the existing slow batch so an entire directory cannot hold up the first goal.
const directoryRequest = { context: { workspaceDirectory: true } };

export function useWorkLibrary(editing: boolean, enabled: boolean) {
  const library = trpc.opc.library.useQuery({ search: '', from: null, to: null }, {
    enabled, trpc: directoryRequest, staleTime: 0, refetchOnMount: 'always', refetchOnWindowFocus: 'always', retry: false,
  });
  // Focus and direct entry can both refresh the library before the final save.
  const wasEditing = useRef(editing);
  useEffect(() => {
    if (wasEditing.current && !editing && library.isEnabled) void library.refetch();
    wasEditing.current = editing;
  }, [editing, library]);
  return library;
}
type Library = ReturnType<typeof useWorkLibrary>;
export const WorkLibrary = createContext<Library | null>(null);

// Store only which observers have completed in this account. The data itself stays in Query.
const Preloading = createContext<Set<string> | null>(null);
const Verified = createContext<ReadonlySet<string> | null>(null);
export const draftKey = (draftId: string, version: string) => JSON.stringify([draftId, version]);
export const useVerifiedRead = (id: string) => useContext(Verified)?.has(id) ?? false;

// Only the observer mounted for this account can vouch for a read. Remounting a
// directory must not retry a known missing draft before showing a later match.
export function useReportDraft(draftId: string, version: string, preload = false) {
  const id = draftKey(draftId, version);
  const preloading = useContext(Preloading);
  useLayoutEffect(() => {
    if (!preload || !preloading) return;
    preloading.add(id);
    return () => { preloading.delete(id); };
  }, [id, preload, preloading]);
  const checked = useVerifiedRead(id);
  const verified = !preload && checked;
  const knownMissing = useVerifiedRead('missing:' + id);
  const warm = verified || (!preload && knownMissing);
  const read = trpc.opc.read.useQuery({ draftId }, {
    trpc: directoryRequest, retry: false, gcTime: 0, retryOnMount: !warm, refetchOnWindowFocus: 'always',
    // A successful fetch can finish before WarmDraft commits its verified marker.
    // Share that observer's request, but keep waiting for its verification below.
    refetchOnMount: query => {
      if (warm || (!preload && preloading?.has(id) && query.state.status === 'success')) return false;
      return 'always';
    },
  });
  const delayed = useDelayedRefresh(read);
  const notFound = read.isError && read.error?.data?.code === 'NOT_FOUND';
  // Keep a confirmed missing draft mounted while rechecking it on focus. A transient
  // error must never expose the account recovery action during a retry.
  const [missingId, setMissingId] = useState('');
  useEffect(() => {
    if (!read.isPending) setMissingId(notFound ? draftId : '');
  }, [draftId, notFound, read.isPending]);
  const done = warm || (read.isFetchedAfterMount && (!read.isPending || missingId === draftId));
  const draft = read.data;
  const usable = !read.isError || delayed || (verified && temporaryFailure(read.error));
  const match = done && usable && draft?.draftId === draftId && draft.snapshot.state === 'published'
    && draft.report?.available && draft.report.id === version ? draft : undefined;
  return { read, done, match, notFound, delayed };
}

type WarmProps = { visit: string; ready: (id: string) => () => void };
function WarmDraft({ visit, ready, drafts, version, first = false, wait = false }: WarmProps & {
  drafts: { draftId: string }[]; version: string; first?: boolean; wait?: boolean;
}) {
  const [{ draftId }, ...rest] = drafts;
  const id = draftKey(draftId, version);
  const { read, done, match, notFound, delayed } = useReportDraft(draftId, version, true);
  useNavigationRefresh(visit, [read]);
  useLayoutEffect(() => {
    if (done && (!read.isError || notFound || delayed)) return ready(notFound ? 'missing:' + id : id);
  }, [done, id, ready, read.isError, notFound, delayed]);
  // The list is ordered by id, not by publication. Overlap only the first two
  // candidates. Never scan further until both have finished without a match.
  if (wait || (!first && !done) || !rest.length || match) return null;
  return <WarmDraft key={rest[0].draftId} visit={visit} ready={ready} drafts={rest} version={version} wait={!done} />;
}

const reviewKey = (ids: string[]) => 'review:' + ids.join(',');
const RememberReview = createContext<WarmProps['ready'] | null>(null);

export function useReviewResults(businessId: string, publicationIds: string[], pinned = false): {
  query: ReturnType<typeof trpc.growth.reviewResults.useQuery<ReviewResult[] | null>>; warm: boolean;
} {
  const id = reviewKey(publicationIds);
  const ready = useContext(RememberReview);
  const warm = useVerifiedRead(id) && !pinned;
  const query = trpc.growth.reviewResults.useQuery({ businessId, publicationIds, advice: true }, {
    enabled: !!publicationIds.length, retry: false, staleTime: 30_000, refetchOnMount: warm ? true : 'always',
    refetchOnWindowFocus: false, refetchOnReconnect: false,
  });
  // A successful dialog read can also satisfy the exact list it closes onto.
  // Keep this marker until the account unmounts, even across platform changes.
  useLayoutEffect(() => {
    if (query.isFetchedAfterMount && !query.isError) ready?.(id);
  }, [query.isFetchedAfterMount, query.isError, id, ready]);
  return { query, warm: warm && query.data !== undefined };
}

function WarmReview({ businessId, publicationIds, visit }: { businessId: string; publicationIds: string[]; visit: string }) {
  const { query } = useReviewResults(businessId, publicationIds);
  useNavigationRefresh(visit, [query]);
  return null;
}

function WarmCatalog({ visit, ready }: WarmProps) {
  const query = trpc.opc.catalog.useQuery(undefined, { refetchOnMount: 'always', refetchOnWindowFocus: 'always', retry: false });
  useNavigationRefresh(visit, [query]);
  useLayoutEffect(() => {
    if (query.isFetchedAfterMount && !query.isError) return ready('catalog');
  }, [query.isFetchedAfterMount, query.isError, ready]);
  return null;
}

export function DirectoryReads({ facts, businessId, view, speculative, visit, children }: {
  facts?: GrowthSummary; businessId: string; view?: WorkspaceView; speculative: boolean; visit: string; children: ReactNode;
}) {
  const { search } = useWorkspaceHistory();
  const { brands, membership } = useGoalReads();
  const paid = ['pro', 'gold'].includes(membership.data?.level ?? '');
  // On an explicit return the account's last directory can identify the draft
  // while its refresh is in flight. Only the fresh brand and version can display it.
  const brand = !speculative && !brands.isError && !membership.isError
    ? brands.data?.find(b => b.businessId === businessId && !b.isArchived) : undefined;
  const version = brand?.currentSourceVersionId;
  const [preloading] = useState(() => new Set<string>());
  const [verified, setVerified] = useState<ReadonlySet<string>>(new Set());
  const ready = useCallback((id: string) => {
    setVerified(ids => ids.has(id) ? ids : new Set([...ids, id]));
    return () => setVerified(ids => {
      const next = new Set(ids);
      next.delete(id);
      return next;
    });
  }, []);
  // Leave an open review's pinned publication list and retry command alone.
  const ids = view && facts && liveReviewEnabled(facts) && !(view.tab === 'review' && new URLSearchParams(search).has('slot'))
    ? reviewSources(facts, view.platform).filter(x => !x.pub.simulated).map(x => x.pub.id) : [];
  return <Preloading.Provider value={preloading}><Verified.Provider value={verified}><RememberReview.Provider value={ready}>
    {view && brand && !version && !brand.drafts.length && facts && !facts.stage && <WarmCatalog visit={visit} ready={ready} />}
    {brand && (version ? paid : view && facts && !facts.stage) && brand.drafts.length > 0 &&
      <WarmDraft first key={draftKey(brand.drafts[0].draftId, version ?? '')}
        drafts={version ? brand.drafts : brand.drafts.slice(0, 1)} version={version ?? ''} visit={visit} ready={ready} />}
    {!!ids.length && <WarmReview key={reviewKey(ids)} businessId={businessId} publicationIds={ids} visit={visit} />}
    {children}
  </RememberReview.Provider></Verified.Provider></Preloading.Provider>;
}
