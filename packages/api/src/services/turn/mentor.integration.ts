/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
import { afterAll, beforeAll, expect, it, vi } from 'vitest';
import { randomBytes, randomUUID } from 'node:crypto';
import { spawn } from 'node:child_process';
import { rmSync } from 'node:fs';
import { createRequire } from 'node:module';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import pg from 'pg';
import { createClient } from '@supabase/supabase-js';
import { makePackage, makeWorkflow } from '../__tests__/fixtures/artifacts';
import { pricingConfig } from '../__tests__/fixtures/runtimePricing';
import { clearTestOpenRouterKey, seedTestOpenRouterKey } from '../models/openRouterKey.testing';
import { ensurePositioningProfilePlans } from '../__tests__/fixtures/positioningProfilePlans';
import { opcService } from '../opc/service';
import { workbenchService } from '../artifacts/workbench';
import { clearCatalogCache, withCatalogRequest } from './settings/catalogCache';
import { publishSkillPackage } from '../skills/publication';
import { CORE_PATH_SETTING } from './chat';
import { turnClients } from './db';
import type { CounterStore } from './limiter';
import { runResumedTurn } from './resumeTurn';
import { applyConfirmedCopy } from './confirmedCopy';
import { parseReportBody } from '../../shared/reportData';
import { runMentorTurn, type MentorDeps } from './mentor';
import type { VendorCalls } from '../research/runtime/subcall';
import type { ResearchCallResult } from '../research/vendors/types';
import { parallelRoute } from '../research/vendors/parallel';
import { tikhubRouteId } from '../research/vendors/tikhub';
import { researchSettings } from './tools/__tests__/fixtures';
import { preparedResearch } from './tools/benchmarkStore';
import { RUNTIME_PAYG_SETTING } from './quote';
import { cutProse, MENTOR, ORGANIZER, organized, prose, tiktokVendors, toolCall } from './__tests__/mentorSynthetic';
import { ASK_QUESTION_TOOL } from '../../shared/agentTurn';
import { runTurnRecovery } from './recovery';
import type { TurnEvent } from './sse';
import { logger } from '../../lib/logger';
import { syntheticJpeg } from '../__tests__/fixtures/syntheticJpeg';
import { JPEG_DATA_URL_PREFIX } from './provider/imageInput';

// The draft is started through the old service (it is not part of a turn); its rate limiter is not under test here.
vi.mock('./admission/newWorkGate', async importOriginal => ({
  ...await importOriginal<typeof import('./admission/newWorkGate')>(),
  ...(await import('../__tests__/fixtures/runtimeGates')).testAdmissionGates,
}));

/*
 * CORE-PATH-V2 V2-5 acceptance on the local database with a synthetic OpenRouter: a positioning-mentor turn end to end
 * (opening, a reply that reads one Skill file, the organizer's checklist patch applied at close), its Postgres round trips
 * (plan 3.1: <= 11 of its own, plus the fixed 2 per request), a choice card, a module the draft is not bound to, and an
 * organizer reply that is not a patch object.
 */
const connectionString = process.env.V3_LOCAL_DB!;
if (!connectionString?.startsWith('postgres://postgres@127.0.0.1:') || !connectionString.endsWith('/v3_disposable'))
  throw new Error('isolated runner required');
const db = new pg.Client({ connectionString });
const ROUTE = 'anthropic';
const slots: CounterStore = { take: async () => 1, drop: async () => undefined };
const SETTINGS = [CORE_PATH_SETTING, RUNTIME_PAYG_SETTING, 'billing_credits_per_usd', 'billing_token_price_multiplier', 'runtime_rw_v2',
  'runtime_payg_providers', 'v3_summary_model_id', 'v3_summary_max_tokens', ...Object.keys(researchSettings())];
let saved: Array<{ key: string; value: unknown }> = [];
const rest = () => createClient(process.env.V3_LOCAL_REST!, process.env.V3_LOCAL_SERVICE_JWT!, { auth: { persistSession: false } });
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

// BILL-ACTUAL PR-4: no billing profile. The workspace's allowed providers (staging's three) admit each model's route.
const PROVIDERS = { version: 1, allowedProviders: ['google-ai-studio', 'anthropic', 'openai'] };

async function model(id: string, name: string, image = false, prices = { prompt: '0.000003', completion: '0.000015' }) {
  const { pricing } = pricingConfig(name, ROUTE, prices.prompt, prices.completion);
  (pricing.endpoints[0]!.base as Record<string, string>).input_cache_write = '0.00000375';
  const off = { mode: 'off', wire: 'reasoning_effort' };
  // Neon requires reasoning. A cap below the project's thinking minimum silently removes the optional tool.
  const mandatory = name === 'google/gemini-4-neon';
  const purposes = mandatory ? { interactive: { mode: 'effort', wire: 'reasoning', effort: 'low' } } : { interactive: off, organize: off };
  // Owner 2026-12-15: the administrator admits images on a model by giving it LIB-2d's allowance (as chat.integration.ts).
  const config = { pricing, ...(image ? { imageInput: { maxDataUrlBytes: 819_223, maxEdge: 2048 } } : {}),
    reasoning: { route: ROUTE, purposes,
    catalog: { fetchedAt: pricing.fetchedAt, model: name, reasoning: { mandatory, defaultEnabled: mandatory, supportedEfforts: ['low', 'high'],
      defaultEffort: 'high', supportsMaxTokens: true },
    endpoints: [{ tag: ROUTE, providerName: 'Anthropic', supportedParameters: ['tools', 'reasoning', 'reasoning_effort'], contextLength: 1050000,
      maxCompletionTokens: 8192 }] } } };
  await db.query(`insert into ai_models(id,name,model_id,provider,is_active,max_tokens,input_limit,config,api_endpoint)
    values($1,$2,$3,'openrouter','true',8192,1050000,$4,'https://openrouter.ai/api/v1/chat/completions')`,
  [id, 'Mentor fixture ' + name, name, JSON.stringify(config)]);
}

async function setup(input: { coachFlow?: boolean; benchmarkStep?: boolean; fields?: Array<{ id: string; title: string; elicitation?: 'agent_proposal' }>; image?: boolean } = {}) {
  clearCatalogCache();
  const owner = randomUUID(), mentorId = randomUUID(), organizerId = randomUUID(), moduleId = randomUUID();
  const email = randomUUID() + '@example.test', password = 'Local-' + randomUUID() + '!';
  const admin = rest();
  const made = await admin.auth.admin.createUser({ email, password, email_confirm: true });
  if (made.error) throw made.error;
  const actor = made.data.user.id;
  await db.query("insert into profiles(id,role,credits) values($1,'admin',10000),($2,'user',1000)", [owner, actor]);
  await db.query(`insert into credit_transactions(user_id,amount,type,ledger_type,reason_code,source_type,idempotency_key,balance_before,balance_after)
    values($1,1000,'addition','grant','opening_grant','system',$2,0,1000)`, [actor, 'opening_grant:' + actor]);
  await model(mentorId, MENTOR, input.image); await model(organizerId, ORGANIZER);
  const pack = makePackage(), registration = 'mentor-' + randomUUID(), flow = makeWorkflow(3);
  flow.steps.forEach((s, i) => { s.information = i === 0 && input.fields
    ? input.fields.map(field => ({ ...field, required: true, profileKey: field.id + '_' + i }))
    : [{ id: i === 0 && input.benchmarkStep ? 'benchmark_findings' : 'goal', title: 'Goal', required: true, profileKey: 'goal_' + i },
      { id: 'other', title: 'Other', required: false }]; });
  if (input.coachFlow) {
    flow.steps[1]!.information = [{ id:'benchmark_findings', title:'Benchmarks', required:true }];
    flow.steps[2]!.information = [{ id:'positioning', title:'Strategy', required:true }];
    flow.reportGeneration = { resources:['references/step-2.md'], sections:['Strategy'], maxCharacters:12000 };
  }
  await db.query('insert into skills(id,skill_key,created_by) values($1,$2,$3)', [pack.id, registration, owner]);
  await db.query('insert into modules(id,title,skill_id,model_id,active) values($1,$2,$3,$4,true)', [moduleId, registration, pack.id, mentorId]);
  await publishSkillPackage(admin, owner, pack);
  await db.query('insert into artifact_workflows(id,module_id,skill_id,revision_id,workflow,label,enabled) values($1,$2,$3,$4,$5,$6,true)',
    [registration, moduleId, pack.id, pack.revisionId, flow, registration]);
  const user = createClient(process.env.V3_LOCAL_REST!, process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!, { auth: { persistSession: false } });
  const login = await user.auth.signInWithPassword({ email, password });
  if (login.error) throw login.error;
  const draft = await opcService(user, admin).start({ requestId: randomUUID(), registration, mode: 'mentor' });
  const session = (await db.query('select session_id from opc_drafts where draft_id=$1', [draft.draftId])).rows[0].session_id as string;
  const set = (key: string, value: unknown) => db.query(
    'insert into system_settings(key,value) values($1,$2) on conflict(key) do update set value=excluded.value', [key, JSON.stringify(value)]);
  await set(CORE_PATH_SETTING, { enabled: true, stopLoss: { limitUsd: 1000, p: 8, poolSize: 8, uFastUsd: 1, uBigUsd: 5 }, decisionUpperUsd: '0.001' });
  await set(RUNTIME_PAYG_SETTING, { version: 1, enabled: true, policyVersion: 'core-path-test' });
  await set('runtime_payg_providers', PROVIDERS);
  await set('billing_credits_per_usd', 100);
  await set('billing_token_price_multiplier', 6);
  await set('runtime_rw_v2', { catalogCache: true });
  await set('v3_summary_model_id', organizerId);
  await set('v3_summary_max_tokens', 2048);
  // The start threshold L of each call's model and purpose: the mentor (skill) and the organizer (attached_organizer).
  await set('billing_payg_start_thresholds', { version: 'core-path-test', thresholds: [
    { model: MENTOR, purpose: 'skill', typicalUsd: '0.04' }, { model: ORGANIZER, purpose: 'attached_organizer', typicalUsd: '0.01' }] });
  await seedTestOpenRouterKey(db, 'LOCAL_SYNTHETIC_OPENROUTER_KEY');
  const steps = async () => (await db.query('select r.steps from artifact_rounds r join opc_drafts d on d.round_id=r.id where d.draft_id=$1',
    [draft.draftId])).rows[0].steps;
  return { actor, session, moduleId, draftId: draft.draftId, steps, user, admin, mentorId };
}

const photoStore = { uploads: [] as Array<{ path: string; bytes: Buffer }>, removed: [] as string[] };
/** STORAGE-R2: the chat photo folder as the file store answers it (the local stack has no R2): what was uploaded and removed. */
const photoFiles = { from: () => ({
  upload: async (path: string, body: Uint8Array) => { photoStore.uploads.push({ path, bytes: Buffer.from(body) }); return { data: { path }, error: null }; },
  remove: async (paths: string[]) => { photoStore.removed.push(...paths); return { data: paths.map(name => ({ name })), error: null }; },
}) };
/** A Supabase client that counts its Postgres round trips by REST path. */
function countingAdmin() {
  const calls: string[] = [];
  const fetcher: typeof fetch = async (input, init) => {
    const path = new URL(input instanceof Request ? input.url : String(input)).pathname;
    if (path.startsWith('/rest/v1/')) calls.push(path.slice('/rest/v1/'.length));
    return fetch(input, init);
  };
  return { admin: Object.assign(createClient(process.env.V3_LOCAL_REST!, process.env.V3_LOCAL_SERVICE_JWT!, { auth: { persistSession: false },
    global: { fetch: fetcher } }), { fileStorage: photoFiles }), calls };
}

const patch = (value: string) => JSON.stringify({ inputKind: 'answer', notes: [],
  patches: [{ stepId: 'step-0', fieldId: 'goal', value, status: 'provisional', nature: 'fact', basis: 'user_statement' }] });

type Reply = (body: { model: string; messages: Array<{ role: string; content: unknown }> }, n: number) => Response | Promise<Response>;
function transport(reply: Reply) {
  const bodies: Array<{ model: string; messages: Array<{ role: string; content: unknown }>; tools?: unknown[]; tool_choice?: string }> = [];
  const fn: typeof fetch = async (_url, init) => {
    const body = JSON.parse(String(init?.body));
    bodies.push(body);
    return reply(body, bodies.length);
  };
  return { fn, bodies };
}
// The runtime rate limits and pause (newWorkGate) are Redis-backed; here a stub that admits, or refuses as a case needs.
const admit = async () => ({ ok: true as const });
type NewWork = MentorDeps['newWork'];
type RpcAnswer = PromiseLike<{ data: unknown; error: unknown }>;
/** A turn's turn_close calls in the test's hands: `send` passes the call on to the database. */
type OnClose = (args: Record<string, unknown>, send: () => RpcAnswer) => RpcAnswer;
async function turn(f: Awaited<ReturnType<typeof setup>>, input: { text: string; transport: typeof fetch; moduleId?: string;
  organizeAfter?: boolean; newWork?: NewWork; answer?: { sourceSeq: number; optionIndex?: number }; research?: MentorDeps['research'];
  researchRefreshId?: string; afterPrepare?: () => Promise<void>; resumeOf?: number; onClose?: OnClose; continueOf?: number;
  images?: string[]; requestId?: string; coach?: import('../coachAccess').AdmittedCoach }) {
  const { admin, calls } = countingAdmin(), events: TurnEvent[] = [];
  const direct = turnClients(admin), { onClose } = input;
  const clients = onClose ? { ...direct, write: { rpc: (name: string, args: Record<string, unknown>) => name === 'turn_close'
    ? onClose(args, () => direct.write.rpc(name, args)) : direct.write.rpc(name, args) } as unknown as typeof direct.write } : direct;
  let hook = input.afterPrepare;
  const read = hook ? { rpc: async (name: string, args: unknown) => {
    const result = await clients.read.rpc(name, args as never);
    if (name === 'mentor_turn_prepare' && hook) { const run = hook; hook = undefined; await run(); }
    return result;
  } } as unknown as typeof clients.read : clients.read;
  const deps = { admin, clients: { ...clients, read }, slots, transport: input.transport,
    newWork: input.newWork ?? { message: admit, calls: admit }, ...(input.research ? { research: input.research } : {}) };
  await withCatalogRequest(() => input.resumeOf ? runResumedTurn(deps, { actorId: f.actor, sessionId: f.session, requestId: randomUUID(),
    resumeOf: input.resumeOf }, e => events.push(e)) : runMentorTurn(deps,
    { actorId: f.actor, sessionId: f.session, requestId: input.requestId ?? randomUUID(), moduleId: input.moduleId ?? f.moduleId, stepId: 'step-0',
      coach: input.coach, text: input.text, organizeAfter: input.organizeAfter ?? true, ...(input.answer ? { answer: input.answer } : {}),
      ...(input.researchRefreshId ? { researchRefreshId: input.researchRefreshId } : {}),
      ...(input.continueOf ? { continueOf: input.continueOf } : {}), ...(input.images ? { images: input.images } : {}) },
    e => events.push(e)));
  return { events, calls };
}
// V2-5c: the research settings on top of the mentor's, and synthetic suppliers (no network, no paid call).
async function researchOn(limits?: { maxSubcallsPerRound: number; discoverSubcalls: number }, youtube = false) {
  const settings = researchSettings(true,youtube) as Record<string, { thresholds?: unknown[]; limits?: unknown }>;
  if (limits) settings.research_tools_config!.limits = limits;
  settings.billing_payg_start_thresholds!.thresholds!.push({ model: MENTOR, purpose: 'skill', typicalUsd: '0.04' },
    { model: ORGANIZER, purpose: 'attached_organizer', typicalUsd: '0.01' });
  for (const [key, value] of Object.entries(settings)) await db.query(
    'insert into system_settings(key,value) values($1,$2) on conflict(key) do update set value=excluded.value', [key, JSON.stringify(value)]);
  clearCatalogCache();
}
const vendors = (parallel: VendorCalls['parallel']): NonNullable<MentorDeps['research']> => ({ readKey: async () => 'local-synthetic',
  vendors: { parallel, tikhub: () => { throw new Error('not used'); }, firecrawl: () => { throw new Error('not used'); } } as unknown as VendorCalls });
const webResult = (over: Partial<ResearchCallResult> = {}): ResearchCallResult => ({ vendor: 'parallel', route: parallelRoute('fast'), outcome: 'ok', reason: null,
  httpStatus: 200, supplierMayCharge: true, usage: { unit: 'sku_search', units: '1' }, truncated: false, fetchedAt: new Date().toISOString(),
  items: [{ url: 'https://example.test/a', fields: { title: 'a result' }, missing: [] }], ...over });
const credits = async (actor: string) => (await db.query('select credits from profiles where id=$1', [actor])).rows[0].credits as number;

it('RUNTIME: CORE-PATH-V2 V2-5: a mentor turn opens with the draft, reads one Skill file, applies the organizer patch at close, in <= 11 round trips', async () => {
  const f = await setup();
  // 1. The host opening: no tool may be called (tool_choice none, same tools), organized, no history marker.
  const open = transport((body, n) => body.model === ORGANIZER ? organized('gen-org-' + n, JSON.stringify({ inputKind: 'answer', patches: [], notes: [] }))
    : prose('gen-open-' + n, 'Welcome. What is your goal?'));
  const opening = await turn(f, { text: 'HOST_OPEN_CURRENT_QUESTION', transport: open.fn });
  // Every mentor turn reads its step's method before the first model call: one step the page lists, named by the step title.
  expect(opening.events.map(e => e.type), JSON.stringify(opening.events)).toEqual(['opened', 'step', 'step', 'text', 'result']);
  expect(opening.events.filter(e => e.type === 'step')).toEqual([
    { type: 'step', id: 'method', tool: 'load_skill', label: 'Synthetic step 1', state: 'running' },
    { type: 'step', id: 'method', tool: 'load_skill', label: 'Synthetic step 1', state: 'done' }]);
  expect(open.bodies.map(b => b.model)).toEqual([MENTOR, ORGANIZER]);
  expect(open.bodies[0]!.tool_choice).toBe('none');
  expect(JSON.stringify(open.bodies[0]).match(/cache_control/g)).toHaveLength(2);

  // 2. A user turn: the mentor reads its step file, then answers; the organizer patches the goal field.
  const t = transport((body, n) => body.model === ORGANIZER ? organized('gen-org-' + n, patch('Sell coffee to students'))
    : body.messages.some(m => m.role === 'tool') ? prose('gen-reply-' + n, 'Good. Who buys it?')
      // A file outside this step's resources: prepared before the first call, so reading it adds no round trip.
      : toolCall('gen-read-' + n, 'read_skill_file', { path: 'references/step-2.md' }));
  const second = await turn(f, { text: 'I want to sell coffee to students', transport: t.fn });
  // The Skill file read shows on the method's own line (same id), named by the step's title, never by the file path.
  expect(second.events.map(e => e.type), JSON.stringify(second.events)).toEqual(['opened', 'step', 'step', 'step', 'step', 'text', 'result']);
  expect(second.events.filter(e => e.type === 'step')).toEqual(['running', 'done', 'running', 'done'].map(state =>
    ({ type: 'step', id: 'method', tool: 'load_skill', label: 'Synthetic step 1', state })));
  const result = second.events.at(-1) as Extract<TurnEvent, { type: 'result' }>;
  expect(JSON.parse(result.body)).toEqual({ format: 'agent-turn.v1', message: 'Good. Who buys it?', card: null });
  expect(result.kindResult).toMatchObject({ result: 'applied', fields: { 'step-0': ['goal'] } });
  expect(t.bodies.map(b => b.model)).toEqual([MENTOR, MENTOR, ORGANIZER]);
  // The Skill file came from the cache: the tool result is in the continuation request.
  expect(JSON.stringify(t.bodies[1]!.messages.at(-1))).toContain('Synthetic resource 2');
  // Three breakpoints on the request with history: SKILL.md end, system end, the last plain history message.
  expect(JSON.stringify(t.bodies[0]).match(/cache_control/g)).toHaveLength(3);
  const first = (b: { messages: Array<{ content: unknown }> }) => (b.messages[0]!.content as Array<{ text: string }>)[0]!.text;
  expect(first(t.bodies[0]!)).toBe(first(open.bodies[0]!));
  const steps = await f.steps();
  expect(steps['step-0'].information.goal).toEqual({ value: 'Sell coffee to students', status: 'provisional', nature: 'fact' });
  expect(steps['step-0'].fieldMeta.goal).toMatchObject({ source: 'capture', basis: 'user_statement' });
  // Both turns charged once each, both messages of each saved.
  // V2-8: the model and price table of each model are frozen per model id for recovery.
  const frozen = (await db.query("select policy from turns where actor_id=$1 order by id desc limit 1", [f.actor])).rows[0].policy;
  expect(Object.values(frozen.models).sort()).toEqual([ORGANIZER, MENTOR].sort());
  expect(Object.keys(frozen.pricings)).toEqual(Object.keys(frozen.models));
  // TURN-STEPS: both mentor turns (the opening one too) keep the step they showed, and a reload (the session view) reads it back on the assistant message.
  const method = [{ id: 'method', tool: 'load_skill', state: 'done', label: 'Synthetic step 1' }];
  const kept = (await db.query("select steps from turns where actor_id=$1 and kind='mentor' order by id", [f.actor])).rows.map(r => r.steps);
  expect(kept).toEqual([method, method]);
  const reloaded = (await db.query('select turn_session_view($1,$2,0) v', [f.actor, f.session])).rows[0].v;
  expect(reloaded.messages.map((m: { role: string; steps?: unknown }) => m.role === 'assistant' ? m.steps : null)).toEqual([null, method, null, method]);
  const turns = (await db.query("select kind,close_kind,charged_credits,settlement from turns where actor_id=$1 order by id", [f.actor])).rows;
  expect(turns.map(r => [r.kind, r.close_kind, r.settlement])).toEqual([['mentor', 'completed', 'done'], ['mentor', 'completed', 'done']]);
  expect(await credits(f.actor)).toBe(1000 - turns.reduce((sum, r) => sum + r.charged_credits, 0));
  expect((await db.query('select role,content from session_messages where session_id=$1 order by seq', [f.session])).rows.map(r => r.role))
    .toEqual(['user', 'assistant', 'user', 'assistant']);
  // The budget (plan 3.1): the turn's own <= 11 (open, three calls of three writes, close); plus the fixed 2 per request.
  const own = second.calls.filter(c => c.startsWith('rpc/turn_')), fixed = second.calls.filter(c => !c.startsWith('rpc/turn_'));
  console.log('CORE-PATH-V2 mentor round trips', JSON.stringify({ total: second.calls.length, own: own.length, fixed: fixed.length,
    calls: second.calls }));
  expect(own).toEqual(['rpc/turn_open', ...Array(3).fill(['rpc/turn_call_begin', 'rpc/turn_call_identity', 'rpc/turn_call_record']).flat(),
    'rpc/turn_close']);
  expect(own.length).toBeLessThanOrEqual(11);
  expect([...fixed].sort()).toEqual(['rpc/catalog_versions_snapshot', 'rpc/mentor_turn_prepare', 'rpc/platform_secret_read']);
});

it('RUNTIME: CORE-PATH-V2 V2-5: a grounded choice card ends the reply and is saved as the agent-turn card', async () => {
  const f = await setup();
  const t = transport((body, n) => body.model === ORGANIZER ? organized('gen-org-' + n, JSON.stringify({ inputKind: 'answer', patches: [], notes: [] }))
    : toolCall('gen-card-' + n, 'ask_question', { intent: 'grounded_comparison', requestQuote: 'coffee or tea',
      basisQuotes: ['coffee or tea'], question: 'Which one first?', options: [{ text: 'Coffee', reason: 'You named it first' },
        { text: 'Tea', reason: 'Fewer rivals' }], recommended: 0 }));
  const out = await turn(f, { text: 'Should I start with coffee or tea?', transport: t.fn });
  const result = out.events.at(-1) as Extract<TurnEvent, { type: 'result' }>;
  expect(result.type, JSON.stringify(out.events)).toBe('result');
  expect(JSON.parse(result.body).card).toMatchObject({ question: 'Which one first?', options: ['Coffee', 'Tea'], recommended: 0 });
  expect(t.bodies.map(b => b.model)).toEqual([MENTOR, ORGANIZER]);
});

