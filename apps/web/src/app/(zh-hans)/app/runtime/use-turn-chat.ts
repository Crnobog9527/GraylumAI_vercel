/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
'use client';
import { mergeStep, type ReplyStep } from '@/components/chat-display/turn-step-list-model';
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { ToolAvailability } from '@repo/api/src/services/turn/tools/types';
import type { TurnView } from '@repo/api/src/services/turn/view';
import { runTurn } from '@/lib/turn-stream';
import { readCachedChatView, writeCachedChatView } from '@/lib/persisted-chat';
import { readSessionUserIdSync } from '@/lib/session-user';
import type { ResearchCall } from '@/components/research/research-model';
import { workItemFromResearchCall, type WorkItem } from '@/components/chat-display/agent-work-model';
import { readTurnView } from '@/app/(zh-hans)/app/positioning/[draftId]/mentor-turn-path';
import { turnBusyForCredits } from '@/components/opc/credits-label';
import { announceTurnClosed, onTurnClosed } from './turn-closed-channel';
import { VOICE_REVISED, voiceRevisedNotice } from './voice-notices';
import { turnCodeNotice, trimmedToolNotices } from './turn-notices';
import { BALANCE_CUT, CONTINUE_TEXT, unsavedBalanceText } from '@/lib/balance-cut';

/*
 * CORE-PATH-V2 V2-10: one conversation on POST /api/turn. The saved messages (GET /api/turn) are what the page shows; streamed text
 * is display only until they arrive. A turn runs to its close whatever the page does, so a dropped stream or a reload reads
 * back, every READ_MS, for as long as the server says a turn is active, and never sends again.
 */
const READ_MS = 3000;
/**
 * BILL-ACTUAL #2116 round 14: a send whose stream says nothing (not even `opened`) for this long is read from the server instead. The
 * turn runs there whatever the stream does; something between the server and the browser held its answer for the whole minute, and
 * the page showed "正在思考…" until a reload. From then on the conversation is read every READ_MS, and once it shows a turn closed
 * after the send the stream is dropped and the page goes on as after a lost stream (the read is the answer).
 */
export const STALL_MS = 10_000;
/** Another conversation's turn may still hold its freeze when this one closes: the balance is read once more after this, and on return to the window. */
const REREAD_MS = 8000;
type CompletedReply = { turnId: number; question: string; body: string };
/** Only a result event (after turn_close) can supply a saveable reply. Never cache this temporary projection. */
export function withCompletedReply(messages: TurnView['messages'], done: CompletedReply | null): TurnView['messages'] {
  if (!done || messages.some(m => m.turnId === done.turnId && m.role === 'assistant')) return messages;
  const seq = messages.at(-1)?.seq ?? 0;
  return [...messages, { role: 'user', turnId: done.turnId, content: done.question, seq: seq + 1 },
    { role: 'assistant', turnId: done.turnId, content: done.body, seq: seq + 2 }];
}

/** A tool call can start with English working notes. The committed answer is always shown verbatim. */
export function visibleChatText(text: string, question: string) {
  return /\p{Script=Han}/u.test(question) && /[a-z]/i.test(text) && !/\p{Script=Han}/u.test(text) ? '' : text;
}
export type LiveTurn = { text: string; trimmed: string[]; rows: WorkItem[]; steps: ReplyStep[] };

/** The live reply after a step or text event: a step event adds or updates that step (a running step becomes its end). The steps stay
 *  when the text starts: the list folds itself then, and a later tool call adds its step again. */
export function liveAfter(old: LiveTurn | null, event: { type: 'text'; delta: string } | ({ type: 'step' } & Parameters<typeof mergeStep>[1])): LiveTurn {
  const base = { text: old?.text ?? '', trimmed: old?.trimmed ?? [], rows: old?.rows ?? [], steps: old?.steps ?? [] };
  return event.type === 'text' ? { ...base, text: base.text + event.delta } : {
    ...base, text: event.state === 'running' && event.reason !== 'provider_retrying' ? '' : base.text,
    steps: mergeStep(base.steps, event) };
}

