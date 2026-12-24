/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
import { createHash } from 'node:crypto';
import type { CallIdentity, TransportObservation } from './provider/fixtureAdapter';
import { consumeOpenRouterNotStarted, openRouterRetryAfterMs } from './provider/openRouterAdapter';
import { openRouterEvidence } from './provider/openRouterEvidence';
import { openRouterRejection } from './provider/openRouterRejection';
import { platformCreditsLow, PLATFORM_CREDITS_LOW, providerErrorSummary, upstreamRateLimited } from './provider/openRouterErrorSummary';
import { nominalCost, type NominalPricing } from '../../shared/nominalPricing';
import { withByok } from './provider/openRouterByok';
import { acquireSlot, ProviderBusyError, type CounterStore } from './limiter';
import { tombstoned, TurnDatabaseError, type TurnDatabase } from './db';
import { errorCode, logSwallowed } from '../../lib/swallow';
import { logger } from '../../lib/logger';
import { notifyOwner, OWNER_ALERT_TURN_BUDGET_MS } from '../ownerAlerts/notify';
import { actualCallBound, ActualBoundError, requestOutputLimit, withOutputLimit } from './provider/actualBound';
import { openRouterBound } from './provider/openRouterPolicy';
import { withAcceptedTools } from './provider/toolStrictness';

/*
 * CORE-PATH-V2 2.5.2: one paid model call is three writes. turn_call_begin before anything is sent (no row, no request);
 * turn_call_identity as soon as the provider names the generation (recovery looks the cost up by it); turn_call_record with
 * the final receipt and the full response. Only attempts that certainly cost nothing are retried, as a new row (new seq):
 * not_sent (the request never left), at most two attempts per logical call. Anything else whose outcome is not a final receipt
 * stays dispatched/identified: never presumed free; turn_close marks it unknown and recovery settles it.
 * POSITIONING-FIX 2026-12-07 (Owner: "连接不稳定时应该自动续上，不用用户按重试"): a transient failure before the user was shown
 * anything is sent again within the same turn, as a new row, up to MAX_ATTEMPTS in all (transientFailure below says which).
 * The broken attempt is first marked replaced by its retry (turn_call_supersede, 0553): from then on it is the platform's (it
 * no longer counts against the turn's call limit or the user's freeze, and a cost recovery finds for it later is never the
 * user's). The database allows that only for a running turn's open model call, at most twice per turn; when it refuses (or is
 * not migrated yet) the call ends unknown as before. Each retry is an ordinary begin (freeze, stop-loss, concurrency slot).
 * A rate limit waits longer (RATE_LIMIT_DELAYS_MS, at most RATE_LIMIT_WAIT_BUDGET_MS in all), enough for a provider's per-minute
 * window to roll: a 429, and a 402 whose body shows the upstream refused with 429 or overload (staging 2026-12-07: the Owner's own
 * Anthropic key behind OpenRouter BYOK, which OpenRouter answers as 402). That 402 is certainly free (no_charge_402, not counted
 * against the call limit), so it needs no supersede. Any other 402 (credits, a key limit, an unreadable body), any other 4xx and
 * any failure after output reached the user are never sent again. The SDK itself never retries (runner.ts maxRetries 0).
 */
export class TurnStop extends Error {
  constructor(readonly code: 'TURN_PAUSED_FOR_CREDITS' | 'TURN_TOMBSTONED' | 'TURN_CALL_UNKNOWN' | 'TURN_PROVIDER_402'
    | 'TURN_CALL_DENIED' | 'TURN_PROVIDER_BUSY' | 'TURN_PROVIDER_LIMIT_UNAVAILABLE' | 'TURN_INPUT_TOO_LARGE'
    | 'TURN_NEW_CALLS_PAUSED' | 'TURN_RATE_LIMITED' | 'TURN_LIMIT_UNAVAILABLE' | 'TURN_USAGE_CONFIGURATION_REQUIRED' | 'TURN_WORK_SOURCE_ERASED'
    | 'RESEARCH_TOOLS_UNAVAILABLE' | 'RESEARCH_TOOLS_CONTEXT_CAPACITY' | 'RESEARCH_TOOLS_LINK_CONTEXT_CAPACITY'
    | 'STOP_LOSS_REACHED' | 'TURN_BALANCE_CUT' | 'TURN_INSUFFICIENT_CREDITS') { super(code); }
}
/**
 * Why a call ended without a final receipt. An unknown call keeps no response body, so without this line nobody can tell a provider
 * stream error from a dropped connection afterwards (staging turn 2024, round 12). Fixed codes and numbers, plus, for a non-2xx
 * reply, the provider's error envelope cut short and with anything key-like masked (providerErrorSummary; never a header).
 */
