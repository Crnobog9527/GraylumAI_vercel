/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
import { expect, it } from 'vitest';
import { division, experiment, fork, goal, jury, pillar, replan, revision } from './discussion';
import { adapt, fields, profileField } from './fields';
import { sample } from './samples';

const b=sample('上涨');
const plan=division({客人故事:['Instagram'],过程揭秘:['TikTok']},['Instagram','TikTok','X']);
const angles=fork('原作',['一张定制蛋糕的明细单']);
const next=experiment('下一条','样本');
const context=goal(b);
const schedule=replan(b);

it('all 22 quick questions have an answer without mutating the source or selecting by implication',()=>{
  const scenes=[revision('同平台数据'),pillar(3),plan,jury(['章节','原','新','短']),angles,next,context,schedule];
  const input=JSON.stringify(scenes);
  let n=0;
  for(const scene of scenes) for(const q of scene.quick) {
    const response=scene.respond(q,scene.initial,[]);
    expect(response.reply.length).toBeGreaterThan(4);
    expect(response.reply).not.toMatch(/undefined|NaN|Infinity/);
    n++;
  }
  expect(n).toBe(22);
  expect(JSON.stringify(scenes)).toBe(input);
});
it('isolates the specified direction and refuses to remove the last platform',()=>{
  expect(plan.respond('客人故事也发',[],[]).add).toBeUndefined();
  expect(plan.respond('客人故事不发 Instagram',[],[]).reply).toContain('至少');
  const edit=plan.respond('客人故事也发 X',[],[]).add![0];
  expect(JSON.parse(edit.matrix)).toEqual({客人故事:['Instagram','X'],过程揭秘:['TikTok']});
  expect(plan.respond('客人故事不发 X',[edit],[]).add![0].detail).not.toContain('X');
});
it('retains selected angles, omits repeats and carries the original source',()=>{
  expect(angles.initial.filter(v=>v.disabled)).toHaveLength(1);
  const batch=angles.respond('换一批角度',angles.initial,angles.initial.slice(0,2)).replace!;
  expect(batch).toHaveLength(6);
  expect(batch.every(v=>v.detail==='原作')).toBe(true);
  expect(angles.respond('说得轻松一点',batch,[batch[2]]).add![0].label).toContain(batch[2].label);
});
it('does not invent evidence when an experiment cannot be performed',()=>{
  const off=experiment('原稿',null);
  expect(off.initial.every(o=>o.disabled)).toBe(true);
  expect(off.respond('试试开头',[],[]).add).toBeUndefined();
  expect(next.respond('换个开头',[],[]).add![0].reason).toContain('猜想');
});
it('recalculates only the requested goal with an explicit floor',()=>{
  expect(context.respond('TikTok 定 2 万',[],[]).add![0].detail).not.toContain('instagram');
  expect(context.respond('一共 2 万',[],[]).add![0].detail).toContain('5,000');
  expect(context.respond('一共 8100',[],[]).reply).toContain('重填');
  expect(context.respond('一共 2 万',[],[]).add![0].detail).toContain('难度未知');
  expect(goal(sample('少发')).initial[0].detail).toContain('15,000、18,000');
});
it('keeps weekend restriction when revising a weekly cap and reports excluded titles',()=>{
  let current=schedule.initial;
  for(const t of ['我只有周末有空','一周最多 2 条','改回一条']) current=schedule.respond(t,current,[]).replace!;
  expect(current[0].detail).toContain('2026-12-19');
  expect(current[0].detail).not.toContain('12-20');
  expect(current[0].reason).toContain('舍弃');
});
it('offers a local suggestion, an alternative and a free answer for each field',()=>{
  expect(fields).toHaveLength(12);
  fields.forEach((_,i)=>{
    const a=adapt('TikTok',i,'经验待验证','合成');
    expect(a.respond('为什么这么建议？',[],[]).reply).toContain('经验待验证');
    expect(a.respond('换个打法',[],[]).add![0].label).toBe(fields[i][3]);
    expect(a.respond('我的想法',[],[]).add![0].label).toBe('我的想法');
  });
});
it('uses only authorized or manually entered platform fields',()=>{
  const p={platform:'Instagram',origin:'手填' as const,name:'阿宁',bio:'不太甜的蛋糕，订购请私信'};
  expect(profileField(p,'name').respond('给我 5 个',[],[]).replace).toHaveLength(5);
  expect(profileField(p,'bio').respond('更短',[],[]).replace![0].label.length).toBeLessThan(p.bio.length);
  const refused=profileField({...p,origin:'未授权'},'name');
  expect(refused.context).not.toContain(p.name);
  expect(refused.respond('给我 5 个',[],[]).replace).toBeUndefined();
});
it('keeps a compatible weekly choice when the same constraint is repeated',()=>{
  const first=schedule.respond('我只有周末有空',schedule.initial,[]).replace!;
  expect(schedule.respond('一周最多 2 条',first,[first[0]]).replace!.some(o=>o.id===first[0].id&&!o.disabled)).toBe(true);
  expect(schedule.respond('一周最多 12 条',first,[]).replace).toBeUndefined();
});
it('does not infer an unintended goal or apply one platform’s suggestion to a different one',()=>{
  expect(context.respond('Instagram 和 TikTok 定 20000',[],[]).add).toBeUndefined();
  expect(context.respond('我每周拍 2 条',[],[]).add).toBeUndefined();
  expect(goal({...b,platform:'instagram'}).context).not.toContain('TikTok');
});
