/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
import { expect, it } from 'vitest';
import { division, experiment, fork, jury, pillar, revision } from './samples/scenes';
import { goal, replan } from './discussion';
import { fields, suffixes } from './samples/fields';
import { calendar } from './samples/calendar';
import { adapt, profileField, sampleAnswer } from './fields';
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
  expect((await context.respond('一共 2 万',[],[])).add![0].detail).toContain('instagram 4,000 → 5,000');
  expect(goal(sample('少发')).initial[0].detail).toContain('第 3 个月约 15,000（不变）\n第 4–6 个月约 18,000');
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

it.each(['我想试试不露脸，只拍手','第一句先说价格，别铺垫','把开头改短、更口语','先拍切面，再给价格','开头改短，第一句说重点'])('keeps one experiment: %s',async q=>{
  const result=await next.respond(q,[],[]);
  expect(result.add).toHaveLength(1);
  expect(result.split).toBeFalsy();
});
it('separates two named parts even in shorthand',async()=>{
  const result=await next.respond('开头和结尾都改',[],[]);
  expect(result.split).toBe(true);
  expect(result.add?.map(x=>x.label)).toEqual(['开头','结尾']);
  expect(next.initial.map(x=>x.label)).toContain('结尾只问一个问题，留言更多');
});
it.each([1,2,4])('uses the same dates for a weekly card and typed cap %i',async n=>{
  const card=schedule.initial.find(x=>x.limit===String(n))!;
  const typed=(await schedule.respond('一周最多 '+n+' 条',schedule.initial,[])).add![0];
  const dates=(s:string)=>s.match(/2026-12-\d+/g);
  expect(dates(typed.detail)).toEqual(dates(card.detail));
  if(n===2) expect(dates(typed.detail)).toEqual([16,20,23,27].map(d=>'2026-12-'+d));
});
it('does not display the transaction limit in a preview',()=>{
  const large=calendar();
  large.slots=Array.from({length:110},(_,i)=>({...large.slots[0],slotId:String(i)}));
  expect(JSON.stringify(replan(large).initial)).not.toContain('100 条');
});
it('shows later estimates without weekly breakdown or difficulty badges',()=>{
  expect(context.initial[0].detail).not.toMatch(/四周|较难|可尝试/);
  expect(context.initial[0].detail).toContain('24,000');
});
it('includes the final question preset',()=>{
  expect(next.initial[2]).toMatchObject({label:'结尾只问一个问题，留言更多',reason:'看的是留言数，不影响留存'});
});

it.each(['别改结尾，开头改短','不要改结尾，只改开头','开头改短，同时更口语','开头要短，还要更直接','只改开头，结尾不变','收尾不动，开头要短'])(
  'keeps one change including its constraints: %s',async q=>{
    const result=await next.respond(q,[],[]);
    expect(result.add?.map(x=>x.label)).toEqual([q]);
    expect(result.reply).not.toMatch(/分两条|先选一处/);
  },
);
it('recognizes a second part by alias and keeps the explicit two-experiment question',async()=>{
  const result=await next.respond('开头和收尾都改',[],[]);
  expect(result.split).toBe(true);
  expect(result.add?.map(x=>x.label)).toEqual(['开头','收尾']);
  expect((await next.respond('一次能验证两件吗？',[],[])).reply).toContain('分两条试');
});

it.each([1,2,3,4,5])('counts a fixed work towards the weekly cap of %i',async limit=>{
  const base=calendar(false);
  Object.assign(base.slots[1],{state:'taken',workId:'W'});
  const original=structuredClone(base);
  const scene=replan(base);
  const typed=(await scene.respond('一周最多 '+limit+' 条',scene.initial,[])).add![0];
  const card=scene.initial.find(x=>x.limit===String(limit));
  if([1,2,4].includes(limit)) expect(card?.detail).toBe(typed.detail);
  const dates=typed.detail.match(/2026-12-\d+/g)??[];
  expect(dates).not.toContain('2026-12-18');
  expect(dates.filter(d=>d<='2026-12-21').length+1).toBeLessThanOrEqual(limit);
  expect(dates.filter(d=>d>'2026-12-21').length).toBeLessThanOrEqual(limit);
  expect(dates).toHaveLength(Math.min(5,2*limit-1));
  expect(base).toEqual(original);
});
it('counts protected weekdays on weekend plans, preserves blocked and out-of-stage options',async()=>{
  const b=calendar();
  b.slots[1].reason='protected';
  const s=replan(b);
  const weekend=(await s.respond('周末每周 1 条',s.initial,[])).add![0];
  expect(weekend.detail.match(/2026-12-\d+/g)).toEqual(['2026-12-26']);
  b.today='2026-12-28';
  const full=replan(b);
  expect(full.initial.every(v=>v.disabled)).toBe(true);
  expect((await full.respond('只排周末',full.initial,[])).add![0].disabled).toContain('没有空位');
  const late=calendar(true);
  late.today='2026-12-25';
  expect(replan(late).initial.find(v=>v.label==='整体顺延')?.disabled).toContain('跨阶段');
});

