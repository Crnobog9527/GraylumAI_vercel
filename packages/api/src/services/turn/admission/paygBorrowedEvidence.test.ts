/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
import { expect, it } from 'vitest';
import doc from '../../../../../../docs/launch/evidence/opus-borrowed-20261207.json';
import { matchedProfile, paygProductionSettings } from './paygHostPolicy';
import { AGENT_TURN_REQUEST_FORMAT } from '../provider/providerRequest';

// POSITIONING-FIX 2026-12-07: Opus 5.5 carries the Sonnet 5.5 full-matrix evidence (Owner: no new paid sampling).
type Profile = typeof doc.profile;
const settings = (profiles: unknown[]) => ({ version: 1, enabled: true, policyVersion: 'test', profiles });
const copy = <T>(value: T): T => structuredClone(value);
const refused = (profiles: unknown[]) => {
  const parsed = paygProductionSettings.safeParse(settings(profiles));
  return parsed.success ? null : parsed.error.issues.map(i => i.message);
};
const opusPolicy = { modelId: 'opus', model: 'anthropic/claude-opus-5.5', protocol: 'openrouter-chat-v1',
  providerLimits: { providerSlug: 'anthropic', contextTokens: 1000000 } } as never;
const use = (reasoning: { effort: 'low' | 'medium' }, phase: 'skill' | 'fusion_summary' = 'skill') =>
  [{ modelId: 'opus', phase, outputLimit: 32768, requestFormat: phase === 'skill' ? AGENT_TURN_REQUEST_FORMAT : 'fusion-json-v1-stream', reasoning }];

it('the proposed Opus profile borrows the staging Sonnet evidence unchanged and admits positioning turns at medium', () => {
  const parsed = paygProductionSettings.parse(settings([doc.source, doc.profile]));
  expect(doc.profile.evidence).toEqual(doc.source.evidence);
  expect(matchedProfile(parsed.profiles, opusPolicy, use({ effort: 'medium' }))?.model).toBe('anthropic/claude-opus-5.5');
  // The fusion summary keeps working, at the Opus model's own direct low receipts and at medium.
  expect(matchedProfile(parsed.profiles, opusPolicy, use({ effort: 'low' }, 'fusion_summary'))).toBeDefined();
  expect(matchedProfile(parsed.profiles, opusPolicy, use({ effort: 'medium' }, 'fusion_summary'))).toBeDefined();
  // The profile it replaces never covered positioning.
  const before = paygProductionSettings.parse(settings([doc.source, doc.replaces]));
  expect(matchedProfile(before.profiles, opusPolicy, use({ effort: 'medium' }))).toBeUndefined();
});

it('refuses a borrowed profile without its source, or with evidence that differs from the source', () => {
  expect(refused([doc.profile])).toContain('PAYG_BORROWED_EVIDENCE_SOURCE');
  const changed = copy(doc.profile); changed.evidence.maxPromptToBytes = 0.5;
  expect(refused([doc.source, changed])).toContain('PAYG_BORROWED_EVIDENCE_SOURCE');
  // A source that itself borrows is no source.
  const source = { ...copy(doc.source), evidenceSource: doc.profile.evidenceSource };
  expect(refused([source, doc.profile])).not.toBeNull();
});

it('only the approved family pair, on its route, with a full matrix may borrow', () => {
  const other = (mutate: (p: Profile) => void) => { const p = copy(doc.profile); mutate(p); return refused([doc.source, p]); };
  expect(other(p => { p.evidenceSource.model = 'google/gemini-3.8-flash'; })).toContain('PAYG_BORROWED_EVIDENCE_NOT_ALLOWED');
  expect(other(p => { p.model = 'openai/gpt-6.1-sol'; p.endpointTag = 'openai'; })).toContain('PAYG_BORROWED_EVIDENCE_NOT_ALLOWED');
  expect(other(p => { (p.evidenceSource as { basis: string }).basis = 'similar'; })).not.toBeNull();
  // Fusion shape evidence is never borrowable, even from the same pair.
  const fusion = copy(doc.profile) as unknown as Record<string, unknown>;
  fusion.evidence = doc.replaces.evidence; fusion.purposes = ['fusion_summary']; fusion.requestFormats = ['fusion-json-v1-stream'];
  expect(refused([doc.source, fusion])).toContain('PAYG_BORROWED_EVIDENCE_NOT_ALLOWED');
});

it('another effort may lean on the same model\'s own truncation receipts only in a borrowed profile', () => {
  const [low, medium] = doc.profile.reasoningVariants;
  // Without its direct low variant, the medium variant has nothing to lean on.
  const alone = copy(doc.profile); alone.reasoningVariants = [medium];
  expect(refused([doc.source, alone])).toContain('PAYG_SAME_ROUTE_NONE_EVIDENCE_REQUIRED');
  const mismatched = copy(doc.profile); mismatched.reasoningVariants = [low, { ...medium, manifestHash: 'c'.repeat(64) }];
  expect(refused([doc.source, mismatched])).toContain('PAYG_SAME_ROUTE_NONE_EVIDENCE_REQUIRED');
  // A profile with its own evidence cannot use it.
  const sonnet = copy(doc.source) as unknown as { reasoningVariants: unknown[] };
  sonnet.reasoningVariants.push({ ...medium, evidenceReference: doc.source.reasoningVariants[0].evidenceReference,
    manifestHash: doc.source.reasoningVariants[0].manifestHash });
  expect(refused([sonnet])).toContain('PAYG_SAME_ROUTE_NONE_EVIDENCE_REQUIRED');
});
