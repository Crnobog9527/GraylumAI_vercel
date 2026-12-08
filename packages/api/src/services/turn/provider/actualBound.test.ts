/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
import { describe, expect, it } from 'vitest';
import { actualCallBound, ActualBoundError, leastCallUsd, MIN_VISIBLE_TOKENS, minOutputTokens, withOutputLimit } from './actualBound';
import { openRouterBound, PROMPT_FRAME_TOKENS, type OpenRouterLimits } from './openRouterPolicy';
import { decimal } from './decimal';
import { deriveFrozenPrices, deriveListPrices } from '../../../shared/modelPriceBound';
import { normalizeEndpointPricing } from '../../../shared/modelPricing';
import type { NominalPricing } from '../../../shared/nominalPricing';

// An Opus-like route: a 1M-token window, $5 / $25 per million, a cache write at $6.25. Its limits and nominal table are derived as
// a quote derives them (quote.ts routeLimits): the limits' promptUsdPerMillion is the bound's, the higher cache-write price.
const MODEL = 'anthropic/claude-opus';
const endpoint = normalizeEndpointPricing('anthropic', 1_000_000,
  { prompt: '0.000005', completion: '0.000025', input_cache_write: '0.00000625' });
const frozen = deriveFrozenPrices(MODEL, endpoint, 1_000_000);
const listed = deriveListPrices(endpoint, 'a'.repeat(64), MODEL);
if (typeof frozen === 'string' || typeof listed === 'string') throw new Error('fixture route not admissible');
const opus: OpenRouterLimits = { providerSlug: 'anthropic', contextTokens: 1_000_000, promptUsdPerMillion: frozen.promptUsdPerMillion,
  completionUsdPerMillion: frozen.completionUsdPerMillion, requestUsd: frozen.requestUsd,
  ...(frozen.cacheWriteUsdPerMillion === undefined ? {} : { cacheWriteUsdPerMillion: frozen.cacheWriteUsdPerMillion }) };
const opusPricing: NominalPricing = listed;
const body = (text: string, extra: Record<string, unknown> = {}) =>
  JSON.stringify({ model: 'anthropic/claude-opus', messages: [{ role: 'user', content: text }], max_tokens: 32000, ...extra });
/** The database's bound of a call granted `t` tokens: ceil to 12 places of inBoundUsd + t x outUsd (turn_call_begin, 0554). */
function databaseUpper(inBound: string, out: string, t: number): bigint {
  const toUnits18 = (value: string) => { const [w, f = ''] = value.split('.'); return BigInt(w!) * 10n ** 18n + BigInt(f.padEnd(18, '0')); };
  const total = toUnits18(inBound) + toUnits18(out) * BigInt(t);
  return (total + 999_999n) / 1_000_000n;
}