const logUnknown = (deps: CallDeps, call: ModelCall, seq: number, detail: Record<string, unknown>) =>
  logger.warn('ai', 'turn_call_unknown', { turnId: deps.turnId, seq, modelId: call.modelId, ...detail });
/** The stop-loss refusing a call mid-turn (turn_call_begin): a stop, so the SDK's wrapping keeps the code; nothing was written.
 * BILL-ACTUAL (0554): so are the first call of a turn billed on its actual usage that the balance cannot start
 * (TURN_INSUFFICIENT_CREDITS) and one whose input alone passes the stop-loss share (TURN_CALL_TOO_LARGE). */
export const stopLossStop = (error: unknown) =>
  !(error instanceof TurnDatabaseError) ? error
  : error.code === 'STOP_LOSS_REACHED' || error.code === 'TURN_INSUFFICIENT_CREDITS' ? new TurnStop(error.code)
  : error.code === 'TURN_CALL_TOO_LARGE' ? new TurnStop('TURN_INPUT_TOO_LARGE') : error;

type Adapter = { prepareDispatch(input: unknown, identity: CallIdentity, onChunk?: (chunk: string) => void,
  onIdentity?: (id: string) => void): Promise<() => Promise<TransportObservation>> };
export type ModelCall = {
  modelId: string; identity: CallIdentity & { provider: 'openrouter'; protocol: 'openrouter-chat-v1' };
  pricing: NominalPricing; upperUsd: string; multiplier: string;
  /** Concurrent calls allowed for this model across instances (catalog). */
  concurrency: number;
};
export type CallDeps = {
  db: TurnDatabase; adapter: Adapter; slots: CounterStore; actorId: string; turnId: number;
  /** The next free call sequence of this turn (one per attempt). */
  nextSeq: () => number;
  sleep?: (ms: number) => Promise<void>; now?: () => number;
  /** false: a transient failure is not sent again (Fusion columns: each column already settles and shows its own failure). */
  retryTransient?: boolean;
  /** Display only: the call is waiting to be sent again ('retrying'), or a retried call has now answered ('recovered'). */
  onRetry?: (state: 'retrying' | 'recovered') => void;
  /** BILL-ACTUAL (0554): the turn is billed on its actual usage (policy.billing 'actual'): every model call is priced on its own
   * request and sent with the output limit the database grants (sendActual below). */
  actual?: boolean;
};
/** How a model call of a turn billed on its actual usage may end short (BILL-ACTUAL): cuttable, a chat or mentor reply that is
 * shown as it streams and may stop where the balance ends (TURN_BALANCE_CUT); otherwise the call starts only when its whole
 * output is paid for (a rewrite, the organizer). */
export type CallOptions = { cuttable?: boolean;
  /** A profile draft replaces the coach's backup only if the returned completion is deliverable. */
  acceptDraft?: (completion: unknown) => boolean;
};
const MAX_ATTEMPTS = 3, RETRY_DELAY_MS = 500, IDENTITY_ATTEMPTS = 3, IDENTITY_RETRY_MS = 200;
/** A rate limit's waits before the 2nd and 3rd attempt, and the most one call waits for rate limits in all (a longer Retry-After
 *  is not worth holding the user's turn for). */
