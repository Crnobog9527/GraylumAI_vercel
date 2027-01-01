/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
import { isDeepStrictEqual } from 'node:util';
import { z } from 'zod';
import { workBasisKey } from '../../shared/growth/workBasis';
import { aggregateCredits, decimal } from '../turn/provider/decimal';

const imageMultiplier = '4';
const key = z.string().regex(/^\S+$/);
const digest = z.string().regex(/^[a-f0-9]{64}$/);
const time = z.int().nonnegative();
const cost = z.strictObject({ estimateUsd: z.string(), upperUsd: z.string() });
const reference = z.strictObject({
  usage: z.enum(['subject', 'scene', 'product']),
  id: z.uuid(), version: z.int().positive(), accessRevision: z.int().nonnegative(),
  input: cost,
});
const item = z.strictObject({
  id: key,
  // Digest of the exact model input including direction, prompt and source versions.
  inputHash: digest,
  output: cost,
  otherInput: cost,
  references: z.array(reference).max(3),
});

// From the server's resolved artwork and approved price catalog only. Never accept costs from the UI.
const basis = workBasisKey.extend({
  actorId: z.uuid(), environment: key, intentId: z.uuid(),
  targetId: z.uuid(), accountId: z.uuid(), bindingId: z.uuid(), selectedId: z.uuid(),
  manifestRevision: z.int().positive(), targetRevision: z.int().positive(),
  parentId: z.uuid().nullable(), usage: z.enum(['cover', 'illustration']),
  provider: key, model: key, resolution: z.enum(['2K', '4K']), aspectRatio: key,
  priceVersion: key, priceValidUntilMs: time, creditsPerUsd: z.string(),
  maxReferences: z.int().nonnegative(), items: z.array(item).min(1),
});
export type ImageQuoteBasis = z.infer<typeof basis>;

function distinct(values: string[]) {
  return new Set(values).size === values.length;
}

function priceItem(row: ImageQuoteBasis['items'][number], source: ImageQuoteBasis) {
  const refs = row.references;
  if (refs.length > source.maxReferences || !distinct(refs.map(r => r.usage))
    || !distinct(refs.map(r => r.id.toLowerCase()))) {
    throw new Error('GROWTH_IMAGE_REFERENCES_INVALID');
  }
  // Included inputs may cost zero, but their fees cannot stand in for an unpriced output.
  if (decimal(row.output.estimateUsd) === 0n) throw new Error('GROWTH_IMAGE_QUOTE_INVALID');
  const parts = [row.output, row.otherInput, ...refs.map(r => r.input)];
  if (parts.some(p => decimal(p.estimateUsd) > decimal(p.upperUsd))) {
    throw new Error('GROWTH_IMAGE_QUOTE_INVALID');
  }
  const credits = (field: 'estimateUsd' | 'upperUsd') =>
    aggregateCredits(parts.map(p => p[field]), source.creditsPerUsd, imageMultiplier);
  return { id: row.id, estimatedCredits: credits('estimateUsd'), upperCredits: credits('upperUsd') };
}

/** Internal snapshot. Only the credit breakdown goes to the price display, never the cost basis. */
export function quoteImages(input: ImageQuoteBasis, nowMs: number, expiresAtMs: number) {
  const source = basis.parse(input);
  const until = Math.min(time.parse(expiresAtMs), source.priceValidUntilMs);
  if (time.parse(nowMs) >= until) throw new Error('GROWTH_IMAGE_QUOTE_EXPIRED');
  if (!distinct(source.items.map(row => row.id))) throw new Error('GROWTH_IMAGE_DUPLICATE_ITEM');

  let estimatedCredits = 0;
  let upperCredits = 0;
  const items = source.items.map(row => {
    const line = priceItem(row, source);
    estimatedCredits += line.estimatedCredits;
    upperCredits += line.upperCredits;
    if (upperCredits > 2_147_483_647) throw new Error('BILL2_CREDITS_OVERFLOW');
    return line;
  });
  return { source, issuedAtMs: nowMs, expiresAtMs: until, breakdown: { items, estimatedCredits, upperCredits } };
}

/**
 * Compare a server-stored quote to freshly resolved input, even when a change rounds to the same price.
 * A match alone does not authorize spending. The caller must recheck access and consume the intent once
 * in the same transaction as the holds.
 */
export function checkImageQuote(stored: ReturnType<typeof quoteImages>, current: ImageQuoteBasis, nowMs: number) {
  if (time.parse(nowMs) < time.parse(stored.issuedAtMs) || nowMs >= time.parse(stored.expiresAtMs)) {
    throw new Error('GROWTH_IMAGE_QUOTE_EXPIRED');
  }
  const fresh = quoteImages(current, stored.issuedAtMs, stored.expiresAtMs);
  if (!isDeepStrictEqual(stored, fresh)) throw new Error('GROWTH_IMAGE_REQUOTE_REQUIRED');
  return fresh.breakdown;
}