// Owner 2026-11-27 option C: the host's fixed question gets its card from code, never from the model calling the card tool. The
// synthetic step's one required field is goal, a list field (fixedQuestions.ts). The conversation's first opening (MASTER_PLAN §3
// item 1) shows none; an answered question is not asked again; a field the user answers in passing gets no card. An opening's
// organizer output without inputKind (pay2 turn 6874) is still not refused.
it('RUNTIME: Owner 2026-11-27 option C: a list question gets the host\'s card without any tool call; first opening and answers none', async () => {
  const f = await setup();
  const goal = '你做这个账号，最希望它最后带来什么？';
  const empty = JSON.stringify({ inputKind: 'answer', patches: [], notes: [] });
  const resultOf = (out: { events: TurnEvent[] }) => {
    const result = out.events.at(-1) as Extract<TurnEvent, { type: 'result' }>;
    expect(result.type, JSON.stringify(out.events)).toBe('result');
    return result;
  };
  const userMessage = (b: { messages: Array<{ role: string; content: unknown }> }) => String(b.messages.at(-1)!.content);
  // 1. The first opening: tool_choice none, no card, though goal is empty; its organizer output lacks inputKind.
  const first = transport((body, n) => body.model === ORGANIZER ? organized('gen-org-' + n, JSON.stringify({ format: 'v2', patches: [], notes: [] }))
    : prose('gen-open-' + n, 'Welcome. ' + goal));
  const one = resultOf(await turn(f, { text: 'HOST_OPEN_CURRENT_QUESTION', transport: first.fn }));
  expect(first.bodies[0]!.tool_choice).toBe('none');
  expect(userMessage(first.bodies[0]!)).not.toContain('fixedQuestion');
  expect(JSON.parse(one.body).card).toBeNull();
  expect(['applied', 'suggested']).toContain((one.kindResult as { result?: string }).result);
  // 2. The user speaks without answering it: the coach is told the question, writes prose only, and the host shows the card.
  const asked = transport((body, n) => body.model === ORGANIZER ? organized('gen-org-' + n, empty)
    : prose('gen-reply-' + n, '记下了，你在周末教皮具。' + goal));
  const two = resultOf(await turn(f, { text: 'I teach leather craft on weekends', transport: asked.fn }));
  expect(asked.bodies.filter(b => b.model === MENTOR).map(userMessage).join('')).toContain('fixedQuestion');
  expect(JSON.parse(two.body).card).toEqual({ question: goal, options: ['每月多份零花钱', '给生意带客户', '慢慢做成主业', '卖课程或产品', '先试试适不适合'],
    recommended: null, message: '记下了，你在周末教皮具。' + goal, recommendationReason: null });
  // 3. The user picks an option: those are the words of the turn, and the question is not asked again.
  const cardSeq = (await db.query("select seq from session_messages where session_id=$1 and role='assistant' order by seq desc limit 1",
    [f.session])).rows[0].seq;
  const answer = transport((body, n) => body.model === ORGANIZER ? organized('gen-org-' + n, empty) : prose('gen-reply-' + n, '好的，给生意带客户。'));
  const three = resultOf(await turn(f, { text: '给生意带客户', transport: answer.fn, answer: { sourceSeq: cardSeq, optionIndex: 1 } }));
  expect((await db.query("select content from session_messages where session_id=$1 and role='user' order by seq desc limit 1",
    [f.session])).rows[0].content).toBe('给生意带客户');
  expect(answer.bodies.filter(b => b.model === MENTOR).map(userMessage).join('')).not.toContain('fixedQuestion');
  expect(JSON.parse(three.body).card).toBeNull();
});

it('RUNTIME: Owner 2026-11-27 option C: a list field the user answers in passing in the same turn gets no card', async () => {
  const f = await setup();
  const open = transport((body, n) => body.model === ORGANIZER ? organized('gen-org-' + n, JSON.stringify({ inputKind: 'answer', patches: [], notes: [] }))
    : prose('gen-open-' + n, 'Welcome.'));
  await turn(f, { text: 'HOST_OPEN_CURRENT_QUESTION', transport: open.fn });
  const t = transport((body, n) => body.model === ORGANIZER ? organized('gen-org-' + n, patch('Customers for my studio'))
    : prose('gen-reply-' + n, 'Noted: customers for your studio.'));
  const out = await turn(f, { text: 'I want customers for my studio', transport: t.fn });
  const result = out.events.at(-1) as Extract<TurnEvent, { type: 'result' }>;
  expect(result.type, JSON.stringify(out.events)).toBe('result');
  expect(JSON.parse(result.body).card).toBeNull();
  expect(result.kindResult).toMatchObject({ result: 'applied', fields: { 'step-0': ['goal'] } });
});

// Review of #2060: a user who asks for no questions or options in this turn gets no fixed card, and the coach is not told one.
it('RUNTIME: Owner 2026-11-27 option C: a turn in which the user asks for no questions gets no fixed card', async () => {
  const f = await setup();
  const empty = JSON.stringify({ inputKind: 'answer', patches: [], notes: [] });
  const open = transport((body, n) => body.model === ORGANIZER ? organized('gen-org-' + n, empty) : prose('gen-open-' + n, 'Welcome.'));
  await turn(f, { text: 'HOST_OPEN_CURRENT_QUESTION', transport: open.fn });
  const t = transport((body, n) => body.model === ORGANIZER ? organized('gen-org-' + n, empty) : prose('gen-reply-' + n, '小红书适合做本地体验课。'));
  const out = await turn(f, { text: '先不要提问或给选项，只回答我的问题：小红书适合我吗？', transport: t.fn });
  const result = out.events.at(-1) as Extract<TurnEvent, { type: 'result' }>;
  expect(result.type, JSON.stringify(out.events)).toBe('result');
  expect(JSON.parse(result.body).card).toBeNull();
  expect(String(t.bodies.find(b => b.model === MENTOR)!.messages.at(-1)!.content)).not.toContain('fixedQuestion');
});

// Owner 2026-11-27 pay2 (third run, seq 9-10, summarised): the user answered the content direction (a personal field the host had
// as next), and the coach went on to ask the platform in prose, with no card: the host had chosen before the organizer wrote the
// answer. The coach now gets the later list questions, and the host shows the card of the one the reply asks word for word.
it('RUNTIME: Owner 2026-11-27 option C: the coach goes on to a later list field in this turn and its card is shown', async () => {
  const f = await setup({ fields: [{ id: 'track', title: '内容方向' }, { id: 'platforms', title: '想做的平台' }] });
  const empty = JSON.stringify({ inputKind: 'answer', patches: [], notes: [] });
  const open = transport((body, n) => body.model === ORGANIZER ? organized('gen-org-' + n, empty) : prose('gen-open-' + n, '你好。'));
  await turn(f, { text: 'HOST_OPEN_CURRENT_QUESTION', transport: open.fn });
  const platform = '你打算先在哪个平台做？', words = '这些内容很贴合你的目标。接下来想了解平台。\n\n**' + platform + '**';
  const t = transport((body, n) => body.model === ORGANIZER ? organized('gen-org-' + n, JSON.stringify({ inputKind: 'answer', notes: [],
    patches: [{ stepId: 'step-0', fieldId: 'track', value: '手工制作过程和成品', status: 'provisional', nature: 'fact', basis: 'user_statement' }] }))
    : prose('gen-reply-' + n, words));
  const out = await turn(f, { text: '我会拍手工制作过程和最终成品，先做图文和短视频都可以。', transport: t.fn });
  const result = out.events.at(-1) as Extract<TurnEvent, { type: 'result' }>;
  expect(result.type, JSON.stringify(out.events)).toBe('result');
  const told = String(t.bodies.find(b => b.model === MENTOR)!.messages.at(-1)!.content);
  expect(told).not.toContain('fixedQuestion');
  expect(told).toContain('laterQuestions');
  expect(told).toContain(platform);
  expect(JSON.parse(result.body).card).toMatchObject({ question: platform, options: ['小红书', '抖音', '视频号', 'B站'], recommended: null });
  expect(result.kindResult).toMatchObject({ result: 'applied', fields: { 'step-0': ['track'] } });
});

// Owner 2026-11-27 pay4 (seq 12-14, the real words): the time card was under seq 12, seq 13 answered time, filming and budget at
// once, and seq 14 asked the filming question with no card: the host had handed it over before the organizer wrote resources.
// The field whose card the user is answering is not asked about again in that turn.
it('RUNTIME: Owner 2026-11-27 option C: the turn that answers a fixed card is not handed another question of its field', async () => {
  const f = await setup({ fields: [{ id: 'resources', title: '能投入的时间、精力、预算和限制' }, { id: 'assets', title: '手上已有的条件' }] });
  const empty = JSON.stringify({ inputKind: 'answer', patches: [], notes: [] });
  const open = transport((body, n) => body.model === ORGANIZER ? organized('gen-org-' + n, empty) : prose('gen-open-' + n, '你好。'));
  await turn(f, { text: 'HOST_OPEN_CURRENT_QUESTION', transport: open.fn });
  const time = '你每周大概能拿出多少时间做账号？';
  const asked = transport((body, n) => body.model === ORGANIZER ? organized('gen-org-' + n, empty)
    : prose('gen-reply-' + n, '选小红书，我记下了。接下来要排内容节奏，所以想问你这一项：\n\n' + time));
  const card = (await turn(f, { text: '我先从小红书做起。', transport: asked.fn })).events.at(-1) as Extract<TurnEvent, { type: 'result' }>;
  expect(JSON.parse(card.body).card).toMatchObject({ question: time });
  const seq14 = '每周大概四小时，不露脸，不投广告，这三点我都记下了。\n\n接下来还差一项资源信息，我想弄清你拍内容时的实际条件：\n\n拍内容时，你能接受哪种方式？';
  const t = transport((body, n) => body.model === ORGANIZER ? organized('gen-org-' + n, JSON.stringify({ inputKind: 'answer', notes: [],
    patches: [{ stepId: 'step-0', fieldId: 'resources', value: '每周大概4小时；不露脸；不投广告。', status: 'provisional', nature: 'fact',
      basis: 'user_statement' }] })) : prose('gen-reply-' + n, seq14));
  const out = await turn(f, { text: '每周大概四小时，不露脸，不投广告。', transport: t.fn });
  const result = out.events.at(-1) as Extract<TurnEvent, { type: 'result' }>;
  expect(result.type, JSON.stringify(out.events)).toBe('result');
  const told = String(t.bodies.find(b => b.model === MENTOR)!.messages.at(-1)!.content);
  expect(told).not.toContain('fixedQuestion');
  expect(told).not.toContain('laterQuestions');
  expect(told).not.toContain('拍内容时，你能接受哪种方式？');
  expect(result.kindResult).toMatchObject({ result: 'applied', fields: { 'step-0': ['resources'] } });
});

// Owner 2026-11-27 pay2 (second run, seq 18-22) and review of #2059: once a reply of the step asked for the confirmation card, a
// sentence asking again is dropped from what is shown, what is saved, what a reload reads and what the organizer reads.
it('RUNTIME: Owner 2026-11-27: a repeated request for the confirmation card is not saved, reloaded or organized', async () => {
  const f = await setup();
  const asks = '请看一下左侧内容。没问题的话，点一下聊天里的确认卡片。';
  const first = transport((body, n) => body.model === ORGANIZER ? organized('gen-org-' + n, patch('Leather craft classes'))
    : prose('gen-reply-' + n, '记下了。' + asks));
  await turn(f, { text: 'I teach leather craft on weekends', transport: first.fn });
  const again = '场地先看按次预约的共享空间。\n\n第一步的确认卡片还在聊天里。你核对完左侧内容，没问题的话点一下卡片就行。';
  const second = transport((body, n) => body.model === ORGANIZER ? organized('gen-org-' + n, JSON.stringify({ inputKind: 'answer', patches: [], notes: [] }))
    : prose('gen-reply-' + n, '这条补充我记下了。' + again));
  const out = await turn(f, { text: '再补一条：场地我会先看按次预约的共享空间。', transport: second.fn });
  const result = out.events.at(-1) as Extract<TurnEvent, { type: 'result' }>;
  expect(result.type, JSON.stringify(out.events)).toBe('result');
  const shown = out.events.filter(e => e.type === 'text').map(e => (e as { delta: string }).delta).join('');
  for (const text of [shown, JSON.parse(result.body).message]) {
    expect(text).toContain('场地先看按次预约的共享空间。');
    expect(text).not.toContain('确认卡片');
    expect(text).not.toContain('点一下卡片');
  }
  // Saved, then read back as a reload does.
  const saved = (await db.query("select content from session_messages where session_id=$1 and role='assistant' order by seq", [f.session])).rows;
  expect(saved[0].content).toContain('确认卡片');
  expect(saved[1].content).not.toContain('确认卡片');
  const reloaded = (await db.query('select turn_session_view($1,$2,0) v', [f.actor, f.session])).rows[0].v;
  const last = reloaded.messages.filter((m: { role: string }) => m.role === 'assistant').at(-1);
  expect(JSON.stringify(last)).toContain('场地先看按次预约的共享空间');
  expect(JSON.stringify(last)).not.toContain('确认卡片');
  expect(JSON.stringify(second.bodies.find(b => b.model === ORGANIZER)!.messages)).not.toContain('确认卡片');
});

// Owner 2026-11-28 (I, pay4 seq 28/30/32): once a reply of the step asked the user to open the benchmark accounts and check them,
// a sentence asking again is dropped from what is shown and saved.
it('RUNTIME: Owner 2026-11-28: a second request to open the accounts and check them is not shown or saved', async () => {
  const f = await setup();
  const quiet = JSON.stringify({ inputKind: 'answer', patches: [], notes: [] });
  const seq28 = '你可以点开这几个账号主页看一眼，告诉我哪几个是杭州本地、做皮具手作体验课的。';
  const first = transport((body, n) => body.model === ORGANIZER ? organized('gen-org-' + n, quiet)
    : prose('gen-reply-' + n, '数据合格的有 4 个。' + seq28));
  await turn(f, { text: '我选好了对标账号', transport: first.fn });
  const seq32 = '最稳妥的做法是：你点开账号主页，看一眼简介和近期作品，再告诉我哪几个是杭州本地、做体验课的。';
  const second = transport((body, n) => body.model === ORGANIZER ? organized('gen-org-' + n, quiet)
    : prose('gen-reply-' + n, '这 4 个账号的身份还没核实。\n' + seq32 + '\n看不出来，我就在结论里保留"身份未核实"这一条。'));
  const out = await turn(f, { text: '单看账号名，我不能确认它们是不是杭州皮具手作体验课。', transport: second.fn });
  const result = out.events.at(-1) as Extract<TurnEvent, { type: 'result' }>;
  expect(result.type, JSON.stringify(out.events)).toBe('result');
  const shown = out.events.filter(e => e.type === 'text').map(e => (e as { delta: string }).delta).join('');
  const saved = (await db.query("select content from session_messages where session_id=$1 and role='assistant' order by seq", [f.session])).rows;
  expect(saved[0].content).toContain('点开这几个账号主页');
  for (const text of [shown, JSON.parse(result.body).message, saved[1].content]) {
    expect(text).toContain('身份还没核实');
    expect(text).toContain('身份未核实');
    expect(text).not.toContain('点开');
  }
});

// Review of #2063: a reply that is nothing but the repeated request says what stays unverified, never the request itself.
it('RUNTIME: Owner 2026-11-28: a reply that only asks again to check the accounts says they stay unverified', async () => {
  const f = await setup();
  const quiet = JSON.stringify({ inputKind: 'answer', patches: [], notes: [] });
  const first = transport((body, n) => body.model === ORGANIZER ? organized('gen-org-' + n, quiet)
    : prose('gen-reply-' + n, '你可以点开这几个账号主页看一眼，告诉我哪几个是杭州本地的。'));
  await turn(f, { text: '我选好了对标账号', transport: first.fn });
  const second = transport((body, n) => body.model === ORGANIZER ? organized('gen-org-' + n, quiet)
    : prose('gen-reply-' + n, '你可以点开账号主页，看一眼简介。'));
  const out = await turn(f, { text: '我看不出来。', transport: second.fn });
  const result = out.events.at(-1) as Extract<TurnEvent, { type: 'result' }>;
  expect(result.type, JSON.stringify(out.events)).toBe('result');
  const shown = out.events.filter(e => e.type === 'text').map(e => (e as { delta: string }).delta).join('');
  const saved = (await db.query("select content from session_messages where session_id=$1 and role='assistant' order by seq", [f.session])).rows;
  for (const text of [shown, JSON.parse(result.body).message, JSON.parse(saved[1].content).message]) {
    expect(text).toBe('没能核实的账号，我会在结论里标成"未核实"。');
  }
  expect(JSON.stringify(second.bodies.find(b => b.model === ORGANIZER)!.messages)).not.toContain('点开账号主页');
});

// Owner 2026-11-28 (J, pay4 seq 20/22): on the benchmark step the keyword card waits for the question which kind of account to learn
// from; the coach's call is refused with the host's text and no card is made.
it('RUNTIME: Owner 2026-11-28: no keyword card before the question which kind of account to learn from', async () => {
  const f = await setup({ benchmarkStep: true });
  await researchOn();
  const t = transport((body, n) => body.model === ORGANIZER ? organized('gen-org-' + n, JSON.stringify({ inputKind: 'answer', patches: [], notes: [] }))
    : n === 1 ? toolCall('gen-reply-1', 'propose_keywords', { platform: 'tiktok', keywords: ['杭州皮具手作', '皮具体验课', '皮革DIY'] })
      : prose('gen-reply-' + n, '先选想参考哪一类账号。'));
  const out = await turn(f, { text: '我没有对标账号，请按杭州本地皮具手作体验课的方向找。', transport: t.fn, research: tiktokVendors() });
  expect(out.events.at(-1)?.type, JSON.stringify(out.events)).toBe('result');
  expect(out.events.some(e => e.type === 'research_card')).toBe(false);
  expect(JSON.stringify(t.bodies.filter(b => b.model === MENTOR)[1]!.messages)).toContain('KEYWORDS_NOT_YET');
  const listed = await rest().rpc('research_user_cards', { a: f.actor, s: f.session });
  expect(listed.data).toEqual([]);
});

it('RUNTIME: CORE-PATH-V2 V2-5: a module the draft is not bound to is refused before anything is frozen or sent', async () => {
  const f = await setup();
  const other = randomUUID();
  await db.query("insert into modules(id,title,skill_id,model_id,active) select $1,'other',skill_id,model_id,true from modules where id=$2",
    [other, f.moduleId]);
  const t = transport(() => { throw new Error('nothing may be sent'); });
  const out = await turn(f, { text: 'Hello', transport: t.fn, moduleId: other });
  expect(out.events).toEqual([{ type: 'error', code: 'TURN_MENTOR_DENIED' }]);
  expect(t.bodies).toEqual([]);
  expect(await credits(f.actor)).toBe(1000);
  expect((await db.query('select count(*)::int n from turns where actor_id=$1', [f.actor])).rows[0].n).toBe(0);
});

it('RUNTIME: CORE-PATH-V2 V2-5: an organizer reply that is not a patch object keeps the reply and records invalid_output', async () => {
  const f = await setup();
  const t = transport((body, n) => body.model === ORGANIZER ? organized('gen-org-' + n, 'not json')
    : prose('gen-reply-' + n, 'Noted.'));
  const out = await turn(f, { text: 'My goal is coffee', transport: t.fn });
  const result = out.events.at(-1) as Extract<TurnEvent, { type: 'result' }>;
  expect(result.kindResult).toMatchObject({ result: 'invalid_output' });
  expect((await f.steps())['step-0'].information?.goal?.value ?? '').toBe('');
  expect((await db.query("select close_kind from turns where actor_id=$1", [f.actor])).rows).toEqual([{ close_kind: 'completed' }]);
});

it('RUNTIME: CORE-PATH-V2 V2-5: a checklist edited while the turn runs turns the organizer patch into a suggestion, never an overwrite', async () => {
  const f = await setup();
  const t = transport(async (body, n) => {
    if (body.model !== ORGANIZER) return prose('gen-reply-' + n, 'Noted.');
    // The user saves the step by hand while the organizer runs (opc_information bumps the step version).
    await db.query(`update artifact_rounds r set steps=jsonb_set(r.steps,'{step-0,version}',to_jsonb((r.steps->'step-0'->>'version')::int+1))
      from opc_drafts d where d.round_id=r.id and d.draft_id=$1`, [f.draftId]);
    return organized('gen-org-' + n, patch('Sell coffee to students'));
  });
  const out = await turn(f, { text: 'I want to sell coffee to students', transport: t.fn });
  const result = out.events.at(-1) as Extract<TurnEvent, { type: 'result' }>;
  expect(result.kindResult, JSON.stringify(out.events)).toMatchObject({ result: 'suggested' });
  const steps = await f.steps();
  expect(steps['step-0'].information?.goal?.value ?? '').toBe('');
  expect(steps['step-0'].fieldMeta.goal.suggestion).toMatchObject({ value: 'Sell coffee to students', basis: 'user_statement' });
  // The next turn's organizer is shown that suggestion (and only it sees its content); withdrawing it is applied.
  const next = transport((body, n) => body.model !== ORGANIZER ? prose('gen-reply-' + n, 'Understood.')
    : organized('gen-org-' + n, JSON.stringify({ inputKind: 'answer', patches: [], notes: [], withdrawals: [{ stepId: 'step-0', fieldId: 'goal' }] })));
  const again = await turn(f, { text: 'Forget that suggestion, it is wrong', transport: next.fn });
  const shown = JSON.stringify(next.bodies.find(b => b.model === ORGANIZER)!.messages);
  expect(shown).toContain('pendingSuggestion');
  expect(shown).toContain('Sell coffee to students');
  expect(JSON.stringify(next.bodies.find(b => b.model === MENTOR)!.messages)).not.toContain('Sell coffee to students');
  expect((again.events.at(-1) as Extract<TurnEvent, { type: 'result' }>).kindResult).toMatchObject({ withdrawn: { 'step-0': ['goal'] } });
  const after = (await f.steps())['step-0'].fieldMeta.goal;
  expect(after.suggestion).toBeUndefined();
  expect(after.withdrawnSuggestion).toMatchObject({ value: 'Sell coffee to students' });
});

it('RUNTIME: a user-supplied bio survives a mentor turn, checklist confirmation and report rendering verbatim', async () => {
  const f = await setup({ fields: [{ id: 'profile_kit', title: '账号三件套' }] });
  const bio = '只用这段原文。\n\n' + '重复的  空格。'.repeat(37) + '\n- 留住结尾。';
  const reply = transport((body, n) => body.model !== ORGANIZER ? prose('gen-reply-' + n, '收到。')
    : organized('gen-org-' + n, JSON.stringify({ inputKind: 'answer', notes: [], patches: [],
      finalCopy: [{ key: 'bio', start: '只用这段原文', end: '留住结尾。' }] })));
  await turn(f, { text: '我重新写了。\n' + bio + '\n用这个版本做简介。', transport: reply.fn });
  const read = async () => (await f.steps())['step-0'];
  const captured = await read();
  const value = captured.information.profile_kit.value;
  expect(value).toBe('【简介定稿】' + bio + '【完】');
  await opcService(f.user, f.admin).information({ draftId: f.draftId, requestId: randomUUID(), stepId: 'step-0',
    expectedVersion: captured.version, values: { profile_kit: { value, status: 'confirmed', nature: 'decision' } } });
  const ids = (await db.query('select project_id, round_id from opc_drafts where draft_id=$1', [f.draftId])).rows[0];
  const target = { projectId: ids.project_id, roundId: ids.round_id, stepId: 'step-0' };
  const workbench = workbenchService(f.user, f.admin);
  const edited = await read();
  await workbench.execute({ ...target, action: 'save', requestId: randomUUID(), expectedVersion: edited.version,
    body: '账号三件套\n' + edited.information.profile_kit.value, evidenceIds: [] });
  const ready = await read();
  await workbench.execute({ ...target, action: 'confirm', requestId: randomUUID(), expectedVersion: ready.version,
    expectedReviewVersion: ready.reviewVersion });
  const confirmed = await read();
  expect(confirmed.valid).toBe(true);
  const rendered = applyConfirmedCopy('## 账号三件套\n建议。', JSON.stringify([{ body: confirmed.body }]));
  expect(rendered.complete).toBe(true);
  expect(parseReportBody(rendered.body).data?.data.accountKit?.bio).toBe(bio);
});

it('RUNTIME: CORE-PATH-V2 V2-12: a confirmation card from before a mentor turn changed the step is refused, and confirmed content stays after a later patch', async () => {
  const f = await setup(), service = opcService(f.user, f.admin), workbench = workbenchService(f.user, f.admin);
  const ids = (await db.query('select project_id, round_id from opc_drafts where draft_id=$1', [f.draftId])).rows[0] as { project_id: string; round_id: string };
  const tuple = (value: string, status: string, nature: string) => ({ value, status, nature });
  const read = async () => (await f.steps())['step-0'];
  const saveInfo = async (values: Record<string, unknown>) => { const s = await read();
    await service.information({ draftId: f.draftId, requestId: randomUUID(), stepId: 'step-0', expectedVersion: s.version,
      values: { ...s.information, ...values } }); return read(); };
  const saveBody = async (body: string) => { const s = await read();
    await workbench.execute({ action: 'save', projectId: ids.project_id, roundId: ids.round_id, requestId: randomUUID(), stepId: 'step-0',
      expectedVersion: s.version, body, evidenceIds: [] }); return read(); };
  const confirm = (card: { version: number; reviewVersion: number }, requestId = randomUUID()) => workbench.execute({ action: 'confirm',
    projectId: ids.project_id, roundId: ids.round_id, requestId, stepId: 'step-0', expectedVersion: card.version,
    expectedReviewVersion: card.reviewVersion });
  const organizing = (patches: unknown[]) => transport((body, n) => body.model !== ORGANIZER ? prose('gen-reply-' + n, 'Noted.')
    : organized('gen-org-' + n, JSON.stringify({ inputKind: 'answer', notes: [], patches })));
  // Every field starts empty and untouched, so a later organizer patch on a field the user never saved is applied, not only suggested.
  await db.query(`update artifact_rounds r set steps=(select jsonb_object_agg(s.key,
    s.value || jsonb_build_object('information',(select jsonb_object_agg(f->>'id',
      jsonb_build_object('value','','status','unknown','nature','unknown'))
      from jsonb_array_elements(r.workflow->'steps') w,jsonb_array_elements(w->'information') f where w->>'id'=s.key)))
    from jsonb_each(r.steps) s) where r.id=$1`, [ids.round_id]);
  await saveInfo({ goal: tuple('user selected value', 'confirmed', 'fact') });
  const before = await saveBody('Original ready body');
  // A mentor turn organizes a new value into the same step after the card was shown.
  const other = organizing([{ stepId: 'step-0', fieldId: 'other', value: 'new other', status: 'provisional', nature: 'fact', basis: 'user_statement' }]);
  await turn(f, { text: 'something else', transport: other.fn });
  const changed = await read();
  expect(changed.information.other?.value, JSON.stringify({ before, changed })).toBe('new other');
  expect(changed.version).toBeGreaterThan(before.version);
  await expect(confirm(before)).rejects.toThrow('ARTIFACT_REVIEW_REQUIRED');
  // Seen again, the step confirms once (a repeat of the same request is the same confirmation), and a later patch stays a suggestion.
  await saveInfo({ goal: tuple('user selected value', 'confirmed', 'fact') });
  const ready = await saveBody('Confirmed user selected value');
  const requestId = randomUUID();
  await confirm(ready, requestId); await confirm(ready, requestId);
  const confirmed = await read(); expect(confirmed.valid).toBe(true);
  const late = organizing([{ stepId: 'step-0', fieldId: 'goal', value: 'must remain a suggestion', status: 'provisional', nature: 'fact', basis: 'user_statement' }]);
  await turn(f, { text: 'one more thing', transport: late.fn });
  const after = await read();
  expect(after.information).toEqual(confirmed.information);
  expect(after.body).toBe(confirmed.body); expect(after.valid).toBe(true);
  expect(after.fieldMeta.goal.suggestion.value).toBe('must remain a suggestion');
});

