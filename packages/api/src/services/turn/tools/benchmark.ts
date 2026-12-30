/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
import { createHash, randomUUID } from 'node:crypto';
import type { SupabaseClient } from '@supabase/supabase-js';
import type { ResearchTurnEvent } from '../../../shared/researchTurn';
import { decimal } from '../provider/decimal';
import type { ToolCallPolicy } from '../provider/toolBilling';
import { platformSecretReader, type SecretReader } from '../../research/runtime/secrets';
import { sharedProfileCache } from '../../research/runtime/profileCache';
import { TURN_BILLING_RUN } from '../../research/runtime/store';
import type { SubcallContext, VendorCalls } from '../../research/runtime/subcall';
import type { ResearchToolContext } from '../../research/runtime/toolContext';
import { toolEnvelope } from '../../research/tools/envelope';
import type { ResearchToolName } from '../../research/tools/names';
import { callFirecrawl } from '../../research/vendors/firecrawl';
import { DEFAULT_TIMEOUT_MS } from '../../research/vendors/http';
import { callParallel } from '../../research/vendors/parallel';
import { callTikhub } from '../../research/vendors/tikhub';
import type { ResearchVendor } from '../../research/vendors/types';
import { admitResearchTurn, researchToolBytes } from '../research/researchAdmission';
import { fastSearchOnly, researchRuntimeTools } from '../research/researchRuntimeTool';
import { frozenResearchConfig, RESEARCH_RESULT_RESERVE_BYTES, type FrozenResearchTurn } from '../research/researchTurn';
import type { RuntimeTool } from '../agent/runner';
import type { ConfigurationRows } from '../settings/settingsRows';
import { BENCHMARK_BATCH as BATCH } from '../resume';
import { TurnStop } from '../call';
import { acquireSlot, type CounterStore } from '../limiter';
import { operationsOnly, turnResearchStore, type PreparedResearch } from './benchmarkStore';
import { openToolRow, ToolLimitReached, type ToolRow } from './meter';
import { MAX_TOOL_DEFINITIONS, paidToolBounds, PRODUCTION } from './plan';
import { MIN_SUPPLIER_MS, SUPPLIER_SLOT_WAIT_MS, VENDOR_CONCURRENCY } from './suppliers';
import type { ToolCallDeps } from './types';

/*
 * CORE-PATH-V2 V2-5c (Owner 10-30 option A): the positioning benchmark tools on the turn core. The flow is the old code
 * (discovery.ts, benchmarkFetch.ts, researchRuntimeTool.ts) over a store that writes nothing until turn_close (benchmarkStore.ts).
 * One tool call (the old single research slot, one model continuation) settles in batches: a receipt row every BATCH subcalls, whose
 * raw body keeps the batch's operations, so a crash loses at most one batch of paid lookups and the next turn reuses the rest.
 * The keys are read on the first subcall, so a turn that makes none adds no round trip.
 */
const REQUIRED = ['propose_keywords', 'benchmark_discover', 'propose_more_candidates', 'benchmark_fetch'] as const;
/** No subcall, no row: the model continuation that reads their result is already one of the turn's M. */
const FREE: readonly string[] = ['propose_keywords', 'propose_more_candidates'];
/** A finished round is not searched again (its lookups were paid for): the model is pointed at its card instead. */
const ROUND_FINISHED = toolEnvelope({ status: 'ok', reason: 'ROUND_ALREADY_COMPLETED',
  nextStep: '这一轮已经搜完，候选卡已经给过用户。请用户在卡上确认；要更多候选用 propose_more_candidates，要换方向就提新的关键词。' });
const LOOKUP_MS = 30_000;
/** Rows of the one paid tool call: the largest configurable allowance (RUN_MAX_CALLS - 3 = 29) in batches. */
export const BENCHMARK_ROWS = 6;
const sha256 = (text: string) => createHash('sha256').update(text).digest('hex');