it.each(['2026-12-16', '2026-12-22'])('checks unchanged dates after reserving the fixed week for %s', async day => {
  const base = calendar();
  base.slots = base.slots.slice(0, 2);
  base.slots[0].plannedOn = day;
  base.slots[1].state = 'taken';
  const scene = replan(base);
  const card = scene.initial.find(v => v.limit === '1')!;
  const typed = (await scene.respond('一周最多 1 条', scene.initial, [])).add![0];
  for (const choice of [card, typed]) {
    expect(choice.detail).toContain('2026-12-22');
    expect(choice.disabled).toBe(day === '2026-12-22' ? '与现有安排相同' : '');
  }
});

it('keeps the calendar refusal and skip count when both weeks are occupied', async () => {
  const base = calendar();
  base.slots[0].reason = base.slots[3].reason = 'protected';
  const scene = replan(base);
  const typed = (await scene.respond('每周一条', scene.initial, [])).add![0];
  for (const choice of [scene.initial[1], typed]) {
    expect(choice.disabled).toBe('本阶段空位不足或与保留项冲突');
    expect(choice.detail).toContain('减少 2 条');
  }
});

it('refuses an oversized suggestion without exposing the transaction limit', async () => {
  const base = calendar();
  base.slots = Array.from({length: 110}, (_, i) => ({...base.slots[0], slotId: String(i)}));
  const scene = replan(base);
  for (const q of ['每周 1 条', '每周 3 条', '只排周末']) {
    const typed = (await scene.respond(q, scene.initial, [])).add![0];
    expect(typed.disabled).toBe('无法整组应用');
  }
  expect(scene.initial.every(v => v.disabled === '无法整组应用')).toBe(true);
});

it('counts a protected day today in a custom weekly cap and detects unchanged weekend dates', async () => {
  const base = calendar();
  base.slots[0].reason = 'protected';
  base.slots[0].plannedOn = base.today;
  const scene = replan(base);
  const typed = (await scene.respond('每周三条', scene.initial, [])).add![0];
  expect(typed.detail.match(/2026-12-(1[6-9]|2[01])/g)).toHaveLength(2);
  base.slots = [{...base.slots[1], plannedOn:'2026-12-19'}];
  const weekend = replan(base);
  expect((await weekend.respond('只排周末', weekend.initial, [])).add![0].disabled).toBe('与现有安排相同');
});

it.each([
  '周末没空','周末不行，只能工作日','我周末没空，只能周三','周末可以，周六有空，周日不行',
  '不要每周 4 条','每周十五条','少发一条','最多减两条','一条都不想减','周二没空',
  '每周 10 条','这两周每周最多 0 条，先停一下','每周 2 条，周三没空','每周 2.5 条',
])('rejects unsupported schedule constraints without guessing: %s',async q=>{
  for(const s of [schedule,replan(calendar(true))]){
    const answer=await s.respond(q,s.initial,[s.initial[0]]);
    expect(answer.add).toBeUndefined();
    expect(answer).toMatchObject({rejected:true});
  }
});
it('recognizes the no-cut card only when offered and explains the current first card',async()=>{
  const late=replan(calendar(true));
  const keep=(await late.respond('一条不减',late.initial,[])).add![0];
  expect(keep).toEqual(late.initial[1]);
  expect(keep.detail).toContain('减少 0 条');
  expect(await schedule.respond('一条不减',schedule.initial,[])).toMatchObject({rejected:true});
  const two=(await schedule.respond('一周最多两次',schedule.initial,[])).add![0];
  expect(two.limit).toBe('2');
  const weekend=(await schedule.respond('只排周末',schedule.initial,[two])).add![0];
  expect(await schedule.respond('为什么推荐第一个？',[weekend,...schedule.initial],[two]))
    .toEqual({highlight:weekend.id,reply:weekend.reason});
});
it.each(['定 2万5','这个月定 100','一共 8000 或 9000','不要定 2 万'])('does not silently accept a partial or refused goal: %s',async q=>{
  const answer=await context.respond(q,context.initial,[context.initial[0]]);
  expect(answer.add).toBeUndefined();
  expect(answer).toMatchObject({rejected:true});
});

