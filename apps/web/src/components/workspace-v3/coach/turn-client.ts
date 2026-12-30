/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
import { readAgentTurnBody } from '@repo/api/src/shared/agentTurn';
import { isOpeningInput, CHECKLIST_UPDATED_INPUT } from '@repo/api/src/shared/opcQuestions';
import { STEP_SUMMARY_INPUT } from '../../../../../../packages/api/src/shared/opcStepSummary';
import { readTurnView, turnHistory } from '@/components/opc/positioning-report/mentor-turn-path';
import { runTurn } from '@/lib/turn-stream';

const choiceKey = (id: string) => id.slice(0, 9) + id.slice(13);

export async function conversation(sessionId: string, roundId: string, stepId: string, request: typeof fetch,
  match?: { businessId:string; draftId:string; projectId:string; moduleId:string; stepId:string;
    rootRequestId:string; version:number; confirmationId?:string; knownTurnId?:number }) {
  const lookup = match ? '&match=' + encodeURIComponent(JSON.stringify({ ...match, roundId })) : '';
  let denied = false;
  const view = await readTurnView(sessionId, async (url, init) => {
    const response = await request(url + '&coach=1' + lookup, init);
    // Even a denial on page two invalidates the first page.
    denied = [401,403,404,410].includes(response.status);
    if (!response.ok) throw new Error('unavailable');
    return response;
  });
  if (denied) throw new Error('denied');
  if (!view) throw new Error('unavailable');
  const { turns, executions } = turnHistory(view);
  const ids = new Set(turns.filter(t => t.roundId === roundId && t.stepId === stepId).map(t => t.executionId));
  const messages = executions.filter(e => ids.has(e.executionId) && e.body).map(e => {
    const input = e.input ?? '';
    const own = !isOpeningInput(input) && !input.startsWith(CHECKLIST_UPDATED_INPUT) && input !== STEP_SUMMARY_INPUT;
    return { seq: e.replySeq!, text: own ? input : '', requests: e.requestIds ?? [], ...readAgentTurnBody(e.body) };
  });
  const latest = messages.at(-1);
  const card = latest?.card && latest.seq === view.messages.at(-1)?.seq ? { value: latest.card, sourceSeq: latest.seq } : null;
  const inRound = new Set(turns.filter(t => t.roundId === roundId).map(t => t.executionId));
  const sent = new Set(executions.filter(e => inRound.has(e.executionId) && e.body).flatMap(e => e.requestIds ?? []));
  const choices = new Set([...sent].map(choiceKey));
  const choiceSent = (id: string) => choices.has(choiceKey(id));
  return { messages, card, choiceSent, active: view.activeTurn, last: view.lastTurn, matched: view.matchedClose };
}

export type Log = Awaited<ReturnType<typeof conversation>>;
export type Pending = { stepId?: string; refusedTurn?: number; preview?: string; confirmationId?: string; search?: boolean; requestId: string; text: string;
  turnId?: number; version: number;
  answer?: { sourceSeq: number; optionIndex?: number } };
export function recovery(log: Log, pending?: Pending) {
  if (log.active) return log.active.state === 'paused' ? 'paused' : 'running';
  if (!pending) return 'idle';
  if (pending.confirmationId && log.choiceSent(pending.confirmationId)) return 'saved';
  if (log.messages.some(m => m.requests.includes(pending.requestId))) return 'saved';
  if (log.matched) {
    if (log.matched.rootRequestId !== pending.requestId || log.matched.failureCode === 'resumed') return 'unknown';
    if (log.matched.delivered && log.matched.closeKind === 'completed') return 'saved';
    return !log.matched.delivered && ['failed','interrupted','expired'].includes(log.matched.closeKind) ? 'failed' : 'unknown';
  }
  // A scoped lookup that found no exact chain overrides the older last-turn fallback.
  if (log.matched === null) return 'unknown';
  const last = log.last;
  // A terminal error on this exact stream plus a later saved exchange proves the
  // original turn is over. A missing opened event or an unrelated close does not.
  if (pending.turnId && pending.refusedTurn === pending.turnId && last && last.turnId > pending.turnId
    && (pending.confirmationId || (last.closeKind === 'completed' && !last.rootRequestId))) return 'failed';
  if (last && last.failureCode !== 'resumed' && last.closeKind !== 'completed'
    && (last.rootRequestId ? last.rootRequestId === pending.requestId : last.turnId === pending.turnId)
    && (last.failureCode || last.closeKind === 'interrupted' || last.closeKind === 'failed')) return 'failed';
  return 'unknown';
}

export function streamTurn(body: unknown, request: typeof fetch, opened: (id: number) => void,
  display: (text: string, notes: boolean) => void) {
  let text = '';
  return runTurn(body, event => {
    if (event.type === 'opened') opened(event.turnId);
    if (event.type === 'text') display(text += event.delta, false);
    if (event.type === 'step' && event.id === 'notes') display(text, true);
  }, { fetch: request });
}
