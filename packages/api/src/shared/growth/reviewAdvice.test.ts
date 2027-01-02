/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
import { expect, it } from 'vitest';
import { reviewAdvice, changes, type AdviceInput, type Fact } from './reviewAdvice';
const fact = (name: string, value: number, count = 5): Fact => ({ name, value, count, median: 100, source: 'computed' });
const base: AdviceInput = { platform: 'instagram', mature: true, day7: [], latest: [fact('views', 999)], tried: [],
  next: null, current: null, handbook: false, screenshots: [], screenshotCount: 0 };
const first = (extra: Partial<AdviceInput>) => reviewAdvice({ ...base, ...extra })[0]!;
const current = { variable: 'opening', lessonId: 'lesson', results: 2, change: '保留原做法', metric: 'views' };
const next = { phase: 'direction' as const, id: 'slot' };
it('checks precedence and the actual fallback reason across every combination', () => {
  for (let bits = 0; bits < 256; bits++) {
    const flag = (mask: number) => !!(bits & mask);
    const input = { ...base, next: flag(1) ? next : null, current: flag(2) ? current : null, mature: flag(8),
      screenshots: flag(4) ? [fact('retain_3s', 70)] : [], day7: flag(16) ? [fact('views', flag(64) ? 79 : flag(128) ? 120 : 80, flag(32) ? 5 : 4)] : [] };
    const [one, ...others] = reviewAdvice(input);
    const expected = flag(1) ? '1' : flag(2) ? '2' : flag(4) ? '3b' : !flag(8) ? '4' : !flag(16) || !flag(32) ? '7'
      : flag(64) ? '5' : flag(128) ? '6' : '7';
    expect(one?.rule).toBe(expected);
    expect([one!, ...others].filter(x => x.variable).length).toBeLessThanOrEqual(5);
    if (expected === '7') expect(one?.reason).toBe(!flag(16) ? '还没有数据，只是猜想' : !flag(32) ? '可比的作品还不够，只是猜想' : '和平时差不多，看不出该先改哪里');
    if (expected === '4') expect(one?.variable).toBeNull();
  }
});
it('counts valid screenshots per metric and changes the evidence with the diagnosis', () => {
  const shot = { ...fact('complete_rate', 70, 3), source: 'screenshot' as const };
  expect(first({ screenshots: [shot, fact('bounce_2s', 126, 2)] })).toMatchObject({ rule: '3b', variable: 'length', facts: [shot] });
  expect(first({ screenshots: [shot, fact('bounce_2s', 126, 3)] }).variable).toBe('opening');
  expect(first({ screenshots: [fact('bounce_2s', 125), fact('engage_rate', 30)] }).rule).toBe('7');
  expect(first({ platform: 'tiktok', handbook: true, screenshots: [shot] }).rule).toBe('7');
  expect(first({ platform: 'tiktok', handbook: true, screenshots: [{ ...shot, source: 'handbook' }] }).rule).toBe('3a');
});
it('never mixes reach measures, overwrites a weak interaction signal or resurrects exhausted changes', () => {
  const day7 = [fact('views', 70)];
  expect(first({ platform: 'youtube', day7 })).toMatchObject({ variable: 'title', rule: '5' });
  expect(first({ platform: 'youtube', day7: [...day7, fact('engage_rate', 60)] }).variable).toBe('opening');
  expect(first({ day7: [fact('views', 90), fact('engage_rate', 60)] }).variable).toBe('format');
  expect(first({ day7: [...day7, fact('comment_rate', 60)] }).variable).toBe('ending');
  expect(first({ platform: 'x', day7: [fact('impressions', 50)] }).metric).toBe('impressions');
  expect(first({ day7, tried: [changes.opening[0]] }).change).toBe(changes.opening[1]);
  const [note, ...items] = reviewAdvice({ ...base, day7, tried: [...changes.opening] });
  expect(note).toMatchObject({ rule: '7', variable: null, reason: '偏低的这几处都试过了' });
  expect(items.some(x => x.variable)).toBe(true);
  expect(first({ tried: Object.values(changes).flat() }).variable).toBeNull();
  expect(first({ current }).change).toBe(current.change);
  expect(first({ current: { ...current, results: 3 } }).rule).toBe('7');
});
it('prioritizes a weak opening, reserves the old choices and keeps explanations out of the five choices', () => {
  const day7 = [fact('views', 50), fact('engage_rate', 50), fact('comment_rate', 50)];
  expect(first({ day7 }).variable).toBe('opening');
  for (const platform of ['instagram','tiktok','youtube'] as const) {
    const [wait, ...items] = reviewAdvice({ ...base, platform, mature: false });
    expect(wait?.variable).toBeNull();
    expect(items).toHaveLength(5);
    expect(items.map(x => x.variable)).toEqual(expect.arrayContaining(['opening','ending','cover',platform === 'youtube' ? 'title' : 'length']));
  }
  for (const value of [100, 120]) {
    expect(first({ day7: [fact('views', value)], tried: [changes.opening[0]] }).variable).not.toBe('opening');
  }
  expect(first({ next: { ...next, direction: '手作' }, direction: '手作' }).change).toContain('换一个例子');
  expect(first({ day7, hasShot: true, handbook: true }).hint).toBeUndefined();
  expect(first({}).facts).toEqual([]);
});

it('keeps the observation period first and never offers exhausted weak parts', () => {
  expect(first({ mature: false, tried: Object.values(changes).flat() })).toMatchObject({ rule: '4', variable: null });
  for (let bits = 0; bits < 64; bits++) {
    const tried = [changes.opening, changes.ending, changes.format].flatMap((texts, i) => bits & (1 << i) ? [...texts] : []);
    const day7 = ['views', 'engage_rate', 'comment_rate'].map((name, i) => fact(name, bits & (8 << i) ? 50 : 100));
    const items = reviewAdvice({ ...base, day7, tried });
    for (const item of items) expect(tried).not.toContain(item.change);
    if ((bits & 24) === 24 && !(bits & 1)) expect(items[0]?.variable).toBe('opening');
    if ((bits & 63) === 63) expect(items[0]).toMatchObject({ variable: null, reason: '偏低的这几处都试过了' });
  }
});