it('accepts explicit weekend and weekly limits in either order',async()=>{
  const a=await schedule.respond('每周两条，只排周末',schedule.initial,[]);
  const b=await schedule.respond('只排周末，每周两条',schedule.initial,[]);
  expect(a.add).toEqual(b.add);
  expect(a.add?.[0].weekend).toBe('true');
});

it.each([
  '2 万太高了','达不到 2 万','不能定 2 万','2 万零五百','我先不改目标，25,000 只是举例',
  '假如定 2 万呢？','2 万可以吗','这个月做不到 2 万','2万元','2 5000','TikTok 和 Instagram 定 2 万','25,00','2万？',
])('rejects non-commitments or incomplete goal amounts: %s',async q=>{
  const reply=await context.respond(q,context.initial,[context.initial[0]]);
  expect(reply).toMatchObject({rejected:true});
  expect(reply.add).toBeUndefined();
});
it.each(['25,000','这个月定 2.5 万','TikTok 目标改为 25000','定 25k'])('accepts a complete goal: %s',async q=>{
  expect((await context.respond(q,context.initial,[])).add?.[0].total).toBe('25000');
});

const sharing=division({客人故事:['TikTok','Instagram'],过程揭秘:['TikTok'],定价透明:['Instagram','X']},['TikTok','Instagram','X']);
it.each(['不要发','别发','不想发','不发','停发','撤下','移除','取消','去掉','不再发','别再发'])(
  'removes an existing destination and blocks removing the last one: %s',async verb=>{
    const result=await sharing.respond('定价透明'+verb+' Instagram',sharing.initial,[]);
    expect(JSON.parse(result.add![0].matrix).定价透明).toEqual(['X']);
    const refused=await sharing.respond('定价透明'+verb+' Instagram',sharing.initial,[sharing.initial[0]]);
    expect(refused.reply).toContain('至少');
    expect(refused).toMatchObject({rejected:true});
  });
it.each(['客人故事不要发 X','客人故事别发 X','客人故事不要发 TikTok','过程揭秘不想发 Instagram',
  '客人故事发 X 吗？','客人故事也发 X 和 TikTok','客人故事不只发 X','定价透明发 Instagram，客人故事别发 X',
])('never adds a destination from a refusal, question or conflicting request: %s',async q=>{
  const result=await sharing.respond(q,sharing.initial,[sharing.initial[0]]);
  expect(result).toMatchObject({rejected:true});
  expect(result.add).toBeUndefined();
});
it.each(['不知道怎么选','我还不知道怎么选','怎么选比较好？','我还没决定','应该选哪个','选拉新吗？','先不选'])(
  'keeps adaptation questions open: %s',async q=>{
    const result=await adapt('TikTok',fields[0],'经验待验证','示例',true).respond(q,[],[]);
    expect(result.add).toBeUndefined();
  });
it.each(['为什么减掉定价透明？','为什么是每周两条？'])('preserves a weekly choice for an explanation: %s',async q=>{
  const result=await schedule.respond(q,schedule.initial,[schedule.initial[0]]);
  expect(result.rejected).toBeFalsy();
  expect(result.add).toBeUndefined();
});
it.each([
  '我还不知道怎么选','我先不加，等看完数据再说','这项先跳过，等看完数据再说','暂时不做决定','晚点再定','先放一放','算了',
  '等我想想','先不改了','下次再说','暂时不选','先跳过吧','我再考虑一下','我先不加','这项先跳过','这项我还没想清楚','先等一下',
])(
  'does not turn indecision into a new free-text proposal or adaptation: %s',async q=>{
  expect((await adapt('TikTok',fields[0],'经验待验证','示例',true).respond(q,[],[])).add).toBeUndefined();
  for(const scene of [revision('示例'),pillar(3),jury(['章节','原','新','短']),angles,next]){
    const reply=await scene.respond(q,scene.initial,[scene.initial[0]]);
    expect(reply.add).toBeUndefined();
    expect(reply.rejected).toBe(true);
  }
});

