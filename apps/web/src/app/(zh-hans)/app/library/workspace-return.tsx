'use client';
/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
import Link from 'next/link';
import { ChevronLeft } from 'lucide-react';
import { isPreviousReview, workspaceReturn } from '@/components/workspace-v3/library-route';
import { trpc } from '@/trpc/client';
import styles from './library.module.css';

/** Only explicit workspace entries reach here. summary verifies access and ownership before we offer the way back. */
export function WorkspaceReturn({ target, previous }: { target: string; previous?: string | null }) {
  const query = trpc.workspaceV3.summary.useQuery(undefined, {
    refetchOnMount: 'always', refetchOnWindowFocus: 'always', retry: false,
  });
  const from = query.isFetchedAfterMount && !query.isError && query.data ? workspaceReturn(target, query.data.brands, previous) : null;
  const pending = !query.isFetchedAfterMount && !query.isError;
  return <header className={`${styles.header} ${styles.fromWorkspace}`}>
    {pending ? <span role="status">正在确认来处…</span> :
      <Link prefetch={!!from} replace href={from?.href ?? '/app'} onNavigate={event => {
        if (from && isPreviousReview(from.href)) {
          event.preventDefault();
          window.history.back();
        }
      }}>
        <ChevronLeft size={16} aria-hidden="true" />{from?.label ?? '返回首页'}
      </Link>}
    <h1>资料库</h1>
  </header>;
}
