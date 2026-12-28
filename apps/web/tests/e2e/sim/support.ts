/*
 * Copyright (c) 2026 Grayscale Luminary LLC.
 * All rights reserved.
 * This code is proprietary and confidential.
 */

import { readFileSync } from 'node:fs';

import { expect, type Page } from '@playwright/test';
import postgres, { type Sql } from 'postgres';

/** What scripts/e2e-sim/run.mjs seeded (packages/api/src/scripts/e2eSim/seed.ts). Local, disposable accounts only. */
export interface SimSeed { users: Record<'alice' | 'bob' | 'carol' | 'warm', { id: string; email: string; password: string }>; models: Record<string, string> }
export type SimRole = keyof SimSeed['users'];

export const seed = (): SimSeed => JSON.parse(readFileSync(process.env.SIM_SEED_FILE!, 'utf8')) as SimSeed;

let client: Sql | null = null;
/** The disposable local database (full access: it exists only for this run). */
export function db(): Sql {
  const url = process.env.SIM_DB_URL ?? '';
  if (!/^postgres:\/\/postgres@127\.0\.0\.1:\d+\/sim$/.test(url)) throw new Error('local simulation database required');
  client ??= postgres(url, { max: 2, prepare: false, idle_timeout: 5 });
  return client;
}

export type SimFault = { mode: 'cut' | 'timeout' | 'silent' | 'malformed' | '402' | 'tool' | 'slow'; target?: 'primary' | 'organizer' | 'any'; times?: number; receipt?: boolean;
  /** tool: the one tool call the reply is made of. slow: how late the call is answered. */
  name?: string; arguments?: Record<string, unknown>; delayMs?: number };

/** Arms a failure in the simulated model for its next matching call(s). */
export async function armFault(fault: SimFault) {
  const response = await fetch(`${process.env.SIM_ORIGIN}/__sim/fault`, { method: 'POST', body: JSON.stringify(fault) });
  expect(response.ok, 'the simulator accepted the fault').toBe(true);
}

export async function resetSim() {
  await fetch(`${process.env.SIM_ORIGIN}/__sim/reset`, { method: 'POST' });
}

export async function simCalls(): Promise<Array<{ model: string; role: string; fault: string | null }>> {
  return ((await (await fetch(`${process.env.SIM_ORIGIN}/__sim/calls`)).json()) as { calls: Array<{ model: string; role: string; fault: string | null }> }).calls;
}

/**
 * Waits until the page's scripts have taken over the login form: React marks a DOM node it has hydrated with a `__reactProps$…` key. The
 * form is rendered on the server and shows up long before its submit handler is attached; a click in between submits the form
 * natively (the page goes to /login? and nothing is signed in), which is what failed a journey on CI on 2026-11-03.
 */
export async function waitForHydratedForm(page: Page) {
  await page.waitForFunction(() => {
    const form = document.querySelector('form');
    return form !== null && Object.keys(form).some(key => key.startsWith('__reactProps$'));
  }, undefined, { timeout: 60_000 });
}

/** Signs in through the real login page. */
export async function signIn(page: Page, role: SimRole) {
  const user = seed().users[role];
  await page.goto('/login?method=email'); // PHONE-OTP: the Simplified page opens on the phone tab
  await waitForHydratedForm(page);
  await page.locator('#email, input[type="email"]').first().fill(user.email);
  await page.locator('#password, input[type="password"]').first().fill(user.password);
  await page.locator('button[type="submit"]').first().click();
  await page.waitForURL(url => !url.pathname.startsWith('/login'), { timeout: 60_000 });
}

export interface Turn { id: string; kind: string; state: string; close_kind: string | null; settlement: string | null; charged: number | null;
  reserved: number; failure_code: string | null; session_id: string | null }

export async function turns(actorId: string, afterId = '0'): Promise<Turn[]> {
  return db()<Turn[]>`select id::text, kind, state, close_kind, settlement, charged_credits as charged, reserved_credits as reserved,
    failure_code, session_id::text from turns where actor_id = ${actorId}::uuid and id > ${afterId}::bigint order by id`;
}

export async function lastTurnId(actorId: string): Promise<string> {
  return (await db()<Array<{ id: string }>>`select coalesce(max(id), 0)::text as id from turns where actor_id = ${actorId}::uuid`)[0]!.id;
}

/** The balance the account really has, and the balance its newest credit record says it left: once settled the two agree. */
export async function ledger(actorId: string) {
  const [row] = await db()<Array<{ credits: number; recorded: number | null }>>`select p.credits,
    (select t.balance_after::int from credit_transactions t where t.user_id = p.id order by t.created_at desc, t.id desc limit 1) as recorded
    from profiles p where p.id = ${actorId}::uuid`;
  return row!;
}

/** Nothing frozen: every turn of the account is closed and settled (a turn that never held credits needs no settlement). */
export async function expectNothingFrozen(actorId: string, timeoutMs = 60_000) {
  await expect.poll(async () => (await turns(actorId)).filter(t => t.state !== 'closed' || (t.settlement !== 'done' && t.reserved > 0))
    .map(t => `${t.id} ${t.kind} ${t.state}/${t.close_kind}/${t.settlement}`), { message: 'no turn left open or unsettled', timeout: timeoutMs }).toEqual([]);
}

