/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
import { useCallback, useEffect, useLayoutEffect, useReducer, useRef, useState } from 'react';
import type { TurnView } from '@repo/api/src/services/turn/view';
import { trpc } from '@/trpc/client';
import { statusOf } from '@/trpc/read-retry';
import { runTurn } from '@/lib/turn-stream';
import { BALANCE_CUT, CONTINUE_TEXT, unsavedBalanceText } from '@/lib/balance-cut';
import { trimmedToolNotices, turnCodeNotice } from '@/lib/turn-notices';
import { droppedCode, liveAfter, neverOpened, pauseMark, STALL_MS, withResearchRow, type LiveTurn } from '@/app/(zh-hans)/app/runtime/use-turn-chat';
import { announceTurnClosed, onTurnClosed } from '@/app/(zh-hans)/app/runtime/turn-closed-channel';
import { type GoalView, AccessLost, catchUp, PAGE, readPage, readWindow, mergePages } from './history';

type Send = { kind: 'question' } | { kind: 'resume'; turn: number } | { kind: 'cut'; turn: number };
type Attempt = {
  requestId: string; action: Send; question: string; live: LiveTurn; controller: AbortController;
  before: number | null; pause: string | null; sessionId: string | null; turnId?: number;
  checking?: boolean; lost?: boolean; retryable?: boolean;
};
// Lives only for this mounted account and brand. The stream writes to its original scope,
// even when the user is looking at a different platform.
export type Draft = {
  text: string; scope: string; discard: () => void; active?: boolean; notice?: string; attempt?: Attempt;
  creating?: Promise<{ sessionId: string | null }>;
  redraw?: () => void; refresh?: () => void; refuse?: (error: unknown) => void;
};
const denied = (code: string) => ['TURN_ACCOUNT_DENIED', 'TURN_SESSION_DENIED', 'TURN_UNAUTHENTICATED', 'TURN_TOMBSTONED',
  'TURN_SESSION_ERASED', 'TURN_ACCOUNT_ERASING', 'OPC_BUSINESS_ARCHIVED'].includes(code);

function accessLost(error: unknown) {
  const code = (error as { data?: { code?: string } })?.data?.code;
  return error instanceof AccessLost || [401, 403, 404].includes(statusOf(error) ?? 0)
    || ['FORBIDDEN', 'UNAUTHORIZED', 'NOT_FOUND'].includes(code ?? '');
}

function finish(draft: Draft, code: string | null, notice?: string | null) {
  const sent = draft.attempt!;
  draft.attempt = undefined;
  if (sent.question && draft.text.trim() === sent.question && (!code || code === BALANCE_CUT ||
    code === 'TURN_REPLY_CUT' || code === 'TURN_PAUSED_FOR_CREDITS')) draft.text = '';
  draft.notice = notice ?? (code && code !== BALANCE_CUT && code !== 'TURN_PAUSED_FOR_CREDITS' ? turnCodeNotice(code).text : '');
  sent.controller.abort();
}

function reconcile(draft: Draft, view: TurnView) {
  const sent = draft.attempt;
  if (!sent) return;
  const last = view.lastTurn;
  const recorded = view.messages.find(m => m.role === 'assistant' && (m.requestId === sent.requestId || m.rootRequestId === sent.requestId));
  // Another device can close a different turn during a lost POST. Its reply cannot confirm this request.
  const lastMessage = last && view.messages.find(m => m.turnId === last.turnId && m.requestId);
  // turn_resume_close records the old pause as failed/resumed before the new turn answers.
  const parent = sent.action.kind === 'resume' && last?.turnId === sent.action.turn;
  const closed = last && !parent && last.turnId !== sent.before && (sent.turnId === last.turnId ||
    (sent.turnId === undefined && (!lastMessage || lastMessage.requestId === sent.requestId) &&
      (!last.rootRequestId || last.rootRequestId === sent.requestId)));
  const paused = pauseMark(view);
  if (recorded || closed) {
    const code = closed && (!recorded || recorded.turnId === last.turnId) ? droppedCode(view, sent.before) : null;
    const unsaved = code === BALANCE_CUT && !view.messages.some(m => m.role === 'assistant' && m.turnId === last?.turnId);
    finish(draft, unsaved ? 'TURN_INSUFFICIENT_CREDITS' : code, unsaved ? unsavedBalanceText(BALANCE_CUT) : null);
  } else if (paused && paused !== sent.pause) {
    finish(draft, 'TURN_PAUSED_FOR_CREDITS');
  } else if (sent.lost) {
    sent.retryable = !view.activeTurn || !!paused;
    draft.notice = sent.retryable ? '暂时无法确认是否已送达。请检查网络后重试。' : '';
  }
}

