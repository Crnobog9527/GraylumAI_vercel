/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
import { afterEach, expect, it, vi } from 'vitest';
import { migrate, obsolete, outcome, recover, remember, type Scope } from './pending';
import type { Request } from './adjustment';
import type { ReceiptPage } from '@repo/api/src/shared/growth';

const id = (n: number) => '30000000-0000-4000-a000-' + String(n).padStart(12,'0');
const stage = { id:id(3), number:1, startsOn:'2026-12-18', timeZone:'Asia/Shanghai', revision:4, planRevision:1 };
const scope: Scope = { actor:id(1), businessId:id(2), stage };
const request: Request = { requestId:id(4), businessId:id(2), stage:{number:1, startsOn:stage.startsOn, timeZone:stage.timeZone, expectedRevision:4},
  goals:[{platform:'instagram', weeks:[1000,1560,2330,3110],source:'revision',expectedVersion:2,positioningVersionId:id(5)}] };
const legacy = 'growth:adjust-goal:' + scope.businessId;
afterEach(() => {
  remember(scope,request,true);
  vi.unstubAllGlobals();
});

it('moves only a resolved legacy request and does not discard a replacement', () => {
  const db: Record<string,string> = { [legacy]:JSON.stringify(request) };
  const replacement = { ...request,requestId:id(8) };
  vi.stubGlobal('sessionStorage',{getItem:(k:string)=>db[k], removeItem:(k:string)=>delete db[k],
    setItem:(k:string,v:string)=>{db[k]=v; db[legacy]=JSON.stringify(replacement);}});
  for (const other of [{...scope,businessId:id(7)}, ...[{number:2},{startsOn:'2026-12-19'},{timeZone:'UTC'}].map(x=>({...scope,stage:{...stage,...x}}))]) {
    migrate(other);
    expect(recover(other)).toEqual([]);
  }
  expect(Object.keys(db)).toEqual([legacy]);
  migrate(scope);
  expect(JSON.parse(db[legacy])).toEqual(replacement);
  expect(JSON.parse(db[legacy+':'+scope.actor+':'+stage.id+':'+request.requestId])).toEqual(request);
});

it('retains each request in memory while storage is unavailable, isolated by owner, brand and stage', () => {
  vi.stubGlobal('sessionStorage',undefined);
  remember(scope,request);
  const next = {...request,requestId:id(9)};
  remember(scope,next);
  expect(recover({...scope,actor:id(8)})).toEqual([]);
  expect(recover({...scope,businessId:id(8)})).toEqual([]);
  expect(recover({...scope,stage:{...stage,id:id(8)}})).toEqual([]);
  remember(scope,request,true);
  expect(recover(scope)).toEqual([next]);
  remember(scope,next,true);
});

it('distinguishes an expired receipt, equal current values and a proven earlier write', () => {
  const asOf = '2027-01-15T00:00:00Z';
  const goal = {...request.goals[0],id:id(10),current:true,confirmedAt:asOf,version:3,rates:null};
  const page: ReceiptPage = { businessId:scope.businessId,asOf,stage:{...stage,today:'2027-01-15',ended:true,endExclusive:'2027-01-15'},
    receipts:[],goals:[] };
  expect(outcome(page,request)).toBe('已结束，原结果待查');
  page.stage.revision++;
  page.goals.push(goal);
  expect(outcome(page,request)).toContain('现值一致');
  goal.current=false;
  page.stage.revision++;
  expect(outcome(page,request)).toBe('已被更新');
  page.receipts.push({requestId:request.requestId,stageId:stage.id,revision:5,goals:[goal]});
  expect(outcome(page,request)).toBe('已保存 · 第 3 版');
});

it('requires proof for this request and never substitutes a same-id receipt with different content', () => {
  const asOf = '2026-12-31T00:00:00Z';
  const page: ReceiptPage = { businessId: scope.businessId, asOf, stage: { ...stage, today: '2026-12-31', ended: false,
    endExclusive: '2027-01-15' }, receipts: [], goals: [], obsoleteRequestId: id(7) };
  expect(outcome(page, request)).toBeNull();
  page.obsoleteRequestId = request.requestId;
  expect(outcome(page, request)).toBe(obsolete);
  const goal = { ...request.goals[0], id: id(10), current: true, confirmedAt: asOf, version: 3, rates: null, weeks: [1,2,3,4] };
  page.goals.push(goal);
  page.receipts.push({ requestId: request.requestId, stageId: stage.id, revision: 5, goals: [goal] });
  expect(outcome(page, request)).toBe('原结果待查');
  page.stage.revision++;
  expect(outcome(page, request)).toBe('原结果待查');
  goal.weeks = request.goals[0].weeks;
  expect(outcome(page, request)).toBe('已保存 · 第 3 版');
});

it('retires the exact legacy request even if storage was full during migration', () => {
  const db: Record<string,string> = { [legacy]:JSON.stringify(request) };
  vi.stubGlobal('sessionStorage',{getItem:(k:string)=>db[k],removeItem:(k:string)=>delete db[k],
    setItem:()=>{throw Error('quota');}});
  migrate(scope);
  expect(recover(scope)).toEqual([request]);
  remember(scope,request,true);
  expect(recover(scope)).toEqual([]);
  expect(db[legacy]).toBeUndefined();
});