it('RUNTIME: CORE-PATH-V2 V2-5: relation locks of turn_open for a mentor turn against a free chat (measured, plan 3.1)', async () => {
  const f = await setup();
  const policy = { q: 100, uTurnUsd: 0.1, gCredits: 60, minCredits: 10, uModelCredits: 30, historyItems: 100, inputBytes: 1000,
    limits: { model: 3, paidTools: 0, freeTools: 1, decisions: 0 }, stopLoss: { limitUsd: 1000, p: 8, poolSize: 8, uFastUsd: 1, uBigUsd: 5 },
    mentor: { moduleId: f.moduleId, stepId: 'step-0' } };
  const locks = async (kind: string) => {
    await db.query('begin');
    try {
      await db.query('select turn_open($1,$2,$3,$4,$5)', [f.actor, f.session, randomUUID(), kind, JSON.stringify(policy)]);
      return (await db.query(`select c.relname n from pg_locks l join pg_class c on c.oid=l.relation
        where l.pid=pg_backend_pid() and l.locktype='relation' and c.relkind in ('r','p') order by 1`)).rows.map(r => r.n as string);
    } finally { await db.query('rollback'); }
  };
  // Tables only (indexes and TOAST follow them); the mentor's extra tables are the draft context it reads.
  const chat = await locks('chat'), mentor = await locks('mentor');
  console.log('CORE-PATH-V2 turn_open table locks', JSON.stringify({ chat: chat.length, mentor: mentor.length,
    mentorExtra: mentor.filter(t => !chat.includes(t)) }));
  expect(mentor.length).toBeGreaterThanOrEqual(chat.length);
});

it('RUNTIME: CORE-PATH-V2 V2-5: a business archived while the turn runs gets no checklist write; the turn still settles', async () => {
  const f = await setup();
  let business = (await db.query("select opc_target_business($1, jsonb_build_object('draftId',$2::text)) v", [f.actor, f.draftId])).rows[0].v;
  if (!business) {
    business = randomUUID();
    await db.query("insert into opc_businesses(id,actor_id,name) values($1,$2,'Coffee')", [business, f.actor]);
    await db.query('insert into opc_draft_businesses(draft_id,business_id) values($1,$2)', [f.draftId, business]);
  }
  const t = transport(async (body, n) => {
    if (body.model !== ORGANIZER) return prose('gen-reply-' + n, 'Noted.');
    await db.query('update opc_businesses set archived_at=now() where id=$1', [business]);
    return organized('gen-org-' + n, patch('Sell coffee to students'));
  });
  const out = await turn(f, { text: 'I want to sell coffee to students', transport: t.fn });
  const result = out.events.at(-1) as Extract<TurnEvent, { type: 'result' }>;
  expect(result.kindResult, JSON.stringify(out.events)).toEqual({ result: 'archived' });
  expect((await f.steps())['step-0'].information?.goal?.value ?? '').toBe('');
  expect((await db.query('select close_kind,settlement from turns where actor_id=$1', [f.actor])).rows)
    .toEqual([{ close_kind: 'completed', settlement: 'done' }]);
});

it('RUNTIME: BILL-ACTUAL: a mentor turn has no start threshold; a balance below its first call opens nothing and sends nothing', async () => {
  // Owner 12-08: no fixed start threshold; the open asks only for what the first call needs at least (a sentence or two of the reply).
  const f = await setup();
  const t = transport(() => { throw new Error('nothing may be sent'); });
  await db.query('update profiles set credits=0 where id=$1', [f.actor]);
  const out = await turn(f, { text: 'Hello', transport: t.fn });
  expect(out.events).toEqual([{ type: 'error', code: 'TURN_INSUFFICIENT_CREDITS' }]);
  expect(t.bodies).toEqual([]);
  expect((await db.query('select count(*)::int n from turns where actor_id=$1', [f.actor])).rows[0].n).toBe(0);
  // The start-threshold setting is not read any more: without it a turn with credits still opens.
  await db.query('update profiles set credits=1000 where id=$1', [f.actor]);
  await db.query("delete from system_settings where key='billing_payg_start_thresholds'");
  clearCatalogCache();
  const ok = transport(async (body, n) => body.model === ORGANIZER ? organized('gen-org-' + n, patch('Sell coffee to students'))
    : prose('gen-reply-' + n, 'Good. Who buys it?'));
  const opened = await turn(f, { text: 'I want to sell coffee to students', transport: ok.fn });
  expect(opened.events.at(-1), JSON.stringify(opened.events)).toMatchObject({ type: 'result' });
  const policy = (await db.query('select policy from turns where actor_id=$1', [f.actor])).rows[0].policy;
  expect(policy).toMatchObject({ billing: 'actual', overdraftCredits: 10 });
  expect(policy).not.toHaveProperty('gCredits');
});

/** BILL-ACTUAL: list prices at a real model's scale ($3 in, $15 out per million tokens; the fixtures' are far below), so that the
 * 10 credits of overdraft (the default, Owner 12-09) buy fewer output tokens than the model's limit and the balance, not the limit, ends a reply. */
async function realScalePrices(modelId: string) {
  await db.query(`update ai_models set config = jsonb_set(jsonb_set(jsonb_set(config, '{pricing,endpoints,0,base,prompt}', '"3"'),
    '{pricing,endpoints,0,base,completion}', '"15"'), '{pricing,endpoints,0,base,input_cache_write}', '"3.75"') where id = $1`, [modelId]);
  clearCatalogCache();
}

it('RUNTIME: BILL-ACTUAL: a coach reply stops where the balance ends, keeps what was shown, and goes on in the same step after a top-up', async () => {
  // 40 credits and the 10 of overdraft (the default) pay for fewer output tokens than the model's 8192 at $15 per million: the reply is cut
  // there, its shown part saved (no organizer ran) and charged by its receipt.
  const f = await setup();
  await realScalePrices(f.mentorId);
  await db.query('update profiles set credits=40 where id=$1', [f.actor]);
  const t = transport(async (body, n) => n === 1 ? cutProse('gen-cut', 'Coffee for students: the first half')
    : body.model === ORGANIZER ? organized('gen-org-' + n, patch('never')) : prose('gen-rest-' + n, ' and the rest.'));
  const first = await turn(f, { text: 'I want to sell coffee to students', transport: t.fn });
  const cutTurn = (first.events[0] as Extract<TurnEvent, { type: 'opened' }>).turnId;
  expect(first.events.at(-1), JSON.stringify(first.events)).toEqual({ type: 'error', code: 'TURN_BALANCE_CUT', turnId: cutTurn });
  expect((await db.query("select granted_output from turn_calls where turn_id=$1 and call_kind='model'", [cutTurn])).rows[0].granted_output)
    .toBeLessThan(8192);
  expect((await db.query('select close_kind,failure_code,charged_credits from turns where id=$1', [cutTurn])).rows)
    .toEqual([{ close_kind: 'completed', failure_code: 'turn_balance_cut', charged_credits: 1 }]);
  expect(t.bodies.map(b => b.model)).toEqual([MENTOR]);
  // A continuation is only itself: an organizer, an answer or a refresh with it is refused before anything opens.
  expect((await turn(f, { text: '继续', continueOf: cutTurn, transport: t.fn })).events).toEqual([{ type: 'error', code: 'TURN_CONTINUE_DENIED' }]);
  await db.query('update profiles set credits=credits+100 where id=$1', [f.actor]);
  const rest = await turn(f, { text: '继续', continueOf: cutTurn, organizeAfter: false, transport: t.fn });
  expect(rest.events.at(-1), JSON.stringify(rest.events)).toMatchObject({ type: 'result' });
  // One model call: the coach under the fixed instruction (never the button's word), no organizer, no question card.
  expect(t.bodies.map(b => b.model)).toEqual([MENTOR, MENTOR]);
  const sent = JSON.stringify(t.bodies[1]!.messages);
  expect(sent).toContain('the first half');
  expect(JSON.stringify(t.bodies[1]!.messages.at(-1))).toContain('Continue it exactly from where it stopped');
  expect(JSON.stringify(t.bodies[1]!.messages.at(-1))).not.toContain('继续');
  expect(JSON.stringify(t.bodies[1]!.tools ?? [])).not.toContain(ASK_QUESTION_TOOL);
  // Only the coach's continuation is saved, in the same step; the cut part is not charged again.
  const saved = (await db.query('select role,content from session_messages where session_id=$1 order by seq', [f.session])).rows;
  expect(saved.map(r => r.role)).toEqual(['user', 'assistant', 'assistant']);
  expect(saved[2].content).toContain('and the rest.');
  expect(saved[2].content).toContain('step-0');
  const view = (await db.query('select turn_session_view($1,$2,0) v', [f.actor, f.session])).rows[0].v;
  expect(view.messages.map((m: { balanceCut: unknown }) => m.balanceCut)).toEqual([null, true, false]);
});

it('RUNTIME: BILL-ACTUAL: under a tight input bound a coach continuation still sends the reply it goes on from', async () => {
  // #2116 round 8 step 16: under Opus's 90000-byte bound and a real Skill, the room kept for a question card and a Skill file read
  // left no history, and the coach was asked to go on from a reply it never saw. A continuation may call no tool and keeps no room
  // for one's result: about 3 kB of room is left here, far less than those reserves, and the cut reply still goes out.
  const f = await setup();
  await realScalePrices(f.mentorId);
  await db.query('update profiles set credits=40 where id=$1', [f.actor]);
  const t = transport(async (_body, n) => n === 1 ? cutProse('gen-cut', 'Coffee for students: THE FIRST HALF')
    : prose('gen-rest-' + n, ' and the rest.'));
  const first = await turn(f, { text: 'I want to sell coffee to students', transport: t.fn });
  const cutTurn = (first.events[0] as Extract<TurnEvent, { type: 'opened' }>).turnId;
  expect(first.events.at(-1), JSON.stringify(first.events)).toEqual({ type: 'error', code: 'TURN_BALANCE_CUT', turnId: cutTurn });
  const opened = t.bodies[0]!.messages as unknown[];
  const fixed = Buffer.byteLength(JSON.stringify(opened[0])) + Buffer.byteLength(JSON.stringify(opened.at(-1)));
  const prior = (await db.query("select value from system_settings where key='runtime_purpose_budgets'")).rows[0]?.value;
  try {
    await db.query(`insert into system_settings(key,value) values('runtime_purpose_budgets',$1)
      on conflict(key) do update set value=excluded.value`, [JSON.stringify({ version: 2,
      interactive: { inputBytes: fixed + 8192 + 256 + 3000, historyItems: 100 }, organize: { inputBytes: 112000, historyItems: 100 },
      report: { inputBytes: 196608, historyItems: 100 } })]);
    clearCatalogCache();
    await db.query('update profiles set credits=credits+100 where id=$1', [f.actor]);
    const rest = await turn(f, { text: '继续', continueOf: cutTurn, organizeAfter: false, transport: t.fn });
    expect(rest.events.at(-1), JSON.stringify(rest.events)).toMatchObject({ type: 'result' });
    const sent = t.bodies[1]!.messages as Array<{ role: string }>;
    expect(sent.at(-2)?.role).toBe('assistant');
    expect(JSON.stringify(sent.at(-2))).toContain('THE FIRST HALF');
    expect(JSON.stringify(sent.at(-1))).toContain('Continue it exactly from where it stopped');
    // It may call no tool, so it kept no room for a card or a Skill file's result.
    expect(t.bodies[1]!.tool_choice).toBe('none');
  } finally {
    if (prior === undefined) await db.query("delete from system_settings where key='runtime_purpose_budgets'");
    else await db.query("update system_settings set value=$1 where key='runtime_purpose_budgets'", [prior]);
    clearCatalogCache();
  }
});

it('RUNTIME: BILL-ACTUAL: a cut reply on the benchmark step goes on after a top-up without its research tools', async () => {
  // A continuation only finishes the cut text: it runs no tool, so the benchmark step's tool check does not refuse it.
  const f = await setup({ benchmarkStep: true });
  await researchOn();
  await realScalePrices(f.mentorId);
  await db.query('update profiles set credits=40 where id=$1', [f.actor]);
  const t = transport(async (body, n) => n === 1 ? cutProse('gen-cut', 'Accounts to learn from: the first half')
    : body.model === ORGANIZER ? organized('gen-org-' + n, patch('never')) : prose('gen-rest-' + n, ' and the rest.'));
  const first = await turn(f, { text: 'Find accounts to learn from', transport: t.fn, research: tiktokVendors() });
  const cutTurn = (first.events[0] as Extract<TurnEvent, { type: 'opened' }>).turnId;
  expect(first.events.at(-1), JSON.stringify(first.events)).toEqual({ type: 'error', code: 'TURN_BALANCE_CUT', turnId: cutTurn });
  await db.query('update profiles set credits=credits+100 where id=$1', [f.actor]);
  const rest = await turn(f, { text: '继续', continueOf: cutTurn, organizeAfter: false, transport: t.fn, research: tiktokVendors() });
  expect(rest.events.at(-1), JSON.stringify(rest.events)).toMatchObject({ type: 'result' });
  expect(t.bodies.map(b => b.model)).toEqual([MENTOR, MENTOR]);
  // Only the Skill's own read-only file tool, which it may not call: no research or benchmark tool was offered.
  expect((t.bodies[1]!.tools ?? []).map(tool => (tool as { function: { name: string } }).function.name)).toEqual(['read_skill_file']);
  expect(t.bodies[1]!.tool_choice).toBe('none');
  expect((t.bodies[0]!.tools ?? []).length).toBeGreaterThan(1);
});

it('RUNTIME: CORE-PATH-V2 V2-5: the one-switch pause refuses before anything opens; a call limit at the reply sends nothing and refunds', async () => {
  const f = await setup();
  const t = transport(() => { throw new Error('nothing may be sent'); });
  const paused = await turn(f, { text: 'Hello', transport: t.fn,
    newWork: { message: async () => ({ ok: false, reason: 'paused', retryAfter: 60 }), calls: admit } });
  expect(paused.events).toEqual([{ type: 'error', code: 'TURN_NEW_CALLS_PAUSED' }]);
  expect((await db.query('select count(*)::int n from turns where actor_id=$1', [f.actor])).rows[0].n).toBe(0);
  const limited = await turn(f, { text: 'Hello', transport: t.fn,
    newWork: { message: admit, calls: async () => ({ ok: false, reason: 'call_limited', retryAfter: 3600, window: 'day' }) } });
  expect(limited.events.at(-1)).toMatchObject({ type: 'error', code: 'TURN_RATE_LIMITED' });
  expect(t.bodies).toEqual([]);
  expect((await db.query('select count(*)::int n from turn_calls c join turns t on t.id=c.turn_id and t.actor_id=c.actor_id where t.actor_id=$1',
    [f.actor])).rows[0].n).toBe(0);
  expect(await credits(f.actor)).toBe(1000);
});

it('RUNTIME: CORE-PATH-V2 V2-5: an organizer the remaining freeze cannot start pauses the turn (waiting for credits), never closes it', async () => {
  const f = await setup();
  // The balance run out, made deterministic: while the reply streams, this turn's freeze and the balance are set to nothing left, so
  // the organizer's turn_call_begin has nothing to top up from, finds the freeze below min(G_org, L) and pauses the turn.
  const t = transport(async (body, n) => {
    if (body.model === ORGANIZER) return organized('gen-org-' + n, patch('Sell coffee to students'));
    await db.query("update turns set reserved_credits=0 where actor_id=$1 and state='running'", [f.actor]);
    await db.query('update profiles set credits=0 where id=$1', [f.actor]); // nothing left to top up from (Owner 11-01)
    return prose('gen-reply-' + n, 'Good. Who buys it?');
  });
  const out = await turn(f, { text: 'I want to sell coffee to students', transport: t.fn });
  expect(out.events.at(-1), JSON.stringify(out.events)).toMatchObject({ type: 'error', code: 'TURN_PAUSED_FOR_CREDITS' });
  expect(t.bodies.map(b => b.model)).toEqual([MENTOR]);
  expect((await db.query('select state,pause_reason,close_kind from turns where actor_id=$1', [f.actor])).rows)
    .toEqual([{ state: 'paused', pause_reason: 'waiting_credits', close_kind: null }]);
  expect((await f.steps())['step-0'].information?.goal?.value ?? '').toBe('');
});

it('RUNTIME: CORE-PATH-V2 2.5.1: the stop-loss refusing the organizer closes the turn failed with everything refunded', async () => {
  const f = await setup();
  const before = (await db.query('select credits from profiles where id=$1', [f.actor])).rows[0].credits;
  // The day's limit reached while the reply streams: the organizer's bound is no longer covered and its top-up is refused.
  const t = transport(async (body, n) => {
    if (body.model === ORGANIZER) return organized('gen-org-' + n, patch('Sell coffee to students'));
    await db.query("update turns set reserved_usd=0 where actor_id=$1 and state='running'", [f.actor]);
    await db.query('update daily_spend set spent_usd=spent_usd+2000');
    return prose('gen-reply-' + n, 'Good. Who buys it?');
  });
  const out = await turn(f, { text: 'I want to sell coffee to students', transport: t.fn });
  await db.query('update daily_spend set spent_usd=greatest(spent_usd-2000,0)');
  expect(out.events.at(-1), JSON.stringify(out.events)).toMatchObject({ type: 'error', code: 'STOP_LOSS_REACHED' });
  expect(t.bodies.map(b => b.model)).toEqual([MENTOR]);
  expect((await db.query('select state,close_kind,charged_credits from turns where actor_id=$1', [f.actor])).rows)
    .toEqual([{ state: 'closed', close_kind: 'failed', charged_credits: 0 }]);
  expect((await db.query('select credits from profiles where id=$1', [f.actor])).rows[0].credits).toBe(before);
  expect((await f.steps())['step-0'].information?.goal?.value ?? '').toBe('');
});

it('RUNTIME: CORE-PATH-V2 V2-10: a resume at the organizer keeps the reply: it is not written again, and the checklist is organized', async () => {
  const f = await setup();
  const t = transport(async (body, n) => {
    if (body.model === ORGANIZER) return organized('gen-org-' + n, patch('Sell coffee to students'));
    await db.query("update turns set reserved_credits=0 where actor_id=$1 and state='running'", [f.actor]);
    await db.query('update profiles set credits=0 where id=$1', [f.actor]); // nothing left to top up from (Owner 11-01)
    return prose('gen-reply-' + n, 'Good. Who buys it?');
  });
  await turn(f, { text: 'I want to sell coffee to students', transport: t.fn });
  const { id } = (await db.query("select id::int id from turns where actor_id=$1 and state='paused'", [f.actor])).rows[0];
  const before = await db.query('select sum(charged_credits) c from turns where actor_id=$1', [f.actor]);
  await db.query('update profiles set credits=credits+1000 where id=$1', [f.actor]);
  const out = await turn(f, { text: 'ignored: the paused turn kept what was asked', transport: t.fn, resumeOf: id });
  expect(out.events.at(-1), JSON.stringify(out.events)).toMatchObject({ type: 'result' });
  expect(t.bodies.map(b => b.model)).toEqual([MENTOR, ORGANIZER]);
  // The replayed reply reaches the page once: the runner streams the receipt, nothing else sends it again.
  expect(out.events.filter(e => e.type === 'text').map(e => (e as { delta: string }).delta).join('')).toBe('Good. Who buys it?');
  const saved = await db.query("select content from session_messages where session_id=$1 and role='assistant'", [f.session]);
  expect(saved.rows).toHaveLength(1);
  expect(saved.rows[0].content).toContain('Good. Who buys it?');
  expect((await f.steps())['step-0'].information?.goal?.value ?? '').not.toBe('');
  expect(before.rows[0].c).toBeNull();
  // Two model receipts in all: the reply, charged once through the chain, and the organizer.
  expect((await db.query("select count(*)::int n from turn_calls c join turns t on t.id=c.turn_id where t.actor_id=$1 and c.call_kind='model' and c.status='ok'",
    [f.actor])).rows[0].n).toBe(2);
});

it('RUNTIME: CORE-PATH-V2 V2-5b: a suggestion of a new-path mentor turn is shown by opc_query and can be accepted', async () => {
  const f = await setup();
  // A draft whose fields were initialised (as agentCorePlanB's fixture does): opc_capture_resolve merges into st.information.
  await db.query(`update artifact_rounds r set steps=(select jsonb_object_agg(s.key, s.value || jsonb_build_object('information',
      (select jsonb_object_agg(f->>'id', jsonb_build_object('value','','status','unknown','nature','unknown'))
       from jsonb_array_elements(r.workflow->'steps') w, jsonb_array_elements(w->'information') f where w->>'id'=s.key)))
    from jsonb_each(r.steps) s) where r.id=(select round_id from opc_drafts where draft_id=$1)`, [f.draftId]);
  const t = transport(async (body, n) => {
    if (body.model !== ORGANIZER) return prose('gen-reply-' + n, 'Noted.');
    await db.query(`update artifact_rounds r set steps=jsonb_set(r.steps,'{step-0,version}',to_jsonb((r.steps->'step-0'->>'version')::int+1))
      from opc_drafts d where d.round_id=r.id and d.draft_id=$1`, [f.draftId]);
    return organized('gen-org-' + n, patch('Sell coffee to students'));
  });
  const out = await turn(f, { text: 'I want to sell coffee to students', transport: t.fn });
  expect((out.events.at(-1) as Extract<TurnEvent, { type: 'result' }>).kindResult).toMatchObject({ result: 'suggested' });
  const shown = (await db.query('select opc_query($1,$2) v', [f.actor, f.draftId])).rows[0].v;
  const suggestion = shown.information['step-0'].meta.goal.suggestion;
  expect(suggestion).toMatchObject({ value: 'Sell coffee to students' });
  const version = (await f.steps())['step-0'].version;
  const resolved = (await db.query('select opc_capture_resolve($1,$2,$3,$4,$5,$6,$7,$8,$9) v', [f.actor, f.draftId, randomUUID(), 'step-0', 'goal',
    suggestion.executionId, suggestion.hash, 'accept', version])).rows[0].v;
  expect(resolved).toMatchObject({ result: 'accept' });
  expect((await f.steps())['step-0'].information.goal).toMatchObject({ value: 'Sell coffee to students' });
});

it('RUNTIME: CORE-PATH-V2 V2-5b: the next turn answers the card; the chosen option is the words, the organizer sees answeredCard', async () => {
  const f = await setup();
  const first = transport((body, n) => body.model === ORGANIZER ? organized('gen-org-' + n, JSON.stringify({ inputKind: 'answer', patches: [], notes: [] }))
    : toolCall('gen-card-' + n, 'ask_question', { intent: 'grounded_comparison', requestQuote: 'coffee or tea',
      basisQuotes: ['coffee or tea'], question: 'Which one first?', options: [{ text: 'Coffee', reason: 'You named it first' },
        { text: 'Tea', reason: 'Fewer rivals' }], recommended: 0 }));
  await turn(f, { text: 'Should I start with coffee or tea?', transport: first.fn });
  const { content: saved, seq: cardSeq } = (await db.query(
    "select content, seq from session_messages where session_id=$1 and role='assistant' order by seq desc limit 1", [f.session])).rows[0];
  expect(JSON.parse(saved)).toMatchObject({ stepId: 'step-0', card: { options: ['Coffee', 'Tea'] } });
  const next = transport((body, n) => body.model === ORGANIZER ? organized('gen-org-' + n, patch('Tea first'))
    : prose('gen-reply-' + n, 'Tea it is.'));
  const out = await turn(f, { text: 'Tea', transport: next.fn, answer: { sourceSeq: cardSeq, optionIndex: 1 } });
  expect(out.events.at(-1), JSON.stringify(out.events)).toMatchObject({ type: 'result' });
  expect(JSON.stringify(next.bodies.find(b => b.model === ORGANIZER)!.messages)).toContain('answeredCard');
  expect((await db.query("select content from session_messages where session_id=$1 and role='user' order by seq desc limit 1",
    [f.session])).rows[0].content).toBe('Tea');
  // An answer to a card the latest reply does not carry (a stale tab still showing it) is refused, and that turn is refunded.
  const refused = await turn(f, { text: 'Coffee', transport: next.fn, answer: { sourceSeq: cardSeq, optionIndex: 0 } });
  expect(refused.events.at(-1)).toMatchObject({ type: 'error', code: 'TURN_ANSWER_SOURCE_DENIED' });
});

