/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
import { describe, expect, it, vi } from 'vitest';
import { runRuntime } from './agent/runner';
import { TurnStop } from './call';
import { captureHostContext, type CaptureState } from '../opc/captureContext';
import { projectHistory, turnSession } from './history';
import { agentTurnResult } from './agent/agentTurnResult';
import { organizerInput } from './mentorPrompt';
import { readAgentTurnBody } from '../../shared/agentTurn';
import { canDraftProfile, replayProfile, PROFILE_TOOL, profileDraft, PROFILE_MODEL, PROFILE_INSTRUCTIONS } from './profileWriter';
import { auxiliaryText } from './mentorAuxiliary';
import { openRouterAdapter } from './provider/openRouterAdapter';
import { openRouterBound } from './provider/openRouterPolicy';
import { AGENT_TURN_REQUEST_FORMAT } from './provider/providerRequest';
import type { ChatQuote } from './quote';
import type { TurnDatabase } from './db';
import { runMentorTurn } from './mentor';
import * as moduleCatalog from './mentorCatalog';
import * as skill from './mentorSkill';
import * as db from './db';
import { MENTOR, ORGANIZER, toolCall, organized } from './__tests__/mentorSynthetic';
import { TurnReplay } from './resume';

const information: Record<string, CaptureState> = {
  first: { schema: [{ id: 'audience', title: '受众', required: true }], values: { audience: { status: 'confirmed', value: '摄影新手' } } },
  strategy: { schema: [{ id: 'profile_kit', title: '账号三件套', required: true, elicitation: 'agent_proposal' }] },
};
const host = captureHostContext([{ id: 'first', title: '受众' }, { id: 'strategy', title: '方案' }], information, 'strategy', false);
const projected = projectHistory([
  { role: 'user', seq: 1, content: '格局更高，别写器材清单', contentHash: 'a'.repeat(64) },
  { role: 'assistant', seq: 2, content: '上一版简介', contentHash: 'b'.repeat(64) },
]);
const material = { host, information, projected, words: '再改一版' };
const args = { brief: '只改简介', fallback: '教练备稿' };
const draftReady = async () => {
  const draft = profileDraft();
  await draft.tool.execute(args, 'call-id');
  return draft;
};

