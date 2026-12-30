/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
import { z } from 'zod';
import { swallow } from '../../lib/swallow';
import type { TurnDatabase } from './db';
import type { TurnLimits } from './policy';

/*
 * CORE-PATH-V2 2.2 "充值后从断点继续": a turn paused for credits leaves nothing but its receipts, and they are enough. A resume goes
 * through the same turn again from the user's message: each model call answered by a receipt returns that completion, each paid
 * tool call answered by one takes its supplier results, without a request or a row, and the first call without a receipt is
 * the real next one. So what was done is neither done nor charged twice (the paused turn's receipts are carried, turn_resume_carry).
 * A free tool runs again; it costs nothing. A receipt finished by the recovery job's lookup holds no completion: the replay stops
 * there and that call is made for real.
 */
export const resumeRead = z.object({ kind: z.string(),
  limits: z.object({ model: z.number().int(), paidTools: z.number().int(), freeTools: z.number().int(), decisions: z.number().int() }),
  decided: z.boolean(), input: z.unknown(),
  calls: z.array(z.object({ seq: z.number().int(), callKind: z.enum(['model', 'tool']), toolName: z.string().nullable(),
    status: z.enum(['ok', 'unusable']), body: z.string().nullable() })) });
export type ResumeRead = z.infer<typeof resumeRead>;

/** Tools that run without a receipt (no row, no cost): a request for one is never "waiting for its result" at a pause. */
const FREE_TOOLS = new Set(['load_skill', 'read_source', 'read_skill_file', 'ask_question', 'list_image_templates', 'generate_image',
  'request_minutes', 'draft_profile_kit']);
const requestedPaidTool = (completion: string): boolean => {
  try {
    const calls = (JSON.parse(completion) as { choices?: Array<{ message?: { tool_calls?: Array<{ function?: { name?: string } }> } }> })
      .choices?.[0]?.message?.tool_calls ?? [];
    return calls.some(call => !FREE_TOOLS.has(call.function?.name ?? ''));
  } catch { return false; }
};

const completion = (body: string | null): string | null => {
  if (!body) return null;
  try { return Array.isArray((JSON.parse(body) as { choices?: unknown }).choices) ? body : null; } catch { return null; }
};

export const BENCHMARK_BATCH = 5;
export type StoredTool = { status: 'ok' | 'unusable'; results: unknown[] };
export class TurnReplay {
  private readonly models: string[] = [];
  /** 1 when the last replayed model reply asked for a paid tool whose result the replay does not hold: that request is replayed, so
   * it is not a model call this turn makes, and the tool it asked for is the next real call. Otherwise 0. */
  readonly replayedModels: number;
  private readonly tools: Array<{ name: string } & StoredTool> = [];
  constructor(calls: ResumeRead['calls']) {
    let waiting = false;
    for (const call of calls) {
      if (call.callKind === 'model') {
        const stored = completion(call.body);
        if (!stored) break;
        this.models.push(stored);
        waiting = requestedPaidTool(stored);
      } else {
        let results: unknown;
        try { results = JSON.parse(call.body ?? 'null'); } catch { results = null; }
        if (!Array.isArray(results) || !call.toolName) break;
        this.tools.push({ name: call.toolName, status: call.status, results });
        // A full benchmark row may be a checkpoint inside the same tool invocation.
        waiting = waiting && (call.toolName === 'benchmark_fetch' || call.toolName === 'benchmark_discover')
          && results.length >= BENCHMARK_BATCH;
      }
    }
    this.replayedModels = waiting ? 1 : 0;
  }
  // The session preparation only looks back one day. The authenticated pause chain
  // still owns its receipts after that window, until recovery actually closes it.
  benchmarkBatches(input?: unknown) {
    // An unpriced batch has no billing receipt. Its actual operation IDs and outcomes are
    // in the private pause input. Reuse them as evidence only, never as a charge or a call.
    const checkpoint = z.object({research:z.object({operations:z.array(z.unknown())})}).safeParse(input);
    const batches = this.tools.filter(t => t.name === 'benchmark_fetch' || t.name === 'benchmark_discover').map(t => t.results);
    if (checkpoint.success) batches.push(checkpoint.data.research.operations);
    return batches;
  }
  /** The stored answer of the next model call, or null: that call is real. */
  model(): string | null { return this.models.shift() ?? null; }
  /** The stored results of the next paid call of this tool, or null: that call is real. */
  tool(name: string): StoredTool | null {
    if (this.tools[0]?.name !== name) return null;
    const { status, results } = this.tools.shift()!;
    return { status, results };
  }
}

/** The limits of a resumed turn: what the paused one has left, and every tool return still has its model call (turnPolicy's rule). */
export function resumeLimits(full: TurnLimits, left: ResumeRead['limits'], otherModelCalls = 0, replayedModels = 0): TurnLimits {
  // The turn's first model call is real unless its receipt answers it; a tool return needs one more real call either way.
  const room = Math.max(left.model - otherModelCalls - (replayedModels ? 0 : 1), 0);
  // Complete a replayed benchmark before offering another free tool. Leave the organizer's call untouched.
  const pendingBatch = replayedModels && full.toolRows && left.paidTools > 0 && room > 0 ? 1 : 0;
  const freeTools = Math.min(full.freeTools, Math.max(left.freeTools, 0), room - pendingBatch);
  const paidTools = Math.min(full.paidTools, Math.max(left.paidTools, 0), room - freeTools);
  return { model: (replayedModels ? 0 : 1) + paidTools + freeTools + otherModelCalls, paidTools, freeTools,
    decisions: Math.min(full.decisions, Math.max(left.decisions, 0)), ...(replayedModels ? { replayedModels } : {}) };
}

// Only the writer of this pause may conclude that the envelope is missing. A failed read,
// a competing resume or a lost acknowledgement is not proof. turn_pause_save is idempotent.
export async function saveCoachPause(db: Pick<TurnDatabase, 'pauseSave' | 'resumeRead' | 'close'>,
  data: Parameters<TurnDatabase['pauseSave']>[0] & { sessionId: string }, research?: Record<string, unknown>) {
  const { actorId, turnId, sessionId, input } = data;
  const save = () => swallow('turn_pause_save_failed', db.pauseSave({ actorId, turnId, input }), false, { category: 'ai' });
  if (await save() || await save()) return false;
  const verify = () => swallow('turn_pause_verify_failed', db.resumeRead({ actorId, turnId, sessionId }, true), null, { category: 'ai' });
  let read = await verify();
  for (const delay of [150, 600]) {
    if (read) break;
    await new Promise(resolve => setTimeout(resolve, delay));
    read = await verify();
  }
  if (read?.kind !== 'mentor' || read.input !== null) return false;
  return !!await swallow('turn_close_failed', db.close({ actorId, turnId, kind: 'expired', messages: [],
    ...(research ? { kindResult: { research } } : {}), delivered: false, refundAll: true, failureCode: 'resume_input_lost' }), null, { category: 'ai' });
}
