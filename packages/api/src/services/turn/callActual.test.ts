/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
import { describe, expect, it, vi } from 'vitest';
import { openRouterAdapter } from './provider/openRouterAdapter';
import { openRouterBound } from './provider/openRouterPolicy';
import { actualCallBound } from './provider/actualBound';
import { modelCall, type ModelCall } from './call';
import type { CounterStore } from './limiter';
import { TurnDatabaseError, type TurnDatabase } from './db';
vi.mock('../ownerAlerts/notify', () => ({ notifyOwner: vi.fn(async () => {}), OWNER_ALERT_TURN_BUDGET_MS: 2000 }));

/*
 * BILL-ACTUAL (Owner 2026-12-08): a model call of a turn billed on its actual usage is priced on its own request, sent with the output
 * limit the database granted, and ends the turn as TURN_BALANCE_CUT when the provider stopped there because the balance ran out.
 * These run the real adapter, so the bound the database is told and the one the adapter recomputes must agree byte for byte.
 */
const limits = { providerSlug: 'synthetic', contextTokens: 10000, promptUsdPerMillion: '2', completionUsdPerMillion: '10', requestUsd: '0' };
const identity = { provider: 'openrouter' as const, account: 'test', model: 'test/model', protocol: 'openrouter-chat-v1' as const,
  providerLimits: limits, outputLimit: 100, upperUsd: openRouterBound(limits, 100).upperUsd };
const call: ModelCall = { modelId: '10000000-0000-4000-8000-000000000001', identity, upperUsd: identity.upperUsd, multiplier: '6',
  concurrency: 4, pricing: { version: 'nominal-v1', pricingHash: 'a'.repeat(64), endpointTag: 'synthetic/exact',
    tiers: [{ minPromptTokens: 0, prompt: '2', completion: '10', request: '0' }], timeOfDay: [] } };
const body = JSON.stringify({ model: identity.model, stream: false, store: false, messages: [{ role: 'user', content: 'hi' }],
  max_tokens: 100, provider: openRouterBound(limits, identity.outputLimit).routing });
const completion = (finish: string) => JSON.stringify({ id: 'gen-a', object: 'chat.completion', created: 1, model: identity.model,
  choices: [{ index: 0, message: { role: 'assistant', content: 'half of it' }, finish_reason: finish }],
  usage: { prompt_tokens: 10, completion_tokens: 40, total_tokens: 50, cost: '0.0004' } });
const quiet = { sessionTombstoned: false, accountErasing: false, voiceSourceRevoked: false };
const slots: CounterStore = { take: async () => 1, drop: async () => undefined };

function harness(begun: Record<string, unknown> | Error) {
  const writes: Array<[string, Record<string, unknown>]> = [];
  let seq = 0;
  const db = {
    begin: vi.fn(async (a: Record<string, unknown>) => { writes.push(['begin', a]);
      if (begun instanceof Error) throw begun;
      return { state: 'running', status: 'dispatched', ...quiet, ...begun }; }),
    identity: vi.fn(async () => ({ status: 'identified' })),
    record: vi.fn(async (a: Record<string, unknown>) => { writes.push(['record', a]); return { status: a.status, creditsLow: false, ...quiet }; }),
  } as unknown as TurnDatabase;
  return { writes, deps: { db, slots, actorId: 'a', turnId: 1, nextSeq: () => ++seq, sleep: async () => {}, actual: true } };
}
const sentBodies = (transport: ReturnType<typeof vi.fn>) => transport.mock.calls.map(c => JSON.parse(String((c[1] as RequestInit).body)));

