/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
import { afterAll, beforeAll, expect, it, vi } from 'vitest';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import pg from 'pg';
import { createClient } from '@supabase/supabase-js';
import { pricingConfig } from '../__tests__/fixtures/runtimePricing';
import { clearTestOpenRouterKey, seedTestOpenRouterKey } from '../models/openRouterKey.testing';
import { ensurePositioningProfilePlans } from '../__tests__/fixtures/positioningProfilePlans';
import { clearCatalogCache, withCatalogRequest } from './settings/catalogCache';
import { runResumedTurn } from './resumeTurn';
import { CONTINUED_REPLY_MARK } from './history';
import type { PositioningClassifier } from './admission/positioningGate';
import { POSITIONING_MARKER } from './admission/positioningFallback';
import { runChatTurn, CORE_PATH_SETTING, type ChatDeps } from './chat';
import { turnClients } from './db';
import type { CounterStore } from './limiter';
import { RUNTIME_PAYG_SETTING } from './quote';
import type { TurnEvent } from './sse';
import { CHAT_MAX_IMAGES, JPEG_DATA_URL_PREFIX } from './provider/imageInput';
import { syntheticJpeg } from '../__tests__/fixtures/syntheticJpeg';
import { logger } from '../../lib/logger';

/*
 * CORE-PATH-V2 V2-4a acceptance on the local database with a synthetic OpenRouter: a free-chat turn end to end, its Postgres
 * round trips, and the disconnect case migrated from streaming.integration.ts (provider id and freeze kept, no second POST,
 * no zero refund).
 */
const connectionString = process.env.V3_LOCAL_DB!;
if (!connectionString?.startsWith('postgres://postgres@127.0.0.1:') || !connectionString.endsWith('/v3_disposable'))
  throw new Error('isolated runner required');
const db = new pg.Client({ connectionString });
const MODEL = 'anthropic/claude-sonnet-5.5', ROUTE = 'anthropic';
const slots: CounterStore = { take: async () => 1, drop: async () => undefined };
const SETTINGS = ['workspace_v3', CORE_PATH_SETTING, RUNTIME_PAYG_SETTING, 'primary_model_id', 'billing_credits_per_usd', 'billing_token_price_multiplier',
  'runtime_rw_v2', 'billing_payg_start_thresholds', 'runtime_payg_providers', 'billing_overdraft_credits'];
let saved: Array<{ key: string; value: unknown }> = [];
beforeAll(async () => {
  await db.connect();
  await ensurePositioningProfilePlans(db);
  saved = (await db.query('select key,value from system_settings where key = any($1)', [SETTINGS])).rows;
});
afterAll(async () => {
  await db.query('delete from system_settings where key = any($1)', [SETTINGS]);
  for (const row of saved) await db.query('insert into system_settings(key,value) values($1,$2)', [row.key, JSON.stringify(row.value)]);
  await clearTestOpenRouterKey(db);
  clearCatalogCache();
  await db.end();
});

// BILL-ACTUAL PR-4: no billing profile. The workspace's providers are their own setting (staging's three bring-your-own-key ones).
const PROVIDERS = { version: 1, allowedProviders: ['google-ai-studio', 'anthropic', 'openai'] };

async function setup(credits = 1000, options: { image?: boolean } = {}) {
  const actor = randomUUID(), session = randomUUID(), modelId = randomUUID();
  await db.query('insert into profiles(id,credits) values($1,$2)', [actor, credits]);
  await db.query(`insert into credit_transactions(user_id,amount,type,ledger_type,reason_code,source_type,idempotency_key,balance_before,balance_after)
    values($1,$3::int,'addition','grant','opening_grant','system',$2,0,$3::int)`, [actor, 'opening_grant:' + actor, credits]);
  await db.query("insert into runtime_sessions(id,actor_id,scope,start_request_id,start_payload) values($1,$2,$3,$4,'{}')",
    [session, actor, JSON.stringify({ kind: 'positioning_draft', probe: randomUUID() }), randomUUID()]);
  const { pricing } = pricingConfig(MODEL, ROUTE, '0.000003', '0.000015');
  // A cache-write price: the free chat freezes its prompt cache and marks one history message (PROMPT-CACHE-ALL).
  (pricing.endpoints[0]!.base as Record<string, string>).input_cache_write = '0.00000375';
  // PUBLISH-MONITOR B2: the administrator admits images on a model by giving it LIB-2d's allowance (config.imageInput).
  const config = { pricing, ...(options.image ? { imageInput: { maxDataUrlBytes: 819_223, maxEdge: 2048 } } : {}), reasoning: { route: ROUTE, purposes: { interactive: { mode: 'off', wire: 'reasoning_effort' } },
    catalog: { fetchedAt: pricing.fetchedAt, model: MODEL, reasoning: { mandatory: false, defaultEnabled: false, supportedEfforts: ['low', 'high'],
      defaultEffort: 'high', supportsMaxTokens: true },
    endpoints: [{ tag: ROUTE, providerName: 'Anthropic', supportedParameters: ['tools', 'reasoning', 'reasoning_effort'], contextLength: 1050000,
      maxCompletionTokens: 8192 }] } } };
  await db.query(`insert into ai_models(id,name,model_id,provider,is_active,max_tokens,input_limit,config,api_endpoint)
    values($1,'Core path chat',$2,'openrouter','true',8192,1050000,$3,'https://openrouter.ai/api/v1/chat/completions')`,
  [modelId, MODEL, JSON.stringify(config)]);
  const set = (key: string, value: unknown) => db.query(
    'insert into system_settings(key,value) values($1,$2) on conflict(key) do update set value=excluded.value', [key, JSON.stringify(value)]);
  await set(CORE_PATH_SETTING, { enabled: true, stopLoss: { limitUsd: 1000, p: 8, poolSize: 8, uFastUsd: 1, uBigUsd: 5 },
    decisionUpperUsd: '0.001' });
  await set(RUNTIME_PAYG_SETTING, { version: 1, enabled: true, policyVersion: 'core-path-test' });
  await set('runtime_payg_providers', PROVIDERS);
  await set('primary_model_id', modelId);
  await set('billing_credits_per_usd', 100);
  await set('billing_token_price_multiplier', 6);
  await set('runtime_rw_v2', { catalogCache: true });
  // L = ceil(0.04 x 100 x 6) = 24 credits for a free chat on this model.
  await set('billing_payg_start_thresholds', { version: 'core-path-test', thresholds: [{ model: MODEL, purpose: 'ordinary', typicalUsd: '0.04' }] });
  await seedTestOpenRouterKey(db, 'LOCAL_SYNTHETIC_OPENROUTER_KEY');
  return { actor, session, modelId };
}

/** A Supabase client that counts its Postgres round trips by REST path. */
const photoStore = { uploads: [] as Array<{ path: string; bytes: Buffer }>, removed: [] as string[] };
/** STORAGE-R2: the chat photo folder as the file store answers it (the local stack has no R2): what was uploaded and removed. */
const photoFiles = { from: () => ({
  upload: async (path: string, body: Uint8Array) => { photoStore.uploads.push({ path, bytes: Buffer.from(body) }); return { data: { path }, error: null }; },
  remove: async (paths: string[]) => { photoStore.removed.push(...paths); return { data: paths.map(name => ({ name })), error: null }; },
}) };
function countingAdmin() {
  const calls: string[] = [];
  const fetcher: typeof fetch = async (input, init) => {
    const path = new URL(input instanceof Request ? input.url : String(input)).pathname;
    if (path.startsWith('/rest/v1/')) calls.push(path.slice('/rest/v1/'.length));
    return fetch(input, init);
  };
  const admin = Object.assign(createClient(process.env.V3_LOCAL_REST!, process.env.V3_LOCAL_SERVICE_JWT!, { auth: { persistSession: false },
    global: { fetch: fetcher } }), { fileStorage: photoFiles });
  return { admin, calls };
}

// The streamed OpenRouter response: text frames, the stop frame and the usage frame with the cost.
const frame = (id: string, extra: Record<string, unknown>) =>
  'data: ' + JSON.stringify({ id, object: 'chat.completion.chunk', created: 1, model: MODEL, ...extra }) + '\n\n';
const textFrame = (id: string, content: string) => frame(id, { choices: [{ index: 0, delta: { role: 'assistant', content }, finish_reason: null }] });
const endFrames = (id: string) => frame(id, { choices: [{ index: 0, delta: {}, finish_reason: 'stop' }] })
  // A cost inside the call's true bound (tiny prices; since BILL-ACTUAL a call is bounded by its own request, about $0.00000016
  // for a short message here): above it the model would be blocked (budget_conflict).
  + frame(id, { choices: [], usage: { prompt_tokens: 1, completion_tokens: 0, total_tokens: 1, cost: 0.0000001 } }) + 'data: [DONE]\n\n';
const sse = (id: string, parts: string[]) => new Response(parts.map(part => textFrame(id, part)).join('') + endFrames(id),
  { headers: { 'content-type': 'text/event-stream', 'x-generation-id': id } });

// The synthetic Decisions check: allowed, reporting a provider cost of 0.00003 USD.
const allowGate: PositioningClassifier = async ({ onCost }) => { onCost?.(0.00003); return 'allow'; };
// The runtime rate limits and pause (newWorkGate) are Redis-backed; here a stub that admits, or refuses as a case needs.
const admit = async () => ({ ok: true as const });
type NewWork = ChatDeps['newWork'];
type RpcAnswer = PromiseLike<{ data: unknown; error: unknown }>;
/** A turn's turn_close calls in the test's hands: `send` passes the call on to the database. */
type OnClose = (args: Record<string, unknown>, send: () => RpcAnswer) => RpcAnswer;
const LOST: Awaited<RpcAnswer> = { data: null, error: { message: 'TypeError: fetch failed' } };
async function turn(input: { actor: string; session: string; text: string; transport: typeof fetch; gate?: PositioningClassifier;
  onEvent?: (event: TurnEvent) => void; newWork?: NewWork; images?: string[]; requestId?: string; slots?: CounterStore; onClose?: OnClose;
  continueOf?: number; workItem?: boolean; tools?: ChatDeps['tools']; goal?: import('../../shared/coachScope').GoalView }) {
  const { admin, calls } = countingAdmin(), events: TurnEvent[] = [];
  const direct = turnClients(admin), { onClose } = input;
  const clients = onClose ? { ...direct, write: { rpc: (name: string, args: Record<string, unknown>) => name === 'turn_close'
    ? onClose(args, () => direct.write.rpc(name, args)) : direct.write.rpc(name, args) } as unknown as typeof direct.write } : direct;
  await withCatalogRequest(() => runChatTurn({ admin, clients, tools: input.tools, slots: input.slots ?? slots, transport: input.transport,
    gate: { classify: input.gate ?? allowGate }, newWork: input.newWork ?? { message: admit, calls: admit } },
  { actorId: input.actor, sessionId: input.session, requestId: input.requestId ?? randomUUID(), text: input.text,
    ...(input.images ? { images: input.images } : {}), ...(input.continueOf ? { continueOf: input.continueOf } : {}),
    ...(input.goal ? { goal: input.goal } : {}), ...(input.workItem ? { workItem: true } : {}) }, e => { events.push(e); input.onEvent?.(e); }));
  return { events, calls };
}

it('RUNTIME: CORE-PATH-V2 V2-4a: a free-chat turn opens, streams, calls once in three writes, settles once and appends both messages', async () => {
  const f = await setup();
  let posts = 0;
  const bodies: string[] = [];
  const transport: typeof fetch = async (_url, init) => { posts++; bodies.push(String(init?.body));
    return sse('gen-core-' + posts, ['Synthetic ', 'answer']); };
  const first = await turn({ actor: f.actor, session: f.session, text: 'Hello', transport });
  expect(first.events.map(e => e.type), JSON.stringify(first.events)).toEqual(['opened', 'text', 'text', 'result']);
  expect(JSON.parse(bodies[0]!).stream).toBe(true);
  const result = first.events.at(-1) as Extract<TurnEvent, { type: 'result' }>;
  // n = 0.0000001 USD; N = ceil(100 x 0.0000001 x 6) = 1 credit.
  expect(result).toMatchObject({ body: 'Synthetic answer', settlement: 'done' });
  expect(result.chargedCredits).toBeGreaterThan(0);
  // Frozen at open for the recovery job (V2-8): the model and its nominal price table, so a late receipt is priced as a live one.
  const frozen = (await db.query('select policy from turns where actor_id=$1', [f.actor])).rows[0].policy;
  expect(frozen).toMatchObject({ model: MODEL, pricing: { version: 'nominal-v1', endpointTag: ROUTE } });
  expect((await db.query('select credits from profiles where id=$1', [f.actor])).rows[0].credits).toBe(1000 - result.chargedCredits!);
  // The positioning check: its real cost on the platform's side (stop-loss), nothing in what the user paid.
  expect((await db.query("select c.status,c.nominal_usd::float8 n,c.upper_usd::float8 u,c.usage->>'chargeUser' charge from turn_calls c join turns t on t.id=c.turn_id and t.actor_id=c.actor_id where t.actor_id=$1 and c.call_kind='decision'", [f.actor])).rows)
    .toEqual([{ status: 'ok', n: 0.00003, u: 0.001, charge: 'false' }]);
  expect((await db.query("select role,content from session_messages where session_id=$1 order by seq", [f.session])).rows)
    .toEqual([{ role: 'user', content: 'Hello' }, { role: 'assistant', content: 'Synthetic answer' }]);
  // The second turn is warm (catalog cache): its round trips are the turn's own.
  const second = await turn({ actor: f.actor, session: f.session, text: 'Again', transport });
  expect(second.events.map(e => e.type)).toEqual(['opened', 'text', 'text', 'result']);
  // The second request carries the history and one cache marker on it, and the adapter sent it (no TURN_CALL_DENIED).
  const marked = (JSON.parse(bodies[1]!).messages as Array<{ role: string; content: unknown }>)
    .filter(m => m.role !== 'system' && JSON.stringify(m.content).includes('cache_control'));
  expect(marked).toHaveLength(1);
  // Both requests end with the current message, after the history.
  expect(JSON.parse(bodies[0]!).messages.slice(1)).toEqual([{ role: 'user', content: 'Hello' }]);
  expect(JSON.parse(bodies[1]!).messages.slice(1).map((m: { role: string }) => m.role)).toEqual(['user', 'assistant', 'user']);
  expect(JSON.parse(bodies[1]!).messages.at(-1)).toEqual({ role: 'user', content: 'Again' });
  // The budget in two lines (plan 2.3 / 3.1, Fable 10-28): the turn's own <= 5 without tools, +2 for the positioning check of an
  // account without a confirmed positioning; plus a fixed 2 per request (catalog version check, the platform key read fresh).
  const own = second.calls.filter(c => c.startsWith('rpc/turn_')), fixed = second.calls.filter(c => !c.startsWith('rpc/turn_'));
  console.log('CORE-PATH-V2 free chat round trips', JSON.stringify({ total: second.calls.length, own: own.length, fixed: fixed.length,
    calls: second.calls }));
  expect(own).toEqual(['rpc/turn_open', 'rpc/turn_call_begin', 'rpc/turn_call_record',
    'rpc/turn_call_begin', 'rpc/turn_call_identity', 'rpc/turn_call_record', 'rpc/turn_close']);
  expect(own.length).toBeLessThanOrEqual(5 + 2);
  expect(fixed).toEqual(['rpc/catalog_versions_snapshot', 'rpc/platform_secret_read']);
  expect(posts).toBe(2);
});