/** A research call's row, replacing the row of the same call (running, then its end state). */
export function withResearchRow(rows: readonly WorkItem[], call: ResearchCall): WorkItem[] {
  const row = workItemFromResearchCall(call);
  return rows.some(old => old.id === row.id) ? rows.map(old => old.id === row.id ? row : old) : [...rows, row];
}
/** Whether a view shows a turn closed that the page has not yet acted on (`seen`: the last one it did; undefined before the first read). */
export const closedTurnSeen = (seen: number | null | undefined, view: Pick<TurnView, 'lastTurn'> | null):
  { changed: boolean; id: number | null | undefined } => {
  const id = view ? view.lastTurn?.turnId ?? null : undefined;
  return { changed: id !== undefined && id !== seen, id };
};
export type TurnChoice = { moduleId?: string; references?: ReadonlyArray<{ kind: 'library_document'; documentId: string; version: number }>;
  /** A work item's conversation (V2-10b): the server reads its checks, method and brief. */ workItem?: boolean;
  /** PUBLISH-MONITOR B2: one JPEG data URL sent with this message (kept with it as a chat photo on the server). */ image?: string };
/**
 * A refusal before the stream, or an error event without a turn whose code is a definite refusal: no turn was opened, so nothing was
 * stored or charged. The codes of a failed database call are not: turn_open may have committed and its answer been lost (the turn and its
 * freeze exist, and the error carries no turn), so those stay unknown until the view says otherwise.
 */
const OPEN_UNKNOWN = new Set(['TURN_DATABASE_UNAVAILABLE', 'TURN_OPEN_FAILED', 'TURN_FAILED']);
export function neverOpened(outcome: { state: 'refused' } | { state: 'finished'; last: { type: string; turnId?: number; code?: string } }): boolean {
  if (outcome.state === 'refused') return true;
  const { last } = outcome;
  return last.type === 'error' && last.turnId === undefined && !OPEN_UNKNOWN.has(last.code ?? '');
}
export type SendAnswer = 'done' | 'kept' | 'unknown';
/**
 * The notice of a code that proves the message was not stored (turn-notices `kept`: the positioning guide, no credits, too long, ...), or
 * null. The page says such a refusal the moment it knows of it: reading the conversation again can show nothing new for it, so the
 * notice never waits for that read, nor for the stream to close after its last event (走查 26: the server refused in 3 s, the page
 * kept "正在思考…").
 */
export function refusalNotice(code: string | null | undefined): { code: string; text: string } | null {
  if (!code || code === 'TURN_REQUEST_REPLAYED') return null;
  const { text, kept } = turnCodeNotice(code);
  return kept ? { code, text } : null;
}

/**
 * BILL-ACTUAL: whether a reply cut by the balance was saved. A saved one is said under the reply (use-balance-cut.ts), so the page
 * shows no second notice; one that saved nothing says so. An unread conversation says nothing: the page reads it again.
 */
export function unsavedCutText(view: Pick<TurnView, 'messages'> | null, turnId: number | undefined): string | null {
  if (!view || view.messages.some(message => message.role === 'assistant' && message.turnId === turnId)) return null;
  return unsavedBalanceText(BALANCE_CUT);
}

/**
 * The error code the stream carries for a failure code a turn was closed with. The close stores a code of its own where the stream's
 * would say less: a reply the balance stopped before any text (`turn_balance_empty`, chat.ts and mentor.ts) streams as a refusal.
 */
const STREAM_CODE: Record<string, string> = { turn_balance_empty: 'TURN_INSUFFICIENT_CREDITS' };
export const streamCodeOf = (failureCode: string) => STREAM_CODE[failureCode] ?? failureCode.toUpperCase();

/**
 * The code a dropped stream would have carried (STALL_MS): the read shows the turn of the send closed (one after `before`), and its failure
 * code is said as the stream says it (streamCodeOf). Null when no such turn is shown or it closed without one.
 */
export function droppedCode(view: Pick<TurnView, 'lastTurn'> | null, before: number | null): string | null {
  const last = view?.lastTurn;
  return last && last.turnId !== before && last.failureCode ? streamCodeOf(last.failureCode) : null;
}

