/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
import { describe, expect, it } from 'vitest';
import { checkImageQuote, quoteImages, type ImageQuoteBasis } from './imageQuote';

const id = (n: number) => 'abcdef00-0000-4000-8000-' + String(n).padStart(12, '0');
const price = (estimateUsd: string, upperUsd = estimateUsd) => ({ estimateUsd, upperUsd });
const reference = (usage: 'scene' | 'product' | 'subject', n: number) =>
  ({ usage, id: id(n), version: 1, accessRevision: 0, input: price('0.0005', '0.001') });
const direction = (n: number) => ({
  id: 'direction-' + n, inputHash: 'a'.repeat(64), output: price('0.004', '0.006'),
  otherInput: price('0.0005'), references: [reference('scene', 12)],
});

function sample(): ImageQuoteBasis {
  return {
    actorId: id(1), businessId: id(2), workItemId: id(3), environment: 'fixture', intentId: id(4),
    targetId: id(5), accountId: id(6), bindingId: id(7), selectedId: id(8), parentId: null,
    manifestRevision: 3, targetRevision: 2, usage: 'cover',
    provider: 'fixture', model: 'fixture-image', resolution: '2K', aspectRatio: '9:16',
    priceVersion: 'v1', priceValidUntilMs: 500, creditsPerUsd: '100',
    maxReferences: 3, items: [direction(1)],
  };
}