// Owner 2026-11-11 and the review of #1860: the part of a cut-off reply the user was shown is saved and the turn closes as delivered,
// charged by its receipt once the cost is known. Before, nothing was saved and (under the 11-11 rule) nothing would have been
// charged: a slow model asked for a very long answer was a free answer every time.
// One frame per read, then the connection is lost: an error raised with frames still queued would drop them unread.
const brokenAfter = (id: string, frames: string[]): typeof fetch => async () => {
  let sent = 0;
  return new Response(new ReadableStream({ pull(controller) {
    if (sent < frames.length) controller.enqueue(new TextEncoder().encode(frames[sent++]!));
    else controller.error(new Error('connection lost'));
  } }), { headers: { 'content-type': 'text/event-stream', 'x-generation-id': id } });
};
/** Per model call of the actor's turns, in order: whether it was replaced by its automatic retry (0553). */
const replaced = async (actor: string) => (await db.query(`select c.superseded_at is not null r from turn_calls c
  join turns t on t.id=c.turn_id and t.actor_id=c.actor_id where t.actor_id=$1 and c.call_kind='model' order by c.seq`, [actor])).rows.map(r => r.r);
/** The platform's known spend of every bucket (the stop-loss), as a decimal string. */
const spent = async () => (await db.query('select coalesce(sum(spent_usd),0)::text s from daily_spend')).rows[0].s as string;
const modelCalls = async (actor: string) => (await db.query(`select c.seq,c.status,c.cost_pending,c.provider_id from turn_calls c
  join turns t on t.id=c.turn_id and t.actor_id=c.actor_id where t.actor_id=$1 and c.call_kind='model' order by c.seq`, [actor])).rows;

it('RUNTIME: CORE-PATH-V2 V2-4a: a response broken after text was shown keeps the provider id and the freeze, saves the shown part and is charged by its receipt, once', async () => {
  const f = await setup();
  let posts = 0;
  const broken = brokenAfter('gen-broken', [textFrame('gen-broken', 'Half an ans'), textFrame('gen-broken', 'wer \ud83d')]);
  const transport: typeof fetch = async (...args) => { posts++; return broken(...args); };
  const out = await turn({ actor: f.actor, session: f.session, text: 'Hello', transport });
  expect(out.events.map(e => e.type), JSON.stringify(out.events)).toEqual(['opened', 'text', 'text', 'error']);
  expect(out.events.at(-1)).toMatchObject({ type: 'error', code: 'TURN_REPLY_CUT' });
  expect(posts).toBe(1);
  const calls = await modelCalls(f.actor);
  expect(calls).toEqual([{ seq: calls[0]!.seq, status: 'unknown', cost_pending: true, provider_id: 'gen-broken' }]);
  const t = (await db.query('select id,close_kind,settlement,charged_credits,reserved_credits,delivered,failure_code from turns where actor_id=$1', [f.actor])).rows[0];
  // Delivered: what was shown is the saved answer (without the half emoji the cut left). The cost is not known yet, so the freeze stays.
  expect(t).toMatchObject({ close_kind: 'completed', settlement: 'pending', charged_credits: null, delivered: true, failure_code: 'turn_reply_cut' });
  expect((await db.query('select credits from profiles where id=$1', [f.actor])).rows[0].credits).toBe(1000 - t.reserved_credits);
  expect((await db.query('select role,content from session_messages where session_id=$1 order by seq', [f.session])).rows)
    .toEqual([{ role: 'user', content: 'Hello' }, { role: 'assistant', content: 'Half an answer' }]);
  // The receipt recovery finds: charged what it says, once; settling again changes nothing.
  const admin = countingAdmin().admin, turnId = Number(t.id);
  expect((await admin.rpc('turn_call_record', { p_actor_id: f.actor, p_turn_id: turnId, p_seq: calls[0]!.seq, p_status: 'ok', p_nominal_usd: '0.0000001',
    p_actual_usd: '0.0000001', p_usage: {}, p_provider_id: 'gen-broken', p_payload_hash: 'c'.repeat(64), p_raw: null })).error).toBeNull();
  const settle = { p_actor_id: f.actor, p_turn_id: turnId, p_action: 'settle' };
  const both = await Promise.all([admin.rpc('turn_recover', settle), countingAdmin().admin.rpc('turn_recover', settle)]);
  expect(both.map(r => r.error)).toEqual([null, null]);
  expect(both.map(r => Boolean((r.data as { skipped?: boolean }).skipped)).sort()).toEqual([false, true]);
  const settled = (await db.query('select close_kind,settlement,charged_credits,delivered from turns where actor_id=$1', [f.actor])).rows[0];
  expect(settled).toMatchObject({ close_kind: 'completed', settlement: 'done', delivered: true });
  expect(settled.charged_credits).toBeGreaterThan(0);
  expect((await db.query('select credits from profiles where id=$1', [f.actor])).rows[0].credits).toBe(1000 - settled.charged_credits);
  expect((await admin.rpc('turn_recover', settle)).data).toMatchObject({ skipped: true });
  expect((await db.query('select credits from profiles where id=$1', [f.actor])).rows[0].credits).toBe(1000 - settled.charged_credits);
});

it('RUNTIME: CORE-PATH-V2 V2-4a: a response broken before any text was shown, every time, saves nothing, keeps the freeze for recovery and is then charged nothing', async () => {
  const f = await setup();
  // The role frame carries no text: the user was shown nothing. Each attempt breaks the same way, so the automatic retries
  // (POSITIONING-FIX, 0553) run out: three attempts, each kept unknown with its provider id for recovery, the first two marked
  // replaced by their retry (the platform's).
  let posts = 0;
  const transport: typeof fetch = async (...args) => { const id = 'gen-empty-' + ++posts;
    return brokenAfter(id, [frame(id, { choices: [{ index: 0, delta: { role: 'assistant', content: '' }, finish_reason: null }] })])(...args); };
  const out = await turn({ actor: f.actor, session: f.session, text: 'Hello', transport });
  // The page is told twice that the call is being sent again (display only), then the error.
  expect(out.events.map(e => e.type), JSON.stringify(out.events)).toEqual(['opened', 'step', 'step', 'error']);
  expect(out.events.at(-1)).toMatchObject({ type: 'error', code: 'TURN_CALL_UNKNOWN' });
  expect(posts).toBe(3);
  const calls = await modelCalls(f.actor);
  expect(calls).toEqual([1, 2, 3].map((n, i) => ({ seq: calls[i]!.seq, status: 'unknown', cost_pending: true, provider_id: 'gen-empty-' + n })));
  expect(await replaced(f.actor)).toEqual([true, true, false]);
  const t = (await db.query('select id,close_kind,settlement,charged_credits,reserved_credits,delivered from turns where actor_id=$1', [f.actor])).rows[0];
  expect(t).toMatchObject({ close_kind: 'interrupted', settlement: 'pending', charged_credits: null, delivered: false });
  expect((await db.query('select credits from profiles where id=$1', [f.actor])).rows[0].credits).toBe(1000 - t.reserved_credits);
  expect((await db.query('select count(*)::int n from session_messages where session_id=$1', [f.session])).rows[0].n).toBe(0);
  // Owner 2026-11-11: nothing was shown or saved, so the receipts recovery finds are Graylum's; the whole freeze returns. Every
  // receipt is still counted in the platform's spend (the stop-loss).
  const admin = countingAdmin().admin, turnId = Number(t.id), spentBefore = await spent();
  for (const [i, call] of calls.entries()) {
    expect((await admin.rpc('turn_call_record', { p_actor_id: f.actor, p_turn_id: turnId, p_seq: call.seq, p_status: 'ok', p_nominal_usd: '0.0000001',
      p_actual_usd: '0.0000001', p_usage: {}, p_provider_id: 'gen-empty-' + (i + 1), p_payload_hash: 'c'.repeat(64), p_raw: null })).error).toBeNull();
  }
  expect((await admin.rpc('turn_recover', { p_actor_id: f.actor, p_turn_id: turnId, p_action: 'settle' })).data)
    .toMatchObject({ closeKind: 'interrupted', chargedCredits: 0, settlement: 'done' });
  expect((await db.query('select credits from profiles where id=$1', [f.actor])).rows[0].credits).toBe(1000);
  expect(Number(await spent()) - Number(spentBefore)).toBeCloseTo(0.0000003, 12);
});

// POSITIONING-FIX 2026-12-07 (Owner: 连接不稳定时应该自动续上，不用用户按重试; migration 0553). A connection that dropped before any text
// was shown is sent again within the same turn. The dropped attempt is marked replaced: it is the platform's, so the user is
// charged for the answer only, at once, even while the dropped attempt's cost is still unknown, and a cost found for it later
// goes to the platform's spend, never to the user.
it('RUNTIME: POSITIONING-FIX: a dropped attempt is sent again, the answer is delivered in the same turn and the dropped cost found later is never the user\'s', async () => {
  const f = await setup();
  let posts = 0;
  const transport: typeof fetch = async (...args) => {
    if (++posts === 1) return brokenAfter('gen-drop', [frame('gen-drop', { choices: [{ index: 0, delta: { role: 'assistant', content: '' }, finish_reason: null }] })])(...args);
    return sse('gen-again', ['Hello ', 'again']);
  };
  const out = await turn({ actor: f.actor, session: f.session, text: 'Hello', transport });
  expect(out.events.at(-1), JSON.stringify(out.events)).toMatchObject({ type: 'result' });
  expect(posts).toBe(2);
  expect((await db.query('select role,content from session_messages where session_id=$1 order by seq', [f.session])).rows)
    .toEqual([{ role: 'user', content: 'Hello' }, { role: 'assistant', content: 'Hello again' }]);
  const calls = await modelCalls(f.actor);
  expect(calls.map(c => [c.status, c.provider_id])).toEqual([['unknown', 'gen-drop'], ['ok', 'gen-again']]);
  expect(await replaced(f.actor)).toEqual([true, false]);
  // Settled for the user at the close: only the delivered answer's receipt; the platform's part stays pending for recovery.
  const t = (await db.query('select id,close_kind,delivered,settlement,charged_credits from turns where actor_id=$1', [f.actor])).rows[0];
  expect(t).toMatchObject({ close_kind: 'completed', delivered: true, settlement: 'pending' });
  expect(t.charged_credits).toBeGreaterThan(0);
  const credits = (await db.query('select credits from profiles where id=$1', [f.actor])).rows[0].credits;
  expect(credits).toBe(1000 - t.charged_credits);
  // Recovery finds the dropped attempt did cost something (an expensive one): the platform's spend, never the user's.
  const admin = countingAdmin().admin, turnId = Number(t.id), spentBefore = await spent();
  expect((await admin.rpc('turn_call_record', { p_actor_id: f.actor, p_turn_id: turnId, p_seq: calls[0]!.seq, p_status: 'ok', p_nominal_usd: '0.01',
    p_actual_usd: '0.01', p_usage: {}, p_provider_id: 'gen-drop', p_payload_hash: 'd'.repeat(64), p_raw: null })).error).toBeNull();
  expect((await admin.rpc('turn_recover', { p_actor_id: f.actor, p_turn_id: turnId, p_action: 'settle' })).data)
    .toMatchObject({ closeKind: 'completed', chargedCredits: t.charged_credits, settlement: 'done' });
  expect((await db.query('select credits from profiles where id=$1', [f.actor])).rows[0].credits).toBe(credits);
  expect(Number(await spent()) - Number(spentBefore)).toBeCloseTo(0.01, 12);
});

// POSITIONING-FIX 2026-12-07, staging turns 7008-7019: the Owner's own Anthropic key (BYOK behind OpenRouter) was rate limited and
// OpenRouter answered 402 within milliseconds. That 402 is recorded free, waited out (5 s) and sent again; the page shows it is retrying.
it('RUNTIME: POSITIONING-FIX: a 402 that is the BYOK upstream\'s 429 is waited out and sent again, and the answer is delivered and charged once', async () => {
  const f = await setup();
  let posts = 0;
  const limited = JSON.stringify({ error: { code: 402, message: 'Provider returned error', metadata: { provider_name: 'Anthropic',
    raw: JSON.stringify({ type: 'error', error: { type: 'rate_limit_error', message: 'Number of request tokens has exceeded your per-minute rate limit' } }) } } });
  const transport: typeof fetch = async () => ++posts === 1
    ? new Response(limited, { status: 402, headers: { 'x-generation-id': 'gen-limited' } }) : sse('gen-after', ['Hello ', 'again']);
  const started = Date.now();
  const out = await turn({ actor: f.actor, session: f.session, text: 'Hello', transport });
  expect(out.events.at(-1), JSON.stringify(out.events)).toMatchObject({ type: 'result' });
  expect(Date.now() - started).toBeGreaterThanOrEqual(5000);
  expect(posts).toBe(2);
  expect(out.events.filter(e => e.type === 'step')).toEqual([
    { type: 'step', id: 'retry', tool: 'other', state: 'running', reason: 'provider_retrying' },
    { type: 'step', id: 'retry', tool: 'other', state: 'done', reason: 'provider_retrying' }]);
  expect((await modelCalls(f.actor)).map(c => [c.status, c.provider_id])).toEqual([['no_charge_402', 'gen-limited'], ['ok', 'gen-after']]);
  expect(await replaced(f.actor)).toEqual([false, false]);
  const raw = (await db.query(`select r.body from turn_call_raw r join turns t on t.id=r.turn_id where t.actor_id=$1 order by r.seq limit 1`,
    [f.actor])).rows[0].body as string;
  expect(JSON.parse(raw).providerError).toMatchObject({ httpStatus: 402, metadata: { provider_name: 'Anthropic' } });
  const t = (await db.query('select close_kind,delivered,settlement,charged_credits from turns where actor_id=$1', [f.actor])).rows[0];
  expect(t).toMatchObject({ close_kind: 'completed', delivered: true, settlement: 'done' });
  expect((await db.query('select credits from profiles where id=$1', [f.actor])).rows[0].credits).toBe(1000 - t.charged_credits);
  // BILL-ACTUAL: the same 402 proof written again, twice at once (a retried write, a recovery): the receipt is the refusal's bytes,
  // so both are the first outcome, not a conflict, and nothing moves. (It was sha256 of a streamed request's empty rawBody.)
  const free = (await db.query("select c.turn_id,c.seq from turn_calls c join turns t on t.id=c.turn_id where t.actor_id=$1 and c.status='no_charge_402'",
    [f.actor])).rows[0];
  const rows = await ledgerRows(f.actor);
  const proof = () => callRecord(f.actor, Number(free.turn_id), free.seq, { p_status: 'no_charge_402', p_provider_id: 'gen-limited',
    p_payload_hash: createHash('sha256').update(limited).digest('hex') });
  const again = await Promise.all([proof(), proof()]);
  expect(again.map(r => r.error)).toEqual([null, null]);
  expect(again.map(r => (r.data as { status?: string }).status)).toEqual(['no_charge_402', 'no_charge_402']);
  expect((await modelCalls(f.actor)).map(c => [c.status, c.provider_id])).toEqual([['no_charge_402', 'gen-limited'], ['ok', 'gen-after']]);
  expect((await db.query('select credits from profiles where id=$1', [f.actor])).rows[0].credits).toBe(1000 - t.charged_credits);
  expect(await ledgerRows(f.actor)).toBe(rows);
});

