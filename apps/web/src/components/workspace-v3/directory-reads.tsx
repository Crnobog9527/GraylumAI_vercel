/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
import { createContext, useCallback, useContext, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { trpc } from '@/trpc/client';
import { useGoalReads, useNavigationRefresh } from './account-reads';
import type { GrowthSummary } from '@repo/api/src/shared/growth';
import { liveReviewEnabled, reviewSources } from './delivery/plan';
import { useWorkspaceHistory } from './workspace-history';
import type { WorkspaceView } from './workspace-url';

export function useWorkLibrary(enabled: boolean, editing: boolean) {
  const library = trpc.opc.library.useQuery({ search: '', from: null, to: null }, {
    enabled, staleTime: 0, refetchOnMount: 'always', refetchOnWindowFocus: 'always', retry: false,
  });
  // A canvas change can update the title without changing the plan. Refresh on leaving
  // the editor unless a save already refreshed the library while it was open.
  const opened = useRef<number | null>(null);
  useEffect(() => {
    if (editing && library.dataUpdatedAt) opened.current ??= library.dataUpdatedAt;
    else {
      if (enabled && opened.current !== null && opened.current === library.dataUpdatedAt) {
        void library.refetch({ cancelRefetch: false });
      }
      opened.current = null;
    }
  }, [editing, enabled, library]);
  return library;
}
type Library = ReturnType<typeof useWorkLibrary>;
export const WorkLibrary = createContext<Library | null>(null);

// Store only which observers have completed in this account. The data itself stays in Query.
const Verified = createContext<ReadonlySet<string> | null>(null);
export const useVerifiedRead = (id: string) => useContext(Verified)?.has(id) ?? false;

// Only the observer mounted for this account can vouch for a read. Remounting a
// directory must not retry a known missing draft before showing a later match.
export function useReportDraft(draftId: string, version: string, verified: boolean) {
  const read = trpc.opc.read.useQuery({ draftId }, {
    retry: false, gcTime: 0, refetchOnMount: !verified && 'always', retryOnMount: !verified, refetchOnWindowFocus: 'always',
  });
  const notFound = read.isError && read.error?.data?.code === 'NOT_FOUND';
  // Keep a confirmed missing draft mounted while rechecking it on focus. A transient
  // error must never expose the account recovery action during a retry.
  const [missingId, setMissingId] = useState('');
  useEffect(() => {
    if (!read.isPending) setMissingId(notFound ? draftId : '');
  }, [draftId, notFound, read.isPending]);
  const done = (verified || read.isFetchedAfterMount) && (!read.isPending || missingId === draftId);
  const draft = read.data;
  const match = done && !read.isError && draft?.draftId === draftId && draft.snapshot.state === 'published'
    && draft.report?.available && draft.report.id === version ? draft : undefined;
  return { read, done, match, notFound };
}

type WarmProps = { visit: string; ready: (id: string) => () => void };
function WarmDraft({ visit, ready, drafts, version }: WarmProps & {
  drafts: { draftId: string }[]; version: string;
}) {
  const [{ draftId }, ...rest] = drafts;
  const { read, done, match } = useReportDraft(draftId, version, false);
  useNavigationRefresh(visit, [read]);
  useLayoutEffect(() => {
    if (done) return ready(draftId);
  }, [done, draftId, ready]);
  if (!done || !rest.length || match) return null;
  return <WarmDraft key={rest[0].draftId} visit={visit} ready={ready} drafts={rest} version={version} />;
}

export const reviewKey = (ids: string[]) => 'review:' + ids.join(',');

function WarmReview({ businessId, publicationIds, visit, ready }: WarmProps & { businessId: string; publicationIds: string[] }) {
  const query = trpc.growth.reviewResults.useQuery({ businessId, publicationIds }, {
    retry: false, refetchOnMount: 'always', refetchOnWindowFocus: false, refetchOnReconnect: false,
  });
  useNavigationRefresh(visit, [query]);
  const id = reviewKey(publicationIds);
  useLayoutEffect(() => {
    if (query.isFetchedAfterMount && !query.isError) return ready(id);
  }, [query.isFetchedAfterMount, query.isError, id, ready]);
  return null;
}

export function DirectoryReads({ facts, view, visit, children }: {
  facts: GrowthSummary; view: WorkspaceView; visit: string; children: ReactNode;
}) {
  const { search } = useWorkspaceHistory();
  const { businessId } = facts;
  const { brands, membership } = useGoalReads();
  const paid = !membership.isError && ['pro', 'gold'].includes(membership.data?.level ?? '');
  const brand = paid && brands.isFetchedAfterMount && !brands.isError
    ? brands.data?.find(b => b.businessId === businessId && !b.isArchived) : undefined;
  const version = brand?.currentSourceVersionId;
  const [verified, setVerified] = useState<ReadonlySet<string>>(new Set());
  const ready = useCallback((id: string) => {
    setVerified(ids => new Set([...ids, id]));
    return () => setVerified(ids => {
      const next = new Set(ids);
      next.delete(id);
      return next;
    });
  }, []);
  // Leave an open review's pinned publication list and retry command alone.
  const ids = liveReviewEnabled(facts) && !membership.isError && !(view.tab === 'review' && new URLSearchParams(search).has('slot'))
    ? reviewSources(facts, view.platform).filter(x => !x.pub.simulated).map(x => x.pub.id) : [];
  return <Verified.Provider value={verified}>
    {version && brand.drafts.length > 0 &&
      <WarmDraft key={brand.drafts[0].draftId} drafts={brand.drafts} version={version} visit={visit} ready={ready} />}
    {!!ids.length && <WarmReview key={reviewKey(ids)} businessId={businessId} publicationIds={ids} visit={visit} ready={ready} />}
    {children}
  </Verified.Provider>;
}
