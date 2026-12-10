/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
// BILL-ACTUAL in a real browser against a scripted server: a reply stops where the balance ends, the saved part stays with its
// notice and "充值后继续"; the button goes on with `continueOf`, and leads to top-up when the server says the balance is too small.
import { existsSync } from 'node:fs';
import { createRequire } from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { chromium, expect as browserExpect, type Browser } from '@playwright/test';
import { afterAll, beforeAll, expect, it } from 'vitest';

let browser: Browser;
let code: string;
const entry = fileURLToPath(new URL('./__turn_balance_fixture__.js', import.meta.url));
const credits = '\0credits-stub';
beforeAll(async () => {
  const require = createRequire(import.meta.url);
  const vite = createRequire(require.resolve('vitest/package.json')).resolve('vite');
  const { build } = await import(pathToFileURL(vite).href);
  const hook = fileURLToPath(new URL('./use-turn-chat.ts', import.meta.url));
  const src = fileURLToPath(new URL('../../../../', import.meta.url));
  const bundle = await build({
    configFile: false, logLevel: 'silent', define: { 'process.env.NODE_ENV': JSON.stringify('development') },
    oxc: { jsx: { runtime: 'automatic' } },
    resolve: { alias: { '@': src } },
    plugins: [{ name: 'turn-balance-fixture', enforce: 'pre',
      resolveId(id: string) { if (id === entry) return id; if (id === './use-credits') return credits; },
      load(id: string) {
        // The balance the page would read through tRPC; a "balance" event is that query answering again.
        if (id === credits) return `import { useEffect, useState } from 'react';
          export function useCreditsBalance() {
            const [, set] = useState(0);
            useEffect(() => { const read = () => set(n => n + 1); addEventListener('balance', read);
              return () => removeEventListener('balance', read); }, []);
            return { credits: window.credits };
          }`;
        if (id !== entry) return;
        return `import React from 'react'; import { createRoot } from 'react-dom/client';
          import { useTurnChat } from ${JSON.stringify(hook)};
          import { useBalanceCut } from '@/hooks/use-balance-cut';
          import { ChatNoticeList } from '@/components/chat/ChatInlineNotice';
          const frame = event => new TextEncoder().encode('event: ' + event.type + '\\ndata: ' + JSON.stringify(event) + '\\n\\n');
          const json = body => new Response(JSON.stringify(body), { headers: { 'content-type': 'application/json' } });
          // The server's records live in sessionStorage, so they are still there when the page is left and loaded again.
          const kept = (key, none) => JSON.parse(sessionStorage.getItem(key) ?? 'null') ?? none;
          const keep = () => { sessionStorage.setItem('view', JSON.stringify(view)); sessionStorage.setItem('posts', JSON.stringify(window.posts)); };
          let view = kept('view', { activeTurn: null, lastTurn: null, messages: [], calls: [] });
          window.posts = kept('posts', []); window.credits = 40;
          const closed = (turnId, failureCode) => ({ turnId, kind: 'chat', closeKind: 'completed', failureCode, settlement: 'done',
            chargedCredits: 1, closedAt: '' });
          const stream = events => new Response(new ReadableStream({ start(controller) {
            for (const event of events) controller.enqueue(frame(event)); controller.close();
          } }), { headers: { 'content-type': 'text/event-stream' } });
          const server = (url, init) => {
            if (init?.method !== 'POST') return Promise.resolve(json(view));
            return answer(url, init).finally(keep);
          };
          const answer = (url, init) => {
            const body = JSON.parse(init.body); window.posts.push(body);
            const turnId = 6 + window.posts.length;
            if (!body.continueOf) {
              view = { ...view, lastTurn: closed(turnId, 'turn_balance_cut'), messages: [
                { seq: 1, role: 'user', turnId, content: body.text, balanceCut: null },
                { seq: 2, role: 'assistant', turnId, content: '前半段', balanceCut: true }] };
              window.credits = window.afterCut;
              return Promise.resolve(stream([{ type: 'opened', turnId, reservedCredits: 0, replay: false },
                { type: 'text', delta: '前半段' }, { type: 'error', code: 'TURN_BALANCE_CUT', turnId }]));
            }
            if (window.credits < 100) {
              view = { ...view, lastTurn: closed(turnId, 'turn_insufficient_credits') };
              return Promise.resolve(stream([{ type: 'opened', turnId, reservedCredits: 0, replay: false },
                { type: 'error', code: 'TURN_INSUFFICIENT_CREDITS', turnId }]));
            }
            view = { ...view, lastTurn: closed(turnId, null),
              messages: [...view.messages, { seq: 3, role: 'assistant', turnId, content: '后半段', balanceCut: false }] };
            return Promise.resolve(stream([{ type: 'opened', turnId, reservedCredits: 0, replay: false },
              { type: 'text', delta: '后半段' },
              { type: 'result', turnId, body: '后半段', chargedCredits: 1, settlement: 'done' }]));
          };
          function Harness() {
            const chat = useTurnChat('11111111-1111-4111-8111-111111111111', () => {}, server);
            const cut = useBalanceCut(chat.view);
            const notice = chat.continuing ? null : cut.notice(chat.busy, turnId => void chat.continueCut(turnId, cut.refused));
            return React.createElement('div', null,
              (chat.view?.messages ?? []).filter(m => m.role === 'assistant').map(m => React.createElement('div', { key: m.seq },
                React.createElement('p', { 'data-testid': 'reply' }, m.content),
                notice && m.turnId === cut.turnId ? React.createElement(ChatNoticeList, { notices: [notice] }) : null)),
              React.createElement('p', { 'data-testid': 'notice' }, chat.notice?.text ?? ''),
              React.createElement('button', { disabled: !chat.view, onClick: () => {
                void chat.send('写一篇笔记', 'request-1').then(answer => { window.answer = answer; });
              } }, 'send'));
          }
          createRoot(document.getElementById('root')).render(React.createElement(Harness));`;
      } }],
    build: { write: false, minify: false, lib: { entry, name: 'TurnBalanceTest', formats: ['iife'] } },
  });
  const output = Array.isArray(bundle) ? bundle[0].output : bundle.output;
  code = output.find((item: { type: string }) => item.type === 'chunk').code;
  const chrome = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
  browser = await chromium.launch({ executablePath: existsSync(chrome) ? chrome : undefined, headless: true });
}, 60000);
afterAll(async () => { await browser?.close(); });