export type MentorResearch = { research: FrozenResearchTurn; tools: ResearchToolName[]; policies: ToolCallPolicy[] };
export type BenchmarkDeps = { readKey?: SecretReader; vendors?: VendorCalls };

export async function planMentorResearch(input: { admin: SupabaseClient; configuration: Promise<ConfigurationRows>;
  modelCalls: number; modelMultiplier: string; now?: () => Date }): Promise<MentorResearch | null> {
  // Capacity needs the turn's text, read at turn_open: mentor.ts checks it there with benchmarkToolBytes.
  return admitResearchTurn({ admin: input.admin, real: PRODUCTION, configuration: input.configuration, modelCalls: input.modelCalls,
    offeredTools: 0, maxTools: MAX_TOOL_DEFINITIONS, defaultMultiplier: input.modelMultiplier, runMultiplier: input.modelMultiplier,
    deadline: new Date((input.now?.() ?? new Date()).getTime() + 3_600_000).toISOString(), fits: () => true,
    ...(input.now ? { now: input.now } : {}) });
}

/** Whether the turn has these tools (default: the whole benchmark flow). */
export const benchmarkReady = (research: MentorResearch | null, names: readonly ResearchToolName[] = REQUIRED) =>
  research !== null && names.every(name => research.tools.includes(name));

/** The definitions on the request plus one result and the reply after it. */
export const benchmarkToolBytes = (research: MentorResearch) => RESEARCH_RESULT_RESERVE_BYTES
  + researchToolBytes(research.tools, fastSearchOnly(frozenResearchConfig(research.research)));

/** The bounds the turn freezes: one per receipt row, each a whole batch at the highest route price. */
export const mentorResearchBounds = (research: MentorResearch, modelMultiplier: string): string[] =>
  paidToolBounds(research.policies, BENCHMARK_ROWS, BATCH * BENCHMARK_ROWS, modelMultiplier);
const highestMultiplier = (policies: readonly ToolCallPolicy[]) =>
  policies.reduce((max, p) => decimal(p.multiplier) > decimal(max) ? p.multiplier : max, policies[0]!.multiplier);

type Journal = NonNullable<ReturnType<ReturnType<typeof turnResearchStore>['journal']>>;
type Checkpoint = Journal & { spent?: number; ceiling?: number; completedTool?: { name: string; output: string } };

export type BenchmarkToolsInput = { manualContinuation?: boolean; executionId?: string; paused?: unknown;
  research: MentorResearch; prepared: PreparedResearch; refreshId?: string; deps?: BenchmarkDeps; admin: SupabaseClient;
  slots: CounterStore; calls: ToolCallDeps; actorId: string; sessionId: string; requestId: string; text: string; deadline: number;
  emit: (event: ResearchTurnEvent) => void;
  /** The user declined profile links in this conversation (mentorInput.ts profileLinksDeclined). */
  linksDeclined?: boolean;
  /** The keyword card is held back this turn (fixedQuestions.ts keywordCardHeld): the host text the coach gets instead. */
  keywordsHeld?: string;
  /** The one-switch pause and the call limits for this call's subcalls; throws TurnStop to refuse. */
  callGate: (subcalls: number) => Promise<void>;
  onStop: (stop: TurnStop) => void };

const REAL_VENDORS: VendorCalls = { tikhub: callTikhub, parallel: callParallel, firecrawl: callFirecrawl };