export const RATE_LIMIT_DELAYS_MS: readonly number[] = [5_000, 15_000];
export const RATE_LIMIT_WAIT_BUDGET_MS = 30_000;
const sha256 = (text: string) => createHash('sha256').update(text).digest('hex');
/** HTTP statuses OpenRouter answers before any generation when it or the upstream is momentarily unable: worth one more try. */
const TRANSIENT_STATUSES: ReadonlySet<number> = new Set([408, 429, 500, 502, 503, 504]);
/** A stream frame that carries model output (text, reasoning, a tool call): once one arrived, the attempt is never sent again. */
export function frameCarriesOutput(data: string): boolean {
  try {
    const value = JSON.parse(data) as { choices?: Array<{ delta?: Record<string, unknown> }> };
    const delta = value?.choices?.[0]?.delta;
    if (!delta || typeof delta !== 'object') return false;
    return Object.entries(delta).some(([key, part]) => key !== 'role' && part !== null && part !== ''
      && !(Array.isArray(part) && part.length === 0));
  } catch { return false; }
}
/** The database's consent to send a broken attempt again (0553); any refusal or error means no retry. */
async function supersede(deps: CallDeps, seq: number): Promise<boolean> {
  try { return (await deps.db.supersede({ actorId: deps.actorId, turnId: deps.turnId, seq })).superseded; }
  catch (error) { logSwallowed('turn_call_supersede_failed', error, { category: 'ai' }); return false; }
}
const streaming = (body: string) => { try { return (JSON.parse(body) as { stream?: unknown }).stream === true; } catch { return false; } };
/**
 * Whether a failed attempt may be sent again: only when nothing was shown and nothing was generated that the user would pay for twice.
 * - a complete answer with a transient status (408, 429, 5xx): OpenRouter refused before generating;
 * - a stream that answered 2xx and then broke or ended without one output frame (an upstream that dropped at the start), unless
 *   the turn's deadline is what stopped the read (body_timeout);
 * - a streaming request whose connection failed before any response (no headers: OpenRouter streams headers at once, so the
 *   request never started a generation). A timeout is not retried: the turn's time budget is what ran out.
 * A non-streaming 2xx that broke mid-body is never retried: its generation may have run in full.
 */
function transientFailure(failure: { observation: TransportObservation } | { error: unknown; stream: boolean }, output: boolean): boolean {
  if (output) return false;
  if ('error' in failure) {
    const name = failure.error instanceof Error ? failure.error.name : '';
    return failure.stream && name !== 'TimeoutError' && name !== 'AbortError';
  }
  const { httpStatus, stream, transportIssue } = failure.observation;
  // The turn's own deadline ended the read (the adapter's signal): its time budget is what ran out, as for a send timeout.
  if (transportIssue === 'body_timeout') return false;
  if (TRANSIENT_STATUSES.has(httpStatus)) return true;
  return stream === true && httpStatus >= 200 && httpStatus < 300;
}
// numeric(20,12): a nominal cost with more digits is rounded up, never down.
export function ceil12(value: string): string {
  const [whole, fraction = ''] = value.split('.');
  if (fraction.length <= 12) return value;
  const kept = BigInt((whole ?? '0') + fraction.slice(0, 12)) + (/[1-9]/.test(fraction.slice(12)) ? 1n : 0n);
  const digits = kept.toString().padStart(13, '0');
  return `${digits.slice(0, -12)}.${digits.slice(-12)}`.replace(/\.?0+$/, '') || '0';
}