const chapter=jury(['章节','原','新','短']);
it.each(['不要太短','太短了','别再缩短了','不想折中'])('does not infer a rewrite from criticism: %s',async q=>{
  expect(await chapter.respond(q,chapter.initial,[])).toMatchObject({rejected:true});
});
it.each(['别太轻松','太轻松了','不想换一批'])('does not infer a new angle from criticism: %s',async q=>{
  expect(await angles.respond(q,angles.initial,[])).toMatchObject({rejected:true});
});
it('keeps supported positive commands and topic questions usable',async()=>{
  expect((await revision('示例').respond('不改会怎么样？',[],[])).highlight).toBe('wait');
  for(const [q,id] of [['用更短的话说','short'],['再短一点','short'],['折中一下','both']]){
    expect((await chapter.respond(q,[],[])).add?.[0].id).toBe(id);
  }
  expect((await angles.respond('第一次买蛋糕怎么选',angles.initial,[])).add?.[0].label).toBe('第一次买蛋糕怎么选');
  expect((await pillar(3).respond('蛋糕怎么选',[],[])).add?.[0].label).toBe('蛋糕怎么选');
  expect((await plan.respond('把客人故事也发 X',[],[])).add?.[0].label).toBe('客人故事 → Instagram、X');
  expect((await context.respond('我想自己定一个数',[],[])).reply).not.toContain('重填');
});

const pauses=['让我想想','我想想','等看完数据再定','过几天再定','先放着','先空着','还没定','拿不准','暂停','先看看数据','今天先不定'];
it.each(pauses)('defers without selecting in any suggestion scene: %s',async q=>{
  for(const scene of [revision('示例'),pillar(3),chapter,angles,next]){
    const result=await scene.respond(q,scene.initial,[scene.initial[0]]);
    expect(result.add).toBeUndefined();
    expect(result.rejected).toBe(true);
  }
});
const usage=adapt('TikTok',fields[0],'经验待验证','示例',true);
it.each([...pauses,'你定吧','随便','拉新是什么意思','两个有什么区别','选接单行不行','就用拉新吗','就用','选拉新还是接单','等反馈回来以后处理',
  '选择困难','选不出来','选项有几个','选拉新有什么好处','选拉新会怎样','选接单太早了','我的用途是什么','就用拉新合适不','选接单怎么样','选拉新不合适'])(
  'does not decide an adaptation by default: %s',async q=>{
    expect((await usage.respond(q,[],[])).add).toBeUndefined();
  },
);
it.each([
  ['不选拉新，选接单','接单'],['先拉新，别的以后再说','拉新'],['我想选接单','接单'],['不换，就用接单','接单'],
  ['就用提高复购率','提高复购率'],['定为吸引本地新客','吸引本地新客'],['改成推广生日定制','推广生日定制'],
])('extracts the actual adaptation answer: %s',async(q,label)=>{
  expect((await usage.respond(q,[],[])).add?.[0].label).toBe(label);
});
it('accepts all selectable field values including punctuation',async()=>{
  for(const row of fields) for(const q of row.slice(1)) {
    expect((await adapt('TikTok',row,'来源','理由',true).respond(q,[],[])).add?.[0].label).toBe(q);
  }
});
it.each(['写短一点','改短一点','太长了，短一点'])('shortens on a direct request: %s',async q=>{
  expect((await chapter.respond(q,[],[])).add?.[0].id).toBe('short');
});
it.each(['语气轻松一点','写得轻松一点'])('uses a requested tone: %s',async q=>{
  expect((await angles.respond(q,angles.initial,[])).add?.[0].id).toMatch(/^light:/);
});
it('distinguishes topic wording, asking for advice and retaining the original',async()=>{
  const report=revision('样本');
  for(const q of ['不改了',report.initial[2].label]) {
    expect((await report.respond(q,report.initial,[report.initial[0]])).highlight).toBe('wait');
  }
  for(const scene of [pillar(3),report,chapter,angles,next]){
    const answer=await scene.respond('我该选哪个？',scene.initial,[scene.initial[0]]);
    expect(answer.rejected).toBeFalsy();
    expect(answer.add).toBeUndefined();
    expect(answer.highlight).toBeTruthy();
  }
  expect((await angles.respond('先看切面，再说价格',angles.initial,[])).add?.[0].label).toBe('先看切面，再说价格');
  expect((await next.respond('开头先给成品，再说价格',[],[])).add?.[0].label).toBe('开头先给成品，再说价格');
  expect((await pillar(3).respond('不定期的客人探店',[],[])).add?.[0].label).toBe('不定期的客人探店');
});