describe('profile kit terminal tool', () => {
  it('does not write on analysis without a tool request, or a different step or host event', async () => {
    const send = vi.fn();
    expect(await profileDraft().answer(material, send, vi.fn())).toBeNull();
    expect(send).not.toHaveBeenCalled();
    expect(canDraftProfile(host)).toBe(true);
    for (const flag of [{ stepId: 'first' }, { opening: true }, { updatedFieldIds: ['profile_kit'] }])
      expect(canDraftProfile({ ...host, ...flag })).toBe(false);
  });
  it('does not announce a new call when only the coach backup is available', async () => {
    const emit = vi.fn(), send = vi.fn();
    expect(await (await draftReady()).answer(material, send, emit, false)).toBe(args.fallback);
    expect(emit).not.toHaveBeenCalled();
    expect(send).not.toHaveBeenCalled();
  });
  it('replays only complete profile receipts, without accepting organizer or truncated responses', () => {
    const saved = (model: string, finish_reason: string) => JSON.stringify({ model, choices: [{ finish_reason, message: { content: '原稿' } }] });
    expect(replayProfile(saved(PROFILE_MODEL, 'stop'))).toBe('原稿');
    expect(replayProfile(saved(PROFILE_MODEL, 'length'))).toBe('');
    expect(replayProfile(saved('other', 'stop'))).toBe('');
    expect(replayProfile(null)).toBe('');
  });
  it('reuses a paid draft after a pause without announcing or sending another request', async () => {
    const emit = vi.fn(), send = vi.fn();
    const body = JSON.stringify({ model: PROFILE_MODEL, choices: [{ finish_reason: 'stop', message: { content: '暂停前的成稿' } }] });
    const replay = new TurnReplay([{ seq: 2, callKind: 'model', toolName: null, status: 'ok', body }]);
    expect(await (await draftReady()).answer(material, send, emit, false, replay)).toBe('暂停前的成稿');
    expect(await (await draftReady()).answer(material, send, emit, false, new TurnReplay([]))).toBe(args.fallback);
    expect(emit).not.toHaveBeenCalled();
    expect(send).not.toHaveBeenCalled();
  });
  it('offers revisions of a proposal but never a protected, confirmed or verbatim profile', async () => {
    const copy = structuredClone(host);
    const field = copy.checklist[1]!.fields[0]!;
    Object.assign(field, { status: 'draft', protected: false, source: 'capture', value: '上次的建议' });
    expect(canDraftProfile(copy)).toBe(true);
    for (const guard of [{ protected: true }, { status: 'confirmed' }, { source: 'user' }, { basis: 'user_statement' },
      { value: '【简介定稿】留下  两个空格\n下一行【完】' }, { hasPendingSuggestion: true }]) {
      const locked = structuredClone(copy);
      Object.assign(locked.checklist[1]!.fields[0]!, guard);
      const send = vi.fn();
      expect(await (await draftReady()).answer({ ...material, host: locked }, send, vi.fn())).toBeNull();
      expect(send).not.toHaveBeenCalled();
    }
  });
  it('runs a real SDK tool turn, passes user edits and frozen values, and stores only the chosen draft', async () => {
    const draft = profileDraft();
    const toolCall = JSON.stringify({ id: 'call', model: 'test/mentor', object: 'chat.completion', created: 1,
      choices: [{ index: 0, finish_reason: 'tool_calls', message: { role: 'assistant', content: null, tool_calls: [
        { type: 'function', id: 'call-1', function: { name: PROFILE_TOOL, arguments: JSON.stringify(args) } },
      ] } }] });
    const exchange = vi.fn(async () => toolCall);
    await runRuntime({ model: 'test/mentor', instructions: 'Coach', input: material.words, session: turnSession([]),
      maxTurns: 2, maxOutputTokens: 1000, tools: [draft.tool], firstToolCallOnly: true, stream: true,
      stopAtToolNames: [PROFILE_TOOL], selectHistory: async (_h, i) => i, exchange });
    expect(exchange).toHaveBeenCalledTimes(1);
    const reply = '把难懂的光线讲明白。\n从第一次按快门开始。';
    const send = vi.fn<(text: string) => Promise<string>>().mockResolvedValue(reply);
    const emit = vi.fn();
    const result = await draft.answer(material, send, emit);
    expect(JSON.parse(send.mock.calls[0]![0])).toMatchObject({ userRequest: material.words, brief: args.brief,
      checklist: [{ value: '摄影新手' }], history: [{ text: '格局更高，别写器材清单' }, { text: '上一版简介' }] });
    expect(send.mock.calls[0]![0]).not.toContain(args.fallback);
    expect(emit.mock.calls.map(([e]) => e.state)).toEqual(['running', 'done']);
    expect(JSON.stringify(emit.mock.calls)).not.toMatch(/gemini|neon|备稿|简介/i);
    const turn = agentTurnResult('', result!, false);
    expect(readAgentTurnBody(turn.body).message).toBe(reply);
    expect(organizerInput('{}', turn.body)).toContain(JSON.stringify(reply));
    await draft.answer(material, send, emit);
    expect(send).toHaveBeenCalledTimes(1);
    const replay = new TurnReplay([{ seq: 1, callKind: 'model', toolName: null, status: 'ok', body: toolCall }]);
    expect(replay.replayedModels).toBe(0);
  });
  it.each(['', 'Gemini 4 Neon', '{"private":true}', 'a'.repeat(4001)])('does not expose unusable output %#', async text => {
    expect(await (await draftReady()).answer(material, async () => text, vi.fn())).toBe(args.fallback);
  });
  it.each(['TURN_TOMBSTONED','TURN_PAUSED_FOR_CREDITS','TURN_RATE_LIMITED','STOP_LOSS_REACHED'] as const)(
    'preserves %s instead of accepting a fallback', async code => {
      const emit = vi.fn();
      await expect((await draftReady()).answer(material, async () => { throw new TurnStop(code); }, emit)).rejects.toThrow(code);
      expect(emit).toHaveBeenLastCalledWith(expect.objectContaining({ state: 'done' }));
    });
});

const limits = { providerSlug: 'synthetic', contextTokens: 100000, promptUsdPerMillion: '3', completionUsdPerMillion: '15', requestUsd: '0' };
const identity = { provider: 'openrouter', account: 'test', model: PROFILE_MODEL, protocol: 'openrouter-chat-v1',
  providerLimits: limits, outputLimit: 1536, upperUsd: openRouterBound(limits, 1536).upperUsd };
const catalog = { ...identity, identity, modelId: '10000000-0000-4000-8000-000000000001', inputLimit: 32000, multiplier: '3',
  concurrency: 4, reasoning: { parameter: 'none' }, pricing: { version: 'nominal-v1', pricingHash: 'a'.repeat(64), endpointTag: 'synthetic/exact',
    tiers: [{ minPromptTokens: 0, prompt: '3', completion: '15', request: '0' }], timeOfDay: [] } } as unknown as ChatQuote;

