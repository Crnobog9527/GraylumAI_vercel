'use client';
/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
import type { UseQueryResult } from '@tanstack/react-query';
import type { WorkspaceSummary } from './workspace-types';
import { notFound } from 'next/navigation';
import Link from 'next/link';
import light from '@/components/design/light-tokens.module.css';
import { SignedInShell } from '@/components/opc/signed-in-shell';
import { trpc } from '@/trpc/client';
import { READ_RETRY, statusOf } from '@/trpc/read-retry';
import { SAMPLE_WORKSPACE } from './sample-data';
import { useWorkspaceHistory } from './workspace-history';
import { WorkspaceShell } from './workspace-shell';
import styles from './workspace-v3.module.css';

/** The invented brands are only shown at an address that names one of them: the flows still built on them are opened there. */
export const isSampleAddress = (search: string) => {
  const business = new URLSearchParams(search).get('business');
  return SAMPLE_WORKSPACE.brands.some(brand => brand.id === business);
};

/** WORKSPACE-V3 (unfinished): the user's own brands. A failed read says so and never falls back to the sample. */
export function WorkspaceData({ summary }: { summary?: UseQueryResult<WorkspaceSummary, unknown> }) {
  const sample = isSampleAddress(useWorkspaceHistory().search);
  if (sample) return <WorkspaceShell summary={SAMPLE_WORKSPACE} />;
  return summary ? <SummaryResult summary={summary} /> : <LiveWorkspace />;
}

// Returning from a sample mounts a new read even when the previous account is cached.
function LiveWorkspace() {
  const summary = trpc.workspaceV3.summary.useQuery(undefined, { ...READ_RETRY, refetchOnMount: 'always' });
  return <SummaryResult summary={summary} />;
}

function SummaryResult({ summary }: { summary: UseQueryResult<WorkspaceSummary, unknown> }) {
  if (summary.isPending || !summary.isFetchedAfterMount) return <SignedInShell />;
  const status = statusOf(summary.error);
  if (status === 403 || status === 401) notFound();
  if (!summary.isError && summary.data) return <WorkspaceShell summary={summary.data} />;
  return (
    <main className={`${light.light} ${styles.failed}`}>
      <p role="alert">账号数据没有读到，请再试一次。</p>
      <div>
        <button type="button" disabled={summary.isFetching} onClick={() => void summary.refetch()}>{summary.isFetching ? '正在读取…' : '重试'}</button>
        <Link prefetch={false} href="/app">回首页</Link>
      </div>
    </main>
  );
}
