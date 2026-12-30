/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
import { readAgentTurnBody } from '@repo/api/src/shared/agentTurn';
import { isOpeningInput, CHECKLIST_UPDATED_INPUT } from '@repo/api/src/shared/opcQuestions';
import { STEP_SUMMARY_INPUT } from '../../../../../../packages/api/src/shared/opcStepSummary';
import { readTurnView, turnHistory } from '@/components/opc/positioning-report/mentor-turn-path';
import { runTurn } from '@/lib/turn-stream';

const choiceKey = (id: string) => id.slice(0, 9) + id.slice(13);

export async function conversation(sessionId: string, roundId: string, stepId: string, request: typeof fetch) {
  let denied = false;
  const view = await readTurnView(sessionId, async (url, init) => {
    const response = await request(url + '&coach=1', init);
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
  return { messages, card, choiceSent, active: view.activeTurn, last: view.lastTurn };
}

export type Log = Awaited<ReturnType<typeof conversation>>;
export type Pending = { preview?: string; confirmationId?: string; search?: boolean; requestId: string; text: string; turnId?: number; version: number;
  answer?: { sourceSeq: number; optionIndex?: number } };
export function recovery(log: Log, pending?: Pending) {
  if (log.active) return log.active.state === 'paused' ? 'paused' : 'running';
  if (!pending) return 'idle';
  if (pending.confirmationId && log.choiceSent(pending.confirmationId)) return 'saved';
  if (log.messages.some(m => m.requests.includes(pending.requestId))) return 'saved';
  if (pending.turnId && log.last) {
    if (log.last.failureCode === 'resumed') return 'unknown';
    if (log.last.turnId === pending.turnId && log.last.closeKind !== 'completed'
      && (log.last.failureCode || log.last.closeKind === 'interrupted' || log.last.closeKind === 'failed')) return 'failed';
    if (log.last.turnId > pending.turnId) return 'failed';
  }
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