/** One logical model call. Returns the SDK completion to hand to the runner; throws TurnStop when the turn must stop. */
export async function modelCall(deps: CallDeps, call: ModelCall, built: string, onChunk?: (chunk: string) => void,
  options: CallOptions = {}): Promise<string> {
  const body = withAcceptedTools(call.identity.model, built);
  // The begin is keyed by the request as built (its max_tokens at the use's limit), so a repeated begin of the same seq matches.
  const requestHash = sha256(body);
  // BILL-ACTUAL: the request's own measures; refused locally (nothing written, nothing sent) when it cannot be measured or fit.
  const quoted = call.identity.providerLimits;
  let measured;
  if (deps.actual) {
    // At the lower of the request's own output limit and the quote's, measured on the body as it is sent at that limit: the granted
    // T is never above it, so the body sent is never longer than the one measured (the adapter's byte bound holds).
    const own = requestOutputLimit(body, call.identity.outputLimit!);
    try { measured = actualCallBound(quoted!, withOutputLimit(body, own), own, call.identity.imageInput, call.pricing); }
    catch (error) { throw new TurnStop(error instanceof ActualBoundError ? error.code : 'TURN_CALL_DENIED'); }
  }
  // The last failed writing attempt is replaced by the coach's backup. Only after the database has recorded
  // platform liability may a delivered fallback close the turn. Never pass an unresolved failed call to user settlement.
  const unknown = async (seq: number): Promise<never> => {
    if (!options.acceptDraft) throw new TurnStop('TURN_CALL_UNKNOWN');
    if (!await supersede(deps, seq)) throw new TurnStop('TURN_CALL_DENIED');
    throw new TurnStop('TURN_PROVIDER_BUSY');
  };
  const sleep = deps.sleep ?? ((ms: number) => new Promise<void>(r => setTimeout(r, ms)));
  let waited = 0, retried = false;
  /** The wait before the next attempt, or undefined when the turn should not wait that long. */
  const rateLimitWait = (attempt: number, asked: number | undefined) => {
    const wait = Math.max(asked ?? 0, RATE_LIMIT_DELAYS_MS[attempt - 1] ?? Infinity);
    return waited + wait <= RATE_LIMIT_WAIT_BUDGET_MS ? wait : undefined;
  };
  const pause = async (ms: number) => {
    retried = true; waited += ms;
    try { deps.onRetry?.('retrying'); } catch { /* display only */ }
    await sleep(ms);
  };
  const answered = (completion: unknown) => {
    if (retried) try { deps.onRetry?.('recovered'); } catch { /* display only */ }
    return JSON.stringify(completion);
  };
  for (let attempt = 1; ; attempt++) {
    const seq = deps.nextSeq();
    const begun = await deps.db.begin({ actorId: deps.actorId, turnId: deps.turnId, seq, callKind: 'model', modelId: call.modelId,
      toolName: null, paid: null, requestHash, upperUsd: call.upperUsd, multiplier: call.multiplier,
      ...(measured ? { actual: { inBoundUsd: measured.inBoundUsd, inEstUsd: measured.inEstUsd, outUsd: measured.outUsd,
        outputLimit: measured.outputLimit, minOutput: measured.minOutput, cuttable: options.cuttable === true } } : {}) })
      .catch((error: unknown) => { throw stopLossStop(error); });
    const notSent = () => deps.db.record({ actorId: deps.actorId, turnId: deps.turnId, seq, status: 'not_sent', nominalUsd: null,
      actualUsd: null, usage: {}, providerId: null, payloadHash: requestHash, raw: null });
    if (begun.paused) throw new TurnStop('TURN_PAUSED_FOR_CREDITS');
    // Deleted after the turn opened: begin already wrote the row; it is closed as certainly unsent, never left for recovery.
    if (tombstoned(begun)) { await notSent(); throw new TurnStop('TURN_TOMBSTONED'); }
    /** BILL-ACTUAL: the provider stopped at the output limit the balance set (not the use limit). */
    const balanceCut = (completion: unknown) => Boolean(begun.balanceLimited) && finishReason(completion) === 'length';
    // BILL-ACTUAL: sent with the output limit the database granted (T) and priced on this request's prompt ceiling, so the adapter's
    // bound is exactly the one the database reserved (inBoundUsd + T x outUsd, actualBound.ts).
    let sent = body, callIdentity = call.identity;
    if (measured && quoted) {
      const granted = begun.grantedOutput;
      if (!granted) { await notSent(); throw new TurnStop('TURN_CALL_DENIED'); }
      const providerLimits = { ...quoted, promptTokensUpper: measured.promptTokensUpper };
      sent = withOutputLimit(body, granted);
      callIdentity = { ...call.identity, providerLimits, outputLimit: granted, upperUsd: openRouterBound(providerLimits, granted).upperUsd };
    }
    const sentHash = measured ? sha256(sent) : requestHash;
    const input = { input: sent, maxOutputTokens: callIdentity.outputLimit, automaticRetry: false, hiddenTools: false };
    let release: () => Promise<void>;
    try { release = await acquireSlot(deps.slots, `model:${call.modelId}`, { limit: call.concurrency, sleep: deps.sleep, now: deps.now }); }
    catch (error) {
      // No slot (all in flight, or the counter unreachable): nothing left, so the row is closed as certainly free.
      await notSent();
      throw new TurnStop(error instanceof ProviderBusyError ? error.code : 'TURN_PROVIDER_LIMIT_UNAVAILABLE');
    }
    // The provider id is what recovery looks the cost up by. Seeing it and saving it are kept apart: a failed write is retried
    // (bounded) before the call ends, never taken as saved; it never stops the call (a final receipt carries the id too).
    let seenId: string | undefined, saved = false, writing: Promise<void> | undefined;
    const writeIdentity = async () => {
      for (let attempt = 1; attempt <= IDENTITY_ATTEMPTS && !saved; attempt++) {
        try { await deps.db.identity({ actorId: deps.actorId, turnId: deps.turnId, seq, providerId: seenId! }); saved = true; }
        catch (error) {
          logSwallowed('turn_call_identity_failed', error, { category: 'ai', attempt });
          if (attempt < IDENTITY_ATTEMPTS) await (deps.sleep ?? (ms => new Promise(r => setTimeout(r, ms))))(IDENTITY_RETRY_MS * attempt);
        }
      }
    };
    const onIdentity = (providerId: string) => { if (seenId) return; seenId = providerId; writing = writeIdentity(); };
    /** Before the call ends: the first write has finished, and one more bounded round if it did not save. */
    const identity = async () => { await writing; if (seenId && !saved) await writeIdentity(); };
    let observation: TransportObservation, output = false;
    const observe = (chunk: string) => { if (!output && frameCarriesOutput(chunk)) output = true; onChunk?.(chunk); };
    // Two supersessions per turn, including the final switch to the backup if both attempts fail.
    const retryable = attempt < (options.acceptDraft ? 2 : MAX_ATTEMPTS), retryTransient = retryable && deps.retryTransient !== false;
    try {
      let send: () => Promise<TransportObservation>;
      try { send = await deps.adapter.prepareDispatch(input, callIdentity, observe, onIdentity); }
      catch {
        // Refused locally before any byte left (shape whitelist, quote): certainly free, not worth a retry (the request is wrong).
        await notSent();
        throw new TurnStop('TURN_CALL_DENIED');
      }
      try { observation = await send(); }
      catch (error) {
        // Proven unstarted (the time budget refused it before the transport): certainly free, retried once.
        if (consumeOpenRouterNotStarted(error, sentHash, send)) {
          await notSent();
          if (retryable) { await pause(RETRY_DELAY_MS); continue; }
          throw new TurnStop(options.acceptDraft ? 'TURN_PROVIDER_BUSY' : 'TURN_CALL_UNKNOWN');
        }
        // Started and broke (disconnect, timeout): the outcome is unknown. Kept for recovery; sent again only when transient.
        await identity();
        const again = retryTransient && transientFailure({ error, stream: streaming(sent) }, output) && await supersede(deps, seq);
        logUnknown(deps, call, seq, { stage: 'send', code: errorCode(error), providerIdSeen: Boolean(seenId), ...(again ? { retry: attempt } : {}) });
        if (again) { await pause(RETRY_DELAY_MS * attempt); continue; }
        return await unknown(seq);
      }
    } finally { await release(); }
    await identity();
    const rejection = openRouterRejection(observation, callIdentity, sentHash);
    if (rejection && observation.httpStatus === 402) {
      // 402: the platform account could not pay; never charged (Owner item 53). Its cause (OpenRouter credits, the key's limit,
      // the in-flight budget, a BYOK provider) is kept, redacted, in the log and as the call's raw body, so it can be read later.
      const providerError = providerErrorSummary(observation);
      const limited = providerError !== undefined && upstreamRateLimited(providerError);
      const wait = limited && retryTransient ? rateLimitWait(attempt, openRouterRetryAfterMs(observation)) : undefined;
      const creditsLow = platformCreditsLow(providerError);
      // OpenRouter's own credits below this request's maximum cost: an error under a fixed keyword, so an alert can search for it.
      if (creditsLow) logger.error('ai', 'turn_call_provider_402', { alert: PLATFORM_CREDITS_LOW, turnId: deps.turnId, seq,
        modelId: call.modelId, providerError });
      else logger.warn('ai', 'turn_call_provider_402', { turnId: deps.turnId, seq, modelId: call.modelId, providerError,
        ...(limited ? { upstreamRateLimited: true } : {}), ...(wait !== undefined ? { retry: attempt, waitMs: wait } : {}) });
      // The receipt is the refusal's own bytes (the proof's sourceHash, as below for a 429 and an ok receipt).
      await deps.db.record({ actorId: deps.actorId, turnId: deps.turnId, seq, status: 'no_charge_402', nominalUsd: null, actualUsd: null,
        usage: {}, providerId: rejection.providerId ?? null, payloadHash: rejection.sourceHash,
        raw: providerError ? JSON.stringify({ providerError }) : null });
      // The upstream's rate limit (a BYOK key's per-minute window): not the account, so no 402 alert; waited out, then sent again.
      if (wait !== undefined) { await pause(wait); continue; }
      if (limited) throw new TurnStop('TURN_PROVIDER_BUSY');
      // ALERT-FEISHU: every user's AI calls fail until the account is topped up. At most every 30 minutes; awaited so the function
      // is not frozen before the send, within a 2 s budget (the call has already failed; notifyOwner never throws).
      await notifyOwner('provider_402', { provider: 'openrouter' }, { budgetMs: OWNER_ALERT_TURN_BUDGET_MS });
      throw new TurnStop('TURN_PROVIDER_402');
    }
    if (rejection && observation.httpStatus === 429 && !output) {
      // Owner 2026-12-08 ("现在就修"): a complete 429 refusal (OpenRouter's exact error envelope under its generation id, nothing
      // generated; openRouterRejection.ts) was never billed. It settles as free at once, like a 402, so the turn's freeze is no
      // longer held for the day-long lookup; staging turn 7087 waited 24 hours on three such refusals. A rate limit that broke off,
      // or whose body is anything else, stays unknown below. It is waited out and sent again as before; when the wait does not fit,
      // the turn ends as the provider being busy (nothing was charged, everything is refunded).
      const providerError = providerErrorSummary(observation);
      const wait = retryTransient ? rateLimitWait(attempt, openRouterRetryAfterMs(observation)) : undefined;
      logger.warn('ai', 'turn_call_provider_429', { turnId: deps.turnId, seq, modelId: call.modelId, providerError,
        ...(wait !== undefined ? { retry: attempt, waitMs: wait } : {}) });
      // The receipt is the refusal's own bytes (the proof's sourceHash, as an ok receipt's): a streamed request keeps no rawBody,
      // so hashing that would give every refusal the same receipt and a retried write could not tell its own from another's.
      await deps.db.record({ actorId: deps.actorId, turnId: deps.turnId, seq, status: 'no_charge_402', nominalUsd: null, actualUsd: null,
        usage: {}, providerId: rejection.providerId ?? null, payloadHash: rejection.sourceHash,
        raw: providerError ? JSON.stringify({ providerError }) : null });
      if (wait !== undefined) { await pause(wait); continue; }
      throw new TurnStop('TURN_PROVIDER_BUSY');
    }
    const evidence = openRouterEvidence(observation, callIdentity, 'response');
    const usage = (evidence.usage ?? null) as Record<string, unknown> | null;
    const completion = usage?.sdkResponse;
    // The receipt keeps token counts as exact decimal strings.
    const count = (value: unknown) => typeof value === 'number' ? value
      : typeof value === 'string' && /^\d{1,15}$/.test(value) ? Number(value) : undefined;
    const tokens = usage ? { promptTokens: count(usage.inputTokens), completionTokens: count(usage.outputTokens),
      reasoningTokens: count(usage.reasoningTokens) } : null;
    const nominalUsd = tokens ? nominalCost(call.pricing, tokens) : null;
    // A usable answer whose cost or usage is not final yet is still delivered, and the call stays open: recovery (V2-8) looks the
    // generation up by the provider id (the one in the body is stored when no header named it) and only when that bounded lookup
    // still lacks the usage falls back to min(c, U), marked actual_fallback (BILL_PAYG_PLAN 3A, nominalActualFallback).
    if (!evidence.final || typeof evidence.cost !== 'string' || !usage || nominalUsd === null) {
      if (!seenId && evidence.providerId) onIdentity(evidence.providerId);
      await identity();
      // A reply the balance cut is cut whether or not its cost is final: the shown part is saved and continued after a top-up, and
      // its cost is settled by recovery from the receipt, as any answer delivered before its cost was known.
      if (completion && balanceCut(completion)) throw new TurnStop('TURN_BALANCE_CUT');
      if (completion && options.acceptDraft && !options.acceptDraft(completion)) return unknown(seq);
      if (completion) return answered(completion);
      // A rate limit (429) waits for the provider's window, within the budget; another transient failure retries at once.
      const asked = openRouterRetryAfterMs(observation);
      const wait = observation.httpStatus === 429 ? rateLimitWait(attempt, asked)
        : asked === undefined || asked <= RATE_LIMIT_DELAYS_MS[0]! ? Math.max(asked ?? 0, RETRY_DELAY_MS * attempt) : undefined;
      const again = retryTransient && wait !== undefined && transientFailure({ observation }, output) && await supersede(deps, seq);
      logUnknown(deps, call, seq, { stage: 'observation', httpStatus: observation.httpStatus, complete: observation.complete,
        transportIssue: observation.transportIssue, observedBytes: observation.observedByteLength ?? observation.rawBody.length,
        providerIdSeen: Boolean(seenId), providerError: providerErrorSummary(observation), ...(again ? { retry: attempt } : {}) });
      if (again) { await pause(wait!); continue; }
      return unknown(seq);
    }
    const nominal = ceil12(nominalUsd);
    // The usage row keeps the token counts; the completion itself is the raw body, stored once.
    // actual_usd is the platform's whole cost (a BYOK call's fee plus the vendor's charge, BILL-BYOK); the split stays in usage.
    const receiptUsage = withByok(Object.fromEntries(Object.entries(usage).filter(([key]) => key !== 'sdkResponse')),
      'byok' in evidence ? evidence.byok : undefined);
    const unusable = options.acceptDraft && !options.acceptDraft(completion);
    // A complete receipt still needs the normal model overrun check (only status 'ok' runs it). Exclude
    // the attempt from user settlement first. If that fails, keep the receipt but fail/refund the turn.
    const replaced = unusable && await supersede(deps, seq);
    const recorded = await deps.db.record({ actorId: deps.actorId, turnId: deps.turnId, seq, status: 'ok', nominalUsd: nominal,
      actualUsd: evidence.cost, usage: receiptUsage, providerId: evidence.providerId ?? null,
      payloadHash: evidence.sourceHash, raw: evidence.rawBody || null });
    if (tombstoned(recorded)) throw new TurnStop('TURN_TOMBSTONED');
    if (unusable) throw new TurnStop(replaced ? 'TURN_PROVIDER_BUSY' : 'TURN_CALL_DENIED');
    // BILL-ACTUAL (Owner 12-08: "只有一半的钱，那这个结果也只显示一半"): the provider stopped at the output the balance paid for. The
    // call is recorded and charged as any answered call; the turn ends here and the reply keeps what was shown (TURN_BALANCE_CUT).
    if (balanceCut(completion)) throw new TurnStop('TURN_BALANCE_CUT');
    return answered(completion);
  }
}
const finishReason = (completion: unknown) =>
  (completion as { choices?: Array<{ finish_reason?: unknown }> } | undefined)?.choices?.[0]?.finish_reason;
