/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
import { openRouterAdapter } from '../turn/provider/openRouterAdapter';
import { decodeOpenRouterStreamObservation } from '../turn/provider/openRouterEvidence';
import type { CallIdentity, TransportObservation } from '../turn/provider/fixtureAdapter';
import type { OpenRouterIdentity } from '../turn/provider/openRouterEvidence';
import type { NominalPricing } from '../../shared/nominalPricing';
import type { RuntimeBudget } from '../turn/settings/budget';
import { openRouterAccount } from '../models/openRouterKey';
import type { PlannedSample, Route } from './plan';
import type { Receipt } from './evaluate';

/*
 * MODEL-ADMIT: one paid sample, sent the way the #665 executor sent it (scripts/payg-profile/executor.ts executePlan): the
 * production adapter's structural check, timeout, exact money and identity handling, never an automatic resend, and at most three
 * lookups of the same generation id when the response lacks cost, tokens or the provider name. Only a known, consistent receipt
 * counts; everything else stops the run. No request text, response text, key or header leaves this file.
 */
export type SendRoute = Route & { pricingHash: string; nominal: NominalPricing };
export type SendOutcome =
  | { kind: 'receipt'; receipt: Receipt; providerId: string }
  /** Not sent: no cost (the adapter refused the request before any network call). */
  | { kind: 'not_sent' }
  /** Sent, but no usable receipt. costUsd is what a final observation reported, or null when unknown. */
  | { kind: 'failed'; reason: 'ambiguous_send' | 'region_blocked' | 'route_unavailable' | 'content_refused' | 'receipt_conflict'
    | 'no_receipt';
    costUsd: string | null };

const integer = (value: unknown): number | null =>
  typeof value === 'string' && /^\d+$/.test(value) && Number.isSafeInteger(Number(value)) ? Number(value) : null;

export function sampleIdentity(sample: PlannedSample, route: SendRoute, key: string): CallIdentity & OpenRouterIdentity {
  return { provider: 'openrouter', account: openRouterAccount(key), model: route.model, protocol: 'openrouter-chat-v1',
    providerLimits: route.limits, outputLimit: sample.O, upperUsd: sample.upperUsd, payg: {
      policyId: 'model-admission', policyVersion: 'model-admission', profileVersion: 'NOT_ADMITTED', evidenceVersion: 'NOT_COLLECTED',
      pricingHash: route.pricingHash, endpointTag: route.limits.providerSlug, templateTokens: 4096, marginTokens: 4096,
      nominalPricing: route.nominal, bytes: sample.B, promptTokensUpper: sample.T, messages: sample.messages, tools: sample.tools,
      schemaBytes: sample.schemaBytes } };
}

type Observed = { providerId: string | null; final: boolean; costUsd: string | null; prompt: number | null; completion: number | null;
  reasoning: number | null; cached: number | null; cacheWrite: number | null; providerName: unknown; finishReason: unknown;
  regionBlocked: boolean; noEndpoints: boolean; contentRefused: boolean; conflict: boolean; source: 'response' | 'lookup' };

function observe(adapter: ReturnType<typeof openRouterAdapter>, observation: TransportObservation,
  identity: CallIdentity & OpenRouterIdentity, source: 'response' | 'lookup', expectedId?: string): Observed {
  const evidence = adapter.evidence(observation, identity, source, expectedId);
  const usage = evidence.usage;
  let providerName: unknown = null, finishReason: unknown = null, regionBlocked = false, noEndpoints = false, contentRefused = false;
  try {
    const raw = observation.rawBodyEncoding ? decodeOpenRouterStreamObservation(observation).toString('utf8') : observation.rawBody;
    const value = JSON.parse(raw);
    providerName = source === 'lookup' ? value.data?.provider_name : value.provider;
    finishReason = source === 'lookup' ? value.data?.finish_reason : value.choices?.[0]?.finish_reason;
    const nativeFinish = source === 'lookup' ? value.data?.native_finish_reason : value.choices?.[0]?.native_finish_reason;
    contentRefused = finishReason === 'content_filter' || nativeFinish === 'refusal';
    regionBlocked = observation.httpStatus === 403 && value.error?.code === 403
      && value.error?.metadata?.failed_routing_step === 'Gate Endpoints with Geo Restrictions';
    // OpenRouter found no endpoint it may serve the route on (e.g. a workspace limited to its own provider keys).
    noEndpoints = source === 'response' && observation.httpStatus === 404 && value.error?.code === 404 && !value.id;
  } catch { /* Unknown metadata is not a verified route. */ }
  return { providerId: evidence.providerId, final: evidence.final, costUsd: evidence.cost, source,
    prompt: integer(usage?.inputTokens), completion: integer(usage?.outputTokens), reasoning: integer(usage?.reasoningTokens),
    cached: integer(usage?.cachedTokens), cacheWrite: integer(usage?.cacheCreationTokens), providerName, finishReason,
    regionBlocked, noEndpoints, contentRefused,
    conflict: 'rejectedReason' in evidence && evidence.rejectedReason === 'identity_or_response_mismatch' };
}