async function writeWithTransport(transport: typeof fetch, superseded = true) {
  const draft = await draftReady();
  let seq = 0;
  const db = {
    begin: vi.fn(async () => ({ state: 'running', status: 'dispatched', grantedOutput: 1536 })),
    identity: vi.fn(async () => ({ status: 'identified' })),
    record: vi.fn(async () => ({ status: 'ok', creditsLow: false })),
    supersede: vi.fn(async () => ({ superseded })),
  };
  const deps = { db: db as unknown as TurnDatabase, actorId: 'a', turnId: 1, nextSeq: () => ++seq, sleep: async () => {}, actual: true,
    slots: { take: async () => 1, drop: async () => undefined },
    adapter: openRouterAdapter({ allowAgentTools: true, credential: async () => 'synthetic', transport }) };
  const result = await draft.answer(material, input => auxiliaryText({ catalog, deps, gate: async () => {}, input,
    context: { providerRequestFormat: AGENT_TURN_REQUEST_FORMAT, tools: [], network: 'deny', reasoning: catalog.reasoning },
  }, PROFILE_INSTRUCTIONS, 'ordinary'), vi.fn());
  return { result, db };
}

it('retries HTTP 408 with a separate receipt and returns only the finished draft', async () => {
  const transport = vi.fn().mockResolvedValueOnce(new Response('{}', { status: 408 }))
    .mockResolvedValueOnce(new Response(JSON.stringify({ id: 'gen-ok', model: PROFILE_MODEL, object: 'chat.completion', created: 1,
      choices: [{ index: 0, message: { role: 'assistant', content: '新版简介' }, finish_reason: 'stop' }],
      usage: { prompt_tokens: 10, completion_tokens: 40, total_tokens: 50, cost: '0.00063' } }), { headers: { 'x-generation-id': 'gen-ok' } }));
  const { result, db } = await writeWithTransport(transport);
  expect(transport).toHaveBeenCalledTimes(2);
  expect(db.begin).toHaveBeenCalledTimes(2);
  expect(db.supersede).toHaveBeenCalledTimes(1);
  expect(db.record).toHaveBeenCalledWith(expect.objectContaining({ seq: 2, status: 'ok', actualUsd: '0.00063' }));
  expect(result).toBe('新版简介');
  const sent = JSON.parse(transport.mock.calls[0]![1].body);
  expect(sent.model).toBe(PROFILE_MODEL);
  expect(sent.tools ?? []).toEqual([]);
});

it('returns coach copy when retries run out or transport timed out with unknown cost', async () => {
  const busy = vi.fn(async () => new Response('{}', { status: 503 }));
  const failed = await writeWithTransport(busy);
  expect(failed.db.supersede).toHaveBeenCalledTimes(2);
  expect(failed.result).toBe(args.fallback);
  expect(busy).toHaveBeenCalledTimes(2);
  const timed = vi.fn().mockRejectedValue(new DOMException('timeout', 'TimeoutError'));
  const timeout = await writeWithTransport(timed);
  expect(timeout.db.supersede).toHaveBeenCalledTimes(1);
  expect(timeout.result).toBe(args.fallback);
  expect(timed).toHaveBeenCalledTimes(1);
});

it.each([['length', '截断'], ['stop', 'Gemini 4 Neon']])('keeps the actual cost of an unusable draft off the user bill %#', async (reason, content) => {
  const transport = vi.fn(async () => new Response(JSON.stringify({ id: 'gen-bad', model: PROFILE_MODEL, object: 'chat.completion', created: 1,
    choices: [{ index: 0, message: { role: 'assistant', content }, finish_reason: reason }],
    usage: { prompt_tokens: 10, completion_tokens: 40, total_tokens: 50, cost: '0.00063' } }), { headers: { 'x-generation-id': 'gen-bad' } }));
  const { result, db } = await writeWithTransport(transport);
  expect(result).toBe(args.fallback);
  expect(db.supersede).toHaveBeenCalledBefore(db.record);
  expect(db.record).toHaveBeenCalledWith(expect.objectContaining({ status: 'ok', nominalUsd: '0.00063', actualUsd: '0.00063' }));
});

it('does not close with a backup when the failed attempt could still charge the user', async () => {
  const timed = vi.fn().mockRejectedValue(new DOMException('timeout', 'TimeoutError'));
  await expect(writeWithTransport(timed, false)).rejects.toThrow('TURN_CALL_DENIED');
});