/** The sidebar's balance ("积分 N"), as the user sees it. */
export const sidebarCredits = (page: Page) => page.getByRole('button', { name: /^积分\s*(\d+|查看)$/ });
export async function readSidebarCredits(page: Page): Promise<number | null> {
  const text = await sidebarCredits(page).innerText();
  const match = /(\d+)/.exec(text);
  // The existing expect.poll must see a mismatch while the button reads "积分 查看".
  return match ? Number(match[1]) : null;
}

export const replies = (page: Page) => page.getByRole('button', { name: /保存到成果夹|再存一段到成果夹/ });

/** Starts a free conversation from the start page; returns its session id. */
export async function startFreeChat(page: Page, text: string): Promise<string> {
  let answer = turnPost(page);
  await page.goto('/app/positioning');
  await page.getByRole('textbox', { name: '新任务内容' }).click();
  await page.keyboard.insertText(text);
  await page.getByRole('button', { name: '发送', exact: true }).click();
  await page.waitForURL(/\/app\/runtime\?session=[0-9a-f-]{36}/, { timeout: 120_000 });
  // The first send can be refused before anything is stored: the rate limiter fails closed when its check outlasts its one-second
  // deadline, which a busy CI dev server can cause (journeys-b on 2026-12-07: "发送太频繁", the app code took 983ms while the event
  // loop stalled up to 2.6s). The page keeps the words in the box and asks to try again; a user would press send again, so the
  // journey does too, at most twice. Anything else, a second refusal included, is left for the test to see.
  for (let retry = 0; retry < 2; retry += 1) {
    const response = await answer;
    if (!response || response.status() !== 429 || !(await response.text()).includes('TURN_RATE_LIMITED')) break;
    await expect(page.getByText('发送太频繁，这条消息没有发送。请稍后再试。')).toBeVisible();
    await page.waitForTimeout(2_000);
    answer = turnPost(page);
    await page.getByRole('button', { name: '发送', exact: true }).click();
  }
  return new URL(page.url()).searchParams.get('session')!;
}

/** The answer to the page's next POST /api/turn (its headers; a reply streams on after them), or null if none comes. */
function turnPost(page: Page) {
  return page.waitForResponse(response => response.request().method() === 'POST' && new URL(response.url()).pathname === '/api/turn',
    { timeout: 180_000 }).catch(() => null);
}

/** Runs the recovery job once, as the every-minute scheduler does (it settles turns whose cost was unknown). */
export async function runRecovery() {
  const response = await fetch(`${process.env.SIM_BASE_URL}/api/cron/runtime-recovery`,
    { headers: { authorization: `Bearer ${process.env.SIM_CRON_SECRET}` }, signal: AbortSignal.timeout(90_000) });
  return { status: response.status, body: await response.json().catch(() => null) as unknown };
}

/**
 * Failure evidence for a journey that waits on the page: the CI job uploads no screenshot or trace, so what the page showed, what
 * the browser logged and which requests failed must reach the job log. Local simulated data only.
 */
export function watchPage(page: Page) {
  const failed: string[] = [], errors: string[] = [], turnCalls: string[] = [];
  const path = (url: string) => url.replace(/^https?:\/\/[^/]+/, '').replace(/[0-9a-f]{8}-[0-9a-f-]{27}/g, '…').slice(0, 120);
  const at = () => new Date().toISOString().slice(11, 23);
  page.on('response', response => { if (response.status() >= 400) failed.push(`${response.status()} ${response.request().method()} ${path(response.url())}`); });
  // Every call to the turn endpoints, answered or not: whether the page asked for a turn at all is the first question when none opened.
  page.on('request', request => { if (request.url().includes('/api/turn')) turnCalls.push(`${at()} ${request.method()} ${path(request.url())} sent`); });
  // Synchronous: an awaited response() can be refused while the page closes, and an unhandled refusal would fail a passing test.
  page.on('requestfinished', request => {
    if (request.url().includes('/api/turn')) turnCalls.push(`${at()} ${path(request.url())} ${request.existingResponse()?.status() ?? '?'}`);
  });
  page.on('requestfailed', request => {
    if (request.url().includes('/api/turn')) turnCalls.push(`${at()} ${path(request.url())} failed ${request.failure()?.errorText ?? ''}`);
  });
  page.on('console', message => { if (message.type() === 'error') errors.push(message.text().slice(0, 200)); });
  page.on('pageerror', error => errors.push(String(error.message).slice(0, 200)));
  return async function report(label: string) {
    const text = await page.locator('body').innerText({ timeout: 5_000 }).catch(() => '(no page text)');
    // The runtime page's first send needs the start page's marker and a matching ?request=: say whether either is still there.
    const send = await Promise.race([page.evaluate(() => ({ markers: Object.keys(sessionStorage).filter(k => k.startsWith('opc-runtime-send:')).length,
      request: new URL(location.href).searchParams.has('request') })).catch(() => null), new Promise<null>(done => setTimeout(() => done(null), 5_000))]);
    console.log(`[page evidence] ${label} url=${page.url().replace(/session=[0-9a-f-]+/, 'session=…')}\n`
      + `failed requests: ${JSON.stringify(failed.slice(-15))}\nbrowser errors: ${JSON.stringify(errors.slice(-10))}\n`
      + `turn calls: ${JSON.stringify(turnCalls.slice(-15))}\nfirst-send marker: ${JSON.stringify(send)}\n`
      + `page text: ${text.replace(/\s+/g, ' ').slice(0, 600)}`);
  };
}
