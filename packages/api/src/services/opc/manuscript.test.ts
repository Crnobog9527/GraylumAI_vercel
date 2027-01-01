/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
import { beforeEach, expect, it, vi } from 'vitest';
import type { SupabaseClient } from '@supabase/supabase-js';
import { manuscriptCompare, manuscriptInput, manuscriptOptions } from './manuscript';

const id = (n: number) => '00000000-0000-4000-8000-' + String(n).padStart(12, '0');
const models = [id(11), id(12), id(13)];
const state = vi.hoisted(() => ({
  canvas: vi.fn(), apply: vi.fn(), allowed: true, level: 'gold', compare: true, budget: '5', price: '0.01', locale: 'zh-Hans', pages: vi.fn(), settings: vi.fn(), quoted: vi.fn(),
}));
vi.mock('../firstLoopAccess', () => ({ workVersionsOn: () => true, firstLoopHost: () => 'local', simulationAllowed: async () => state.allowed }));
vi.mock('../membershipEntitlements', async original => ({ ...await original<typeof import('../membershipEntitlements')>(),
  readMembershipEntitlements: async () => ({ level: state.level, allowFusionCompare: state.compare, fusionCompareMaxModels: 2 }) }));
vi.mock('../fusion/settings', async original => ({ ...await original<typeof import('../fusion/settings')>(), readFusionSettings: state.settings }));
vi.mock('../fusion/compareOptions', () => ({ compareModelNames: async () => Object.fromEntries(models.map((id, i) => [id, '模拟 ' + i])) }));
vi.mock('../growth/store', () => ({ readCanvas:state.canvas, changeCanvas:state.apply, readGrowthPublications: state.pages,
  readWorkCopy: async () => ({ copy: { id: id(5), title: '薄荷', version: 1, description: '照顾新叶' } }) }));
vi.mock('../turn/agent/replyLanguage', async original => ({ ...await original<typeof import('../turn/agent/replyLanguage')>(),
  readReplyLocale: async () => state.locale }));
vi.mock('../turn/admission/admissionConfiguration', async original => ({ ...await original<typeof import('../turn/admission/admissionConfiguration')>(),
  readAdmissionConfiguration: async () => ({ data: [{ key: 'core_path_v2', value: { enabled: true,
    stopLoss: { limitUsd: 1, p: 1, poolSize: 1, uFastUsd: 1, uBigUsd: 1 } } }] }) }));
vi.mock('../turn/fusionQuote', () => ({ fusionQuote: state.quoted, fusionCall: () => ({ upperUsd: state.price, multiplier: '1' }) }));
vi.mock('../fusion/request', async original => ({ ...await original<typeof import('../fusion/request')>(), fusionRequestBody: () => '{}' }));

const input = { businessId: id(1), workItemId: id(2), sourceContentId: id(3), expectedVersion: 1, copyVersion: 1,
  skill: 'opening', quick: 'question', includeDescription: true, modelIds: models.slice(0, 2) } as const;
function setup() {
  const rpc = vi.fn(async () => ({ data: { history: [], positioned: true, breaker: { noDeliveryCalls: 0, platformUsd: '0' } } }));
  const admin = { rpc } as unknown as SupabaseClient;
  const source = { id: id(3), version: 1, body: '先检查盆土。', kind: 'script', contentAvailable: true };
  const item = { workItemId: id(2), sourceAvailable: true, sessionId: id(4), sourceVersionId: id(6), contentType: 'video',
    publication: { status: 'unpublished' }, content: [source] };
  const library = async () => ({ businesses: [{ businessId: id(1), accounts: [{ items: [item] }] }] });
  const save = vi.fn(async value => {
    if (value.expectedVersion !== source.version) throw Error('OPC_VERSION_CONFLICT');
    source.version++;
    return { ...value, body: value.body.trim(), version: source.version, id: id(7) };
  });
  const run = async (step: unknown, patch = {}) => manuscriptCompare(admin, id(9), { library, contentManualSave: save },
    manuscriptInput.parse({ ...input, ...patch, step }));
  const quote = async () => {
    const result = await run({ action: 'quote' });
    if (result.state !== 'quoted') throw Error();
    return result;
  };
  async function preview() {
    const offered = await quote();
    const result = await run({ action: 'compare', quote: offered.quote });
    if (result.state !== 'compared') throw Error();
    const chosen = result.results[0]!;
    return { results: result.results, adopt: { action: 'adopt', quote: offered.quote,
      modelId: chosen.modelId, proposal: chosen.proposal, requestId: id(8) } };
  }
  return { admin, rpc, save, item, source, run, quote, preview };
}

