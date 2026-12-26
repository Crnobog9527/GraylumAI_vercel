'use client';
/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
import dynamic from 'next/dynamic';
import { notFound } from 'next/navigation';
import { SignedInShell } from '@/components/opc/signed-in-shell';
import { trpc } from '@/trpc/client';
import { READ_RETRY } from '@/trpc/read-retry';

// The shell and its sample data are a file of their own, asked for only after the server said yes.
const WorkspaceData = dynamic(() => import('./workspace-data').then(module => module.WorkspaceData),
  { ssr: false, loading: () => <SignedInShell /> });

/**
 * WORKSPACE-V3 (unfinished): /app/workspace is the ordinary 404 for everyone the server does not list, and when it cannot say.
 * Until it answers, only the empty frame every signed-in page starts with is shown.
 */
export function WorkspaceGate() {
  const access = trpc.workspaceV3.access.useQuery(undefined, {
    ...READ_RETRY, refetchOnMount: 'always', refetchOnWindowFocus: 'always', refetchInterval: 60_000,
  });
  if (access.isPending || !access.isFetchedAfterMount) return <SignedInShell />;
  if (access.isError || access.data?.enabled !== true) notFound();
  return <WorkspaceData />;
}