// BILL-ACTUAL, Owner 2026-12-08 ("现在就修"): staging turn 7087 got three complete 429s (the Owner's own Anthropic key rate limited);
// each was left unknown and the turn's freeze waited a day for the cost lookup. A complete 429 refusal is free at once.
const REFUSAL_429 = JSON.stringify({ error: { code: 429, message: 'Provider returned error', metadata: { provider_name: 'Anthropic',
  limit_source: 'upstream_provider_account', raw: JSON.stringify({ error: { type: 'rate_limit_error', message: 'Type 2b rate limited.' } }) } },
  user_id: 'synthetic-user' });
const callRecord = (actor: string, turnId: number, seq: number, args: Record<string, unknown>) =>
  countingAdmin().admin.rpc('turn_call_record', { p_actor_id: actor, p_turn_id: turnId, p_seq: seq, p_nominal_usd: null, p_actual_usd: null,
    p_usage: {}, p_raw: null, ...args });

it('RUNTIME: BILL-ACTUAL: a complete 429 refusal is free at once: the turn ends busy, settled and refunded on the spot, and a repeated receipt changes nothing', async () => {
  const f = await setup();
  let posts = 0;
  // Its Retry-After is past the turn's wait budget: one attempt, then the turn ends.
  const transport: typeof fetch = async () => new Response(REFUSAL_429,
    { status: 429, headers: { 'x-generation-id': 'gen-429-' + ++posts, 'retry-after': '45' } });
  const out = await turn({ actor: f.actor, session: f.session, text: 'Hello', transport });
  expect(out.events.at(-1), JSON.stringify(out.events)).toMatchObject({ type: 'error', code: 'TURN_PROVIDER_BUSY' });
  expect(posts).toBe(1);
  expect((await modelCalls(f.actor)).map(c => [c.status, c.provider_id, c.cost_pending])).toEqual([['no_charge_402', 'gen-429-1', false]]);
  const t = (await db.query('select id,close_kind,settlement,charged_credits from turns where actor_id=$1', [f.actor])).rows[0];
  // Settled now, not pending a lookup: nothing charged and the whole freeze back in the balance at once.
  expect(t).toMatchObject({ close_kind: 'failed', settlement: 'done', charged_credits: 0 });
  const balance = async () => (await db.query('select credits from profiles where id=$1', [f.actor])).rows[0].credits;
  expect(await balance()).toBe(1000);
  // The same receipt again (a retried write) is the first outcome; a different one for the same call is refused. Nothing moves.
  const row = (await db.query("select seq,payload_hash from turn_calls where turn_id=$1 and call_kind='model'", [t.id])).rows[0];
  const again = await callRecord(f.actor, Number(t.id), row.seq, { p_status: 'no_charge_402', p_provider_id: 'gen-429-1',
    p_payload_hash: row.payload_hash });
  expect(again.error).toBeNull();
  expect(again.data).toMatchObject({ status: 'no_charge_402' });
  const other = await callRecord(f.actor, Number(t.id), row.seq, { p_status: 'no_charge_402', p_provider_id: 'gen-429-1',
    p_payload_hash: 'f'.repeat(64) });
  expect(other.error?.message).toContain('TURN_CALL_CONFLICT');
  expect(await balance()).toBe(1000);
  expect((await db.query('select settlement,charged_credits from turns where id=$1', [t.id])).rows[0])
    .toEqual({ settlement: 'done', charged_credits: 0 });
});

it('RUNTIME: BILL-ACTUAL: concurrent: the turn\'s own free 429 receipt and a late proof of it land together, then two recoveries race; one outcome holds and the freeze comes back once', async () => {
  const f = await setup();
  const balance = async () => (await db.query('select credits from profiles where id=$1', [f.actor])).rows[0].credits;
  const ledger = () => ledgerRows(f.actor);
  const receipt = createHash('sha256').update(REFUSAL_429).digest('hex');
  let racers: Promise<Array<{ error: unknown; data: unknown }>> | undefined, turnId = 0, seq = 0;
  // While the refusal is still on its way back, the same proof is written for the call from outside (a recovery, a retried write):
  // three copies at once, racing the turn's own write of it.
  const transport: typeof fetch = async () => {
    const row = (await db.query("select c.turn_id,c.seq from turn_calls c join turns t on t.id=c.turn_id where t.actor_id=$1 and c.call_kind='model' order by c.seq desc limit 1",
      [f.actor])).rows[0];
    turnId = Number(row.turn_id); seq = row.seq;
    const late = () => callRecord(f.actor, turnId, seq, { p_status: 'no_charge_402', p_provider_id: 'gen-429-race', p_payload_hash: receipt });
    racers = Promise.all([late(), late(), late()]);
    return new Response(REFUSAL_429, { status: 429, headers: { 'x-generation-id': 'gen-429-race', 'retry-after': '45' } });
  };
  const out = await turn({ actor: f.actor, session: f.session, text: 'Hello', transport });
  const raced = await racers!;
  expect(raced.map(r => r.error)).toEqual([null, null, null]);
  expect(raced.map(r => (r.data as { status?: string }).status)).toEqual(['no_charge_402', 'no_charge_402', 'no_charge_402']);
  expect(out.events.at(-1), JSON.stringify(out.events)).toMatchObject({ type: 'error', code: 'TURN_PROVIDER_BUSY' });
  expect((await modelCalls(f.actor)).map(c => [c.seq, c.status, c.provider_id, c.cost_pending])).toEqual([[seq, 'no_charge_402', 'gen-429-race', false]]);
  expect((await db.query('select settlement,charged_credits from turns where id=$1', [turnId])).rows[0]).toEqual({ settlement: 'done', charged_credits: 0 });
  expect(await balance()).toBe(1000);
  // Two recovery passes and one more copy of the proof at once: nothing moves, no second refund, no new ledger row.
  const rows = await ledger();
  const settle = { p_actor_id: f.actor, p_turn_id: turnId, p_action: 'settle' };
  const again = await Promise.all([countingAdmin().admin.rpc('turn_recover', settle), countingAdmin().admin.rpc('turn_recover', settle),
    callRecord(f.actor, turnId, seq, { p_status: 'no_charge_402', p_provider_id: 'gen-429-race', p_payload_hash: receipt })]);
  expect(again.map(r => r.error)).toEqual([null, null, null]);
  expect(await balance()).toBe(1000);
  expect(await ledger()).toBe(rows);
  expect((await db.query('select settlement,charged_credits from turns where id=$1', [turnId])).rows[0]).toEqual({ settlement: 'done', charged_credits: 0 });
});

it('RUNTIME: BILL-ACTUAL: a 429 proof that arrives after the close made the call unknown (a race) still frees the freeze at the next settlement', async () => {
  const f = await setup();
  // The attempt timed out: the close keeps it unknown and its freeze held.
  const timeout = Object.assign(new Error('timed out'), { name: 'TimeoutError' });
  const out = await turn({ actor: f.actor, session: f.session, text: 'Hello', transport: async () => { throw timeout; } });
  expect(out.events.at(-1), JSON.stringify(out.events)).toMatchObject({ type: 'error', code: 'TURN_CALL_UNKNOWN' });
  const t = (await db.query('select id,settlement from turns where actor_id=$1', [f.actor])).rows[0];
  expect(t.settlement).toBe('pending');
  const balance = async () => (await db.query('select credits from profiles where id=$1', [f.actor])).rows[0].credits;
  expect(await balance()).toBeLessThan(1000);
  const [call] = await modelCalls(f.actor);
  expect(call).toMatchObject({ status: 'unknown', cost_pending: true });
  // The refusal's proof lands late (the write raced the close): it settles the call as free, and the settlement pass refunds.
  const late = await callRecord(f.actor, Number(t.id), call.seq, { p_status: 'no_charge_402', p_provider_id: 'gen-429-late',
    p_payload_hash: 'a'.repeat(64) });
  expect(late.error).toBeNull();
  expect((await modelCalls(f.actor))[0]).toMatchObject({ status: 'no_charge_402', cost_pending: false });
  expect((await countingAdmin().admin.rpc('turn_recover', { p_actor_id: f.actor, p_turn_id: Number(t.id), p_action: 'settle' })).data)
    .toMatchObject({ settlement: 'done', chargedCredits: 0 });
  expect(await balance()).toBe(1000);
});

// 0553 review (P1): only a turn that reserves per call (policy.holdUsd, or billing 'actual' since 0554: chat, mentor) may replace an
// attempt; a turn that reserved only its planned calls at the open (plan, report) would send the retry's cost unreserved, past the
// stop-loss.
it('RUNTIME: POSITIONING-FIX: a turn without a per-call reserve top-up never replaces an attempt, so nothing unreserved is sent again', async () => {
  const f = await setup();
  const admin = countingAdmin().admin;
  let posts = 0, answer: unknown;
  const transport: typeof fetch = async (...args) => {
    posts++;
    // The turn as a plan or report turn is when it is asked: no holdUsd and no per-call billing in its frozen policy (put back at
    // the close, so the turn closes under its own shape).
    const c = (await db.query(`update turns set policy = policy - 'holdUsd' - 'billing' where actor_id=$1 returning id`, [f.actor])).rows[0];
    const call = (await db.query('select seq from turn_calls where turn_id=$1 order by seq desc limit 1', [c.id])).rows[0];
    answer = (await admin.rpc('turn_call_supersede', { p_actor_id: f.actor, p_turn_id: Number(c.id), p_seq: call.seq })).data;
    return brokenAfter('gen-nohold', [frame('gen-nohold', { choices: [{ index: 0, delta: { role: 'assistant', content: '' }, finish_reason: null }] })])(...args);
  };
  const out = await turn({ actor: f.actor, session: f.session, text: 'Hello', transport, onClose: async (_args, send) => {
    await db.query(`update turns set policy = policy || '{"billing":"actual"}' where actor_id=$1`, [f.actor]);
    return send(); } });
  expect(answer).toEqual({ superseded: false, reason: 'no_hold' });
  expect(out.events.at(-1), JSON.stringify(out.events)).toMatchObject({ type: 'error', code: 'TURN_CALL_UNKNOWN' });
  expect(posts).toBe(1);
  expect((await modelCalls(f.actor)).map(c => [c.status, c.provider_id])).toEqual([['unknown', 'gen-nohold']]);
  expect(await replaced(f.actor)).toEqual([false]);
});

// 0553: the database is the one that allows a replacement. Two writers replacing the same attempt at once mark it once; at most
// two attempts of a turn are ever replaced, whoever asks; a replaced attempt never blocks the retry's own begin.
it('RUNTIME: POSITIONING-FIX: replacing attempts is serialized on the turn and capped at two per turn', async () => {
  const f = await setup();
  const admin = countingAdmin().admin;
  const open = async () => (await db.query(`select c.turn_id,c.seq from turn_calls c join turns t on t.id=c.turn_id and t.actor_id=c.actor_id
    where t.actor_id=$1 order by c.seq desc limit 1`, [f.actor])).rows[0];
  const supersede = (c: { turn_id: string; seq: number }) =>
    admin.rpc('turn_call_supersede', { p_actor_id: f.actor, p_turn_id: Number(c.turn_id), p_seq: c.seq });
  const answers: unknown[] = [];
  let posts = 0;
  const transport: typeof fetch = async (...args) => {
    const c = await open(), n = ++posts;
    if (n < 3) {
      // Two at once on the attempt in flight: one marks it, the other sees it marked (the turn row serializes them).
      const both = await Promise.all([supersede(c), supersede(c)]);
      answers.push(both.map(r => r.data));
      return brokenAfter('gen-race-' + n, [frame('gen-race-' + n, { choices: [{ index: 0, delta: { role: 'assistant', content: '' }, finish_reason: null }] })])(...args);
    }
    answers.push((await supersede(c)).data);
    return sse('gen-race-3', ['Done']);
  };
  const out = await turn({ actor: f.actor, session: f.session, text: 'Hello', transport });
  expect(out.events.at(-1), JSON.stringify(out.events)).toMatchObject({ type: 'result' });
  expect(posts).toBe(3);
  for (const pair of answers.slice(0, 2) as Array<Array<{ superseded: boolean; replay: boolean }>>) {
    expect(pair.map(a => a.superseded)).toEqual([true, true]);
    expect(pair.map(a => a.replay).sort()).toEqual([false, true]);
  }
  // The third attempt (in flight, not broken) cannot be replaced: two already were.
  expect(answers[2]).toEqual({ superseded: false, reason: 'limit' });
  expect(await replaced(f.actor)).toEqual([true, true, false]);
  expect((await modelCalls(f.actor)).at(-1)).toMatchObject({ status: 'ok', provider_id: 'gen-race-3' });
});

it('RUNTIME: CORE-PATH-V2 V2-4a: the client gets text before the provider response ends', async () => {
  const f = await setup();
  let shown!: () => void;
  const textShown = new Promise<void>(resolve => { shown = resolve; });
  const encoder = new TextEncoder();
  const transport: typeof fetch = async () => new Response(new ReadableStream({ async start(controller) {
    controller.enqueue(encoder.encode(textFrame('gen-live', 'First words')));
    // The provider sends nothing more until the client has seen the first words.
    await textShown;
    controller.enqueue(encoder.encode(textFrame('gen-live', ', then the rest') + endFrames('gen-live')));
    controller.close();
  } }), { headers: { 'content-type': 'text/event-stream', 'x-generation-id': 'gen-live' } });
  const out = await turn({ actor: f.actor, session: f.session, text: 'Hello', transport,
    onEvent: e => { if (e.type === 'text') shown(); } });
  expect(out.events.map(e => e.type)).toEqual(['opened', 'text', 'text', 'result']);
  expect(out.events.at(-1)).toMatchObject({ body: 'First words, then the rest' });
});

it('RUNTIME: CORE-PATH-V2 V2-4a: an account without a positioning gets the fallback rule; a refusal is never shown, saved or charged', async () => {
  const f = await setup();
  const bodies: string[] = [];
  const transport: typeof fetch = async (_url, init) => { bodies.push(String(init?.body));
    return sse('gen-refuse', [POSITIONING_MARKER.slice(0, 9), POSITIONING_MARKER.slice(9)]); };
  const out = await turn({ actor: f.actor, session: f.session, text: 'Plan my posts for next week', transport });
  expect(out.events.map(e => e.type)).toEqual(['opened', 'error']);
  expect(out.events.at(-1)).toMatchObject({ code: 'POSITIONING_REQUIRED' });
  expect(JSON.stringify(JSON.parse(bodies[0]!).messages[0])).toContain(POSITIONING_MARKER);
  expect((await db.query('select credits from profiles where id=$1', [f.actor])).rows[0].credits).toBe(1000);
  expect((await db.query('select count(*)::int n from session_messages where session_id=$1', [f.session])).rows[0].n).toBe(0);
  expect((await db.query("select failure_code,charged_credits from turns where actor_id=$1", [f.actor])).rows)
    .toEqual([{ failure_code: 'positioning_required', charged_credits: 0 }]);
});

