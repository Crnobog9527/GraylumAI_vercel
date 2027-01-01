/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
import { resumeRead } from './resume';
import { z } from 'zod';
import type { SupabaseClient } from '@supabase/supabase-js';
import { notifyOwner, OWNER_ALERT_TURN_BUDGET_MS } from '../ownerAlerts/notify';
import { storable } from './storableText';

/*
 * CORE-PATH-V2 (docs/launch/tasks/CORE-PATH-V2.md 2.2, 2.5.2, 3.3.2 item 5): the only database calls of a turn.
 * A turn writes three ways: turn_open, the call lifecycle (turn_call_begin / turn_call_identity / turn_call_record) and
 * turn_close (0421). They all go to the write client. The read client is the seam for a read replica (history pages, credit
 * records, reports); today both point at the primary database, and a replica is a configuration change only.
 */
export type TurnClients = { write: Pick<SupabaseClient, 'rpc'>; read: Pick<SupabaseClient, 'rpc' | 'from'> };
export function turnClients(primary: SupabaseClient, replica?: SupabaseClient): TurnClients {
  return { write: primary, read: replica ?? primary };
}

const tombstones = z.object({ sessionTombstoned: z.boolean(), accountErasing: z.boolean(), voiceSourceRevoked: z.boolean() });
export type Tombstones = z.infer<typeof tombstones>;
export const tombstoned = (t: Tombstones) => t.sessionTombstoned || t.accountErasing || t.voiceSourceRevoked;
/** VOICE-ABORT-FIX: a round voided only because the writing voice it used was deleted (the conversation and the account are
 * still there). Its erased close keeps the user's message (turn_close, 0535); the page says the voice was deleted, not the chat. */
export const voiceRevokedOnly = (t: Partial<Tombstones> | null | undefined) =>
  Boolean(t?.voiceSourceRevoked && !t.sessionTombstoned && !t.accountErasing);
export const erasedCode = (t: Partial<Tombstones> | null | undefined) => voiceRevokedOnly(t) ? 'TURN_VOICE_REVOKED' : 'TURN_TOMBSTONED';

const historyItem = z.object({ seq: z.number().int().positive(), role: z.enum(['user', 'assistant']), content: z.string(),
  contentHash: z.string().regex(/^[0-9a-f]{64}$/) });
export type HistoryItem = z.infer<typeof historyItem>;
const opened = z.object({ turnId: z.number().int().positive(), state: z.enum(['running', 'paused', 'closed', 'stopping', 'opening']),
  replay: z.boolean(), reservedCredits: z.number().int().nonnegative(), reservedUsd: z.coerce.number().nonnegative(),
  history: z.array(historyItem), resumeOf: z.number().int().positive().nullable().optional(),
  // Read by turn_open with the account row: the reply language setting and, for a free chat, the positioning gate.
  replyLanguage: z.unknown().optional(),
  positioning: z.object({ positioned: z.boolean(), refusals24h: z.number().int().nonnegative() }).nullable().optional(),
  // The per-kind hook: what a kind's prompt needs, built by its branch in turn_open (null until a kind adds one).
  kindContext: z.unknown().optional() });
export type Opened = z.infer<typeof opened>;
const begun = tombstones.extend({ state: z.enum(['running', 'paused']), status: z.string().optional(),
  replay: z.boolean().optional(), paused: z.boolean().optional(),
  // BILL-ACTUAL (0554): a model call of a turn billed on its actual usage is told the output it may write (T) and whether the
  // balance, not the use's limit, set it.
  grantedOutput: z.number().int().positive().optional(), balanceLimited: z.boolean().optional() });
export type Begun = z.infer<typeof begun>;
const recorded = tombstones.extend({ status: z.string(), creditsLow: z.boolean() });
export type Recorded = z.infer<typeof recorded>;
const closed = z.object({ turnId: z.number().int().positive(), closeKind: z.string(), chargedCredits: z.number().int().nullable(),
  absorbedCredits: z.number().int().nullable(), settlement: z.enum(['pending', 'done']).nullable(), replay: z.boolean(),
  // What the kind's close function returned (the mentor's checklist capture), when it has one.
  kindResult: z.unknown().optional() })
  .and(tombstones.partial());
