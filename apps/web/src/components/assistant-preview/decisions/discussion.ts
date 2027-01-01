/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
import type { Values } from '../panel';
import type { Basis } from './goals';
import { PLATFORM_IDS, PLATFORMS } from '../../workspace-v3/platforms';
import { combinedChoices, goalChoices, num, proposal, status } from './goals';
import { replanOptions, customPlan } from './schedule';
import type { PlanCalendar } from '@repo/api/src/shared/growth';

export type Reply = {reply:string; add?:Values[]; split?:boolean; highlight?:string; replace?:Values[]};
export type Scene = {
  title:string; intro:string; context:string; quick:string[]; initial:Values[]; multi?:boolean; placeholder?:string;
  respond:(q:string, options:Values[], picked:Values[])=>Promise<Reply>;
};
export const option=(id:string,label:string,reason:string,detail=''):Values=>({id,label,reason,detail});
export const describe=(id:string,reply:string)=>({highlight:id,reply});
export const add=(item:Values,reply='已另列一版。原方案还在，选好后再确认。')=>({add:[item],reply});
export const own=(q:string)=>q.replace(/^(我想|改成|还是|换成)/,'').trim();
export function replan(base:PlanCalendar):Scene {
  const {late,initial}=replanOptions(base);
  return {title:'按剩下的时间重排',context:late?'耽误了 '+late+' 条':'接下来一周能做几条？',
    intro:'先保留没试过的方向和开头。调整日期不会调整目标，也不会发布。',initial,
    quick:['我只有周末有空','一周最多 2 条','为什么推荐第一个？'],
    async respond(q,options,picked){
      if(q.includes('为什么')) return describe(initial[0].id,initial[0].reason);
      const n=q.match(/(?:^|[^0-9])([1-5一二两三四五])\s*条/)?.[1];
      const counts:Record<string,number>={一:1,两:2,二:2,三:3,四:4,五:5};
      const prior=picked[0]??options[0];
      const limit=n ? counts[n]??Number(n) : Number(prior.limit||2);
      const weekend=/不限周末|取消周末/.test(q)?false:q.includes('周末')||prior.weekend==='true';
      if(!n && !q.includes('周末')) return {reply:'可以说只排周末，或者每周最多几条。'};
      const next=customPlan(base,weekend,limit);
      return add(next,next.disabled || next.reason);
    }};
}

export function goal(b:Basis,combined=false):Scene {
  const t=status(b);
  const level=t.level===null?'未知':num(t.level);
  const reason=(t.before===undefined?'':'爆前中位数 '+num(t.before)+'，高点 '+num(t.peak)+'。')+
    '近期普通帖中位数 '+level+'，原计划每条 '+(t.per?num(t.per):'未知')+'。';
  const intro={unknown:'证据不足，先不判断趋势。',fresh:'还要看 '+t.wait+' 条普通帖。',once:'偶发高点，先不变。',
    up:'持续上涨，按普通帖估计。',normal:'接近日常水平。',low:'持续低于计划，先试新开头。'}[t.kind];
  const name=PLATFORMS[b.platform].name;
  const actual=t.row?.value;
  const missing=t.posts.filter(p=>p.reach===null).length;
  const warning=missing?'（有 '+missing+' 条未读到，合计不完整）':'';
  return {title:'和教练商量目标',context:combined?'全部平台一起调':name+' · 已读 '+(actual==null?'未知':num(actual))+warning+' / '+(t.row?num(t.row.target):'未知')+'\n'+reason,
    intro:combined?'一起调，也可以单独说一个平台的目标。':b.fewer?'条数少了，要单独调整目标吗？下月不变。':intro,
    quick:['为什么这么建议？','我想自己定一个数','做不到怎么办？'],initial:combined?combinedChoices(b):goalChoices(b),placeholder:'比如，这个月定 2 万',
    async respond(q){
      if(q.includes('为什么')) return combined?{reply:'各平台按剩余目标的比例分配，已经结束的周不变。'}:describe(goalChoices(b)[0]?.id,reason+(b.fewer?'少发会增加剩余每条的压力。':intro));
      if(q.includes('做不到')) return {reply:'没有惩罚。少发先看时间安排，每条都低再试开头。'};
      if(/条|每周|百分|%/.test(q)) return {reply:'这里调整整月目标，提醒频率请单独商量。'};
      const m=q.replaceAll(',','').match(/(\d+(?:\.\d+)?)\s*(万|千|k|w)?/i);
      if(!m) return {reply:'想给哪个平台定多少？也可以说一共多少。'};
      const n=Number(m[1])*(/万|w/i.test(m[2])?10000:/千|k/i.test(m[2])?1000:1);
      const named=PLATFORM_IDS.filter(k=>k==='x'?/(^|[^a-z])x([^a-z]|$)/i.test(q):q.toLowerCase().includes(k));
      const all=/一共|总共|全部|合计|总数/.test(q) || (combined && !named.length);
      if(named.some(k=>!b.facts.goal?.platforms.some(g=>g.platform===k)) || /负|-\d/.test(q))
        return {reply:'请指定有目标的平台和有效正整数。'};
      if(named.length>1) return {reply:'想分别定还是一共？请再说清楚。'};
      const scope=all?'all':named[0]??b.platform;
      if(all && new Set(b.facts.goal?.platforms.map(g=>g.metric)).size>1) return {reply:'展示和播放不能相加，请分平台指定。'};
      const item=proposal(b,scope+n,'自定目标',n,scope,'已结束周不动，未来仅作估计');
      return item?add(item,all?'按剩余目标占比分配，左边列出取整结果。':'只调整指定平台，其他平台不变。'):{reply:'请重填。需高于已结束周合计加 100，缺少分配依据时请分平台指定。'};
    }};
}
