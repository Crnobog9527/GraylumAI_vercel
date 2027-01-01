/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
import { expect, it } from 'vitest';
import { addDays, type PlanCalendar } from '@repo/api/src/shared/growth';
import { monthOptions } from './month-replan';

const day = (i: number) => addDays('2026-12-21', i);
function plan(): PlanCalendar {
  return {
    today:day(11), zone:'Asia/Shanghai', planRevision:5, revision:1, stageId:'stage', businessId:'brand', lastChange:null, goals:[],
    days:Array.from({length:28},(_,i)=>({day:day(i),weekend:false,platforms:[],commitments:0,reminders:0})),
    slots:[1,3,5,6,7,8,9,10,13,16,19,23].map((n,i)=>({
      slotId:String(i),revision:3,title:String(i),direction:String(i%3),state:i<5?'taken':'open',plannedOn:day(n),
      workId:i<5?'work-'+i:null,reason:i===3?'reminder_only':i<5?'protected':null,platforms:['x'],
      publications:i<3||i===4?[{platform:'x',simulated:true,status:i===4?'unknown':'published'}]:[],
      effective:false,reminderEnabled:i%2===0,
    })),
  };
}

it('keeps locked and claimed slots fixed, spreads the rest or shifts all dates by the same amount', () => {
  const base=plan();
  const old=structuredClone(base);
  const { late, options, omitted }=monthOptions(base);
  expect(late).toBe(3);
  expect(omitted).toHaveLength(5);
  expect(omitted.join('')).toMatch(/已发布.*已接手.*结果待核/);
  expect(options.map(x=>x.skipped)).toEqual([2,0,0]);
  expect(options.map(x=>x.issue)).toEqual(['','','']);
  for (const option of options) {
    expect(new Set(option.dates).size).toBe(option.dates.length);
    expect(option.dates[0]).toBe(day(12));
    expect(option.dates.at(-1)).toBe(day(27));
    for (const change of option.changes) {
      const row=base.slots[Number(change.slotId)];
      expect(row.state).toBe('open');
      expect(change.revision).toBe(row.revision);
      if ('slot' in change) expect(change.slot.reminderEnabled).toBe(row.reminderEnabled);
    }
  }
  expect(options[2].dates).toEqual([12,13,14,17,20,23,27].map(day));
  expect(base).toEqual(old);
});

it('never truncates an overflowing shift, schedules through a fixed slot or pushes past the stage', () => {
  const base=plan();
  base.slots[11].plannedOn=day(25);
  base.slots[3].plannedOn=day(12);
  const {options}=monthOptions(base);
  expect(options[2].changes).toEqual([]);
  expect(options[2].issue).toContain('跨阶段');
  expect(options[0].dates).not.toContain(day(12));
  base.today=day(27);
  expect(monthOptions(base).options.every(o=>o.issue && !o.changes.length)).toBe(true);
});

it('offers the three weekly cadences without overdue items and keeps new directions first', () => {
  const base=plan();
  base.today=day(7);
  base.slots[11].direction='新方向';
  const {options}=monthOptions(base);
  expect(options.map(o=>o.name)).toEqual(['每周 2 条','每周 1 条','每周 4 条']);
  // One fixed work on today, the first day of the second stage week.
  expect(options.map(o=>o.dates.length)).toEqual([5,2,7]);
  base.slots[4].plannedOn=day(4);
  expect(monthOptions(base).options.map(o=>o.dates.length)).toEqual([6,3,7]);
  expect(options[1].changes.some(c=>c.slotId==='11' && c.op==='skip')).toBe(false);
});

const dec = (date: number) => addDays('2026-12-01', date - 1);
function six(mask: number) {
  const base = plan();
  base.today = dec(15);
  base.days.forEach((d, i) => { d.day = dec(i + 1); });
  base.slots = [16,18,20,22,24,26].map((date,i) => {
    const fixed = !!(mask & (1 << i));
    return { ...base.slots[i+5], plannedOn:dec(date), state:fixed?'taken':'open', workId:fixed?'W'+i:null };
  });
  return base;
}