beforeEach(() => {
  vi.clearAllMocks();
  Object.assign(state, { allowed: true, level: 'gold', compare: true, budget: '5', price: '0.01', locale: 'zh-Hans' });
  state.settings.mockImplementation(async () => ({ compare: { enabled: true, minModels: 2, allowedModelIds: models, defaultModelIds: models,
    answerOutputTokens: 512, maxBudgetUsd: state.budget, breaker: { platformUsd: '2', noDeliveryCalls: 5 } } }));
  state.pages.mockResolvedValue({ rows: [], nextCursor: null });
  state.quoted.mockImplementation(async (_, { modelId }) => ({ modelId, outputLimit: 512, q: '100', policy: {} }));
});

it('uses the configured cap, per-column quotes and the work session with no conversation history', async () => {
  const f = setup();
  expect(await manuscriptOptions(f.admin, id(9))).toMatchObject({ maxModels: 2, defaultModelIds: input.modelIds });
  expect(await f.quote()).toMatchObject({ credits: 2, columns: [{ credits: 1 }, { credits: 1 }] });
  expect(f.rpc).toHaveBeenCalledExactlyOnceWith('fusion_compare_turn_admit', {
    p_actor_id: id(9), p_session_id: id(4), p_limit: 0, p_dependencies: [{ sourceVersionId: id(6) }],
  });
  expect(f.save).not.toHaveBeenCalled();
});
it('only writes the recomputed selection once, through the existing script ancestry check', async () => {
  const f = setup();
  const { adopt, results } = await f.preview();
  expect(f.save).not.toHaveBeenCalled();
  expect(results[0]!.text).toContain('照顾新叶');
  await expect(f.run({ ...adopt, modelId: models[1] })).rejects.toThrow();
  await expect(f.run({ ...adopt, body: '伪造' })).rejects.toThrow();
  const outcomes = await Promise.allSettled([f.run(adopt), f.run(adopt)]);
  expect(outcomes.filter(o => o.status === 'fulfilled')).toHaveLength(1);
  expect(f.source.version).toBe(2);
  expect(f.save).toHaveBeenCalledWith({ workItemId: id(2), kind: 'script', expectedVersion: 1, sourceContentId: id(3),
    requestId: id(8), status: 'final', title: '薄荷', body: results[0]!.text });
});
it.each(['member', 'plan', 'other brand', 'body', 'copy', 'published', 'archived', 'revoked', 'price', 'locale', 'scope'])(
  'rechecks %s on direct adoption', async change => {
    const f = setup();
    const { adopt } = await f.preview();
    const patch: Record<string, unknown> = {};
    if (change === 'member') state.allowed = false;
    if (change === 'plan') state.compare = false;
    if (change === 'other brand') patch.businessId = id(99);
    if (change === 'body') f.source.version++;
    if (change === 'copy') patch.copyVersion = 4;
    if (change === 'archived') Object.assign(f.item, { archived: true });
    if (change === 'published') state.pages.mockResolvedValueOnce({ rows: [], nextCursor: id(55) })
      .mockResolvedValueOnce({ rows: [{ workItemId: id(2), state: 'unknown' }], nextCursor: null });
    if (change === 'revoked') f.source.contentAvailable = false;
    if (change === 'price') state.price = '0.03';
    if (change === 'locale') state.locale = 'en';
    if (change === 'scope') patch.includeDescription = false;
    await expect(f.run(adopt, patch)).rejects.toThrow();
    expect(f.save).not.toHaveBeenCalled();
  });
