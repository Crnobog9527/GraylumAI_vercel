/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
'use client';

import dynamic from 'next/dynamic';
import { notFound } from 'next/navigation';
import { SignedInShell } from '@/components/opc/signed-in-shell';
import { trpc } from '@/trpc/client';
import { READ_RETRY } from '@/trpc/read-retry';

const Flow = dynamic(() => import('./flow').then(m => m.Flow), { ssr: false, loading: () => <SignedInShell /> });

export function FirstLoopGate() {
  const access = trpc.firstLoop.access.useQuery(undefined, { ...READ_RETRY, gcTime: 0, refetchOnMount: 'always' });
  if (access.isPending || !access.isFetchedAfterMount) return <SignedInShell />;
  if (access.isError || !access.data?.actor) notFound();
  return <Flow key={access.data.actor} actor={access.data.actor} />;
}
