/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
import type { Values } from '../panel';
import type { Basis } from './goals';
import { isPlatformId, PLATFORMS } from '../../workspace-v3/platforms';
import { combinedChoices, goalChoices, num, proposal, status } from './goals';
import { replanOptions, customPlan } from './schedule';
import type { PlanCalendar } from '@repo/api/src/shared/growth';

export type Reply = {reply:string; rejected?:boolean; add?:Values[]; split?:boolean; highlight?:string; replace?:Values[]};
export type Scene = {
  title:string; intro:string; context:string; quick:string[]; initial:Values[]; multi?:boolean; placeholder?:string;
  respond:(q:string, options:Values[], picked:Values[])=>Promise<Reply>;
};
export const option=(id:string,label:string,reason:string,detail=''):Values=>({id,label,reason,detail});
export const reject=(reply:string)=>({reply,rejected:true});
export const askingWhy=(q:string)=>/^为什么[^，,。；;！？!?]*[。？！?!]*$/.test(q.trim());
// These are fixture replies only. A topic such as “蛋糕怎么选” is not a request for help.
export const advice=(q:string)=>/^(?:我)?(?:应该|该|要|到底)?(?:怎么选|选哪个|如何选|选什么|选啥|哪个好|帮我想想|给我看看数据)/.test(q.trim());
export const pending=()=>reject('先不选。想好后可以再说，或直接点选方案。');
function requestPart(part:string) {
  return part.replace(/^(?:我们?|让我)?(?:这个|这项|这一步|这次|这里|今天)?(?:我)?(?:先|暂时|暂(?!停)|还是)?/,'');
}
export function postponed(q:string) {
  return q.replace(/\s/g,'').split(/[，,。；;！？!?]/).some(part=>{
    const intent=requestPart(part);
    return /^(?:等看完数据|看完数据|等我|以后|过[几两一二三四五六七八九十\d]+天|晚点|回头|下次|稍后)?再(?:说|看|定|决定|考虑)(?:了|吧)?$/.test(intent) ||
      /^(?:还|再|等我)?(?:想想|想一想|考虑一下|放着|空着|没定|没想好|不确定|拿不准|看看数据)(?:了|吧)?$/.test(intent) ||
      /^(?:暂停|取消|缓|不定|不想定|不选|不做决定|不决定|不加|不改|不换|不填)(?:了|吧)?$/.test(intent) ||
      /^(?:跳过|稍后|等一等|等等|等一下|停一下|算了|放一放|缓一缓|缓缓|搁置|晚点再|以后再|下次再|回头再)/.test(intent);
  });
}
export function undecided(q:string) {
  const text=q.replace(/\s/g,'');
  // A tentative reply should not add a card. Clearing an existing field needs a stronger signal.
  const parts=text.split(/[，,。；;！？!?]/);
  if(parts.some(p=>/(?:再说|再定|再决定|再考虑|想想|想一想|考虑一下|先不定)(?:了|吧)?$/.test(p))) return true;
  if(postponed(q) || advice(q) || /不知道|不确定|没想好|没想清楚|没考虑好|没决定|没选好|只是举例|还在考虑|随便|你定吧/.test(text)) return true;
  return parts.some(part=>{
    const intent=requestPart(part);
    return /^(?:不要|不想|不用|别|不)(?:再|更)?(?:做决定|确定|决定|定(?!期)|改|换|折中|短|轻松|加|试|选|填|继续|回答)/.test(intent) ||
      /^(?:不要|不用|不了|不急|不着急|不考虑|不做|不发|不弄|不需要)(?:了|吧)?$/.test(intent);
  });
}
export const describe=(id:string,reply:string)=>({highlight:id,reply});
export const add=(item:Values,reply='已另列一版。原方案还在，选好后再确认。')=>({add:[item],reply});
export const own=(q:string)=>q.replace(/^(我想|改成|还是|换成)/,'').trim();
export function replan(base:PlanCalendar):Scene {
  const {late,initial}=replanOptions(base);
  return {title:'按剩下的时间重排',context:late?'耽误了 '+late+' 条':'接下来一周能做几条？',
    intro:'先保留没试过的方向和开头。调整日期不会调整目标，也不会发布。',initial,
    quick:['我只有周末有空','一周最多 2 条','为什么推荐第一个？'],
    async respond(q,options,picked){
      const first=options[0]??initial[0];
      const text=q.replace(/\s/g,'').replace(/[。！!？?]+$/,'');
      if(askingWhy(q)) return describe(first.id,first.disabled || first.reason);
      if(postponed(q)) return pending();
      const named=options.find(v=>!v.limit && v.label===text);
      if(named) return add(named,named.disabled || named.reason);

      // Only accept a complete frequency or weekend constraint, never a number inside a different request.
      const prior=picked[0]??first;
      const parts=text.split(/[，,]/);
      const request=parts.length===2 && parts[1].includes('周末') ? parts[1]+'，'+parts[0] : text;
      const days=request.match(/^(?:我)?(?:(?:只有|只能|只排|只在|只)?周末(?:有空|可以|方便)?|不限周末|取消周末(?:限制)?)/)?.[0];
      const rest=days ? request.slice(days.length).replace(/^[，,]/,'') : request;
      const cap=rest.match(/^(?:我)?(?:每周|一周|每星期|改回|改成|换成)?(?:最多|只能|只)?(?:排|发|做|拍)?([1-5一二两三四五])(?:条|次)$/);
      if(!cap && (!days || rest)) return reject('没能按这个条件重排。可以说「一周最多两条」或「只排周末」。');
      const counts:Record<string,number>={一:1,两:2,二:2,三:3,四:4,五:5};
      const limit=cap ? counts[cap[1]]??Number(cap[1]) : Number(prior.limit||2);
      const weekend=days ? !/不限|取消/.test(days) : prior.weekend==='true';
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
      if(askingWhy(q)) return combined?{reply:'各平台按剩余目标的比例分配，已经结束的周不变。'}:describe(goalChoices(b)[0]?.id,reason+(b.fewer?'少发会增加剩余每条的压力。':intro));
      if(/^做不到怎么办[？?]?$/.test(q)) return {reply:'没有惩罚。少发先看时间安排，每条都低再试开头。'};
      if(postponed(q)) return pending();
      if(q==='我想自己定一个数') return reject('想把这个月的目标定为多少？比如「这个月定 25,000」。');
      if(/条|每周|百分|%/.test(q)) return reject('这里调整整月目标，提醒频率请单独商量。');
      // Parse a single, complete goal. An example or objection can also contain a valid number.
      const amount=q.trim().match(/^([^\d]*?)(\d{1,3}(?:,\d{3})+|\d+)(\.\d+)?\s*([万千kw])?[。！!]?$/i);
      const retry=()=>reject('请重填一个明确的目标数字，比如「这个月定 25,000」。');
      if(!amount) return retry();
      const prefix=amount[1].replace(/\s/g,'').toLowerCase();
      const action=prefix.match(/^(?:我想|我|请)?(?:这个月|本月)?([a-z]+|一共|总共|全部平台|全部|合计|总数)?(?:的?目标)?(?:定为|定到|定|改成|改为|调到|设为|是)?$/);
      if(!action) return retry();
      const target=action[1];
      const all=target ? !/^[a-z]+$/.test(target) : combined;
      const scope=all ? 'all' : target || b.platform;
      if(scope!=='all' && (!isPlatformId(scope) || !b.facts.goal?.platforms.some(g=>g.platform===scope)))
        return reject('请指定有目标的平台和有效正整数。');
      const unit=amount[4]??'';
      const n=Number(amount[2].replaceAll(',','')+(amount[3]??''))*(/万|w/i.test(unit)?10000:/千|k/i.test(unit)?1000:1);
      if(all && new Set(b.facts.goal?.platforms.map(g=>g.metric)).size>1) return reject('展示和播放不能相加，请分平台指定。');
      const item=proposal(b,scope+n,'自定目标',n,scope,'已结束周不动，未来仅作估计');
      return item?add(item,all?'按剩余目标占比分配，左边列出取整结果。':'只调整指定平台，其他平台不变。'):reject('请重填。需高于已结束周合计加 100，缺少分配依据时请分平台指定。');
    }};
}
