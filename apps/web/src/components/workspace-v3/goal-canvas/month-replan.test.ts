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
  expect(options.map(o=>o.dates.length)).toEqual([6,3,7]);
  expect(options[1].changes.some(c=>c.slotId==='11' && c.op==='skip')).toBe(false);
});