describe('BILL-ACTUAL model call', () => {
  it('tells begin its request measures, sends the granted output limit and ends as TURN_BALANCE_CUT at that limit', async () => {
    const h = harness({ grantedOutput: 40, balanceLimited: true });
    const transport = vi.fn(async () => new Response(completion('length'), { headers: { 'x-generation-id': 'gen-a' } }));
    await expect(modelCall({ ...h.deps, adapter: openRouterAdapter({ credential: async () => 'KEY', transport }) }, call, body,
      undefined, { cuttable: true })).rejects.toThrow('TURN_BALANCE_CUT');
    const measured = actualCallBound(limits, body, 100);
    expect(h.writes[0]![1].actual).toEqual({ inBoundUsd: measured.inBoundUsd, inEstUsd: measured.inEstUsd, outUsd: measured.outUsd,
      outputLimit: 100, minOutput: measured.minOutput, cuttable: true });
    expect(sentBodies(transport)[0]).toEqual({ ...JSON.parse(body), max_tokens: 40 });
    // Recorded and charged as any answered call, before the turn stops.
    expect(h.writes.map(([k, a]) => k + (a.status ? ':' + a.status : ''))).toEqual(['begin', 'record:ok']);
  });

  it('ends as TURN_BALANCE_CUT at that limit also when the cost is not final yet, leaving the call open for recovery', async () => {
    const h = harness({ grantedOutput: 40, balanceLimited: true });
    const noCost = JSON.stringify({ ...JSON.parse(completion('length')), usage: { prompt_tokens: 10, completion_tokens: 40, total_tokens: 50 } });
    const transport = vi.fn(async () => new Response(noCost, { headers: { 'x-generation-id': 'gen-a' } }));
    await expect(modelCall({ ...h.deps, adapter: openRouterAdapter({ credential: async () => 'KEY', transport }) }, call, body,
      undefined, { cuttable: true })).rejects.toThrow('TURN_BALANCE_CUT');
    expect(h.writes.map(([k]) => k)).toEqual(['begin']);
  });

  it('a request that asks for less than the quote (a voice rewrite: 4096 of 32000) is measured, frozen and sent at its own limit', async () => {
    const wide = { ...limits, contextTokens: 200000 };
    const rewrite: ModelCall = { ...call, identity: { ...identity, providerLimits: wide, outputLimit: 32000,
      upperUsd: openRouterBound(wide, 32000).upperUsd } };
    const asked = JSON.stringify({ ...JSON.parse(body), max_tokens: 4096 });
    const h = harness({ grantedOutput: 4096, balanceLimited: false });
    const transport = vi.fn(async () => new Response(completion('stop'), { headers: { 'x-generation-id': 'gen-a' } }));
    const out = JSON.parse(await modelCall({ ...h.deps, adapter: openRouterAdapter({ credential: async () => 'KEY', transport }) },
      rewrite, asked, undefined, { cuttable: true }));
    expect(out.choices[0].message.content).toBe('half of it');
    expect((h.writes[0]![1].actual as { outputLimit: number }).outputLimit).toBe(4096);
    expect(sentBodies(transport)[0].max_tokens).toBe(4096);
    expect(h.writes.map(([k, a]) => k + (a.status ? ':' + a.status : ''))).toEqual(['begin', 'record:ok']);
  });

  it('answers normally when the reply ended before the granted limit, or the use limit (not the balance) set it', async () => {
    for (const [begun, finish] of [[{ grantedOutput: 40, balanceLimited: true }, 'stop'], [{ grantedOutput: 100, balanceLimited: false }, 'length']] as const) {
      const h = harness(begun);
      const transport = vi.fn(async () => new Response(completion(finish), { headers: { 'x-generation-id': 'gen-a' } }));
      const out = JSON.parse(await modelCall({ ...h.deps, adapter: openRouterAdapter({ credential: async () => 'KEY', transport }) }, call, body,
        undefined, { cuttable: true }));
      expect(out.choices[0].message.content).toBe('half of it');
    }
  });

  it('a call that cannot be cut asks for its whole output; a first call the balance cannot start sends nothing', async () => {
    const h = harness(new TurnDatabaseError('TURN_INSUFFICIENT_CREDITS'));
    const transport = vi.fn();
    await expect(modelCall({ ...h.deps, adapter: openRouterAdapter({ credential: async () => 'KEY', transport }) }, call, body))
      .rejects.toThrow('TURN_INSUFFICIENT_CREDITS');
    expect((h.writes[0]![1].actual as { cuttable: boolean }).cuttable).toBe(false);
    expect(transport).not.toHaveBeenCalled();
    const big = harness(new TurnDatabaseError('TURN_CALL_TOO_LARGE'));
    await expect(modelCall({ ...big.deps, adapter: openRouterAdapter({ credential: async () => 'KEY', transport }) }, call, body))
      .rejects.toThrow('TURN_INPUT_TOO_LARGE');
  });

  it('a turn of the old shape keeps the old begin and its frozen output limit', async () => {
    const h = harness({});
    const transport = vi.fn(async () => new Response(completion('stop'), { headers: { 'x-generation-id': 'gen-a' } }));
    await modelCall({ ...h.deps, actual: false, adapter: openRouterAdapter({ credential: async () => 'KEY', transport }) }, call, body);
    expect(h.writes[0]![1]).not.toHaveProperty('actual');
    expect(sentBodies(transport)[0].max_tokens).toBe(100);
  });
});
