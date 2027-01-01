/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
import { expect, it } from 'vitest';
import { analyze, allocate, collect, goalChoices } from './goals';
import { sample, sequences } from './samples';
import { customPlan } from './schedule';
import { calendar } from './samples/calendar';

const data = sample('上涨');
const posts = collect(data);
it('matches a single stage across a stage boundary and drops unauthorized and duplicate observations', () => {
  expect(posts.map(p=>p.reach)).toEqual([900,1000,1100,10000,1500,1600,1700]);
  const current = data.details[1];
  const duplicate = {...current,posts:[...current.posts,{...current.posts[0],id:'unrelated',connectionId:'another'}]};
  expect(collect({...data,details:[...data.details,duplicate,{...current,businessId:'other'}]})).toEqual(posts);
  expect(collect({...data,details:[{...current,connections:[]}]})).toEqual([]);
  expect(analyze(posts.map(p=>p.reach),1000)).toEqual(analyze(sequences.上涨,1000));
});
it('distinguishes missing values, genuine zero and threshold boundaries', () => {
  expect(analyze([null,0,0,0,0],1000).kind).toBe('unknown');
  expect(analyze([0,0,0,0,0],1000).kind).toBe('low');
  expect(analyze([900,1000,1100,4999],1000).kind).toBe('unknown');
  expect(analyze([900,1000,1100,5000],1000).kind).toBe('fresh');
  expect(analyze([900,1000,1100,5000,6000,900],1000).wait).toBe(2);
  expect(analyze([100,200,300,2999],200).kind).toBe('unknown');
  expect(analyze([900,1000,1100,5000,1500,1500,1500],1250).kind).toBe('once');
  expect(analyze([900,1000,1100,5000,1500,1500,1500],1000).kind).toBe('up');
  expect(analyze([0,0,0,10000,2000,2000,2000],1000).kind).toBe('unknown');
  expect(analyze([500,500,500,500,500],0).kind).toBe('unknown');
});
it('waits for three ordinary posts and leaves closed weeks untouched', () => {
  for(const [n,s] of ['观察','再看两条','再看一条'].entries()) expect(analyze(sequences[s],1000).wait).toBe(3-n);
  expect(goalChoices(data).map(o=>o.total)).toEqual(['15600','13800','12000']);
  expect(allocate(data,15600,'tiktok')?.[0].weeks).toEqual([3000,3000,4800,4800]);
  expect(goalChoices(sample('偶发'))[2].label).toContain('不建议');
  expect(goalChoices(sample('仅一空位'))[0].label).toContain('1 条');
  expect(goalChoices(sample('无空位'))[0].label).toContain('0 条');
});
it('handles five ordinary posts, missing reads and four samples', () => {
  for(const [s,k] of Object.entries({五条上涨:'up',偏低:'low',临界:'normal',不足:'unknown',缺数:'unknown'}))
    expect(analyze(sequences[s],1000).kind).toBe(k);
});
it('allocates the remaining total only and distinguishes platforms', () => {
  expect(allocate(data,20000,'all')?.map(x=>x.total)).toEqual([15000,5000]);
  expect(allocate(data,20000,'tiktok')?.map(x=>x.total)).toEqual([20000]);
  expect(allocate(data,8100,'all')).toBeNull();
  expect(allocate(data,20001,'all')?.reduce((n,x)=>n+x.total,0)).toBe(20000);
  expect(allocate({...data,facts:{...data.facts,stage:null}},20000,'all')).toBeNull();
});
it('filters actual weekends and protects occupied slots and weekly capacity', () => {
  const base=calendar();
  const dates=(n:number)=>customPlan(base,true,n).detail.match(/2026-12-\d+/g)??[];
  expect(dates(2)).toEqual(['2026-12-19','2026-12-20','2026-12-26','2026-12-27']);
  expect(dates(1)).toEqual(['2026-12-19','2026-12-26']);
  base.slots.forEach(s=>s.reason='protected');
  expect(dates(2)).toEqual([]);
});

it('projects later months using the remaining pace, not a ratio diluted by closed weeks',()=>{
  expect(goalChoices(data)[0].detail).toContain('第 3 个月约 24,000（原来 15,000）\n第 4–6 个月约 29,000');
  expect(goalChoices(data)[1].detail).toContain('第 3 个月约 19,500（原来 15,000）\n第 4–6 个月约 23,000');
  expect(goalChoices(sample('少发'))[1].detail).toContain('还差 7,000');
  expect(goalChoices(sample('缺数'))[0].detail).not.toMatch(/日常的|较难|可尝试/);
});
it('cannot infer a trend from simulated, undated, deleted or mixed-metric rows',()=>{
  const current=data.details[1];
  const source=current.posts[0];
  const posts=[{...source,deleted:true},{...source,simulated:true},{...source,postedAt:''},
    {...source,metric:'impressions' as const},{...source,platform:'x' as const}];
  expect(collect({...data,details:[{...current,posts}]})).toEqual([]);
  expect(collect({...data,details:[{...current,businessId:'B',posts:[source]}]})).toEqual([]);
});

it('skips unread posts before evaluating the ordinary sample',()=>{
  for(const xs of Object.values(sequences)) {
    const known=xs.filter(n=>n!==null);
    expect(analyze([null,...xs,null],1000)).toEqual(analyze(known,1000));
  }
  expect(goalChoices(sample('有效后缺数')).map(v=>v.total)).toEqual(['15600','13800','12000']);
  expect(goalChoices(sample('不足')).map(v=>v.id)).toEqual(['keep','push','ease']);
});

it('labels future stages using the prototype ranges and compares old estimates',()=>{
  const detail=goalChoices(data)[0].detail;
  expect(detail).toContain('第 3 个月约 24,000（原来 15,000）');
  expect(detail).toContain('第 4–6 个月约 29,000（原来 18,000）');
  expect(detail).toContain('第 7–12 个月');
  expect(goalChoices(sample('少发'))[0].detail).toContain('第 3 个月约 15,000（不变）');
});
