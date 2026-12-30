/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
import { useCallback, useEffect, useRef, useState } from 'react';
import { OPENING_INPUT, openingRequestId, nextChoiceAttempt } from '@repo/api/src/shared/opcQuestions';
import { editedValue, fieldMeta, sameVisibleStep, stepBody, visibleStep, type CaptureSuggestion } from '@/components/opc/capture-state';
import { statusOf } from '@/trpc/read-retry';
import { resolveCaptureUpdate } from '@/hooks/use-capture-resolve';
import { conversation, recovery, streamTurn, type Log, type Pending } from './turn-client';
import { lengthProblem, confirmation, matches, review, type CoachIO, type Draft, type Identity } from './model';

type Loaded = { current: string; draft: Draft; stepId: string; log: Log };
export type Edit = { field: string; text: string; version: number; defer: boolean; requestId: string };
function noteSaved({ draft, stepId }: Loaded, edit: Edit) {
  const saved = draft.information[stepId]?.values?.[edit.field];
  return draft.snapshot.steps[stepId]?.version === edit.version + 1 && saved?.value === edit.text.trim()
    && (saved.status === 'deferred') === edit.defer;
}

type Live = { atCard?: boolean; text: string; reply: string; phase: string };
const publishedDraft = Symbol('published');
const unavailable = '暂时不能核对这份定位，请检查连接和账号权限。';
const checking = '正在核对保存结果…';
const waiting = '教练在回复…';
function cardReason(code: string, opened: boolean) {
  if (code.includes('LINK')) return '暂时无法查询这个链接。请核对账号主页链接后再试。';
  if (code.includes('RESEARCH_TOOLS')) return '暂时无法查询对标。请稍后重试，或先核对已有资料。';
  if (code === 'TURN_LIMIT_UNAVAILABLE') return '暂时查不到剩余额度。请稍后重试。';
  if (code.includes('RATE_LIMIT')) return '发送太频繁，已达限额。请先核对已有资料，等限额恢复后再试。';
  if (code.includes('LOSS') || code.includes('LIMIT')) return '服务用量已达上限。请先核对已有资料，等额度恢复后再试。';
  if (code === 'TURN_CREDIT_ACCOUNT_REVIEW') return '积分账户需要核对。请联系支持人员。';
  if (code.includes('CREDIT')) return '积分不足。请查看积分余额，补足后再试。';
  if (code.includes('ANSWER')) return '提问卡已失效。请查看最新对话后重新回答。';
  if (code === 'TURN_SESSION_BUSY') return '教练还在回复。请等回复结束后再试。';
  if (code === 'TURN_CONTENT_BLOCKED') return '内容不符合使用规范。请修改内容后在对话框发送。';
  if (code === 'TURN_INPUT_TOO_LARGE') return '内容太长。请在对话框里简短说明需求。';
  if (code === 'TURN_NEW_CALLS_PAUSED') return '服务已暂停接收新请求。请等服务恢复后再试。';
  if (code === 'TURN_UNAUTHENTICATED' || code === 'TURN_ACCOUNT_DENIED') return '当前账号无法发送。请核对登录状态和权限。';
  return opened ? '本轮回复中断。请先核对对话，再决定是否重新发送。' : '服务未接受这次请求。请刷新页面，核对后再试。';
}
function notice(code: string, pending: Pending) {
  if (code.includes('LINK')) return '这条带链接的消息未能发出，未查询账号。原话已保留，请稍后再试。';
  if (code.includes('RESEARCH_TOOLS')) return '暂时无法查询对标。已保留原话，请稍后再试。';
  if (code.includes('LOSS') || code.includes('LIMIT')) return '本次已到限，未确认保存，请稍后再试。';
  if (code.includes('CREDIT')) return '积分不足，未确认保存。';
  if (code.includes('ANSWER')) return '这张提问卡已失效，请核对最新对话。';
  if (!pending.text) return ''; // The composer gives the first-message instructions.
  return '本次回复未确认保存，已保留输入。请先核对对话。';
}
const parse = <T,>(key: string): T | undefined => {
  const value = sessionStorage.getItem(key);
  return value ? JSON.parse(value) : undefined;
};

