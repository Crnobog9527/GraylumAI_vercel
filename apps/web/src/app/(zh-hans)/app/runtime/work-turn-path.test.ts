/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
import { describe, expect, it } from 'vitest';
import {
  currentFinalScript, cutChains, guideRequest, latestVersion, SAVE_KINDS, savedKinds, saveRefusal, saveStatus, savable, VIDEO_PACKAGE,
  type ContentVersion
} from './work-turn-path';

const version = (over: Partial<ContentVersion>): ContentVersion => ({ id: 'a', kind: 'script', version: 1, status: 'final', body: 'b', sourceContentId: null,
  turnId: null, requestId: 'r', ...over });

describe('a work item on the turn path', () => {
  it('reads the newest final script', () => {
    const root = version({ id: 'root', turnId: 7 }), manual = version({ id: 'manual', version: 2, sourceContentId: 'root' });
    expect(currentFinalScript([root, manual, version({ id: 'draft', version: 3, status: 'draft' })])?.id).toBe('manual');
    expect(currentFinalScript([])).toBeNull();
  });
  it('counts each kind apart', () => {
    expect(latestVersion([version({ version: 3 }), version({ kind: 'storyboard', version: 1 })], 'script')).toBe(3);
    expect(latestVersion([], 'editing')).toBe(0);
  });
  // CONTENT-CONVERSATION-2: any reply of the conversation can be saved, whatever Skill wrote it; the opening guide and an old package cannot.
  it('offers a save for every reply but the guide and an old package', () => {
    expect(savable('写一版口播稿')).toBe(true);
    expect(savable(null)).toBe(true);
    expect(savable(guideRequest('s', '视频'))).toBe(false);
    expect(savable(VIDEO_PACKAGE + ' 只生成分镜')).toBe(false);
  });
  it('saves a video reply as script, storyboard or editing, an article or image-text reply as its body, an unknown type not at all', () => {
    expect(SAVE_KINDS.video.map(k => k.label)).toEqual(['口播稿', '分镜', '剪辑建议']);
    expect(SAVE_KINDS.article.map(k => k.kind)).toEqual(['brief']);
    expect(SAVE_KINDS.image_text.map(k => k.kind)).toEqual(['brief']);
    expect(SAVE_KINDS.unknown).toBeUndefined();
    expect([saveStatus('brief'), saveStatus('script'), saveStatus('storyboard'), saveStatus('editing')]).toEqual(['draft', 'final', 'final', 'final']);
  });
  it('says why a storyboard or editing save was refused for want of its source', () => {
    for (const kind of ['storyboard', 'editing'] as const)
      expect(saveRefusal('OPC_CONTENT_INVALID', kind)).toContain('按这两个标题重新整理');
    expect(saveRefusal('OPC_CONTENT_INVALID', 'script')).not.toContain('剪辑建议');
    expect(saveRefusal('OPC_CONTENT_SOURCE', 'storyboard')).toContain('先把口播稿存好');
    expect(saveRefusal('OPC_CONTENT_SOURCE', 'editing')).toContain('先把分镜存好');
    expect(saveRefusal('OPC_CONTENT_SOURCE', 'editing')).toContain('同一条回复下的「存为分镜」');
    expect(saveRefusal('OPC_VERSION_CONFLICT', 'script')).toContain('再点一次');
  });
});

// BILL-ACTUAL: a reply the balance cut and what "充值后继续" wrote after it are one piece.
describe('a cut reply and its continuations', () => {
  const reply = (turnId: number, balanceCut = false) => ({ turnId, balanceCut });
  const asked = (questions: Record<number, string>) => (turnId: number | null) => questions[turnId!] ?? null;
  const ends = (chains: ReturnType<typeof cutChains<{ turnId: number; balanceCut: boolean }>>) =>
    chains.map(c => [c.head.turnId, c.tail.turnId]);

  it('runs from the first cut reply through every continuation, and no further', () => {
    const replies = [reply(1), reply(2, true), reply(3, true), reply(4), reply(5)];
    expect(ends(cutChains(replies, asked({ 1: 'a', 2: 'b', 5: 'c' })))).toEqual([[1, 1], [2, 4], [2, 4], [2, 4], [5, 5]]);
  });
  it('leaves a new request after a cut reply, and a reply without a question after a whole one, on their own', () => {
    expect(ends(cutChains([reply(1, true), reply(2)], asked({ 1: 'a', 2: 'b' })))).toEqual([[1, 1], [2, 2]]);
    expect(ends(cutChains([reply(1), reply(2)], asked({ 1: 'a' })))).toEqual([[1, 1], [2, 2]]);
  });
  it('takes the save rule of its first reply: a continued opening guide still cannot be saved', () => {
    const questions = asked({ 1: guideRequest('s', '视频') });
    const [, continued] = cutChains([reply(1, true), reply(2)], questions);
    expect(savable(questions(continued!.head.turnId))).toBe(false);
  });
  it('shows a version saved from the last part on every part, one from an earlier part only on that part', () => {
    const early = [version({ turnId: 2, version: 1 })], late = [version({ turnId: 3, version: 2 })];
    expect(savedKinds(early, 2, 3)).toEqual({ script: 1 });
    expect(savedKinds(early, 3, 3)).toEqual({});
    expect(savedKinds(late, 2, 3)).toEqual({ script: 2 });
    expect(savedKinds(late, 3, 3)).toEqual({ script: 2 });
    expect(savedKinds([version({ turnId: null })], null, null)).toEqual({});
  });
});
