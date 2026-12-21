/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
// BILL-ACTUAL #2116 round 14 in a real browser against a scripted server: the turn runs and closes on the server, but its stream never
// answers (no status, no event: something between held it for the whole minute). The page reads the conversation instead, shows the
// saved reply, and drops the stream; a stream that does speak is left alone.
import { existsSync } from 'node:fs';
import { createRequire } from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { chromium, expect as browserExpect, type Browser } from '@playwright/test';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { STALL_MS } from './use-turn-chat';

let browser: Browser;
let code: string;
const entry = fileURLToPath(new URL('./__turn_stall_fixture__.js', import.meta.url));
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
    plugins: [{ name: 'turn-stall-fixture', enforce: 'pre',
      resolveId(id: string) { if (id === entry) return id; },
      load(id: string) {
        if (id !== entry) return;
        return `import React from 'react'; import { createRoot } from 'react-dom/client';
          import { useTurnChat, withCompletedReply } from ${JSON.stringify(hook)};
          const frame = event => new TextEncoder().encode('event: ' + event.type + '\\ndata: ' + JSON.stringify(event) + '\\n\\n');
          const json = body => new Response(JSON.stringify(body), { headers: { 'content-type': 'application/json' } });
          let view = { activeTurn: null, lastTurn: { turnId: 6, kind: 'chat', closeKind: 'completed', failureCode: null,
            settlement: 'done', chargedCredits: 1, closedAt: '' }, messages: [], calls: [] };
          window.reads = 0; window.dropped = false;
          // The turn the server ran for the send: open while the stream is held, then closed with its reply saved.
          // The server paused it for credits: the turn waits for the user (chat.ts keeps it open, no message stored yet).
          window.pauseTurn = () => { view = { ...view, activeTurn: { turnId: 7, kind: 'chat', state: 'paused', pauseReason: 'waiting_credits',
            openedAt: '', updatedAt: 'paused-1' } }; };
          window.closeTurn = failureCode => {
            if (failureCode) { view = { ...view, activeTurn: null, lastTurn: { ...view.lastTurn, turnId: 7, failureCode } }; return; }
            view = { ...view, activeTurn: null, lastTurn: { ...view.lastTurn, turnId: 7 }, messages: [
              { seq: 1, role: 'user', turnId: 7, content: '写一篇笔记', balanceCut: null },
              { seq: 2, role: 'assistant', turnId: 7, content: '笔记正文', balanceCut: null }] };
          };
          const server = (url, init) => {
            if (init?.method !== 'POST') { window.reads += 1;
              if (window.holdRead) return new Promise(resolve => { window.release = () => resolve(json(view)); });
              return Promise.resolve(json(view)); }
            view = { ...view, activeTurn: { turnId: 7, kind: 'chat', pauseReason: null } };
            if (window.speaks) return Promise.resolve(new Response(new ReadableStream({ start(controller) {
              controller.enqueue(frame({ type: 'opened', turnId: 7, reservedCredits: 0, replay: false }));
              window.finish = () => { window.closeTurn(); controller.enqueue(frame({ type: 'text', delta: '笔记正文' }));
                controller.enqueue(frame({ type: 'result', turnId: 7, body: '笔记正文', chargedCredits: 1, settlement: 'done' }));
                controller.close(); };
            } }), { headers: { 'content-type': 'text/event-stream' } }));
            // Held: no status and no event, until the page lets the request go.
            return new Promise((resolve, reject) => init.signal?.addEventListener('abort', () => {
              window.dropped = true; reject(new DOMException('dropped', 'AbortError')); }));
          };
          function Harness() {
            const chat = useTurnChat('11111111-1111-4111-8111-111111111111', () => {}, server);
            return React.createElement('div', null,
              withCompletedReply(chat.view?.messages ?? [], chat.completed).filter(m => m.role === 'assistant').map(m =>
                React.createElement('p', { key: m.seq, 'data-testid': 'reply' }, m.content)),
              React.createElement('p', { 'data-testid': 'state' }, chat.sending ? 'sending' : 'idle'),
              React.createElement('p', { 'data-testid': 'notice' }, chat.notice?.text ?? ''),
              React.createElement('p', { 'data-testid': 'paused' }, chat.paused ? 'paused' : ''),
              React.createElement('button', { disabled: !chat.view, onClick: () => {
                void chat.send('写一篇笔记', 'request-1').then(answer => { window.answer = answer; });
              } }, 'send'));
          }
          createRoot(document.getElementById('root')).render(React.createElement(Harness));`;
      } }],
    build: { write: false, minify: false, lib: { entry, name: 'TurnStallTest', formats: ['iife'] } },
  });
  const output = Array.isArray(bundle) ? bundle[0].output : bundle.output;
  code = output.find((item: { type: string }) => item.type === 'chunk').code;
  const chrome = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
  browser = await chromium.launch({ executablePath: existsSync(chrome) ? chrome : undefined, headless: true });
}, 60000);
afterAll(async () => { await browser?.close(); });

