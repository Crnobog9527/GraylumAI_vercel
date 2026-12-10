/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
import { decimal } from './decimal';
import { openRouterLimits, requestPromptTokensUpper, type OpenRouterLimits } from './openRouterPolicy';
import { CHAT_MAX_IMAGES, measureImages, type ImageInputPolicy, type ImageQuote } from './imageInput';
import { selectNominalPrices, type NominalPricing } from '../../../shared/nominalPricing';

/*
 * BILL-ACTUAL (Owner 2026-12-08, docs/ENGINEERING.md 5): one model call of a turn billed on its actual usage is priced on its own
 * request, not on the model's whole context window or a profile's byte cap. Before the call, turn_call_begin is told:
 *   - inBoundUsd: the true upper bound of its input. Prompt tokens are at most the request's bytes (a token is at least one byte,
 *     as every body-measured bound here), less the inline image data URLs, plus each image's token ceiling, plus the frame
 *     (PROMPT_FRAME_TOKENS), at the highest input price (a cache write may cost more than a plain prompt token), plus the
 *     per-request fee. With the output limit T the database grants, inBoundUsd + T x outUsd is exactly the bound the adapter
 *     recomputes (openRouterBound on these limits with promptTokensUpper), so the receipt check and budget_conflict hold as before.
 *   - inEstUsd: the estimate the database sizes T and the freeze on, compared with what the turn will be charged: the request's
 *     text bytes / BYTES_PER_TOKEN, plus the image ceilings, at the prompt price the charge puts on that many prompt tokens (the
 *     quote's nominal table, selectNominalPrices: cache writes and reads are charged as plain prompt tokens), not the bound's price.
 *     The route limits' promptUsdPerMillion is the bound's (deriveFrozenPrices keeps the higher of the prompt and cache-write
 *     prices), so it cannot stand for the charge: #2123 read it and still estimated a quarter too high on Anthropic routes
 *     (#2123 validation, 2026-12-08: free chat needed 10, not 9). A low estimate only lets T run a little past the balance, which the turn's
 *     overdraft (policy.overdraftCredits, the admin setting, Graylum's) and the settlement cap D = min(N, frozen + available)
 *     absorb; the balance never goes negative.
 *   - outUsd: the output price per token (reasoning tokens are output tokens).
 *   - outputLimit: the use's limit, never more than the context window leaves after the prompt bound.
 *   - minOutput: the least output worth sending, "最少一两句输出" (Owner 12-08): MIN_VISIBLE_TOKENS of answer plus what the
 *     request's reasoning setting may spend first (minOutputTokens). A reply that may end short is let through when the balance
 *     pays for the input estimate and MIN_VISIBLE_TOKENS; the thinking beyond it is left to the overdraft (0556).
 */

/** Request bytes per prompt token used for the estimate. Staging receipts (read-only, 2026-12-08): body-measured requests (review,
 * report: the stored input bytes are the request body) ran 2.88 to 4.37 bytes per prompt token, the lowest 5% at 2.9. 2.5 is below
 * all of them, so the estimate is high rather than low: T comes out a little smaller and the overdraft is rarely touched. */
export const BYTES_PER_TOKEN_TENTHS = 25;
/** A sentence or two of visible answer (Owner 12-08 "最少一两句输出"). */
export const MIN_VISIBLE_TOKENS = 1024;
/** No reasoning field: the route's default, which may think a little first. */
const DEFAULT_REASONING_TOKENS = 1024;
/** Percent of max_tokens an effort may give to thinking (OpenRouter maps an effort to a budget of max_tokens x this share). */
const EFFORT_PERCENT: Record<string, number> = { none: 0, minimal: 20, low: 20, medium: 50, high: 80, xhigh: 90, max: 90 };

export class ActualBoundError extends Error {
  constructor(readonly code: 'TURN_INPUT_TOO_LARGE' | 'TURN_CALL_DENIED') { super(code); }
}

const SCALE18 = 10n ** 18n;
/** A non-negative amount in 1e-18 USD as a decimal string (numeric in the database keeps every digit). */
const usd18 = (value: bigint) => {
  const fraction = (value % SCALE18).toString().padStart(18, '0').replace(/0+$/, '');
  return (value / SCALE18).toString() + (fraction ? '.' + fraction : '');
};

/** The least output worth sending with this request's reasoning setting: visible answer plus what thinking may take first. */
export function minOutputTokens(parsed: { reasoning?: unknown; reasoning_effort?: unknown }): number {
  const reasoning = parsed.reasoning as { enabled?: unknown; effort?: unknown; max_tokens?: unknown } | undefined;
  const effort = typeof parsed.reasoning_effort === 'string' ? parsed.reasoning_effort
    : typeof reasoning?.effort === 'string' ? reasoning.effort : undefined;
  if (reasoning?.enabled === false) return MIN_VISIBLE_TOKENS;
  if (typeof reasoning?.max_tokens === 'number') return reasoning.max_tokens + MIN_VISIBLE_TOKENS;
  if (effort !== undefined) {
    const percent = EFFORT_PERCENT[effort];
    if (percent === undefined) throw new ActualBoundError('TURN_CALL_DENIED');
    return percent === 0 ? MIN_VISIBLE_TOKENS
      : Math.max(2 * MIN_VISIBLE_TOKENS, Math.ceil(MIN_VISIBLE_TOKENS * 100 / (100 - percent)));
  }
  return MIN_VISIBLE_TOKENS + DEFAULT_REASONING_TOKENS;
}