it('RUNTIME: CORE-PATH-V2 V2-5b: the refresh-recovery read shows the running turn, then its saved messages', async () => {
  const f = await setup();
  const view = async (afterSeq = 0) => (await db.query('select turn_session_view($1,$2,$3) v', [f.actor, f.session, afterSeq])).rows[0].v;
  let during: unknown;
  const t = transport(async (body, n) => {
    if (body.model === ORGANIZER) return organized('gen-org-' + n, JSON.stringify({ inputKind: 'answer', patches: [], notes: [] }));
    during = await view();
    return prose('gen-reply-' + n, 'Noted.');
  });
  await turn(f, { text: 'I want to sell coffee', transport: t.fn });
  expect(during).toMatchObject({ activeTurn: { kind: 'mentor', state: 'running' }, messages: [] });
  const after = await view();
  expect(after).toMatchObject({ activeTurn: null, lastTurn: { kind: 'mentor', closeKind: 'completed' } });
  expect(after.messages.map((m: { role: string }) => m.role)).toEqual(['user', 'assistant']);
  expect((await view(after.messages[0].seq)).messages.map((m: { role: string }) => m.role)).toEqual(['assistant']);
  // Another account's conversation is refused; an unknown account is no account at all.
  const other = await setup();
  await expect(db.query('select turn_session_view($1,$2,0) v', [other.actor, f.session])).rejects.toThrow(/TURN_SESSION_DENIED/);
  await expect(db.query('select turn_session_view($1,$2,0) v', [randomUUID(), f.session])).rejects.toThrow(/TURN_ACCOUNT_DENIED/);
  // A disabled account reads nothing, although its sign-in is still valid.
  await db.query("update profiles set status='disabled' where id=$1", [f.actor]);
  try { await expect(view()).rejects.toThrow(/TURN_ACCOUNT_DENIED/); }
  finally { await db.query("update profiles set status='active' where id=$1", [f.actor]); }
  // A revoked draft keeps its conversation out of view, as the other reads of it do, although the conversation is not deleted.
  await db.query('update bill2_drafts set revoked=true where id=$1', [f.draftId]);
  await expect(view()).rejects.toThrow(/TURN_SESSION_DENIED/);
});

it('RUNTIME: CORE-PATH-V2 V2-5b: a step summary turn writes the summary and is never organized', async () => {
  const f = await setup();
  const t = transport(() => prose('gen-summary', 'Step summary: goal is still missing.'));
  const out = await turn(f, { text: 'HOST_STEP_SUMMARY:v1', transport: t.fn, organizeAfter: false });
  expect(out.events.at(-1), JSON.stringify(out.events)).toMatchObject({ type: 'result' });
  expect(t.bodies.map(b => b.model)).toEqual([MENTOR]);
  const system = JSON.stringify(t.bodies[0]!.messages[0]);
  expect(system).toContain('hostTurnContext.stepSummary');
  expect(JSON.parse(t.bodies[0]!.messages.at(-1)!.content as string).hostTurnContext.stepSummary).toMatchObject({ kind: 'step_summary' });
  // The host offers a summary no question card; the Skill file tool stays.
  const offered = JSON.stringify(t.bodies[0]!.tools ?? []);
  expect(offered).not.toContain('ask_question');
  expect(offered).toContain('read_skill_file');
  // A summary may not be organized.
  expect((await turn(f, { text: 'HOST_STEP_SUMMARY:v1', transport: t.fn, organizeAfter: true })).events)
    .toEqual([{ type: 'error', code: 'TURN_REQUEST_INVALID' }]);
});

// V2-5d: the narrow check plus mentor_source_check must answer exactly as the old chain, in every state, allowed or refused.
const verdicts = async (f: Awaited<ReturnType<typeof setup>>) => {
  const old = (await db.query("select coalesce(bill2_scope_allowed($1, jsonb_build_object('kind','positioning_draft','draftId',$2::uuid)), false) v",
    [f.actor, f.draftId])).rows[0].v as boolean;
  const narrow = (await db.query('select turn_mentor_draft_allowed($1,$2) v', [f.actor, f.draftId])).rows[0].v as boolean;
  const check = (await db.query('select mentor_source_check($1,$2) v', [f.actor, f.session])).rows[0].v as { allowed: boolean };
  return { old, fresh: narrow && check.allowed, sessionView: (await db.query('select session_view_allowed($1,$2) v', [f.actor, f.session])).rows[0].v as boolean };
};

it('RUNTIME: CORE-PATH-V2 V2-5d: the new checks agree with the old chain, allowed and refused', async () => {
  const allowed = await setup();
  expect(await verdicts(allowed)).toEqual({ old: true, fresh: true, sessionView: true });

  const revoked = await setup();
  await db.query('update bill2_drafts set revoked=true where id=$1', [revoked.draftId]);
  expect(await verdicts(revoked)).toEqual({ old: false, fresh: false, sessionView: false });

  const erased = await setup();
  await db.query("set session_replication_role=replica");
  await db.query('update artifact_projects p set erased_at=now() from opc_drafts d where d.project_id=p.id and d.draft_id=$1', [erased.draftId]);
  await db.query("set session_replication_role=origin");
  expect((await verdicts(erased)).old).toBe(false);
  expect((await verdicts(erased)).fresh).toBe(false);

  const other = await setup();
  const stranger = (await db.query('select count(*) from bill2_drafts where id=$1 and actor_id=$2', [other.draftId, randomUUID()])).rows[0].count;
  expect(stranger).toBe('0');
  expect((await db.query('select turn_mentor_draft_allowed($1,$2) v', [randomUUID(), other.draftId])).rows[0].v).toBe(false);
});

it('RUNTIME: CORE-PATH-V2 V2-5d: a draft whose base source is gone is refused before the turn opens', async () => {
  const f = await setup();
  await db.query('set session_replication_role=replica');
  await db.query(`insert into opc_account_strategy_drafts(account_project_id,draft_id,actor_id,base_source_version_id,root_source_version_id,base_account_revision)
    values($3,$1,$2,$3,$3,1)`, [f.draftId, f.actor, randomUUID()]);
  await db.query('set session_replication_role=origin');
  expect(await verdicts(f)).toEqual({ old: false, fresh: false, sessionView: false });
  const before = await credits(f.actor);
  const t = transport(() => { throw new Error('nothing may be sent'); });
  const out = await turn(f, { text: 'Hello', transport: t.fn });
  // Refused before anything was frozen: no turn row at all, and no second open.
  expect(out.events).toEqual([{ type: 'error', code: 'TURN_MENTOR_DENIED' }]);
  expect(t.bodies).toEqual([]);
  expect(await credits(f.actor)).toBe(before);
  expect((await db.query('select 1 from turns where actor_id=$1', [f.actor])).rows).toEqual([]);
  expect(out.calls.filter(path => path.includes('mentor_turn_prepare')).length).toBe(1);
  await expect(db.query(`select turn_mentor_context($1,$2,$3)`, [f.actor, f.session, JSON.stringify({ moduleId: f.moduleId, stepId: 'step-0' })]))
    .rejects.toThrow('TURN_SOURCE_CHECK_REQUIRED');
});

it('RUNTIME: CORE-PATH-V2 V2-5d: a plain draft makes no source check round trip', async () => {
  const f = await setup();
  const t = transport((body, n) => body.model === ORGANIZER ? organized('gen-org-' + n, JSON.stringify({ inputKind: 'answer', patches: [], notes: [] }))
    : prose('gen-reply-' + n, 'Hello.'));
  const out = await turn(f, { text: 'Hello', transport: t.fn });
  expect(out.events.at(-1)?.type).toBe('result');
  expect(out.calls.filter(path => path.includes('mentor_source_check'))).toEqual([]);
  expect((await db.query('select mentor_turn_prepare($1,$2,false,null) v', [f.actor, f.session])).rows[0].v.source).toBeNull();
});

it('RUNTIME: CORE-PATH-V2 V2-5d: a revoked Skill revision is refused through the catalog cache before any model call, and refunded', async () => {
  const f = await setup();
  const round = (await db.query('select r.revision_id from artifact_rounds r join opc_drafts d on d.round_id=r.id where d.draft_id=$1', [f.draftId])).rows[0];
  await db.query('insert into skill_revision_revocations(revision_id,revoked_by) values($1,$2)', [round.revision_id, f.actor]);
  const before = await credits(f.actor);
  const t = transport(() => { throw new Error('nothing may be sent'); });
  const out = await turn(f, { text: 'Hello', transport: t.fn });
  expect(out.events.at(-1)).toMatchObject({ type: 'error', code: 'TURN_SKILL_UNAVAILABLE' });
  expect(t.bodies).toEqual([]);
  expect(await credits(f.actor)).toBe(before);
});

it('RUNTIME: CORE-PATH-V2 V2-5c: a mentor web search is one receipt mid-turn, and research rows are written only at close, without an execution', async () => {
  const f = await setup();
  await researchOn();
  const t = transport(async (body, n) => {
    if (body.model === ORGANIZER) return organized('gen-org-' + n, JSON.stringify({ inputKind: 'answer', patches: [], notes: [] }));
    if (n === 1) return toolCall('gen-reply-1', 'web_search', { query: 'coffee shops', mode: 'fast' });
    // Between the tool and the reply: the receipt exists, no research row does.
    expect((await db.query('select 1 from research_plans where session_id=$1', [f.session])).rows).toEqual([]);
    return prose('gen-reply-' + n, 'Found one.');
  });
  const out = await turn(f, { text: 'Look up coffee shops', transport: t.fn, research: vendors(async () => webResult()) });
  expect(out.events.at(-1)?.type).toBe('result');
  expect(out.events.filter(e => e.type === 'research_call').map(e => (e as { state: string }).state)).toEqual(['running', 'succeeded']);
  expect((await db.query(`select c.tool_name,c.status from turn_calls c join turns t on t.id=c.turn_id
    where t.actor_id=$1 and c.call_kind='tool'`, [f.actor])).rows).toEqual([{ tool_name: 'web_search', status: 'ok' }]);
  expect((await db.query(`select o.state,p.execution_id,p.turn_id is not null turn from research_operations o join research_plans p on p.id=o.plan_id
    where p.session_id=$1`, [f.session])).rows).toEqual([{ state: 'succeeded', execution_id: null, turn: true }]);
  expect(JSON.stringify(t.bodies.filter(b => b.model === MENTOR)[1]!.messages)).toContain('a result');
  // The page's evidence list sees a turn-keyed operation.
  const evidence = await rest().rpc('research_user_evidence', { a: f.actor, p_limit: 10, p_cursor_time: null, p_cursor_id: null });
  expect((evidence.data as unknown[]).length).toBe(1);
});

it('RUNTIME: CORE-PATH-V2 V2-5c: a keyword card is free, reaches the page at close, and a confirmed card feeds the next turn', async () => {
  const f = await setup();
  await researchOn();
  const t = transport((body, n) => body.model === ORGANIZER ? organized('gen-org-' + n, JSON.stringify({ inputKind: 'answer', patches: [], notes: [] }))
    : n === 1 ? toolCall('gen-reply-1', 'propose_keywords', { platform: 'tiktok', keywords: ['coffee', 'latte art', 'cafe', 'beans', 'roasting', 'barista'] })
      : prose('gen-reply-' + n, 'Please pick on the card.'));
  const out = await turn(f, { text: 'Find benchmarks', transport: t.fn, research: vendors(async () => webResult()) });
  expect(out.events.at(-1)?.type).toBe('result');
  const card = out.events.find(e => e.type === 'research_card') as { card: { cardId: string } } | undefined;
  expect(card).toBeTruthy();
  const listed = await rest().rpc('research_user_cards', { a: f.actor, s: f.session });
  expect((listed.data as Array<{ cardId: string }>).map(c => c.cardId)).toEqual([card!.card.cardId]);
  expect((await db.query(`select 1 from turn_calls c join turns t on t.id=c.turn_id where t.actor_id=$1 and c.call_kind='tool'`, [f.actor])).rows).toEqual([]);
  const confirmed = await rest().rpc('research_card_confirm', { a: f.actor, p_card: card!.card.cardId, p: { selected: ['k0', 'k1', 'k2'] } });
  expect(confirmed.error).toBeNull();
  const prepared = await rest().rpc('mentor_turn_prepare', { p_actor_id: f.actor, p_session_id: f.session, p_research: true, p_refresh: null });
  expect((prepared.data as { cards: Array<{ items: string[] }> }).cards[0]!.items).toEqual(['coffee', 'latte art', 'cafe']);
});

it('RUNTIME: CORE-PATH-V2 V2-5c: a confirmed keyword card reaches the next turn on a step that is not the benchmark step', async () => {
  const f = await setup();
  await researchOn();
  const quiet = JSON.stringify({ inputKind: 'answer', patches: [], notes: [] });
  const first = transport((body, n) => body.model === ORGANIZER ? organized('gen-org-' + n, quiet)
    : n === 1 ? toolCall('gen-reply-1', 'propose_keywords', { platform: 'tiktok', keywords: ['coffee', 'latte art', 'cafe', 'beans', 'roasting', 'barista'] })
      : prose('gen-reply-' + n, 'Please pick on the card.'));
  const out = await turn(f, { text: 'Find benchmarks', transport: first.fn, research: tiktokVendors() });
  const card = (out.events.find(e => e.type === 'research_card') as { card: { cardId: string } }).card.cardId;
  const confirmed = await rest().rpc('research_card_confirm', { a: f.actor, p_card: card, p: { selected: ['k0', 'k1', 'k2'] } });
  const confirmationId = (confirmed.data as { confirmationId: string }).confirmationId;
  const second = transport((body, n) => body.model === ORGANIZER ? organized('gen-org-' + n, quiet) : prose('gen-reply-' + n, 'Searching.'));
  await turn(f, { text: 'I confirmed the keywords', transport: second.fn, research: tiktokVendors() });
  expect(JSON.stringify(second.bodies.filter(b => b.model !== ORGANIZER))).toContain(confirmationId);
});

it('RUNTIME: CORE-PATH-V2 V2-5c: an unknown supplier result is not the user\'s, and a failed reply keeps what the lookup saved', async () => {
  const f = await setup();
  await researchOn();
  const before = await credits(f.actor);
  const t = transport((body, n) => n === 1 ? toolCall('gen-reply-1', 'web_search', { query: 'coffee', mode: 'fast' }) : new Response('down', { status: 500 }));
  const out = await turn(f, { text: 'Look up coffee', transport: t.fn, research: vendors(async () => webResult()) });
  expect(out.events.at(-1)?.type).toBe('error');
  expect((await db.query('select 1 from research_plans where session_id=$1', [f.session])).rows.length).toBe(1);
  expect(await credits(f.actor)).toBeLessThanOrEqual(before);
  const g = await setup();
  await researchOn();
  const u = transport((body, n) => body.model === ORGANIZER ? organized('gen-org-' + n, JSON.stringify({ inputKind: 'answer', patches: [], notes: [] }))
    : n === 1 ? toolCall('gen-reply-1', 'web_search', { query: 'coffee', mode: 'fast' }) : prose('gen-reply-' + n, 'No answer this time.'));
  const unknown = await turn(g, { text: 'Look up coffee', transport: u.fn, research: vendors(async () => { throw new Error('connection lost'); }) });
  expect(unknown.events.at(-1)?.type).toBe('result');
  const rows = (await db.query(`select c.status from turn_calls c join turns t on t.id=c.turn_id where t.actor_id=$1 and c.call_kind='tool'`, [g.actor])).rows;
  expect(rows.map(r => r.status)).toEqual(['unknown']);
  // Its cost stays on the receipt: the operation does not hold up deleting the conversation.
  expect((await db.query(`select research_operation_settled(o) v from research_operations o join research_plans p on p.id=o.plan_id where p.session_id=$1`,
    [g.session])).rows).toEqual([{ v: true }]);
});

it('RUNTIME: CORE-PATH-V2 V2-5c: a benchmark step without its tools, and a link that cannot be checked, are refused with nothing sent', async () => {
  const f = await setup({ benchmarkStep: true });
  const before = await credits(f.actor);
  const t = transport(() => { throw new Error('nothing may be sent'); });
  const out = await turn(f, { text: 'Find benchmarks', transport: t.fn });
  expect(out.events.at(-1)).toMatchObject({ type: 'error', code: 'RESEARCH_TOOLS_UNAVAILABLE' });
  const g = await setup();
  const link = await turn(g, { text: 'Check https://www.tiktok.com/@somebody please', transport: t.fn });
  expect(link.events).toEqual([{ type: 'error', code: 'RESEARCH_TOOLS_LINK_UNAVAILABLE' }]);
  expect(t.bodies).toEqual([]);
  expect(await credits(f.actor)).toBe(before);
});

it('RUNTIME: CORE-PATH-V2 V2-5c: pasted links settle in batches, make benchmarks at close, count one round, and go with the session', async () => {
  const f = await setup();
  await researchOn();
  const links = ['aa_one', 'bb_two', 'cc_three'];
  const t = transport(async (body, n) => {
    if (body.model === ORGANIZER) return organized('gen-org-' + n, JSON.stringify({ inputKind: 'answer', patches: [], notes: [] }));
    if (n === 1) return toolCall('gen-reply-1', 'benchmark_fetch', { accounts: links.map(account => ({ platform: 'tiktok', account })),
      source: { kind: 'user_message', messageId: null } });
    // Two receipts already (5 + 1 subcalls), and still nothing in research_*.
    expect((await db.query(`select count(*)::int n from turn_calls c join turns t on t.id=c.turn_id where t.actor_id=$1 and c.call_kind='tool'`, [f.actor])).rows[0].n).toBe(2);
    expect((await db.query('select 1 from research_account_fetches where session_id=$1', [f.session])).rows).toEqual([]);
    return prose('gen-reply-' + n, 'Checked.');
  });
  const text = 'Check ' + links.map(a => `https://www.tiktok.com/@${a}`).join(' ');
  const out = await turn(f, { text, transport: t.fn, research: tiktokVendors() });
  expect(out.events.at(-1)?.type).toBe('result');
  const rows = (await db.query('select account,turn_id,execution_id from research_benchmarks where session_id=$1 order by account', [f.session])).rows;
  expect(rows.map(r => r.account)).toEqual(links);
  expect(rows.every(r => r.turn_id !== null && r.execution_id === null)).toBe(true);
  expect((await db.query('select research_rounds,research_qualified from opc_drafts where draft_id=$1', [f.draftId])).rows[0].research_rounds).toBe(1);
  // V2-12 B9: the credit record's search list reads the benchmark batches too: one line per subcall, the account from the batch's raw body.
  // The spend row of the turn that searched (the draft may have had an opening turn before it).
  const spend = (await db.query(`select ct.id from credit_transactions ct where ct.user_id=$1 and exists(select 1 from turn_calls c
    where c.actor_id=ct.user_id and c.call_kind='tool' and 'turn:'||c.turn_id||':spend'=ct.idempotency_key)`, [f.actor])).rows[0];
  const charges = (await db.query('select research_user_tool_charges($1,$2) v', [f.actor, spend.id])).rows[0].v as Array<Record<string, unknown>>;
  expect(charges.length).toBeGreaterThanOrEqual(2);
  expect(charges.every(line => line.toolName === 'benchmark_fetch')).toBe(true);
  expect(charges.map(line => line.query)).toContain('aa_one');
  const again = await rest().rpc('research_benchmark_rows', { a: f.actor, s: f.session });
  expect(JSON.stringify(again.data)).toContain('bb_two');
  // A later turn does not pay again for an account already fetched.
  const u = transport((body, n) => body.model === ORGANIZER ? organized('gen-org-' + n, JSON.stringify({ inputKind: 'answer', patches: [], notes: [] }))
    : n === 1 ? toolCall('gen-reply-1', 'benchmark_fetch', { accounts: [{ platform: 'tiktok', account: 'aa_one' }], source: { kind: 'user_message', messageId: null } })
      : prose('gen-reply-' + n, 'Already known.'));
  await turn(f, { text: 'Check https://www.tiktok.com/@aa_one', transport: u.fn, research: tiktokVendors() });
  expect((await db.query(`select count(*)::int n from turn_calls c join turns t on t.id=c.turn_id where t.actor_id=$1 and c.call_kind='tool' and c.status='ok'`, [f.actor])).rows[0].n).toBe(2);
  // Deleting the conversation takes the turn's research with it.
  const preview = (await db.query("select content_erasure_preview($1,'session',$2) v", [f.actor, f.session])).rows[0].v;
  await db.query("select content_erasure_confirm($1,'session',$2,$3)", [f.actor, f.session, preview.previewHash]);
  for (const table of ['research_benchmarks', 'research_account_fetches', 'research_plans']) {
    const left = (await db.query(`select count(*)::int n from ${table} where session_id=$1 and ${table === 'research_plans' ? 'erased_at is null' : 'true'}`, [f.session])).rows[0].n;
    expect([table, left]).toEqual([table, 0]);
  }
});

it('RUNTIME: CORE-PATH-V2 V2-5c: the digest a deleted answer left stops a second payment for that account', async () => {
  const f = await setup();
  await researchOn();
  const check = (name: string) => transport((body, n) => body.model === ORGANIZER ? organized(`${name}-org-${n}`, JSON.stringify({ inputKind: 'answer', patches: [], notes: [] }))
    : n === 1 ? toolCall(`${name}-1`, 'benchmark_fetch', { accounts: [{ platform: 'tiktok', account: 'aa_one' }], source: { kind: 'user_message', messageId: null } })
      : prose(`${name}-${n}`, 'Checked.'));
  const first = await turn(f, { text: 'Check https://www.tiktok.com/@aa_one', transport: check('first').fn, research: tiktokVendors() });
  expect(JSON.stringify(first.events.at(-1))).toContain('"type":"result"');
  // As content_erasure_confirm leaves a charged fetch when only its answer is deleted.
  await db.query(`update research_account_fetches set state='failed_charged',execution_id=null,account=null,evidence=null,last_success=null,
    last_success_execution_id=null,refresh_id=null,attempt=gen_random_uuid() where session_id=$1`, [f.session]);
  const paid = `select count(*)::int n from turn_calls c join turns t on t.id=c.turn_id where t.actor_id=$1 and c.call_kind='tool' and c.status='ok'`;
  const before = (await db.query(paid, [f.actor])).rows[0].n;
  const out = await turn(f, { text: 'Check https://www.tiktok.com/@AA_one', transport: check('second').fn, research: tiktokVendors() });
  expect(JSON.stringify(out.events.at(-1))).toContain('"type":"result"');
  expect((await db.query(paid, [f.actor])).rows[0].n).toBe(before);
  expect((await db.query('select account,state from research_account_fetches where session_id=$1', [f.session])).rows).toEqual([{ account: null, state: 'failed_charged' }]);
});

it('RUNTIME: CORE-PATH-V2 V2-5c: a process killed mid-turn loses nothing receipted: recovery ends the turn and the next turn pays only for the unreceipted call', async () => {
  const f = await setup();
  await researchOn();
  const accounts = ['aa_one', 'bb_two', 'cc_three'];
  const here = resolve(fileURLToPath(import.meta.url), '..'), bundle = resolve(here, `../../../.mentor-crash-${randomUUID()}.mjs`);
  // A real process: bundled, because node cannot import this package's TypeScript by itself.
  createRequire(resolve(here, '../../../../../apps/web/package.json'))('esbuild').buildSync({ entryPoints: [resolve(here, 'mentorCrash.child.ts')],
    bundle: true, platform: 'node', format: 'esm', packages: 'external', outfile: bundle, logLevel: 'error' });
  const toolRows = async (status: string) => (await db.query(`select count(*)::int n from turn_calls c join turns t on t.id=c.turn_id
    where t.actor_id=$1 and c.call_kind='tool' and c.status=$2`, [f.actor, status])).rows[0].n as number;
  let child: ReturnType<typeof spawn> | undefined, gone: Promise<unknown> = Promise.resolve();
  try {
    child = spawn(process.execPath, [bundle, JSON.stringify({ rest: process.env.V3_LOCAL_REST, serviceJwt: process.env.V3_LOCAL_SERVICE_JWT,
      actor: f.actor, session: f.session, moduleId: f.moduleId, accounts })], { stdio: ['ignore', 'pipe', 'inherit'] });
    let output = '';
    child.stdout!.on('data', chunk => { output += String(chunk); });
    const running = child;
    gone = new Promise(done => running.once('exit', (_code, signal) => done(signal)));
    await expect.poll(() => output, { timeout: 30000 }).toContain('call 6');
    await expect.poll(() => toolRows('ok'), { timeout: 15000 }).toBe(1);
    child.kill('SIGKILL');
    expect(await gone).toBe('SIGKILL');
  } finally {
    // A failed wait above must not leave the child running: it never ends by itself.
    child?.kill('SIGKILL');
    await gone;
    rmSync(bundle, { force: true });
  }
  expect((await db.query('select state from turns where session_id=$1', [f.session])).rows).toEqual([{ state: 'running' }]);
  expect((await db.query('select 1 from research_account_fetches where session_id=$1', [f.session])).rows).toEqual([]);
  // The job's own claim waits 15 minutes without a write.
  await db.query(`update turns set updated_at=now()-interval '16 minutes' where session_id=$1`, [f.session]);
  expect((await runTurnRecovery(rest(), Date.now() + 15000)).interrupted).toBe(1);
  expect((await db.query('select count(*)::int n from turns where session_id=$1 and closed_at is null', [f.session])).rows[0].n).toBe(0);

  const paid: string[] = [];
  const t = transport((body, n) => body.model === ORGANIZER ? organized('gen-org-' + n, JSON.stringify({ inputKind: 'answer', patches: [], notes: [] }))
    : n === 1 ? toolCall('gen-reply-1', 'benchmark_fetch', { accounts: accounts.map(account => ({ platform: 'tiktok', account })), source: { kind: 'user_message', messageId: null } })
      : prose('gen-reply-' + n, 'Checked.'));
  const out = await turn(f, { text: 'Check ' + accounts.map(a => `https://www.tiktok.com/@${a}`).join(' '), transport: t.fn,
    research: tiktokVendors(async call => { paid.push(`${call.account}:${call.kind}`); }) });
  expect(JSON.stringify(out.events.at(-1))).toContain('"type":"result"');
  // The five receipted calls are reused; only the call in flight when the process died is sent again (a batch is the loss bound).
  expect(paid).toEqual(['cc_three:account_posts']);
  expect((await db.query('select account from research_benchmarks where session_id=$1 order by account', [f.session])).rows.map(r => r.account)).toEqual(accounts);
}, 120000);