export type Closed = z.infer<typeof closed>;

export type RecoveryAction = 'interrupt' | 'expire' | 'settle';
export type ClaimAction = RecoveryAction | 'lookup';
const recoveryClaim = z.array(z.object({ actorId: z.string().uuid(), turnId: z.number().int().positive(),
  action: z.enum(['interrupt', 'expire', 'settle', 'lookup']),
  /** settle, lookup: the model costs not final yet, to look up by provider id (lookup: of a turn paused for credits). */
  /** providerId null (0494): a call that never got an id, settled at zero once its turn is 24 hours old. */
  /** model and pricing are the ones the turn froze at open (policy), never the catalog's current values. */
  calls: z.array(z.object({ seq: z.number().int().positive(), providerId: z.string().min(1).nullable(), model: z.string().nullable(),
    pricing: z.unknown().nullable().optional(), upperUsd: z.coerce.string() })) })).max(50);
export type RecoveryItem = z.infer<typeof recoveryClaim>[number];
const recovered = z.object({ action: z.enum(['interrupt', 'expire', 'settle']), skipped: z.boolean().optional(),
  closeKind: z.string().optional(), settlement: z.enum(['pending', 'done']).nullable().optional() }).passthrough();
export type Recovered = z.infer<typeof recovered>;
const absentSettled = z.object({ settled: z.boolean(), reason: z.string().optional(), replay: z.boolean().optional() }).passthrough();
const stopped = z.object({ turnId: z.number().int().positive(), state: z.enum(['stopping', 'closed', 'confirmation_required']),
  chargeable: z.boolean(), replay: z.boolean(), closeKind: z.string().nullable().optional(),
  chargedCredits: z.number().int().nullable().optional(), fixedCredits: z.number().int().optional() });
export type Stopped = z.infer<typeof stopped>;
const reportTurn = z.object({ restrictedBody: z.string().nullable().optional(),
  turnId: z.number().int().positive(), requestId: z.string().uuid(),
  state: z.enum(['opening', 'running', 'stopping', 'paused', 'closed']),
  closeKind: z.string().nullable(), delivered: z.boolean(), chargedCredits: z.number().int().nullable(),
  settlement: z.enum(['pending', 'done']).nullable(), fixedCredits: z.number().int().nullable(), stopChargeable: z.boolean().nullable(),
  report: z.record(z.string(), z.unknown()).nullable(), body: z.string().nullable(), openedAt: z.string(), closedAt: z.string().nullable() });
export type ReportTurn = z.infer<typeof reportTurn>;
const workCheck = z.object({ work: z.object({ moduleId: z.string().uuid(), skillId: z.string().uuid(), revisionId: z.string().uuid(),
  brief: z.string().nullable(), material: z.string().nullable(), videoPackage: z.boolean(), materialRevision: z.number().int().nullable(),
  materialHash: z.string().nullable(),
  // CONTENT-CONVERSATION-2 (0541): a video item's current final script, then that script's newest storyboard; none otherwise.
  sources: z.array(z.object({ contentId: z.string().uuid(), kind: z.enum(['script', 'storyboard']), version: z.number().int().positive(),
    body: z.string(), bytes: z.number() })).default([]) }).nullable() });
const workSource = z.discriminatedUnion('status', [z.object({ status: z.literal('none') }),
  z.object({ status: z.literal('refused'), code: z.string() }),
  z.object({ status: z.literal('ready'), contentId: z.string().uuid(), kind: z.enum(['script', 'storyboard']), version: z.number().int().positive(),
    body: z.string(), bytes: z.number() })]);
export type WorkItemTurn = NonNullable<z.infer<typeof workCheck>['work']>;

export type CallKind = 'model' | 'tool' | 'decision';
/** no_charge_402: a complete refusal the provider billed nothing for, settled at once: a 402, or a 429 (Owner 2026-12-08). */
export type CallStatus = 'ok' | 'not_sent' | 'rejected' | 'no_charge_402' | 'unusable';
export type CloseKind = 'completed' | 'failed' | 'interrupted' | 'expired' | 'erased' | 'stopped';