describe('workspace image quotes (isolated catalog)', () => {
  it('adds all inputs before rounding, then sums the individual ceilings for five directions', () => {
    const input = sample();
    input.items = [1, 2, 3, 4, 5].map(direction);
    const { breakdown } = quoteImages(input, 100, 200);
    // Per image: 0.005 × 400 = 2 and 0.0075 × 400 = 3.
    expect(breakdown).toEqual({
      items: input.items.map(row => ({ id: row.id, estimatedCredits: 2, upperCredits: 3 })),
      estimatedCredits: 10, upperCredits: 15,
    });
    input.items[0]!.output = price('0.004000000001', '0.006000000001');
    input.items[1]!.output = price('0.004000000001', '0.006000000001');
    expect(quoteImages(input, 100, 200).breakdown).toMatchObject({ estimatedCredits: 12, upperCredits: 17 });
  });

  it('prices only the selected redo with all three references and uses the configured conversion', () => {
    const input = sample();
    input.items = [direction(4)];
    input.items[0]!.references.push(reference('subject', 13), reference('product', 14));
    input.resolution = '4K';
    input.creditsPerUsd = '250';
    const result = quoteImages(input, 100, 600);
    expect(result.expiresAtMs).toBe(500);
    expect(result.breakdown.items).toEqual([{ id: 'direction-4', estimatedCredits: 6, upperCredits: 10 }]);
    expect(checkImageQuote(JSON.parse(JSON.stringify(result)), structuredClone(input), 499)).toEqual(result.breakdown);
    expect(() => checkImageQuote(result, input, 500)).toThrow('EXPIRED');
  });

  it('allows no references and explicitly included inputs', () => {
    const input = sample();
    input.usage = 'illustration';
    input.items[0]!.references = [];
    input.items[0]!.otherInput = price('0');
    expect(quoteImages(input, 100, 200).breakdown).toMatchObject({ estimatedCredits: 2, upperCredits: 3 });
  });

  it.each(['', 'NaN', '0.0000000000001', '1e-3', '-0.1', '0.1 ', '00.25'])(
    'rejects the whole batch for one invalid reference cost %s', amount => {
      const input = sample();
      input.items.push(direction(2));
      input.items[1]!.references[0]!.input = price(amount);
      expect(() => quoteImages(input, 100, 200)).toThrow('INVALID_DECIMAL');
    });

  it.each(['0', '0.2'])('rejects a zero output estimate even with priced references and a %s ceiling', upper => {
    const input = sample();
    input.items.push(direction(2));
    const quote = quoteImages(input, 100, 200);
    input.items[1]!.output = price('0.000', upper);
    expect(() => quoteImages(input, 100, 200)).toThrow('QUOTE_INVALID');
    expect(() => checkImageQuote(quote, input, 150)).toThrow('QUOTE_INVALID');
  });

  it('preserves a valid output price with explicitly included reference inputs', () => {
    const input = sample();
    const row = input.items[0]!;
    row.output = price('0.000000000001');
    row.references[0]!.input = row.otherInput = price('0');
    expect(quoteImages(input, 100, 200).breakdown).toMatchObject({ estimatedCredits: 1, upperCredits: 1 });
  });

  it('rejects missing prices, an inverted component range, and an unpriced job', () => {
    const input = sample();
    const row = input.items[0]!;
    const ref = row.references[0]!;
    Reflect.deleteProperty(ref, 'input');
    expect(() => quoteImages(input, 100, 200)).toThrow();
    ref.input = price('0.0002', '0.0001');
    expect(() => quoteImages(input, 100, 200)).toThrow('QUOTE_INVALID');
    row.output = row.otherInput = ref.input = price('0');
    expect(() => quoteImages(input, 100, 200)).toThrow('QUOTE_INVALID');
    row.output = price('0.01');
    input.creditsPerUsd = '0';
    expect(() => quoteImages(input, 100, 200)).toThrow('INVALID_RULES');
  });

  it('never drops an unsupported, repeated or conflicting reference', () => {
    const input = sample();
    const refs = input.items[0]!.references;
    refs.push(reference('product', 13), reference('subject', 14));
    input.maxReferences = 2;
    expect(() => quoteImages(input, 100, 200)).toThrow('REFERENCES_INVALID');
    expect(refs).toHaveLength(3);
    input.maxReferences = 3;
    refs[2] = reference('product', 14);
    expect(() => quoteImages(input, 100, 200)).toThrow('REFERENCES_INVALID');
    refs[2] = reference('subject', 12);
    refs[2].id = refs[2].id.toUpperCase();
    expect(() => quoteImages(input, 100, 200)).toThrow('REFERENCES_INVALID');
  });

  it('refuses duplicate directions, an empty group, and overflow of otherwise valid lines', () => {
    const input = sample();
    input.items.push(direction(1));
    expect(() => quoteImages(input, 100, 200)).toThrow('DUPLICATE');
    input.items = [];
    expect(() => quoteImages(input, 100, 200)).toThrow();
    input.items = [direction(1), direction(2)];
    for (const row of input.items) row.output = price('3000000');
    expect(() => quoteImages(input, 100, 200)).toThrow('OVERFLOW');
  });

  it('rejects at the original expiry, without sliding the confirmation window', () => {
    const input = sample();
    const quote = quoteImages(input, 100, 200);
    for (const now of [0, 99, 200, 499, 500, NaN, Infinity]) {
      expect(() => checkImageQuote(quote, input, now)).toThrow();
    }
    expect(() => quoteImages(input, 500, 600)).toThrow('EXPIRED');
    expect(() => quoteImages(input, 100, 100)).toThrow('EXPIRED');
  });

  it('binds the original work, user, intent, source versions, model and prices even at equal totals', () => {
    const input = sample();
    const quote = quoteImages(input, 100, 200);
    const changes: Partial<ImageQuoteBasis>[] = [
      { actorId: id(21) }, { businessId: id(22) }, { environment: 'other' }, { intentId: id(23) },
      { workItemId: id(24) }, { targetId: id(25) }, { selectedId: id(26) }, { parentId: id(27) },
      { accountId: id(28) }, { bindingId: id(29) }, { manifestRevision: 4 }, { targetRevision: 3 },
      { usage: 'illustration' }, { model: 'other' }, { provider: 'other' }, { aspectRatio: '1:1' },
      { resolution: '4K' }, { priceVersion: 'v2' }, { creditsPerUsd: '99' }, { items: [direction(3)] },
    ];
    for (const change of changes) {
      expect(() => checkImageQuote(quote, { ...input, ...change }, 150)).toThrow('REQUOTE');
    }
    const row = input.items[0]!;
    const ref = row.references[0]!;
    for (const patch of [{ id: id(30) }, { version: 2 }, { accessRevision: 1 }, { usage: 'subject' },
      { input: price('0.0004', '0.001') }]) {
      Object.assign(ref, reference('scene', 12), patch);
      expect(() => checkImageQuote(quote, input, 150)).toThrow('REQUOTE');
    }
    row.references = [];
    expect(() => checkImageQuote(quote, input, 150)).toThrow('REQUOTE');
    row.references = [reference('scene', 12)];
    row.inputHash = 'b'.repeat(64);
    expect(() => checkImageQuote(quote, input, 150)).toThrow('REQUOTE');
    expect(quote.source).toEqual(sample());
  });

  it('recomputes a stored breakdown instead of trusting the supplied total', () => {
    const input = sample();
    const quote = quoteImages(input, 100, 200);
    quote.breakdown.upperCredits = 1;
    expect(() => checkImageQuote(quote, input, 150)).toThrow('REQUOTE');
  });
});