/** A turn paused for credits, as one mark per pause (a resumed turn that pauses again is a new pause): null when none waits. */
export function pauseMark(view: Pick<TurnView, 'activeTurn'> | null): string | null {
  const active = view?.activeTurn;
  return active?.pauseReason === 'waiting_credits' ? `${active.turnId}@${active.updatedAt}` : null;
}

/**
 * Whether a read ends a silent send: it shows a turn closed after the send (`before`: the last closed one when it was made), or a pause
 * for credits that was not there when it was made (`paused`). A pause waits for the user, who sees it only once the send has ended.
 */
export function stallEnded(view: Pick<TurnView, 'activeTurn' | 'lastTurn'> | null, watch: { before: number | null; paused: string | null }) {
  if (!view) return false;
  if (!view.activeTurn) return (view.lastTurn?.turnId ?? null) !== watch.before;
  const mark = pauseMark(view);
  return mark !== null && mark !== watch.paused;
}

/** One function for the page's life: `read` depends on it, and a new one per render would read without end. */
const browserFetch: typeof fetch = (...args) => globalThis.fetch(...args);

export function useTurnChat(sessionId: string, onSettled: () => void, fetcher: typeof fetch = browserFetch) {
  const [view, setView] = useState<TurnView | null>(null), [viewFailed, setViewFailed] = useState(false);
  const [live, setLive] = useState<LiveTurn | null>(null), [sending, setSending] = useState(false);
  const [accepted, setAccepted] = useState(false);
  const [completed, setCompleted] = useState<CompletedReply | null>(null);
  const [continuing, setContinuing] = useState(false);
  // A send whose stream is silent (STALL_MS): the last turn closed before it, and how to drop the stream once the read shows its turn closed.
  const [stalled, setStalled] = useState<{ before: number | null; paused: string | null; drop: AbortController } | null>(null);
  // The steps of replies this page watched being written, by turn: they stay above the reply (folded) until a reload, which reads them back
  // from the server once it keeps them.
  const [stepsByTurn, setStepsByTurn] = useState<ReadonlyMap<number, ReplyStep[]>>(() => new Map());
  const [notice, setNotice] = useState<{ code: string; text: string } | null>(null);
  // The last read of this conversation, kept in this browser: shown before the first paint, replaced by the read below.
  useLayoutEffect(() => {
    const saved = readCachedChatView(readSessionUserIdSync(), sessionId);
    if (saved) setView(old => old ?? saved);
  }, [sessionId]);
  const alive = useRef(true), settled = useRef(onSettled), viewNow = useRef(view);
  viewNow.current = view;
  useEffect(() => { settled.current = onSettled; }, [onSettled]);
  // Not a poll: one more read a while after a close, one when another tab says its turn closed, and one whenever the user comes back to the window.
  const reread = useRef<ReturnType<typeof setTimeout> | null>(null);
  const settle = useCallback(() => {
    settled.current();
    announceTurnClosed();
    if (reread.current) clearTimeout(reread.current);
    reread.current = setTimeout(() => settled.current(), REREAD_MS);
  }, []);
  useEffect(() => {
    const back = () => { if (document.visibilityState !== 'hidden') settled.current(); };
    const stop = onTurnClosed(() => settled.current());
    window.addEventListener('focus', back); document.addEventListener('visibilitychange', back);
    return () => { stop(); window.removeEventListener('focus', back); document.removeEventListener('visibilitychange', back);
      if (reread.current) clearTimeout(reread.current); };
  }, []);
  useEffect(() => { alive.current = true; return () => { alive.current = false; }; }, []);

  const read = useCallback(async () => {
    const reader = readSessionUserIdSync(); // who asked: a read that ends after another user signed in must not be saved under them
    const next = await readTurnView(sessionId, fetcher);
    if (!alive.current) return null;
    setViewFailed(!next);
    if (next) { setCompleted(old => old && next.messages.some(m => m.turnId === old.turnId) ? null : old);
      setView(next); if (reader && reader === readSessionUserIdSync()) writeCachedChatView(reader, sessionId, next); }
    return next;
  }, [sessionId, fetcher]);
  useEffect(() => { void read(); }, [read]);

  // Until the active turn closes, on this page or another: a reload, a dropped stream, a second tab.
  // A read that failed (the first one, or the one after a send) is read again until it answers: the turn goes on without this page.
  const unread = viewFailed || !view;
  useEffect(() => {
    if (!unread) return;
    const timer = setInterval(() => void read(), READ_MS);
    return () => clearInterval(timer);
  }, [unread, read]);
  // However a turn's close is learned (the stream, a poll, the first read after a reload), the balance is read again: a page opened
  // while the turn ran asked for it while the turn's freeze was held, and nothing else would ask again.
  const lastClosed = useRef<number | null | undefined>(undefined);
  const closedNow = closedTurnSeen(lastClosed.current, view);
  useEffect(() => {
    const now = closedTurnSeen(lastClosed.current, view);
    if (!now.changed) return;
    lastClosed.current = now.id;
    settle();
  }, [view, closedNow.id, settle]);
  // A silent stream: the conversation is read until it shows the send's turn closed or paused for credits (stallEnded), and then the
  // stream is dropped.
  useEffect(() => {
    if (!stalled) return;
    const timer = setInterval(() => { void read().then(next => { if (stallEnded(next, stalled)) stalled.drop.abort(); }); }, READ_MS);
    return () => clearInterval(timer);
  }, [stalled, read]);
  // A pause waits for the user; nothing moves it, so it is not read again.
  const active = Boolean(view?.activeTurn) && view?.activeTurn?.pauseReason !== 'waiting_credits' && !sending;
  useEffect(() => {
    if (!active) return;
    let wasActive = true;
    const timer = setInterval(() => { void read().then(next => {
      if (next && !next.activeTurn && wasActive) { wasActive = false; settle(); }
    }); }, READ_MS);
    return () => clearInterval(timer);
  }, [active, read, settle]);

  /** `say`: words of this request's own for a refusal code (a continuation sends no message of the user's). */
  const run = useCallback(async (body: Record<string, unknown>, say?: (code: string) => string | null): Promise<SendAnswer> => {
    setAccepted(false); setCompleted(null); setSending(true); setNotice(null); setLive({ text: '', trimmed: [], rows: [], steps: [] });
    let tools: ToolAvailability | undefined, made: WorkItem[] = [], seen: ReplyStep[] = [];
    const refusal: { said: ReturnType<typeof refusalNotice> } = { said: null };
    const refusalOf = (code: string | null) => {
      const said = refusalNotice(code);
      return said && { code: said.code, text: say?.(said.code) ?? said.text };
    };
    const watch = { before: viewNow.current?.lastTurn?.turnId ?? null, paused: pauseMark(viewNow.current), drop: new AbortController() };
    const silent = setTimeout(() => { if (alive.current) setStalled(watch); }, STALL_MS);
    const outcome = await runTurn({ sessionId, ...body }, event => {
      if (!alive.current) return;
      // The stream speaks after all: it is the answer again, and nothing is read in its place.
      if (event.type === 'opened') { clearTimeout(silent); setStalled(null); }
      // A definite refusal is shown when its event arrives: nothing follows it but the end of the stream.
      if (event.type === 'error') { refusal.said = refusalOf(event.code); if (refusal.said) { setNotice(refusal.said); setLive(null); } }
      if (event.type === 'result' && body.kind === 'chat' && !body.workItem && typeof body.text === 'string' && event.body) {
        setCompleted({ turnId: event.turnId, question: body.text, body: event.body });
        if (seen.length) setStepsByTurn(old => new Map(old).set(event.turnId, seen));
      }
      if (event.type === 'opened') { setAccepted(true); tools = event.tools;
        setLive(old => ({ text: old?.text ?? '', trimmed: trimmedToolNotices(tools), rows: old?.rows ?? [], steps: old?.steps ?? [] })); }
      if (event.type === 'research_call') {
        made = withResearchRow(made, event);
        setLive(old => ({ text: old?.text ?? '', trimmed: old?.trimmed ?? [], rows: made, steps: old?.steps ?? [] }));
      }
      if (event.type === 'step') { seen = mergeStep(seen, event); setLive(old => liveAfter(old, event)); }
      if (event.type === 'text') setLive(old => liveAfter(old, event));
    }, { fetch: fetcher, signal: watch.drop.signal });
    clearTimeout(silent);
    if (alive.current) setStalled(null);
    if (outcome.state === 'finished' && outcome.last.type === 'result' && seen.length) {
      const turnId = outcome.last.turnId;
      setStepsByTurn(old => new Map(old).set(turnId, seen));
    }
    const code = outcome.state === 'refused' ? outcome.code
      : outcome.state === 'finished' && outcome.last.type === 'error' ? outcome.last.code : null;
    // Refused before the stream (no event carried it): the same notice, as soon as the answer is in.
    const said = refusal.said ?? refusalOf(code);
    // The conversation is read again either way (the balance and the list follow it), but a definite refusal does not wait for it.
    let next: TurnView | null = null;
    if (said) { setNotice(said); void read(); } else next = await read();
    if (!alive.current) return 'unknown';
    // The server read wins, including erasure or a change of account. A failed read keeps the result until recovery.
    if (next) setCompleted(null);
    setSending(false); setLive(null); settle();
    if (outcome.state === 'lost') {
      // Dropped because the read showed the turn closed: a refusal it closed with is said and the words given back, as the stream would.
      // Dropped on a pause: the read shows it, and the page says it and offers 继续 now that the send is over.
      const dropped = watch.drop.signal.aborted ? refusalOf(droppedCode(next, watch.before)) : null;
      if (dropped) setNotice(dropped);
      return dropped ? 'kept' : 'unknown';
    }
    if (!code || code === 'TURN_REQUEST_REPLAYED') {
      // VOICE-2 PR-3: the saved reply (read again above) has its copied sentences rewritten; say how many.
      const revised = outcome.state === 'finished' && outcome.last.type === 'result' ? outcome.last.voiceRevised ?? 0 : 0;
      if (revised > 0) setNotice({ code: VOICE_REVISED, text: voiceRevisedNotice(revised) });
      return 'done';
    }
    if (said) return 'kept';
    if (code === BALANCE_CUT) {
      // The saved part is the answer, so the send is done; a cut that saved nothing gives the words back.
      if (!next) return 'unknown';
      const unsaved = unsavedCutText(next, outcome.state === 'finished' && outcome.last.type === 'error' ? outcome.last.turnId : undefined);
      if (unsaved) setNotice({ code, text: unsaved });
      return unsaved ? 'kept' : 'done';
    }
    setNotice({ code, text: turnCodeNotice(code).text });
    // An error event carries its turn only once one is open: without it (or refused before the stream) nothing was stored or charged,
    // whatever the code says, so the words and any claim made for them are given back instead of waiting to be verified.
    return neverOpened(outcome) ? 'kept' : 'unknown';
  }, [sessionId, fetcher, read, settle]);
  const send = useCallback((text: string, requestId: string, chosen: TurnChoice = {}) =>
    run({ kind: 'chat', requestId, text, ...chosen }), [run]);
  /** 继续 after a pause for credits: the server has what was asked, so any device can press it. */
  const resume = useCallback(() => view?.activeTurn ? run({ kind: 'resume', requestId: crypto.randomUUID(), resumeOf: view.activeTurn.turnId })
    : Promise.resolve<SendAnswer>('done'), [run, view?.activeTurn]);

  /** BILL-ACTUAL 充值后继续: a new turn that goes on with the reply `cut` stopped at. `refused`: the code of a refusal. */
  const continueCut = useCallback(async (cut: number, refused: (code: string, cut: number) => void) => {
    setContinuing(true);
    try {
      await run({ kind: 'chat', requestId: crypto.randomUUID(), text: CONTINUE_TEXT, continueOf: cut }, code => {
        refused(code, cut);
        return unsavedBalanceText(code);
      });
    } finally { if (alive.current) setContinuing(false); }
  }, [run]);

  const busy = sending || Boolean(view?.activeTurn), paused = view?.activeTurn?.pauseReason === 'waiting_credits';
  // What the sidebar balance is told: the conversation's own state, so every page on this hook keeps the turn's freeze out of the balance.
  const creditsBusy = turnBusyForCredits({ viewRead: view !== null, viewFailed, busy, paused });
  return { view, viewFailed, live, accepted, completed, stepsByTurn, sending, continuing, notice, send, resume, continueCut, paused, reload: read,
    busy, creditsBusy, clearNotice: () => setNotice(null) };
}