/** A database error keeps its code (TURN_SESSION_BUSY, STOP_LOSS_REACHED, ...) and nothing else of the database's text. */
export class TurnDatabaseError extends Error {
  constructor(readonly code: string) { super(code); }
}
// A kind's own refusals (a report's REPORT_*, an archived business, V2-7a) keep their codes too.
const KNOWN = /\b(TURN_[A-Z_]+|REPORT_[A-Z_]+|STOP_LOSS_REACHED|OPC_BUSINESS_ARCHIVED|OPC_VIDEO_TYPE_REQUIRED|OPC_CONTENT_BINDING)\b/;
/** The freeze (atomic_pre_deduct) refuses an account whose credit sources it cannot tell apart (PRE_DEDUCT_*): nothing was frozen or
 * charged, and the page says so instead of "database unavailable". The database's own text never reaches the page. */
export const CREDIT_ACCOUNT_REVIEW = 'TURN_CREDIT_ACCOUNT_REVIEW';
export function turnDatabaseCode(message: string | undefined, known: RegExp = KNOWN): string {
  return known.exec(message ?? '')?.[1] ?? (/\bPRE_DEDUCT_[A-Z_]+\b/.test(message ?? '') ? CREDIT_ACCOUNT_REVIEW : 'TURN_DATABASE_UNAVAILABLE');
}
async function call<T>(client: Pick<SupabaseClient, 'rpc'>, name: string, args: Record<string, unknown>, schema: z.ZodType<T>): Promise<T> {
  // Every turn write goes through here: text PostgreSQL would refuse (a NUL, half an emoji from a supplier's result or a model's
  // escaped output) is cleaned, never the reason a receipt or a close fails (storableText.ts).
  const { data, error } = await client.rpc(name, storable(args));
  if (error) {
    const code = turnDatabaseCode(error.message);
    // ALERT-FEISHU: the site's daily spend reached the stop-loss limit (turn_open / turn_call_begin). Once a UTC day. Awaited, so
    // the function is not frozen before the send, within a 2 s budget (Redis and Feishu included; a timeout gives the send up and
    // logs it). Only the first refusal of the day per instance waits; never throws; no database work.
    if (code === 'STOP_LOSS_REACHED') {
      await notifyOwner('stop_loss_reached', { utcDate: new Date().toISOString().slice(0, 10) }, { budgetMs: OWNER_ALERT_TURN_BUDGET_MS });
    }
    // ALERT-FEISHU: a model is refused for every user since one of its receipts went above its frozen bound (turn_call_begin); it
    // stays off until an administrator reviews it (admin_metering_review). Told at the first refusal, then at most once an hour
    // per model; same 2 s budget, never throws, no database work.
    if (code === 'TURN_MODEL_METERING_BLOCKED') {
      const modelId = typeof args.p_model_id === 'string' ? args.p_model_id : 'unknown';
      await notifyOwner('model_blocked', { modelId }, { budgetMs: OWNER_ALERT_TURN_BUDGET_MS });
    }
    throw new TurnDatabaseError(code);
  }
  return schema.parse(data);
}

export type ActualBegin = { inBoundUsd: string; inEstUsd: string; outUsd: string; outputLimit: number; minOutput: number;
  cuttable: boolean };
