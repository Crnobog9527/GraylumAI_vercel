/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
import { useCallback, useEffect, useRef, useState } from 'react';
import { OPENING_INPUT, openingRequestId, nextChoiceAttempt } from '@repo/api/src/shared/opcQuestions';
import { editedValue, fieldMeta, sameVisibleStep, stepBody, visibleStep, type CaptureSuggestion } from '@/components/opc/capture-state';
import { openingReason, sendReason } from './send-notices';
import { statusOf } from '@/trpc/read-retry';
import { resolveCaptureUpdate } from '@/hooks/use-capture-resolve';
import { conversation, recovery, streamTurn, type Log, type Pending } from './turn-client';
import { lengthProblem, confirmation, matches, review, type CoachIO, type Draft, type Identity } from './model';

type Loaded = { current: string; draft: Draft; stepId: string; log: Log };
export type Edit = { field: string; text: string; version: number; defer: boolean; requestId: string };
function revised(pause: NonNullable<NonNullable<Log['active']>['coachPause']>, draft: Draft) {
  const { revision } = pause;
  const { steps } = draft.snapshot;
  return revision && (steps[pause.stepId]?.reviewVersion !== revision.reviewVersion ||
    Object.entries(revision.upstream).some(([id, version]) => steps[id]?.version !== version));
}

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
const parse = <T,>(key: string): T | undefined => {
  const value = sessionStorage.getItem(key);
  return value ? JSON.parse(value) : undefined;
};