export function turnBenchmarkTools(input: BenchmarkToolsInput) {
  const { research: { research, tools: names, policies } } = input;
  // Only the authenticated server pause envelope supplies this checkpoint. Replay ids stay
  // stable, but the SQL continuation marker must name this turn, not the one closed as resumed.
  const prior = (input.paused as { research?: Checkpoint } | undefined)?.research;
  const executionId = input.executionId ?? input.requestId;
  let ceiling = Math.min(research.subcalls, prior?.ceiling ?? research.subcalls);
  let spent = prior?.spent ?? prior?.operations.filter(o => o.result?.outcome !== 'not_sent').length ?? 0;
  let completedTool = prior?.completedTool;
  const scope = { userId: input.actorId, sessionId: input.sessionId, executionId: input.requestId };
  const turnStore = turnResearchStore({ actorId: input.actorId, sessionId: input.sessionId, requestId: input.requestId, text: input.text,
    async readPrior(id) {
      const { data, error } = await input.admin.rpc('research_runtime_read',
        { a: input.actorId, s: input.sessionId, e: null, p_kind: 'operation', p_id: id });
      if (error || data === undefined) throw new Error('RESEARCH_STATE_UNAVAILABLE');
      return data;
    },
    prepared: input.prepared, ...(input.refreshId ? { refreshId: input.refreshId } : {}) });
  const { store } = turnStore;
  const left = () => input.deadline - Date.now();
  const multiplier = highestMultiplier(policies);
  const [rowUpper] = paidToolBounds(policies, BENCHMARK_ROWS, BATCH * BENCHMARK_ROWS, multiplier);
  let row: ToolRow | undefined, rows = 0, active = { name: '', args: '' }, vendor: ResearchVendor = 'tikhub';
  let release: (() => Promise<void>) | undefined, reported = turnStore.operations().length;
  // Each receipt keeps the operations settled since the last one.
  const settle = async () => {
    if (!row) return;
    const open = row; row = undefined;
    const operations = turnStore.operations();
    await open.settle(operations.slice(reported));
    reported = operations.length;
  };
  const held = async <T>(send: () => Promise<T>) => { try { return await send(); } finally { await release?.(); release = undefined; } };
  const real = input.deps?.vendors ?? REAL_VENDORS;
  const vendors: VendorCalls = { tikhub: (call, deps) => held(() => real.tikhub(active.name === 'benchmark_discover'
    ? { ...call, includeChannel: true } : call, deps)), parallel: (...a) => held(() => real.parallel(...a)),
    firecrawl: (...a) => held(() => real.firecrawl(...a)) };
  const readKey = input.deps?.readKey ?? platformSecretReader(input.admin);
  const keys = new Map<ResearchVendor, Promise<string | null>>();
  const subcall: SubcallContext = {
    onSupplierDispatch: () => { spent++; },
    policies, evidence: store.evidence(), phase: research.phase, vendors,
    secrets: name => { const key = keys.get(name) ?? readKey(name); keys.set(name, key); return key; },
    // The in-flight slot below is the supplier limit of this path (suppliers.ts).
    rateCounter: async () => true,
    nextSequence: () => 0,
    newId: () => { throw new Error('RESEARCH_OPERATION_ID_REQUIRED'); },
    billing: { runId: TURN_BILLING_RUN,
      // begin before anything is sent (2.5.2): the row of this batch opens with its first subcall.
      async claim() {
        if (!row) {
          row = await openToolRow(input.calls, { toolName: active.name, requestHash: sha256(`${active.args}:${++rows}`), upperUsd: rowUpper!, multiplier });
        }
        return { state: 'claimed', callId: randomUUID(), token: randomUUID() };
      },
      dispatch: async () => true,
      async record() {
        if (row && row.receipts.length >= BATCH) await settle();
        return { accountClosed: false, contentDeleted: false };
      } },
    timeoutMs: () => Math.min(DEFAULT_TIMEOUT_MS, Math.floor(left())),
    // A supplier slot, taken last: with none (or no time) nothing is sent and the subcall is free.
    beforeSend: async () => {
      if (spent >= ceiling || left() < MIN_SUPPLIER_MS) return false;
      try { release = await acquireSlot(input.slots, `vendor:${vendor}`, { limit: VENDOR_CONCURRENCY[vendor], waitMs: SUPPLIER_SLOT_WAIT_MS }); }
      catch { return false; }
      return true;
    },
    onResult: (result, evidence, display) => {
      const policy = policies.find(p => p.provider === result.vendor && p.model === `${result.vendor}:${result.route}`);
      row?.add({ result, costUsd: evidence.toolOutcome === 'unknown' ? null : evidence.cost, multiplier: policy?.multiplier ?? '1',
        ...(display ? { display } : {}) });
    },
  };
  const profileCache = sharedProfileCache();
  const ctx: ResearchToolContext = { manualContinuation: !!input.manualContinuation,
    scope, executionId: input.requestId, config: frozenResearchConfig(research), store, subcall,
    emit: event => { if (event.type === 'research_call') vendor = event.dataKind === 'web_search' ? 'parallel'
      : event.dataKind === 'web_fetch' ? 'firecrawl' : 'tikhub'; input.emit(event); },
    now: () => new Date(), lookupTime: () => left() >= MIN_SUPPLIER_MS + LOOKUP_MS, ...(profileCache ? { profileCache } : {}),
    ...(input.linksDeclined ? { linksDeclined: true } : {}) };
  let used = false;
  const runtime = researchRuntimeTools(ctx, names, { roundEvidence: turnStore.roundEvidence,
    usedSubcalls: async () => research.subcalls - ceiling + spent });
  const tools: RuntimeTool[] = runtime.map(tool => ({ ...tool, async execute(args, callId) {
    if (used) return toolEnvelope({ status: 'budget_exhausted', reason: 'REPLY_CALL_LIMIT' });
    used = true;
    if (tool.name === 'propose_keywords' && input.keywordsHeld) {
      return toolEnvelope({ status: 'not_confirmed', reason: 'KEYWORDS_NOT_YET', nextStep: input.keywordsHeld });
    }
    try {
      if (tool.name === 'benchmark_discover' && turnStore.finishedRound(args)) return ROUND_FINISHED;
      if (FREE.includes(tool.name)) return await tool.execute(args, callId);
      if (completedTool?.name === tool.name) {
        for (const d of prior?.discoveries ?? []) {
          if (d.state === 'running' && d.cursor.continueFrom) input.emit({ type: 'research_continue', discoveryId: d.id });
        }
        return completedTool.output;
      }
      // A deployment can set a lower discovery cap. Keep it across every top-up, too.
      if (tool.name === 'benchmark_discover') ceiling = Math.min(ceiling, research.discoverSubcalls);
      const left = Math.max(0, ceiling - spent);
      if (left) await input.callGate(left);
      active = { name: tool.name, args: JSON.stringify({ name: tool.name, args }) };
      try {
        const output = await tool.execute(args, callId);
        completedTool = { name: tool.name, output };
        return output;
      }
      finally { await settle(); }
    } catch (error) {
      if (error instanceof TurnStop) { input.onStop(error); throw error; }
      if (error instanceof ToolLimitReached) return toolEnvelope({ status: 'budget_exhausted', reason: 'REPLY_CALL_LIMIT' });
      return toolEnvelope({ status: 'unavailable', reason: 'RESEARCH_STATE_UNAVAILABLE' });
    }
  } }));
  const journal = () => {
    const saved = prior?.completedTool ? prior : turnStore.journal();
    if (!saved) return;
    const discoveries = saved.discoveries.map(d => {
      if (d.state !== 'running' || !d.cursor.continueFrom) return d;
      const executions = Array.isArray(d.cursor.executions) ? d.cursor.executions.map(id =>
        id === d.cursor.continueFrom ? executionId : id) : [executionId];
      return { ...d, cursor: { ...d.cursor, executions, continueFrom: executionId } };
    });
    return { ...saved, discoveries };
  };
  return { tools, journal, undelivered: () => operationsOnly(journal()), checkpoint: () => {
    const made = journal();
    return made && { ...made, spent, ceiling, completedTool };
  } };
}
