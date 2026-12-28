/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
import { describe, expect, it } from 'vitest';
import { goalsAcceptInput, lessonSaveInput, publicationRecordInput, reviewDecideInput, slotsSaveInput, trySettleInput } from './index';

const id = (n: number) => '00000000-0000-4000-8000-' + String(n).padStart(12, '0');
const write = { requestId: id(1), businessId: id(2) };
const stage = { number: 1, startsOn: '2026-12-01', timeZone: 'America/New_York', expectedRevision: 0 };
const goal = { platform: 'instagram', weeks: [1, 2, 3, 4], expectedVersion: 0, source: 'user', positioningVersionId: null };
const ok = (schema: { safeParse(value: unknown): { success: boolean } }, value: unknown) => schema.safeParse(value).success;

describe('growth contract', () => {
  it('takes one goal per platform with four whole weeks', () => {
    expect(ok(goalsAcceptInput, { ...write, stage, goals: [goal] })).toBe(true);
    expect(ok(goalsAcceptInput, { ...write, stage, goals: [goal, goal] })).toBe(false);
    expect(ok(goalsAcceptInput, { ...write, stage, goals: [{ ...goal, weeks: [1, 2, 3] }] })).toBe(false);
    expect(ok(goalsAcceptInput, { ...write, stage, goals: [{ ...goal, weeks: [1, 2, 3, -4] }] })).toBe(false);
    expect(ok(goalsAcceptInput, { ...write, stage: { ...stage, startsOn: '2026-02-30' }, goals: [goal] })).toBe(false);
  });
  it('refuses fields it does not know, such as a client-side actor', () => {
    expect(ok(goalsAcceptInput, { ...write, actorId: id(9), stage, goals: [goal] })).toBe(false);
  });
  it('changes a slot once per save', () => {
    const skip = { op: 'skip', slotId: id(3) };
    expect(ok(slotsSaveInput, { ...write, stageId: id(4), expectedPlanRevision: 1, changes: [skip] })).toBe(true);
    expect(ok(slotsSaveInput, { ...write, stageId: id(4), expectedPlanRevision: 1, changes: [skip, skip] })).toBe(false);
  });
  it('takes only https links for a manual publication', () => {
    const manual = { ...write, source: 'manual', workItemId: id(3), connectionId: id(4), publishedAt: '2026-12-02T10:00:00+08:00', url: null,
      contentVersionId: null };
    expect(ok(publicationRecordInput, manual)).toBe(true);
    expect(ok(publicationRecordInput, { ...manual, url: 'http://example.com/p' })).toBe(false);
    expect(ok(publicationRecordInput, { ...manual, url: 'javascript:alert(1)' })).toBe(false);
  });
  it('ties accepted advice to one exact next step', () => {
    const advice = { ...write, publicationId: id(3), expectedPublicationRevision: 1, variable: 'ending', change: '结尾留一个问题', metric: '评论', lessonId: null,
      basis: { watchedVideo: false, comparedPosts: 3, asOf: '2026-12-10T00:00:00Z', facts: [{ name: '播放', value: null, source: 'platform' }] } };
    expect(ok(reviewDecideInput, { ...advice, decision: 'accepted', target: { kind: 'slot', id: id(5) } })).toBe(false);
    const target = { kind: 'slot', id: id(5), expectedRevision: 2, contentVersionId: null, copyVersionId: null };
    const request = { ...advice, decision: 'accepted', target };
    expect(ok(reviewDecideInput, request)).toBe(true);
    expect(ok(reviewDecideInput, { ...request, expectedPublicationRevision: undefined })).toBe(false);
    expect(ok(reviewDecideInput, { ...request, target: { kind: 'work', id: id(8) } })).toBe(false);
    expect(ok(reviewDecideInput, { ...request, target: { kind: 'work', id: id(8), contentVersionId: null, copyVersionId: null } })).toBe(true);
    expect(ok(reviewDecideInput, { ...request, basis: { ...advice.basis, watchedVideo: true } })).toBe(false);
    for (const change of ['上一条有１２３次播放', '百分之五的人看完', '播放破万', '评论涨了三倍', 'Five thousand views', 'twenty likes']) {
      expect(ok(reviewDecideInput, { ...request, change }), change).toBe(false);
    }
    for (const change of ['千万别先讲背景', '万一没人看懂就补一句', 'Ask one question']) {
      expect(ok(reviewDecideInput, { ...request, change }), change).toBe(true);
    }
    expect(ok(reviewDecideInput, { ...advice, decision: 'accepted', target: { ...target, copyVersionId: undefined } })).toBe(false);
    expect(ok(reviewDecideInput, { ...advice, decision: 'accepted', target: null })).toBe(false);
    expect(ok(reviewDecideInput, { ...advice, decision: 'rejected', target: null })).toBe(true);
    expect(ok(reviewDecideInput, { ...advice, decision: 'rejected', target: { kind: 'slot', id: id(5) } })).toBe(false);
  });
  it('never lets a change that was not carried out count as a win', () => {
    const settle = (result: object) => ok(trySettleInput, { ...write, tryId: id(3), expectedRevision: 1, result });
    expect(settle({ kind: 'settled', carriedOut: true, publicationId: id(4), outcome: 'better' })).toBe(true);
    expect(settle({ kind: 'settled', carriedOut: false, publicationId: id(4), outcome: 'better' })).toBe(false);
    expect(settle({ kind: 'settled', carriedOut: true, publicationId: null, outcome: 'worse' })).toBe(false);
    expect(settle({ kind: 'settled', carriedOut: false, publicationId: null, outcome: 'insufficient' })).toBe(true);
    expect(settle({ kind: 'withdrawn' })).toBe(true);
  });
  it('edits a lesson only from the version the user saw', () => {
    expect(ok(lessonSaveInput, { ...write, change: { op: 'edit', lessonId: id(3), statement: '先说结果' } })).toBe(false);
    expect(ok(lessonSaveInput, { ...write, change: { op: 'choose', lessonId: id(3), expectedRevision: 2, choice: 'off' } })).toBe(true);
  });
});
