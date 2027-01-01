/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
import { afterEach, expect, it, vi } from 'vitest';
import type { TurnView } from '@repo/api/src/services/turn/view';
import { AccessLost, catchUp, mergePages, readPage, readWindow } from './history';

const goal = { businessId: 'first', view: 'youtube' } as const;
const page = (start: number, count: number): TurnView => ({
  activeTurn: null, lastTurn: null,
  messages: Array.from({ length: count }, (_, i) => ({ seq: start + i, turnId: 7, role: i ? 'assistant' : 'user', content: 'a' })),
  calls: [{ turnId: 7, seq: 1, toolName: 'web_search', status: 'ok', arguments: null, usage: {}, multiplier: 1, q: 1 }],
});
afterEach(() => vi.unstubAllGlobals());

it('keeps both halves of a page-split pair and just one receipt per turn and call', () => {
  const latest = page(55, 50);
  latest.messages[0]!.role = 'assistant';
  const previous = page(5, 50);
  previous.messages.at(-1)!.role = 'user';
  previous.calls.push({ ...previous.calls[0]!, turnId: 6 });
  const all = mergePages(mergePages(latest, previous), previous);
  expect(all.messages).toHaveLength(100);
  expect(all.messages.slice(49,51).map(m => m.role)).toEqual(['user','assistant']);
  expect(all.calls.map(c => c.turnId)).toEqual([6,7]);
});

it('continues past two full pages even with holes and never changes scope or resends', async () => {
  const pages = [page(6,50),page(60,50),page(113,2)];
  const get = vi.fn(async (url: string) => {
    expect(url).toMatch(/^\/api\/turn\?/);
    return Response.json(pages.shift());
  });
  vi.stubGlobal('fetch', get);
  const view = await catchUp('session', goal, page(1,2));
  expect(view.messages.at(-1)?.seq).toBe(114);
  expect(view.calls).toHaveLength(1);
  expect(get.mock.calls.map(([url]) => {
    const params = new URL(url, 'https://workspace.test').searchParams;
    expect(JSON.parse(params.get('goal')!)).toEqual(goal);
    expect(params.has('beforeSeq')).toBe(false);
    return params.get('afterSeq');
  })).toEqual(['2','55','109']);
});
it('treats a denied page as loss of the entire conversation', async () => {
  vi.stubGlobal('fetch', async () => new Response('', { status: 403 }));
  await expect(readPage('session', goal, { beforeSeq: 12 })).rejects.toBeInstanceOf(AccessLost);
});

it('revalidates the loaded window across gaps using only surviving messages and receipts', async () => {
  const latest = page(90, 50), previous = page(11, 45);
  previous.calls = [];
  const pages = [latest, previous];
  const get = vi.fn(async (url: string) => {
    expect(url).not.toContain('afterSeq');
    return Response.json(pages.shift());
  });
  vi.stubGlobal('fetch', get);
  const result = await readWindow('session', { ...goal, view: 'all' }, 1);
  expect(result.older).toBe(false);
  expect(result.view.messages).toEqual([...previous.messages, ...latest.messages]);
  expect(result.view.calls).toEqual(latest.calls);
  expect(get.mock.calls.map(([url]) => new URL(url, 'https://workspace.test').searchParams.get('beforeSeq'))).toEqual([null,'90']);
});

it('clears the entire window and its tool receipts when the server has erased all replies', async () => {
  vi.stubGlobal('fetch', async () => Response.json({ ...page(1, 0), calls: [] }));
  const result = await readWindow('session', { ...goal, view: 'all' }, 1);
  expect(result).toMatchObject({ older: false, view: { messages: [], calls: [] } });
});

it('does not grow a window by a page or keep out-of-window receipts on each return', async () => {
  const latest = page(353, 50), earlier = page(303, 50);
  earlier.messages[0]!.turnId = 6;
  earlier.calls.push({ ...earlier.calls[0]!, turnId: 6 });
  const pages = [latest, earlier];
  vi.stubGlobal('fetch', async () => Response.json(pages.shift()));
  const { view, older } = await readWindow('session', goal, 351);
  expect(view.messages).toEqual([...earlier.messages.slice(-2), ...latest.messages]);
  expect(view.calls).toEqual(latest.calls);
  expect(older).toBe(true);
});

it('keeps a full latest page if only older messages survive erasure', async () => {
  const latest = page(9, 50);
  vi.stubGlobal('fetch', async () => Response.json(latest));
  expect(await readWindow('session', goal, 351)).toEqual({ view: latest, older: true });
});