export type ActualCallBound = {
  inBoundUsd: string; inEstUsd: string; outUsd: string; outputLimit: number; minOutput: number;
  /** The prompt ceiling the adapter checks the request against (providerLimits.promptTokensUpper). */
  promptTokensUpper: number;
};

/** Measures one request body (as it will be sent, with its max_tokens at the use's limit). */
/** `pricing`: the quote's nominal table, which prices inEstUsd as the charge will. Without it (the admission's smallest-call bound,
 * which reads only inBoundUsd and minOutput) the estimate stays at the bound's price, never below it. */
export function actualCallBound(value: OpenRouterLimits, body: string, outputLimit: number, imageInput?: ImageInputPolicy,
  pricing?: NominalPricing): ActualCallBound {
  const limits = openRouterLimits.parse(value);
  let parsed: Record<string, unknown>;
  try { parsed = JSON.parse(body) as Record<string, unknown>; } catch { throw new ActualBoundError('TURN_CALL_DENIED'); }
  let images: ImageQuote[] = [];
  if (imageInput && limits.imageUsd === '0') {
    try { images = measureImages(parsed, imageInput, CHAT_MAX_IMAGES); } catch { throw new ActualBoundError('TURN_CALL_DENIED'); }
  }
  const bytes = Buffer.byteLength(body);
  const promptTokensUpper = requestPromptTokensUpper(bytes, images);
  const imageTokens = images.reduce((sum, image) => sum + image.tokensUpper, 0);
  const textBytes = bytes - images.reduce((sum, image) => sum + image.dataUrlBytes, 0);
  const estimateTokens = Math.ceil(textBytes * 10 / BYTES_PER_TOKEN_TENTHS) + imageTokens;
  const room = limits.contextTokens - promptTokensUpper;
  const limit = Math.min(outputLimit, room);
  if (!Number.isSafeInteger(limit) || limit < 1) throw new ActualBoundError('TURN_INPUT_TOO_LARGE');
  const listed = decimal(limits.promptUsdPerMillion);
  const write = limits.cacheWriteUsdPerMillion === undefined ? 0n : decimal(limits.cacheWriteUsdPerMillion);
  // Prices are 1e-12 USD per million tokens: price x tokens is in 1e-18 USD; the request fee (1e-12 USD) x 1e6 likewise.
  const prompt = write > listed ? write : listed, request = decimal(limits.requestUsd) * 1_000_000n;
  const estimated = Math.min(estimateTokens, promptTokensUpper);
  return {
    inBoundUsd: usd18(prompt * BigInt(promptTokensUpper) + request),
    inEstUsd: usd18(chargedPrompt(prompt, pricing, estimated) * BigInt(estimated) + request),
    outUsd: usd18(decimal(limits.completionUsdPerMillion)),
    outputLimit: limit, minOutput: Math.min(minOutputTokens(parsed), limit), promptTokensUpper,
  };
}

/**
 * The output limit of one request: its own max_completion_tokens or max_tokens (a voice rewrite asks for 4096) when that is below
 * the quote's (the model's whole limit, say 32000), else the quote's. The call is measured, frozen and sent at no more than this.
 */
export function requestOutputLimit(body: string, quoted: number): number {
  let parsed: Record<string, unknown>;
  try { parsed = JSON.parse(body) as Record<string, unknown>; } catch { return quoted; }
  const own = parsed.max_completion_tokens ?? parsed.max_tokens;
  return typeof own === 'number' && Number.isSafeInteger(own) && own > 0 ? Math.min(own, quoted) : quoted;
}

/** The request as sent: its output limit replaced by what the database granted (T); every other byte as built. */
export function withOutputLimit(body: string, granted: number): string {
  const parsed = JSON.parse(body) as Record<string, unknown>;
  if (parsed.max_completion_tokens !== undefined) parsed.max_completion_tokens = granted;
  else parsed.max_tokens = granted;
  return JSON.stringify(parsed);
}

/** The prompt price the charge puts on `tokens` prompt tokens (1e-12 USD per million), never above the bound's `ceiling`. */
function chargedPrompt(ceiling: bigint, pricing: NominalPricing | undefined, tokens: number): bigint {
  if (!pricing) return ceiling;
  const charged = decimal(selectNominalPrices(pricing, tokens).prompt);
  return charged < ceiling ? charged : ceiling;
}

/** The least the first call of a turn needs, in USD rounded up to 12 places (turn_open's minCredits, BILL-ACTUAL): the input estimate
 * of `bytes` (the part of the request known before the open, so never more than the real one) at the charged prompt price of the
 * quote's nominal table, as inEstUsd, and a sentence or two of output. The open refuses below it without spending anything; the
 * call's own begin then decides on the full request. */
export function leastCallUsd(value: OpenRouterLimits, bytes: number, pricing: NominalPricing): string {
  const limits = openRouterLimits.parse(value);
  const count = Math.ceil(Math.max(bytes, 0) * 10 / BYTES_PER_TOKEN_TENTHS), tokens = BigInt(count);
  const total = chargedPrompt(decimal(limits.promptUsdPerMillion), pricing, count) * tokens
    + decimal(limits.completionUsdPerMillion) * BigInt(MIN_VISIBLE_TOKENS);
  const usd12 = (total + 999_999n) / 1_000_000n + decimal(limits.requestUsd);
  const fraction = (usd12 % 1_000_000_000_000n).toString().padStart(12, '0').replace(/0+$/, '');
  return (usd12 / 1_000_000_000_000n).toString() + (fraction ? '.' + fraction : '');
}
