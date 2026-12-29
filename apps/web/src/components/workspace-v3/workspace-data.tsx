'use client';
/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
import type { UseQueryResult } from '@tanstack/react-query';
import type { WorkspaceSummary } from './workspace-types';
import { notFound } from 'next/navigation';
import Link from 'next/link';
import light from '@/components/design/light-tokens.module.css';
import { WorkspaceLoading } from './workspace-loading';
import { statusOf } from '@/trpc/read-retry';
import { SAMPLE_WORKSPACE } from './sample-data';
import { WorkspaceShell } from './workspace-shell';
import styles from './workspace-v3.module.css';

export function WorkspaceData({ summary, sample }: { summary: UseQueryResult<WorkspaceSummary, unknown>; sample: boolean }) {
  if (sample) return <WorkspaceShell summary={SAMPLE_WORKSPACE} />;
  if (summary.isPending || !summary.isFetchedAfterMount) return <WorkspaceLoading />;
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
