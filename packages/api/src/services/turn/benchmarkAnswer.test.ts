/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
import { describe, expect, it } from 'vitest';
import { readAgentTurnBody, agentTurnBody } from '../../shared/agentTurn';
import { readCaptureOutput } from '../../shared/conversationCapture';
import { profileLinksIn } from '../research/tools/accountLinks';
import { withBenchmarkAnswer } from './benchmarkAnswer';
import { FIXED_QUESTIONS, fixedQuestionCard } from './fixedQuestions';

const fixed = FIXED_QUESTIONS.find(q => q.id === 'benchmarks')!;
const card = fixedQuestionCard({ fixed, question: fixed.question['zh-Hans'], options: fixed.options['zh-Hans'],
  input: { option: fixed.input!.option, hint: fixed.input!.hint['zh-Hans'], prefix: fixed.input!.prefix['zh-Hans'] } }, '说明');
const answered = (optionIndex?: number) => ({ executionId: '7', card, ...(optionIndex === undefined ? {} : { optionIndex }) });
const fields = { 'step-1': { schema: [{ id: 'benchmarks' }, { id: 'resources' }] } };
const patches = (output: unknown) => readCaptureOutput(JSON.stringify(output), fields)!.patches;
const empty = { inputKind: 'request', patches: [], notes: [] };
const A = 'https://www.tiktok.com/@alpha', B = 'https://www.xiaohongshu.com/user/profile/5f1234567890abcdef123456';

