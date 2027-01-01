/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
"use client";

import { Fragment, type ReactNode, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { isUnauthorizedError } from "@/lib/auth-recovery";
import { trpc } from "@/trpc/client";
import { BenchmarkTable } from "./benchmark-table";
import { CandidateCardView } from "./candidate-card";
import { KeywordCardView } from "./keyword-card";
import { shortfallChoiceInput, ShortfallCardView, type ShortfallCard, type ShortfallChoice } from "./shortfall-card";
import type { ResearchCall } from "./research-model";
import {
  AUTO_CONTINUE_INPUT, AUTO_CONTINUE_LIMIT, autoContinueDecision, continuationAfterResult, continuationToSend, isResearchEvent,
  REPORT_MIN_QUALIFIED, researchConfirmedInput, researchRefreshInput, roundCounts, storedUnfinishedRound, toBenchmarkRows,
  toSessionCards, withResearchCall,
  type CallsByExecution, type ResearchContinuation, type StoredBenchmark, type StoredCard,
} from "./research-session-model";
import type { CandidateSubmission, CardConfirmation, KeywordSubmission } from "./selection-card-model";
import styles from "./research.module.css";

const NO_CALLS: readonly ResearchCall[] = [];
/** How long the refresh buttons stay locked after a refresh message when the page never starts a turn for it. */
export const REFRESH_LOCK_MS = 8000;

/**
 * The research calls of this page's mentor turns, from the stream. `observe` takes every Agent turn event and
 * keeps the research ones; a selection card makes the session's stored cards be read again, so the card shown is
 * always the host's copy.
 */
export function useResearchCalls(sessionId: string | null | undefined) {
  const utils = trpc.useUtils();
  const [calls, setCalls] = useState<CallsByExecution>(() => new Map());
  const [continuation, setContinuation] = useState<ResearchContinuation | null>(null);
  // The host's signal waits here until its own turn ends; only a normally completed turn arms it (a stop disarms it).
  const pending = useRef<ResearchContinuation | null>(null);
  // What was sent on the user's behalf lives here, with the page, not in the panel: switching steps remounts the panel,
  // and a remounted panel must never send an old signal again or start a round's count over.
  const sentFor = useRef(new Set<string>());
  const sentPerRound = useRef(new Map<string, number>());
  const [batch, setBatch] = useState(0);
  const observe = useCallback((executionId: string, event: { type: string }) => {
    if (event.type === "result") {
      const armed = pending.current;
      if (armed && armed.executionId === executionId) {
        pending.current = null;
        const outcome = (event as { result?: { state?: string; stopped?: boolean; completeness?: string } }).result ?? {};
        setContinuation(continuationAfterResult(armed, executionId, outcome).keep ? armed : null);
      } else setBatch(0);
      return;
    }
    if (!isResearchEvent(event)) return;
    // Benchmark rows are written after a call's final event; the panel re-reads them once the turn is saved.
    if (event.type === "research_call") setCalls(current => withResearchCall(current, executionId, event));
    else if (event.type === "research_continue") pending.current = { executionId, discoveryId: event.discoveryId };
    else if (sessionId) void utils.research.cards.invalidate({ sessionId });
  }, [sessionId, utils]);
  const of = useCallback((executionId: string) => calls.get(executionId) ?? NO_CALLS, [calls]);
  // `seen`: replies of this round the host already counted before a reload emptied this page's own count.
  const consume = useCallback((sent: ResearchContinuation, seen = 0) => {
    sentFor.current.add(sent.executionId);
    const count = Math.max(sentPerRound.current.get(sent.discoveryId) ?? 0, seen) + 1;
    sentPerRound.current.set(sent.discoveryId, count);
    setBatch(count);
    setContinuation(current => (current?.executionId === sent.executionId ? null : current));
  }, []);
  // `panel`: what ResearchSessionPanel needs from the stream (spread onto it).
  const autoContinue = { sentFor: sentFor.current, sentPerRound: sentPerRound.current, batch, consume };
  return { observe, of, continuation, panel: { continuation, autoContinue } };
}

// All observers of these two queries must agree when the host provides manual recovery.
export const coachChoiceRetry = {
  retry: (count: number, error: unknown) => count < 1 && !isUnauthorizedError(error),
  retryDelay: 180,
};
const choiceReadOptions = (manual?: boolean) => ({ staleTime: 30_000, ...(manual && coachChoiceRetry) });

/**
 * The session's selection cards in the conversation (plan §1.6), oldest first: confirmed ones as a read-only echo,
 * open ones to answer. Each card is confirmed once through `research.confirmCard`; `onConfirmed` then lets the
 * page continue the conversation. Renders nothing while the session has no cards.
 */
export function ResearchSessionCards({ sessionId, disabled, onConfirmed, handlesReadError, afterCard }: {
  afterCard?: { id: string; content: ReactNode };
  handlesReadError?: boolean;
  sessionId: string;
  /**
   * The conversation cannot take an answer right now: a reply is running, the draft is read-only, or another step
   * than the latest mentor turn's is shown (the continuation is sent on the shown step).
   */
  disabled: boolean | "busy";
  onConfirmed?: (confirmation: CardConfirmation) => void;
}) {
  const utils = trpc.useUtils();
  const cards = trpc.research.cards.useQuery({ sessionId }, choiceReadOptions(handlesReadError));
  const confirm = trpc.research.confirmCard.useMutation();
  const rows = toSessionCards((cards.data?.items ?? []) as StoredCard[]);
  if (rows.length === 0) {
    return cards.error && !handlesReadError ? <p role="alert" className={styles.problem}>选择卡没有读到，请刷新页面再试。</p> : null;
  }
  const submit = async (cardId: string, submission: KeywordSubmission | CandidateSubmission) => {
    const confirmation = await confirm.mutateAsync({ cardId, ...submission }) as CardConfirmation;
    onConfirmed?.(confirmation);
    void utils.research.cards.invalidate({ sessionId });
    return confirmation;
  };
  return (
    <div aria-label="研究选择卡" className="space-y-3">
      {rows.map(({ card, confirmation }) => <Fragment key={card.cardId}>
        {card.kind === "keywords"
          ? <KeywordCardView card={card} confirmation={confirmation} disabled={Boolean(disabled)} busy={disabled === "busy"}
            onConfirm={submission => submit(card.cardId, submission)}/>
          : <CandidateCardView card={card} confirmation={confirmation} disabled={Boolean(disabled)} busy={disabled === "busy"}
            onConfirm={submission => submit(card.cardId, submission)}/>}
        {afterCard?.id === card.cardId && afterCard.content}
      </Fragment>)}
    </div>
  );
}

/**
 * This session's benchmark table (plan §1.4) under the conversation, from `research.benchmarks`; nothing until the
 * first account is fetched. Says how many qualified benchmarks the positioning report still needs.
 */
export function ResearchSessionBenchmarks({ sessionId, disabled = false, onRefresh, note, interactiveSources, handlesReadError }: {
  handlesReadError?: boolean;
  interactiveSources?: boolean;
  note?: string;
  sessionId: string;
  /** The conversation cannot take a message now (a reply is running, another step is shown). */
  disabled?: boolean;
  /** Called with the granted refresh id and the row once the host issued the one-time grant. */
  onRefresh?: (grant: { refreshId: string; platform: string; account: string }) => Promise<void>;
}) {
  const createRefresh = trpc.research.createRefresh.useMutation();
  const table = trpc.research.benchmarks.useQuery({ sessionId }, { staleTime: 30_000 });
  const [lock, setLock] = useState<"idle" | "creating" | "sent">("idle");
  const turnSeen = useRef(false);
  // One refresh at a time for the whole table: from the click until the message it started has been answered. A
  // message the page did not take (it was busy) never starts a turn, so the lock also ends after a short wait.
  useEffect(() => {
    if (lock !== "sent") return;
    if (disabled) { turnSeen.current = true; return; }
    if (turnSeen.current) { turnSeen.current = false; setLock("idle"); return; }
    const timer = setTimeout(() => setLock("idle"), REFRESH_LOCK_MS);
    return () => clearTimeout(timer);
  }, [lock, disabled]);
  const shortfall = trpc.research.shortfall.useQuery({ sessionId }, choiceReadOptions(handlesReadError));
  const { rows, fetchedAt } = toBenchmarkRows((table.data?.items ?? []) as StoredBenchmark[]);
  if (rows.length === 0) return table.error ? <p role="alert" className={styles.problem}>对标表没有读到，请刷新页面再试。</p> : null;
  const qualified = rows.filter(row => row.qualified).length;
  return (
    <BenchmarkTable interactiveSources={interactiveSources} note={note} rows={rows} fetchedAt={fetchedAt} refreshDisabled={disabled || lock !== "idle"}
      onRefresh={onRefresh && (async row => {
        if (lock !== "idle") throw new Error("RESEARCH_REFRESH_BUSY");
        setLock("creating");
        try {
          const { refreshId } = await createRefresh.mutateAsync({ sessionId, platform: row.platform, account: row.account });
          await onRefresh({ refreshId, platform: row.platform, account: row.account });
        } catch (error) {
          setLock("idle");
          throw error;
        }
        turnSeen.current = false;
        setLock("sent");
      })}>
      {qualified < REPORT_MIN_QUALIFIED && (qualified > 0 && shortfall.data?.card?.choice === "generate"
        ? <p className={styles.hint}>你已选择用现有 {qualified} 个对标先生成报告，报告里会注明对标样本不足。</p>
        : <p className={styles.hint}>
          生成定位报告需要至少 {REPORT_MIN_QUALIFIED} 个数据条件达标的对标账号，目前 {qualified} 个。可以换关键词再找，或直接贴对标账号的主页链接。</p>)}
    </BenchmarkTable>
  );
}

/**
 * The shortfall choice card (0320), once the host offered it. The choice is stored once; `onChosen` then lets the
 * page tell the coach what the user picked.
 */
export function ResearchShortfallCard({ sessionId, disabled, onChosen, onStored, handlesReadError }: {
  handlesReadError?: boolean;
  sessionId: string;
  disabled: boolean;
  onStored?: (id: string) => void;
  onChosen?: (choice: ShortfallChoice, qualified: number, id: string) => void;
}) {
  const utils = trpc.useUtils();
  const shortfall = trpc.research.shortfall.useQuery({ sessionId }, choiceReadOptions(handlesReadError));
  const choose = trpc.research.chooseShortfall.useMutation();
  const card = shortfall.data?.card as ShortfallCard | null | undefined;
  if (!card) return null;
  // Echo the receipt while the coach verifies the read. Never offer the same confirmation twice.
  const receipt = onStored && choose.data?.confirmationId && choose.data.cardId === card.cardId
    && (shortfall.isFetching || shortfall.isPaused || shortfall.isError) ? choose.data : null;
  return (
    <ShortfallCardView card={receipt ?? card} disabled={disabled} onChoose={async choice => {
      const saved = await choose.mutateAsync({ cardId: card.cardId, choice });
      // Record the receipt before a slow refetch can overtake a newer confirmation.
      if (saved.confirmationId) onStored?.(saved.confirmationId);
      await utils.research.shortfall.invalidate({ sessionId });
      await utils.runtime.reportPreflight.invalidate({ sessionId });
      onChosen?.(choice, saved.chosenQualified ?? card.offeredQualified, saved.confirmationId ?? card.cardId);
    }}/>
  );
}

/** Delays (ms) of the bounded re-reads after a turn settles. */
export const SETTLE_REREAD_MS = [1500, 4000, 9000] as const;

/**
 * Cards, then the benchmark table, under the positioning conversation. `settledTurns` counts the session's saved
 * mentor turns: each new one re-reads both, since a turn's account fetches commit their rows only as it finishes.
 * `onSend` sends one mentor message on the page's behalf: after a card is confirmed, and for a refresh (with the
 * one-time grant the host issued).
 */
export function ResearchSessionPanel({ settledTurns, onSend, continuation = null, autoContinue, tablePlaced, onShortfallStored, ...props }:
  Omit<Parameters<typeof ResearchSessionCards>[0], "onConfirmed"> & {
  tablePlaced?: boolean;
  /** Manual send: keep the receipt immediately instead of sending after the refresh. */
  onShortfallStored?: (id: string) => void;
  settledTurns: number;
  onSend: (text: string, researchRefreshId?: string, confirmationId?: string, cardId?: string) => void | Promise<void>;
  /** The host's latest "the discovery round goes on" signal (`useResearchCalls().continuation`). */
  continuation?: ResearchContinuation | null;
  /** The page-level record of what was sent on the user's behalf (`useResearchCalls().panel.autoContinue`). */
  autoContinue?: { sentFor: ReadonlySet<string>; sentPerRound: ReadonlyMap<string, number>; batch: number;
    consume: (sent: ResearchContinuation, seen?: number) => void };
}) {
  const utils = trpc.useUtils();
  const { sessionId } = props;
  const seen = useRef(settledTurns);
  // Auto-continue (Owner 2026-10-23, 3 A): once the turn that ran out is over, send the continuation for the user, once;
  // consuming it withdraws the signal.
  // The stream's live signal is lost by a reload or a dropped connection mid-round; the host's stored unfinished round
  // (`research.unfinishedRound`) then names the same turn, so the round still continues for the user.
  const round = trpc.research.unfinishedRound.useQuery({ sessionId }, { staleTime: 30_000 });
  const stored = useMemo(() => storedUnfinishedRound(round.data), [round.data]);
  const toSend = useMemo(() => continuationToSend(continuation, stored), [continuation, stored]);
  const counts = autoContinue ? roundCounts(autoContinue.sentPerRound, stored) : null;
  const decision = autoContinue && counts
    ? autoContinueDecision(toSend, autoContinue.sentFor, counts, Boolean(props.disabled)) : "none";
  // A stored round may have been cached while the panel waited, and the user may have sent something else since: ask the host
  // again right before sending, and only send the turn it still reports and while the conversation still takes a message.
  const disabledNow = useRef(Boolean(props.disabled));
  disabledNow.current = Boolean(props.disabled);
  const checking = useRef(new Set<string>());
  // The confirmation below may still be in flight when the user leaves this step or page: a panel that is gone sends nothing.
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);
  useEffect(() => {
    if (decision !== "send" || !toSend || !autoContinue) return;
    if (continuation) { // the stream's own signal comes from this very turn: nothing can have outdated it
      autoContinue.consume(toSend, counts?.get(toSend.discoveryId) ?? 0);
      void onSend(AUTO_CONTINUE_INPUT);
      return;
    }
    if (checking.current.has(toSend.executionId)) return;
    checking.current.add(toSend.executionId);
    void utils.research.unfinishedRound.fetch({ sessionId }, { staleTime: 0 }).catch(() => null).then(fresh => {
      checking.current.delete(toSend.executionId);
      if (!mounted.current) return;
      const confirmed = storedUnfinishedRound(fresh);
      if (!confirmed || confirmed.executionId !== toSend.executionId) return;
      const seen = roundCounts(autoContinue.sentPerRound, confirmed);
      if (autoContinueDecision(toSend, autoContinue.sentFor, seen, disabledNow.current) !== "send") return;
      autoContinue.consume(toSend, seen.get(toSend.discoveryId) ?? 0);
      void onSend(AUTO_CONTINUE_INPUT);
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps -- `counts` is derived from the other inputs
  }, [decision, toSend, continuation, autoContinue, onSend, sessionId, utils]);
  const batch = autoContinue?.batch ?? 0;
  // History lists a turn once its reply is saved, which can be a moment before the turn's account fetch commits its rows
  // (benchmark row, shortfall card). One read at that signal can miss them, and nothing else re-reads before the 30 s stale
  // time ends (batch 11-23-2: card and new row appeared only after a reload). So the signal also re-reads on a short bounded
  // schedule. Only the host's own database reads: no model or supplier call.
  useEffect(() => {
    if (seen.current === settledTurns) return;
    seen.current = settledTurns;
    const reread = () => {
      void utils.research.cards.invalidate({ sessionId });
      void utils.research.benchmarks.invalidate({ sessionId });
      void utils.research.shortfall.invalidate({ sessionId });
      void utils.runtime.reportPreflight.invalidate({ sessionId });
      void utils.research.unfinishedRound.invalidate({ sessionId });
    };
    reread();
    const timers = SETTLE_REREAD_MS.map(delay => setTimeout(reread, delay));
    return () => timers.forEach(clearTimeout);
  }, [settledTurns, sessionId, utils]);
  return (
    <>
      {decision === "limit"
        ? <p className={styles.hint}>已经自动接着搜了 {AUTO_CONTINUE_LIMIT} 次，回复"继续"可以接着搜完这一轮。</p>
        : batch > 0 && Boolean(props.disabled) && <p className={styles.hint} role="status">正在扩大搜索，第 {batch + 1} 批…已经查过的不会重复收费。</p>}
      <ResearchSessionCards {...props} onConfirmed={confirmation => {
        void onSend(researchConfirmedInput(confirmation), undefined, confirmation.confirmationId, confirmation.cardId);
      }}/>
      <ResearchShortfallCard sessionId={sessionId} handlesReadError={props.handlesReadError} disabled={Boolean(props.disabled)}
        onStored={onShortfallStored}
        onChosen={onShortfallStored ? undefined : (choice, qualified, id) => {
          void onSend(shortfallChoiceInput(choice, qualified), undefined, id);
        }}/>
      {!tablePlaced && <ResearchSessionBenchmarks sessionId={sessionId} disabled={Boolean(props.disabled)}
        onRefresh={async grant => void onSend(researchRefreshInput(grant.platform, grant.account), grant.refreshId)}/>}
    </>
  );
}
