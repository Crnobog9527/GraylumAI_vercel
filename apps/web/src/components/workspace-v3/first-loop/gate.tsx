/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
'use client';

import { useState } from 'react';
import dynamic from 'next/dynamic';
import { notFound } from 'next/navigation';
import { SignedInShell } from '@/components/opc/signed-in-shell';
import { trpc } from '@/trpc/client';
import { READ_RETRY, statusOf } from '@/trpc/read-retry';

const Flow = dynamic(() => import('./flow').then(m => m.Flow), { ssr: false, loading: () => <SignedInShell /> });

export function FirstLoopGate() {
  const access = trpc.firstLoop.access.useQuery(undefined, { ...READ_RETRY, gcTime: 0, refetchOnMount: 'always' });
  const [admitted, setAdmitted] = useState<string>();
  if (access.isPending || !access.isFetchedAfterMount) return <SignedInShell />;
  const actor = access.data?.actor;
  if (!actor) notFound();
  // A cached grant alone cannot admit a new mount. Keeping an editor does not retry a rate limit.
  if (access.isError) {
    const status = statusOf(access.error);
    const code = access.error.data?.code;
    const temporary = status === undefined || status === 429 || status >= 500;
    if (admitted !== actor || !temporary || code === 'UNAUTHORIZED' || code === 'FORBIDDEN') notFound();
  } else if (admitted !== actor) {
    setAdmitted(actor);
  }
  return <Flow key={actor} actor={actor} />;
}