describe('Owner 2026-12-07: the benchmark card', () => {
  it('carries the box for the links through the stored body', () => {
    expect(readAgentTurnBody(agentTurnBody('说明', card)).card?.input).toEqual({ option: 0, hint: fixed.input!.hint['zh-Hans'], prefix: '我的对标账号：' });
  });
  it('accepts several links one per line or separated by commas', () => {
    for (const separator of ['\n', ',', ', ', '，', '、'])
      expect(profileLinksIn(A + separator + B).map(item => item.platform), JSON.stringify(separator)).toEqual(['tiktok', 'xiaohongshu']);
    expect(profileLinksIn('data:text/plain,' + A)).toEqual([]);
  });
  it('writes the links the organizer missed, as the user typed them', () => {
    const words = A + '\n' + B;
    expect(patches(withBenchmarkAnswer(empty, { answered: answered(), words, stepId: 'step-1' }))).toEqual([
      { stepId: 'step-1', fieldId: 'benchmarks', value: words, status: 'provisional', nature: 'fact', basis: 'user_statement' }]);
    // A lost organizer call, and a link the data tools cannot read.
    const handle = 'https://www.youtube.com/@someone';
    expect(patches(withBenchmarkAnswer(null, { answered: answered(), words: handle, stepId: 'step-1' }))[0]!.value).toBe(handle);
  });
  it('replaces a value that dropped a link and keeps other fields', () => {
    const other = { stepId: 'step-1', fieldId: 'resources', value: '每周四小时', status: 'provisional', nature: 'fact', basis: 'user_statement' };
    const output = { inputKind: 'answer', notes: [], patches: [other, { ...other, fieldId: 'benchmarks', value: A }] };
    expect(patches(withBenchmarkAnswer(output, { answered: answered(), words: A + ',' + B, stepId: 'step-1' })).map(p => p.value))
      .toEqual([A + ',' + B, '每周四小时']);
  });
  it('keeps an organizer value that has every link', () => {
    const output = { inputKind: 'answer', notes: [], patches: [{ stepId: 'step-1', fieldId: 'benchmarks', value: '喜欢它的节奏：' + A,
      status: 'provisional', nature: 'fact', basis: 'user_statement' }] };
    expect(withBenchmarkAnswer(output, { answered: answered(), words: A, stepId: 'step-1' })).toBe(output);
  });
  it('writes "none" when the user picks that option', () => {
    expect(patches(withBenchmarkAnswer(empty, { answered: answered(1), words: card.options[1]!, stepId: 'step-1' }))[0]!.value)
      .toBe('我没有对标账号，你帮我找');
  });
  it('fits a long paste into the field limit with whole links', () => {
    const many = Array.from({ length: 20 }, (_, i) => A + i);
    const value = patches(withBenchmarkAnswer(empty, { answered: answered(), words: many.join('\n'), stepId: 'step-1' }))[0]!.value;
    expect(value.length).toBeLessThanOrEqual(400);
    for (const line of value.split('\n').filter(line => line.startsWith('http'))) expect(many).toContain(line);
  });
  it('leaves a typed sentence with a link to the organizer, but writes a boxed answer with a name', () => {
    expect(withBenchmarkAnswer(empty, { answered: answered(), words: '我没有对标账号，这是我自己的主页 ' + A, stepId: 'step-1' })).toBe(empty);
    const words = '我的对标账号：\n做饭的阿明 ' + A;
    expect(patches(withBenchmarkAnswer(empty, { answered: answered(), words, stepId: 'step-1' }))[0]!.value).toBe(words);
  });
  it('repairs a half-formed organizer output so the patch is not refused with it', () => {
    for (const output of [{ patches: [] }, { inputKind: 'nope', patches: [], notes: [] }, 'text'])
      expect(patches(withBenchmarkAnswer(output, { answered: answered(), words: A, stepId: 'step-1' }))[0]!.value).toBe(A);
  });
  it('does not count an organizer patch that turn_close would discard (no status, nature or basis)', () => {
    const broken = { inputKind: 'answer', notes: [], patches: [{ stepId: 'step-1', fieldId: 'benchmarks', value: A }] };
    expect(patches(withBenchmarkAnswer(broken, { answered: answered(), words: A, stepId: 'step-1' })).map(p => p.value)).toEqual([A]);
    expect(patches(withBenchmarkAnswer(broken, { answered: answered(1), words: card.options[1]!, stepId: 'step-1' })).map(p => p.value))
      .toEqual([card.options[1]]);
  });
  it('compares whole links, not substrings, with what the organizer kept', () => {
    const kept = (value: string) => ({ inputKind: 'answer', notes: [], patches: [{ stepId: 'step-1', fieldId: 'benchmarks', value,
      status: 'provisional', nature: 'fact', basis: 'user_statement' }] });
    const words = A + '\n' + A + '2';
    expect(patches(withBenchmarkAnswer(kept(A + '2'), { answered: answered(), words, stepId: 'step-1' }))[0]!.value).toBe(words);
    // The same accounts written another way still count.
    const same = kept('两个账号：' + A.replace('@alpha', '@Alpha') + '/，' + A + '2?lang=zh。');
    expect(withBenchmarkAnswer(same, { answered: answered(), words, stepId: 'step-1' })).toBe(same);
  });
  it('drops tracking queries from profile links and says how many links did not fit', () => {
    const long = B + '?xsec_token=' + 'x'.repeat(200);
    const value = (words: string) => patches(withBenchmarkAnswer(empty, { answered: answered(), words, stepId: 'step-1' }))[0]!.value;
    expect(value(long + '\n' + A + '?_t=' + 'y'.repeat(200))).toBe(B + '\n' + A);
    expect(value(Array.from({ length: 20 }, (_, i) => A + i).join('\n'))).toMatch(/另有 \d+ 个链接见对话/);
  });
  it('leaves every other turn alone', () => {
    expect(withBenchmarkAnswer(empty, { answered: undefined, words: A, stepId: 'step-1' })).toBe(empty);
    expect(withBenchmarkAnswer(empty, { answered: { executionId: '7', card: { question: '别的问题？', options: ['a', 'b'], recommended: null } },
      words: A, stepId: 'step-1' })).toBe(empty);
    expect(withBenchmarkAnswer(empty, { answered: answered(), words: '我常看一个做饭博主', stepId: 'step-1' })).toBe(empty);
  });
});