it.each(['这个不要','这个不考虑','这次不想加','这个不用了','这个不想改','这项我先不选','这次不要了','过两天再看'])(
  'never turns a contextual refusal into a suggestion: %s',async q=>{
    for(const scene of [revision('示例'),pillar(3),chapter,angles,next]){
      const result=await scene.respond(q,scene.initial,[scene.initial[0]]);
      expect(result.rejected).toBe(true);
      expect(result.add).toBeUndefined();
    }
  },
);
it.each(['选啥好','选啥','选错了','换成其他的','改成待定','这项改为待定','选好了','选一个吧','选择太多了','我的想法很乱','吸引不到人',
  '给我看看数据','帮我想想','频率以后再说','形式先不定','主页这次先跳过','选第四个','改成别的','就用其他的','先别选拉新',
  '就用拉新，算了','选拉新，选接单','选第一个吗','不要选第一个','就用接单，频率以后再说','第一个不行'])(
  'leaves the current field alone on ambiguous or unrelated input: %s',q=>{
    expect(['ask','unclear']).toContain(sampleAnswer(fields[0],q).kind);
  },
);
it.each(['先不定','我还没想好','不确定','还没定','我再想想','用途先不定','这项先跳过，等看完数据再说'])(
  'reopens the current field on deferral: %s',q=>expect(sampleAnswer(fields[0],q).kind).toBe('postpone'),
);
it.each([
  ['就用新客转化','新客转化'],['选第一个','拉新'],['就用第一个','拉新'],['就用你推荐的','拉新'],['选第二个','接单'],['选第三个','沉淀老客'],
  ['就用拉新吧','拉新'],['拉新吧','拉新'],['那就拉新','拉新'],['我要拉新','拉新'],['选接单吧','接单'],['用接单','接单'],
  ['就用接单，别的以后再说','接单'],['就用拉新，别的以后再说','拉新'],['我选拉新','拉新'],['就用沉淀老客','沉淀老客'],
])('resolves a choice to its displayed value: %s',(q,value)=>{
  expect(sampleAnswer(fields[0],q)).toEqual({kind:'choose',value});
});
it('uses the field options and a complete custom answer, never a frequency objection',()=>{
  expect(sampleAnswer(fields[3],'就用置顶报价视频，简介写预约方式')).toEqual({kind:'choose',value:'置顶报价视频，简介写预约方式'});
  expect(sampleAnswer(fields[3],'定为置顶三条过程视频')).toEqual({kind:'choose',value:'置顶三条过程视频'});
  expect(sampleAnswer(fields[3],'选第三个').kind).toBe('unclear');
  expect(sampleAnswer(fields[2],'每周 5 条')).toEqual({kind:'choose',value:'每周 5 条'});
  for(const q of ['每周 4 条太多了','每周 5 条太多了','改成每周 5 条太多了','每周 5 条做不到']){
    expect(sampleAnswer(fields[2],q).kind).toBe('unclear');
  }
});

it.each(['下周再说','等数据出来再说','明天再定','忙完这阵再说','让我好好想想','我要考虑一下'])(
  'holds a postponed proposal without undoing an existing field: %s',async q=>{
    for(const scene of [revision('示例'),pillar(3),chapter,angles,next]){
      const result=await scene.respond(q,scene.initial,[scene.initial[0]]);
      expect(result.rejected).toBe(true);
      expect(result.add).toBeUndefined();
    }
    expect(sampleAnswer(fields[0],q).kind).toBe('unclear');
  },
);
it.each(['老客不多','新客从哪来','复购率太低','本地客人少','预约量少','推广好难','我的想法是先不定'])(
  'does not record observations or deferrals as choices: %s',q=>{
    expect(sampleAnswer(fields[0],q).kind).not.toBe('choose');
  },
);
it.each([
  [0,'就用老客带新客','老客带新客'],[0,'就用新客转化','新客转化'],[0,'改成本地婚礼单','本地婚礼单'],
  [1,'改成图文为主','图文为主'],[1,'就用直播切片','直播切片'],[2,'改成每天一条','每天一条'],
  [2,'每周 2 到 3 条','每周 2 到 3 条'],[3,'改成只放价格表','只放价格表'],
] as const)('preserves a concrete field instruction in %s: %s',(index,q,value)=>{
  expect(sampleAnswer(fields[index],q)).toEqual({kind:'choose',value});
});

it.each(['每周三到两条','每周 5 到 2 条','每周 2 到 3 条太多了'])('leaves invalid or disputed ranges open: %s',q=>{
  expect(sampleAnswer(fields[2],q).kind).toBe('unclear');
});

it('explains the tradeoff for each field separately from unavailable evidence',async()=>{
  for(const row of fields) {
    const scene=adapt('TikTok',row,'来源','理由',true);
    const data=await scene.respond('给我看看数据',[],[]);
    const comparison=await scene.respond('两个有什么区别',[],[]);
    expect(data.reply).toContain('没有可核对的明细');
    expect(comparison.reply).toBeTruthy();
    expect(comparison.reply).not.toBe(data.reply);
    expect(comparison.reply).not.toContain('先试「');
    expect(comparison.add).toBeUndefined();
  }
});