async function open(speaks: boolean) {
  const page = await browser.newPage();
  const errors: string[] = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.route('**/*', route => (route.request().url().startsWith('https://chat.test/')
    ? route.fulfill({ contentType: 'text/html', body: '<!doctype html><div id="root"></div>' }) : route.abort()));
  await page.clock.install();
  await page.goto('https://chat.test/');
  await page.evaluate(value => { (window as unknown as { speaks: boolean }).speaks = value; }, speaks);
  await page.addScriptTag({ content: code });
  await page.getByRole('button', { name: 'send' }).click();
  await browserExpect(page.getByTestId('state')).toHaveText('sending');
  return { page, errors };
}
const reads = (page: Awaited<ReturnType<typeof open>>['page']) => page.evaluate('window.reads') as Promise<number>;

it('reads the conversation when the stream stays silent, shows the saved reply and lets the held request go', async () => {
  const { page, errors } = await open(false);
  try {
    const before = await reads(page);
    // Still within the wait: nothing is read in the stream's place.
    await page.clock.runFor(STALL_MS - 1000);
    expect(await reads(page)).toBe(before);
    // Past it, the conversation is read while the turn runs, and once the read shows it closed the page shows its reply.
    await page.clock.runFor(4000);
    await browserExpect.poll(() => reads(page)).toBeGreaterThan(before);
    await browserExpect(page.getByTestId('reply')).toHaveCount(0);
    await page.evaluate('window.closeTurn()');
    await page.clock.runFor(3000);
    await browserExpect(page.getByTestId('reply')).toHaveText(['笔记正文']);
    await browserExpect(page.getByTestId('state')).toHaveText('idle');
    expect(await page.evaluate('window.dropped')).toBe(true);
    // A dropped stream answers as a lost one: the read decides, and the words wait for it (useStoredSendCleanup).
    await browserExpect.poll(() => page.evaluate('window.answer')).toBe('unknown');
    expect(errors).toEqual([]);
  } finally { await page.close(); }
}, 30000);

it('says the refusal the read shows for a silent stream and gives the words back, as the stream would have', async () => {
  const { page, errors } = await open(false);
  try {
    await page.clock.runFor(STALL_MS + 1000);
    // The balance ran out while the model was still thinking: the turn closed with the code the server stores for it
    // (turn_balance_empty, streamed as TURN_INSUFFICIENT_CREDITS), no message was stored, nothing was charged.
    await page.evaluate("window.closeTurn('turn_balance_empty')");
    await page.clock.runFor(3000);
    await browserExpect(page.getByTestId('notice')).toHaveText('余额不足，请充值后继续。这条消息没有发送，也没有扣费。');
    await browserExpect(page.getByTestId('state')).toHaveText('idle');
    await browserExpect.poll(() => page.evaluate('window.answer')).toBe('kept');
    await browserExpect(page.getByTestId('reply')).toHaveCount(0);
    expect(errors).toEqual([]);
  } finally { await page.close(); }
}, 30000);

it('ends a silent send when the read shows its turn paused for credits, so the pause and 继续 can show', async () => {
  const { page, errors } = await open(false);
  try {
    await page.clock.runFor(STALL_MS + 1000);
    await page.evaluate('window.pauseTurn()');
    await page.clock.runFor(3000);
    await browserExpect(page.getByTestId('state')).toHaveText('idle');
    await browserExpect(page.getByTestId('paused')).toHaveText('paused');
    expect(await page.evaluate('window.dropped')).toBe(true);
    // As after a stream that carried the pause: the conversation decides, nothing is given back.
    await browserExpect.poll(() => page.evaluate('window.answer')).toBe('unknown');
    await browserExpect(page.getByTestId('notice')).toHaveText('');
    expect(errors).toEqual([]);
  } finally { await page.close(); }
}, 30000);

it('leaves a stream that speaks alone, however long its turn takes', async () => {
  const { page, errors } = await open(true);
  try {
    const before = await reads(page);
    await page.clock.runFor(STALL_MS + 7000);
    expect(await reads(page)).toBe(before);
    await page.evaluate('window.finish()');
    await browserExpect(page.getByTestId('reply')).toHaveText(['笔记正文']);
    await browserExpect(page.getByTestId('state')).toHaveText('idle');
    await browserExpect.poll(() => page.evaluate('window.answer')).toBe('done');
    expect(await page.evaluate('window.dropped')).toBe(false);
    expect(errors).toEqual([]);
  } finally { await page.close(); }
}, 30000);

it('shows the confirmed reply before a slow history read and keeps only one after it', async () => {
  const { page, errors } = await open(true);
  try {
    await page.evaluate('window.holdRead = true; window.finish()');
    await browserExpect(page.getByTestId('reply')).toHaveText('笔记正文');
    await browserExpect(page.getByTestId('state')).toHaveText('sending');
    await page.evaluate('window.release()');
    await browserExpect(page.getByTestId('state')).toHaveText('idle');
    await browserExpect(page.getByTestId('reply')).toHaveCount(1);
    expect(errors).toEqual([]);
  } finally { await page.close(); }
}, 30000);
