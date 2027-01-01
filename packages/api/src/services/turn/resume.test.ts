/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
import { describe, expect, it, vi } from 'vitest';
import { finishPreview, pausedCoach } from './coachPause';
import { turnLimits } from './policy';
import { saveCoachPause, resumeLimits, TurnReplay } from './resume';

const model = (text: string) => JSON.stringify({ choices: [{ message: { content: text } }] });
const row = (seq: number, callKind: 'model' | 'tool', body: string | null, toolName: string | null = null) =>
  ({ seq, callKind, toolName, status: 'ok' as const, body });

describe('what a resume replays', () => {
  it('records the actual delivering request when an edit wins during carry', async () => {
    const prior = '22222222-2222-4222-8222-222222222222';
    const successor = '33333333-3333-4333-8333-333333333333';
    const cursor = { executions: ['earlier', prior], continueFrom: prior, spent: 12 };
    const saved = pausedCoach.parse({ kind:'mentor', requestId:prior, stepId:'step-1', moduleId:prior,
      coach: { businessId:prior, draftId:prior, projectId:prior, roundId:prior, version:1 }, organizeAfter:true,
      preview:'已找到对标。', text:'继续搜索对标账号', research: { operations:[], discoveries:[
        { state:'running', cursor }, { state:'completed', cursor:{} },
      ] } });
    const close = vi.fn();
    await finishPreview({ close } as never, prior, 22, saved, successor);
    await finishPreview({ close } as never, prior, 21, saved);
    for (const [n, id] of [successor, prior].entries()) {
      expect(close.mock.calls[n]![0]).toMatchObject({ delivered:true, kindResult: { research: { discoveries:[
        { state:'running', cursor:{ continueFrom:id, executions:['earlier',id], spent:12 } }, { state:'completed', cursor:{} },
      ] } } });
    }
  });
  it('keeps the outstanding benchmark after a full batch, inside the frozen limits', () => {
    const asks = JSON.stringify({ choices: [{ message: { tool_calls: [{ function: { name: 'benchmark_fetch' } }] } }] });
    const batch = row(2, 'tool', JSON.stringify(Array(5).fill({})), 'benchmark_fetch');
    const calls = [row(1, 'model', asks), batch, batch];
    expect(new TurnReplay(calls).replayedModels).toBe(1);
    expect(new TurnReplay(calls).benchmarkBatches().map(batch => batch.length)).toEqual([5, 5]);
    expect(new TurnReplay([...calls, row(4, 'tool', '[{}]', 'benchmark_fetch')]).replayedModels).toBe(0);
    expect(new TurnReplay([...calls, row(4, 'model', model('done'))]).replayedModels).toBe(0);
    const left = { model: 2, paidTools: 4, freeTools: 1, decisions: 0 };
    expect(resumeLimits({ ...left, paidTools: 1, toolRows: 6 }, left, 1, 1)).toMatchObject({ model: 2, paidTools: 1, freeTools: 0 });
  });
  it('answers each call from its receipt, in order, then leaves the next call real', () => {
    const replay = new TurnReplay([row(1, 'model', model('a')), row(2, 'tool', '[{"vendor":"v"}]', 'web_search'), row(3, 'model', model('b'))]);
    expect(replay.model()).toBe(model('a'));
    expect(replay.tool('web_search')).toEqual({ status: 'ok', results: [{ vendor: 'v' }] });
    expect(replay.model()).toBe(model('b'));
    expect(replay.model()).toBeNull();
    expect(replay.tool('web_search')).toBeNull();
  });
  it('stops at a receipt without a completion: everything after it is real', () => {
    const lookup = JSON.stringify({ data: { model: 'x' } });
    const replay = new TurnReplay([row(1, 'model', model('a')), row(2, 'model', lookup), row(3, 'model', model('c'))]);
    expect(replay.model()).toBe(model('a'));
    expect(replay.model()).toBeNull();
  });
  it('a tool asked for out of order is not answered from another tool\'s receipt', () => {
    expect(new TurnReplay([row(1, 'tool', '[]', 'web_search')]).tool('web_fetch')).toBeNull();
  });
});