it('RUNTIME: TURN-STEPS: a chosen social-media Skill is refused for an account without a positioning, before any model call, with nothing charged', async () => {
  const f = await setup(), moduleId = randomUUID(), skillId = randomUUID(), revisionId = randomUUID();
  const entry = (social: boolean) => ({ name: 'Storyboard', description: 'The method', moduleId, skillId, revisionId, packageId: skillId,
    packageHash: 'b'.repeat(64), resultBytes: 10, ...(social ? { social: true as const } : {}) });
  const send = async (social: boolean) => {
    const events: TurnEvent[] = [], bodies: string[] = [], { admin } = countingAdmin();
    const transport: typeof fetch = async (_url, init) => { bodies.push(String(init?.body)); return sse('gen-chosen-' + bodies.length, ['Plain answer']); };
    await withCatalogRequest(() => runChatTurn({ admin, clients: turnClients(admin), slots, transport, gate: { classify: allowGate },
      newWork: { message: admit, calls: admit },
      tools: { skills: async () => ({ catalog: [entry(social)], prepared: new Map([['Storyboard', 'method text']]) }) } },
    { actorId: f.actor, sessionId: f.session, requestId: randomUUID(), text: 'Write a storyboard', chosen: { moduleId } }, e => { events.push(e); }));
    return { events, bodies };
  };
  // The Skill the user chose cannot be loaded for this account (the catalog hides it): the turn ends at once, it does not answer without it.
  const refused = await send(true);
  expect(refused.events.at(-1)).toMatchObject({ type: 'error', code: 'POSITIONING_REQUIRED' });
  expect(refused.bodies).toEqual([]);
  expect(refused.events.some(event => event.type === 'step' || event.type === 'text')).toBe(false);
  expect((await db.query('select credits from profiles where id=$1', [f.actor])).rows[0].credits).toBe(1000);
  expect((await db.query('select failure_code,charged_credits from turns where actor_id=$1', [f.actor])).rows)
    .toEqual([{ failure_code: 'positioning_required', charged_credits: 0 }]);
  // The same choice of a Skill that is not social-media is told to the model and goes on.
  const allowed = await send(false);
  expect(allowed.events.at(-1)).toMatchObject({ type: 'result' });
  expect(allowed.bodies[0]).toContain('call load_skill with that name first');
});

it('RUNTIME: CORE-PATH-V2 V2-4a: a message over the input budget is refused before anything opens or is sent', async () => {
  const f = await setup();
  const transport = vi.fn<typeof fetch>();
  const out = await turn({ actor: f.actor, session: f.session, text: 'x'.repeat(95_000), transport });
  expect(out.events).toEqual([{ type: 'error', code: 'TURN_INPUT_TOO_LARGE' }]);
  expect(transport).not.toHaveBeenCalled();
  expect((await db.query('select count(*)::int n from turns where actor_id=$1', [f.actor])).rows[0].n).toBe(0);
});

it('RUNTIME: CORE-PATH-V2 V2-4a: a billed response truncated before any text is fully refunded and its cost kept', async () => {
  const f = await setup();
  const transport: typeof fetch = async () => new Response(
    frame('gen-trunc', { choices: [{ index: 0, delta: { role: 'assistant', content: '' }, finish_reason: null }] })
    + frame('gen-trunc', { choices: [{ index: 0, delta: {}, finish_reason: 'length' }] })
    + frame('gen-trunc', { choices: [], usage: { prompt_tokens: 1000, completion_tokens: 8192, total_tokens: 9192, cost: 0.13 } })
    + 'data: [DONE]\n\n', { headers: { 'content-type': 'text/event-stream', 'x-generation-id': 'gen-trunc' } });
  const out = await turn({ actor: f.actor, session: f.session, text: 'Hello', transport });
  expect(out.events.at(-1)).toMatchObject({ type: 'error' });
  expect((await db.query("select c.status,c.provider_id from turn_calls c join turns t on t.id=c.turn_id and t.actor_id=c.actor_id where t.actor_id=$1 and c.call_kind='model'", [f.actor])).rows)
    .toEqual([{ status: 'ok', provider_id: 'gen-trunc' }]);
  expect((await db.query('select close_kind,charged_credits from turns where actor_id=$1', [f.actor])).rows)
    .toEqual([{ close_kind: 'failed', charged_credits: 0 }]);
  expect((await db.query('select credits from profiles where id=$1', [f.actor])).rows[0].credits).toBe(1000);
  expect((await db.query('select count(*)::int n from session_messages where session_id=$1', [f.session])).rows[0].n).toBe(0);
});

it('RUNTIME: CORE-PATH-V2 V2-4a: a conversation deleted after the turn opened closes its call as unsent, never as unknown', async () => {
  const f = await setup();
  const transport = vi.fn<typeof fetch>();
  // The positioning check runs between turn_open and the model call's begin: the conversation is deleted there.
  const gate: PositioningClassifier = async () => {
    await db.query('update runtime_sessions set content_deleted_at=now() where id=$1', [f.session]);
    return 'allow';
  };
  const out = await turn({ actor: f.actor, session: f.session, text: 'Hello', transport, gate });
  expect(out.events.at(-1)).toMatchObject({ type: 'error', code: 'TURN_TOMBSTONED' });
  expect(transport).not.toHaveBeenCalled();
  expect((await db.query("select c.status,c.cost_pending from turn_calls c join turns t on t.id=c.turn_id and t.actor_id=c.actor_id where t.actor_id=$1 and c.call_kind='model'", [f.actor])).rows)
    .toEqual([{ status: 'not_sent', cost_pending: false }]);
  expect((await db.query('select close_kind,settlement from turns where actor_id=$1', [f.actor])).rows)
    .toEqual([{ close_kind: 'erased', settlement: 'done' }]);
  expect((await db.query('select credits from profiles where id=$1', [f.actor])).rows[0].credits).toBe(1000);
});

it('RUNTIME: BILL-ACTUAL PR-4: a model whose route the workspace may not use is refused before anything is sent', async () => {
  const f = await setup();
  // The workspace's providers changed after the model was enabled (e.g. only OpenAI): the quote refuses it, no call, no charge.
  await db.query("update system_settings set value=$2 where key=$1", ['runtime_payg_providers',
    JSON.stringify({ version: 1, allowedProviders: ['openai'] })]);
  clearCatalogCache();
  const transport = vi.fn<typeof fetch>();
  const out = await turn({ actor: f.actor, session: f.session, text: 'Hello', transport });
  expect(out.events).toEqual([{ type: 'error', code: 'TURN_MODEL_NOT_ADMITTED' }]);
  expect(transport).not.toHaveBeenCalled();
});

it('RUNTIME: CORE-PATH-V2 3.3.2 item 10: the model call takes its in-flight limit from runtime_payg.modelConcurrency, 150 without one', async () => {
  // A counter that reports `first` live calls on its first take and one after: a call within the limit takes once; a call over it
  // gives the slot back, waits 100 ms and takes again.
  const takesWith = async (first: number, configured?: number) => {
    const f = await setup();
    if (configured !== undefined) await db.query("update system_settings set value=jsonb_set(value,'{modelConcurrency}',$2) where key=$1",
      [RUNTIME_PAYG_SETTING, JSON.stringify({ [MODEL]: configured })]);
    clearCatalogCache();
    let takes = 0;
    const counter: CounterStore = { take: async () => takes++ === 0 ? first : 1, drop: async () => undefined };
    const out = await turn({ actor: f.actor, session: f.session, text: 'Hello', slots: counter,
      transport: async () => sse('gen-limit-' + randomUUID(), ['Synthetic answer']) });
    expect(out.events.at(-1), JSON.stringify(out.events)).toMatchObject({ type: 'result' });
    return takes;
  };
  // No value: 150 in flight is within the limit (the old fixed 20 would have waited), 151 is over it.
  expect(await takesWith(150)).toBe(1);
  expect(await takesWith(151)).toBe(2);
  // The configured value of the model.
  expect(await takesWith(2, 2)).toBe(1);
  expect(await takesWith(3, 2)).toBe(2);
  // A value that is not a usable limit falls back to 150; the turn is still admitted.
  expect(await takesWith(150, 0)).toBe(1);
  expect(await takesWith(151, 0)).toBe(2);
});

it('RUNTIME: BILL-ACTUAL: a turn starts when the balance covers its first call, freezes nothing at the open and is charged its usage', async () => {
  // Owner 12-08: "不设固定开始门槛，每次按'读入这段对话的成本＋最少一两句输出'实时判断". The open checks only the least the first call
  // needs (its input estimate and a sentence or two of output); the call freezes what its own request needs.
  const f = await setup(50);
  const transport: typeof fetch = async () => sse('gen-low', ['Short answer']);
  const out = await turn({ actor: f.actor, session: f.session, text: 'Hello', transport });
  expect(out.events.map(e => e.type), JSON.stringify(out.events)).toEqual(['opened', 'text', 'result']);
  expect(out.events[0]).toMatchObject({ reservedCredits: 0 });
  const policy = (await db.query('select policy from turns where actor_id=$1', [f.actor])).rows[0].policy;
  expect(policy).toMatchObject({ billing: 'actual', overdraftCredits: 10 });
  expect(policy).not.toHaveProperty('gCredits');
  expect(policy).not.toHaveProperty('holdCredits');
  expect(policy.minCredits).toBeGreaterThanOrEqual(1);
  expect(policy.minCredits).toBeLessThan(50);
  const result = out.events.at(-1) as Extract<TurnEvent, { type: 'result' }>;
  expect(result.settlement).toBe('done');
  expect((await db.query('select credits from profiles where id=$1', [f.actor])).rows[0].credits).toBe(50 - result.chargedCredits!);
  // The model call was sent with the output limit the database granted for its request (here the use's whole limit).
  expect((await db.query("select c.granted_output from turn_calls c join turns t on t.id=c.turn_id and t.actor_id=c.actor_id where t.actor_id=$1 and c.call_kind='model'", [f.actor])).rows)
    .toEqual([{ granted_output: expect.any(Number) }]);
  // Below the least first call nothing opens and nothing is charged; no start-threshold setting is read any more.
  const poor = await setup();
  await db.query('update profiles set credits=$2 where id=$1', [poor.actor, policy.minCredits - 1]);
  const sent = vi.fn(transport);
  expect((await turn({ actor: poor.actor, session: poor.session, text: 'Hello', transport: sent })).events)
    .toEqual([{ type: 'error', code: 'TURN_INSUFFICIENT_CREDITS' }]);
  expect(sent).not.toHaveBeenCalled();
  expect((await db.query('select credits from profiles where id=$1', [poor.actor])).rows[0].credits).toBe(policy.minCredits - 1);
  const unset = await setup();
  await db.query("delete from system_settings where key='billing_payg_start_thresholds'");
  clearCatalogCache();
  expect((await turn({ actor: unset.actor, session: unset.session, text: 'Hello', transport })).events.at(-1)).toMatchObject({ type: 'result' });
});

/** BILL-ACTUAL: list prices at a real model's scale ($3 in, $15 out per million tokens; the fixtures' are far below), so that the
 * credits of overdraft (10 unless the admin saved another value) buy fewer output tokens than the model's limit and the balance, not
 * the limit, ends a reply. */
async function realScalePrices(modelId: string) {
  await db.query(`update ai_models set config = jsonb_set(jsonb_set(jsonb_set(config, '{pricing,endpoints,0,base,prompt}', '"3"'),
    '{pricing,endpoints,0,base,completion}', '"15"'), '{pricing,endpoints,0,base,input_cache_write}', '"3.75"') where id = $1`, [modelId]);
  clearCatalogCache();
}

it('RUNTIME: BILL-ACTUAL: the overdraft is the admin setting a turn opens with: 10 unless saved, 0 stops at the balance', async () => {
  // Owner 12-09: "最多允许用户透支 10 积分"; "这个机制不要写进硬编码……直接把它加在我的管理后台，让我们随时调整". A turn freezes the
  // value it opened with (policy.overdraftCredits); the database sizes each call's output limit T on it.
  const opened = async (saved: number | undefined) => {
    if (saved === undefined) await db.query("delete from system_settings where key='billing_overdraft_credits'");
    else await db.query(`insert into system_settings(key,value) values('billing_overdraft_credits',$1)
      on conflict(key) do update set value=excluded.value`, [JSON.stringify(saved)]);
    clearCatalogCache();
    const f = await setup(30);
    await realScalePrices(f.modelId);
    const out = await turn({ actor: f.actor, session: f.session, text: 'Hello',
      transport: async () => sse('gen-overdraft-' + randomUUID(), ['Short answer']) });
    expect(out.events.at(-1), JSON.stringify(out.events)).toMatchObject({ type: 'result' });
    const turnId = (out.events[0] as Extract<TurnEvent, { type: 'opened' }>).turnId;
    const policy = (await db.query('select policy from turns where id=$1', [turnId])).rows[0].policy;
    const granted = (await db.query("select granted_output from turn_calls where turn_id=$1 and call_kind='model'", [turnId])).rows[0].granted_output;
    return { overdraft: policy.overdraftCredits, granted: granted as number };
  };
  try {
    const unset = await opened(undefined), ten = await opened(10), none = await opened(0), more = await opened(20);
    // The top of the admin range opens too (turn_open accepted at most 20 before 0560).
    expect((await opened(100)).overdraft).toBe(100);
    expect(unset.overdraft).toBe(10);
    expect(ten).toEqual(unset);
    expect(none.overdraft).toBe(0);
    expect(more.overdraft).toBe(20);
    // The same 30 credits: no overdraft grants less output than 10, and 20 more than 10, all below the model's 8192.
    expect(none.granted).toBeLessThan(ten.granted);
    expect(ten.granted).toBeLessThan(more.granted);
    expect(more.granted).toBeLessThan(8192);
  } finally {
    await db.query("delete from system_settings where key='billing_overdraft_credits'");
    clearCatalogCache();
  }
});

