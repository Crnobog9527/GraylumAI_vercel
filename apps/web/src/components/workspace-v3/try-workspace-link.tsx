'use client';
/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
import Link from 'next/link';
import { ArrowRight } from 'lucide-react';
import { trpc } from '@/trpc/client';
import { WORKSPACE_PATH } from './workspace-url';

/** 个人中心's way into the unfinished new workspace. Nothing at all for an account that is not listed. */
export function TryWorkspaceLink() {
  const access = trpc.workspaceV3.access.useQuery(undefined, { retry: false, refetchOnMount: 'always', refetchOnWindowFocus: 'always' });
  if (!access.isFetchedAfterMount || access.isError || access.data?.enabled !== true) return null;
  return (
    <Link prefetch={false} href={WORKSPACE_PATH} data-try-workspace=""
      className="mb-4 inline-flex min-h-11 items-center gap-1 text-sm underline-offset-4 hover:underline"
      style={{ color: 'var(--text-secondary)' }}>
      试用新版工作区<ArrowRight size={14} aria-hidden="true" />
    </Link>
  );
}