// Owner 2026-11-28 (H, migration 0551): a candidate whose fetched posts are off the confirmed niche is saved as an unqualified
// OFF_TOPIC benchmark; the database accepts the exclusion, the other candidates qualify.
it('RUNTIME: Owner 2026-11-28: a fetched candidate off the confirmed niche is saved as OFF_TOPIC and does not qualify', async () => {
  const f = await setup();
  await researchOn({ maxSubcallsPerRound: 26, discoverSubcalls: 26 });
  const quiet = JSON.stringify({ inputKind: 'answer', patches: [], notes: [] });
  const say = (name: string, args: unknown) => transport((body, n) => body.model === ORGANIZER ? organized('gen-org-' + n, quiet)
    : n === 1 ? toolCall('gen-reply-1', name, args) : prose('gen-reply-' + n, 'Done.'));
  const first = await turn(f, { text: 'Find benchmarks', transport: say('propose_keywords', { platform: 'tiktok', keywords: ['leather wallet', 'leather craft class',
    'leather card holder'] }).fn, research: tiktokVendors() });
  const keywordCard = (first.events.find(e => e.type === 'research_card') as { card: { cardId: string } }).card.cardId;
  const keywords = await rest().rpc('research_card_confirm', { a: f.actor, p_card: keywordCard, p: { selected: ['k0', 'k1', 'k2'] } });
  // The search finds posts on leather; author 0's own posts are about cakes.
  const stub: NonNullable<MentorDeps['research']> = { readKey: async () => 'local-synthetic', vendors: {
    parallel: () => { throw new Error('not used'); }, firecrawl: () => { throw new Error('not used'); },
    tikhub: async (call: { kind: string; keyword?: string; account?: string }) => {
      const base = { vendor: 'tikhub', route: tikhubRouteId('tiktok', call.kind as never), outcome: 'ok', reason: null, httpStatus: 200,
        supplierMayCharge: true, usage: { unit: 'call', units: '1' }, truncated: false, fetchedAt: new Date().toISOString() };
      if (call.kind === 'keyword_posts') return { ...base, items: Array.from({ length: 5 }, (_, i) => ({ missing: [], fields: {
        id: `${call.keyword}-${i}`, authorId: `maker${i}`, author: `Maker ${i}`, title: `${call.keyword} tutorial`, likes: 10, comments: 1,
        shares: 1, views: 1000, publishedAt: new Date().toISOString() } })) };
      if (call.kind === 'account_profile') return { ...base, items: [{ missing: [], fields: { followers: 50000, postsCount: 200 } }] };
      return { ...base, items: Array.from({ length: 25 }, (_, i) => ({ missing: [], fields: { id: `${call.account}-${i}`,
        title: call.account === 'maker0' ? 'Strawberry cake decorating' : 'Hand stitched leather wallet', views: 1000 + i, likes: 50,
        comments: 5, shares: 2, publishedAt: new Date(Date.now() - i * 86400000).toISOString() } })) };
    } } as unknown as VendorCalls };
  const second = await turn(f, { text: 'Go on', transport: say('benchmark_discover', { keywordConfirmationId:
    (keywords.data as { confirmationId: string }).confirmationId, platforms: ['tiktok'], discoveryId: null }).fn, research: stub });
  const candidates = (second.events.find(e => e.type === 'research_card') as { card: { cardId: string;
    options: Array<{ id: string; account: string; selectable: boolean }> } }).card;
  const picks = candidates.options.filter(o => o.selectable && ['maker0', 'maker1', 'maker2'].includes(o.account)).map(o => o.id);
  expect(picks).toHaveLength(3);
  const picked = await rest().rpc('research_card_confirm', { a: f.actor, p_card: candidates.cardId, p: { selected: picks } });
  expect(picked.error).toBeNull();
  const third = await turn(f, { text: 'I picked them', transport: say('benchmark_fetch', { accounts: ['maker0', 'maker1', 'maker2']
    .map(account => ({ platform: 'tiktok', account })), source: { kind: 'candidate', confirmationId: (picked.data as { confirmationId: string })
    .confirmationId } }).fn, research: stub });
  expect(third.events.at(-1)?.type, JSON.stringify(third.events.at(-1))).toBe('result');
  const rows = (await db.query('select account,qualified,category is null no_category,excluded from research_benchmarks where session_id=$1 order by account',
    [f.session])).rows;
  expect(rows).toEqual([{ account: 'maker0', qualified: false, no_category: true, excluded: 'OFF_TOPIC' },
    { account: 'maker1', qualified: true, no_category: false, excluded: null },
    { account: 'maker2', qualified: true, no_category: false, excluded: null }]);
}, 120000);

// A turn whose discovery round its limit stops (it goes on in the next reply); the coach's prose after the search is `said`.
async function stoppedRound(said: string, manual = false, pause?: string) {
  const f = await setup();
  await researchOn(pause === 'smaller' ? {maxSubcallsPerRound:12, discoverSubcalls:11} : undefined);
  const quiet = JSON.stringify({ inputKind: 'answer', patches: [], notes: [] });
  const card = transport((body, n) => body.model === ORGANIZER ? organized('gen-org-' + n, quiet)
    : n === 1 ? toolCall('gen-reply-1', 'propose_keywords', { platform: 'tiktok', keywords: ['coffee', 'latte art', 'cafe', 'beans', 'roasting', 'barista'] })
      : prose('gen-reply-' + n, 'Please pick.'));
  const first = await turn(f, { text: 'Find benchmarks', transport: card.fn, research: tiktokVendors() });
  const cardId = (first.events.find(e => e.type === 'research_card') as { card: { cardId: string } }).card.cardId;
  const confirmed = await rest().rpc('research_card_confirm', { a: f.actor, p_card: cardId, p: { selected: ['k0', 'k1', 'k2'] } });
  const confirmationId = (confirmed.data as { confirmationId: string }).confirmationId;
  const calls: string[] = [];
  const route = (kind: string) => tikhubRouteId('tiktok', kind as never);
  const stub: NonNullable<MentorDeps['research']> = { readKey: async () => 'local-synthetic', vendors: {
    parallel: () => { throw new Error('not used'); }, firecrawl: () => { throw new Error('not used'); },
    tikhub: async (call: { kind: string; keyword?: string; account?: string }) => {
      calls.push(call.kind + ':' + (call.keyword ?? call.account));
      if (pause === 'unknown' && calls.length === 2) throw new Error('lost reply');
      const base = { vendor: 'tikhub', route: route(call.kind), outcome: 'ok', reason: null, httpStatus: 200, supplierMayCharge: true,
        usage: { unit: 'call', units: '1' }, truncated: false, fetchedAt: new Date().toISOString() };
      if (call.kind === 'keyword_posts') return { ...base, items: Array.from({ length: 20 }, (_, i) => ({ missing: [], fields: { id: `${call.keyword}-${i}`,
        authorId: `author${call.keyword}${i}`, author: `Author ${i}`, likes: 10, comments: 1, shares: 1, views: 1000, publishedAt: new Date().toISOString() } })) };
      // One author in four qualifies: the scan ends at the eighth selectable account (Owner 2026-11-03), so a round that this reply's
      // allowance cuts short needs authors that mostly do not qualify.
      const qualifies = Number(/(\d+)$/.exec(String(call.account))?.[1] ?? 0) % 4 === 0;
      return { ...base, items: [{ missing: [], fields: { followers: qualifies ? 50000 : 500, postsCount: 200 } }] };
    } } as unknown as VendorCalls };
  const discover = (args: unknown, reply = 'Still searching.') => transport((body, n) => body.model === ORGANIZER ? organized('gen-org-' + n, quiet)
    : n === 1 ? toolCall('gen-reply-1', 'benchmark_discover', args) : prose('gen-reply-' + n, reply));
  const draft = await opcService(f.user, f.admin, undefined, f.actor).read(f.draftId);
  if (pause === 'organizer') {
    const id = (await db.query("select value from system_settings where key='v3_summary_model_id'")).rows[0].value;
    await db.query(`update ai_models set config=jsonb_set(config,'{pricing,endpoints,0,base,completion}','"60"') where id=$1`, [id]);
    clearCatalogCache();
  }
  if (pause) await db.query('update profiles set credits=$2 where id=$1', [f.actor, pause === 'organizer' ? 91 : 31]);
  const second = await turn(f, { text: 'Go on', coach: manual ? { draftId:f.draftId, projectId:draft.projectId,
    businessId:randomUUID(), roundId:draft.roundId, version:draft.snapshot.steps['step-0'].version, phase:'diagnosis' } : undefined,
    transport: discover({ keywordConfirmationId: confirmationId, platforms: ['tiktok'], discoveryId: null },
    said).fn, research: stub });
  return { f, second, discover, stub, calls, confirmationId };
}

it('RUNTIME: undisplayed search survives a blocked resume without publishing its cursor',async()=>{
  const {f,second,discover,stub,calls,confirmationId}=await stoppedRound('Still searching.',false,'unknown');
  expect(second.events.at(-1)).toMatchObject({code:'TURN_PAUSED_FOR_CREDITS'});
  const {id:resumeOf}=(await db.query("select id::int id from turns where actor_id=$1 and state='paused'",[f.actor])).rows[0];
  await db.query('update profiles set credits=credits+1000 where id=$1',[f.actor]);
  const provider=()=>discover({ keywordConfirmationId: confirmationId, platforms: ['tiktok'], discoveryId: null }).fn;
  const blocked=await turn(f,{text:'Go on',transport:provider(),research:stub,resumeOf,newWork:{message:admit,calls:refuseCalls('paused')}});
  expect(blocked.events.at(-1)).toMatchObject({code:'TURN_NEW_CALLS_PAUSED'});
  expect(calls).toHaveLength(5);
  expect((await db.query('select id from research_discoveries where session_id=$1',[f.session])).rows).toEqual([]);
  expect((await db.query("select charged_credits from turns where resume_of=$1 and state='closed'",[resumeOf])).rows)
    .toEqual([{charged_credits:0}]);
  const next=await turn(f,{text:'Go on',transport:provider(),research:stub});
  expect(next.events.at(-1)).toMatchObject({type:'result'});
  expect(calls.length).toBeGreaterThan(5);
  expect(new Set(calls).size).toBe(calls.length);
});

it.each(['known','unknown','organizer','smaller'])('RUNTIME: discovery keeps one reply budget and live cursor after %s pause', async pause => {
  const {f,second,discover,stub,calls} = await stoppedRound('Still searching.',false,pause);
  expect(second.events.at(-1),JSON.stringify(second.events.at(-1))).toMatchObject({code:'TURN_PAUSED_FOR_CREDITS'});
  const resume = async (credits: number) => {
    const {id:resumeOf} = (await db.query("select id::int id from turns where actor_id=$1 and state='paused'",[f.actor])).rows[0];
    await db.query('update profiles set credits=credits+$2 where id=$1',[f.actor,credits]);
    const t=transport((body,n)=>body.model===ORGANIZER ? organized('gen-org-'+n,patch('Done')) : prose('gen-answer-'+n,'Still searching.'));
    const result=await turn(f,{transport:t.fn,text:'Go on',research:stub,resumeOf});
    return {result,t};
  };
  if(pause!=='organizer'){
    expect(calls).toHaveLength(5);
    const {result}=await resume(pause==='unknown'?1:30);
    expect(result.events.at(-1),JSON.stringify(result.events.at(-1))).toMatchObject({code:'TURN_PAUSED_FOR_CREDITS'});
    expect(calls).toHaveLength(10);
  }
  const {result,t}=await resume(1000);
  expect(result.events.at(-1),JSON.stringify(result.events.at(-1))).toMatchObject({type:'result'});
  expect(t.bodies.filter(b=>b.model===ORGANIZER)).toHaveLength(1);
  const cap=pause==='smaller'?11:12;
  expect(calls).toHaveLength(cap);
  expect(new Set(calls).size).toBe(cap);
  const unfinished=await rest().rpc('research_user_unfinished_round',{a:f.actor,s:f.session});
  expect(unfinished.data).toMatchObject({discoveryId:expect.any(String)});
  const {discoveryId}=unfinished.data as {discoveryId:string};
  const more=await turn(f,{text:'Go on',transport:discover({keywordConfirmationId:null,platforms:null,discoveryId}).fn,research:stub});
  expect(more.events.at(-1)).toMatchObject({type:'result'});
  expect(calls.length).toBeGreaterThan(12);
  expect(calls.length-cap).toBeLessThanOrEqual(cap);
  expect(new Set(calls).size).toBe(calls.length);
});

it('RUNTIME: a changed draft during carry delivers only the preview with the carrying search marker', async () => {
  // As in the manual workspace search case, use the shared mentor engine. Freeze its input before the competing save.
  const { f, second, stub, calls } = await stoppedRound('Still searching.', true, 'organizer');
  expect(second.events.at(-1)).toMatchObject({ code:'TURN_PAUSED_FOR_CREDITS' });
  expect(calls).toHaveLength(12);
  const { turnDatabase } = await import('./db');
  const { pausedCoach } = await import('./coachPause');
  const { actor:actorId, session:sessionId, draftId, moduleId, admin } = f;
  const clients = turnClients(admin);
  const {id:of} = (await db.query("select id::int from turns where actor_id=$1 and state='paused'",[actorId])).rows[0];
  const read = await turnDatabase(clients).resumeRead({ actorId,sessionId,turnId:of });
  const prior = pausedCoach.parse(read.input);
  const stepId=prior.stepId, requestId=randomUUID();
  const service = opcService(f.user,admin,undefined,actorId);
  await service.information({ draftId,requestId:randomUUID(),stepId,expectedVersion:prior.coach.version,
    values:{ goal:{ value:'Updated goal',status:'confirmed',nature:'decision' },other:{ value:'',status:'unknown',nature:'unknown' } } });
  await db.query('update profiles set credits=credits+1000 where id=$1',[actorId]);
  const never = transport(()=>{ throw new Error('no new model request expected'); });
  await withCatalogRequest(()=>runMentorTurn({admin,clients,slots,research:stub,transport:never.fn,newWork:{message:admit,calls:admit}},
    {actorId,sessionId,moduleId,stepId,requestId,text:prior.text,organizeAfter:true,coach:{...prior.coach,phase:'diagnosis'},
      resume:{of,read,originalId:prior.requestId}},()=>{}));
  expect(never.bodies).toHaveLength(0);
  expect(calls).toHaveLength(12);
  expect((await service.read(draftId)).information[stepId].values.goal.value).toBe('Updated goal');
  const state = await db.query('select failure_code,delivered from turns where actor_id=$1 and id>=$2 order by id',[actorId,of]);
  expect(state.rows).toMatchObject([{failure_code:'resumed',delivered:false},{delivered:true}]);
  const lookup = () => rest().rpc('research_user_unfinished_round',{a:actorId,s:sessionId});
  expect((await lookup()).data).toMatchObject({executionId:requestId,discoveryId:expect.any(String)});
  await db.query("update turns set opened_at=now()-interval '32 minutes',closed_at=now()-interval '31 minutes' where request_id=$1",[requestId]);
  expect(await lookup()).toMatchObject({data:null,error:null});
});

it('RUNTIME: a paused workspace search keeps the answer and replaces the automatic continuation promise', async () => {
  const { f, second } = await stoppedRound('已经找到两家店。下一条回复会自动接着搜。建议先拍取货过程。',true);
  expect(second.events.some(e => e.type === 'research_continue')).toBe(true);
  const shown = second.events.filter(e=>e.type==='text').map(e=>e.delta).join('');
  const saved = (await db.query("select content from session_messages where session_id=$1 and role='assistant' order by seq desc limit 1",
    [f.session])).rows[0].content as string;
  for (const text of [shown, saved]) {
    expect(text).toContain('已经找到两家店。');
    expect(text).toContain('建议先拍取货过程。');
    expect(text).not.toContain('自动接着搜');
    expect(text).toMatch(/消耗积分|costs credits|消耗積分/);
  }
});

it('RUNTIME: CORE-PATH-V2 V2-5c: a discovery round stopped by its limit is continued by the next turn without paying for its searches again', async () => {
  // pay4 2026-11-27 seq 26 (its last two sentences): the coach told the user to reply "继续" although the page goes on by itself.
  const said = '我会扩大范围接着搜，已经取过的数据不会重复取。\n\n如果下一条消息没有自动接着搜，你回我一句"继续"就行。';
  const { f, second, discover, stub, calls } = await stoppedRound(said);
  const result = second.events.at(-1) as Extract<TurnEvent, { type: 'result' }>;
  expect(result.type).toBe('result');
  const stopped = second.events.find(e => e.type === 'research_continue') as { discoveryId: string } | undefined;
  expect(stopped).toBeTruthy();
  const shown = second.events.filter(e => e.type === 'text').map(e => (e as { delta: string }).delta).join('');
  const saved = (await db.query("select content from session_messages where session_id=$1 and role='assistant' order by seq desc limit 1",
    [f.session])).rows[0].content as string;
  for (const text of [shown, JSON.parse(result.body).message, saved]) {
    expect(text).toContain('我会扩大范围接着搜');
    expect(text).not.toContain('继续');
  }
  expect((await db.query('select state,turn_id is not null turn from research_discoveries where id=$1', [stopped!.discoveryId])).rows)
    .toEqual([{ state: 'running', turn: true }]);
  const unfinished = await rest().rpc('research_user_unfinished_round', { a: f.actor, s: f.session });
  expect((unfinished.data as { discoveryId: string }).discoveryId).toBe(stopped!.discoveryId);
  const sent = calls.length;
  expect(sent).toBeGreaterThan(5);
  const third = await turn(f, { text: 'Go on', transport: discover({ keywordConfirmationId: null, platforms: null, discoveryId: stopped!.discoveryId }).fn,
    research: stub });
  expect(third.events.at(-1)?.type).toBe('result');
  // No supplier call was sent twice: the round went on from what the earlier turn paid for.
  expect(calls.slice(sent).filter(c => c.startsWith('keyword_posts'))).toEqual([]);
  expect(new Set(calls).size).toBe(calls.length);
});

// Review of #2062: a reply that is nothing but the request to reply "继续" says only that the search goes on, shown and saved.
it('RUNTIME: CORE-PATH-V2 V2-5c: a stopped round whose reply only asks the user to reply "continue" says it goes on instead', async () => {
  const { f, second } = await stoppedRound('这一轮还没搜完，你回复"继续"即可接着搜索。');
  const result = second.events.at(-1) as Extract<TurnEvent, { type: 'result' }>;
  expect(result.type, JSON.stringify(second.events)).toBe('result');
  expect(second.events.some(e => e.type === 'research_continue')).toBe(true);
  const shown = second.events.filter(e => e.type === 'text').map(e => (e as { delta: string }).delta).join('');
  const saved = (await db.query("select content from session_messages where session_id=$1 and role='assistant' order by seq desc limit 1",
    [f.session])).rows[0].content as string;
  const reloaded = (await db.query('select turn_session_view($1,$2,0) v', [f.actor, f.session])).rows[0].v;
  const last = JSON.stringify(reloaded.messages.filter((m: { role: string }) => m.role === 'assistant').at(-1));
  expect(shown).toBe('还在接着搜，搜完会直接告诉你。');
  expect(JSON.parse(result.body).message).toBe('还在接着搜，搜完会直接告诉你。');
  for (const text of [saved, last]) {
    expect(text).toContain('还在接着搜，搜完会直接告诉你。');
    expect(text).not.toContain('继续');
  }
});

it('RUNTIME: CORE-PATH-V2 V2-5c: a round that finishes makes its candidate card at close, and the next turn can follow it up', async () => {
  const f = await setup();
  await researchOn({ maxSubcallsPerRound: 26, discoverSubcalls: 26 });
  const quiet = JSON.stringify({ inputKind: 'answer', patches: [], notes: [] });
  const say = (args: [string, unknown]) => transport((body, n) => body.model === ORGANIZER ? organized('gen-org-' + n, quiet)
    : n === 1 ? toolCall('gen-reply-1', args[0], args[1]) : prose('gen-reply-' + n, 'Done.'));
  const first = await turn(f, { text: 'Find benchmarks', transport: say(['propose_keywords', { platform: 'tiktok', keywords: ['coffee', 'latte art', 'cafe', 'beans', 'roasting', 'barista'] }]).fn,
    research: tiktokVendors() });
  const keywordCard = (first.events.find(e => e.type === 'research_card') as { card: { cardId: string } }).card.cardId;
  const keywords = await rest().rpc('research_card_confirm', { a: f.actor, p_card: keywordCard, p: { selected: ['k0', 'k1', 'k2'] } });
  const stub: NonNullable<MentorDeps['research']> = { readKey: async () => 'local-synthetic', vendors: {
    parallel: () => { throw new Error('not used'); }, firecrawl: () => { throw new Error('not used'); },
    tikhub: async (call: { kind: string; keyword?: string; account?: string }) => {
      const base = { vendor: 'tikhub', route: tikhubRouteId('tiktok', call.kind as never), outcome: 'ok', reason: null, httpStatus: 200, supplierMayCharge: true,
        usage: { unit: 'call', units: '1' }, truncated: false, fetchedAt: new Date().toISOString() };
      if (call.kind === 'keyword_posts') return { ...base, items: Array.from({ length: 5 }, (_, i) => ({ missing: [], fields: { id: `${call.keyword}-${i}`,
        authorId: `author${String(call.keyword).replace(/\W/g, '')}${i}`, author: `Author ${i}`, likes: 10, comments: 1, shares: 1, views: 1000, publishedAt: new Date().toISOString() } })) };
      return { ...base, items: [{ missing: [], fields: { followers: 50000, postsCount: 200 } }] };
    } } as unknown as VendorCalls };
  const second = await turn(f, { text: 'Go on', transport: say(['benchmark_discover', { keywordConfirmationId: (keywords.data as { confirmationId: string }).confirmationId,
    platforms: ['tiktok'], discoveryId: null }]).fn, research: stub });
  expect(second.events.at(-1)?.type).toBe('result');
  const candidates = (second.events.find(e => e.type === 'research_card') as { card: { cardId: string; kind: string; options: Array<{ id: string; selectable: boolean }> } }).card;
  expect(candidates.kind).toBe('candidates');
  const discovery = (await db.query("select id,state from research_discoveries where session_id=$1", [f.session])).rows[0];
  expect(discovery.state).toBe('completed');
  const picks = candidates.options.filter(o => o.selectable).slice(0, 3).map(o => o.id);
  expect((await rest().rpc('research_card_confirm', { a: f.actor, p_card: candidates.cardId, p: { selected: picks } })).error).toBeNull();
  const third = await turn(f, { text: 'More please', transport: say(['propose_more_candidates', { discoveryId: discovery.id }]).fn, research: stub });
  expect(third.events.at(-1)?.type).toBe('result');
  expect(JSON.stringify(third.events)).not.toContain('DISCOVERY_NOT_FOUND');
  // Asking for the finished round again sends nothing and charges nothing.
  const rows = async () => (await db.query(`select count(*)::int n from turn_calls c join turns t on t.id=c.turn_id where t.actor_id=$1 and c.call_kind='tool'`, [f.actor])).rows[0].n;
  const paid = await rows();
  const again = await turn(f, { text: 'Search again', transport: say(['benchmark_discover', { keywordConfirmationId: null, platforms: null, discoveryId: discovery.id }]).fn, research: stub });
  expect(again.events.at(-1)?.type).toBe('result');
  expect(await rows()).toBe(paid);
});

it('RUNTIME: CORE-PATH-V2 V2-5c: receipts of a turn that never applied them come back as operations the next turn can parse', async () => {
  const f = await setup();
  await researchOn();
  const t = transport((body, n) => body.model === ORGANIZER ? organized('gen-org-' + n, JSON.stringify({ inputKind: 'answer', patches: [], notes: [] }))
    : n === 1 ? toolCall('gen-reply-1', 'web_search', { query: 'coffee', mode: 'fast' }) : prose('gen-reply-' + n, 'Found.'));
  await turn(f, { text: 'Look up coffee', transport: t.fn, research: vendors(async () => webResult()) });
  // As if the close never wrote them.
  await db.query('update research_plans set turn_id=null where session_id=$1', [f.session]);
  const raw = (await db.query('select mentor_turn_prepare($1,$2,true,null) v', [f.actor, f.session])).rows[0].v;
  const prepared = preparedResearch.parse(raw);
  expect(prepared.unapplied).toHaveLength(1);
  expect(prepared.unapplied[0]![0]).toMatchObject({ state: 'succeeded' });
});

