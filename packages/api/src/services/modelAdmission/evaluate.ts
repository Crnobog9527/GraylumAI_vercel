/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
import { decimal } from '../turn/provider/decimal';
import { ADMISSION_RUN_REFERENCE_PREFIX, LIGHT_PROBE_SCOPE, PAYG_PROFILE_MAX_BYTES, paygProductionProfile }
  from '../turn/admission/paygHostPolicy';
import type { ReasoningPolicy } from '../turn/admission/reasoningPolicy';
import { PROBE_OUTPUT, STRESS_OUTPUT, type PlannedSample } from './plan';

/*
 * MODEL-ADMIT: the #665 per-receipt pass rules (scripts/payg-profile/sampling.ts recordSamples and outputPressurePassed), applied
 * to each light-probe receipt while the run goes, and the profile written when every probe passed. The profile's byte/token
 * ratios are the measured ones times 1.3 (Owner 2026-12-08), so a probe whose ratio times 1.3 is over the 0.7 limit fails.
 */
export type Receipt = {
  promptTokens: number; completionTokens: number; costUsd: string; cachedTokens: number | null; cacheWriteTokens: number | null;
  finishReason: string | null; providerName: string | null;
};
export type Verdict = { ok: true; rB: number; rT: number } | { ok: false; reason: SampleFailure };
export type SampleFailure = 'wrong_route' | 'prompt_ratio' | 'cache_accounting' | 'cost_over_bound' | 'output_over_limit'
  | 'output_limit_not_reached' | 'cache_not_observed';
/** P/B and P/T may not exceed this (the profile schema's limit). */
const MAX_RATIO = 0.7;
/** The margin on the measured ratios (Owner 2026-12-08 light probe). */
export const RATIO_MARGIN = 1.3;

/** Output stress passes when the call stopped for length with 90–100 % of the limit, reasoning included (#665 r6 decision). */
export function outputPressurePassed(finish: string | null, completion: number, O: number) {
  return finish === 'length' && completion <= O && 10 * completion >= 9 * O;
}

export function judgeSample(sample: PlannedSample, receipt: Receipt, providerName: string): Verdict {
  // The exact public endpoint provider name: a receipt from another provider is not evidence for this route.
  if (receipt.providerName !== providerName) return { ok: false, reason: 'wrong_route' };
  const P = receipt.promptTokens, rB = P / sample.B, rT = P / sample.T;
  // A ratio probe's ratios go into the profile with the margin, which must stay within the limit.
  const limit = sample.kind === 'output' ? MAX_RATIO : MAX_RATIO / RATIO_MARGIN;
  if (!(rB > 0) || rB > limit || rT > limit) return { ok: false, reason: 'prompt_ratio' };
  const { cachedTokens: read, cacheWriteTokens: write } = receipt;
  if ((read !== null && read > P) || (write !== null && write > P) || (read !== null && write !== null && read + write > P))
    return { ok: false, reason: 'cache_accounting' };
  if (decimal(receipt.costUsd) > decimal(sample.upperUsd)) return { ok: false, reason: 'cost_over_bound' };
  if (receipt.completionTokens > sample.O) return { ok: false, reason: 'output_over_limit' };
  if (sample.kind === 'output' && !outputPressurePassed(receipt.finishReason, receipt.completionTokens, sample.O))
    return { ok: false, reason: 'output_limit_not_reached' };
  return { ok: true, rB, rT };
}

/** The cache probe repeats the ratio probe: the provider must report a cache write on either call or a cache read on the second. */
export function cacheObserved(first: { cacheWrite?: number | null } | undefined, second: { cacheRead?: number | null;
  cacheWrite?: number | null }) {
  return (first?.cacheWrite ?? 0) > 0 || (second.cacheRead ?? 0) > 0 || (second.cacheWrite ?? 0) > 0;
}

/** What the admission run grants: the purposes and request formats of the existing full-matrix profiles (Sonnet and Gemini Flash
 * in runtime_payg), now on light-probe evidence (Owner 2026-12-08). Organizer purposes and image input are not granted. */
export const ADMISSION_PURPOSES = ['ordinary', 'skill', 'skill_matching', 'report', 'fusion_review', 'fusion_summary',
  'fusion_compare'] as const;
export const ADMISSION_FORMATS = ['agent-turn-v5-stream', 'serial-tools-v4-stream', 'serial-tools-v6-reasoning',
  'fusion-json-v1-stream', 'fusion-text-v1-stream'] as const;
/** The mentor offers its research tools all or nothing and needs nine (paygHostPolicy maxTools). */
const ADMISSION_MAX_TOOLS = 9;

export type PassedSample = PlannedSample & { rB: number; rT: number };

/** The production-shaped profile of a run whose every probe passed, or null when it does not validate. */
export function buildProfile(input: { runId: string; manifestHash: string; model: string; endpointTag: string; outputLimit: number;
  reasoning: readonly ReasoningPolicy[]; samples: readonly PassedSample[] }) {
  const reference = `${ADMISSION_RUN_REFERENCE_PREFIX}${input.runId}`;
  const ratio = input.samples.filter(s => s.kind !== 'output');
  // The judgment kept every ratio times the margin within 0.7; rounding up never goes past it.
  const margin = (n: number) => Math.min(MAX_RATIO, Math.ceil(n * RATIO_MARGIN * 1e6) / 1e6);
  const outputs = (reasoning: ReasoningPolicy) => input.samples.filter(s => s.kind === 'output'
    && JSON.stringify(s.reasoning) === JSON.stringify(reasoning)).length;
  const profile = {
    model: input.model, endpointTag: input.endpointTag, protocol: 'openrouter-chat-v1', profileVersion: reference,
    evidenceVersion: reference, admissionPath: 'empirical', templateTokens: 4096, marginTokens: 4096,
    maxBytes: PAYG_PROFILE_MAX_BYTES, maxMessages: 128, maxTools: ADMISSION_MAX_TOOLS, maxSchemaBytes: 16384,
    purposes: [...ADMISSION_PURPOSES], requestFormats: [...ADMISSION_FORMATS],
    reasoningVariants: input.reasoning.map(reasoning => ({
      reasoning, outputLimit: input.outputLimit, testedOutputLimit: STRESS_OUTPUT, evidenceReference: reference,
      manifestHash: input.manifestHash, includesReasoning: true, outputStressSamples: outputs(reasoning),
    })),
    outputLimit: input.outputLimit,
    evidence: {
      scope: LIGHT_PROBE_SCOPE, reference, manifestHash: input.manifestHash, probes: input.samples.length,
      ratioMargin: RATIO_MARGIN, toolFormatChecked: input.samples.some(s => s.kind === 'tools'),
      maxPromptToBytes: margin(Math.max(...ratio.map(s => s.rB))), maxPromptToUpper: margin(Math.max(...ratio.map(s => s.rT))),
      outputLimit: input.outputLimit, testedOutputLimit: STRESS_OUTPUT, outputSemantics: 'max-tokens-includes-reasoning',
      includesReasoning: true, cacheCovered: input.samples.some(s => s.kind === 'cache'), costBoundPassed: true,
    },
  };
  const parsed = paygProductionProfile.safeParse(profile);
  return parsed.success && PROBE_OUTPUT <= input.outputLimit ? parsed.data : null;
}
