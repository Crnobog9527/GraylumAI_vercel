/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
import { describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import { groundedCardTool } from '../agent/groundedCard';
import { modelCall, type ModelCall } from '../call';
import type { TurnDatabase } from '../db';
import type { CounterStore } from '../limiter';
import { openRouterAdapter } from './openRouterAdapter';
import { openRouterBound } from './openRouterPolicy';
import { refusesStrictLimits, withAcceptedTools } from './toolStrictness';

const card = groundedCardTool(() => ({ current: '', user: [] }));
const limits = { providerSlug: 'anthropic', contextTokens: 100_000, promptUsdPerMillion: '2', completionUsdPerMillion: '10', requestUsd: '0' };
const bound = openRouterBound(limits, 100);
const bodyFor = (model: string) => JSON.stringify({ model, stream: false, store: false, messages: [{ role: 'user', content: 'hi' }],
  tools: [{ type: 'function', function: { name: card.name, description: card.description, parameters: z.toJSONSchema(card.parameters!), strict: true } }],
  max_tokens: 100, provider: bound.routing });

/** The bytes modelCall really sends for a model. */
async function sentFor(model: string): Promise<string> {
  const call: ModelCall = { modelId: '10000000-0000-4000-8000-000000000001', upperUsd: bound.upperUsd, multiplier: '3', concurrency: 4,
    identity: { provider: 'openrouter', account: 'test', model, protocol: 'openrouter-chat-v1', providerLimits: limits, outputLimit: 100,
      upperUsd: bound.upperUsd },
    pricing: { version: 'nominal-v1', pricingHash: 'a'.repeat(64), endpointTag: 'anthropic',
      tiers: [{ minPromptTokens: 0, prompt: '2', completion: '10', request: '0' }], timeOfDay: [] } };
  const quiet = { sessionTombstoned: false, accountErasing: false, voiceSourceRevoked: false };
  const db = { begin: async () => ({ state: 'running', status: 'dispatched', ...quiet }), identity: async () => ({ status: 'identified' }),
    record: async () => ({ status: 'ok', creditsLow: false, ...quiet }) } as unknown as TurnDatabase;
  const slots: CounterStore = { take: async () => 1, drop: async () => undefined };
  const transport = vi.fn(async (_url: unknown, _init?: RequestInit) => new Response(JSON.stringify({ id: 'gen-1', object: 'chat.completion',
    created: 1, model, choices: [{ index: 0, message: { role: 'assistant', content: 'hello' }, finish_reason: 'stop' }],
    usage: { prompt_tokens: 10, completion_tokens: 4, total_tokens: 14, cost: '0.003' } }), { headers: { 'x-generation-id': 'gen-1' } }));
  await modelCall({ db, slots, actorId: 'a', turnId: 1, nextSeq: () => 1, sleep: async () => {},
    adapter: openRouterAdapter({ credential: async () => 'KEY', transport: transport as unknown as typeof fetch, allowAgentTools: true }) }, call, bodyFor(model));
  return String(transport.mock.calls[0]![1]!.body);
}

describe('strict tools and Claude 5.6 (staging turn 7229)', () => {
  it('knows the models that refuse them', () => {
    for (const model of ['anthropic/claude-sonnet-5.6', 'anthropic/claude-opus-5.6', 'anthropic/claude-opus-5.10', 'anthropic/claude-sonnet-6'])
      expect(refusesStrictLimits(model), model).toBe(true);
    for (const model of ['anthropic/claude-sonnet-5.5', 'anthropic/claude-opus-5', 'openai/gpt-6-luna', 'google/gemini-3.5-flash'])
      expect(refusesStrictLimits(model), model).toBe(false);
  });

  it('sends the question card to Claude 5.6 without strict, its limits still in the schema', async () => {
    const [tool] = JSON.parse(await sentFor('anthropic/claude-sonnet-5.6')).tools;
    expect(tool.function).not.toHaveProperty('strict');
    expect(tool.function.name).toBe(card.name);
    expect(tool.function.parameters).toEqual(JSON.parse(JSON.stringify(z.toJSONSchema(card.parameters!))));
    expect(JSON.stringify(tool.function.parameters)).toContain('"maxItems":5');
  });

  it('keeps the exact bytes for every other model and for a request without tools', async () => {
    expect(await sentFor('anthropic/claude-opus-5.5')).toBe(bodyFor('anthropic/claude-opus-5.5'));
    const plain = JSON.stringify({ model: 'anthropic/claude-opus-5.6', messages: [] });
    expect(withAcceptedTools('anthropic/claude-opus-5.6', plain)).toBe(plain);
  });
});