async function open(afterCut: number) {
  const page = await browser.newPage();
  const errors: string[] = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.route('**/*', route => (route.request().url().startsWith('https://chat.test/')
    ? route.fulfill({ contentType: 'text/html', body: '<!doctype html><div id="root"></div>' }) : route.abort()));
  await page.goto('https://chat.test/');
  await page.evaluate(value => { (window as unknown as { afterCut: number }).afterCut = value; }, afterCut);
  await page.addScriptTag({ content: code });
  await page.getByRole('button', { name: 'send' }).click();
  await browserExpect(page.getByText('余额已用完，回答在这里中断')).toBeVisible();
  await browserExpect(page.getByTestId('reply')).toHaveText(['前半段']);
  // the saved part is the answer: no second notice, and the sent words are not put back
  await browserExpect.poll(() => page.evaluate('window.answer')).toBe('done');
  await browserExpect(page.getByTestId('notice')).toHaveText('');
  return { page, errors };
}
const posts = (page: Awaited<ReturnType<typeof open>>['page']) => page.evaluate('window.posts') as Promise<Array<Record<string, unknown>>>;

it('with no balance left the button is a link to top-up; after a top-up it continues right after the cut text', async () => {
  const { page, errors } = await open(0);
  try {
    await browserExpect(page.getByRole('link', { name: '充值后继续' })).toHaveAttribute('href', '/app/profile?tab=subscription');
    expect(await posts(page)).toHaveLength(1);
    await page.evaluate('window.credits = 500; dispatchEvent(new Event("balance"))');
    await page.getByRole('button', { name: '充值后继续' }).click();
    await browserExpect(page.getByTestId('reply')).toHaveText(['前半段', '后半段']);
    expect((await posts(page))[1]).toMatchObject({ continueOf: 7 });
    expect(errors).toEqual([]);
  } finally { await page.close(); }
}, 30000);

it('continues with continueOf, and a balance the server finds too small turns the button into the top-up link', async () => {
  const { page, errors } = await open(40);
  try {
    await page.getByRole('button', { name: '充值后继续' }).click();
    await browserExpect(page.getByTestId('notice')).toHaveText('余额不足，请充值后继续。这次没有扣费。');
    // the cut reply and its offer stay although the refused turn is now the conversation's last one
    await browserExpect(page.getByTestId('reply')).toHaveText(['前半段']);
    await browserExpect(page.getByRole('link', { name: '充值后继续' })).toBeVisible();
    const sent = (await posts(page))[1]!;
    expect(sent).toMatchObject({ kind: 'chat', text: '继续', continueOf: 7 });
    expect(Object.keys(sent).sort()).toEqual(['continueOf', 'kind', 'requestId', 'sessionId', 'text']);
    expect(errors).toEqual([]);
  } finally { await page.close(); }
}, 30000);

it('keeps the way on after a refused continuation: leave for the top-up page, come back, and go on', async () => {
  const { page, errors } = await open(40);
  try {
    await page.getByRole('button', { name: '充值后继续' }).click();
    await page.getByRole('link', { name: '充值后继续' }).click();
    await page.waitForURL('**/app/profile?tab=subscription');
    // a fresh page load: nothing of the earlier one is remembered
    await page.goto('https://chat.test/');
    await page.addScriptTag({ content: code });
    await browserExpect(page.getByText('余额已用完，回答在这里中断')).toBeVisible();
    await page.evaluate('window.credits = 500; dispatchEvent(new Event("balance"))');
    await page.getByRole('button', { name: '充值后继续' }).click();
    await browserExpect(page.getByTestId('reply')).toHaveText(['前半段', '后半段']);
    expect((await posts(page))[2]).toMatchObject({ continueOf: 7 });
    expect(errors).toEqual([]);
  } finally { await page.close(); }
}, 30000);

it('adds the continuation after the cut text and takes the offer away', async () => {
  const { page, errors } = await open(500);
  try {
    await page.getByRole('button', { name: '充值后继续' }).click();
    await browserExpect(page.getByTestId('reply')).toHaveText(['前半段', '后半段']);
    await browserExpect(page.getByText('余额已用完，回答在这里中断')).toHaveCount(0);
    expect(errors).toEqual([]);
  } finally { await page.close(); }
}, 30000);