it('RUNTIME: BILL-ACTUAL: a reply stops where the balance ends, keeps and charges what was shown, and goes on after a top-up', async () => {
  // Owner 12-08: "如果对话进行到一半，用户的余额用完了，已经生成的内容就直接展示出来……等用户充值完成后，支持该对话重新继续".
  // 30 credits and the 10 of overdraft (the default, Owner 12-09) pay for about 4000 output tokens at $15 per million: the request
  // is sent with that limit, below the model's 8192, and the provider stops there (finish_reason 'length').
  const f = await setup(30), bodies: string[] = [];
  await realScalePrices(f.modelId);
  const cut: typeof fetch = async (_url, init) => { bodies.push(String(init?.body)); return new Response(textFrame('gen-cut', 'The first half')
    + frame('gen-cut', { choices: [{ index: 0, delta: {}, finish_reason: 'length' }] })
    + frame('gen-cut', { choices: [], usage: { prompt_tokens: 1, completion_tokens: 0, total_tokens: 1, cost: 0.0000001 } })
    + 'data: [DONE]\n\n', { headers: { 'content-type': 'text/event-stream', 'x-generation-id': 'gen-cut' } }); };
  const first = await turn({ actor: f.actor, session: f.session, text: 'Hello', transport: cut });
  const cutTurn = (first.events[0] as Extract<TurnEvent, { type: 'opened' }>).turnId;
  const granted = (await db.query("select granted_output from turn_calls where turn_id=$1 and call_kind='model'", [cutTurn])).rows[0].granted_output;
  expect(first.events.at(-1), JSON.stringify({ granted, sent: JSON.parse(bodies[0]!).max_tokens, events: first.events }))
    .toEqual({ type: 'error', code: 'TURN_BALANCE_CUT', turnId: cutTurn });
  expect(granted).toBeLessThan(8192);
  expect((await db.query('select policy from turns where id=$1', [cutTurn])).rows[0].policy.overdraftCredits).toBe(10);
  expect(JSON.parse(bodies[0]!).max_tokens ?? JSON.parse(bodies[0]!).max_completion_tokens).toBe(granted);
  expect((await db.query('select close_kind,failure_code,charged_credits from turns where id=$1', [cutTurn])).rows)
    .toEqual([{ close_kind: 'completed', failure_code: 'turn_balance_cut', charged_credits: 1 }]);
  expect((await db.query('select credits from profiles where id=$1', [f.actor])).rows[0].credits).toBe(29);
  expect((await db.query('select role,content from session_messages where session_id=$1 order by seq', [f.session])).rows)
    .toEqual([{ role: 'user', content: 'Hello' }, { role: 'assistant', content: 'The first half' }]);
  // A continuation is only itself: with a work item (or a Skill, documents, images) it is refused before anything opens.
  const unsent = vi.fn<typeof fetch>();
  expect((await turn({ actor: f.actor, session: f.session, text: '继续', continueOf: cutTurn, workItem: true, transport: unsent })).events)
    .toEqual([{ type: 'error', code: 'TURN_CONTINUE_DENIED' }]);
  // After a top-up: the model goes on from the cut reply under a fixed instruction; only its reply is saved; the cut part is not
  // charged again. A new reply starts without a blank: it is saved with the one between the two words the cut split (#2116 round 12
  // saved "no" + "big mess" as "nobig mess").
  await db.query('update profiles set credits=credits+100 where id=$1', [f.actor]);
  const rest = await turn({ actor: f.actor, session: f.session, text: '继续', continueOf: cutTurn, transport: async (_url, init) => {
    bodies.push(String(init?.body)); return sse('gen-rest', ['and the rest.']); } });
  const result = rest.events.at(-1) as Extract<TurnEvent, { type: 'result' }>;
  expect(result, JSON.stringify(rest.events)).toMatchObject({ type: 'result' });
  const sent = JSON.parse(bodies[1]!).messages as Array<{ role: string; content: unknown }>;
  expect(JSON.stringify(sent)).toContain('The first half');
  expect(JSON.stringify(sent.at(-1))).toContain('Continue it exactly from where it stopped');
  expect(JSON.stringify(sent.at(-1))).not.toContain('继续');
  expect((await db.query('select role,content from session_messages where session_id=$1 order by seq', [f.session])).rows)
    .toEqual([{ role: 'user', content: 'Hello' }, { role: 'assistant', content: 'The first half' }, { role: 'assistant', content: ' and the rest.' }]);
  expect((await db.query('select credits from profiles where id=$1', [f.actor])).rows[0].credits).toBe(129 - result.chargedCredits!);
  // A reload marks the cut reply; once a later reply was delivered it cannot be continued again.
  await db.query("update runtime_sessions set scope='{\"kind\":\"free_chat\"}' where id=$1", [f.session]);
  const view = (await db.query('select turn_session_view($1,$2,0) v', [f.actor, f.session])).rows[0].v;
  expect(view.messages.map((m: { balanceCut: unknown }) => m.balanceCut)).toEqual([null, true, false]);
  expect((await turn({ actor: f.actor, session: f.session, text: '继续', continueOf: cutTurn, transport: unsent })).events.at(-1))
    .toMatchObject({ type: 'error', code: 'TURN_CONTINUE_DENIED' });
  expect(unsent).not.toHaveBeenCalled();
});

it('RUNTIME: BILL-ACTUAL: a cut reply longer than the history room is continued from its ending, not without it', async () => {
  // The model must see where the reply stopped: a cut reply over the room is sent cut to its verbatim ending, after the question.
  const f = await setup(30), bodies: string[] = [];
  await realScalePrices(f.modelId);
  const long = 'start of the long reply ' + 'x'.repeat(20000) + ' WHERE IT STOPPED';
  const cut: typeof fetch = async (_url, init) => { bodies.push(String(init?.body)); return new Response(textFrame('gen-cut', long)
    + frame('gen-cut', { choices: [{ index: 0, delta: {}, finish_reason: 'length' }] })
    + frame('gen-cut', { choices: [], usage: { prompt_tokens: 1, completion_tokens: 0, total_tokens: 1, cost: 0.0000001 } })
    + 'data: [DONE]\n\n', { headers: { 'content-type': 'text/event-stream', 'x-generation-id': 'gen-cut' } }); };
  const first = await turn({ actor: f.actor, session: f.session, text: 'Write the long plan', transport: cut });
  const cutTurn = (first.events[0] as Extract<TurnEvent, { type: 'opened' }>).turnId;
  expect(first.events.at(-1), JSON.stringify(first.events)).toEqual({ type: 'error', code: 'TURN_BALANCE_CUT', turnId: cutTurn });
  // The input ceiling leaves about 6 kB of history: less than the cut reply.
  const instructions = Buffer.byteLength(JSON.stringify(JSON.parse(bodies[0]!).messages[0]));
  const prior = (await db.query("select value from system_settings where key='runtime_purpose_budgets'")).rows[0]?.value;
  try {
    await db.query(`insert into system_settings(key,value) values('runtime_purpose_budgets',$1)
      on conflict(key) do update set value=excluded.value`, [JSON.stringify({ version: 2,
      interactive: { inputBytes: instructions + 8192 + 6000, historyItems: 100 }, organize: { inputBytes: 112000, historyItems: 100 },
      report: { inputBytes: 196608, historyItems: 100 } })]);
    clearCatalogCache();
    await db.query('update profiles set credits=credits+100 where id=$1', [f.actor]);
    const rest = await turn({ actor: f.actor, session: f.session, text: '继续', continueOf: cutTurn, transport: async (_url, init) => {
      bodies.push(String(init?.body)); return sse('gen-rest', [' and the rest.']); } });
    expect(rest.events.at(-1), JSON.stringify(rest.events)).toMatchObject({ type: 'result', body: ' and the rest.' });
    const sent = JSON.parse(bodies[1]!).messages as Array<{ role: string; content: unknown }>;
    const reply = JSON.stringify(sent.at(-2));
    expect(sent.at(-2)?.role).toBe('assistant');
    expect(reply).toContain('WHERE IT STOPPED');
    expect(reply).toContain(CONTINUED_REPLY_MARK);
    expect(reply).not.toContain('start of the long reply');
    expect(JSON.stringify(sent)).toContain('Write the long plan');
    expect(JSON.stringify(sent.at(-1))).toContain('Continue it exactly from where it stopped');
  } finally {
    if (prior === undefined) await db.query("delete from system_settings where key='runtime_purpose_budgets'");
    else await db.query("update system_settings set value=$1 where key='runtime_purpose_budgets'", [prior]);
    clearCatalogCache();
  }
});

it('RUNTIME: CORE-PATH-V2 V2-4a: the one-switch pause and the call limits refuse before anything is frozen or sent', async () => {
  const transport = vi.fn<typeof fetch>();
  // Paused by the administrator (stopNewCalls) or over the message limit: refused before the turn opens.
  const paused = await setup();
  const out = await turn({ actor: paused.actor, session: paused.session, text: 'Hello', transport,
    newWork: { message: async () => ({ ok: false, reason: 'paused', retryAfter: 60 }), calls: admit } });
  expect(out.events).toEqual([{ type: 'error', code: 'TURN_NEW_CALLS_PAUSED' }]);
  expect((await db.query('select count(*)::int n from turns where actor_id=$1', [paused.actor])).rows[0].n).toBe(0);
  // Over the daily call limit at the model call: no call row, nothing sent, the turn closes with a full refund.
  const limited = await setup();
  const out2 = await turn({ actor: limited.actor, session: limited.session, text: 'Hello', transport,
    newWork: { message: admit, calls: async () => ({ ok: false, reason: 'call_limited', retryAfter: 3600, window: 'day' }) } });
  expect(out2.events.at(-1)).toMatchObject({ type: 'error', code: 'TURN_RATE_LIMITED' });
  expect(transport).not.toHaveBeenCalled();
  expect((await db.query("select count(*)::int n from turn_calls c join turns t on t.id=c.turn_id and t.actor_id=c.actor_id where t.actor_id=$1 and c.call_kind='model'", [limited.actor])).rows[0].n).toBe(0);
  expect((await db.query('select close_kind,charged_credits from turns where actor_id=$1', [limited.actor])).rows)
    .toEqual([{ close_kind: 'failed', charged_credits: 0 }]);
  expect((await db.query('select credits from profiles where id=$1', [limited.actor])).rows[0].credits).toBe(1000);
});

// A work item as opc_handoff leaves it: a published Skill, the positioning version it came from, its account and item, and its
// conversation with the brief frozen by runtime_material. The item is an article.
async function workItem(actor: string, contentType = 'article') {
  const skillId = randomUUID(), moduleId = randomUUID(), revisionId = randomUUID(), source = randomUUID(), round = randomUUID(), version = randomUUID();
  const account = randomUUID(), item = randomUUID(), key = randomUUID(), plan = randomUUID(), business = randomUUID(), session = randomUUID();
  const hash = 'b'.repeat(64), entry = 'a'.repeat(64);
  await db.query('begin'); // one now(): a published skill must match its revision's time
  await db.query("insert into skills(id,skill_key,content_kind) values($1,$2,'directory')", [skillId, 'work-' + skillId]);
  await db.query("insert into modules(id,title,skill_id,active) values($1,'Work method',$2,true)", [moduleId, skillId]);
  await db.query("insert into skill_revisions(id,skill_id,version,content,content_hash,published_by) values($1,$2,1,'method',$3,$4)", [revisionId, skillId, entry, actor]);
  await db.query(`insert into skill_packages(revision_id,skill_id,request_id,manifest,package_hash,entry_hash,expected_version,actor_id)
    values($1,$2,$3,$4,$5,$6,0,$7)`, [revisionId, skillId, randomUUID(), JSON.stringify({ packageHash: hash }), hash, entry, actor]);
  await db.query(`update skills set status='published',published_version=1,published_content='method',published_content_hash=$2,published_at=now(),
    published_by=$3 where id=$1`, [skillId, entry, actor]);
  await db.query('commit');
  await db.query(`insert into artifact_projects(id,actor_id,module_id,skill_id,account,work_title,current_version) values
    ($1,$4,$5,$6,$7,'source',1),($2,$4,$5,$6,$8,'account',0),($3,$4,$5,$6,$9,'item',0)`,
  [source, account, item, actor, moduleId, skillId, 'source-' + source, 'account-' + account, 'item-' + item]);
  await db.query('update artifact_projects set source_project_id=$2 where id=$1', [item, account]);
  await db.query(`insert into artifact_rounds(id,project_id,revision_id,package_hash,workflow,workflow_hash,template_hash,state,steps)
    values($1,$2,$3,$4,'{}',repeat('c',64),repeat('d',64),'published','{}')`, [round, source, revisionId, hash]);
  await db.query(`insert into artifact_versions(id,project_id,round_id,version,report,report_hash,evidence_ids)
    values($1,$2,$3,1,'{}',repeat('e',64),'[]')`, [version, source, round]);
  const draft = (await db.query('select bill2_create_draft($1) v', [actor])).rows[0].v as string;
  const registration = 'work-' + randomUUID(), start = randomUUID();
  await db.query("insert into runtime_sessions(id,actor_id,scope,start_request_id,start_payload) values($1,$2,$3,$4,'{}')",
    [start, actor, JSON.stringify({ kind: 'positioning_draft', draftId: draft }), randomUUID()]);
  await db.query("insert into artifact_workflows(id,module_id,skill_id,revision_id,workflow,label) values($1,$2,$3,$4,'{}','Work')", [registration, moduleId, skillId, revisionId]);
  await db.query("insert into opc_drafts values($1,$2,$3,$4,$5,$6,$7,'manual')", [draft, actor, source, round, start, randomUUID(), registration]);
  await db.query("insert into opc_businesses(id,actor_id,name,current_source_version_id) values($1,$2,'business',$3)", [business, actor, version]);
  await db.query('insert into opc_draft_businesses values($1,$2)', [draft, business]);
  await db.query("insert into opc_accounts(project_id,actor_id,platform,account_key,source_version_id,business_id) values($1,$2,'fixture',$3,$4,$5)",
    [account, actor, 'work-' + account, version, business]);
  await db.query('insert into opc_plans(id,draft_id,version,source_version_id,request_id,request,body) values($1,$2,1,$3,$4,$5,$6)',
    [plan, draft, version, randomUUID(), JSON.stringify({ sourceVersionId: version }), JSON.stringify([{ id: key, contentType }])]);
  await db.query("insert into opc_items(work_item_id,plan_id,item_key,account_project_id,source_version_id,brief,day) values($1,$2,$3,$4,$5,'brief',current_date)",
    [item, plan, key, account, version]);
  await db.query("insert into runtime_sessions(id,actor_id,scope,start_request_id,start_payload) values($1,$2,$3,$4,'{}')",
    [session, actor, JSON.stringify({ kind: 'work_item', projectId: account, workItemId: item }), randomUUID()]);
  await db.query("insert into runtime_scope_material(session_id,revision,request_id,request,content,content_hash) values($1,1,$2,'{}',$3,repeat('f',64))",
    [session, randomUUID(), JSON.stringify({ brief: 'WORK_BRIEF', material: 'WORK_MATERIAL', work: {} })]);
  return { session, business, item, skill: { moduleId, skillId, revisionId } };
}

