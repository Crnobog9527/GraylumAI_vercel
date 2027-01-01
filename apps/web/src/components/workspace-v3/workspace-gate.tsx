'use client';
/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
import type { WorkspaceData } from './workspace-data';
import { isUnauthorizedError } from '@/lib/auth-recovery';
import { notFound } from 'next/navigation';
import { useEffect, useState, type ComponentProps } from 'react';
import { WorkspaceFailure, WorkspaceLoading } from './workspace-loading';
import { AccountReads, useAccountReads } from './account-reads';
import { PlanReads } from './plan-reads';
import { SAMPLE_WORKSPACE } from './sample-data';
import { viewFromSearch, type WorkspaceView } from './workspace-url';
import { lastDefaultBusiness, rememberDefaultBusiness } from '@/lib/workspace-business';
import { trpc } from '@/trpc/client';
import { READ_RETRY, statusOf } from '@/trpc/read-retry';
import { GoalTargetProvider } from './position-start/goal-target';
import { useWorkspaceHistory } from './workspace-history';

/**
 * WORKSPACE-V3 (unfinished): /app/workspace is the ordinary 404 for everyone the server does not list.
 * Until it answers, only the empty frame every signed-in page starts with is shown.
 */
export function WorkspaceGate() {
  return <GoalTargetProvider><Gate /></GoalTargetProvider>;
}

function Gate() {
  const access = trpc.workspaceV3.access.useQuery(undefined, {
    ...READ_RETRY, refetchOnMount: 'always', refetchOnWindowFocus: 'always', refetchInterval: 60_000,
  });
  // A 401 starts recovery in Provider. Keep the reads mounted for its refetch, without admitting the account.
  if (access.isPending || !access.isFetchedAfterMount || isUnauthorizedError(access.error)) {
    return <WorkspaceRead admitted={false} />;
  }
  if (access.isError) {
    const status = statusOf(access.error);
    if (status === 403 || status === 404) notFound();
    return <main className="grid justify-items-center gap-3 p-8">
      <p role="alert">暂时无法核对访问权限，请稍后重试。</p>
      <button type="button" className="min-h-11 underline" disabled={access.isFetching}
        onClick={() => void access.refetch()}>{access.isFetching ? '正在核对…' : '重试'}</button>
    </main>;
  }
  if (access.data?.enabled !== true) notFound();
  return <WorkspaceRead admitted />;
}

// Summary enforces the same allowlist on the server. Start both reads on mount, but keep
// the shell behind the fresh grant. Losing the grant also unmounts this summary observer.
function WorkspaceRead({ admitted }: { admitted: boolean }) {
  const { search } = useWorkspaceHistory();
  const requested = new URLSearchParams(search).get('business');
  const sample = SAMPLE_WORKSPACE.brands.some(b => b.id === requested);
  return <Visit key={String(sample)} admitted={admitted} sample={sample} search={search} requested={requested} />;
}

function Visit({ admitted, sample, search, requested }: {
  admitted: boolean; sample: boolean; search: string; requested: string | null;
}) {
  const summary = trpc.workspaceV3.summary.useQuery(undefined, {
    ...READ_RETRY, refetchOnMount: 'always', enabled: !sample,
  });
  const current = sample ? SAMPLE_WORKSPACE : summary.isFetchedAfterMount && !summary.isError ? summary.data : undefined;
  const view = current && viewFromSearch(search, current.brands);
  // An explicit id is only a hint for the server-checked read. Never select a brand from stale data.
  const hint = requested && /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(requested) ? requested : undefined;
  const businessId = current ? view?.brand.id : hint;
  // A speculative plan must not key the account. A miss would remount and repeat every account read.
  // Subscribe to the normal opening batch first, then start the independent read without waiting for any response.
  const [saved, setSaved] = useState<string>();
  // Keep the speculative plan subscribed until recovery can replace its in-flight read too.
  const opening = requested === null && (summary.isPending || !summary.isFetchedAfterMount || isUnauthorizedError(summary.error));
  useEffect(() => {
    setSaved(opening ? lastDefaultBusiness() : undefined);
  }, [opening]);
  const early = opening ? saved : undefined;
  // Resolving the first default brand keeps the observers already in flight. A switch must start fresh.
  const [account, setAccount] = useState({ id: businessId, visit: 0 });
  if (account.id !== businessId) {
    setAccount({ id: businessId, visit: account.visit + (account.id ? 1 : 0) });
  }
  return <Account key={account.visit} admitted={admitted} current={!!current} summary={summary} sample={sample}
    businessId={current?.source === 'sample' ? undefined : businessId} early={early} view={view ?? undefined} />;
}

function Account({ admitted, current, sample, summary, businessId, early, view }: ComponentProps<typeof WorkspaceData> & {
  admitted: boolean; current: boolean; businessId?: string; early?: string; view?: WorkspaceView;
}) {
  // Fetch the module alongside admission. Mount it directly once loaded so
  // Suspense cannot delay the shell while the first report finishes warming.
  const [workspace, setWorkspace] = useState<typeof import('./workspace-data') | null>();
  useEffect(() => {
    void import('./workspace-data').then(setWorkspace, () => setWorkspace(null));
  }, []);
  const reads = useAccountReads(admitted && current);
  const { membership, checked, profile } = reads;
  const owner = profile.isFetchedAfterMount && !profile.isError ? profile.data?.id : undefined;
  const first = summary.data?.brands[0]?.id;
  useEffect(() => {
    if (owner && admitted && checked && current && !sample && summary.data?.source === 'live') {
      rememberDefaultBusiness(owner, first);
    }
  }, [owner, admitted, checked, current, sample, summary.data?.source, first]);
  if (admitted && membership.isError) {
    if (isUnauthorizedError(membership.error)) return <WorkspaceLoading />;
    const denied = statusOf(membership.error) === 403 || membership.error?.data?.code === 'FORBIDDEN';
    return <WorkspaceFailure message={denied ? '当前账号没有访问权限。' : '暂时无法核对会员资格。'}
      fetching={membership.isFetching} retry={() => void membership.refetch()} />;
  }
  const ready = admitted && checked;
  if (ready && workspace === null) {
    return <WorkspaceFailure message="工作区未能加载，请再试一次。" retry={() => window.location.reload()} />;
  }
  const content = ready && workspace ? <workspace.WorkspaceData summary={summary} sample={sample} /> : <WorkspaceLoading />;
  const planId = businessId ?? early;
  return <AccountReads.Provider value={reads}>
    {planId ? <PlanReads key={planId} businessId={planId} speculative={!!early} view={view} admitted={ready && current}>
      {content}
    </PlanReads> : content}
  </AccountReads.Provider>;
}
