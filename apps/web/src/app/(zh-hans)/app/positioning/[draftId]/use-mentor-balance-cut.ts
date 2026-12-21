/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
"use client";
import { useRef, useState } from "react";
import type { AgentTurnEvent } from "@repo/api/src/shared/agentTurn";
import type { ChatNotice } from "@/components/chat/ChatInlineNotice";
import { useBalanceCut } from "@/hooks/use-balance-cut";
import { unsavedBalanceText } from "@/lib/balance-cut";
import { endedTurnNotice, TurnEnded } from "./failed-turn";
import { TurnRefused, turnExecutionId } from "./mentor-turn-path";
import type { useMentorTurnPath } from "./use-mentor-turn-path";

type Open = () => Promise<AsyncIterable<AgentTurnEvent>>;
type Deps = {
  turnPath: ReturnType<typeof useMentorTurnPath>;
  /** The page's one runner of a user action: busy state, its error notice, the reads after it. */
  run: (action: () => Promise<unknown>) => Promise<unknown>;
  streamTurn: (open: Open, executionId?: string, onAdmitted?: (id: string) => void) => Promise<unknown>;
  history: ReturnType<typeof useMentorTurnPath>["history"];
  live: { clear: () => void };
  draft: { sessionId?: string | null; moduleId?: string | null; snapshot?: { state?: string } } | undefined;
};

/** BILL-ACTUAL: the mentor reply cut where the balance ran out, and "充值后继续" under it (a new turn of the same step). */
export function useMentorBalanceCut({ turnPath, run, streamTurn, history, live, draft }: Deps) {
  const balance = useBalanceCut(turnPath.view);
  const [continuing, setContinuing] = useState(false);
  const inFlight = useRef(false);

  async function goOn(cut: number, stepId: string) {
    const { sessionId, moduleId } = draft ?? {};
    if (inFlight.current || !sessionId || !moduleId) return;
    inFlight.current = true;
    setContinuing(true);
    try {
      await run(async () => {
        let executionId: string | undefined, refusal: TurnRefused | null = null;
        try {
          await streamTurn(turnPath.continueCut(cut, { sessionId, moduleId, stepId }), undefined, id => { executionId = id; });
        } catch (cause) {
          if (!(cause instanceof TurnRefused)) throw cause;
          refusal = cause;
          balance.refused(cause.code, cut);
        }
        const read = await history.refetch();
        live.clear();
        if (!refusal) return;
        // A turn that opened is judged by what was saved; one refused before it opened saved nothing.
        const said = executionId
          ? endedTurnNotice(read.data, { executionId, requestId: "" }, refusal.code, () => false)
          : unsavedBalanceText(refusal.code) ?? refusal.message;
        if (said) throw new TurnEnded(said);
      });
    } finally {
      inFlight.current = false;
      setContinuing(false);
    }
  }

  return {
    /** The notice under `execution`'s reply: only the cut one, and not while its continuation is being written. */
    under(execution: { executionId: string }, turn: { stepId: string } | undefined, locked: boolean): ChatNotice | null {
      if (continuing || !turn || balance.turnId === null || execution.executionId !== turnExecutionId(balance.turnId)) return null;
      return balance.notice(locked || draft?.snapshot?.state !== "draft", cut => void goOn(cut, turn.stepId));
    },
  };
}