it('RUNTIME: CORE-PATH-V2 V2-10b: a work turn reads its checks, brief and bound Skill before opening, and its result saves by the turn', async () => {
  const f = await setup(), w = await workItem(f.actor);
  const entry = { name: 'Work method', description: 'The method', ...w.skill, packageId: w.skill.skillId, packageHash: 'b'.repeat(64), resultBytes: 10 };
  const pins: unknown[] = [], bodies: string[] = [];
  const transport: typeof fetch = async (_url, init) => { bodies.push(String(init?.body)); return sse('gen-work-' + bodies.length, ['Saved ', 'body']); };
  const { admin, calls } = countingAdmin();
  const send = async (text: string, requestId = randomUUID()) => {
    const events: TurnEvent[] = [];
    await withCatalogRequest(() => runChatTurn({ admin, clients: turnClients(admin), slots, transport, gate: { classify: allowGate },
      newWork: { message: admit, calls: admit },
      tools: { skills: async (_actor, pin) => { pins.push(pin); return { catalog: [entry], prepared: new Map([[entry.name, 'method text']]) }; } } },
    { actorId: f.actor, sessionId: w.session, requestId, text, workItem: true, chosen: { moduleId: w.skill.moduleId } }, e => { events.push(e); }));
    return events;
  };
  // Refused before anything opens: a script request on an article.
  expect(await send('[OPC_SCRIPT_V1] draft')).toEqual([{ type: 'error', code: 'OPC_VIDEO_TYPE_REQUIRED' }]);
  expect((await db.query('select count(*)::int n from turns where actor_id=$1', [f.actor])).rows[0].n).toBe(0);
  // Allowed: the bound revision is asked for and frozen, the brief goes to the model as data and is not saved with the message.
  const requestId = randomUUID(), events = await send('Write it', requestId);
  expect(events.at(-1), JSON.stringify(events)).toMatchObject({ type: 'result' });
  expect(pins.at(-1)).toEqual(w.skill);
  expect(bodies[0]).toContain('WORK_BRIEF');
  const turnId = (events.at(-1) as Extract<TurnEvent, { type: 'result' }>).turnId;
  const row = (await db.query('select policy from turns where actor_id=$1 and id=$2', [f.actor, turnId])).rows[0];
  expect(row.policy.workSkill).toEqual(w.skill);
  expect((await db.query('select role,content from session_messages where session_id=$1 order by seq', [w.session])).rows)
    .toEqual([{ role: 'user', content: 'Write it' }, { role: 'assistant', content: 'Saved body' }]);
  // The same request replays: no second turn, no second call to the model.
  expect((await send('Write it', requestId)).at(-1)).toMatchObject({ type: 'error', code: 'TURN_REQUEST_REPLAYED' });
  expect(bodies).toHaveLength(1);
  expect(calls.filter(call => call === 'rpc/opc_work_check').length).toBeGreaterThanOrEqual(3);
  const saved = await admin.rpc('opc_work_result_turn', { p_actor_id: f.actor, p_turn_id: turnId });
  expect(saved.error).toBeNull();
  expect((await admin.rpc('opc_work_result_turn', { p_actor_id: f.actor, p_turn_id: turnId })).data).toEqual(saved.data);
  // Archived: refused before anything opens, nothing sent or frozen.
  await db.query('update opc_businesses set archived_at=now() where id=$1', [w.business]);
  const balance = (await db.query('select credits from profiles where id=$1', [f.actor])).rows[0].credits;
  expect(await send('Again')).toEqual([{ type: 'error', code: 'OPC_BUSINESS_ARCHIVED' }]);
  expect(bodies).toHaveLength(1);
  expect((await db.query('select credits from profiles where id=$1', [f.actor])).rows[0].credits).toBe(balance);
});

it('RUNTIME: CORE-PATH-V2 V2-10b C2: a package needs its claim and freezes its material; a derived Skill reads and freezes its saved source', async () => {
  const f = await setup(), w = await workItem(f.actor, 'video');
  const entry = { name: 'Work method', description: 'The method', ...w.skill, packageId: w.skill.skillId, packageHash: 'b'.repeat(64), resultBytes: 10 };
  const bodies: string[] = [];
  const transport: typeof fetch = async (_url, init) => { bodies.push(String(init?.body)); return sse('gen-c2-' + bodies.length, ['{"storyboard":"S"}']); };
  const { admin } = countingAdmin();
  const send = async (text: string, requestId: string, contentSource?: 'script') => {
    const events: TurnEvent[] = [];
    await withCatalogRequest(() => runChatTurn({ admin, clients: turnClients(admin), slots, transport, gate: { classify: allowGate },
      newWork: { message: admit, calls: admit },
      tools: { skills: async () => ({ catalog: [entry], prepared: new Map([[entry.name, 'method text']]), ...(contentSource ? { contentSource } : {}) }) } },
    { actorId: f.actor, sessionId: w.session, requestId, text, workItem: true, chosen: { moduleId: w.skill.moduleId } }, e => { events.push(e); }));
    return events;
  };
  const policyOf = async (requestId: string) => (await db.query('select policy from turns where actor_id=$1 and request_id=$2', [f.actor, requestId])).rows[0].policy;
  expect(await send('[OPC_VIDEO_PACKAGE_V1] storyboard', randomUUID())).toEqual([{ type: 'error', code: 'OPC_CONTENT_BINDING' }]);
  expect(bodies).toHaveLength(0);
  expect(await send('Derive', randomUUID(), 'script')).toEqual([{ type: 'error', code: 'RUNTIME_CONTENT_SOURCE_MISSING' }]);
  const script = randomUUID(), request = randomUUID();
  await db.query("insert into opc_content_versions(id,actor_id,work_item_id,kind,version,status,body,request_id) values($1,$2,$3,'script',1,'final','SAVED_SCRIPT',$4)",
    [script, f.actor, w.item, randomUUID()]);
  // A derived Skill: the database's version goes to the model, is frozen, and is not saved with the message.
  const derived = randomUUID();
  expect((await send('Derive', derived, 'script')).at(-1)).toMatchObject({ type: 'result' });
  expect(bodies.at(-1)).toContain('SAVED_SCRIPT');
  expect((await policyOf(derived)).workSource).toEqual({ contentId: script, kind: 'script' });
  expect(JSON.stringify((await db.query('select content from session_messages where session_id=$1', [w.session])).rows)).not.toContain('SAVED_SCRIPT');
  // The claim: its revision is what the package reads and freezes.
  const claimed = await admin.rpc('opc_video_material_prepare', { p_actor_id: f.actor, p_work_item_id: w.item, p_request_id: request, p_source_script_id: script,
    p_storyboard: true, p_editing: false, p_expected_storyboard_version: 0, p_expected_editing_version: 0 });
  expect(claimed.error).toBeNull();
  // A claim that has not opened holds nobody back: a turn reads the material and uses none of it up.
  expect((await send('Other', randomUUID())).at(-1)).toMatchObject({ type: 'result' });
  expect((await send('[OPC_VIDEO_PACKAGE_V1] storyboard', request)).at(-1)).toMatchObject({ type: 'result' });
  expect(bodies.at(-1)).toContain('已定稿口播稿：SAVED_SCRIPT');
  const frozen = (await policyOf(request)).workMaterial, revision = (claimed.data as { revision: number }).revision;
  expect(frozen.revision).toBe(revision);
  expect(frozen.hash).toBe((claimed.data as { hash: string }).hash);
});

it('RUNTIME: CONTENT-CONVERSATION-2: a video topic window is given its final script and storyboard on every turn and freezes them as a list', async () => {
  const f = await setup(), w = await workItem(f.actor, 'video');
  const entry = { name: 'Work method', description: 'The method', ...w.skill, packageId: w.skill.skillId, packageHash: 'b'.repeat(64), resultBytes: 10 };
  const bodies: string[] = [];
  const transport: typeof fetch = async (_url, init) => { bodies.push(String(init?.body)); return sse('gen-cc2-' + bodies.length, ['Reply']); };
  const { admin } = countingAdmin();
  const send = async (requestId: string, workItem = true, sessionId = w.session) => {
    const events: TurnEvent[] = [];
    await withCatalogRequest(() => runChatTurn({ admin, clients: turnClients(admin), slots, transport, gate: { classify: allowGate },
      newWork: { message: admit, calls: admit },
      tools: { skills: async () => ({ catalog: [entry], prepared: new Map([[entry.name, 'method text']]) }) } },
    { actorId: f.actor, sessionId, requestId, text: '出分镜', ...(workItem ? { workItem: true } : {}) }, e => { events.push(e); }));
    return events;
  };
  const policyOf = async (requestId: string) => (await db.query('select policy from turns where actor_id=$1 and request_id=$2', [f.actor, requestId])).rows[0].policy;
  // No saved script yet: the turn runs, with the topic-window rule and no source.
  const first = randomUUID();
  expect((await send(first)).at(-1)).toMatchObject({ type: 'result' });
  expect(bodies.at(-1)).toContain('Host rule (topic window)');
  expect((await policyOf(first)).workSources).toBeUndefined();
  const script = randomUUID(), story = randomUUID();
  await db.query("insert into opc_content_versions(id,actor_id,work_item_id,kind,version,status,body,request_id) values($1,$2,$3,'script',1,'final','CC2_SCRIPT',$4)",
    [script, f.actor, w.item, randomUUID()]);
  // The final script, then its storyboard: both go to the model as data, are frozen in order, and are not saved with the message.
  const second = randomUUID();
  expect((await send(second)).at(-1)).toMatchObject({ type: 'result' });
  expect(bodies.at(-1)).toContain('CC2_SCRIPT');
  expect((await policyOf(second)).workSources).toEqual([{ contentId: script, kind: 'script' }]);
  await db.query(`insert into opc_content_versions(id,actor_id,work_item_id,kind,version,status,body,source_content_id,request_id)
    values($1,$2,$3,'storyboard',1,'draft','CC2_STORY',$4,$5)`, [story, f.actor, w.item, script, randomUUID()]);
  const third = randomUUID();
  expect((await send(third)).at(-1)).toMatchObject({ type: 'result' });
  expect(bodies.at(-1)).toContain('CC2_STORY');
  expect((await policyOf(third)).workSources).toEqual([{ contentId: script, kind: 'script' }, { contentId: story, kind: 'storyboard' }]);
  expect(JSON.stringify((await db.query('select content from session_messages where session_id=$1', [w.session])).rows)).not.toMatch(/CC2_SCRIPT|CC2_STORY/);
  // The reply of that turn saves as editing advice reading the listed storyboard.
  const turnId = (await db.query('select id from turns where actor_id=$1 and request_id=$2', [f.actor, third])).rows[0].id;
  const saved = await admin.rpc('opc_content_from_turn', { p_actor_id: f.actor, p_work_item_id: w.item, p_request_id: randomUUID(),
    p_expected_version: 0, p_kind: 'editing', p_status: 'draft', p_turn_id: turnId });
  expect(saved.error).toBeNull();
  expect((await db.query('select source_content_id from opc_content_versions where id=$1', [(saved.data as { id: string }).id])).rows[0].source_content_id).toBe(story);
  // A free chat never gets the topic-window rule.
  const free = randomUUID();
  expect((await send(free, false, f.session)).at(-1)).toMatchObject({ type: 'result' });
  expect(bodies.at(-1)).not.toContain('Host rule (topic window)');
});

// PUBLISH-MONITOR B2: a free chat message with one screenshot. The image goes to the model with that message and is written nowhere.
const screenshot = () => {
  // A header-only JPEG with random filler after the scan header, so its bytes cannot match anything else in the database.
  const jpeg = syntheticJpeg(1170, 2048);
  return JPEG_DATA_URL_PREFIX + Buffer.concat([jpeg.subarray(0, -2), randomBytes(4096), Buffer.from([0xff, 0xd9])]).toString('base64');
};
/** Rows of any public or storage table whose text holds a 48-character piece of the image (base64, or the bytes as hex). */
async function imageTraces(url: string) {
  const payload = url.slice(JPEG_DATA_URL_PREFIX.length), bytes = Buffer.from(payload, 'base64');
  const pieces = [payload.slice(1000, 1048), payload.slice(-200, -152), bytes.subarray(800, 824).toString('hex')];
  const tables = (await db.query(`select quote_ident(table_schema)||'.'||quote_ident(table_name) t from information_schema.tables
    where table_schema in ('public','storage','auth') and table_type='BASE TABLE'`)).rows.map(r => r.t as string);
  const found: string[] = [];
  for (const table of tables)
    for (const piece of pieces)
      if ((await db.query(`select count(*)::int n from ${table} x where strpos(x::text, $1) > 0`, [piece])).rows[0].n) found.push(table);
  return found;
}
const logged = () => {
  const spies = (['debug', 'info', 'warn', 'error'] as const).map(level => vi.spyOn(logger, level));
  return { text: () => JSON.stringify(spies.flatMap(spy => spy.mock.calls)), restore: () => spies.forEach(spy => spy.mockRestore()) };
};

it('RUNTIME: PUBLISH-MONITOR B2: screenshots go to the model with their message, are charged as the turn, and are kept with it in Storage only', async () => {
  const f = await setup(1000, { image: true }), url = screenshot(), second = screenshot(), logs = logged();
  photoStore.uploads.length = 0; photoStore.removed.length = 0;
  const bodies: string[] = [];
  const transport: typeof fetch = async (_url, init) => { bodies.push(String(init?.body)); return sse('gen-image-1', ['看到了', '完播率 42%']); };
  const requestId = randomUUID();
  const sent = await turn({ actor: f.actor, session: f.session, text: '帮我看看这条作品的后台数据', transport, images: [url, second], requestId });
  expect(sent.events.map(e => e.type), JSON.stringify(sent.events)).toEqual(['opened', 'text', 'text', 'result']);
  // The model got the text (marked) and both images in one user message, with OpenRouter told not to charge for an image itself.
  const body = JSON.parse(bodies[0]!);
  const user = body.messages.at(-1);
  expect(user.role).toBe('user');
  expect(user.content).toEqual([{ type: 'text', text: '[截图×2] 帮我看看这条作品的后台数据' }, { type: 'image_url', image_url: { url } },
    { type: 'image_url', image_url: { url: second } }]);
  expect(body.provider.max_price.image).toBe(0);
  // Charged by usage as any turn: N = ceil(q x n x m) of the one receipt, once.
  const result = sent.events.at(-1) as Extract<TurnEvent, { type: 'result' }>;
  // The positioning check of this new account is the platform's (never charged); the user pays the model call.
  const receipt = (await db.query("select nominal_usd,multiplier from turn_calls c join turns t on t.id=c.turn_id where t.actor_id=$1 and c.call_kind='model'",
    [f.actor])).rows;
  expect(receipt).toHaveLength(1);
  expect(result.chargedCredits).toBe(Math.ceil(100 * Number(receipt[0].nominal_usd) * Number(receipt[0].multiplier)));
  expect((await db.query('select credits from profiles where id=$1', [f.actor])).rows[0].credits).toBe(1000 - result.chargedCredits!);
  // The conversation keeps the marked text, never the image.
  expect((await db.query("select content from session_messages where session_id=$1 and role='user'", [f.session])).rows)
    .toEqual([{ content: '[截图×2] 帮我看看这条作品的后台数据' }]);
  // The same request again opens nothing, sends nothing and charges nothing more.
  const again = await turn({ actor: f.actor, session: f.session, text: '帮我看看这条作品的后台数据', transport, images: [url, second], requestId });
  expect(again.events.at(-1)).toMatchObject({ type: 'error', code: 'TURN_REQUEST_REPLAYED' });
  expect(bodies).toHaveLength(1);
  expect((await db.query('select credits from profiles where id=$1', [f.actor])).rows[0].credits).toBe(1000 - result.chargedCredits!);
  // Owner 2026-11-13 (replacing 10-27 "截图不长期保留"): the photos are kept with this message in the chat photo bucket, by turn
  // and position, once (the replayed request uploads nothing more). No table holds any piece of them, and no log line does.
  const turnId = result.turnId, decoded = (data: string) => Buffer.from(data.slice(JPEG_DATA_URL_PREFIX.length), 'base64');
  expect(photoStore.uploads.map(upload => upload.path.replace(/\.[0-9a-f-]{36}\.jpg$/, '')).sort())
    .toEqual([`${f.actor}/${f.session}.${turnId}.0`, `${f.actor}/${f.session}.${turnId}.1`]);
  expect(photoStore.uploads.find(upload => upload.path.includes(`.${turnId}.0.`))!.bytes.equals(decoded(url))).toBe(true);
  expect(photoStore.removed).toEqual([]);
  expect(await imageTraces(url)).toEqual([]);
  expect(await imageTraces(second)).toEqual([]);
  expect(logs.text()).not.toContain(url.slice(JPEG_DATA_URL_PREFIX.length + 1000, JPEG_DATA_URL_PREFIX.length + 1048));
  logs.restore();
});

