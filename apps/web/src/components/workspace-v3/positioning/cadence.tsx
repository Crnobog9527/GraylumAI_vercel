/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
import { firstPlanDates, firstPlanTopics, type PlanTopic } from '@repo/api/src/shared/firstPlanDates';
import { addDays } from '@repo/api/src/shared/growth';
import type { PlanRow } from './month-grid';

export const frequencies = {
  three: ['原来的安排', '每周 3 条'],
  two: ['时间少一点', '每周 2 条'],
  one: ['时间很少', '每周 1 条'],
  weekend: ['只有周末', '周六、周日各 1 条'],
  four: ['想快一点', '每周 4 条'],
} as const;
export type Rate = keyof typeof frequencies;
const rates = Object.keys(frequencies) as Rate[];
const week = (start: string, date: string) => Math.floor((Date.parse(date) - Date.parse(start)) / 604800000);

export function trialPurpose(start: string | undefined, slot: PlanRow, rows: PlanRow[]) {
  const repeat = start && week(start, slot.plannedOn) > 0 && rows.some(row =>
    row.plannedOn < slot.plannedOn && row.direction === slot.direction && row.platforms.some(p => slot.platforms.includes(p)));
  return repeat ? '换个例子能否再有回应' : '这个方向能否吸引人';
}

export function calendar(start: string, today: string) {
  const three = firstPlanDates(start, today);
  const weeks = Array.from({ length: 4 }, (_, i) => three.filter(day => week(start, day) === i));
  const weekend = Array.from({ length: 27 }, (_, i) => addDays(start, i + 1))
    .filter(day => day > today && [0, 6].includes(new Date(day).getUTCDay()));
  const four = [...new Set([...three, ...weeks.map((_, i) => addDays(start, i * 7 + 6)).filter(day => day > today)])].sort();
  return { three, two: weeks.flatMap(days => days.filter((_, i) => !i || i === days.length - 1)),
    one: weeks.flatMap(days => days.slice(0, 1)), weekend, four };
}

export function options(start: string, today: string, selected: Rate) {
  const dates = calendar(start, today);
  const seen = new Map<string, Rate>();
  for (const rate of rates) {
    const key = dates[rate].join();
    if (key && (!seen.has(key) || (rate === selected && seen.get(key) !== 'three'))) seen.set(key, rate);
  }
  const current = [...seen.values()].includes(selected) ? selected : 'three';
  const notice = current === selected ? '' : !dates[selected].length
    ? '剩下的日期里没有周末了，已改回每周 3 条，请再看一遍。' : '剩下的日期不多，已改回每周 3 条，请再看一遍。';
  return { dates, current, notice, choices: rates.filter(rate => seen.get(dates[rate].join()) === rate && (rate !== 'three' || current !== rate)) };
}

export function schedule(start: string, dates: string[], rate: Rate, directions: string[],
  first: Pick<PlanRow, 'title' | 'platforms'>, topics?: readonly PlanTopic[]) {
  const reduced = rate !== 'three' && rate !== 'four';
  return firstPlanTopics(start, dates, directions, first.title!, topics, reduced)
    .map(row => ({ ...row, platforms: first.platforms }));
}

export function experiments(start: string, rows: PlanRow[], single: boolean) {
  const seen = new Set<string>();
  const weeks = rows.map(row => week(start, row.plannedOn));
  const trials = rows.map(({ direction }, i) => {
    const fresh = !!direction && !seen.has(direction);
    if (direction) seen.add(direction);
    return !!direction && (weeks[i]! < 2 || fresh);
  });
  const extended = trials.some((trial, i) => trial && weeks[i]! >= 2);
  let openings = weeks.filter(w => w === 2).length;
  const kinds = trials.map((trial, i) => trial ? 0 : (extended ? openings-- > 0 : weeks[i] === 2) ? 1 : 2);
  const labels = [single ? '选题' : '方向', '开头', '节奏'];
  const groups = Array.from({ length: 4 }, (_, w) => [...new Set(kinds.filter((_, i) => weeks[i] === w))]);
  const counts = labels.map((_, i) => kinds.filter(k => k === i).length);
  function heading(w: number, original: string[]) {
    const group = groups[w]!;
    if (!extended || !group.length) return original[w];
    if (group.length > 1) return group.map(k => '试' + labels[k]).join('、');
    if (group[0]) return original[group[0] + 1];
    if (counts[0] === 1) return '试' + labels[0] + '：先发这一条，看看反应';
    if (!w || !groups.slice(0, w).some(g => g.includes(0))) return original[0];
    return w === 1 ? '试方向：接着换方向，其他都不变' : '试方向：补上还没试过的方向';
  }
  function intro() {
    if (!extended) return '前两周试' + labels[0] + '，第 3 周试开头，第 4 周试节奏。';
    if (!counts[1] && !counts[2]) return '这个月只试' + labels[0] + '，排不下试开头和试节奏。';
    const parts = [];
    for (let i = 0; i < 4; i++) {
      const group = groups[i]!;
      if (!group.length) continue;
      const from = i;
      while (groups[i + 1]?.join() === group.join()) i++;
      const span = groups.slice(from, i + 1).map((_, j) => from + j + 1).join('、');
      const when = from === 0 && i > 0 ? (i === 1 ? '前两周' : '前三周') : '第 ' + span + ' 周';
      parts.push(when + '试' + group.map(k => labels[k]).join('和'));
    }
    return parts.join('，') + '。' + (!counts[1] ? '这个月排不下试开头。' : !counts[2] ? '这个月排不下试节奏。' : '');
  }
  return { kinds, extended, counts, heading, intro, tested: seen.size };
}

export function describe(rate: Rate, start: string, rows: PlanRow[], base: PlanRow[], total: number) {
  const info = experiments(start, rows, total === 1);
  const normal = experiments(start, base, total === 1);
  let text = info.intro();
  if (rate === 'four') text = '更早看出结果，但每条的时间更少';
  else if (rows.length < base.length) {
    const less = ['方向', '开头', '节奏'].flatMap((label, i) => {
      const diff = normal.counts[i]! - info.counts[i]!;
      return diff > 0 ? [diff + ' 条试' + label + '的'] : [];
    });
    text = '减掉 ' + less.join('、') + '；' + (info.counts[0] === rows.length
      ? (total === 1 ? '只发' : '每个方向只发') + ' 1 条，月底只能当观察，还下不了结论' : '条数少，月底有的方向可能还看不出');
  } else if (rate === 'weekend') text = '都排在周六、周日，平时不用赶';
  if (info.tested && info.tested < total) text += (text.endsWith('。') ? '' : '。') + '这个月只试得到 ' + info.tested + ' 个方向，共 ' + total + ' 个';
  return text;
}
