/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
'use client';

import { useMemo } from 'react';
import { trpc } from '@/trpc/client';
import type { CoachIO, Confirm, Identity, Target } from './model';
import { CoachStart, Interview } from './interview';

function useCoach(confirm: Confirm): CoachIO {
  const { client } = trpc.useUtils();
  return useMemo(() => ({
    access: target => client.firstLoop.coachAccess.query(target),
    read: draftId => client.opc.read.query({ draftId }),
    start: input => client.opc.start.mutate(input),
    save: input => client.opc.information.mutate(input),
    resolve: input => client.opc.captureResolve.mutate(input),
    confirm, request: (...args) => fetch(...args),
  }), [client, confirm]);
}

export function MentorStart({ actor, created }: { actor: string; created: (target: Target) => Promise<void> }) {
  const io = useCoach(unavailable);
  return <CoachStart actor={actor} key={actor} io={io} created={created} />;
}
const unavailable = async () => ({ ok: false });

export function MentorDraft({ identity, confirm }: { identity: Identity; confirm: Confirm }) {
  const io = useCoach(confirm);
  return <Interview key={JSON.stringify(identity)} id={identity} io={io} />;
}