export function useInterview(id: Identity, io: CoachIO, selected?: string) {
  const { draftId, businessId, sessionId, roundId, actor, projectId } = id;
  const key = ['coach', actor, businessId, draftId, projectId, roundId, sessionId, selected].filter(Boolean).join(':');
  const retryKey = ['coach', actor, businessId, draftId, projectId, roundId, sessionId, 'choices'].join(':');
  const [openFailed, allowFirstMessage] = useState('');
  const [published, setPublished] = useState(false);
  const [data, setData] = useState<Loaded>();
  const [problem, warn] = useState<string | { atCard: boolean; text: string; preview?: string; lastSeq?: number }>('');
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
    if (edit) warn('');
    change(value);
    try {
      if (value) sessionStorage.setItem(key + ':edit', JSON.stringify(value));
      else sessionStorage.removeItem(key + ':edit');
    } catch { warn('浏览器无法保留修改，请先复制输入。'); }
  }

  const rememberPause = useCallback((active: Log['active'], stepId: string) => {
    const pause = active?.coachPause;
    // Attach the missing opened event before a repair can close this exact request.
    const item = pending.current;
    if (alive.current && active?.kind === 'mentor' && active.state === 'paused' && active.pauseReason === 'waiting_credits'
      && item && pause?.requestId === item.requestId && active.turnId >= (item.turnId ?? 0)) {
      item.turnId = active.turnId;
      if (pause.stepId === stepId) item.preview = pause.preview;
      sessionStorage.setItem(key + ':pending', JSON.stringify(item));
    }
  }, [key]);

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
    const readLog = () => {
      const item = pending.current;
      return conversation(sessionId, roundId, stepId, io.request, item && {
        businessId, draftId, projectId, moduleId:gate.moduleId, stepId:item.stepId ?? stepId,
        rootRequestId:item.requestId, version:item.version, knownTurnId:item.turnId, confirmationId:item.confirmationId,
      });
    };
    let log = await readLog();
    const draft = await io.read(draftId);
    if (draft.draftId !== draftId || draft.sessionId !== sessionId || draft.projectId !== projectId || draft.roundId !== roundId
      || draft.conversationDeleted || draft.snapshot.state !== 'draft') throw new Error('denied');
    if (!matches({ actor, businessId, draftId, sessionId, roundId, projectId }, gate, draft)) throw new Error('changed');
    if (stepId !== gate.stepId && !draft.snapshot.steps[stepId]?.valid
      && (!gate.stepIds || gate.stepIds.indexOf(gate.stepId) < 0 || gate.stepIds.indexOf(stepId) < gate.stepIds.indexOf(gate.stepId)))
      throw new Error('changed');
    // The write may have committed while its response or the follow-up close was lost.
    // Never resume or send here. The server verifies the frozen scope and the current version again.
    const active = log.active;
    const pause = active?.coachPause;
    const oldStep = pause && draft.snapshot.steps[pause.stepId];
    rememberPause(active, stepId);
    if (active?.state === 'paused' && pause && oldStep &&
      (revised(pause, draft) || pause.stepId !== gate.stepId || oldStep.valid || oldStep.version > pause.version)) {
      const coach = { businessId, draftId, projectId, roundId, moduleId: draft.moduleId, stepId: pause.stepId, version: pause.version };
      await io.request('/api/turn', { method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ kind: 'finishChangedCoach', sessionId, turnId: active.turnId, coach }) }).catch(() => undefined);
      log = await readLog();
    }
    if (log.card && (gate.stepId !== stepId || !gate.bound.openQuestions.includes(log.card.value.question) || review(draft, stepId).ready))
      log.card = null;
    return { draft, stepId, log, current: gate.stepId };
  }, [io, actor, businessId, draftId, sessionId, roundId, projectId, selected, rememberPause]);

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
      let p = pending.current;
      if (p?.turnId && next.log.active && next.log.active.turnId < p.turnId) next.log.active = null;
      setData(next);
      const { messages, matched } = next.log;
      const last = matched && matched.rootRequestId === p?.requestId ? matched : next.log.last;
      const lastSeq = messages.at(-1)?.seq;
      if (p && matched !== null && last?.rootRequestId === p.requestId && !next.log.active) p.turnId = last.turnId;
      // A different request may already occupy the session. Resolve only our proven
      // terminal result, keeping the current turn's own lock and pause controls.
      if (p && matched?.rootRequestId === p.requestId && next.log.active) {
        const terminal = recovery({ ...next.log, active:null }, p);
        if (terminal === 'saved' || terminal === 'failed') {
          if (terminal === 'failed') {
            if (p.confirmationId) sessionStorage.setItem(retryKey + ':' + p.confirmationId, nextChoiceAttempt(p.requestId));
            else if (!p.search && p.text && p.text !== words.current) write(words.current ? p.text + '\n' + words.current : p.text);
          }
          pending.current = p = undefined;
          sessionStorage.removeItem(key + ':pending');
          show(undefined);
        }
      }
      const state = recovery(next.log, p);
      // A stream error after opening cannot prove that the closing write succeeded.
      const unknown = state === 'unknown' && (!!p?.turnId || !failure);
      const canRetry = unknown && !!p && !p.turnId
        && next.current === next.stepId && !next.draft.snapshot.steps[next.stepId]?.valid;
      retryAllowed(canRetry, p?.confirmationId);
      const busy = state === 'running' || state === 'paused' || unknown;
      block(busy);
      if (state === 'paused' && next.log.active?.kind === 'mentor' && next.log.active.pauseReason === 'waiting_credits') {
        const pause = next.log.active.coachPause;
        const reply = pause?.stepId === next.stepId ? pause.preview : '';
        if (p && reply && !pause?.requestId) {
          p.preview = reply;
          sessionStorage.setItem(key + ':pending', JSON.stringify(p));
        }
        show(old => ({ atCard: !!(p?.confirmationId || p?.search), text: p?.text ?? '', phase: '',
          reply: pause ? reply : old?.reply || p?.preview || '' }));
        warn(failure && failure !== 'TURN_PAUSED_FOR_CREDITS' ? sendReason(failure, false) : '');
        return { ...next, recoveredNote };
      }
      if (busy) {
        if (p) show(previous => previous ?? { atCard: !!p.confirmationId || p.search, text: p.text, reply: p.preview ?? '', phase: checking });
        warn(state === 'paused' ? '本轮已暂停。未完成前不能再次发送。'
          : state === 'running' ? '教练还在回复，正在同步…'
          : canRetry && p?.confirmationId ? '还没确认选择是否发出。可以手动重试，不会重复扣费。'
          : '连接中断，尚未查到本次结果。不会自动重发。');
        return;
      }
      if (p) {
        if (state !== 'saved') {
          // A refusal before opening did not consume the request id.
          if (p.confirmationId && p.turnId && state === 'failed') {
            sessionStorage.setItem(retryKey + ':' + p.confirmationId, nextChoiceAttempt(p.requestId));
          }
          if (!p.confirmationId && !p.search && p.text && words.current !== p.text) {
            const unsent = words.current ? p.text + '\n' + words.current : p.text;
            write(unsent);
          }
          const stored = last && last.turnId === p.turnId
            ? last.failureCode : null;
          const code = (p.preview !== undefined && stored) || failure || stored || '';
          const atCard = !!(p.confirmationId || p.search);
          const reason = sendReason(code, !!p.turnId);
          // Another tab knows the original request id but never receives the hidden user input.
          const opening = !p.text && p.requestId === openingRequestId(draftId, roundId, next.stepId, 'coach');
          const text = atCard ? (p.search ? '续搜没成功。' : '选择没发成。') + reason
            : opening ? openingReason(code, reason) : reason;
          if (opening) {
            const hint = text === reason ? 'gate:' + code : '1';
            sessionStorage.setItem(key + ':openingFailed', hint);
            allowFirstMessage(hint);
          }
          warn({ atCard, text, lastSeq, preview: p.preview });
        } else warn('');
        pending.current = undefined;
        sessionStorage.removeItem(key + ':pending');
      } else if (recoveredNote) warn('修改已保存。');
      else warn(previous => {
        if (typeof previous === 'string' || previous.lastSeq !== lastSeq) return '';
        return previous;
      });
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
        } else {
          // A continuation may already have started. Do not offer the previous pause until verified.
          setData(old => old?.log.active?.state === 'paused' ? { ...old, log: { ...old.log, active: null } } : old);
          warn('暂时读不到最新资料。请重新核对，核对前不能发送或保存。');
        }
        block(true);
      }
    }
  }, [read, key, write, retryAllowed, retryKey, draftId, roundId]);

  const sync = useCallback(async () => {
    if (lock.current) return;
    lock.current = true;
    status('正在核对…');
    try { await restore(); } finally { lock.current = false; status(''); }
  }, [restore]);
  useEffect(() => {
    alive.current = true;
    try {
      allowFirstMessage(sessionStorage.getItem(key + ':openingFailed') ?? '');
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
  const atCard = blocked && !done && !!live?.atCard;
  const active = data?.log.active;
  const paused = active?.kind === 'mentor' && active.state === 'paused' && active.pauseReason === 'waiting_credits' ? active : null;
  const pause = paused?.coachPause;
  const changed = !!pause && (pause.stepId !== data?.stepId || revised(pause, data.draft)
    || pause.version !== data.draft.snapshot.steps[pause.stepId]?.version);
  const notesDisabled = !!busy || (blocked && !paused) || !data || (!!selected && selected !== data.current) || !!done;
  const disabled = notesDisabled || !!paused;
  const perform = async (label: string, work: (current: Loaded) => Promise<void>) => {
    if (!data || notesDisabled || lock.current) return;
    lock.current = true;
    status(label);
    warn('');
    try { await work(data); }
    catch {
      const latest = await restore();
      if (latest && !latest.recoveredNote && !latest.draft.stepConfirmation[latest.stepId]?.stepConfirmed)
        warn('未能核对操作结果，输入仍保留。');
    } finally { lock.current = false; status(''); }
  };

  function send(raw: string, optionIndex?: number, action: 'reply' | 'open' | 'ask' | 'search' = 'reply', confirmationId?: string) {
    const input = raw.trim();
    const opening = action === 'open';
    if (disabled || edit || !input || pending.current) return;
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
      const line = opening ? '' : raw;
      const answer = action === 'reply' && log.card ? { sourceSeq: log.card.sourceSeq, optionIndex } : undefined;
      let item: Pending = { stepId, confirmationId, search: action === 'search', requestId, text: line,
        version: draft.snapshot.steps[stepId]!.version, answer };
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

  async function resume() {
    if (!data || !paused || !pause || changed || edit || notesDisabled || lock.current) return;
    const { draft, stepId } = data;
    lock.current = true;
    status('正在继续这一轮…');
    warn('');
    try {
      const coach = { businessId, draftId, projectId, roundId, stepId, moduleId: draft.moduleId, version: draft.snapshot.steps[stepId]!.version };
      // Only resume this specific pause. The root request remains in storage until its reply is saved.
      const requestId = crypto.randomUUID();
      const item: Pending = pending.current ?? { stepId, requestId: pause.requestId ?? requestId, text: '', version: pause.version };
      const track = (turnId: number) => {
        if (pending.current && pause.requestId && item.requestId !== pause.requestId) return;
        pending.current = { ...item, turnId, preview: pause.preview };
        sessionStorage.setItem(key + ':pending', JSON.stringify(pending.current));
      };
      track(paused.turnId);
      const result = await streamTurn({ kind: 'resume', sessionId, coach, resumeOf: paused.turnId, requestId },
        io.request, track, (reply, notes) => show(old => old && { ...old, reply: reply || old.reply, phase: notes ? '正在更新笔记…' : waiting }));
      const code = result.state === 'refused' ? result.code :
        result.state === 'finished' && result.last.type === 'error' ? result.last.code : undefined;
      await restore(code);
    } finally { lock.current = false; status(''); }
  }

  async function retry() {
    if (!retryable || !pending.current || lock.current || !data || done) return;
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
    const input = line.trim() || OPENING_INPUT;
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
    if (end?.type === 'error' && end.turnId && end.turnId === item.turnId
      && ((failure && failure !== 'TURN_PAUSED_FOR_CREDITS') || (item.confirmationId && end.code === 'TURN_REQUEST_REPLAYED'))) {
      item.refusedTurn = end.turnId;
      sessionStorage.setItem(key + ':pending', JSON.stringify(item));
    }
    // The replay event names the root. Recovery may advance item.turnId to the
    // final continuation, whose failure must also predate this click.
    const replayed = end?.type === 'error' && end.code === 'TURN_REQUEST_REPLAYED' && end.turnId && end.turnId === item.turnId;
    const next = await restore(failure);
    if (next && item.confirmationId && replayed
      && next.current === stepId && !next.draft.snapshot.steps[stepId]?.valid && next.draft.snapshot.steps[stepId]?.version === version
      && recovery(next.log, item) === 'failed') return item.turnId;
    if (next && end?.type === 'result') {
      const capture = end.kindResult as { result?: string; discarded?: unknown[] } | undefined;
      if (!['applied', 'suggested'].includes(capture?.result ?? '') || capture?.discarded?.length)
        warn('回复已返回，笔记可能没有更新完整。请核对缺项，也可以手动填写。');
    }
  }

  // Another tab can start a new pause while this editor is open. Show that specific pause
  // before accepting a write. The conditional reminder also covers a pause during the write.
  async function samePause() {
    const fresh = await conversation(sessionId, roundId, data!.stepId, io.request);
    if (!alive.current) return false;
    rememberPause(fresh.active, data!.stepId);
    if (fresh.active?.turnId === paused?.turnId && fresh.active?.state === paused?.state) return true;
    await restore();
    return false;
  }

  const save = () => perform('正在保存笔记…', async ({ draft, stepId }) => {
    if (!edit || edit.version !== draft.snapshot.steps[stepId]?.version || !edit.text.trim() || edit.text.length > 400) return;
    const values = visibleStep(draft.information[stepId]).values;
    if (!Object.hasOwn(values, edit.field)) return;
    const updated = editedValue(values[edit.field]!, edit.text.trim());
    values[edit.field] = edit.defer ? { ...updated, status: 'deferred' } : updated;
    if (!await samePause()) return;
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
      if (action === 'accept' && !await samePause()) return;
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
    if (!await samePause()) return;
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
    if (paused) await restore();
    else setData(current => current && { ...current, draft: next });
    sessionStorage.removeItem(slot);
  });
  const gateReason = openFailed.startsWith('gate:') ? sendReason(openFailed.slice(5), false) : '';
  return { data, published, openFailed, gateReason, busy, text, write, edit, modify,
    atCard, problem: typeof problem === 'string' ? problem : '',
    sendFailure: typeof problem === 'string' ? undefined : problem,
    clearCardFailure,
    disabled, notesDisabled, paused, changed, resume, done, unsaved, live, send, save, resolve, confirm, sync, retryable, retry, canConfirm: !!io.confirm,
    blocked,
    open: () => send(OPENING_INPUT, undefined, 'open') };
}
export type Session = ReturnType<typeof useInterview>;
