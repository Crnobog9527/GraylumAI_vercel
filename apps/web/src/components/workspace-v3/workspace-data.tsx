'use client';
/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
import type { UseQueryResult } from '@tanstack/react-query';
import type { WorkspaceSummary } from './workspace-types';
import { isUnauthorizedError } from '@/lib/auth-recovery';
import { notFound } from 'next/navigation';
import { WorkspaceFailure, WorkspaceLoading } from './workspace-loading';
import { statusOf } from '@/trpc/read-retry';
import { SAMPLE_WORKSPACE } from './sample-data';
import { CoachVisit } from './goal-coach/drafts';
import { WorkspaceShell } from './workspace-shell';

export function WorkspaceData({ summary, sample }: { summary: UseQueryResult<WorkspaceSummary, unknown>; sample: boolean }) {
  if (sample) return <WorkspaceShell summary={SAMPLE_WORKSPACE} />;
  if (summary.isPending || !summary.isFetchedAfterMount || isUnauthorizedError(summary.error)) {
    return <WorkspaceLoading />;
  }
  if (statusOf(summary.error) === 403) notFound();
  if (!summary.isError && summary.data) return <CoachVisit actor={summary.data.goalCoachActor}>
    <WorkspaceShell summary={summary.data} />
  </CoachVisit>;
  return <WorkspaceFailure message="账号数据没有读到，请再试一次。"
    fetching={summary.isFetching} retry={() => void summary.refetch()} />;
}
