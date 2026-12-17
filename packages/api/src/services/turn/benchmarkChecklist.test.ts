/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
import { expect, it } from 'vitest';
import { captureHostContext } from '../opc/captureContext';
import { youtubeHandlesIn } from '../research/tools/accountLinks';
import { benchmarkInput } from './benchmarkChecklist';
import { FIXED_QUESTIONS } from './fixedQuestions';
const host = captureHostContext([{ id: 'a', title: '一' }, { id: 'b', title: '二' }], {
  a: { schema: [{ id: 'benchmarks' }], values: { benchmarks: { status: 'confirmed', value: '频道（www.youtube.com/@firsttest）、https://youtube.com/@another' } },
    meta: { benchmarks: { source: 'user' } } },
  b: { schema: [{ id: 'benchmark_findings' }] },
}, 'b', false);
it('reuses only confirmed user benchmark homepages from this round, never bare IDs or suggestions', () => {
  const words = '查询对标';
  expect(youtubeHandlesIn(benchmarkInput(host, words)).map(a => a.account)).toEqual(['@firsttest', '@another']);
  for (const change of [{ status: 'draft' }, { hasPendingSuggestion: true }, { source: 'agent', basis: 'agent_proposal' }]) {
    const copy = structuredClone(host);
    Object.assign(copy.checklist[0]!.fields[0]!, change);
    expect(benchmarkInput(copy, words)).toBe(words);
  }
  expect(benchmarkInput({ ...host, stepId: 'a' }, words)).toBe(words);
});
it('warns at platform choice before the first search', () => {
  expect(FIXED_QUESTIONS.find(q => q.id === 'platform')?.descriptions?.['zh-Hans'][0]).toContain('暂不支持');
});
it('authorizes full Unicode YouTube handles, never a shorter ASCII channel or an unrelated bare handle', () => {
  const copy = structuredClone(host);
  copy.checklist[0]!.fields[0]!.value = 'youtube.com/@咖啡实验室、https://youtube.com/@coffee咖啡/videos 和 @unlinked';
  const input = benchmarkInput(copy, '查询对标');
  expect(youtubeHandlesIn(input).map(a => a.account)).toEqual(['@咖啡实验室', '@coffee咖啡']);
});