it('RUNTIME: CORE-PATH-V2 V2-5c: a pasted link that failed does not count as a round', async () => {
  const f = await setup();
  await researchOn();
  const stub: NonNullable<MentorDeps['research']> = { readKey: async () => 'local-synthetic', vendors: {
    parallel: () => { throw new Error('not used'); }, firecrawl: () => { throw new Error('not used'); },
    tikhub: async () => ({ vendor: 'tikhub', route: tikhubRouteId('tiktok', 'account_profile'), outcome: 'failed', reason: 'UPSTREAM', httpStatus: 500,
      supplierMayCharge: false, usage: { unit: 'call', units: '0' }, items: [], truncated: false, fetchedAt: new Date().toISOString() }) } as unknown as VendorCalls };
  const t = transport((body, n) => body.model === ORGANIZER ? organized('gen-org-' + n, JSON.stringify({ inputKind: 'answer', patches: [], notes: [] }))
    : n === 1 ? toolCall('gen-reply-1', 'benchmark_fetch', { accounts: [{ platform: 'tiktok', account: 'aa_one' }], source: { kind: 'user_message', messageId: null } })
      : prose('gen-reply-' + n, 'Could not check it.'));
  const out = await turn(f, { text: 'Check https://www.tiktok.com/@aa_one', transport: t.fn, research: stub });
  expect(out.events.at(-1)?.type).toBe('result');
  expect((await db.query('select research_rounds from opc_drafts where draft_id=$1', [f.draftId])).rows[0].research_rounds).toBe(0);
  expect((await db.query('select pasted_turns from research_account_fetches where session_id=$1', [f.session])).rows[0].pasted_turns).toEqual([]);
});

it('RUNTIME: CORE-PATH-V2 V2-5c: Refresh on a turn-made benchmark fetches it again once, and a used grant is refused', async () => {
  const f = await setup();
  await researchOn();
  const quiet = JSON.stringify({ inputKind: 'answer', patches: [], notes: [] });
  const say = (name: string, args: unknown) => transport((body, n) => body.model === ORGANIZER ? organized('gen-org-' + n, quiet)
    : n === 1 ? toolCall('gen-reply-1', name, args) : prose('gen-reply-' + n, 'Done.'));
  await turn(f, { text: 'Check https://www.tiktok.com/@aa_one', research: tiktokVendors(),
    transport: say('benchmark_fetch', { accounts: [{ platform: 'tiktok', account: 'aa_one' }], source: { kind: 'user_message', messageId: null } }).fn });
  const grant = await rest().rpc('research_refresh_create', { a: f.actor, s: f.session, p_platform: 'tiktok', p_account: 'aa_one' });
  expect(grant.error).toBeNull();
  const refreshId = grant.data as string;
  const rows = async () => (await db.query(`select count(*)::int n from turn_calls c join turns t on t.id=c.turn_id where t.actor_id=$1 and c.call_kind='tool' and c.status='ok'`, [f.actor])).rows[0].n;
  const before = await rows();
  const out = await turn(f, { text: 'Refresh it', researchRefreshId: refreshId, research: tiktokVendors(),
    transport: say('benchmark_fetch', { accounts: [{ platform: 'tiktok', account: 'aa_one' }], source: { kind: 'refresh', refreshId } }).fn });
  expect(out.events.at(-1)?.type).toBe('result');
  expect(await rows()).toBeGreaterThan(before);
  expect((await db.query('select used_at is not null used,used_turn_id is not null turn from research_refresh_grants where id=$1', [refreshId])).rows)
    .toEqual([{ used: true, turn: true }]);
  const t = transport(() => { throw new Error('nothing may be sent'); });
  const again = await turn(f, { text: 'Refresh it', researchRefreshId: refreshId, research: tiktokVendors(), transport: t.fn });
  expect(again.events).toEqual([{ type: 'error', code: 'TURN_REFRESH_INVALID' }]);
  expect(t.bodies).toEqual([]);
});

it('RUNTIME: CORE-PATH-V2 V2-5c: a turn that closed after this read makes it stale: it is read again, so nothing is paid twice', async () => {
  const f = await setup();
  await researchOn();
  const quiet = JSON.stringify({ inputKind: 'answer', patches: [], notes: [] });
  const fetch = () => transport((body, n) => body.model === ORGANIZER ? organized('gen-org-' + n, quiet)
    : n === 1 ? toolCall('gen-reply-1', 'benchmark_fetch', { accounts: [{ platform: 'tiktok', account: 'aa_one' }], source: { kind: 'user_message', messageId: null } })
      : prose('gen-reply-' + n, 'Done.'));
  const text = 'Check https://www.tiktok.com/@aa_one';
  const out = await turn(f, { text, transport: fetch().fn, research: tiktokVendors(),
    // The other request of this conversation fetches the account and closes between this read and this open.
    afterPrepare: async () => { await turn(f, { text, transport: fetch().fn, research: tiktokVendors() }); } });
  expect(out.events.at(-1)?.type).toBe('result');
  expect(out.calls.filter(path => path.includes('mentor_turn_prepare')).length).toBe(2);
  const rows = (await db.query(`select c.status from turn_calls c join turns t on t.id=c.turn_id where t.actor_id=$1 and c.call_kind='tool' and c.status='ok'`, [f.actor])).rows;
  expect(rows.length).toBe(1);
});

// Deep review 2026-11-11, findings 2 and 9 (Owner 2026-11-11), as for a free chat (chat.integration.ts): a turn whose reply was not
// saved does not charge the user.
it('RUNTIME: CORE-PATH-V2 close: a mentor reply whose closing write fails is refunded in full, writes no checklist and is logged', async () => {
  const f = await setup(), closes: unknown[] = [];
  const credits = async () => (await db.query('select credits from profiles where id=$1', [f.actor])).rows[0].credits as number;
  const before = await credits();
  const open = transport((body, n) => body.model === ORGANIZER ? organized('gen-org-' + n, patch('Sell coffee to students'))
    : prose('gen-open-' + n, 'Welcome. What is your goal?'));
  const logged = vi.spyOn(logger, 'error').mockImplementation(() => undefined);
  try {
    const out = await turn(f, { text: 'HOST_OPEN_CURRENT_QUESTION', transport: open.fn, onClose: async (args, send) => {
      closes.push(args.p_close_kind);
      return args.p_close_kind === 'completed' ? { data: null, error: { message: 'TypeError: fetch failed' } } : send();
    } });
    expect(out.events.some(e => e.type === 'text'), JSON.stringify(out.events)).toBe(true);
    expect(out.events.at(-1)).toMatchObject({ type: 'error', code: 'TURN_DATABASE_UNAVAILABLE' });
    expect(closes).toEqual(['completed', 'failed']);
    const t = (await db.query(`select id,close_kind,settlement,charged_credits,absorbed_credits,delivered,failure_code from turns
      where actor_id=$1 order by id desc limit 1`, [f.actor])).rows[0];
    expect(t).toMatchObject({ close_kind: 'failed', settlement: 'done', charged_credits: 0, delivered: false, failure_code: 'turn_database_unavailable' });
    expect(t.absorbed_credits).toBeGreaterThan(0);
    expect(await credits()).toBe(before);
    expect((await db.query('select count(*)::int n from session_messages where session_id=$1 and visible', [f.session])).rows[0].n).toBe(0);
    expect(logged).toHaveBeenCalledWith('ai', 'turn_answer_unsaved', { kind: 'mentor', turnId: Number(t.id), code: 'TURN_DATABASE_UNAVAILABLE' });
  } finally { logged.mockRestore(); }
});

// Review of #1860 (Owner 2026-11-11: what was saved and delivered is charged by its receipts). A mentor reply cut off after text was
// shown: the shown prose is saved in the reply's own envelope, without a card and without a checklist write, and the turn closes as
// delivered; the freeze waits for the cut call's cost as any unknown cost does.
it('RUNTIME: CORE-PATH-V2 close: a mentor reply cut off after text was shown saves the shown part, without a card or a checklist write', async () => {
  const f = await setup();
  // The frame is read first, then the connection is lost (an error raised with the frame still queued would drop it unread).
  const cut: typeof fetch = async () => {
    let sent = false;
    return new Response(new ReadableStream({ pull(controller) {
      if (sent) return controller.error(new Error('connection lost'));
      sent = true;
      controller.enqueue(new TextEncoder().encode('data: ' + JSON.stringify({ id: 'gen-cut', object: 'chat.completion.chunk', created: 1, model: MENTOR,
        choices: [{ index: 0, delta: { role: 'assistant', content: 'Welcome. Your goal is ' }, finish_reason: null }] }) + '\n\n'));
    } }), { headers: { 'content-type': 'text/event-stream', 'x-generation-id': 'gen-cut' } });
  };
  const out = await turn(f, { text: 'HOST_OPEN_CURRENT_QUESTION', transport: cut });
  expect(out.events.some(e => e.type === 'text'), JSON.stringify(out.events)).toBe(true);
  expect(out.events.at(-1)).toMatchObject({ type: 'error', code: 'TURN_REPLY_CUT' });
  const t = (await db.query(`select id,close_kind,settlement,charged_credits,delivered,failure_code from turns
    where actor_id=$1 order by id desc limit 1`, [f.actor])).rows[0];
  expect(t).toMatchObject({ close_kind: 'completed', settlement: 'pending', charged_credits: null, delivered: true, failure_code: 'turn_reply_cut' });
  const saved = (await db.query(`select role,content from session_messages where session_id=$1 and turn_id=$2 and visible order by seq`,
    [f.session, t.id])).rows;
  expect(saved.map(m => m.role)).toEqual(['user', 'assistant']);
  expect(JSON.parse(saved[1]!.content)).toMatchObject({ format: 'agent-turn.v1', message: 'Welcome. Your goal is', card: null, stepId: 'step-0' });
  // One model call, left unknown with its provider id for the recovery lookup; the organizer was never called.
  expect((await db.query(`select status,cost_pending,provider_id from turn_calls where turn_id=$1 and call_kind='model' order by seq`, [t.id])).rows)
    .toEqual([{ status: 'unknown', cost_pending: true, provider_id: 'gen-cut' }]);
});

// POSITIONING-FIX 2026-12-07: the administrator switched the positioning module to Opus 5.5 mid-conversation. While the new model has no
// profile for this use, a turn is refused before anything opens (nothing charged, the message not stored); once it is admitted, the
// next turn goes to it with the whole conversation so far: the history is the saved messages, not anything of the previous model.
it('RUNTIME: POSITIONING-FIX: a module switched to another model goes on with the conversation, and is refused cleanly until admitted', async () => {
  const f = await setup();
  const said = 'I want to sell coffee to students', answered = 'Good. Who buys it?';
  const before = transport((_body, n) => prose('gen-a-' + n, answered));
  const first = await turn(f, { text: said, transport: before.fn, organizeAfter: false });
  expect(first.events.at(-1)?.type, JSON.stringify(first.events)).toBe('result');
  expect(before.bodies.map(b => b.model)).toEqual([MENTOR]);

  // The administrator puts the other model on the module; its route is not one the workspace may use (yet).
  const other = (await db.query("select value from system_settings where key='v3_summary_model_id'")).rows[0].value as string;
  await db.query('update modules set model_id=$1 where id=$2', [other, f.moduleId]);
  await db.query('update system_settings set value=$1 where key=$2',
    [JSON.stringify({ version: 1, allowedProviders: ['openai'] }), 'runtime_payg_providers']);
  clearCatalogCache();
  const turns = async () => Number((await db.query('select count(*) from turns where actor_id=$1', [f.actor])).rows[0].count);
  const opened = await turns();
  const refused = transport(() => { throw new Error('no call may be sent'); });
  const denied = await turn(f, { text: 'Students on campus', transport: refused.fn, organizeAfter: false });
  expect(denied.events).toEqual([{ type: 'error', code: 'TURN_MODEL_NOT_ADMITTED' }]);
  expect(refused.bodies).toEqual([]);
  expect(await turns()).toBe(opened);

  // Admitted: the next turn is the new model's, and it receives the earlier exchange in full.
  await db.query('update system_settings set value=$1 where key=$2', [JSON.stringify(PROVIDERS), 'runtime_payg_providers']);
  await db.query(`update system_settings set value=jsonb_set(value,'{thresholds}',value->'thresholds' || $1::jsonb)
    where key='billing_payg_start_thresholds'`, [JSON.stringify([{ model: ORGANIZER, purpose: 'skill', typicalUsd: '0.04' }])]);
  clearCatalogCache();
  const after = transport((_body, n) => prose('gen-b-' + n, 'Students on campus, then.', ORGANIZER));
  const second = await turn(f, { text: 'Students on campus', transport: after.fn, organizeAfter: false });
  expect(second.events.at(-1)?.type, JSON.stringify(second.events)).toBe('result');
  expect(after.bodies.map(b => b.model)).toEqual([ORGANIZER]);
  const sent = JSON.stringify(after.bodies[0]!.messages);
  expect(sent).toContain(said);
  expect(sent).toContain(answered);
  const settled = (await db.query("select state, close_kind from turns where actor_id=$1 order by id desc limit 1", [f.actor])).rows[0];
  expect(settled).toMatchObject({ state: 'closed', close_kind: 'completed' });
});

// Owner 2026-12-15: the positioning coach takes the images of a message as free chat does (turnImages.ts).
const screenshot = () => {
  const jpeg = syntheticJpeg(1170, 2048);
  return JPEG_DATA_URL_PREFIX + Buffer.concat([jpeg.subarray(0, -2), randomBytes(2048), Buffer.from([0xff, 0xd9])]).toString('base64');
};
it('RUNTIME: positioning coach images reach the coach with the message, are kept as chat photos, and never reach the organizer', async () => {
  const f = await setup({ image: true }), url = screenshot(), second = screenshot();
  const open = transport((body, n) => body.model === ORGANIZER ? organized('gen-org-' + n, JSON.stringify({ inputKind: 'answer', patches: [], notes: [] }))
    : prose('gen-open-' + n, 'Welcome. What is your goal?'));
  await turn(f, { text: 'HOST_OPEN_CURRENT_QUESTION', transport: open.fn });
  photoStore.uploads.length = 0; photoStore.removed.length = 0;
  const t = transport((body, n) => body.model === ORGANIZER ? organized('gen-org-' + n, patch('Sell coffee to students'))
    : prose('gen-reply-' + n, 'I can see both screenshots.'));
  const sent = await turn(f, { text: 'Here is my backend data', transport: t.fn, images: [url, second] });
  const result = sent.events.at(-1) as Extract<TurnEvent, { type: 'result' }>;
  expect(result.type, JSON.stringify(sent.events)).toBe('result');
  // The coach's request: the marked words, then both images, in the current user message; OpenRouter may not price an image.
  const coach = t.bodies.find(b => b.model === MENTOR)! as unknown as { messages: Array<{ role: string; content: unknown }>;
    provider: { max_price: { image: number } } };
  const user = coach.messages.at(-1)!;
  expect(user.role).toBe('user');
  const parts = user.content as Array<{ type: string; text?: string; image_url?: { url: string } }>;
  expect(parts.filter(p => p.type === 'image_url').map(p => p.image_url!.url)).toEqual([url, second]);
  expect(parts.find(p => p.type === 'text')!.text).toContain('[截图×2] Here is my backend data');
  expect(coach.provider.max_price.image).toBe(0);
  // The organizer reads words, never images.
  expect(JSON.stringify(t.bodies.filter(b => b.model === ORGANIZER))).not.toContain(url.slice(JPEG_DATA_URL_PREFIX.length, 200));
  // The conversation keeps the marked words; the photos are kept with this turn, by position.
  expect((await db.query("select content from session_messages where session_id=$1 and role='user' order by seq desc limit 1", [f.session])).rows)
    .toEqual([{ content: '[截图×2] Here is my backend data' }]);
  expect(photoStore.uploads.map(upload => upload.path.replace(/\.[0-9a-f-]{36}\.jpg$/, '')).sort())
    .toEqual([`${f.actor}/${f.session}.${result.turnId}.0`, `${f.actor}/${f.session}.${result.turnId}.1`]);
  expect(photoStore.removed).toEqual([]);
});

it('RUNTIME: positioning coach images are refused before anything opens on a model that does not read images, or on an opening', async () => {
  const plain = await setup(), t = transport(() => prose('gen-never', 'never'));
  const open = transport((body, n) => body.model === ORGANIZER ? organized('gen-org-' + n, JSON.stringify({ inputKind: 'answer', patches: [], notes: [] }))
    : prose('gen-open-' + n, 'Welcome.'));
  await turn(plain, { text: 'HOST_OPEN_CURRENT_QUESTION', transport: open.fn });
  const refused = await turn(plain, { text: 'look', transport: t.fn, images: [screenshot()] });
  expect(refused.events).toEqual([{ type: 'error', code: 'TURN_IMAGE_UNSUPPORTED' }]);
  const g = await setup({ image: true });
  expect((await turn(g, { text: 'HOST_OPEN_CURRENT_QUESTION', transport: t.fn, images: [screenshot()] })).events)
    .toEqual([{ type: 'error', code: 'TURN_IMAGE_INVALID' }]);
  expect(t.bodies).toHaveLength(0);
});

it('RUNTIME: profile kit charges a delivered draft once, excluding unusable and late failed receipts', async () => {
  const f = await setup({ fields: [{ id: 'profile_kit', title: '账号三件套', elicitation: 'agent_proposal' }] });
  const writerId = randomUUID(), modelName = 'google/gemini-4-neon';
  // The snapshot stores per-million prices. Use a visible draft charge alongside the tiny coach/organizer fixtures.
  await model(writerId, modelName, false, { prompt: '3', completion: '15' });
  clearCatalogCache();
  try {
    let mode = 'success';
    const t = transport(body => {
      const id = 'gen-' + randomUUID();
      if (body.model === MENTOR) return toolCall(id, 'draft_profile_kit', { brief: '只改简介', fallback: '教练备稿' });
      if (body.model === ORGANIZER) return organized(id, JSON.stringify({ inputKind: 'answer', patches: [], notes: [] }));
      if (mode === 'timeout') throw new DOMException('timeout', 'TimeoutError');
      return new Response(JSON.stringify({ id, model: body.model, object: 'chat.completion', created: 1,
        choices: [{ index: 0, message: { role: 'assistant', content: '新简介' }, finish_reason: mode === 'success' ? 'stop' : 'length' }],
        usage: { prompt_tokens: 1000, completion_tokens: 400, total_tokens: 1400, cost: mode === 'overrun' ? 1 : 0.009 } }), { headers: { 'x-generation-id': id } });
    });
    const request = { text: '帮我写简介', transport: t.fn, requestId: randomUUID() };
    const results = await Promise.all([turn(f, request), turn(f, request)]);
    const delivered = results.find(r => r.events.at(-1)?.type === 'result');
    expect(delivered?.events.at(-1), JSON.stringify(results.map(r => r.events))).toMatchObject({ type: 'result', chargedCredits: 6 });
    expect(delivered!.calls.filter(c => /^rpc\/(turn_|mentor_turn_prepare)/.test(c)).length).toBeLessThanOrEqual(12);
    await turn(f, request);
    expect(t.bodies.map(b => b.model)).toEqual([MENTOR, modelName, ORGANIZER]);
    expect(t.bodies[1]).toMatchObject({ max_tokens: 4096, reasoning: { effort: 'low' } });
    expect(await credits(f.actor)).toBe(994);
    for (mode of ['truncated', 'timeout']) {
      const out = await turn(f, { text: '再改一版', transport: t.fn });
      expect(out.events.at(-1), JSON.stringify(out.events)).toMatchObject({ type: 'result', chargedCredits: 1 });
      expect(out.events.filter(e => e.type === 'text')).toEqual([{ type: 'text', delta: '教练备稿' }]);
      expect(t.bodies.at(-2)?.model).toBe(modelName);
    }
    const receipts = async () => (await db.query(`select turn_id,status,actual_usd::float cost,superseded_at is not null replaced
      from turn_calls where actor_id=$1 and seq=2 order by turn_id`, [f.actor])).rows;
    const rows = await receipts();
    expect(rows).toMatchObject([{ status: 'ok', cost: 0.009 }, { status: 'ok', cost: 0.009, replaced: true }, { replaced: true }]);
    await db.query("select turn_call_record($1,$2,2,'ok',0.009,0.009,'{}',null,$3,null)", [f.actor, rows[2].turn_id, 'a'.repeat(64)]);
    expect((await receipts())[2]).toMatchObject({ cost: 0.009, replaced: true });
    expect(await credits(f.actor)).toBe(992);
    mode = 'success';
    const retry = transport((body, n) => n === 2 ? new Response('{}', { status: 408 })
      : t.fn('https://synthetic.invalid', { body: JSON.stringify(body) }));
    const retried = await turn(f, { text: '再改一版', transport: retry.fn });
    expect(retried.events.at(-1), JSON.stringify(retried.events)).toMatchObject({ type: 'result', chargedCredits: 6 });
    expect(retry.bodies.map(b => b.model)).toEqual([MENTOR, modelName, modelName, ORGANIZER]);
    expect((await receipts())[3]).toMatchObject({ replaced: true });
    expect(await credits(f.actor)).toBe(986);

    mode = 'overrun';
    const excess = await turn(f, { text: '再改一版', transport: t.fn });
    expect(excess.events.at(-1)).toMatchObject({ type: 'result', chargedCredits: 1 });
    expect((await db.query(`select actual_usd::float cost, budget_conflict, superseded_at is not null replaced
      from turn_calls where model_id=$1 order by turn_id desc,seq desc limit 1`, [writerId])).rows)
      .toEqual([{ cost: 1, budget_conflict: true, replaced: true }]);
    const count = t.bodies.length;
    const blocked = await turn(f, { text: '再改一版', transport: t.fn });
    expect(blocked.events.at(-1), JSON.stringify(blocked.events)).toMatchObject({ type: 'result', chargedCredits: 1 });
    expect(blocked.events.filter(e => e.type === 'text')).toEqual([{ type: 'text', delta: '教练备稿' }]);
    expect(t.bodies.slice(count).map(b => b.model)).toEqual([MENTOR, ORGANIZER]);
    expect(await credits(f.actor)).toBe(984);
  } finally {
    await db.query("update ai_models set is_active='false' where id=$1", [writerId]);
    clearCatalogCache();
  }
});

async function coachFixture() {
  const { coachAccess } = await import('../coachAccess');
  const { handleTurnRequest } = await import('./http');
  const { listBusinesses } = await import('../opc/businessArchive');
  const ids = ['goal','track','audience','platforms','benchmarks','resources','assets'];
  const f = await setup({ coachFlow:true, fields: ids.map(id => ({ id, title: id })) });
  const [business] = await listBusinesses(f.admin, f.actor);
  const who = { draftId: f.draftId, businessId: business!.businessId };
  const url = process.env.V3_LOCAL_REST!;
  const configs = { NODE_ENV:'development', SIM_ORIGIN:'http://127.0.0.1:5011', SIM_KEEP_COMPILED:'1',
    NEXT_PUBLIC_APP_URL:'http://127.0.0.1:5012', NEXT_PUBLIC_SUPABASE_URL:url, V3_RUNTIME_LOCAL_ENDPOINT:url,
    TURN_DATABASE_HOST:new URL(url).host };
  for (const [k,v] of Object.entries(configs)) vi.stubEnv(k,v);
  await db.query("update profiles set membership_level='pro' where id=$1",[f.actor]);
  await db.query("insert into system_settings(key,value) values('workspace_v3',$1) on conflict(key) do update set value=excluded.value",
    [JSON.stringify({version:1, enabled:true, userIds:[f.actor]})]);
  const setPilot = (enabled:boolean) => db.query("insert into system_settings(key,value) values('workspace_coach_local',$1) on conflict(key) do update set value=excluded.value",
    [JSON.stringify({enabled,actor:f.actor,moduleId:f.moduleId})]);
  await setPilot(true);
  const read = () => withCatalogRequest(() => coachAccess(f.admin, f.user, f.actor, who));
  const access = await read();
  expect(access?.bound?.sessionId).toBe(f.session);
  const scope = async () => {
    const b = (await read())!.bound!;
    return { ...who, projectId:b.projectId, roundId:b.roundId, version:b.version };
  };
  const request = (body:object, provider: ReturnType<typeof transport>['fn'], research = tiktokVendors(), calls:NewWork['calls']=admit) => withCatalogRequest(async () => {
    const response=await handleTurnRequest(new Request('http://127.0.0.1:5012/api/turn',{method:'POST',body:JSON.stringify(body)}),{
      authenticate:async()=>f.actor,rateLimited:async()=>false,userClient:()=>f.user,
      databaseHost:{declared:new URL(url).host,actual:new URL(url).host},
      screen:async()=>({blocked:false}),handReview:()=>{},
      chat:{admin:f.admin,clients:turnClients(f.admin),slots,transport:provider,research,newWork:{message:admit,calls}} as never,
    });
    return {status:response.status,result:await response.text()};
  });
  return {f,read,scope,access,setPilot,request};
}

it('RUNTIME: 80 delivered operations do not inflate the private retry index', async()=>{
  const f=await setup();
  await researchOn();
  const t=transport((body,n)=>body.model===ORGANIZER?organized('gen-org-'+n,patch('New information')):prose('gen-reply-'+n,'Checked.'));
  await turn(f,{transport:t.fn,text:'Check the draft.'});
  const operations=Array.from({length:80},()=>({id:randomUUID(),identityHash:'a'.repeat(64),quoteUnits:1,
    state:'succeeded',result:{items:[{title:'x'.repeat(4096)}]}}));
  await db.query(`select research_turn_apply($1,t,$2) from turns t where t.actor_id=$1 and t.session_id=$3
    and t.delivered and t.close_kind='completed'`,[f.actor,{operations},f.session]);
  expect((await db.query('select id from research_plans where session_id=$1',[f.session])).rowCount).toBe(80);
  const prepared=(await db.query('select mentor_turn_prepare($1,$2,true,null) data',[f.actor,f.session])).rows[0].data;
  console.log('80 delivered operations, bytes:',Buffer.byteLength(JSON.stringify(prepared.priorOperations)),Buffer.byteLength(JSON.stringify(prepared)));
  expect(prepared.priorOperations).toEqual({});
});