export function useInterview(id: Identity, io: CoachIO, selected?: string) {
  const { draftId, businessId, sessionId, roundId, actor, projectId } = id;
  const key = ['coach', actor, businessId, draftId, projectId, roundId, sessionId, selected].filter(Boolean).join(':');
  const retryKey = ['coach', actor, businessId, draftId, projectId, roundId, sessionId, 'choices'].join(':');
  const [openFailed, allowFirstMessage] = useState(false);
  const [published, setPublished] = useState(false);
  const [data, setData] = useState<Loaded>();
  const [problem, warn] = useState<string | { atCard: boolean; text: string }>('');
  const clearCardFailure = useCallback(() => warn(value => typeof value !== 'string' && value.atCard ? '' : value), []);
  const [busy, status] = useState('');
  const [live, show] = useState<Live>();
  const [text, compose] = useState('');
  const [edit, change] = useState<Edit>();
  const [blocked, block] = useState(false);
  const [retryable, setRetry] = useState<false | 'choice' | 'message'>(false);
  const retryCheck = useRef(false);
  const retryAllowed = useCallback((allowed: boolean, choice?: string) => {
    retryCheck.current = allowed;
    setRetry(allowed && (choice ? 'choice' : 'message'));
  }, []);
  const lock = useRef(false);
  const alive = useRef(false);
  const pending = useRef<Pending | undefined>(undefined);
  const words = useRef('');
  const write = useCallback((value: string) => {
    words.current = value;
    compose(value);
    try { sessionStorage.setItem(key + ':text', value); } catch { warn('浏览器无法保留草稿，请先复制输入。'); }
  }, [key]);
  function modify(value?: Edit) {
    change(value);
    try {
      if (value) sessionStorage.setItem(key + ':edit', JSON.stringify(value));
      else sessionStorage.removeItem(key + ':edit');
    } catch { warn('浏览器无法保留修改，请先复制输入。'); }
  }

  const read = useCallback(async (): Promise<Loaded> => {
    const gate = await io.access({ businessId, draftId });
    if (!gate && selected) {
      const saved = await io.read(draftId).catch(() => undefined);
      if (saved?.snapshot.state === 'published' && saved.draftId === draftId && saved.sessionId === sessionId
        && saved.projectId === projectId && saved.roundId === roundId && !saved.conversationDeleted
        && (!saved.positionBusinessId || saved.positionBusinessId === businessId)) {
        throw publishedDraft;
      }
    }
    if (!gate?.bound || gate.actor !== actor || gate.bound.sessionId !== sessionId) throw new Error('denied');
    const stepId = selected ?? gate.stepId;
    if (selected && !gate.stepIds?.includes(selected)) throw new Error('denied');
    const log = await conversation(sessionId, roundId, stepId, io.request);
    const draft = await io.read(draftId);
    if (draft.draftId !== draftId || draft.sessionId !== sessionId || draft.projectId !== projectId || draft.roundId !== roundId
      || draft.conversationDeleted || draft.snapshot.state !== 'draft') throw new Error('denied');
    if (!matches({ actor, businessId, draftId, sessionId, roundId, projectId }, gate, draft)) throw new Error('changed');
    if (stepId !== gate.stepId && !draft.snapshot.steps[stepId]?.valid
      && (!gate.stepIds || gate.stepIds.indexOf(gate.stepId) < 0 || gate.stepIds.indexOf(stepId) < gate.stepIds.indexOf(gate.stepId)))
      throw new Error('changed');
    if (log.card && (gate.stepId !== stepId || !gate.bound.openQuestions.includes(log.card.value.question) || review(draft, stepId).ready))
      log.card = null;
    return { draft, stepId, log, current: gate.stepId };
  }, [io, actor, businessId, draftId, sessionId, roundId, projectId, selected]);

  const restore = useCallback(async (failure?: string) => {
    try {
      const next = await read();
      if (!alive.current) return;
      // A reload can interrupt the save response after the change has already been written.
      const submitted = parse<Edit & { submitted?: string }>(key + ':edit');
      const recoveredNote = submitted && submitted.submitted === submitted.requestId && noteSaved(next, submitted);
      if (recoveredNote) {
        sessionStorage.removeItem(key + ':edit');
        change(undefined);
      }
      setData(next);
      const p = pending.current;
      const state = recovery(next.log, p);
      const unknown = state === 'unknown' && !failure;
      const canRetry = unknown && !!p && !p.turnId && next.log.last?.settlement !== 'pending'
        && next.current === next.stepId && !next.draft.snapshot.steps[next.stepId]?.valid;
      retryAllowed(canRetry, p?.confirmationId);
      const busy = state === 'running' || state === 'paused' || unknown;
      block(busy);
      if (busy) {
        if (p) show(previous => previous ?? { atCard: !!p.confirmationId || p.search, text: p.text, reply: '', phase: checking });
        warn(state === 'paused' ? '本轮已暂停。未完成前不能再次发送。'
          : state === 'running' ? '教练还在回复，正在同步…'
          : canRetry && p?.confirmationId ? '还没确认选择是否发出。可以手动重试，不会重复扣费。'
          : '连接中断，尚未查到本次结果。不会自动重发。');
        return;
      }
      if (p) {
        if (state !== 'saved') {
          // A refusal before opening did not consume the request id.
          if (p.confirmationId && p.turnId && (failure || state === 'failed')) {
            sessionStorage.setItem(retryKey + ':' + p.confirmationId, nextChoiceAttempt(p.requestId));
          }
          if (!p.text) {
            sessionStorage.setItem(key + ':openingFailed', '1');
            allowFirstMessage(true);
          }
          if (!p.confirmationId && !p.search && p.text && words.current !== p.text) {
            const unsent = words.current ? p.text + '\n' + words.current : p.text;
            write(unsent);
          }
          const code = failure ?? next.log.last?.failureCode ?? '';
          const atCard = !!(p.confirmationId || p.search);
          const text = atCard ? (p.search ? '续搜没成功。' : '选择没发成。') + cardReason(code, !!p.turnId) : notice(code, p);
          warn({ atCard, text });
        } else warn('');
        pending.current = undefined;
        sessionStorage.removeItem(key + ':pending');
      } else warn(recoveredNote ? '修改已保存。' : '');
      show(undefined);
      return { ...next, recoveredNote };
    } catch (error) {
      if (alive.current) {
        if (error === publishedDraft) { setPublished(true); return; }
        retryAllowed(false);
        const code = (error as { data?: { code?: string } })?.data?.code;
        if ((error instanceof Error && error.message === 'denied')
          || [401, 403, 404, 410].includes(statusOf(error) ?? 0) || ['FORBIDDEN','UNAUTHORIZED','NOT_FOUND'].includes(code ?? '')) {
          setData(undefined);
          show(undefined);
          change(undefined);
          write('');
          pending.current = undefined;
          sessionStorage.removeItem(key + ':pending');
          sessionStorage.removeItem(key + ':edit');
          warn(unavailable);
        } else warn('暂时读不到最新资料。请重新核对，核对前不能发送或保存。');
        block(true);
      }
    }
  }, [read, key, write, retryAllowed, retryKey]);

  const sync = useCallback(async () => {
    if (lock.current) return;
    lock.current = true;
    status('正在核对…');
    try { await restore(); } finally { lock.current = false; status(''); }
  }, [restore]);
  useEffect(() => {
    alive.current = true;
    try {
      allowFirstMessage(!!sessionStorage.getItem(key + ':openingFailed'));
      pending.current = parse<Pending>(key + ':pending');
      change(parse<Edit>(key + ':edit'));
      write(sessionStorage.getItem(key + ':text') ?? '');
      void sync();
    } catch { warn('无法读取本机草稿。请允许本页使用会话存储。'); }
    const focus = () => { void sync(); };
    window.addEventListener('focus', focus);
    window.addEventListener('online', focus);
    return () => {
      alive.current = false;
      window.removeEventListener('focus', focus);
      window.removeEventListener('online', focus);
    };
  }, [key, sync, write]);
  const polling = blocked && !retryable && !!data && data.log.active?.state !== 'paused';
  useEffect(() => {
    if (!polling) return;
    let count = 0;
    const timer = setInterval(() => {
      void sync();
      if (++count >= 15) clearInterval(timer);
    }, 2000);
    return () => clearInterval(timer);
  }, [polling, sync]);

  const done = data?.draft.stepConfirmation[data.stepId]?.stepConfirmed;
  // Another tab can confirm a different value while this editor is open or its save is in flight.
  const confirmed = done && edit ? data?.draft.information[data.stepId]?.values?.[edit.field] : undefined;
  const unsaved = done && edit && (confirmed?.value !== edit.text.trim() || (confirmed.status === 'deferred') !== edit.defer)
    ? edit : undefined;
  const settling = data?.log.last?.settlement === 'pending';
  const disabled = !!busy || blocked || !data || (!!selected && selected !== data.current) || !!done || settling;
  const perform = async (label: string, work: (current: Loaded) => Promise<void>) => {
    if (!data || disabled || lock.current) return;
    lock.current = true;
    status(label);
    warn('');
    try { await work(data); }
    catch {
      const latest = await restore();
      if (latest && !latest.recoveredNote && !latest.draft.stepConfirmation[latest.stepId]?.stepConfirmed)
        warn('未能核对操作结果。请查看最新笔记，输入仍保留。');
    } finally { lock.current = false; status(''); }
  };

  function send(raw: string, optionIndex?: number, action: 'reply' | 'open' | 'ask' | 'search' = 'reply', confirmationId?: string) {
    const input = raw.trim();
    const opening = action === 'open';
    if (edit || !input || pending.current) return;
    if (input.length > 8000) return warn('请把回复缩短到 8000 字以内。');
    if (!opening && input.startsWith('HOST_')) return warn('请用自己的话回复。');
    if (input === '继续' && selected && data && data.draft.snapshot.workflow?.steps.find(s => s.id === selected)?.dependsOn?.length)
      return warn('请核对对标来源和笔记中的建议，确认后再进入下一步。');
    if (input === '继续') return warn(data && review(data.draft, data.stepId).ready
      ? (selected ? '资料已齐，请核对笔记后确认。' : '七项资料已齐，请核对笔记后确认。') : '请在笔记里补齐缺项并核对建议。');
    void perform(waiting, async ({ draft, stepId, log }) => {
      if (confirmationId && log.choiceSent(confirmationId)) return;
      const requestId = opening ? openingRequestId(draftId, roundId, stepId, 'coach')
        : confirmationId ? sessionStorage.getItem(retryKey + ':' + confirmationId) ?? confirmationId : crypto.randomUUID();
      const line = opening ? '' : input;
      const answer = action === 'reply' && log.card ? { sourceSeq: log.card.sourceSeq, optionIndex } : undefined;
      let item: Pending = { confirmationId, search: action === 'search', requestId, text: line, version: draft.snapshot.steps[stepId]!.version, answer };
      // Only cross failed replays that were already closed when the user clicked.
      // A new failure (including one in another tab) needs another explicit click.
      const cutoff = log.last?.turnId ?? 0;
      let previous = 0;
      for (;;) {
        sessionStorage.setItem(key + ':pending', JSON.stringify(item));
        pending.current = item;
        if (action === 'reply' && optionIndex === undefined) write('');
        const replay = await deliver(item, draft, stepId);
        if (!confirmationId || !replay || replay <= previous || replay > cutoff || !alive.current) return;
        previous = replay;
        item = { ...item, requestId: nextChoiceAttempt(item.requestId), turnId: undefined };
      }
    });
  }

  async function retry() {
    if (!retryable || !pending.current || lock.current || !data || settling || done) return;
    lock.current = true;
    status(checking);
    try {
      // Check again on click. No focus, reload or polling code can call deliver.
      await restore();
      const item = pending.current;
      if (!item || item.turnId || !alive.current || !retryCheck.current) return;
      retryAllowed(false);
      status(waiting);
      await deliver(item, data.draft, data.stepId);
    } finally { lock.current = false; status(''); }
  }

  async function deliver(item: Pending, draft: Draft, stepId: string) {
    const { text: line, requestId, answer, version } = item;
    const atCard = !!item.confirmationId || item.search;
    show({ atCard, text: line, reply: '', phase: waiting });
    const input = line || OPENING_INPUT;
    const scope = { draftId, businessId, projectId, roundId, version };
    const result = await streamTurn({ kind: 'mentor', moduleId: draft.moduleId, sessionId, stepId, requestId,
      text: input, coach: scope, organizeAfter: true, answer }, io.request, turnId => {
      item.turnId = turnId;
      sessionStorage.setItem(key + ':pending', JSON.stringify(item));
    }, (reply, notes) => show({ atCard, text: line, reply, phase: notes ? '正在更新笔记…' : waiting }));
    if (!alive.current) return;
    show(previous => previous && { ...previous, phase: checking });
    const end = result.state === 'finished' ? result.last : undefined;
    const failure = result.state === 'refused' && result.status < 500 && result.status !== 408 ? result.code
      : end?.type === 'error' && end.code !== 'TURN_REQUEST_REPLAYED' ? end.code : undefined;
    const next = await restore(failure);
    if (next && item.confirmationId && end?.type === 'error' && end.code === 'TURN_REQUEST_REPLAYED' && end.turnId === item.turnId
      && next.current === stepId && !next.draft.snapshot.steps[stepId]?.valid && next.draft.snapshot.steps[stepId]?.version === version
      && next.log.last?.settlement !== 'pending' && recovery(next.log, item) === 'failed') return item.turnId;
    if (next && end?.type === 'result') {
      const capture = end.kindResult as { result?: string; discarded?: unknown[] } | undefined;
      if (!['applied', 'suggested'].includes(capture?.result ?? '') || capture?.discarded?.length)
        warn('回复已返回，笔记可能没有更新完整。请核对缺项，也可以手动填写。');
    }
  }

  const save = () => perform('正在保存笔记…', async ({ draft, stepId }) => {
    if (!edit || edit.version !== draft.snapshot.steps[stepId]?.version || !edit.text.trim() || edit.text.length > 400) return;
    const values = visibleStep(draft.information[stepId]).values;
    if (!Object.hasOwn(values, edit.field)) return;
    const updated = editedValue(values[edit.field]!, edit.text.trim());
    values[edit.field] = edit.defer ? { ...updated, status: 'deferred' } : updated;
    sessionStorage.setItem(key + ':edit', JSON.stringify({ ...edit, submitted: edit.requestId }));
    await io.save({ draftId, stepId, expectedVersion: edit.version, requestId: edit.requestId, values });
    const next = await restore();
    if (!next) return;
    warn(noteSaved(next, edit) ? '修改已保存。' : '未核对到刚才的修改，请对照最新笔记。');
  });

  function resolve(field: string, suggestion: CaptureSuggestion, action: 'accept' | 'ignore' | 'dismiss', source?: string) {
    if (edit) return;
    void perform('正在处理更新…', async ({ stepId: selectedStep, draft }) => {
      const stepId = source ?? selectedStep;
      const message = await resolveCaptureUpdate({ draftId, flush: async () => {}, resolve: io.resolve, refetch: async () => {
        const latest = (await read()).draft;
        if (fieldMeta(latest.information[stepId], field).suggestion && !sameVisibleStep(
          visibleStep(latest.information[stepId]), visibleStep(draft.information[stepId]))) throw new Error('changed');
        return { data: latest };
      } }, stepId, field, suggestion, action);
      if (await restore()) warn(message ? '更新已变化或处理结果未确定，请核对当前笔记。' : '已处理。');
    });
  }

  const confirm = (verify?: () => Promise<boolean>) => perform('正在确认这一步…', async ({ draft, stepId }) => {
    if (edit || !review(draft, stepId).ready) return;
    const version = draft.snapshot.steps[stepId]!;
    const slot = key + ':confirm:' + version.version + ':' + version.reviewVersion;
    const requestId = sessionStorage.getItem(slot) || crypto.randomUUID();
    sessionStorage.setItem(slot, requestId);
    const input = confirmation(draft, stepId, requestId);
    const body = stepBody(draft.information[stepId]!.schema, input.values);
    const problem = lengthProblem(draft, stepId, body);
    if (problem) return warn(problem);
    if (!io.confirm) return;
    if (verify && !await verify()) return warn('请重新核对对标来源后再确认。');
    const result = await io.confirm(input);
    if (!alive.current) return;
    if (!result.ok || !result.draft) {
      if (await restore()) warn('资料已变化，请核对最新笔记。');
      return;
    }
    const next = result.draft;
    const state = next.snapshot.steps[stepId];
    if (next.draftId !== draftId || next.sessionId !== sessionId || next.roundId !== roundId || next.projectId !== projectId
      || next.moduleId !== draft.moduleId || next.accountRevision || next.conversationDeleted || next.snapshot.state !== 'draft'
      || !next.stepConfirmation[stepId]?.stepConfirmed || !state?.valid || state.body !== body) throw new Error('changed');
    setData(current => current && { ...current, draft: next });
    sessionStorage.removeItem(slot);
  });
  return { data, published, openFailed, busy, text, write, edit, modify,
    problem: settling ? '费用仍在核对，请勿重复发送。' : typeof problem === 'string' ? problem : '',
    sendFailure: typeof problem === 'string' || settling ? undefined : problem,
    clearCardFailure,
    disabled, done, unsaved, live, send, save, resolve, confirm, sync, retryable, retry, canConfirm: !!io.confirm,
    blocked: blocked || settling,
    open: () => send(OPENING_INPUT, undefined, 'open') };
}
export type Session = ReturnType<typeof useInterview>;
