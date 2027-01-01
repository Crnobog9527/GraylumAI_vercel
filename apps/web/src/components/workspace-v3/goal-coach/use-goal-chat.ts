/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { TurnView } from '@repo/api/src/services/turn/view';
import { trpc } from '@/trpc/client';
import { statusOf } from '@/trpc/read-retry';
import { runTurn } from '@/lib/turn-stream';
import { BALANCE_CUT, CONTINUE_TEXT, unsavedBalanceText } from '@/lib/balance-cut';
import { trimmedToolNotices, turnCodeNotice } from '@/lib/turn-notices';
import { liveAfter, neverOpened, STALL_MS, withResearchRow, type LiveTurn } from '@/app/(zh-hans)/app/runtime/use-turn-chat';
import { announceTurnClosed, onTurnClosed } from '@/app/(zh-hans)/app/runtime/turn-closed-channel';
import { type GoalView, AccessLost, catchUp, PAGE, readPage, mergePages } from './history';

type Send = { kind: 'question' } | { kind: 'resume'; turn: number } | { kind: 'cut'; turn: number };
type Pending = { question: string; live: LiveTurn };
export type Draft = { text: string; active?: boolean; sending?: Promise<void> };
const denied = (code: string) => ['TURN_ACCOUNT_DENIED', 'TURN_SESSION_DENIED', 'TURN_UNAUTHENTICATED', 'TURN_TOMBSTONED',
  'TURN_SESSION_ERASED', 'TURN_ACCOUNT_ERASING', 'OPC_BUSINESS_ARCHIVED'].includes(code);
const empty = (): LiveTurn => ({ text: '', rows: [], trimmed: [], steps: [] });