it('rejects invalid model sets, a missing quote, pricing failure and excess budget', async () => {
  const f = setup();
  for (const modelIds of [models, models.slice(0, 1), [id(11), id(11)], [id(11), id(88)]]) {
    await expect(f.run({ action: 'quote' }, { modelIds })).rejects.toThrow();
  }
  await expect(f.run({ action: 'compare' })).rejects.toThrow();
  state.quoted.mockRejectedValueOnce(Error('TURN_PRICE_UNAVAILABLE'));
  await expect(f.quote()).rejects.toThrow();
  state.budget = '0.001';
  await expect(f.quote()).rejects.toThrow();
  expect(f.save).not.toHaveBeenCalled();
});
it('declines an overlength column, allows its sibling and never truncates the original', async () => {
  const f = setup();
  state.locale = 'en';
  f.source.body = 'a'.repeat(20000 - 'What comes first — 照顾新叶?\n'.length);
  const { adopt, results } = await f.preview();
  expect(results[1]!.text).toBeNull();
  expect(results[0]!.text?.endsWith(f.source.body)).toBe(true);
  await expect(f.run({ ...adopt, modelId: results[1]!.modelId, proposal: results[1]!.proposal })).rejects.toThrow();
  expect(await f.run(adopt)).toMatchObject({ state: 'saved' });
});

it('requires Gold even with the compare plan switch on, including a downgrade after preview', async () => {
  const f = setup();
  const { adopt } = await f.preview();
  state.level = 'pro';
  const forbidden = { code: 'FORBIDDEN' };
  await expect(manuscriptOptions(f.admin, id(9))).rejects.toMatchObject(forbidden);
  await expect(f.quote()).rejects.toMatchObject(forbidden);
  await expect(f.run({ action: 'compare', quote: adopt.quote })).rejects.toMatchObject(forbidden);
  await expect(f.run(adopt)).rejects.toMatchObject(forbidden);
  expect(f.save).not.toHaveBeenCalled();
});

it('previews the same normalized text as the saved version even with trailing newlines', async () => {
  const f = setup();
  f.source.body += '\n';
  const { adopt, results } = await f.preview();
  await expect(f.run(adopt)).resolves.toMatchObject({ state: 'saved', row: { body: results[0]!.text } });
});

it.each(['platform', 'shared'])('pins the selected %s version, isolates siblings and rejects a late adoption', async mode => {
  const f = setup();
  const targetId = id(23), previewHash = 'a'.repeat(64);
  const shared = mode === 'shared';
  const canvas = shared ? { manifestRevision: 2, previewHash } : { manifestRevision: 2, targetId, targetRevision: 4 };
  const value = { title:'标题', description:'简介', body:'手写原稿', outdated:[] };
  const data = { view:{manifestRevision:2, targets:[{targetId,version:1,state:'draft',reason:''}]},
    details:[{targetId,targetRevision:4,selectedId:id(3),content:value,final:true}],
    shared:{ ...value, bodyId:id(3), bodyVersion:1, copyId:id(5), copyVersion:1, previewHash } };
  state.canvas.mockResolvedValue(data);
  state.apply.mockResolvedValue({});
  const quote = await f.run({action:'quote'}, {canvas});
  if (quote.state !== 'quoted') throw Error();
  const compared = await f.run({action:'compare',quote:quote.quote},{canvas});
  if (compared.state !== 'compared') throw Error();
  const [, selected] = compared.results;
  expect(selected!.text).toContain('手写原稿');
  expect(state.apply).not.toHaveBeenCalled();
  const adopt = {action:'adopt',quote:quote.quote,modelId:selected!.modelId,proposal:selected!.proposal,requestId:id(40)};
  await expect(f.run({...adopt,proposal:compared.results[0]!.proposal},{canvas})).rejects.toThrow();
  await expect(f.run(adopt,{canvas:{...canvas,manifestRevision:3}})).rejects.toThrow();
  if (!shared) {
    await expect(f.run(adopt,{canvas:{...canvas,targetId:id(24)}})).rejects.toThrow();
    data.view.targets[0]!.reason='pending';
    await expect(f.run(adopt,{canvas})).rejects.toThrow();
    data.view.targets[0]!.reason='';
  }
  expect(state.apply).not.toHaveBeenCalled();
  await expect(f.run(adopt,{canvas})).resolves.toEqual({state:'applied'});
  expect(state.apply).toHaveBeenCalledExactlyOnceWith(f.admin,id(9),{
    businessId:input.businessId,workItemId:input.workItemId,requestId:adopt.requestId,...canvas,
    ...(shared ? {op:'shared'} : {op:'save',action:'fork',selectedId:id(3)}),fields:{body:selected!.text},
  });
  data.shared.previewHash='b'.repeat(64);
  data.details[0]!.targetRevision++;
  await expect(f.run(adopt,{canvas})).rejects.toThrow();
  expect(state.apply).toHaveBeenCalledTimes(1);
  expect(f.save).not.toHaveBeenCalled();
});
