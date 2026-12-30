/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
import { expect, it } from 'vitest';
import { division, experiment, fork, jury, pillar, revision } from './samples/scenes';
import { goal, replan } from './discussion';
import { fields, suffixes } from './samples/fields';
import { calendar } from './samples/calendar';
import { adapt, profileField } from './fields';
import { sample } from './samples';

const b=sample('上涨');
const plan=division({客人故事:['Instagram'],过程揭秘:['TikTok']},['Instagram','TikTok','X']);
const angles=fork('原作',['一张定制蛋糕的明细单']);
const next=experiment('下一条','样本');
const context=goal(b);
const schedule=replan(calendar());

it('all 22 quick questions have an answer without mutating the source or selecting by implication',async()=>{
  const scenes=[revision('同平台数据'),pillar(3),plan,jury(['章节','原','新','短']),angles,next,context,schedule];
  const input=JSON.stringify(scenes);
  let n=0;
  for(const scene of scenes) for(const q of scene.quick) {
    const response=await scene.respond(q,scene.initial,[]);
    expect(response.reply.length).toBeGreaterThan(4);
    expect(response.reply).not.toMatch(/undefined|NaN|Infinity/);
    n++;
  }
  expect(n).toBe(22);
  expect(JSON.stringify(scenes)).toBe(input);
});
it('isolates the specified direction and refuses to remove the last platform',async()=>{
  expect((await plan.respond('客人故事也发',[],[])).add).toBeUndefined();
  expect((await plan.respond('客人故事不发 Instagram',[],[])).reply).toContain('至少');
  const edit=(await plan.respond('客人故事也发 X',[],[])).add![0];
  expect(JSON.parse(edit.matrix)).toEqual({客人故事:['Instagram','X'],过程揭秘:['TikTok']});
  expect((await plan.respond('客人故事不发 X',[edit],[])).add![0].detail).not.toContain('X');
});
it('retains selected angles, omits repeats and carries the original source',async()=>{
  expect(angles.initial.filter(v=>v.disabled)).toHaveLength(1);
  const batch=(await angles.respond('换一批角度',angles.initial,angles.initial.slice(0,2))).replace!;
  expect(batch).toHaveLength(6);
  expect(batch.every(v=>v.detail==='原作')).toBe(true);
  expect((await angles.respond('说得轻松一点',batch,[batch[2]])).add![0].label).toContain(batch[2].label);
});
it('does not invent evidence when an experiment cannot be performed',async()=>{
  const off=experiment('原稿',null);
  expect(off.initial.every(o=>o.disabled)).toBe(true);
  expect((await off.respond('试试开头',[],[])).add).toBeUndefined();
  expect((await next.respond('换个开头',[],[])).add![0].reason).toContain('猜想');
});
it('recalculates only the requested goal with an explicit floor',async()=>{
  expect((await context.respond('TikTok 定 2 万',[],[])).add![0].detail).not.toContain('instagram');
  expect((await context.respond('一共 2 万',[],[])).add![0].detail).toContain('5,000');
  expect((await context.respond('一共 8100',[],[])).reply).toContain('重填');
  expect((await context.respond('一共 2 万',[],[])).add![0].detail).toContain('难度未知');
  expect(goal(sample('少发')).initial[0].detail).toContain('15,000、18,000');
});
it('keeps weekend restriction when revising a weekly cap and reports excluded titles',async()=>{
  let current=schedule.initial;
  for(const t of ['我只有周末有空','一周最多 2 条','改回一条']) current=(await schedule.respond(t,current,[])).add!;
  expect(current[0].detail).toContain('2026-12-19');
  expect(current[0].detail).not.toContain('12-20');
  expect(current[0].reason).toContain('舍弃');
});
it('offers a local suggestion, an alternative and a free answer for each field',async()=>{
  expect(fields).toHaveLength(12);
  for(const [i,row] of fields.entries()){
    const a=adapt('TikTok',row,'经验待验证','合成',i<4);
    expect((await a.respond('为什么这么建议？',[],[])).reply).toContain('经验待验证');
    expect((await a.respond('换个打法',[],[])).add![0].label).toBe(fields[i][3]);
    expect((await a.respond('我的想法',[],[])).add![0].label).toBe('我的想法');
  }
});
it('uses only authorized or manually entered platform fields',async()=>{
  const p={platform:'Instagram',origin:'手填' as const,name:'阿宁',bio:'不太甜的蛋糕，订购请私信'};
  expect((await profileField(p,'name',suffixes).respond('给我 5 个',[],[])).replace).toHaveLength(5);
  expect((await profileField(p,'bio',suffixes).respond('更短',[],[])).replace![0].label.length).toBeLessThan(p.bio.length);
  const refused=profileField({...p,origin:'未授权'},'name',suffixes);
  expect(refused.context).not.toContain(p.name);
  expect((await refused.respond('给我 5 个',[],[])).replace).toBeUndefined();
});
it('keeps a compatible weekly choice when the same constraint is repeated',async()=>{
  const first=(await schedule.respond('我只有周末有空',schedule.initial,[])).add!;
  expect((await schedule.respond('一周最多 2 条',first,[first[0]])).add!.some(o=>o.id===first[0].id&&!o.disabled)).toBe(true);
  expect((await schedule.respond('一周最多 12 条',first,[])).add).toBeUndefined();
});
it('does not infer an unintended goal or apply one platform’s suggestion to a different one',async()=>{
  expect((await context.respond('Instagram 和 TikTok 定 20000',[],[])).add).toBeUndefined();
  expect((await context.respond('我每周拍 2 条',[],[])).add).toBeUndefined();
  expect(goal({...b,platform:'instagram'}).context).not.toContain('TikTok');
});

it('bases a one-row edit on the selected matrix, not the original',async()=>{
  const scene=division({客人故事:['TikTok','Instagram'],过程揭秘:['Instagram','TikTok'],定价透明:['Instagram','X']},['TikTok','Instagram','X']);
  const edit=await scene.respond('客人故事也发 X',scene.initial,[scene.initial[0]]);
  expect(JSON.parse(edit.add![0].matrix)).toEqual({客人故事:['Instagram','X'],过程揭秘:['TikTok'],定价透明:['Instagram']});
});
it('separates two experiments before confirmation',async()=>{
  const response=await next.respond('开头改成先报价格，结尾改成提问',[],[]);
  expect(response.split).toBe(true);
  expect(response.add?.map(v=>v.label)).toEqual(['开头改成先报价格','结尾改成提问']);
});
it('recognizes goal platforms dynamically and offers combined targets',async()=>{
  const yt=sample('YouTube');
  expect((await goal(yt).respond('YouTube 定 2 万',[],[])).add?.[0].detail).toContain('youtube');
  expect((await context.respond('YouTube 定 2 万',[],[])).add).toBeUndefined();
  expect((await goal(b,true).respond('2 万',[],[])).add?.[0].detail).toContain('5,000');
  expect(goal(b,true).initial.map(o=>o.total)).toEqual(['16000','17600','14400']);
});
it('offers the three calendar choices, then a selectable fifth pace',async()=>{
  expect(replan(calendar(true)).initial.map(v=>v.label)).toEqual(['减少重复方向','一条不减','整体顺延']);
  expect(schedule.initial.map(v=>v.label)).toEqual(['每周 2 条','每周 1 条','每周 4 条']);
  expect((await schedule.respond('每周 5 条',schedule.initial,[])).add?.[0].limit).toBe('5');
});
