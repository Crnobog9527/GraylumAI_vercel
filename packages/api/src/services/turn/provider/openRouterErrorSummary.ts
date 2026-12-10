/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
import { openRouterObservationBytes } from './openRouterEvidence';
import type { TransportObservation } from './fixtureAdapter';

/*
 * PROVIDER-402 2026-12-07: staging turns 7008-7019 ended on a 663-byte 402 whose reason nobody could read afterwards (neither the
 * log nor turn_call_raw kept it). A non-2xx provider reply is summarised here so the next one names its cause: only the fields of
 * OpenRouter's error envelope (https://openrouter.ai/docs/api/reference/errors-and-debugging), each cut short, with anything that
 * looks like a key or token masked. Never a request header: the summary is built from the response body only.
 */
const MESSAGE_LIMIT = 300, RAW_LIMIT = 500, FIELD_LIMIT = 64, HINT_LIMIT = 200, PREVIEW_LIMIT = 200;
const METADATA_FIELDS: Readonly<Record<string, number>> = {
  provider_name: FIELD_LIMIT, provider_code: FIELD_LIMIT, reason: FIELD_LIMIT, limit_source: FIELD_LIMIT,
  error_type: FIELD_LIMIT, remedy_hint: HINT_LIMIT, raw: RAW_LIMIT,
};
const SECRETS: readonly RegExp[] = [
  /\bsk-[A-Za-z0-9_-]{6,}/g,
  /\bBearer\s+[^\s"',]+/gi,
  /\b(api[_-]?key|authorization|x-api-key|token|secret|password)(["']?\s*[:=]\s*["']?)[^\s"',}<>;&]+/gi,
  // Any long opaque run (keys, signed URLs' signatures) whatever its prefix.
  /[A-Za-z0-9_\-+/]{32,}=*/g,
];

/** Masks what looks like a credential, then cuts to `limit` characters (whole code points). */
export function redactProviderText(text: string, limit: number): string {
  let out = text;
  for (const pattern of SECRETS) out = out.replace(pattern, (match, name?: string, separator?: string) =>
    typeof name === 'string' && typeof separator === 'string' ? `${name}${separator}[redacted]` : '[redacted]');
  const chars = Array.from(out);
  return chars.length > limit ? `${chars.slice(0, limit).join('')}…` : out;
}

const object = (value: unknown): value is Record<string, unknown> => Boolean(value && typeof value === 'object' && !Array.isArray(value));
const text = (value: unknown, limit: number) => value === undefined || value === null ? undefined
  : redactProviderText(typeof value === 'string' ? value : JSON.stringify(value) ?? String(value), limit);

export type ProviderErrorSummary = {
  httpStatus: number; bodyBytes: number;
  code?: number | string; message?: string; metadata?: Record<string, string>;
  /** Only when the body is not OpenRouter's error envelope. */
  bodyPreview?: string;
};

/** The summary of a non-2xx reply, or undefined for a 2xx (or no status). Never throws. */
export function providerErrorSummary(observation: TransportObservation): ProviderErrorSummary | undefined {
  const status = observation.httpStatus;
  if (status === undefined || (status >= 200 && status < 300)) return undefined;
  let raw = '';
  try { raw = new TextDecoder('utf-8').decode(openRouterObservationBytes(observation)); } catch { raw = observation.rawBody ?? ''; }
  const summary: ProviderErrorSummary = { httpStatus: status, bodyBytes: Buffer.byteLength(raw) };
  let value: unknown;
  try { value = JSON.parse(raw); } catch { value = undefined; }
  const error = object(value) && object(value.error) ? value.error : undefined;
  if (!error) {
    if (raw) summary.bodyPreview = redactProviderText(raw, PREVIEW_LIMIT);
    return summary;
  }
  if (typeof error.code === 'number' && Number.isFinite(error.code)) summary.code = error.code;
  else if (typeof error.code === 'string') summary.code = redactProviderText(error.code, FIELD_LIMIT);
  const message = text(error.message, MESSAGE_LIMIT);
  if (message !== undefined) summary.message = message;
  if (object(error.metadata)) {
    const kept: Record<string, string> = {};
    for (const [key, limit] of Object.entries(METADATA_FIELDS)) {
      const field = text(error.metadata[key], limit);
      if (field !== undefined) kept[key] = field;
    }
    if (Object.keys(kept).length) summary.metadata = kept;
  }
  return summary;
}

/** A 402 whose body says the upstream provider refused for its own rate limit or overload (a BYOK key behind OpenRouter), not for
 *  OpenRouter credits or a key's limit (which name a limit_source): momentary, worth waiting out. Unreadable: not this. */
const RATE_LIMITED = /\b(?:429|529)\b|rate[\s_-]?limit|too many requests|overloaded/i;
export function upstreamRateLimited(summary: ProviderErrorSummary): boolean {
  if (summary.httpStatus !== 402 || summary.metadata?.limit_source !== undefined) return false;
  const m = summary.metadata ?? {};
  return [m.provider_code, m.raw, m.reason, m.error_type, summary.message].some(value => value !== undefined && RATE_LIMITED.test(value));
}

/** A 402 because OpenRouter's own credits cannot cover this request's maximum cost (limit_source openrouter_credits): the platform
 *  account needs topping up. Never retried, never charged; logged as an error under PLATFORM_CREDITS_LOW so an alert can find it. */
export const PLATFORM_CREDITS_LOW = 'platform_credits_low';
export function platformCreditsLow(summary: ProviderErrorSummary | undefined): boolean {
  return summary?.httpStatus === 402 && summary.metadata?.limit_source === 'openrouter_credits';
}