it('deducts 18 December from the stage week without changing the original unoccupied schedule', () => {
  expect(monthOptions(six(0)).options[0].dates).toEqual([16,20,23,27].map(dec));
  const card = monthOptions(six(2)).options[0];
  expect(card.dates).toEqual([16,22,24].map(dec));
  expect(card.skipped).toBe(2);
  expect(card.changes.map(c=>[c.slotId,c.op])).toEqual([['7','edit'],['8','edit'],['9','skip'],['10','skip']]);
});

it.each([
  ['preparing','已接手'], ['failed','已接手'], ['cancelled','已接手'],
  ['scheduled','已排期或提交中'], ['pending','已排期或提交中'], ['cancelling','已排期或提交中'],
  ['unknown','结果待核'], ['published','已发布'],
] as const)('keeps the correct reason and dates for preparing alongside %s', (status, expected) => {
  const base = six(2);
  const row = base.slots[1];
  const { options } = monthOptions(base);
  row.platforms = ['youtube','x'];
  row.publications = [
    {platform:'youtube',simulated:false,status:'preparing'},
    {platform:'x',simulated:false,status},
  ];
  for (const publications of [row.publications, [...row.publications].reverse()]) {
    row.publications = publications;
    expect(monthOptions(base)).toEqual({late:0, options, omitted:[row.title + ' · ' + expected]});
  }
});

it.each([1,2,4])('applies the %i-per-week card exactly across all six-topic fixed subsets', limit => {
  for (let mask=0; mask<64; mask++) {
    const base = six(mask);
    const before = structuredClone(base);
    const card = monthOptions(base).options.find(o=>o.name==='每周 '+limit+' 条')!;
    expect(base).toEqual(before);
    const fixed = base.slots.filter(s=>s.workId).map(s=>s.plannedOn);
    const room = [15,22].map(start => {
      const inWeek = (d:string) => d>=dec(start) && d<dec(start+7);
      const left = Math.max(0,limit-fixed.filter(inWeek).length);
      expect(card.dates.filter(inWeek).length, 'mask '+mask).toBeLessThanOrEqual(left);
      return left;
    });
    const count = Math.min(6-fixed.length, room[0]+room[1]);
    expect(card.dates).toHaveLength(count);
    expect(new Set([...fixed,...card.dates]).size).toBe(fixed.length+count);
    if (!count) {
      expect(card.issue).toBeTruthy();
      expect(card.changes).toEqual([]);
      continue;
    }
    const changes = new Map(card.changes.map(c=>[c.slotId,c]));
    expect(changes.size).toBe(card.changes.length);
    expect(card.changes.filter(c=>c.op==='skip')).toHaveLength(card.skipped);
    const actual = base.slots.flatMap(s => {
      const change = changes.get(s.slotId);
      if (s.workId) {
        expect(change).toBeUndefined();
        return [];
      }
      if (!change) return [s.plannedOn];
      expect(change.revision).toBe(s.revision);
      if (change.op==='skip') return [];
      expect(change.op).toBe('edit');
      return 'slot' in change ? [change.slot.plannedOn] : [];
    });
    expect(actual).toEqual(card.dates);
    expect(!!card.issue).toBe(!card.changes.length);
  }
});

it('counts two fixed works on the same earlier day of this week and leaves no overflow in the final week', () => {
  const base = six(3);
  base.today = dec(17);
  base.slots[0].plannedOn = base.slots[1].plannedOn = dec(16);
  const card = monthOptions(base).options[0];
  expect(card.dates).toHaveLength(2);
  expect(card.dates.every(d=>d>=dec(22) && d<=dec(28))).toBe(true);
  expect(card.changes.every(c=>c.slotId!=='5' && c.slotId!=='6')).toBe(true);
});