it('hands the exact reply to both the existing session close and the organizer, without another coach exchange', async () => {
  const id = '10000000-0000-4000-8000-000000000001';
  const quote = (model: string, modelId: string) => ({ ...catalog, model, modelId, q: '100', credential: async () => 'synthetic',
    inputLimit: 90000, identity: { ...catalog.identity, model } });
  const cfg = {
    config: { enabled: true, stopLoss: { limitUsd: 1000, p: 8, poolSize: 8, uFastUsd: 1, uBigUsd: 5 } },
    mentor: quote(MENTOR, 'mentor'), writer: quote(PROFILE_MODEL, 'writer'), organizer: quote(ORGANIZER, 'organizer'),
    research: null, startCredits: 1, overdraftCredits: 10, brandIdentity: false, settings: { ok: true },
  } as unknown as import('./mentorCatalog').MentorCatalog;
  const models: string[] = [];
  const requests: string[] = [];
  const transport: typeof fetch = async (_url, init) => {
    requests.push(String(init!.body));
    const { model } = JSON.parse(String(init!.body));
    models.push(model);
    if (model === MENTOR) return toolCall('gen-mentor', PROFILE_TOOL, args);
    if (model === ORGANIZER) return organized('gen-organize', '{}');
    return new Response(JSON.stringify({ id: 'gen-kit', model, object: 'chat.completion', created: 1,
      choices: [{ index: 0, message: { role: 'assistant', content: '给摄影新手的新简介' }, finish_reason: 'stop' }],
      usage: { prompt_tokens: 10, completion_tokens: 40, total_tokens: 50, cost: 0.00063 } }), { headers: { 'x-generation-id': 'gen-kit' } });
  };
  const close = vi.fn().mockResolvedValue({ closeKind: 'completed', settlement: 'done', chargedCredits: 1 });
  const open = vi.fn().mockResolvedValue({ turnId: 1, history: [], kindContext: {
    draftId: id, projectId: id, roundId: id, mode: 'new', moduleId: id, skillId: id, revisionId: id, packageHash: 'a'.repeat(64),
    steps: [{ id: 'strategy', title: '方案', information: information.strategy!.schema, resources: ['SKILL.md'] }],
    suggestions: {}, fallbackEligible: false, work: { roundId: id, steps: { strategy: { version: 1 } } },
  } });
  const gate = async () => ({ ok: true });
  const deps = { clients: { read: { rpc: async () => ({ data: {} }) } }, transport,
    slots: { take: async () => 1, drop: async () => undefined }, newWork: { calls: gate, message: gate } };
  try {
    vi.spyOn(moduleCatalog, 'mentorCatalog').mockResolvedValue(cfg);
    vi.spyOn(db, 'turnDatabase').mockReturnValue({ open, close,
      begin: async () => ({ state: 'running', status: 'dispatched', grantedOutput: 1536 }),
      identity: async () => ({ status: 'identified' }), record: async () => ({ status: 'ok', creditsLow: false }),
    } as unknown as TurnDatabase);
    vi.spyOn(skill, 'mentorSkillAvailable').mockResolvedValue(true);
    vi.spyOn(skill, 'mentorSkillSource').mockReturnValue({} as ReturnType<typeof skill.mentorSkillSource>);
    vi.spyOn(skill, 'loadMentorSkill').mockResolvedValue({ text: 'Skill', entryChars: 0 });
    vi.spyOn(skill, 'prepareMentorFiles').mockResolvedValue({ files: new Map(), organizerTemplate: undefined });
    const events: import('./sse').TurnEvent[] = [];
    await runMentorTurn(deps as unknown as import('./mentor').MentorDeps, { actorId: id, sessionId: id, moduleId: id,
      stepId: 'strategy', requestId: id, text: '帮我写简介', organizeAfter: true }, e => events.push(e));
    expect(events.at(-1)).toMatchObject({ type: 'result' });
    expect(open.mock.calls[0]![0].policy.models.writer).toBe(PROFILE_MODEL);
    expect(models).toEqual([MENTOR, PROFILE_MODEL, ORGANIZER]);
    expect(requests[2]).toContain('给摄影新手的新简介');
    expect(requests[2]).not.toContain(args.fallback);
    expect(events.filter(e => e.type === 'text')).toEqual([{ type: 'text', delta: '给摄影新手的新简介' }]);
    expect(JSON.stringify(events)).not.toMatch(/gemini|neon|教练备稿/i);
    const saved = close.mock.calls[0]![0].messages;
    expect(saved[0].content).toBe('帮我写简介');
    expect(readAgentTurnBody(saved[1].content).message).toBe('给摄影新手的新简介');
  } finally {
    vi.restoreAllMocks();
  }
});
