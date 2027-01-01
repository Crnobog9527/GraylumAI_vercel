/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
import { expect, it } from 'vitest';
import { addDays } from '@repo/api/src/shared/growth';
import { calendar, experiments, frequencies, options, schedule, type Rate } from './cadence';

const start = '2026-12-28';
const first = { title: '第一条', platforms: [], direction: null, plannedOn: '' };
const rates = Object.keys(frequencies) as Rate[];
it('preserves direction priority and reconstructs the experiments across all 7560 schedules', () => {
  for (let i = 0; i < 7; i++) for (let j = 0; j < 27; j++) {
    const day = addDays(start, i);
    const today = addDays(day, j);
    const dates = calendar(day, today);
    for (const rate of rates) {
      const days = dates[rate];
      expect(days).toEqual([...new Set(days)].sort());
      expect(days.every(d => d > today && d <= addDays(day, 27))).toBe(true);
      if (!j) expect(days.length).toBe(({ three: 12, two: 8, one: 4, four: 16, weekend: i >= 5 ? 7 : 8 })[rate]);
      for (let n = 1; n <= 8; n++) {
        const names = Array.from({ length: n }, (_, k) => String(k));
        const rows = schedule(day, days, rate, names, first);
        const early = days.filter(d => d < addDays(day, 14)).length;
        const third = days.filter(d => d >= addDays(day, 14) && d < addDays(day, 21)).length;
        const reduced = !['three', 'four'].includes(rate);
        const count = reduced ? Math.max(n, early) : early;
        expect(rows.map(r => r.direction)).toEqual(days.map((_, k) => k < count ? names[k % n] : null));
        const titled = rows.filter(row => row.title);
        expect(titled.length).toBe(Math.min(days.length, Math.max(1, count)));
        expect(new Set(titled.map(row => row.title)).size).toBe(titled.length);
        expect(rows.every((row, k) => k === 0 || Boolean(row.title) === Boolean(row.direction))).toBe(true);
        const expected = days.map((_, k) => k < count ? 0 : k < count + third ? 1 : 2);
        expect(experiments(day, rows, n === 1).kinds).toEqual(expected);
        if (rows[0]?.direction) {
          const filled = rows.map(r => ({ ...r, direction: r.direction ?? rows[0]!.direction }));
          expect(experiments(day, filled, n === 1).kinds).toEqual(expected);
        }
      }
    }
  }
});
it('deduplicates short final weeks while preserving the chosen weekend', () => {
  const a = options(start, addDays(start,24), 'three');
  expect(a.choices).toEqual(['weekend']);
  expect(a.dates.three).toEqual(['2027-01-23']);
  expect(a.dates.weekend).toEqual(['2027-01-23','2027-01-24']);
  const b = options(addDays(start,3), addDays(start,26), 'weekend');
  expect(b.dates.one).toEqual(['2027-01-24']);
  expect(b.dates.three).toEqual(['2027-01-24','2027-01-26']);
  expect(b.choices).toContain('weekend');
  expect(b.choices).not.toContain('one');
});
it('matches the approved four-week copy and experiments', () => {
  const dates = calendar(start, start);
  for (const rate of ['one','two','weekend'] as const) for (let n = 1; n <= 6; n++) {
    const rows = schedule(start, dates[rate], rate, Array.from({length:n}, (_, i) => String(i)), first);
    const info = experiments(start, rows, n === 1);
    const normal = n === 1 ? '前两周试选题，第 3 周试开头，第 4 周试节奏。' : '前两周试方向，第 3 周试开头，第 4 周试节奏。';
    const late = '前三周试方向，第 4 周试开头。这个月排不下试节奏。';
    expect(info.intro()).toBe(rate === 'one' ? n <= 2 ? normal : n === 3 ? late : '这个月只试方向，排不下试开头和试节奏。'
      : n <= 4 ? normal : n === 5 ? '前两周试方向，第 3 周试方向和开头，第 4 周试开头和节奏。' : late);
    expect(info.kinds.join('')).toBe(rate === 'one' ? n <= 2 ? '0012' : n === 3 ? '0001' : '0000'
      : n <= 4 ? '00001122' : n === 5 ? '00000112' : '00000011');
  }
});