describe('BILL-ACTUAL actualCallBound', () => {
  it('prices a large-context model on its request, never on its whole window (the Opus refusal of 12-07 must not come back)', () => {
    const request = body('写一段开场白。'.repeat(2000));
    const measured = actualCallBound(opus, request, 32000);
    const window = openRouterBound(opus, 32000).upperUsd;
    // The whole window would be about $6.25 a call, above U_fast ($3): every turn refused at the open.
    expect(Number(window)).toBeGreaterThan(3);
    const upper = Number(measured.inBoundUsd) + 32000 * Number(measured.outUsd);
    expect(upper).toBeLessThan(1.5);
    expect(measured.promptTokensUpper).toBe(Buffer.byteLength(request) + PROMPT_FRAME_TOKENS);
  });

  it('gives exactly the bound the adapter recomputes for any granted output', () => {
    const request = body('hello '.repeat(300));
    const measured = actualCallBound(opus, request, 32000);
    const limits = { ...opus, promptTokensUpper: measured.promptTokensUpper };
    for (const t of [1, 100, 1024, 4097, 31999, 32000]) {
      expect(databaseUpper(measured.inBoundUsd, measured.outUsd, t)).toBe(decimal(openRouterBound(limits, t).upperUsd));
    }
  });

  // #2116 round 4: the estimate is compared with the charge, which puts every prompt token (cache writes too) at the prompt price
  // (nominalCost); priced at the cache-write price it ran a quarter high and refused turns the balance could pay for. #2123 read
  // the limits' promptUsdPerMillion for it, which a real route's limits already hold at the cache-write price ($6.25 here), so the
  // validation still found free chat needing 10 credits, not 9: the price comes from the quote's nominal table.
  it('estimates at 2.5 bytes per token at the prompt price the charge uses, never above the bound', () => {
    expect(opus.promptUsdPerMillion).toBe('6.25');
    const request = body('x'.repeat(10_000));
    const measured = actualCallBound(opus, request, 32000, undefined, opusPricing);
    const tokens = Math.ceil(Buffer.byteLength(request) / 2.5);
    expect(Number(measured.inEstUsd)).toBeCloseTo(tokens * 5 / 1e6, 12);
    expect(Number(measured.inEstUsd)).toBeLessThanOrEqual(Number(measured.inBoundUsd));
    expect(Number(measured.outUsd)).toBeCloseTo(25 / 1e6, 15);
    // Without the table (the admission's smallest-call bound, which reads only the bound), the estimate never drops below it.
    expect(Number(actualCallBound(opus, request, 32000).inEstUsd)).toBeCloseTo(tokens * 6.25 / 1e6, 12);
  });

  it('keeps the output limit within what the window leaves, and refuses a request with no room', () => {
    const small = { ...opus, contextTokens: 20_000 };
    const request = body('y'.repeat(5_000));
    const measured = actualCallBound(small, request, 32000);
    expect(measured.outputLimit).toBe(20_000 - measured.promptTokensUpper);
    expect(() => actualCallBound(small, body('y'.repeat(20_000)), 32000)).toThrow(ActualBoundError);
  });

  it('asks for a sentence or two plus what the reasoning setting may spend first', () => {
    expect(minOutputTokens({ reasoning: { enabled: false } })).toBe(MIN_VISIBLE_TOKENS);
    expect(minOutputTokens({ reasoning: { max_tokens: 4000 } })).toBe(4000 + MIN_VISIBLE_TOKENS);
    expect(minOutputTokens({ reasoning_effort: 'high' })).toBe(5120);
    expect(minOutputTokens({ reasoning: { effort: 'low' } })).toBe(2048);
    expect(minOutputTokens({ reasoning_effort: 'none' })).toBe(MIN_VISIBLE_TOKENS);
    expect(minOutputTokens({})).toBe(2 * MIN_VISIBLE_TOKENS);
    expect(() => minOutputTokens({ reasoning_effort: 'unknown' })).toThrow(ActualBoundError);
    expect(actualCallBound(opus, body('z', { reasoning_effort: 'high' }), 3000).minOutput).toBe(3000);
  });

  it('changes only the output limit of the request it sends', () => {
    const request = body('同样的内容', { temperature: 0.7 });
    const sent = withOutputLimit(request, 1234);
    expect(JSON.parse(sent)).toEqual({ ...JSON.parse(request), max_tokens: 1234 });
    expect(Buffer.byteLength(sent)).toBeLessThanOrEqual(Buffer.byteLength(request));
    const other = JSON.stringify({ model: 'm', messages: [], max_completion_tokens: 9000 });
    expect(JSON.parse(withOutputLimit(other, 10))).toEqual({ model: 'm', messages: [], max_completion_tokens: 10 });
  });

  it('prices the least first call from what is known before the open', () => {
    // 2500 bytes = 1000 tokens at the $5/M prompt price (not the $6.25/M cache write), plus 1024 output tokens at $25/M.
    expect(leastCallUsd(opus, 2500, opusPricing)).toBe('0.0306');
    expect(leastCallUsd(opus, 0, opusPricing)).toBe('0.0256');
  });
});