describe('the limits of a resumed turn', () => {
  const full = { model: 5, paidTools: 3, freeTools: 1, decisions: 1 };
  it('keeps to what is left, and each tool return keeps its model call', () => {
    expect(resumeLimits(full, { model: 3, paidTools: 2, freeTools: 1, decisions: 0 }))
      .toEqual({ model: 3, paidTools: 1, freeTools: 1, decisions: 0 });
    expect(resumeLimits(full, { model: 1, paidTools: 2, freeTools: 1, decisions: 0 })).toMatchObject({ model: 1, paidTools: 0, freeTools: 0 });
  });
  it('a model request already answered by its receipt does not take a model call: the tool it asked for can still run', () => {
    // Paused after the model asked for a search and before the search ran: one model call (the continuation) and one search are left.
    const limits = resumeLimits({ model: 2, paidTools: 1, freeTools: 0, decisions: 0 }, { model: 1, paidTools: 1, freeTools: 0, decisions: 0 }, 0, 1);
    expect(limits).toEqual({ model: 1, paidTools: 1, freeTools: 0, decisions: 0, replayedModels: 1 });
    expect(turnLimits.parse(limits)).toEqual(limits);
    // Nothing replayed: the first call is real, so the same count leaves no room for the search.
    expect(resumeLimits({ model: 2, paidTools: 1, freeTools: 0, decisions: 0 }, { model: 1, paidTools: 1, freeTools: 0, decisions: 0 }))
      .toMatchObject({ model: 1, paidTools: 0 });
    const asks = JSON.stringify({ choices: [{ message: { tool_calls: [{ function: { name: 'web_search' } }] } }] });
    expect(new TurnReplay([row(1, 'model', asks)]).replayedModels).toBe(1);
    // The tool ran and the paused turn waits for the final reply: that model call is real, so it keeps its place in the limits.
    expect(new TurnReplay([row(1, 'model', asks), row(2, 'tool', '[]', 'web_search')]).replayedModels).toBe(0);
    expect(resumeLimits({ model: 2, paidTools: 1, freeTools: 0, decisions: 0 }, { model: 1, paidTools: 0, freeTools: 0, decisions: 0 }, 0, 0))
      .toEqual({ model: 1, paidTools: 0, freeTools: 0, decisions: 0 });
    expect(turnLimits.parse(resumeLimits({ model: 2, paidTools: 1, freeTools: 0, decisions: 0 }, { model: 1, paidTools: 0, freeTools: 0, decisions: 0 })))
      .toMatchObject({ model: 1 });
    // A free tool's request leaves no result to wait for.
    const reads = JSON.stringify({ choices: [{ message: { tool_calls: [{ function: { name: 'read_source' } }] } }] });
    expect(new TurnReplay([row(1, 'model', reads)]).replayedModels).toBe(0);
    expect(new TurnReplay([]).replayedModels).toBe(0);
  });
  it('holds room for the organizer, and a negative count left is none', () => {
    expect(resumeLimits({ model: 3, paidTools: 0, freeTools: 1, decisions: 0 }, { model: 2, paidTools: -2, freeTools: 1, decisions: 0 }, 1))
      .toEqual({ model: 2, paidTools: 0, freeTools: 0, decisions: 0 });
  });
});

describe('pause recovery envelope', () => {
  it('rechecks a transient primary outage only after both writes finished', async () => {
    const close = vi.fn().mockResolvedValue({}), pauseSave = vi.fn().mockRejectedValue(new Error('timeout'));
    const resumeRead = vi.fn().mockRejectedValueOnce(new Error('unavailable')).mockResolvedValue({kind:'mentor',input:null});
    const research = { operations:[{ id:'sent', identityHash:'hash', state:'unknown', result:null, discoveryId:null }] };
    expect(await saveCoachPause({pauseSave,resumeRead,close},{actorId:'a',turnId:2,sessionId:'s',input:{kind:'mentor'}}, research)).toBe(true);
    expect(close.mock.calls[0]![0]).toMatchObject({ delivered:false, refundAll:true, kindResult:{research} });
    expect(pauseSave).toHaveBeenCalledTimes(2);
    expect(resumeRead).toHaveBeenCalledTimes(2);
    expect(close).toHaveBeenCalledTimes(1);
  });
  it.each(['missing', 'saved', 'unavailable'] as const)('verifies a lost save response on the primary: %s', async mode => {
    const close = vi.fn().mockResolvedValue({}), pauseSave = vi.fn().mockRejectedValue(new Error('timeout'));
    const resumeRead = mode === 'unavailable' ? vi.fn().mockRejectedValue(new Error('read failed'))
      : vi.fn().mockResolvedValue({ kind: 'mentor', input: mode === 'saved' ? { kind: 'mentor' } : null });
    const data = { actorId: 'a', turnId: 2, sessionId: 's', input: { kind: 'mentor' } };
    expect(await saveCoachPause({ pauseSave, resumeRead, close }, data)).toBe(mode === 'missing');
    expect(resumeRead).toHaveBeenCalledWith({ actorId: 'a', sessionId: 's', turnId: 2 }, true);
    expect(close).toHaveBeenCalledTimes(mode === 'missing' ? 1 : 0);
    if (mode === 'missing') expect(close).toHaveBeenCalledWith({ actorId: 'a', turnId: 2,
      kind: 'expired', messages: [], delivered: false, refundAll: true, failureCode: 'resume_input_lost' });
  });
});
