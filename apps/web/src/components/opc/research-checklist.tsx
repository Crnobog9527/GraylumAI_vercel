/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
"use client";
import { useMemo } from "react";
import { trpc } from "@/trpc/client";
import { toSessionCards, type StoredCard } from "../research/research-session-model";
import { CaptureChecklist, type CaptureChecklistProps } from "./capture-checklist";
import { channelText, indexChannels } from "./checklist-channels";

// The signed-in positioning page supplies its session. Keep the shared landing demo completely offline.
export function ResearchChecklist({ sessionId, ...props }: CaptureChecklistProps & { sessionId?: string }) {
  if (!sessionId || props.manual || !props.editable) return <CaptureChecklist {...props}/>;
  return <SessionChecklist key={sessionId} {...props} sessionId={sessionId}/>;
}

function SessionChecklist({ sessionId, ...props }: CaptureChecklistProps & { sessionId: string }) {
  const cards = trpc.research.cards.useQuery({ sessionId }, { staleTime: 30_000 });
  const renderAccount = useMemo(() => {
    const channels = indexChannels(toSessionCards((cards.data?.items ?? []) as StoredCard[]));
    return (value: string) => channelText(value, channels);
  }, [cards.data]);
  return <CaptureChecklist {...props} renderAccount={renderAccount}/>;
}