it.each(['original','unknown','failed'] as const)('RUNTIME: interrupted fetch keeps both priced and unusable batches private and never repeats the sixth lookup (%s)', async state=>{
  const f=await setup();
  await researchOn();
  const links=['aa_one','bb_two','cc_three'], sent:string[]=[];
  const research=tiktokVendors(async call=>{sent.push(call.account+':'+call.kind);});
  const vendor=research.vendors!.tikhub;
  research.vendors!.tikhub=async (call,deps)=>{
    const answer=await vendor(call,deps);
    return sent.length===6 ? {...answer,outcome:'failed',reason:'UPSTREAM',items:[]} : answer;
  };
  const text='Check '+links.map(a=>'https://www.tiktok.com/@'+a).join(' ');
  const fresh=()=>transport((body,n)=>body.model===ORGANIZER?organized('gen-org-'+n,patch('New information')):
    n===1?toolCall('gen-reply-1','benchmark_fetch',{accounts:links.map(account=>({platform:'tiktok',account})),
      source:{kind:'user_message',messageId:null}}):prose('gen-reply-'+n,'Checked.'));
  await turn(f,{transport:fresh().fn,text,research,onClose:async(args,send)=>{
    await db.query("update turns set opened_at=now()-interval '26 hours',updated_at=now()-interval '16 minutes' where id=$1",[args.p_turn_id]);
    // The last paid lookup may have no result object to carry a recovery marker.
    if(state!=='original') expect((await db.query(`update turn_call_raw r set body=
      jsonb_set(jsonb_set(r.body::jsonb,'{-1,state}',to_jsonb($2::text)),'{-1,result}','null')::text
      from turn_calls c where c.turn_id=$1 and r.turn_id=c.turn_id and r.seq=c.seq
        and c.call_kind='tool' and c.status='unusable'`,[args.p_turn_id,state])).rowCount).toBe(1);
    await db.query("select turn_recover($1,$2,'interrupt')",[f.actor,args.p_turn_id]);
    return send();
  }});
  const rows=await db.query("select status from turn_calls where actor_id=$1 and call_kind='tool' order by seq",[f.actor]);
  expect(rows.rows.map(r=>r.status)).toEqual(['ok','unusable']);
  expect((await db.query('select close_kind,delivered,charged_credits from turns where actor_id=$1',[f.actor])).rows)
    .toEqual([{close_kind:'interrupted',delivered:false,charged_credits:0}]);
  expect((await db.query('select id from research_plans where session_id=$1',[f.session])).rowCount).toBe(6);
  const prior=(await db.query("select mentor_turn_prepare($1,$2,true,null)->'priorOperations' data",[f.actor,f.session])).rows[0].data;
  expect(Object.keys(prior)).toHaveLength(6);
  if(state!=='original') expect(Object.values(prior)).toContainEqual(expect.objectContaining({state,result:null}));
  const retry=await turn(f,{transport:fresh().fn,text,research});
  expect(retry.events.at(-1)).toMatchObject({type:'result'});
  expect(new Set(sent).size).toBe(6);
  expect(retry.calls.filter(c => c === 'rpc/mentor_turn_prepare')).toHaveLength(1);
  expect(retry.calls).not.toContain('rpc/research_runtime_read');
  const linksUsed = await db.query(`select m.role, o.state, p.actor_id, p.session_id from session_messages m
    cross join lateral unnest(m.research_operation_ids) id_used
    join research_operations o on o.id=id_used join research_plans p on p.id=o.plan_id
    where m.session_id=$1`, [f.session]);
  expect(linksUsed.rows.length).toBeGreaterThan(0);
  for (const row of linksUsed.rows) expect(row).toEqual({role:'assistant',state:'succeeded',actor_id:f.actor,session_id:f.session});
  expect(sent).toHaveLength(6);
});

const refuseCalls = (reason:'paused'|'call_limited'):NewWork['calls'] => async()=>({ok:false,reason,retryAfter:60});
it.each(['success','paused','call_limited','youtube'] as const)('RUNTIME: legacy mentor keeps unknown benchmark attempts on resume %s',async gate=>{
  const f=await setup();
  const youtube = gate==='youtube';
  await researchOn(undefined,youtube);
  const links=['aa_one','bb_two','cc_three'];
  const accounts=links.map(account=>({platform:'tiktok',account}));
  if(youtube) accounts.unshift({platform:'youtube',account:'https://youtube.com/@Some-Name'});
  const sent:string[]=[];
  const research=tiktokVendors(async call=>{
    sent.push(call.account+':'+call.kind);
    if(youtube ? call.kind==='channel_id' : sent.length===2)throw new Error('response lost');
  });
  const t=transport((body,n)=>body.model===ORGANIZER?organized('gen-org-'+n,patch('New information')):
    n===1?toolCall('gen-reply-1','benchmark_fetch',{accounts,
      source:{kind:'user_message',messageId:null}}):prose('gen-reply-'+n,'Checked.'));
  const text='Check '+(youtube?'https://youtube.com/@Some-Name ':'')+links.map(a=>'https://www.tiktok.com/@'+a).join(' ');
  await db.query('update profiles set credits=31 where id=$1',[f.actor]);
  const first=await turn(f,{transport:t.fn,text,research});
  expect(first.events.at(-1)).toMatchObject({code:'TURN_PAUSED_FOR_CREDITS'});
  expect(sent).toHaveLength(5);
  const {id:resumeOf}=(await db.query("select id::int id from turns where actor_id=$1 and state='paused'",[f.actor])).rows[0];
  await db.query('update profiles set credits=credits+1000 where id=$1',[f.actor]);
  if(gate!=='success'){
    const blocked=await turn(f,{transport:t.fn,text,research,resumeOf,newWork:{message:admit,calls:refuseCalls(youtube?'call_limited':gate)}});
    expect(blocked.events.at(-1)).toMatchObject({code:gate==='paused'?'TURN_NEW_CALLS_PAUSED':'TURN_RATE_LIMITED'});
    expect(sent).toHaveLength(5);
    const fresh=transport((body,n)=>body.model===ORGANIZER?organized('gen-org-'+n,patch('New information')):
      n===1?toolCall('gen-reply-1','benchmark_fetch',{accounts,
        source:{kind:'user_message',messageId:null}}):prose('gen-reply-'+n,'Checked.'));
    const next=await turn(f,{transport:fresh.fn,text,research});
    expect(next.events.at(-1)).toMatchObject({type:'result'});
    expect(sent).toHaveLength(youtube ? 7 : 6);
    expect(new Set(sent).size).toBe(youtube ? 7 : 6);
    if(youtube) expect(sent.filter(key=>key.endsWith(':channel_id'))).toHaveLength(1);
    return;
  }
  const next=await turn(f,{transport:t.fn,text,research,resumeOf});
  expect(next.events.at(-1)).toMatchObject({type:'result'});
  expect(sent).toHaveLength(6);
  expect(new Set(sent).size).toBe(6);
  expect(t.bodies.map(b=>b.model)).toEqual([MENTOR,MENTOR,ORGANIZER]);
});

it.each(['normal','overdue','edit','lower-cap','expired-private','config-private','unknown','paused','call_limited','completed','completed-confirm','completed-accept'])('RUNTIME: workspace coach pilot changed benchmark pause after five queries (%s)', async scenario => {
  try {
    const complete = scenario.startsWith('completed');
    const { f, scope, request } = await coachFixture();
    const service = opcService(f.user, f.admin, undefined, f.actor);
    const current = await service.read(f.draftId), info = current.information['step-0'], bound = await scope();
    const values = Object.fromEntries(info.schema.map((field:{id:string}) =>
      [field.id, {status:'confirmed',nature:'fact',value:'Synthetic bakery'}]));
    const confirmed = await service.confirmStep({ draftId:f.draftId, sessionId:f.session, moduleId:f.moduleId, stepId:'step-0',
      projectId:bound.projectId, roundId:bound.roundId, requestId:randomUUID(), expectedVersion:bound.version,
      expectedReviewVersion:current.snapshot.steps['step-0'].reviewVersion, baseline:info.values??{}, updates:{}, values, upstream:{} });
    expect(confirmed.ok).toBe(true);
    await researchOn();
    const links = ['aa_one', 'bb_two', 'cc_three'];
    // The first reply plus the first five-query hold fit, but a second batch cannot start.
    const sent: string[] = [];
    if (scenario === 'completed-accept') {
      const text = '每周仅有一小时';
      const patches = [{stepId:'step-0',fieldId:'resources',value:text,nature:'fact',status:'provisional',basis:'user_statement'}];
      const prep = transport((body,n) => body.model===ORGANIZER
        ? organized('gen-org-'+n,JSON.stringify({inputKind:'answer',patches,notes:[]}))
        : prose('gen-reply-'+n,'请确认时间。'));
      const change=await request({kind:'mentor',organizeAfter:true,sessionId:f.session,moduleId:f.moduleId,stepId:'step-1',text,
        requestId:randomUUID(),coach:await scope()},prep.fn);
      expect(change.result).toContain('"type":"result"');
    }
    // Synthetic organizer at $60 per million output tokens: its 2048 tokens cannot fit after the six lookups.
    if (complete) {
      const organizerId = (await db.query("select value from system_settings where key='v3_summary_model_id'")).rows[0].value;
      await db.query(`update ai_models set config=jsonb_set(config,'{pricing,endpoints,0,base,completion}','"60"') where id=$1`, [organizerId]);
      clearCatalogCache();
    }
    await db.query('update profiles set credits=$2 where id=$1', [f.actor, complete ? 61 : 31]);
    const research = tiktokVendors(async call => { sent.push(call.account + ':' + call.kind);
      if (['unknown','paused','call_limited','expired-private','config-private'].includes(scenario) && sent.length === 2) throw new Error('supplier response lost');
    });
    const t = transport(async (body, n) => {
      if (body.model === ORGANIZER) return organized('gen-org-' + n, JSON.stringify({ inputKind: 'answer', patches: [], notes: [] }));
      if (n === 1) return toolCall('gen-reply-1', 'benchmark_fetch', { accounts: links.map(account => ({ platform: 'tiktok', account })),
        source: { kind: 'user_message', messageId: null } });
      return prose('gen-reply-' + n, 'Checked.');
    });
    const coach = await scope(), stepId = 'step-1', sessionId = f.session, moduleId = f.moduleId;
    const text = 'Check ' + links.map(a => 'https://www.tiktok.com/@' + a).join(' ');
    let rootRequestId:string=randomUUID();
    if (scenario === 'edit') {
      const card=randomUUID();
      await db.query("select research_card_create($1,$2,$3,null,$4)", [f.actor,card,sessionId,
        {kind:'keywords',options:links.map((text,i)=>({id:'k'+i,text}))}]);
      const choice=await rest().rpc('research_card_confirm',{a:f.actor,p_card:card,p:{selected:['k0','k1','k2']}});
      expect(choice.error).toBeNull();
      rootRequestId=choice.data.confirmationId;
    }
    const first = await request({ kind: 'mentor', organizeAfter: true, sessionId, moduleId, stepId, text,
      requestId: rootRequestId, coach }, t.fn, research);
    expect(first.result, first.result).toContain('TURN_PAUSED_FOR_CREDITS');
    expect(sent).toHaveLength(complete ? 6 : 5);
    const { id: resumeOf } = (await db.query("select id::int id from turns where actor_id=$1 and state='paused'", [f.actor])).rows[0];
    // Recovery has not claimed this pause yet. The preparation window may already exclude its raw batches.
    const retry = async () => {
      expect((await db.query('select account from research_benchmarks where session_id=$1',[sessionId])).rows).toEqual([]);
      expect((await db.query('select research_rounds,research_qualified from opc_drafts where draft_id=$1',[f.draftId])).rows[0])
        .toMatchObject({research_rounds:0,research_qualified:0});
      const evidence=await rest().rpc('research_user_evidence',{a:f.actor,p_limit:10,p_cursor_time:null,p_cursor_id:null});
      expect(evidence.data).toHaveLength(5);
      for (const row of evidence.data as unknown[]) expect(row).toMatchObject({sources:[],query:null});
      expect((await db.query("select charged_credits from turns where session_id=$1 order by id desc limit 1",[sessionId])).rows)
        .toEqual([{charged_credits:0}]);
      const fresh=transport((body,n)=>body.model===ORGANIZER?organized('gen-org-'+n,JSON.stringify({inputKind:'answer',patches:[],notes:[]})):
        n===1?toolCall('gen-reply-1','benchmark_fetch',{accounts:links.map(account=>({platform:'tiktok',account})),
          source:{kind:'user_message',messageId:null}}):prose('gen-reply-'+n,'Checked.'));
      const next=await request({kind:'mentor',organizeAfter:true,sessionId,moduleId,stepId,text,requestId:randomUUID(),coach:await scope()},fresh.fn,research);
      expect(next.result,next.result).toContain('"type":"result"');
      expect(sent).toHaveLength(6);
      expect(new Set(sent).size).toBe(6);
      expect(sent[5]).toContain('cc_three');
      expect((await db.query('select account from research_benchmarks where session_id=$1',[sessionId])).rows).toContainEqual({account:'cc_three'});
      if (scenario === 'edit' || scenario === 'config-private') {
        const binding = { ...coach, stepId, moduleId, knownTurnId:resumeOf };
        const readClose = (patch:object={}) => rest().rpc('turn_coach_session_view', {p_actor_id:f.actor,p_session_id:sessionId,
          p_after_seq:0,p_root_request_id:rootRequestId,p_coach_scope:{...binding,...patch}});
        const exact=await readClose();
        expect(exact.error).toBeNull();
        expect(exact.data.lastTurn.closeKind).toBe('completed');
        expect(exact.data.matchedClose).toMatchObject({rootRequestId,delivered:false,closeKind:'failed'});
        expect(exact.data.matchedClose.turnId).toBeLessThan(exact.data.lastTurn.turnId);
        if (scenario==='config-private') expect(exact.data.matchedClose.turnId).toBeGreaterThan(resumeOf);
        if (scenario==='edit') {
          const changed = {version:coach.version+1,confirmationId:rootRequestId};
          const replayed=await readClose(changed);
          expect(replayed.error).toBeNull();
          expect(replayed.data.matchedClose).toEqual(exact.data.matchedClose);
          for (const mismatch of [{confirmationId:randomUUID()},{knownTurnId:exact.data.lastTurn.turnId},{knownTurnId:undefined}])
            expect((await readClose({...changed,...mismatch})).data.matchedClose).toBeNull();
        }
        for (const wrong of [{knownTurnId:exact.data.lastTurn.turnId},{version:coach.version+1},{stepId:'step-0'},
          ...['draftId','projectId','businessId','roundId','moduleId'].map(key=>({[key]:randomUUID()}))]) {
          const denied = await readClose(wrong);
          expect(denied.data?.matchedClose ?? null).toBeNull();
        }
      }
      if (scenario === 'edit') {
        const history = await rest().rpc('research_user_evidence',{a:f.actor,p_limit:10,p_cursor_time:null,p_cursor_id:null});
        const urls = links.flatMap(name => Array.from({length:25},(_,i) => 'https://example.test/'+name+'/'+i));
        expect(history.data.flatMap((row: { sources:string[] }) => row.sources).sort()).toEqual(urls.sort());
        // Same synthetic missing-source fixture as V2-5d above, scoped to this transaction.
        await db.query('begin');
        try {
          await db.query('set local session_replication_role=replica');
          await db.query(`insert into opc_account_strategy_drafts(account_project_id,draft_id,actor_id,base_source_version_id,root_source_version_id,base_account_revision)
            values($3,$1,$2,$3,$3,1)`, [f.draftId, f.actor, randomUUID()]);
          await db.query('set local session_replication_role=origin');
          expect((await db.query('select research_user_evidence($1,10,null,null) records',[f.actor])).rows[0].records).toEqual([]);
        } finally {await db.query('rollback');}
        for(const sql of ["update bill2_drafts set revoked=true where id=$1",
          "update runtime_sessions set content_deleted_at=now() where id=(select session_id from opc_drafts where draft_id=$1)"]){
          await db.query('begin');
          try {
            await db.query(sql,[f.draftId]);
            const denied = await db.query('select research_user_evidence($1,10,null,null) records',[f.actor]);
            expect(denied.rows[0].records).toEqual([]);
          } finally {await db.query('rollback');}
        }
      }
    };
    if (scenario === 'expired-private') {
      const recover = () => db.query("select turn_recover($1,$2,'expire') r",[f.actor,resumeOf]);
      expect((await recover()).rows[0].r.skipped).toBe(true);
      await db.query("update turns set opened_at=now()-interval '25 hours',updated_at=now()-interval '24 hours 1 second' where id=$1", [resumeOf]);
      await db.query('begin');
      try {
        expect((await recover()).rows[0].r.skipped).not.toBe(true);
        expect((await db.query('select id from research_plans where turn_id=$1',[resumeOf])).rowCount).toBe(5);
      } finally { await db.query('rollback'); }
      expect((await db.query('select id from research_plans where turn_id=$1',[resumeOf])).rowCount).toBe(0);
      expect((await db.query("select active_turn_id::int from runtime_sessions where id=$1",[sessionId])).rows[0].active_turn_id).toBe(resumeOf);
      expect((await recover()).rows[0].r.skipped).not.toBe(true);
      expect((await recover()).rows[0].r.skipped).toBe(true);
      expect(await credits(f.actor)).toBe(31);
      await db.query('update profiles set credits=credits+1000 where id=$1',[f.actor]);
      await retry();
      return;
    }
    if (scenario === 'edit' || complete) {
      const { opcRouter } = await import('../../routers/opc');
      const info = (await service.read(f.draftId)).information[stepId];
      const values = Object.fromEntries(info.schema.map((field:{id:string}) =>
        [field.id,{status:'confirmed',nature:'fact',value:'New positioning'}]));
      const caller = opcRouter.createCaller({headers:new Headers(),user:{id:f.actor},isEmailVerified:true,hasSupabaseAdminPrivileges:true,
        supabase:f.user,supabasePublic:f.user,supabaseAdmin:f.admin} as never);
      const before = await service.read(f.draftId);
      if (scenario==='completed-confirm') {
        const result=await withCatalogRequest(()=>caller.confirmStep({draftId:f.draftId,sessionId,moduleId,stepId,
          projectId:coach.projectId,roundId:coach.roundId,requestId:randomUUID(),expectedVersion:coach.version,
          expectedReviewVersion:before.snapshot.steps[stepId].reviewVersion,baseline:info.values??{},updates:{},values,
          upstream:{'step-0':before.snapshot.steps['step-0'].version}}));
        expect(result.ok).toBe(true);
      } else if (scenario==='completed-accept') {
        const update=before.information['step-0'].meta.resources.suggestion;
        await withCatalogRequest(()=>caller.captureResolve({draftId:f.draftId,stepId:'step-0',fieldId:'resources',requestId:randomUUID(),
          executionId:update.executionId,hash:update.hash,action:'accept',expectedVersion:before.snapshot.steps['step-0'].version}));
      } else await withCatalogRequest(()=>caller.information({draftId:f.draftId,stepId,expectedVersion:coach.version,requestId:randomUUID(),values}));
      const ended = await db.query(`select t.delivered,t.charged_credits,s.active_turn_id from turns t
        join runtime_sessions s on t.session_id=s.id where t.id=$1`,[resumeOf]);
      if (complete) {
        expect(ended.rows[0]).toMatchObject({delivered:true,active_turn_id:null});
        expect(ended.rows[0].charged_credits).toBeGreaterThan(0);
        const after=await service.read(f.draftId);
        if (scenario==='completed-accept') expect(after.information['step-0'].values.resources.value).toBe('每周仅有一小时');
        else expect(after.information[stepId].values[info.schema[0].id].value).toBe('New positioning');
        expect(t.bodies.map(b=>b.model)).toEqual([MENTOR,MENTOR]);
        const stored = await db.query(`select account,operation_ids from research_benchmarks
          where turn_id=$1 and session_id=$2 order by account`, [resumeOf,sessionId]);
        expect(stored.rows.map(r=>r.account)).toEqual(links);
        expect(new Set(stored.rows.flatMap(r=>r.operation_ids)).size).toBe(6);
        const progress = await db.query('select research_rounds from opc_drafts where draft_id=$1', [f.draftId]);
        expect(progress.rows[0].research_rounds).toBe(1);
        const billed = await db.query(`select (usage->>'subcalls')::int n from turn_calls
          where turn_id=$1 and call_kind='tool' and status='ok' order by seq`, [resumeOf]);
        expect(billed.rows.map(r=>r.n)).toEqual([5,1]);
        expect(sent).toHaveLength(6);
        return;
      }
      expect(ended.rows).toEqual([{delivered:false, charged_credits:0, active_turn_id:null}]);
      expect(await credits(f.actor)).toBe(31);
      expect(sent).toHaveLength(5);
      expect(t.bodies.map(b => b.model)).toEqual([MENTOR]);
      await db.query('update profiles set credits=credits+1000 where id=$1',[f.actor]);
      const view=await rest().rpc('turn_session_view',{p_actor_id:f.actor,p_session_id:sessionId,p_after_seq:0});
      expect(view.data).toMatchObject({lastTurn:{failureCode:'coach_step_changed:'+rootRequestId}});
      await retry();
      return;
    }
    if (scenario === 'overdue') await db.query("update turns set opened_at=now()-interval '25 hours',updated_at=now()-interval '24 hours 1 second' where id=$1", [resumeOf]);
    await db.query('update profiles set credits=credits+1000 where id=$1', [f.actor]);
    if (scenario==='config-private') {
      const original = f.admin.rpc.bind(f.admin);
      let carried=false, retained=0;
      const spy=vi.spyOn(f.admin,'rpc').mockImplementation(((name:string, args:Record<string,unknown>, options?:object)=>{
        if(carried && name==='read_skill_package') return Promise.resolve({data:null,error:{message:'offline'}});
        const result=original(name,args,options);
        if(name!=='turn_open') return result;
        return result.then(async response=>{
          if (!response.error) {
            carried=true;
            retained=(await db.query('select id from research_plans where turn_id=$1',[resumeOf])).rowCount ?? 0;
          }
          return response;
        });
      }) as unknown as typeof original);
      clearCatalogCache();
      (await import('../skills/loader')).clearSkillResourceCache();
      const out=await request({kind:'resume',sessionId,requestId:randomUUID(),resumeOf,coach:{...coach,moduleId,stepId}},t.fn,research);
      spy.mockRestore();
      clearCatalogCache();
      expect(carried,out.result).toBe(true);
      expect(retained).toBe(5);
      expect(out.result,out.result).toContain('"type":"error"');
      expect(sent).toHaveLength(5);
      await retry();
      return;
    }
    if(scenario==='paused'||scenario==='call_limited'){
      const blocked=await request({kind:'resume',sessionId,requestId:randomUUID(),resumeOf,coach:{...coach,moduleId,stepId}},t.fn,research,refuseCalls(scenario));
      const reason=scenario==='paused'?'TURN_NEW_CALLS_PAUSED':'TURN_RATE_LIMITED';
      expect(blocked.result,blocked.result).toContain(reason);
      const closed=await rest().rpc('turn_session_view',{p_actor_id:f.actor,p_session_id:sessionId,p_after_seq:0});
      expect(closed.data).toMatchObject({lastTurn:{failureCode:reason.toLowerCase()+':'+rootRequestId}});
      expect(sent).toHaveLength(5);
      await retry();
      return;
    }
    const resume = () => request({ kind: 'resume', sessionId, requestId: randomUUID(), resumeOf,
      coach: { ...coach, moduleId, stepId } }, t.fn, research);
    if (scenario === 'lower-cap') {
      await researchOn({maxSubcallsPerRound:5,discoverSubcalls:5});
      const resumed=await resume();
      expect(resumed.result,resumed.result).toContain('"type":"result"');
      expect(sent).toHaveLength(5);
      const history=await rest().rpc('research_user_evidence',{a:f.actor,p_limit:10,p_cursor_time:null,p_cursor_id:null});
      expect(history.data).toHaveLength(5);
      for (const row of history.data as unknown[]) expect(row).toMatchObject({sources:[],query:null});
      expect((await db.query('select account from research_benchmarks where session_id=$1',[sessionId])).rowCount).toBe(0);
      return;
    }
    const race = await Promise.all([resume(), resume()]);
    expect(race.filter(r => r.result.includes('"type":"result"')), JSON.stringify(race)).toHaveLength(1);
    expect(sent).toHaveLength(6);
    expect(new Set(sent).size).toBe(6);
    expect(t.bodies.map(b => b.model)).toEqual([MENTOR, MENTOR, ORGANIZER]);
    if (scenario === 'unknown') {
      const calls = await db.query(`select c.status, c.usage->>'subcalls' n from turn_calls c where c.actor_id=$1 and call_kind='tool' order by turn_id`,[f.actor]);
      expect(calls.rows).toHaveLength(2);
      expect(calls.rows[0].status).not.toBe('ok');
      expect(calls.rows[1].n).toBe('1');
      return;
    }
    expect((await db.query('select account from research_benchmarks where session_id=$1 order by account', [sessionId])).rows.map(r => r.account)).toEqual(links);
    const rows = (await db.query(`select (c.usage->>'subcalls')::int n,t.charged_credits,t.policy->'limits' limits,t.policy->'carriedCredits' carried from turn_calls c
      join turns t on t.id=c.turn_id where t.actor_id=$1 and c.call_kind='tool' order by t.id`, [f.actor])).rows;
    expect(rows.map(r => r.n)).toEqual([5, 1]);
    expect(rows[0].charged_credits).toBe(0);
    expect(rows[1].limits.toolRows).toBe(rows[0].limits.toolRows - 1);
    expect(rows[1].limits.model).toBeLessThanOrEqual(rows[0].limits.model - 1);
    expect(rows[1].carried).toBeGreaterThan(0);
    const costs = await db.query(`select ceil((t.policy->>'q')::numeric * sum(c.nominal_usd*c.multiplier))::int cost
      from turns t join turn_calls c on t.id=c.turn_id where t.actor_id=$1 and c.status='ok'
      group by t.id,t.policy order by t.id`, [f.actor]);
    expect(costs.rows).toHaveLength(2);
    expect(rows[1].carried).toBe(costs.rows[0].cost);
    expect(rows[1].charged_credits).toBe(costs.rows[0].cost + costs.rows[1].cost);
    expect(await credits(f.actor)).toBe(1031 - rows[1].charged_credits);
  } finally { vi.unstubAllEnvs(); }
});

