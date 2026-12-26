'use client';
/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
import dynamic from 'next/dynamic';
import { notFound } from 'next/navigation';
import { SignedInShell } from '@/components/opc/signed-in-shell';
import { trpc } from '@/trpc/client';
import { READ_RETRY, statusOf } from '@/trpc/read-retry';

// The shell and its sample data are a file of their own, asked for only after the server said yes.
const WorkspaceData = dynamic(() => import('./workspace-data').then(module => module.WorkspaceData),
  { ssr: false, loading: () => <SignedInShell /> });

/**
 * WORKSPACE-V3 (unfinished): /app/workspace is the ordinary 404 for everyone the server does not list, and on an unverified first visit.
 * Until it answers, only the empty frame every signed-in page starts with is shown.
 */
export function WorkspaceGate() {
  const access = trpc.workspaceV3.access.useQuery(undefined, {
    ...READ_RETRY, refetchOnMount: 'always', refetchOnWindowFocus: 'always', refetchInterval: 60_000,
  });
  if (access.isPending || !access.isFetchedAfterMount) return <SignedInShell />;
  if (access.data?.enabled !== true) notFound();
  if (access.isError) {
    const status = statusOf(access.error);
    if (status === 401 || status === 403) notFound();
    return <main className="grid justify-items-center gap-3 p-8">
      <p role="alert">暂时无法核对访问权限，请稍后重试。</p>
      <button type="button" className="min-h-11 underline" disabled={access.isFetching}
        onClick={() => void access.refetch()}>{access.isFetching ? '正在核对…' : '重试'}</button>
    </main>;
  }
  return <WorkspaceData />;
}