export async function sendSample(input: { sample: PlannedSample; body: string; route: SendRoute; key: string;
  budget: RuntimeBudget; transport?: typeof fetch }): Promise<SendOutcome> {
  const { sample, route } = input;
  const identity = sampleIdentity(sample, route, input.key);
  const adapter = openRouterAdapter({ credential: async () => input.key, transport: input.transport, allowWorkspaceRead: true,
    budget: input.budget });
  let send: () => Promise<TransportObservation>;
  // prepareDispatch is structural and credential-only; it never sends.
  try { send = await adapter.prepareDispatch({ input: input.body }, identity); } catch { return { kind: 'not_sent' }; }
  const observations: Observed[] = [];
  try { observations.push(observe(adapter, await send(), identity, 'response')); }
  catch { return { kind: 'failed', reason: 'ambiguous_send', costUsd: null }; }
  const first = observations[0]!;
  if (first.regionBlocked) return { kind: 'failed', reason: 'region_blocked', costUsd: null };
  if (first.noEndpoints && !first.providerId) return { kind: 'failed', reason: 'route_unavailable', costUsd: null };
  if (first.contentRefused) return { kind: 'failed', reason: 'content_refused', costUsd: first.costUsd };
  const id = first.providerId;
  const complete = (o: Observed) => o.final && o.prompt !== null && o.completion !== null && o.providerName === route.providerName;
  if (id && !complete(first) && !first.conflict) {
    for (let attempt = 1; attempt <= 3; attempt++) {
      try {
        const looked = observe(adapter, await adapter.lookup(id, identity), identity, 'lookup', id);
        observations.push(looked);
        if (looked.contentRefused || complete(looked) || looked.conflict) break;
      } catch { /* A failed lookup is retried, at most three times in all. */ }
    }
  }
  const finals = observations.filter(o => o.final);
  if (observations.some(o => o.contentRefused)) return { kind: 'failed', reason: 'content_refused', costUsd: finals.at(-1)?.costUsd ?? null };
  const valid = observations.filter(complete).at(-1);
  const conflict = observations.some(o => o.conflict || (o.reasoning !== null && o.completion !== null && o.reasoning > o.completion))
    || finals.some(o => o.costUsd !== finals[0]?.costUsd)
    || observations.some(o => valid && ((o.prompt !== null && o.prompt !== valid.prompt)
      || (o.completion !== null && o.completion !== valid.completion)));
  if (conflict) return { kind: 'failed', reason: 'receipt_conflict', costUsd: null };
  // A full receipt from another provider is still a receipt: the judgment refuses it as the wrong route.
  const named = valid ?? observations.filter(o => o.final && o.prompt !== null && o.completion !== null
    && typeof o.providerName === 'string').at(-1);
  if (!named || !id || named.costUsd === null) return { kind: 'failed', reason: 'no_receipt', costUsd: finals.at(-1)?.costUsd ?? null };
  return receiptOf(named, first, id);
}

function receiptOf(valid: Observed, first: Observed, id: string): SendOutcome {
  return { kind: 'receipt', providerId: id, receipt: {
    promptTokens: valid.prompt!, completionTokens: valid.completion!, costUsd: valid.costUsd!,
    cachedTokens: valid.cached ?? first.cached, cacheWriteTokens: valid.cacheWrite ?? first.cacheWrite,
    finishReason: typeof valid.finishReason === 'string' ? valid.finishReason : null,
    providerName: typeof valid.providerName === 'string' ? valid.providerName : null } };
}