it.each([false,true])('RUNTIME: workspace coach pilot closes a confirmed missing pause envelope without charging (first read lost %s)', async lost => {
  try {
    const { f, scope, request } = await coachFixture();
    const original = f.admin.rpc.bind(f.admin);
    let unavailable = lost;
    const spy = vi.spyOn(f.admin, 'rpc').mockImplementation(((name: string, args: Record<string, unknown>) => {
      if(name==='turn_resume_read' && unavailable) {
        unavailable=false;
        return Promise.resolve({data:null,error:{message:'read temporarily unavailable'}});
      }
      return name === 'turn_pause_save' ? Promise.resolve({ data: null, error: { message: 'write failed' } })
        : original(name, args);
    }) as typeof original);
    const t = transport((_, n) => prose('gen-reply-' + n, '已生成'));
    await db.query('update profiles set credits=1 where id=$1', [f.actor]);
    const asked = { kind: 'mentor', organizeAfter: true, sessionId: f.session, moduleId: f.moduleId,
      stepId: 'step-0', text: '测试记录写入失败', requestId: randomUUID(), coach: await scope() };
    const first = await request(asked, t.fn);
    expect(first.result, first.result).toContain('TURN_RESUME_INPUT_LOST');
    expect(spy.mock.calls.filter(([name]) => name === 'turn_pause_save')).toHaveLength(2);
    const result = await db.query(`select t.state, charged_credits, failure_code, active_turn_id
      from turns t join runtime_sessions s on s.id=t.session_id where t.actor_id=$1`, [f.actor]);
    expect(result.rows).toEqual([{ state: 'closed', charged_credits: 0, failure_code: 'resume_input_lost', active_turn_id: null }]);
    expect(await credits(f.actor)).toBe(1);
  } finally { vi.restoreAllMocks(); vi.unstubAllEnvs(); }
});

it('RUNTIME: workspace coach pilot changed version delivers only once and never overwrites the edit', async () => {
  try {
    const {f, scope, request, read, setPilot} = await coachFixture();
    const coach = await scope(), stepId = 'step-0', sessionId = f.session;
    await db.query('update profiles set credits=1 where id=$1',[f.actor]);
    const provider = transport(() => prose('gen-paused','这是暂停前已生成的回答。'));
    const asked = {kind:'mentor', organizeAfter:true, sessionId, moduleId:f.moduleId, stepId, text:'保留回答', requestId:randomUUID(), coach};
    expect((await request(asked,provider.fn)).result).toContain('TURN_PAUSED_FOR_CREDITS');
    const {id:turnId} = (await db.query("select id::int id from turns where actor_id=$1 and state='paused'",[f.actor])).rows[0];
    const binding = {...coach,moduleId:f.moduleId,stepId};
    const finish = (extra={}) => request({kind:'finishChangedCoach', turnId, sessionId, coach:binding,...extra},provider.fn);
    const service = opcService(f.user,f.admin,undefined,f.actor);
    const original = Object.fromEntries(['goal','track','audience','platforms','benchmarks','resources','assets'].map(id =>
      [id, { value:'',status:'unknown',nature:'unknown' }]));
    const edit = (expectedVersion:number) => service.information({draftId:f.draftId,requestId:randomUUID(),stepId,expectedVersion,
      values:{...original,goal:{value:'保留新的目标',status:'confirmed',nature:'fact'}}});
    await edit(coach.version+1).catch(()=>null);
    expect((await scope()).version).toBe(coach.version);
    expect((await finish()).status).toBe(403);
    await edit(coach.version);
    expect((await read())!.bound!.version).toBeGreaterThan(coach.version);
    for(const extra of [{turnId:turnId+1},{sessionId:randomUUID()},{coach:{...binding,version:binding.version+1}},
      {coach:{...binding,stepId:'step-1'}},{coach:{...binding,businessId:randomUUID()}}])
      expect((await finish(extra)).status).toBe(403);
    await setPilot(false);
    expect((await finish()).status).toBe(403);
    await setPilot(true);
    const resume = request({kind:'resume',resumeOf:turnId,coach:binding,sessionId,requestId:randomUUID()},provider.fn);
    const [first,second,stale] = await Promise.all([finish(),finish(),resume]);
    expect([first.status,second.status]).toContain(200);
    expect(stale.status).toBe(403);
    expect((await finish()).status).toBe(403);
    expect(provider.bodies.map(b=>b.model)).toEqual([MENTOR]);
    const delivered = await db.query(`select m.content,t.charged_credits,s.active_turn_id from turns t
      join runtime_sessions s on s.id=t.session_id join session_messages m on m.turn_id=t.id
      where t.id=$1 and m.role='assistant'`,[turnId]);
    expect(delivered.rows).toEqual([{content:expect.stringContaining('暂停前已生成的回答'),charged_credits:1,active_turn_id:null}]);
    expect(await credits(f.actor)).toBe(0);
    expect((await service.read(f.draftId)).information[stepId].values.goal.value).toBe('保留新的目标');
  } finally { vi.unstubAllEnvs(); }
});

it.each(['confirm','accept','reconfirm','reconfirm-carry','carry','expire','race'])('RUNTIME: workspace coach pilot changed pause and %s', async mode => {
  try {
    const { f, scope, request } = await coachFixture();
    const { afterCoachEdit } = await import('./coachPause');
    const { coachResume } = await import('./resumeTurn');
    const { admitCoachReport } = await import('../coachAccess');
    const { moduleId, draftId, session:sessionId, actor:actorId } = f;
    const service = opcService(f.user,f.admin,undefined,actorId);
    const upstream:Record<string,number> = {};
    async function confirm(stepId:string) {
      const current = await service.read(draftId), info = current.information[stepId], bound = await scope();
      const values = Object.fromEntries(info.schema.map((field:{id:string}) =>
        [field.id, {status:'confirmed',nature:'fact',value:'Synthetic bakery'}]));
      const confirmed = await service.confirmStep({ draftId, sessionId, moduleId, stepId,
        projectId:bound.projectId, roundId:bound.roundId, requestId:randomUUID(), expectedVersion:bound.version,
        expectedReviewVersion:current.snapshot.steps[stepId].reviewVersion, baseline:info.values??{}, updates:{}, values, upstream:{...upstream} });
      expect(confirmed.ok).toBe(true);
      upstream[stepId] = (await service.read(draftId)).snapshot.steps[stepId].version;
    }
    const correction = mode==='accept'||mode==='reconfirm'||mode==='reconfirm-carry';
    if(mode==='confirm'||correction){
      await confirm('step-0');
      await confirm('step-1');
      await researchOn();
    }
    const stepId = mode==='confirm'||correction?'step-2':'step-0', coach = await scope();
    const { opcRouter } = await import('../../routers/opc');
    const caller=opcRouter.createCaller({headers:new Headers(),user:{id:actorId},isEmailVerified:true,hasSupabaseAdminPrivileges:true,
      supabase:f.user,supabasePublic:f.user,supabaseAdmin:f.admin} as never);
    if(correction){
      const text = '每周仅有一小时';
      const patches = [{stepId:'step-0',fieldId:'resources',value:text,nature:'fact',status:'provisional',basis:'user_statement'}];
      const prep = transport((body,n) => body.model===ORGANIZER
        ? organized('gen-org-'+n,JSON.stringify({inputKind:'answer',patches,notes:[]}))
        : prose('gen-reply-'+n,'请确认时间。'));
      const change = await request({kind:'mentor',organizeAfter:true,sessionId,moduleId,stepId,text,requestId:randomUUID(),coach},prep.fn);
      expect(change.result).toContain('"type":"result"');
    }
    await db.query('update profiles set credits=1 where id=$1',[actorId]);
    const provider = transport(() => prose('gen-paused','已为您保留的旧回复。'));
    const asked = {kind:'mentor', organizeAfter:true, sessionId, moduleId, stepId, text:'继续定位',requestId:randomUUID(),coach};
    const result = await request(asked,provider.fn);
    expect(result.result,result.result).toContain('TURN_PAUSED_FOR_CREDITS');
    const {id:resumeOf} = (await db.query("select id::int id from turns where actor_id=$1 and state='paused'",[actorId])).rows[0];
    const deps={admin:f.admin,clients:turnClients(f.admin),slots,transport:provider.fn,newWork:{message:admit,calls:admit}};
    const resume = {sessionId,requestId:randomUUID(),resumeOf,coach:{...coach,moduleId,stepId}};
    const granted = await withCatalogRequest(()=>coachResume(deps as never,f.user,actorId,resume));
    expect(granted).not.toBeNull();
    const expire = () => db.query("select turn_recover($1,$2,'expire')",[actorId,resumeOf]);
    if(mode==='race'||mode==='expire')
      await db.query("update turns set updated_at=now()-interval '24 hours 1 second' where id=$1",[resumeOf]);
    if(correction){
      const current = await service.read(draftId), update = current.information['step-0'].meta.resources.suggestion;
      const resolve = {draftId,requestId:randomUUID(),stepId:'step-0',fieldId:'resources',
        executionId:update.executionId,hash:update.hash,action:'accept',expectedVersion:current.snapshot.steps['step-0'].version} as const;
      if(mode.startsWith('reconfirm')){
        await service.captureResolve(resolve);
        expect((await service.read(draftId)).snapshot.steps['step-1'].valid).toBe(false);
        for (const key of Object.keys(upstream)) delete upstream[key];
        await confirm('step-0');
        await confirm('step-1');
        expect((await scope()).version).toBe(coach.version);
        expect(await withCatalogRequest(()=>coachResume(deps as never,f.user,actorId,resume))).toBeNull();
      } else {
        await withCatalogRequest(()=>caller.captureResolve(resolve));
        const edited = await service.read(draftId);
        expect(edited.information['step-0'].values.resources.value).toBe('每周仅有一小时');
        expect(edited.snapshot.steps['step-1'].valid).toBe(false);
        expect((await db.query('select active_turn_id from runtime_sessions where id=$1',[sessionId])).rows[0].active_turn_id).toBeNull();
      }
    }else if(mode!=='expire')await confirm(stepId);
    const carry = mode==='carry'||mode==='reconfirm-carry';
    if(carry){
      await db.query('update profiles set credits=credits+1000 where id=$1',[actorId]);
      await withCatalogRequest(()=>runMentorTurn(deps,granted!,()=>{}));
    }
    const finish=()=>withCatalogRequest(()=>afterCoachEdit(f.admin,f.user,actorId,draftId));
    if(mode==='expire')await expire();
    else await Promise.all([finish(),finish(),...(mode==='race'?[expire()]:[])]);
    await finish();
    expect((await request({kind:'resume',...resume},provider.fn)).status).toBe(403);
    expect(provider.bodies.map(b=>b.model)).toEqual([MENTOR]);
    const rows = (await db.query(`select t.id,t.charged_credits,t.close_kind,t.delivered,s.active_turn_id,
      (select count(*)::int from session_messages m where m.turn_id=t.id and m.role='assistant' and m.visible) replies
      from turns t join runtime_sessions s on s.id=t.session_id where t.actor_id=$1 and t.id>=$2 order by t.id`,[actorId,resumeOf])).rows;
    const expired=mode==='expire'||(mode==='race'&&rows[0].close_kind==='expired');
    expect(rows).toHaveLength(carry?2:1);
    expect(rows.at(-1)).toMatchObject({active_turn_id:null,delivered:!expired,close_kind:expired?'expired':'completed'});
    expect(rows.reduce((sum,r)=>sum+r.replies,0)).toBe(expired?0:1);
    expect(rows.reduce((sum,r)=>sum+r.charged_credits,0)).toBe(expired?0:1);
    expect(await credits(actorId)).toBe(carry?1000:expired?1:0);
    if(mode==='confirm'){
      const final=await scope();
      expect(await withCatalogRequest(()=>admitCoachReport(f.admin,f.user,actorId,{sessionId,moduleId,coach:final,
        projectId:final.projectId,roundId:final.roundId}))).toBe(true);
    }
  } finally {vi.unstubAllEnvs();}
});

it('RUNTIME: workspace coach matches a failed opening after a note edit only for that replay', async () => {
  try {
    const { openingRequestId, OPENING_INPUT } = await import('../../shared/opcQuestions');
    const { f, scope, request } = await coachFixture();
    const coach = await scope(), stepId='step-0', sessionId=f.session, moduleId=f.moduleId;
    const requestId=openingRequestId(f.draftId,coach.roundId,stepId,'coach');
    const provider=transport(()=>{ throw Error('no paid calls'); });
    const opening={kind:'mentor',organizeAfter:true,moduleId,stepId,sessionId,coach,text:OPENING_INPUT,requestId};
    const failed=await request(opening,provider.fn,tiktokVendors(),refuseCalls('call_limited'));
    expect(failed.result).toContain('TURN_RATE_LIMITED');
    const {id:knownTurnId}= (await db.query('select id::int id from turns where actor_id=$1 and request_id=$2',[f.actor,requestId])).rows[0];
    const service=opcService(f.user,f.admin,undefined,f.actor);
    const values=Object.fromEntries(['track','audience','platforms','benchmarks','resources','assets'].map(id =>
      [id,{value:'',status:'unknown',nature:'unknown'}]));
    await service.information({draftId:f.draftId,requestId:randomUUID(),stepId,expectedVersion:coach.version,
      values:{...values,goal:{value:'保留新的目标',status:'confirmed',nature:'fact'}}});
    const edited=await scope();
    expect(edited.version).toBeGreaterThan(coach.version);
    expect((await request({...opening,coach:edited},provider.fn)).result).toContain('TURN_REQUEST_REPLAYED');
    const read=async (patch:object={})=>{
      const result=await rest().rpc('turn_coach_session_view',{p_actor_id:f.actor,p_session_id:sessionId,p_after_seq:0,
        p_root_request_id:requestId,p_coach_scope:{...edited,moduleId,stepId,knownTurnId,openingId:requestId,...patch}});
      expect(result.error).toBeNull();
      return result.data.matchedClose;
    };
    expect(await read()).toMatchObject({turnId:knownTurnId,rootRequestId:requestId,closeKind:'failed',delivered:false,failureCode:'turn_rate_limited'});
    const other = await rest().rpc('turn_coach_session_view',{p_actor_id:randomUUID(),p_session_id:sessionId,p_after_seq:0,
      p_root_request_id:requestId,p_coach_scope:{...edited,moduleId,stepId,knownTurnId,openingId:requestId}});
    expect(other.error?.message).toContain('TURN_SESSION_DENIED');
    expect(other.data).toBeNull();
    for(const mismatch of [{knownTurnId:undefined},{knownTurnId:knownTurnId+1},{openingId:undefined},{openingId:randomUUID()},
      {confirmationId:randomUUID()},{stepId:'step-1'},{roundId:randomUUID()}]) expect(await read(mismatch)).toBeNull();
    expect(provider.bodies).toHaveLength(0);
  } finally { vi.unstubAllEnvs(); }
});

it('RUNTIME: workspace coach pilot resumes its credit pause exactly once after top-up', async () => {
  try {
    const {f,scope,request:post} = await coachFixture();
    // Stop between the paid reply and notes. The two windows race through the real admission and receipt carry.
    const pausedScope = await scope();
    const left = await credits(f.actor);
    // Only one credit before the first freeze, so releasing that hold cannot finance another call.
    await db.query('update profiles set credits=1 where id=$1',[f.actor]);
    const provider = transport((body, n) => {
      if (body.model === ORGANIZER) return organized('gen-org-'+n, JSON.stringify({inputKind:'answer',patches:[],notes:[]}));
      return prose('gen-reply-'+n,'这是暂停前已生成的回答。');
    });
    const asked = {kind:'mentor', organizeAfter:true, sessionId:f.session, moduleId:f.moduleId, stepId:'step-0', text:'保留这次回答', requestId:randomUUID(), coach:pausedScope};
    const paused = await post(asked,provider.fn);
    expect(paused.result, paused.result).toContain('TURN_PAUSED_FOR_CREDITS');
    const {id:resumeOf} = (await db.query("select id::int id from turns where actor_id=$1 and state='paused'",[f.actor])).rows[0];
    const binding = {...pausedScope, moduleId:f.moduleId, stepId:'step-0'};
    const resume = (extra={}) => post({kind:'resume',resumeOf,coach:binding,sessionId:f.session,requestId:randomUUID(),...extra},provider.fn);
    for(const extra of [{resumeOf:resumeOf+1},{sessionId:randomUUID()},{coach:{...binding,version:binding.version+1}},
      {coach:{...binding,stepId:'step-1'}},{coach:{...binding,businessId:randomUUID()}},{coach:undefined}])
      expect((await resume(extra)).status).toBe(403);
    expect((await resume()).result).toContain('TURN_INSUFFICIENT_CREDITS');
    expect(provider.bodies.map(b=>b.model)).toEqual([MENTOR]);
    await db.query('update profiles set credits=$2 where id=$1',[f.actor,left]);
    const race = await Promise.all([resume(),resume()]);
    expect(race.filter(r=>r.result.includes('"type":"result"')),JSON.stringify(race)).toHaveLength(1);
    expect((await resume()).status).toBe(403);
    expect(provider.bodies.map(b=>b.model)).toEqual([MENTOR,ORGANIZER]);
    const kept = await db.query("select content,opc_turn_root_request($1,turn_id) as root from session_messages where session_id=$2 and role='assistant' order by seq desc limit 1",[f.actor,f.session]);
    expect(kept.rows[0].root).toBe(asked.requestId);
    expect(kept.rows[0].content).toContain('暂停前已生成的回答');
  } finally { vi.unstubAllEnvs(); }
});

it('RUNTIME: workspace coach pilot seven fields, membership, fixed card and answer', async () => {
  const { admitCoach, admitCoachReport } = await import('../coachAccess');
  try {
    const {f,read,scope,access,setPilot,request} = await coachFixture();
    expect(access?.bound?.openQuestions).toContain('你打算先在哪个平台做？');
    const coach = await scope();
    const input = { coach, text:'杭州', sessionId:f.session, requestId:randomUUID(), moduleId:f.moduleId, stepId:'step-0' };
    const check = (i:Parameters<typeof admitCoach>[3]) => withCatalogRequest(() => admitCoach(f.admin,f.user,f.actor,i));
    expect(await check(input)).toEqual({ ...coach, revision: { reviewVersion: 0, upstream: {} } });
    expect(await check({...input, sessionId: randomUUID()})).toBeNull();
    let patches: object[] = [];
    const mock = transport((body,n) => body.model === ORGANIZER
      ? organized('gen-org-'+n, JSON.stringify({inputKind:'answer',patches,notes:[]}))
      : prose('gen-reply-'+n,'你打算先在哪个平台做？'));
    async function send(text:string,answer?: {sourceSeq:number;optionIndex:number}) {
      const events:TurnEvent[] = [];
      const coach = await scope();
      await withCatalogRequest(() => runMentorTurn({admin:f.admin, clients:turnClients(f.admin), slots, transport:mock.fn,
        newWork:{message:admit,calls:admit}}, {...input,requestId:randomUUID(),actorId:f.actor,organizeAfter:true,coach,text,answer},
        e => events.push(e)));
      return events;
    }
    const { openingRequestId, nextChoiceAttempt } = await import('../../shared/opcQuestions');
    const opening = {...input, kind:'mentor', organizeAfter:true, text:'HOST_OPEN_CURRENT_QUESTION',
      requestId:openingRequestId(f.draftId,coach.roundId,'step-0','coach')};
    const post = (body:object) => request(body,mock.fn);
    const first=await post(opening);
    expect(first.result).toContain('"type":"result"');
    expect(first.result).not.toContain('YouTube');
    const count = mock.bodies.length;
    expect((await post({...opening,coach:undefined})).status).toBe(403);
    await post(opening);
    expect(mock.bodies).toHaveLength(count);
    const events = await send('做烘焙');
    expect(events).toContainEqual(expect.objectContaining({type:'step',id:'notes'}));
    const result = events.at(-1)!;
    expect(result.type,JSON.stringify(events)).toBe('result');
    if (result.type !== 'result') throw Error('result');
    expect(JSON.parse(result.body).card.options).toEqual(['Instagram','TikTok','YouTube','X']);
    const seq = (await db.query("select max(seq) as seq from session_messages where session_id=$1",[f.session])).rows[0].seq;
    const answer = {sourceSeq:Number(seq), optionIndex:2};
    expect((await send('YouTube',answer)).at(-1)?.type).toBe('result');
    expect((await f.steps())['step-0'].information.platforms.value).toBe('YouTube');
    expect((await read())?.bound?.openQuestions).not.toContain('你打算先在哪个平台做？');
    const n = mock.bodies.length;
    expect((await send('X',answer)).at(-1)?.type).toBe('error');
    expect(mock.bodies.length).toBe(n);
    patches = [{stepId:'step-0',fieldId:'platforms',value:'TikTok',nature:'decision',status:'provisional',basis:'user_statement'}];
    expect((await send('改成 TikTok')).at(-1)?.type).toBe('result');
    expect((await f.steps())['step-0'].information.platforms.value).toBe('TikTok');
    const service = opcService(f.user, f.admin, undefined, f.actor);
    const upstream:Record<string, number> = {};
    let corrected = false;
    for (const stepId of ['step-0','step-1','step-2','step-0','step-1','step-2']) {
      if (!corrected && stepId !== 'step-0') {
        await researchOn();
        const accept = stepId === 'step-2';
        const text = accept ? '每周仅有一小时' : '每周只有两小时';
        // Exercise the browser's derived retry UUID through coach admission and the real isolated turn ledger.
        const next = { ...input, stepId, coach:await scope(), text, requestId:nextChoiceAttempt(randomUUID()) };
        const authorized = await check(next);
        expect(authorized?.upstream).toEqual(accept ? ['step-0','step-1'] : ['step-0']);
        patches = [{stepId:'step-0',fieldId:'resources',value:text,nature:'fact',status:'provisional',basis:'user_statement'}];
        const events:TurnEvent[] = [];
        const submit = () => withCatalogRequest(() => runMentorTurn({admin:f.admin,clients:turnClients(f.admin),slots,transport:mock.fn,research:tiktokVendors(),
          newWork:{message:admit,calls:admit}}, {...next,actorId:f.actor,organizeAfter:true,coach:authorized!}, e=>events.push(e)));
        await submit();
        expect(events.at(-1)?.type,JSON.stringify(events.at(-1))).toBe('result');
        if (!accept) {
          const calls = mock.bodies.length;
          const opened = events.find(e => e.type === 'opened')!;
          await submit();
          expect(events.at(-1)).toMatchObject({type:'error', code:'TURN_REQUEST_REPLAYED', turnId:opened.turnId});
          expect(mock.bodies).toHaveLength(calls);
        }
        const latest = await service.read(f.draftId);
        const prior = latest.information['step-0'];
        expect(prior.values.resources.value).not.toBe(text);
        const change = prior.meta.resources.suggestion;
        expect(change).toMatchObject({value:text});
        await service.captureResolve({ draftId:f.draftId, requestId:randomUUID(), stepId:'step-0', fieldId:'resources',
          executionId:change.executionId, hash:change.hash, action:accept?'accept':'ignore', expectedVersion:latest.snapshot.steps['step-0'].version });
        if (accept) {
          const after = await service.read(f.draftId);
          expect(after.information['step-0'].values.resources.value).toBe(text);
          expect(after.snapshot.steps['step-1'].valid).toBe(false);
          expect((await read())?.stepId).toBe('step-0');
          corrected = true;
          for (const key of Object.keys(upstream)) delete upstream[key];
          continue;
        }
      }
      const bound = await scope();
      const active = { ...input, stepId, coach:bound };
      expect((await check(active))?.version).toBe(bound.version);
      const report = { ...active, projectId:bound.projectId, roundId:bound.roundId };
      expect(await withCatalogRequest(() => admitCoachReport(f.admin,f.user,f.actor,report))).toBe(false);
      const current = await service.read(f.draftId);
      const info = current.information[stepId];
      const values = Object.fromEntries(info.schema.map((field:{id:string}) =>
        [field.id, {status:'confirmed',nature:'fact',value:info.values?.[field.id]?.value || 'Synthetic bakery'}]));
      const result = await service.confirmStep({draftId:f.draftId, sessionId:f.session, moduleId:f.moduleId, stepId,
        projectId:bound.projectId,roundId:bound.roundId, requestId:randomUUID(), expectedVersion:bound.version,
        expectedReviewVersion:current.snapshot.steps[stepId].reviewVersion,baseline:info.values??{},updates:{},values,upstream:{...upstream}});
      expect(result.ok, result.ok ? stepId : result.reason).toBe(true);
      upstream[stepId] = (await service.read(f.draftId)).snapshot.steps[stepId].version;
      expect(await check(active)).toBeNull();
    }
    const final = await scope();
    expect(await withCatalogRequest(() => admitCoachReport(f.admin,f.user,f.actor,
      { ...input, projectId:final.projectId, roundId:final.roundId, coach:final }))).toBe(true);
    await setPilot(false);
    expect(await read()).toBeNull();
  } finally { vi.unstubAllEnvs(); }
});
