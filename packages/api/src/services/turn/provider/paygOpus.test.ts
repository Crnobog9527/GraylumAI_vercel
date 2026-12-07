/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
import {beforeAll,expect,it,vi} from 'vitest';
import {createHash} from 'node:crypto';
import prices from '../../../../../../scripts/payg-profile/plan-prices-opus-2026-12-07.json';
import catalog from '../../../../../../scripts/payg-profile/catalog-2026-12-07-opus.json';
import {createOpusPlan,OPUS_ID} from '../../../../../../scripts/payg-profile/batch-opus';
import {executePlan,verifiedPlan,type Event} from '../../../../../../scripts/payg-profile/executor';
import {decimal} from './decimal';

let plan:ReturnType<typeof createOpusPlan>;
beforeAll(()=>{plan=createOpusPlan(prices,'10');},60000);
const journal=()=>{const events:Event[]=[];return {events,append:async()=>{},saveObservation:async()=>{}};};

it('plans the full #665 matrix for Opus on the anthropic route at the interactive reasoning, cheapest first',()=>{
 const m=plan.manifest;
 expect(m.batch).toEqual({id:OPUS_ID,previous:[]});
 expect([m.calls,m.distinctMatrixSamples,m.messageStressSamples,m.outputStressSamples]).toEqual([74,60,12,2]);
 expect(new Set(m.samples.map(s=>s.id)).size).toBe(74);
 for(const s of m.samples){
  expect([s.model,s.endpointTag,s.reasoning]).toEqual(['anthropic/claude-opus-5.5','anthropic',{effort:'medium'}]);
  const body=plan.requests.find(r=>r.id===s.id)!.body;
  expect(createHash('sha256').update(body).digest('hex')).toBe(s.requestHash);
  expect(JSON.parse(body)).toMatchObject({model:'anthropic/claude-opus-5.5',max_tokens:s.O,reasoning_effort:'medium',provider:{only:['anthropic'],allow_fallbacks:false}});
  expect(Number(s.B)).toBeLessThanOrEqual(196608);
  expect(decimal(s.upperUsd)).toBeLessThanOrEqual(decimal('1.10'));
 }
 expect(m.samples.filter(s=>s.kind==='output').map(s=>s.O)).toEqual([2048,2048]);
 const bytes=m.samples.map(s=>Number(s.B));
 expect(bytes).toEqual([...bytes].sort((a,b)=>a-b));
 // Every cell has its four variants; the largest band reaches the profile's byte limit.
 const cells=new Set(m.samples.filter(s=>s.kind==='matrix').map(s=>`${s.category}:${s.band}`));
 expect(cells.size).toBe(15);
 expect(Math.max(...bytes)).toBe(196608);
 // The plan is bound to the saved catalog snapshot.
 expect(createHash('sha256').update(JSON.stringify(catalog)).digest('hex')).toBe(prices.catalogHash);
},60000);

it('accepts only the exact reviewed manifest, with a spend cap of at most 11 USD',()=>{
 expect(verifiedPlan(prices,plan.manifest,plan.manifest.manifestHash).manifest).toEqual(plan.manifest);
 expect(()=>verifiedPlan(prices,plan.manifest,'0'.repeat(64))).toThrow('APPROVED_MANIFEST_MISMATCH');
 expect(()=>verifiedPlan(prices,{...plan.manifest,actualCapUsd:'9'},plan.manifest.manifestHash)).toThrow('APPROVED_MANIFEST_MISMATCH');
 const over=createOpusPlan(prices,'12').manifest;
 expect(()=>verifiedPlan(prices,over,over.manifestHash)).toThrow('PLAN_NOT_EXECUTABLE');
},60000);

it('stops before a sample whose worst case could take the spend past the cap, without sending or reading a key',async()=>{
 const tight=createOpusPlan(prices,'0.01').manifest;
 const j=journal(),credential=vi.fn(async()=>'unused'),preflight=vi.fn(async()=>{}),pause=vi.fn(async()=>{});
 const result=await executePlan({prices,manifest:tight,approvedHash:tight.manifestHash,journal:j,credential,preflight,pause,
  transport:vi.fn() as never});
 expect(j.events.filter(e=>e.type==='attempt')).toEqual([]);
 expect(j.events.at(-1)).toEqual({type:'halt',reason:'ACTUAL_BUDGET_REACHED',nextSampleId:tight.samples[0].id,spentUsd:'0.000000000000'});
 expect([credential,preflight,pause].map(f=>f.mock.calls.length)).toEqual([0,0,0]);
 expect(result.knownUsd).toBe('0.000000000000');
},60000);

it('a failed catalog check before the first sample sends nothing and does not wait',async()=>{
 const j=journal(),credential=vi.fn(async()=>'unused'),pause=vi.fn(async()=>{});
 await executePlan({prices,manifest:plan.manifest,approvedHash:plan.manifest.manifestHash,journal:j,credential,pause,
  preflight:async()=>{throw new Error('CATALOG_DRIFT_REPLAN_REQUIRED');},transport:vi.fn() as never});
 expect(j.events.map(e=>e.type)).toEqual(['batch','halt']);
 expect(j.events[1]).toEqual({type:'halt',reason:'CATALOG_DRIFT_REPLAN_REQUIRED'});
 expect([credential,pause].map(f=>f.mock.calls.length)).toEqual([0,0]);
},60000);
