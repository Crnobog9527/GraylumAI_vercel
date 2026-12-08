/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
import { expect, it } from 'vitest';
import { matchedProfile, paygProductionProfile } from './paygHostPolicy';

// MODEL-ADMIT (Owner 2026-12-08): the light probe is accepted as evidence next to the full matrix and the Fusion shape.
const reference = 'model-admit-30000000-0000-4000-8000-000000000001';
function light() {
  return { model: 'google/gemini-3.8-flash', endpointTag: 'google-vertex', protocol: 'openrouter-chat-v1', profileVersion: reference,
    evidenceVersion: reference, admissionPath: 'empirical', templateTokens: 4096, marginTokens: 4096, maxBytes: 196608, maxMessages: 128,
    maxTools: 9, maxSchemaBytes: 16384, purposes: ['ordinary', 'skill', 'report', 'fusion_review'],
    requestFormats: ['agent-turn-v5-stream', 'serial-tools-v6-reasoning', 'fusion-json-v1-stream'],
    reasoningVariants: [{ reasoning: { effort: 'low' }, outputLimit: 32768, testedOutputLimit: 2048, evidenceReference: reference,
      manifestHash: 'a'.repeat(64), outputStressSamples: 1, includesReasoning: true }],
    outputLimit: 32768,
    evidence: { scope: 'light-probe', reference, manifestHash: 'a'.repeat(64), probes: 4, ratioMargin: 1.3, toolFormatChecked: true,
      maxPromptToBytes: 0.39, maxPromptToUpper: 0.31, outputLimit: 32768, testedOutputLimit: 2048,
      outputSemantics: 'max-tokens-includes-reasoning', includesReasoning: true, cacheCovered: true, costBoundPassed: true },
  } as Record<string, unknown> & { evidence: Record<string, unknown>; reasoningVariants: Array<Record<string, unknown>> };
}
const ok = (profile: unknown) => paygProductionProfile.safeParse(profile).success;

it('accepts a light-probe profile for every purpose it lists, with one output-limit call per reasoning setting', () => {
  const profile = light();
  expect(ok(profile)).toBe(true);
  const parsed = paygProductionProfile.parse(profile);
  const policy = { modelId: 'm', model: profile.model, protocol: 'openrouter-chat-v1',
    providerLimits: { providerSlug: 'google-vertex', contextTokens: 1048576 } } as never;
  expect(matchedProfile([parsed], policy, [{ modelId: 'm', phase: 'skill', outputLimit: 32768,
    requestFormat: 'agent-turn-v5-stream', reasoning: { effort: 'low' } }])).toBe(parsed);
});

it('refuses a light probe that skipped a step, kept no margin, or went past the ratio limit', () => {
  for (const patch of [{ cacheCovered: false }, { toolFormatChecked: false }, { ratioMargin: 1 }, { probes: 3 },
    { maxPromptToBytes: 0.71 }, { scope: 'other' }]) {
    const profile = light();
    Object.assign(profile.evidence, patch);
    expect(ok(profile)).toBe(false);
  }
  const noStop = light();
  noStop.reasoningVariants[0]!.outputStressSamples = 0;
  expect(ok(noStop)).toBe(false);
});

it('a full-matrix profile still needs two output-limit calls; a light probe cannot be borrowed', () => {
  const full = light();
  full.evidence = { reference, manifestHash: 'a'.repeat(64), distinctSamples: 60, messageStressSamples: 12, maxVerifiedMessages: 128,
    completeCells: 15, variantsPerCell: 4, maxPromptToBytes: 0.39, maxPromptToUpper: 0.31, outputLimit: 32768, testedOutputLimit: 2048,
    outputSemantics: 'max-tokens-includes-reasoning', includesReasoning: true, cacheCovered: true, costBoundPassed: true };
  expect(ok(full)).toBe(false);
  full.reasoningVariants[0]!.outputStressSamples = 2;
  expect(ok(full)).toBe(true);
  const borrower = { ...light(), model: 'anthropic/claude-opus-5.5', endpointTag: 'anthropic',
    evidenceSource: { model: 'anthropic/claude-sonnet-5.5', endpointTag: 'anthropic', basis: 'same-family-tokenizer' } };
  expect(ok(borrower)).toBe(false);
});