// Keyed by the mounted actor, brand and view. Only the unsent draft and first-send barrier
// span platform switches. Never read or populate the ordinary chat's persistent cache.
export function useGoalChat(goal: GoalView, draft: Draft, revoke: () => void) {
  const utils = trpc.useUtils();
  const { client } = utils;
  const [text, setText] = useState(draft.text);
  const [pending, setPending] = useState<Pending>();
  const [notice, setNotice] = useState('');
  const uncertain = useRef<string | null>(null);
  const [failed, setFailed] = useState(false);
  const [ready, setReady] = useState(false);
  const [paging, setPaging] = useState(false);
  const [older, setOlder] = useState(false);
  const [view, setView] = useState<TurnView | null>(null);
  const saved = useRef<TurnView | null>(null);
  const session = useRef<string | null>(null);
  const reads = useRef(0);
  const mounted = useRef(false);
  const sending = useRef(false);
  const reading = useRef(false);
  useLayoutEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);
  const write = (value: string) => { draft.text = value; setText(value); };
  const refuse = useCallback((error: unknown) => {
    const code = (error as { data?: { code?: string } })?.data?.code;
    if (error instanceof AccessLost || [401, 403, 404].includes(statusOf(error) ?? 0)
      || ['FORBIDDEN', 'UNAUTHORIZED', 'NOT_FOUND'].includes(code ?? '')) {
      mounted.current = false;
      revoke();
    } else setFailed(true);
  }, [revoke]);

  const read = useCallback(async (mode: 'open' | 'refresh' | 'older' = 'refresh') => {
    if (!mounted.current || sending.current || reading.current) return;
    const version = ++reads.current;
    reading.current = true;
    const current = () => mounted.current && version === reads.current;
    if (mode === 'older') setPaging(true);
    try {
      // Another mount may still be creating this view's very first conversation.
      const previous = draft.sending;
      if (previous) await previous;
      if (!current()) return;
      const id = mode === 'open' || !session.current ? (await client.runtime.goalConversation.query(goal)).sessionId : session.current;
      if (!current()) return;
      const prior = id === session.current ? saved.current : null;
      let data: TurnView | null = null;
      let more: boolean | undefined;
      if (id) {
        if (mode === 'older' && prior?.messages.length) {
          const page = await readPage(id, goal, { beforeSeq: prior.messages[0]!.seq });
          more = page.messages.length === PAGE;
          data = mergePages(prior, page);
        } else {
          data = await catchUp(id, goal, prior);
          if (!prior?.messages.length) more = data.messages.length === PAGE;
        }
      }
      if (!current()) return;
      if (prior?.activeTurn && !data?.activeTurn) void utils.credits.getBalance.invalidate();
      if (previous) setText(draft.text);
      if (uncertain.current && data && (data.activeTurn || data.messages.some(m =>
        m.requestId === uncertain.current || m.rootRequestId === uncertain.current))) {
        uncertain.current = null;
        setNotice('');
      }
      session.current = id;
      saved.current = data;
      setView(data);
      if (more !== undefined || !data) setOlder(!!more);
      setReady(true);
      setFailed(false);
    } catch (error) {
      if (current()) refuse(error);
    } finally {
      if (current()) { reading.current = false; setPaging(false); }
    }
  }, [draft, goal, refuse, client, utils]);

  useEffect(() => {
    const refresh = () => { if (!document.hidden) void read('open'); };
    void read('open');
    const stop = onTurnClosed(refresh);
    window.addEventListener('online', refresh);
    window.addEventListener('focus', refresh);
    document.addEventListener('visibilitychange', refresh);
    return () => {
      stop();
      window.removeEventListener('online', refresh);
      window.removeEventListener('focus', refresh);
      document.removeEventListener('visibilitychange', refresh);
      reading.current = false;
    };
  }, [read]);
  const paused = view?.activeTurn?.pauseReason === 'waiting_credits';
  useEffect(() => {
    if (!failed && (!view?.activeTurn || paused)) return;
    const timer = setInterval(() => void read(), 3000);
    return () => clearInterval(timer);
  }, [read, failed, view, paused]);

  async function submit(action: Send, question: string, refusedCut?: (code: string, turn: number) => void) {
    const requestId = crypto.randomUUID();
    const controller = new AbortController();
    let timeout: ReturnType<typeof setTimeout> | undefined;
    try {
      const id = session.current ?? (await client.runtime.startGoalConversation.mutate({ goal, requestId })).sessionId;
      // A platform switch keeps the original request. Leaving the brand or losing access cancels a not-yet-started turn.
      if (!draft.active) return;
      if (!id) throw new AccessLost();
      session.current = id;
      const body = action.kind === 'resume' ? { kind: 'resume', resumeOf: action.turn } :
        { kind: 'chat', goal, text: action.kind === 'cut' ? CONTINUE_TEXT : question,
          ...(action.kind === 'cut' && { continueOf: action.turn }) };
      const reset = () => {
        clearTimeout(timeout);
        timeout = setTimeout(() => controller.abort(), STALL_MS);
      };
      reset();
      const result = await runTurn({ ...body, sessionId: id, requestId }, event => {
        reset();
        if (!mounted.current) return;
        setPending(old => {
          if (!old) return old;
          const live = old.live;
          switch (event.type) {
            case 'text': case 'step': return { question, live: liveAfter(live, event) };
            case 'opened': return { question, live: { ...live, trimmed: trimmedToolNotices(event.tools) } };
            case 'research_call': return { question, live: { ...live, rows: withResearchRow(live.rows, event) } };
            default: return old;
          }
        });
      }, { fetch: window.fetch.bind(window), signal: controller.signal });
      const code = result.state === 'refused' ? result.code
        : result.state === 'finished' && result.last.type === 'error' ? result.last.code : null;
      if (code && (denied(code) || (result.state === 'refused' && [401,403].includes(result.status)))) throw new AccessLost();
      if (code && action.kind === 'cut') refusedCut?.(code, action.turn);
      const kept = code && code !== 'TURN_REQUEST_REPLAYED' && (turnCodeNotice(code).kept ||
        (result.state === 'refused' && result.status < 500) || (result.state === 'finished' && neverOpened(result)));
      if (action.kind === 'question' && !kept) write('');
      if (code && code !== 'TURN_REQUEST_REPLAYED' && code !== BALANCE_CUT) {
        setNotice((action.kind === 'cut' && unsavedBalanceText(code)) || turnCodeNotice(code).text);
      }
      if (result.state === 'lost') {
        uncertain.current = requestId;
        setNotice('请刷新后查看结果，不要重复发送相同内容。');
      }
      void utils.credits.getBalance.invalidate();
      announceTurnClosed();
    } catch (error) {
      if (draft.active && error instanceof AccessLost) revoke();
      else if (mounted.current) refuse(error);
    } finally {
      clearTimeout(timeout);
      sending.current = false;
      setPending(undefined);
    }
  }

  const busy = !!pending || !!view?.activeTurn;
  function send(action: Send, refusedCut?: (code: string, turn: number) => void) {
    if (!mounted.current || !ready || failed || draft.sending || paging || pending || (busy && action.kind !== 'resume')) return;
    const question = action.kind === 'question' ? text.trim() : '';
    if (action.kind === 'question' && !question) return;
    if (!navigator.onLine) { setNotice('网络不可用。'); return; }
    reads.current++;
    reading.current = false;
    sending.current = true;
    setPending({ question, live: empty() });
    setNotice('');
    uncertain.current = null;
    draft.sending = submit(action, question, refusedCut).finally(() => {
      delete draft.sending;
      if (mounted.current) void read();
    });
  }
  return { ready, failed, view, busy, paused, pending, paging, older, notice, text, write, read, send };
}