it('RUNTIME: PUBLISH-MONITOR B2: a model that does not read images, and an image that is not one checked JPEG, are refused before anything opens', async () => {
  const f = await setup(1000), transport = vi.fn<typeof fetch>(async () => sse('never', ['x']));
  const plain = await turn({ actor: f.actor, session: f.session, text: '看图', transport, images: [screenshot()] });
  expect(plain.events).toEqual([{ type: 'error', code: 'TURN_IMAGE_UNSUPPORTED' }]);
  const g = await setup(1000, { image: true });
  const png = 'data:image/png;base64,' + randomBytes(600).toString('base64');
  const huge = JPEG_DATA_URL_PREFIX + Buffer.concat([syntheticJpeg(4000, 3000).subarray(0, -2), Buffer.from([0xff, 0xd9])]).toString('base64');
  for (const images of [[png], [huge], [JPEG_DATA_URL_PREFIX + 'not-base64!'], Array(CHAT_MAX_IMAGES + 1).fill(screenshot()), [screenshot(), png]])
    expect((await turn({ actor: g.actor, session: g.session, text: '看图', transport, images })).events)
      .toEqual([{ type: 'error', code: 'TURN_IMAGE_INVALID' }]);
  expect(transport).not.toHaveBeenCalled();
  for (const actor of [f.actor, g.actor]) {
    expect((await db.query('select count(*)::int n from turns where actor_id=$1', [actor])).rows[0].n).toBe(0);
    expect((await db.query('select credits from profiles where id=$1', [actor])).rows[0].credits).toBe(1000);
  }
});

it('RUNTIME: PUBLISH-MONITOR B2: a failed screenshot turn charges nothing and keeps nothing of the image', async () => {
  const f = await setup(1000, { image: true }), url = screenshot();
  photoStore.uploads.length = 0; photoStore.removed.length = 0;
  // Billed, but cut off before any text (as the V2-4a case above): nothing delivered, the user pays nothing.
  const transport: typeof fetch = async () => new Response(
    frame('gen-image-cut', { choices: [{ index: 0, delta: { role: 'assistant', content: '' }, finish_reason: null }] })
    + frame('gen-image-cut', { choices: [{ index: 0, delta: {}, finish_reason: 'length' }] })
    + frame('gen-image-cut', { choices: [], usage: { prompt_tokens: 1000, completion_tokens: 8192, total_tokens: 9192, cost: 0.13 } })
    + 'data: [DONE]\n\n', { headers: { 'content-type': 'text/event-stream', 'x-generation-id': 'gen-image-cut' } });
  const failed = await turn({ actor: f.actor, session: f.session, text: '看图', transport, images: [url] });
  expect(failed.events.at(-1)).toMatchObject({ type: 'error' });
  expect((await db.query('select close_kind,charged_credits from turns where actor_id=$1', [f.actor])).rows)
    .toEqual([{ close_kind: 'failed', charged_credits: 0 }]);
  expect((await db.query('select credits from profiles where id=$1', [f.actor])).rows[0].credits).toBe(1000);
  // No message was kept, so its photo is taken back from the chat photo bucket (Owner 2026-11-13: photos go with their message).
  expect(photoStore.uploads).toHaveLength(1);
  expect(photoStore.removed).toEqual([photoStore.uploads[0]!.path]);
  expect(await imageTraces(url)).toEqual([]);
});

/*
 * Deep review 2026-11-11, findings 2 and 9. Owner 2026-11-11: a turn whose answer was not saved does not charge the user; Graylum
 * bears the cost, on record. Finding 2: a NUL or half an emoji in the message made the closing write fail every time (jsonb refuses
 * both), so a request could be built to be answered for free as often as its sender liked; text is now cleaned at both ends.
 */
const turnRow = async (actor: string) => (await db.query(
  `select id,state,close_kind,settlement,charged_credits,absorbed_credits,reserved_credits,delivered,failure_code
   from turns where actor_id=$1`, [actor])).rows[0];
const balance = async (actor: string) => (await db.query('select credits from profiles where id=$1', [actor])).rows[0].credits as number;
const savedMessages = async (session: string) =>
  (await db.query('select role,content from session_messages where session_id=$1 order by seq', [session])).rows;
const ledgerRows = async (actor: string) =>
  (await db.query('select count(*)::int n from credit_transactions where user_id=$1', [actor])).rows[0].n as number;
const closeArgs = (actor: string, turnId: number, kind: string, refundAll = false) => ({ p_actor_id: actor, p_turn_id: turnId,
  p_close_kind: kind, p_messages: [], p_delivered: false, p_refund_all: refundAll, p_failure_code: 'test_close', p_kind_result: null });
const answer: typeof fetch = async () => sse('gen-close-' + randomUUID(), ['Synthetic ', 'answer']);
const unsaved = () => vi.spyOn(logger, 'error').mockImplementation(() => undefined);

it('RUNTIME: CORE-PATH-V2 close: a message with a NUL and half an emoji is answered, saved cleaned and charged once', async () => {
  const f = await setup();
  const out = await turn({ actor: f.actor, session: f.session, text: 'Hel\0lo \ud83d', transport: answer });
  const result = out.events.at(-1) as Extract<TurnEvent, { type: 'result' }>;
  expect(result, JSON.stringify(out.events)).toMatchObject({ type: 'result', body: 'Synthetic answer', settlement: 'done' });
  expect(result.chargedCredits).toBeGreaterThan(0);
  expect(await savedMessages(f.session)).toEqual([{ role: 'user', content: 'Hello �' }, { role: 'assistant', content: 'Synthetic answer' }]);
  expect(await turnRow(f.actor)).toMatchObject({ close_kind: 'completed', settlement: 'done', charged_credits: result.chargedCredits, delivered: true });
  expect(await balance(f.actor)).toBe(1000 - result.chargedCredits!);
});

it('RUNTIME: CORE-PATH-V2 close: a closing write that fails after the whole answer refunds the turn once, keeps the cost on record and is logged', async () => {
  const f = await setup(), closes: unknown[] = [], logged = unsaved();
  try {
    const out = await turn({ actor: f.actor, session: f.session, text: 'Hello', transport: answer,
      onClose: async (args, send) => { closes.push(args.p_close_kind); return args.p_close_kind === 'completed' ? LOST : send(); } });
    // The whole answer reached the user, then the error.
    expect(out.events.map(e => e.type), JSON.stringify(out.events)).toEqual(['opened', 'text', 'text', 'error']);
    expect(out.events.at(-1)).toMatchObject({ type: 'error', code: 'TURN_DATABASE_UNAVAILABLE' });
    expect(closes).toEqual(['completed', 'failed']);
    const t = await turnRow(f.actor);
    expect(t).toMatchObject({ state: 'closed', close_kind: 'failed', settlement: 'done', charged_credits: 0, delivered: false,
      failure_code: 'turn_database_unavailable' });
    // Nothing was saved, so the user pays nothing; the receipt keeps its cost and Graylum bears it.
    expect(await balance(f.actor)).toBe(1000);
    expect(await savedMessages(f.session)).toEqual([]);
    expect(t.absorbed_credits).toBeGreaterThan(0);
    expect((await db.query("select status,actual_usd::float8 a from turn_calls where turn_id=$1 and call_kind='model'", [t.id])).rows)
      .toEqual([{ status: 'ok', a: 0.0000001 }]);
    expect(logged).toHaveBeenCalledWith('ai', 'turn_answer_unsaved', { kind: 'chat', turnId: Number(t.id), code: 'TURN_DATABASE_UNAVAILABLE' });
    // Repeated: a later close finds the turn settled and changes nothing (no second refund, no new ledger row).
    const before = await ledgerRows(f.actor);
    const again = await countingAdmin().admin.rpc('turn_close', closeArgs(f.actor, Number(t.id), 'failed', true));
    expect(again.error).toBeNull();
    expect(again.data).toMatchObject({ replay: true, closeKind: 'failed', chargedCredits: 0 });
    expect(await balance(f.actor)).toBe(1000);
    expect(await ledgerRows(f.actor)).toBe(before);
  } finally { logged.mockRestore(); }
});

it('RUNTIME: CORE-PATH-V2 close: a closing write that committed but whose answer was lost is kept: saved and charged once, never refunded', async () => {
  const f = await setup(), closes: unknown[] = [], logged = unsaved();
  try {
    const out = await turn({ actor: f.actor, session: f.session, text: 'Hello', transport: answer,
      onClose: async (args, send) => { closes.push(args.p_close_kind); const done = await send(); return args.p_close_kind === 'completed' ? LOST : done; } });
    expect(out.events.at(-1)).toMatchObject({ type: 'error', code: 'TURN_DATABASE_UNAVAILABLE' });
    expect(closes).toEqual(['completed', 'failed']);
    const t = await turnRow(f.actor);
    // The first close stands: the refund close found the turn closed and wrote nothing.
    expect(t).toMatchObject({ state: 'closed', close_kind: 'completed', settlement: 'done', delivered: true, failure_code: null });
    expect(t.charged_credits).toBeGreaterThan(0);
    expect(await balance(f.actor)).toBe(1000 - t.charged_credits);
    expect(await savedMessages(f.session)).toEqual([{ role: 'user', content: 'Hello' }, { role: 'assistant', content: 'Synthetic answer' }]);
  } finally { logged.mockRestore(); }
});

it('RUNTIME: CORE-PATH-V2 close: a turn left open (both closes lost) is ended by recovery with nothing charged, once, also by two recoveries at once', async () => {
  const f = await setup(), logged = unsaved();
  try {
    const out = await turn({ actor: f.actor, session: f.session, text: 'Hello', transport: answer, onClose: async () => LOST });
    expect(out.events.at(-1)).toMatchObject({ type: 'error', code: 'TURN_DATABASE_UNAVAILABLE' });
  } finally { logged.mockRestore(); }
  const open = await turnRow(f.actor);
  // Nothing refunded, nothing charged yet: the turn is still running with its freeze, as the platform stopping the function leaves it.
  expect(open).toMatchObject({ state: 'running', close_kind: null, charged_credits: null });
  expect(await balance(f.actor)).toBe(1000 - open.reserved_credits);
  // The recovery job ends a turn nobody wrote for 15 minutes. Two instances at once: one closes it, the other finds it closed.
  await db.query("update turns set updated_at=now()-interval '16 minutes' where actor_id=$1 and id=$2", [f.actor, open.id]);
  const recover = { p_actor_id: f.actor, p_turn_id: Number(open.id), p_action: 'interrupt' };
  const both = await Promise.all([countingAdmin().admin.rpc('turn_recover', recover), countingAdmin().admin.rpc('turn_recover', recover)]);
  expect(both.map(r => r.error)).toEqual([null, null]);
  expect(both.map(r => Boolean((r.data as { skipped?: boolean }).skipped)).sort()).toEqual([false, true]);
  const t = await turnRow(f.actor);
  // Owner 2026-11-11: interrupted, no answer saved: the user pays nothing although the receipt is final; the cost is Graylum's.
  expect(t).toMatchObject({ state: 'closed', close_kind: 'interrupted', settlement: 'done', charged_credits: 0, delivered: false });
  expect(t.absorbed_credits).toBeGreaterThan(0);
  expect(await balance(f.actor)).toBe(1000);
  expect(await savedMessages(f.session)).toEqual([]);
  // The freeze came back exactly once.
  const before = await ledgerRows(f.actor);
  const again = await countingAdmin().admin.rpc('turn_close', closeArgs(f.actor, Number(open.id), 'interrupted'));
  expect(again.data).toMatchObject({ replay: true, closeKind: 'interrupted', chargedCredits: 0 });
  expect(await balance(f.actor)).toBe(1000);
  expect(await ledgerRows(f.actor)).toBe(before);
});

it('RUNTIME: goal coach uses real summary, isolates brand and view histories and bills a free actor once', async () => {
  const { actor } = await setup();
  const second = await workItem(actor), first = await workItem(actor);
  const other = await setup(), outside = await workItem(other.actor);
  const url = process.env.V3_LOCAL_REST!;
  const env = { NODE_ENV:'development', SIM_ORIGIN:'http://127.0.0.1:5011', SIM_KEEP_COMPILED:'1',
    NEXT_PUBLIC_APP_URL:'http://127.0.0.1:5012', NEXT_PUBLIC_SUPABASE_URL:url, WORKSPACE_GOAL_COACH:'1' };
  for (const [k,v] of Object.entries(env)) vi.stubEnv(k,v);
  try {
    await db.query("insert into system_settings(key,value) values('workspace_v3',$1) on conflict(key) do update set value=excluded.value",
      [JSON.stringify({version:1, enabled:true, userIds:[actor,other.actor]})]);
    await db.query("update opc_accounts set platform='youtube' where actor_id in ($1,$2)", [actor,other.actor]);
    const bodies: string[] = [];
    const transport: typeof fetch = async (_url, init) => {
      bodies.push(String(init?.body));
      return sse('gen-scope-' + bodies.length, ['Synthetic answer']);
    };
    async function send(businessId:string, view:'all'|'youtube', text:string, requestId=randomUUID(), owner=actor) {
      const session = (await db.query('select goal_coach_session($1,$2,$3,$4,true) id', [owner,randomUUID(),businessId,view])).rows[0].id;
      const output = await turn({ actor:owner, session, goal:{ businessId,view }, transport, requestId, text });
      return { ...output, session };
    }
    const request = randomUUID();
    const initial = await send(first.business, 'all', 'BRAND_A_ALL', request);
    expect(initial.events.at(-1),JSON.stringify(initial.events)).toMatchObject({type:'result'});
    const balance = async () => (await db.query('select credits from profiles where id=$1',[actor])).rows[0].credits;
    const remaining = await balance();
    expect(remaining).toBeLessThan(1000);
    await send(first.business, 'all', 'BRAND_A_ALL', request);
    expect(await balance()).toBe(remaining);
    expect(bodies).toHaveLength(1);
    await send(second.business, 'all', 'BRAND_B_ALL');
    await send(first.business, 'youtube', 'BRAND_A_YOUTUBE');
    const next = await send(first.business, 'all', 'BACK_TO_ALL');
    expect(next.session).toBe(initial.session);
    expect(next.calls.filter(x=>x==='rpc/growth_summary')).toHaveLength(1);
    expect(bodies[1]).not.toContain('BRAND_A_ALL');
    expect(bodies[2]).not.toMatch(/BRAND_[AB]_ALL/);
    expect(bodies[3]).toContain('BRAND_A_ALL');
    expect(bodies[3]).not.toMatch(/BRAND_B_|graylum:plan/);
    expect(bodies[3]).toContain('BRAND_A_YOUTUBE');
    expect(bodies[3]).toContain('platformDiscussions');
    expect(bodies[2]).not.toContain('platformDiscussions');
    expect(bodies[3]).toContain('no_stage');
    const view = (await db.query('select turn_session_view($1,$2) v',[actor,initial.session])).rows[0].v;
    expect(JSON.stringify(view.messages)).not.toMatch(/no_stage|BRAND_B_ALL|BRAND_A_YOUTUBE/);
    expect(view.goal).toEqual({businessId:first.business,view:'all'});
    await send(outside.business, 'all', 'OTHER_PERSON', randomUUID(), other.actor);
    expect(bodies[4]).toContain('OTHER_PERSON');
    expect(bodies[4]).not.toMatch(/BRAND_[AB]|BACK_TO_ALL/);
    await send(first.business, 'all', 'RETURN');
    expect(bodies[5]).not.toContain('OTHER_PERSON');
    await send(outside.business, 'youtube', 'OTHER_YOUTUBE', randomUUID(), other.actor);
    await send(second.business, 'youtube', 'BRAND_B_YOUTUBE');
    await send(first.business, 'all', 'STRATEGY');
    expect(bodies[8]).toContain('BRAND_A_YOUTUBE');
    expect(bodies[8]).not.toMatch(/OTHER_YOUTUBE|BRAND_B_YOUTUBE/);
  } finally { vi.unstubAllEnvs(); }
});