export function useGoalChat(goal: GoalView, draft: Draft, revoke: () => void) {
  const utils = trpc.useUtils();
  const { client } = utils;
  const [, redraw] = useReducer(n => n + 1, 0);
  const [failed, setFailed] = useState(false);
  const [ready, setReady] = useState(false);
  const [paging, setPaging] = useState(false);
  const [older, setOlder] = useState(false);
  const [view, setView] = useState<TurnView | null>(null);
  const saved = useRef<TurnView | null>(null);
  const session = useRef<string | null>(null);
  const reads = useRef(0);
  const mounted = useRef(false);
  const reading = useRef(false);
  const revalidate = useRef(false);
  const loadOlder = useRef(false);
  const invalidateRead = useCallback(() => {
    reads.current++;
    reading.current = false;
  }, []);
  const refuse = useCallback((error: unknown) => {
    if (accessLost(error)) {
      if (!draft.active) return;
      draft.discard();
      mounted.current = false;
      revoke();
    } else setFailed(true);
  }, [draft, revoke]);

  const read = useCallback(async (mode: 'open' | 'refresh' | 'older' = 'refresh') => {
    if (!mounted.current || (reading.current && mode === 'refresh')) return;
    // Keep the replacement pending if a send supersedes this read or the network fails.
    if (mode === 'open') revalidate.current = true;
    const replace = revalidate.current;
    const version = ++reads.current;
    reading.current = true;
    const current = () => mounted.current && version === reads.current;
    if (mode === 'older') {
      loadOlder.current = true;
      setPaging(true);
    }
    try {
      // Block only on initial creation. History can load while the model is still answering.
      if (draft.creating) await draft.creating;
      if (!current()) return;
      const id = replace || !session.current ? (await client.runtime.goalConversation.query(goal)).sessionId : session.current;
      if (!current()) return;
      if (draft.attempt?.sessionId && draft.attempt.sessionId !== id) throw new AccessLost();
      const prior = id === session.current ? saved.current : null;
      let data: TurnView | null = null;
      let more: boolean | undefined;
      if (id) {
        if (replace) {
          const fresh = await readWindow(id, goal, prior?.messages[0]?.seq);
          data = fresh.view;
          more = fresh.older;
        } else if (loadOlder.current && prior?.messages.length) {
          data = prior;
        } else {
          data = await catchUp(id, goal, prior);
          if (!prior?.messages.length) more = data.messages.length === PAGE;
        }
        // A focus refresh and an upward scroll can supersede each other. Honor both.
        if (current() && loadOlder.current && more !== false && data.messages.length) {
          const page = await readPage(id, goal, { beforeSeq: data.messages[0]!.seq });
          more = page.messages.length === PAGE;
          data = mergePages(data, page);
        }
      }
      if (!current()) return;
      const sent = draft.attempt;
      if (data) reconcile(draft, data);
      if ((prior?.activeTurn && !data?.activeTurn) || (sent && !draft.attempt)) void utils.credits.getBalance.invalidate();
      revalidate.current = false;
      session.current = id;
      saved.current = data;
      setView(data);
      if (more !== undefined || !data) setOlder(!!more);
      setReady(true);
      setFailed(false);
    } catch (error) {
      if (current()) refuse(error);
      else if (draft.active && accessLost(error)) draft.discard();
    } finally {
      if (current()) { reading.current = false; loadOlder.current = false; setPaging(false); }
    }
  }, [draft, goal, refuse, client, utils]);

  useLayoutEffect(() => {
    mounted.current = true;
    draft.redraw = redraw;
    draft.refuse = refuse;
    draft.refresh = () => {
      reading.current = false;
      void read();
      redraw();
    };
    return () => {
      mounted.current = false;
      invalidateRead();
      delete draft.redraw;
      delete draft.refuse;
      delete draft.refresh;
    };
  }, [draft, read, refuse, invalidateRead]);
  useEffect(() => {
    let frame: number | undefined;
    const refresh = () => {
      if (document.hidden || frame !== undefined) return;
      frame = requestAnimationFrame(() => {
        frame = undefined;
        if (!document.hidden) void read('open');
      });
    };
    void read('open');
    // This tab also hears its own close. An ongoing incremental read already covers it.
    const stop = onTurnClosed(() => { if (!document.hidden) void read(); });
    window.addEventListener('online', refresh);
    window.addEventListener('focus', refresh);
    document.addEventListener('visibilitychange', refresh);
    return () => {
      stop();
      if (frame !== undefined) cancelAnimationFrame(frame);
      window.removeEventListener('online', refresh);
      window.removeEventListener('focus', refresh);
      document.removeEventListener('visibilitychange', refresh);
    };
  }, [read]);
  const paused = view?.activeTurn?.pauseReason === 'waiting_credits';
  const checking = draft.attempt?.checking;
  useEffect(() => {
    if (!failed && !checking && (!view?.activeTurn || paused)) return;
    const timer = setInterval(() => void read(), 3000);
    return () => clearInterval(timer);
  }, [read, failed, view, paused, checking]);

  async function submit(action: Send, sent: Attempt, refusedCut?: (code: string, turn: number) => void) {
    const { requestId, question, controller } = sent;
    let timeout: ReturnType<typeof setTimeout> | undefined;
    try {
      if (!sent.sessionId) {
        draft.creating = client.runtime.startGoalConversation.mutate({ goal, requestId });
        try { sent.sessionId = (await draft.creating).sessionId; } finally { delete draft.creating; }
      }
      if (!draft.active || draft.attempt !== sent) return;
      if (!sent.sessionId) throw new AccessLost();
      session.current = sent.sessionId;
      const body = action.kind === 'resume' ? { kind: 'resume', resumeOf: action.turn } :
        { kind: 'chat', goal, text: action.kind === 'cut' ? CONTINUE_TEXT : question,
          ...(action.kind === 'cut' && { continueOf: action.turn }) };
      // Silence is not a failure. Check the server without cutting a healthy stream.
      const watch = () => {
        clearTimeout(timeout);
        sent.checking = false;
        timeout = setTimeout(() => {
          if (draft.attempt !== sent) return;
          sent.checking = true;
          draft.refresh?.();
        }, STALL_MS);
      };
      watch();
      const result = await runTurn({ ...body, sessionId: sent.sessionId, requestId }, event => {
        if (!draft.active || draft.attempt !== sent) return;
        watch();
        const live = sent.live;
        switch (event.type) {
          case 'text': case 'step': sent.live = liveAfter(live, event); break;
          case 'opened': sent.turnId = event.turnId; live.trimmed = trimmedToolNotices(event.tools); break;
          case 'research_call': live.rows = withResearchRow(live.rows, event); break;
        }
        draft.redraw?.();
      }, { fetch: window.fetch.bind(window), signal: controller.signal });
      if (!draft.active || draft.attempt !== sent) return;
      const code = result.state === 'refused' ? result.code
        : result.state === 'finished' && result.last.type === 'error' ? result.last.code : null;
      if (code && (denied(code) || (result.state === 'refused' && [401,403].includes(result.status)))) throw new AccessLost();
      if (code && action.kind === 'cut') refusedCut?.(code, action.turn);
      if (result.state === 'lost' || code === 'TURN_REQUEST_REPLAYED' || (result.state === 'refused' && result.status >= 500)
        || (code && result.state === 'finished' && !result.last.turnId && !neverOpened(result))) {
        sent.lost = true;
      } else {
        finish(draft, code, code && action.kind === 'cut' ? unsavedBalanceText(code) : null);
      }
      draft.refresh?.();
      void utils.credits.getBalance.invalidate();
      announceTurnClosed();
    } catch (error) {
      if (draft.attempt !== sent) return;
      draft.attempt = undefined;
      if (draft.refuse) draft.refuse(error);
      else if (draft.active && accessLost(error)) draft.discard();
    } finally {
      clearTimeout(timeout);
    }
  }

  const pending = draft.attempt?.retryable ? undefined : draft.attempt;
  const busy = !!pending || !!view?.activeTurn;
  function send(action: Send, refusedCut?: (code: string, turn: number) => void) {
    if (!mounted.current || !ready || failed || paging || (draft.attempt && !draft.attempt.retryable) || (busy && action.kind !== 'resume')) return;
    const question = action.kind === 'question' ? draft.text.trim() : '';
    if (action.kind === 'question' && !question) return;
    if (!navigator.onLine) { draft.notice = '网络不可用。'; redraw(); return; }
    invalidateRead();
    const retry = draft.attempt;
    const sameAction = retry?.action.kind === action.kind && (action.kind === 'question'
      ? retry.question === question : retry.action.kind !== 'question' && retry.action.turn === action.turn);
    const requestId = retry?.retryable && sameAction ? retry.requestId : crypto.randomUUID();
    const sent: Attempt = { requestId, action, question, controller: new AbortController(), sessionId: session.current,
      before: view?.lastTurn?.turnId ?? null, pause: pauseMark(view), live: { text: '', rows: [], trimmed: [], steps: [] } };
    draft.notice = '';
    draft.attempt = sent;
    redraw();
    void submit(action, sent, refusedCut);
  }
  const write = (value: string) => { draft.text = value; redraw(); };
  return { ready, failed, view, busy, paused, pending: ready ? pending : undefined, paging, older, notice: draft.notice,
    text: pending?.question ? '' : draft.text, write, read, send };
}
