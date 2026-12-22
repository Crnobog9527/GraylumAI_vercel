/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { SupabaseClient } from '@supabase/supabase-js';
import { logger } from '../../lib/logger';
import { resetPlatformSecretCacheForTests } from '../platformSecrets/reader';
import type { ChatDeps } from '../turn/chat';
import { openaiScreen } from './openaiScreen';
import { withContentScreen } from './screen';

// Fake values only, none shaped like a real key.
const KEY = ['fake', 'CANARY'].join(' '), WORDS = 'WORDSCANARY', IMAGE = 'data:image/jpeg;base64,IMAGECANARY';
const admin = (key: string | null) => ({ rpc: () => ({ abortSignal: async () => ({ data: key, error: null }) }) }) as unknown as SupabaseClient;
const content = { actorId: 'actor', requestId: 'request', kind: 'chat', text: WORDS };
const answer = (...hits: string[]) => Response.json({ results: [{ flagged: hits.length > 0,
  categories: { sexual: false, 'sexual/minors': false, violence: false, 'violence/graphic': false, hate: false,
    ...Object.fromEntries(hits.map(name => [name, true])) } }] });
const fetcher = (reply: (body: { model: string; input: unknown[] }, init: RequestInit) => Response | Promise<Response>) =>
  vi.fn(async (_url: unknown, init?: RequestInit) => reply(JSON.parse(String(init!.body)), init!));
const isImage = (body: { input: unknown[] }) => typeof body.input[0] !== 'string';

let logged: string[];
beforeEach(() => {
  resetPlatformSecretCacheForTests();
  logged = [];
  for (const level of ['info', 'warn', 'error'] as const)
    vi.spyOn(logger, level).mockImplementation((...args: unknown[]) => { logged.push(JSON.stringify(args)); });
});
afterEach(() => {
  expect(logged.join('')).not.toMatch(/CANARY/);
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe('OpenAI content check', () => {
  it.each(['sexual', 'sexual/minors', 'violence/graphic'])('refuses %s and logs the category only', async category => {
    const send = fetcher(() => answer(category));
    expect(await openaiScreen(admin(KEY), send)(content)).toEqual({ blocked: true });
    expect(send.mock.calls[0]![0]).toBe('https://api.openai.com/v1/moderations');
    expect(JSON.parse(String(send.mock.calls[0]![1]!.body))).toEqual({ model: 'omni-moderation-latest', input: [WORDS] });
    expect(logged.join('')).toContain(category);
  });

  it('lets clean words through silently, and other categories through with a log line', async () => {
    expect(await openaiScreen(admin(KEY), fetcher(() => answer()))(content)).toEqual({ blocked: false });
    expect(logged).toEqual([]);
    expect(await openaiScreen(admin(KEY), fetcher(() => answer('violence', 'hate')))(content)).toEqual({ blocked: false });
    expect(logged.join('')).toContain('hate,violence');
  });

  it('is off while no key is filled in', async () => {
    const send = fetcher(() => answer('sexual'));
    expect(await openaiScreen(admin(null), send)(content)).toEqual({ blocked: false });
    expect(send).not.toHaveBeenCalled();
    expect(logged).toEqual([]);
  });

  it('reads every piece of a long text and each image on its own', async () => {
    const send = fetcher(body => isImage(body) ? answer() : Response.json({ results: body.input.map((_, i) => ({
      categories: { sexual: i === 2 } })) }));
    expect(await openaiScreen(admin(KEY), send)({ ...content, text: 'x'.repeat(16_001), images: [IMAGE, IMAGE] })).toEqual({ blocked: true });
    const bodies = send.mock.calls.map(call => JSON.parse(String(call[1]!.body)));
    expect(bodies[0].input.map((piece: string) => piece.length)).toEqual([8_000, 8_000, 1]);
    expect(bodies.slice(1).map(body => body.input)).toEqual([1, 2].map(() => [{ type: 'image_url', image_url: { url: IMAGE } }]));
  });

  it('refuses for an image alone, and does not wait for a slower one', async () => {
    let images = 0;
    const send = fetcher(body => !isImage(body) ? answer() : ++images === 1 ? new Promise<Response>(() => {}) : answer('sexual'));
    expect(await openaiScreen(admin(KEY), send)({ ...content, images: [IMAGE, IMAGE] })).toEqual({ blocked: true });
  });

  it.each([
    ['a refusal', () => new Response(`bad key ${KEY}`, { status: 429 }), 'MODERATION_HTTP_429'],
    ['an unknown reply', () => Response.json({ error: WORDS }), 'MODERATION_REPLY_INVALID'],
  ])('lets the message through on %s, with a warning', async (_name, reply, code) => {
    expect(await openaiScreen(admin(KEY), fetcher(reply))(content)).toEqual({ blocked: false });
    expect(logged).toHaveLength(1);
    expect(logged[0]).toContain(code);
  });

  it('gives up on a silent endpoint', async () => {
    const timer = new AbortController();
    vi.spyOn(AbortSignal, 'timeout').mockReturnValue(timer.signal);
    const waiting = openaiScreen(admin(KEY), fetcher(() => new Promise<Response>(() => {})))(content);
    timer.abort();
    expect(await waiting).toEqual({ blocked: false });
    expect(logged.join('')).toContain('MODERATION_TIMEOUT');
  });
});

describe('the check on the new-work gate', () => {
  const chat = (admitted: unknown) => ({ newWork: { message: async () => admitted, calls: 'calls' } }) as unknown as ChatDeps;
  const ask = (admitted: unknown, blocked: boolean) =>
    withContentScreen(chat(admitted), async () => ({ blocked }), content).newWork.message('actor', Promise.resolve({ ok: false }));

  it('adds its refusal to the gate and keeps the gate\'s own', async () => {
    expect(await ask({ ok: true }, false)).toEqual({ ok: true });
    expect(await ask({ ok: true }, true)).toEqual({ ok: false, reason: 'content_blocked' });
    const paused = { ok: false, reason: 'paused', retryAfter: 60 };
    expect(await ask(paused, true)).toEqual(paused);
  });
});
