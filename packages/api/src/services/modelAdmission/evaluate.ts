/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
import { decimal } from '../turn/provider/decimal';
import { ADMISSION_RUN_REFERENCE_PREFIX, PAYG_PROFILE_MAX_BYTES, paygProductionProfile } from '../turn/admission/paygHostPolicy';
import type { ReasoningPolicy } from '../turn/admission/reasoningPolicy';
import { MATRIX_OUTPUT, STRESS_OUTPUT, type PlannedSample } from './plan';

/*
 * MODEL-ADMIT: the #665 pass rules (scripts/payg-profile/sampling.ts recordSamples and outputPressurePassed), applied to one
 * receipt at a time while the run goes, and the profile written when every sample passed. Nothing here is looser than #665.
 */
export type Receipt = {
  promptTokens: number; completionTokens: number; costUsd: string; cachedTokens: number | null; cacheWriteTokens: number | null;
  finishReason: string | null; providerName: string | null;
};
export type Verdict = { ok: true; rB: number; rT: number } | { ok: false; reason: SampleFailure };
export type SampleFailure = 'wrong_route' | 'prompt_ratio' | 'cache_accounting' | 'cost_over_bound' | 'output_over_limit'
  | 'output_limit_not_reached';
/** P/B and P/T may not exceed this (the profile schema's limit). */
const MAX_RATIO = 0.7;

/** Output stress passes when the call stopped for length with 90–100 % of the limit, reasoning included (#665 r6 decision). */
export function outputPressurePassed(finish: string | null, completion: number, O: number) {
  return finish === 'length' && completion <= O && 10 * completion >= 9 * O;
}

export function judgeSample(sample: PlannedSample, receipt: Receipt, providerName: string): Verdict {
  // The exact public endpoint provider name: a receipt from another provider is not evidence for this route.
  if (receipt.providerName !== providerName) return { ok: false, reason: 'wrong_route' };
  const P = receipt.promptTokens, rB = P / sample.B, rT = P / sample.T;
  if (!(rB > 0) || rB > MAX_RATIO || rT > MAX_RATIO) return { ok: false, reason: 'prompt_ratio' };
  const { cachedTokens: read, cacheWriteTokens: write } = receipt;
  if ((read !== null && read > P) || (write !== null && write > P) || (read !== null && write !== null && read + write > P))
    return { ok: false, reason: 'cache_accounting' };
  if (decimal(receipt.costUsd) > decimal(sample.upperUsd)) return { ok: false, reason: 'cost_over_bound' };
  if (receipt.completionTokens > sample.O) return { ok: false, reason: 'output_over_limit' };
  if (sample.kind === 'output' && !outputPressurePassed(receipt.finishReason, receipt.completionTokens, sample.O))
    return { ok: false, reason: 'output_limit_not_reached' };
  return { ok: true, rB, rT };
}

/** What the admission run grants: the purposes and request formats the controller already accepted on full-matrix evidence
 * (the Sonnet and Gemini Flash profiles of runtime_payg). Organizer purposes and image input are not granted by the button. */
export const ADMISSION_PURPOSES = ['ordinary', 'skill', 'skill_matching', 'report', 'fusion_review', 'fusion_summary',
  'fusion_compare'] as const;
export const ADMISSION_FORMATS = ['agent-turn-v5-stream', 'serial-tools-v4-stream', 'serial-tools-v6-reasoning',
  'fusion-json-v1-stream', 'fusion-text-v1-stream'] as const;
/** The mentor offers its research tools all or nothing and needs nine (paygHostPolicy maxTools). */
const ADMISSION_MAX_TOOLS = 9;

export type PassedSample = PlannedSample & { rB: number; rT: number };

/** The production-shaped profile of a run whose every planned sample passed, or null when it does not validate. */
export function buildProfile(input: { runId: string; manifestHash: string; model: string; endpointTag: string; outputLimit: number;
  reasoning: readonly ReasoningPolicy[]; samples: readonly PassedSample[] }) {
  const reference = `${ADMISSION_RUN_REFERENCE_PREFIX}${input.runId}`;
  const ratio = input.samples.filter(s => s.kind !== 'output');
  const round = (n: number) => Math.ceil(n * 1e6) / 1e6;
  const profile = {
    model: input.model, endpointTag: input.endpointTag, protocol: 'openrouter-chat-v1', profileVersion: reference,
    evidenceVersion: reference, admissionPath: 'empirical', templateTokens: 4096, marginTokens: 4096,
    maxBytes: PAYG_PROFILE_MAX_BYTES, maxMessages: 128, maxTools: ADMISSION_MAX_TOOLS, maxSchemaBytes: 16384,
    purposes: [...ADMISSION_PURPOSES], requestFormats: [...ADMISSION_FORMATS],
    reasoningVariants: input.reasoning.map(reasoning => ({
      reasoning, outputLimit: input.outputLimit, testedOutputLimit: STRESS_OUTPUT, evidenceReference: reference,
      manifestHash: input.manifestHash, includesReasoning: true,
      outputStressSamples: input.samples.filter(s => s.kind === 'output'
        && JSON.stringify(s.reasoning) === JSON.stringify(reasoning)).length,
    })),
    outputLimit: input.outputLimit,
    evidence: {
      reference, manifestHash: input.manifestHash,
      distinctSamples: input.samples.filter(s => s.kind === 'matrix').length,
      messageStressSamples: input.samples.filter(s => s.kind === 'messages').length,
      maxVerifiedMessages: Math.max(0, ...input.samples.filter(s => s.kind === 'messages').map(s => s.messages)),
      completeCells: new Set(input.samples.filter(s => s.kind === 'matrix').map(s => `${s.category}:${s.band}`)).size,
      variantsPerCell: 4,
      maxPromptToBytes: round(Math.max(...ratio.map(s => s.rB))), maxPromptToUpper: round(Math.max(...ratio.map(s => s.rT))),
      outputLimit: input.outputLimit, testedOutputLimit: STRESS_OUTPUT, outputSemantics: 'max-tokens-includes-reasoning',
      includesReasoning: true, cacheCovered: true, costBoundPassed: true,
    },
  };
  const parsed = paygProductionProfile.safeParse(profile);
  return parsed.success && MATRIX_OUTPUT <= input.outputLimit ? parsed.data : null;
}