it('RUNTIME: revoking goal access while paused refunds the original hold without sending a model request', async () => {
  const { actor } = await setup(12);
  const { business } = await workItem(actor);
  const goal = { businessId: business, view: 'all' };
  const session = (await db.query("select goal_coach_session($1,$2,$3,'all',true) id", [actor, randomUUID(), business])).rows[0].id;
  const policy = { q:100, uTurnUsd:0, billing:'actual', overdraftCredits:20, minCredits:4, historyItems:100, inputBytes:1000,
    limits:{ model:2, paidTools:0, freeTools:0 }, stopLoss:{ limitUsd:1000, p:8, poolSize:8, uFastUsd:1, uBigUsd:5 }, goalCoach:goal };
  const id = (await db.query("select turn_open($1,$2,$3,'chat',$4) v", [actor,session,randomUUID(),policy])).rows[0].v.turnId;
  const begin = async (seq:number) => (await db.query(`select turn_call_begin($1,$2,$3,'model',$4,null,null,
    repeat('a',64),null,6,0.01,0.005,0.00001,1000,100,true) v`, [actor,id,seq,randomUUID()])).rows[0].v;
  await begin(1);
  await db.query('select turn_call_identity($1,$2,1,$3)', [actor,id,'gen-'+id]);
  await db.query("select turn_call_record($1,$2,1,'ok',0.015,0.015,'{}',null,repeat('b',64),$3)", [actor,id,'{"choices":[]}']);
  expect((await begin(2)).paused).toBe(true);
  await db.query('select turn_pause_save($1,$2,$3)', [actor,id,{kind:'chat',text:'paused',goal}]);
  const balance = async () => (await db.query('select credits from profiles where id=$1',[actor])).rows[0].credits;
  expect(Number(await balance())).toBe(3);
  const { admin } = countingAdmin(), transport = vi.fn(), events: TurnEvent[] = [];
  vi.stubEnv('WORKSPACE_GOAL_COACH','0');
  try {
    await withCatalogRequest(() => runResumedTurn({ admin, clients:turnClients(admin), slots, transport,
      gate:{ classify:allowGate }, newWork:{message:admit,calls:admit} },
    { actorId:actor,sessionId:session,requestId:randomUUID(),resumeOf:id }, e => events.push(e)));
    expect(events).toEqual([{ type:'error',code:'TURN_SESSION_DENIED' }]);
    expect(transport).not.toHaveBeenCalled();
    expect(Number(await balance())).toBe(12);
  } finally { vi.unstubAllEnvs(); }
});

it('RUNTIME: goal advice strips streamed diagnosis blocks without changing posts, ordinary chat can capture them', async () => {
  const { actor, session } = await setup();
  const { business } = await workItem(actor), other = await workItem(actor);
  const post = randomUUID(), connection = randomUUID();
  await db.query("update opc_accounts set platform=case when business_id=$2 then 'instagram' else 'youtube' end where actor_id=$1",
    [actor, business]);
  await db.query(`insert into social_connections(id,actor_id,business_id,account_project_id,role,source,platform,status,consent_read)
    select $1,actor_id,business_id,project_id,'own','manual',platform,'connected',true from opc_accounts where business_id=$2`,
    [connection, other.business]);
  await db.query(`insert into social_posts(id,actor_id,connection_id,source,platform_post_id,posted_at)
    values($1,$2,$3,'manual','test-post',now())`, [post,actor,connection]);
  const diagnostics = async () => (await db.query('select rates from social_post_diagnostics where post_id=$1',[post])).rows;
  const tools: ChatDeps['tools'] = { workspace: async () => ({ sources:[], strategy:false,
    posts:{windowDays:30,benchmarks:false,review:true,coach:true} }) };
  const goal = { businessId:business, view:'instagram' } as const;
  const coach = (await db.query("select goal_coach_session($1,$2,$3,'instagram',true) id",[actor,randomUUID(),business])).rows[0].id;
  await db.query("insert into system_settings(key,value) values('workspace_v3',$1) on conflict(key) do update set value=excluded.value",
    [JSON.stringify({version:1, enabled:true, userIds:[actor]})]);
  const bodies: string[] = [];
  const transport: typeof fetch = async (_,init) => {
    bodies.push(String(init?.body));
    return sse('gen-diag-'+bodies.length, ['Advice only.\n``','`coach_diag\n',
      JSON.stringify({items:[{post_id:post,rates:{bounce_2s:0.1}}]}),'\n```']);
  };
  for (const [key,value] of Object.entries({ NODE_ENV:'development', SIM_KEEP_COMPILED:'1', WORKSPACE_GOAL_COACH:'1',
    SIM_ORIGIN:'http://127.0.0.1:5011', NEXT_PUBLIC_APP_URL:'http://127.0.0.1:5012', NEXT_PUBLIC_SUPABASE_URL:process.env.V3_LOCAL_REST! }))
    vi.stubEnv(key,value);
  try {
    const ask = async (target:boolean) => {
      const { events } = await turn({ actor, session:target?coach:session, transport, tools, text:'Review this', ...(target?{goal}:{}) });
      expect(events.at(-1),JSON.stringify(events)).toMatchObject({type:'result',body:'Advice only.'});
      expect(JSON.stringify(events)).not.toMatch(/coach_diag|bounce_2s/);
    };
    await ask(true);
    expect(await diagnostics()).toEqual([]);
    expect(bodies[0]).not.toContain('coach_diag');
    const view = (await db.query('select turn_session_view($1,$2) v',[actor,coach])).rows[0].v;
    expect(view.messages.at(-1).content).toBe('Advice only.');
    await ask(false);
    expect(bodies[1]).toContain('coach_diag');
    expect(await diagnostics()).toEqual([{ rates:{bounce_2s:0.1} }]);
  } finally { vi.unstubAllEnvs(); }
});

it('RUNTIME: service-role lookup, concurrent create, paged GET, scope and revocation after permission changes', async () => {
  const { goalSession } = await import('../opc/runtimeStart');
  const { handleTurnView } = await import('./view');
  const { actor } = await setup();
  const { business: businessId } = await workItem(actor);
  const goal = { businessId, view:'all' } as const;
  const { admin } = countingAdmin();
  const user = {auth:{ getUser:async()=>({data:{user:{id:actor,email_confirmed_at:'2026-01-01'}}}) }};
  const entry = (key?:string)=>goalSession(user as never,admin,goal,key);
  const access = (userIds:string[])=>db.query("insert into system_settings(key,value) values('workspace_v3',$1) on conflict(key) do update set value=excluded.value",
    [JSON.stringify({version:1,enabled:true,userIds})]);
  for (const [k,v] of Object.entries({NODE_ENV:'development', SIM_ORIGIN:'http://127.0.0.1:5011', SIM_KEEP_COMPILED:'1',
    NEXT_PUBLIC_APP_URL:'http://127.0.0.1:5012', NEXT_PUBLIC_SUPABASE_URL:process.env.V3_LOCAL_REST!, WORKSPACE_GOAL_COACH:'1'})) vi.stubEnv(k,v);
  try {
    await db.query("update opc_accounts set platform='youtube' where actor_id=$1",[actor]);
    await access([]);
    await expect(entry(randomUUID())).rejects.toThrow('TURN_SESSION_DENIED');
    await access([actor]);
    expect(await entry()).toEqual({sessionId:null});
    const [first,second] = await Promise.all([entry(randomUUID()),entry(randomUUID())]);
    expect(first).toEqual(second);
    expect(await entry()).toEqual(first);
    const session = first.sessionId!;
    const requestId = randomUUID();
    const transport = vi.fn(async ()=>sse('gen-t638',['SIMULATED_ANSWER']));
    const send = ()=>turn({actor,session,goal,requestId,transport,text:'TEST_QUESTION'});
    expect((await send()).events.at(-1)).toMatchObject({type:'result'});
    const get = (cursor='',scope:unknown=goal,id:string|null=actor)=>handleTurnView(new Request(
      'http://localhost/api/turn?sessionId='+session+(scope?'&goal='+encodeURIComponent(JSON.stringify(scope)):'')+cursor),
      {authenticate:async()=>id,clients:turnClients(admin),databaseHost:{declared:'local',actual:'local'}});
    expect((await get('',goal,null)).status).toBe(401);
    for (const scope of [null,{...goal,view:'x'},{...goal,businessId:randomUUID()}])
      expect((await get('',scope)).status).toBe(403);
    expect((await get('',goal,randomUUID())).status).toBe(403);
    const initial = await (await get()).json();
    expect(initial.messages.map((m:{content:string})=>m.content)).toEqual(['TEST_QUESTION','SIMULATED_ANSWER']);
    await db.query(`insert into session_messages(session_id,seq,role,turn_id,content,content_hash,visible)
      select $1,i,'assistant',$2,i::text,encode(sha256(convert_to(i::text,'UTF8')),'hex'),true from generate_series(3,120) i`,
      [session,initial.messages[1].turnId]);
    for (const [cursor,start,len] of [['',71,50],['&beforeSeq=71',21,50],['&beforeSeq=21',1,20],['&beforeSeq=1',1,0],['&afterSeq=118',119,2]] as const) {
      const reply=await get(cursor);
      expect(reply.status).toBe(200);
      expect(reply.headers.get('cache-control')).toBe('no-store');
      expect((await reply.json()).messages.map((m:{seq:number})=>m.seq)).toEqual(Array.from({length:len},(_,i)=>start+i));
    }
    const balance=async()=>(await db.query('select credits from profiles where id=$1',[actor])).rows[0].credits;
    const remaining=await balance();
    await access([]);
    await expect(entry()).rejects.toThrow('TURN_SESSION_DENIED');
    expect((await get()).status).toBe(403);
    expect((await send()).events.at(-1)).toMatchObject({type:'error',code:'TURN_SESSION_DENIED'});
    expect(transport).toHaveBeenCalledTimes(1);
    expect(await balance()).toBe(remaining);
  } finally { vi.unstubAllEnvs(); }
});

it('RUNTIME: one base read supplies exactly the page facts across all summary variants and views', async () => {
  const { activeGoal } = await import('../../../../db/tests/goal-coach/active.mjs');
  const { coachFacts } = await import('../../shared/growth/coachFacts');
  const { readGrowthSummary } = await import('../growth/store');
  await setup();
  const { actor, business, item, id } = await activeGoal(db, true);
  const other = await workItem(actor);
  await db.query("update opc_accounts set platform='youtube' where business_id=$1", [other.business]);
  await db.query("insert into system_settings(key,value) values('workspace_v3',$1) on conflict(key) do update set value=excluded.value",
    [JSON.stringify({ version: 1, enabled: true, userIds: [actor] })]);
  const { admin } = countingAdmin();
  let count = 0;
  const send = async (businessId: string, view: import('../../shared/coachScope').GoalView['view'], session: string) => {
    let payload = '';
    const transport: typeof fetch = async (_, init) => {
      JSON.parse(String(init?.body), (_key, value) => {
        if (typeof value === 'string' && value.includes('Account data (JSON)\n')) {
          payload = value.split('Account data (JSON)\n')[1]!.split('\nEnd of account data.')[0]!;
        }
        return value;
      });
      return sse('gen-goal-active-' + (++count), ['Synthetic answer']);
    };
    const result = await turn({ actor, session, goal: { businessId, view }, text: 'Progress? ' + view, transport });
    expect(result.events.at(-1), JSON.stringify(result.events)).toMatchObject({ type: 'result' });
    expect(result.calls.filter(x => x.startsWith('rpc/growth_'))).toEqual(['rpc/growth_summary']);
    expect(payload).not.toMatch(/legacyWorks|independentWorks|"legacy"|PRIVATE_POST/);
    return JSON.parse(payload);
  };
  try {
    for (const [key, value] of Object.entries({ NODE_ENV: 'development', SIM_ORIGIN: 'http://127.0.0.1:5011', SIM_KEEP_COMPILED: '1',
      NEXT_PUBLIC_APP_URL: 'http://127.0.0.1:5012', NEXT_PUBLIC_SUPABASE_URL: process.env.V3_LOCAL_REST!,
      WORKSPACE_GOAL_COACH: '1', WORKSPACE_PLATFORM_POSITION: '1' })) vi.stubEnv(key, value);
    const entry = async (b: string, v: string) => (await db.query(
      'select goal_coach_session($1,gen_random_uuid(),$2,$3,true) id', [actor, b, v])).rows[0].id;
    for (const works of ['0', '1']) for (const schedule of ['0', '1']) {
      vi.stubEnv('WORKSPACE_WORK_VERSIONS', works);
      vi.stubEnv('WORKSPACE_SCHEDULE_DRAFTS', schedule);
      const page = await readGrowthSummary(admin, actor, { businessId: business, from: null });
      if (works === '1') expect(page.slots.find(s => s.workItemId === item)).toMatchObject({ legacy: true });
      for (const view of ['all', 'tiktok'] as const) {
        const facts = await send(business, view, view === 'all' ? id : await entry(business, view));
        const { platformDiscussions, ...base } = facts;
        expect(base).toEqual({ ...coachFacts(page, view), asOf: expect.any(String) });
        if (view === 'all' && count > 1) {
          expect(platformDiscussions).toEqual([{ platform:'tiktok', recent:expect.arrayContaining([
            expect.objectContaining({ question:'Progress? tiktok', answer:'Synthetic answer' }),
          ]) }]);
        } else expect(platformDiscussions).toBeUndefined();
        expect(facts.goal.platforms).toContainEqual(expect.objectContaining({
          platform: 'tiktok', weeks: [1,2,3,4], target: 10, value: 7, missing: 3, state: 'not_met',
        }));
        expect(facts.plan.next7Days).toBe(view === 'all' ? 2 : 1);
        expect(facts.plan.slots.map((s: { title: string }) => s.title).sort()).toEqual(view === 'all' ? ['OLD_TITLE','ONLY_IG'] : ['OLD_TITLE']);
      }
    }
    for (const platform of ['instagram','youtube','x'] as const) {
      const single = await send(business, platform, await entry(business, platform));
      expect(single.platformDiscussions).toBeUndefined();
    }
    const combined = await send(business, 'all', id);
    expect(combined.platformDiscussions.map((d: {platform:string;recent:{question:string}[]}) =>
      [d.platform, d.recent[0]!.question])).toEqual(['instagram','tiktok','x','youtube'].map(p=>[p,'Progress? '+p]));
    const separate = await send(other.business, 'all', await entry(other.business, 'all'));
    expect(separate.platformDiscussions).toBeUndefined();
    expect(separate.goal).toBeNull();
    expect(separate.plan.slots).toEqual([]);
    expect(JSON.stringify(separate)).not.toMatch(/ONLY_|OLD_TITLE/);
  } finally { vi.unstubAllEnvs(); }
});