export function turnDatabase(clients: TurnClients) {
  const w = clients.write;
  return {
    /** resumeOf: the session's turn paused for credits, continued by this one (V2-8); its limits are what that turn has left. */
    open: (a: { actorId: string; sessionId: string | null; requestId: string; kind: string; policy: Record<string, unknown>; resumeOf?: number }) =>
      call(w, 'turn_open', { p_actor_id: a.actorId, p_session_id: a.sessionId, p_request_id: a.requestId, p_kind: a.kind,
        p_policy: a.policy, p_resume_of: a.resumeOf ?? null }, opened),
    /** actual: a model call of a turn billed on its actual usage (BILL-ACTUAL, 0554): the request's own measures (actualBound.ts),
     *  sent to the 16-argument begin, which grants its output limit. Every other call keeps the 10-argument begin. */
    begin: async (a: { actorId: string; turnId: number; seq: number; callKind: CallKind; modelId: string | null; toolName: string | null;
      paid: boolean | null; requestHash: string; upperUsd: string; multiplier: string; actual?: ActualBegin }) => {
      const once = () => call(w, 'turn_call_begin', { p_actor_id: a.actorId, p_turn_id: a.turnId, p_seq: a.seq, p_call_kind: a.callKind,
        p_model_id: a.modelId, p_tool_name: a.toolName, p_paid: a.paid, p_request_hash: a.requestHash, p_upper_usd: a.upperUsd,
        p_multiplier: a.multiplier, ...(a.actual ? { p_in_bound_usd: a.actual.inBoundUsd, p_in_est_usd: a.actual.inEstUsd,
          p_out_usd: a.actual.outUsd, p_output_limit: a.actual.outputLimit, p_min_output: a.actual.minOutput,
          p_cuttable: a.actual.cuttable } : {}) }, begun);
      // A call raced this one after its look at the freeze: nothing was written; the next attempt takes the account first.
      for (let attempt = 1; ; attempt++) {
        try { return await once(); }
        catch (error) { if (attempt >= 3 || !(error instanceof TurnDatabaseError) || error.code !== 'TURN_HOLD_RETRY') throw error; }
      }
    },
    identity: (a: { actorId: string; turnId: number; seq: number; providerId: string }) =>
      call(w, 'turn_call_identity', { p_actor_id: a.actorId, p_turn_id: a.turnId, p_seq: a.seq, p_provider_id: a.providerId },
        z.object({ status: z.string() })),
    /**
     * POSITIONING-FIX (0553): before a transient failure is sent again, the broken attempt is marked replaced by its retry. The
     * database decides (a running turn's open model call, not Fusion, at most two per turn); only { superseded: true } allows the retry.
     */
    supersede: (a: { actorId: string; turnId: number; seq: number }) =>
      call(w, 'turn_call_supersede', { p_actor_id: a.actorId, p_turn_id: a.turnId, p_seq: a.seq },
        z.object({ superseded: z.boolean(), reason: z.string().optional(), replay: z.boolean().optional() })),
    record: (a: { actorId: string; turnId: number; seq: number; status: CallStatus; nominalUsd: string | null; actualUsd: string | null;
      usage: Record<string, unknown>; providerId: string | null; payloadHash: string; raw: string | null }) =>
      call(w, 'turn_call_record', { p_actor_id: a.actorId, p_turn_id: a.turnId, p_seq: a.seq, p_status: a.status,
        p_nominal_usd: a.nominalUsd, p_actual_usd: a.actualUsd, p_usage: a.usage, p_provider_id: a.providerId,
        p_payload_hash: a.payloadHash, p_raw: a.raw }, recorded),
    close: (a: { actorId: string; turnId: number; kind: CloseKind; messages: Array<{ role: 'user' | 'assistant'; content: string }>;
      delivered: boolean; refundAll?: boolean; failureCode?: string | null;
      /** The per-kind hook: what the kind keeps from its result, written by its function in the close transaction. */
      kindResult?: unknown }) =>
      call(w, 'turn_close', { p_actor_id: a.actorId, p_turn_id: a.turnId, p_close_kind: a.kind, p_messages: a.messages,
        p_delivered: a.delivered, p_refund_all: a.refundAll ?? false, p_failure_code: a.failureCode ?? null,
        p_kind_result: a.kindResult ?? null }, closed),
    /** The recovery job (V2-8): claim up to 50 turns under a lease, then recover each one in its own transaction. */
    claimRecovery: (limit: number) => call(w, 'turn_recovery_claim', { p_limit: limit }, recoveryClaim),
    recover: (a: { actorId: string; turnId: number; action: RecoveryAction }) =>
      call(w, 'turn_recover', { p_actor_id: a.actorId, p_turn_id: a.turnId, p_action: a.action }, recovered),
    /**
     * An unknown model call the provider answered "no such generation" for (404, a complete answer), on a turn at least 24 hours old
     * (Owner 2026-11-03): settled at zero cost in the database, which re-checks every condition under lock; repeating it is harmless.
     */
    settleAbsent: (a: { actorId: string; turnId: number; seq: number; providerId: string; httpStatus: number; payloadHash: string }) =>
      call(w, 'turn_call_settle_absent', { p_actor_id: a.actorId, p_turn_id: a.turnId, p_seq: a.seq, p_provider_id: a.providerId,
        p_http_status: a.httpStatus, p_payload_hash: a.payloadHash }, absentSettled),
    /**
     * An unknown model call that never got a provider id, on a turn at least 24 hours old (Owner 2026-11-03, 同意满24小时退还): settled at
     * zero in the database, which re-checks every condition under lock; repeating it is harmless.
     */
    settleNoIdentity: (a: { actorId: string; turnId: number; seq: number }) =>
      call(w, 'turn_call_settle_no_identity', { p_actor_id: a.actorId, p_turn_id: a.turnId, p_seq: a.seq }, absentSettled),
    /** The user's stop of a running report (V2-7a); not part of a turn's own writes. */
    stop: (a: { actorId: string; turnId: number; confirmed: boolean; stopAt: number | null }) =>
      call(w, 'turn_stop', { p_actor_id: a.actorId, p_turn_id: a.turnId, p_confirmed: a.confirmed, p_stop_at: a.stopAt }, stopped),
    /** A report turn of a round (newest, or by id), with its saved text. */
    /** At a pause, once: what the user asked, for the resume (resume.ts). */
    pauseSave: (a: { actorId: string; turnId: number; input: Record<string, unknown> }) =>
      call(clients.write, 'turn_pause_save', { p_actor_id: a.actorId, p_turn_id: a.turnId, p_input: a.input }, z.boolean()),
    /** What a resume replays (resume.ts): read once before it opens. */
    resumeRead: (a: { actorId: string; sessionId: string; turnId: number }, primary = false) =>
      call(primary ? clients.write : clients.read, 'turn_resume_read', { p_actor_id: a.actorId, p_session_id: a.sessionId, p_turn_id: a.turnId }, resumeRead),
    reportRead: (a: { actorId: string; sessionId: string; roundId: string | null; turnId: number | null }) =>
      call(clients.read, 'turn_report_read', { p_actor_id: a.actorId, p_session_id: a.sessionId, p_round_id: a.roundId,
        p_turn_id: a.turnId }, reportTurn.nullable()),
    // A report's reads before it opens (controller 10-30, B1), on the read client and by the actor's own keys: the confirmed
    // source of its round, the session's benchmark table, and the benchmark shortfall card (only when the table is short).
    /** A work_item conversation, read before a turn opens; refuses an archived business and a script request on a non-video item. */
    workCheck: (a: { actorId: string; sessionId: string; videoRequired: boolean; requestId: string }) =>
      call(clients.read, 'opc_work_check', { p_actor_id: a.actorId, p_session_id: a.sessionId, p_video_required: a.videoRequired,
        p_request_id: a.requestId }, workCheck),
    workVerify: (a: { actorId: string; turnId: number }) =>
      call(clients.read, 'opc_work_verify', { p_actor_id: a.actorId, p_turn_id: a.turnId }, z.boolean()),
    workSource: (a: { actorId: string; sessionId: string; kind: 'script' | 'storyboard' }) =>
      call(clients.read, 'opc_work_source', { p_actor_id: a.actorId, p_session_id: a.sessionId, p_kind: a.kind }, workSource),
    // The report membership check of the old admission (payment facts, refunds, the subscription's period end; never only the
    // cached level): on the write client, as it takes the account's own row lock to serialize with paid fulfilment.
    reportMembership: (a: { actorId: string }) =>
      call(w, 'report_membership_check', { p_actor_id: a.actorId }, z.unknown()),
    reportSource: (a: { actorId: string; sessionId: string; projectId: string; roundId: string }) =>
      call(clients.read, 'report_source', { p_actor_id: a.actorId, p_session_id: a.sessionId, p_project_id: a.projectId,
        p_round_id: a.roundId }, z.record(z.string(), z.unknown())),
    benchmarkRows: (a: { actorId: string; sessionId: string }) =>
      call(clients.read, 'research_benchmark_rows', { a: a.actorId, s: a.sessionId }, z.unknown()),
    benchmarkShortfall: (a: { actorId: string; sessionId: string }) =>
      call(clients.read, 'research_user_shortfall', { a: a.actorId, s: a.sessionId }, z.unknown()),
  };
}
export type TurnDatabase = ReturnType<typeof turnDatabase>;
