/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
import { describe, expect, it } from 'vitest';
import { providerErrorSummary, redactProviderText } from './openRouterErrorSummary';
import type { TransportObservation } from './fixtureAdapter';

const observed = (httpStatus: number | undefined, rawBody: string) => ({ httpStatus, rawBody, complete: true }) as unknown as TransportObservation;

describe('providerErrorSummary', () => {
  it('says nothing about a 2xx or a reply without a status', () => {
    expect(providerErrorSummary(observed(200, '{}'))).toBeUndefined();
    expect(providerErrorSummary(observed(undefined, ''))).toBeUndefined();
  });
  it('keeps only the envelope fields it knows, each cut short', () => {
    const body = JSON.stringify({ user_id: 'user-secret-id', error: { code: 402, message: 'word '.repeat(200),
      metadata: { limit_source: 'openrouter_credits', remedy_hint: 'h', headers: { authorization: 'x' }, raw: 'r'.repeat(10) } } });
    const summary = providerErrorSummary(observed(402, body))!;
    expect(summary.metadata).toEqual({ limit_source: 'openrouter_credits', remedy_hint: 'h', raw: 'rrrrrrrrrr' });
    expect(Array.from(summary.message!).length).toBe(301);
    expect(JSON.stringify(summary)).not.toContain('user-secret-id');
    expect(JSON.stringify(summary)).not.toContain('authorization');
  });
});

describe('redactProviderText', () => {
  it.each([
    ['key sk-or-v1-abcdef123456 used', 'key [redacted] used'],
    ['Authorization: Bearer abc.def-ghi', 'Authorization: [redacted]'],
    ['{"api_key":"abc123"}', '{"api_key":"[redacted]"}'],
    ['sig=' + 'A'.repeat(40), 'sig=[redacted]'],
    ['plain words stay', 'plain words stay'],
  ])('%s', (input, expected) => expect(redactProviderText(input, 500)).toBe(expected));
});
