/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
'use client';

import { CoachFlow } from './flow';
import { useMemo } from 'react';
import { trpc } from '@/trpc/client';
import type { CoachIO, Confirm, Identity, Target } from './model';
import { CoachStart, Interview } from './interview';

function useCoach(confirm?: Confirm): CoachIO {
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
  const io = useCoach();
  return <CoachStart actor={actor} key={actor} io={io} created={created} />;
}


export function MentorDraft({ identity, confirm, initial, stepIds, minimum }: {
  identity: Identity; confirm?: Confirm; initial: string; stepIds: string[]; minimum: number;
}) {
  const io = useCoach(confirm);
  if (stepIds.length === 3) return <CoachFlow key={JSON.stringify(identity)} id={identity} io={io}
    initial={initial} stepIds={stepIds} minimum={minimum} />;
  return <Interview key={JSON.stringify(identity)} id={identity} io={io} />;
}
