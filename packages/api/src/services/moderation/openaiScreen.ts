/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
import type { SupabaseClient } from '@supabase/supabase-js';
import { z } from 'zod';
import { logger } from '../../lib/logger';
import { logSwallowed } from '../../lib/swallow';
import { getPlatformSecret, PlatformSecretError } from '../platformSecrets/reader';
import type { ContentScreen, ScreenedContent } from './screen';

/*
 * MODERATION (Owner 2026-12-22): OpenAI's free moderation endpoint reads what the user sends, before a turn opens. NSFW only:
 * sexual content, anything sexual about minors, and gore are refused; every other category is counted in the log and let through,
 * because creators legitimately write about violence, drugs or hate as topics. The service is a filter, not a dependency: with no
 * key, or when OpenAI is slow or refuses, the message goes on and a warning is logged. Neither the words, the images, the
 * response body nor the key is ever logged.
 */
const ENDPOINT = 'https://api.openai.com/v1/moderations';
const MODEL = 'omni-moderation-latest';
const REFUSED: ReadonlySet<string> = new Set(['sexual', 'sexual/minors', 'violence/graphic']);
/** The whole check, key read included. An image is uploaded and looked at, so it is given longer. */
const TEXT_TIMEOUT_MS = 3_000;
const IMAGE_TIMEOUT_MS = 8_000;
const CHUNK = 8_000;
const CLEAN = new Error('MODERATION_CLEAN');

const reply = z.object({ results: z.array(z.object({ categories: z.record(z.string(), z.boolean()) })).min(1) });

const chunks = (text: string) => Array.from({ length: Math.ceil(text.length / CHUNK) }, (_, i) => text.slice(i * CHUNK, (i + 1) * CHUNK));

/** The names of the categories one request was flagged for. A failure carries a fixed code only. */
async function flagged(input: unknown, key: string, signal: AbortSignal, fetcher: typeof fetch): Promise<string[]> {
  const response = await fetcher(ENDPOINT, { method: 'POST', signal,
    headers: { authorization: `Bearer ${key}`, 'content-type': 'application/json' }, body: JSON.stringify({ model: MODEL, input }) });
  if (!response.ok) {
    await response.body?.cancel();
    throw new Error(`MODERATION_HTTP_${response.status}`);
  }
  const parsed = reply.safeParse(await response.json());
  if (!parsed.success) throw new Error('MODERATION_REPLY_INVALID');
  return parsed.data.results.flatMap(result => Object.entries(result.categories).filter(([, hit]) => hit).map(([name]) => name));
}

async function check(admin: SupabaseClient, content: ScreenedContent, signal: AbortSignal, fetcher: typeof fetch): Promise<boolean> {
  let key: string;
  try { key = (await getPlatformSecret(admin, 'openai')).value; } catch (error) {
    // Not filled in: the check is off. Any other failure is a real one.
    if (error instanceof PlatformSecretError && error.code === 'PLATFORM_SECRET_NOT_CONFIGURED') return false;
    throw error;
  }
  // The endpoint takes one image per request; the text goes as one request of several pieces.
  const inputs: unknown[] = [chunks(content.text), ...(content.images ?? []).map(url => [{ type: 'image_url', image_url: { url } }])];
  const seen = new Set<string>();
  // A part ends well only when it is refused, so the first hit answers without waiting for a slower image.
  const parts = inputs.map(async input => {
    const names = await flagged(input, key, signal, fetcher);
    names.forEach(name => seen.add(name));
    if (!names.some(name => REFUSED.has(name))) throw CLEAN;
  });
  const { blocked, failures } = await Promise.any(parts).then(() => ({ blocked: true, failures: [] as unknown[] }),
    (all: AggregateError) => ({ blocked: false, failures: all.errors.filter(error => error !== CLEAN) }));
  if (seen.size) logger.info('security', 'content_screened', { requestId: content.requestId, actorId: content.actorId,
    kind: content.kind, blocked, categories: [...seen].sort().join(',') });
  if (failures.length) throw failures[0];
  return blocked;
}

export function openaiScreen(admin: SupabaseClient, fetcher: typeof fetch = fetch): ContentScreen {
  return async content => {
    const signal = AbortSignal.timeout(content.images?.length ? IMAGE_TIMEOUT_MS : TEXT_TIMEOUT_MS);
    const late = new Promise<never>((_, reject) => {
      signal.addEventListener('abort', () => reject(new Error('MODERATION_TIMEOUT')), { once: true });
    });
    try { return { blocked: await Promise.race([check(admin, content, signal, fetcher), late]) }; } catch (error) {
      logSwallowed('content_screen_unavailable', signal.aborted ? new Error('MODERATION_TIMEOUT') : error,
        { category: 'security', requestId: content.requestId, kind: content.kind });
      return { blocked: false };
    }
  };
}
