/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
import { assertWeeks, goalTotal, localDate, reviseWeeks, PLATFORM_METRIC, type HistoryDetail,
  type GrowthPlatform, type coachFacts } from '@repo/api/src/shared/growth';
import type { Values } from '../panel';

type Facts = ReturnType<typeof coachFacts>;
type Post = HistoryDetail['posts'][number] & {simulated?:boolean; deleted?:boolean};
type Detail = Pick<HistoryDetail,'businessId'|'connections'|'stage'> & {posts:Post[]};
export type Basis = {
  businessId:string; platform:GrowthPlatform; facts:Facts; details:Detail[];
  weekly:Partial<Record<GrowthPlatform,number>>;
  future:Partial<Record<GrowthPlatform,number[]>>;
  fewer?:number; blocked:string[];
};
export const num = (n:number) => n.toLocaleString('zh-CN');
const sum = (xs:number[]) => xs.reduce((a,b)=>a+b,0);

// stageDetail already excludes deleted and simulated posts. Only accept authorized, same-business windows.
export function collect({businessId,platform,facts,details}:Basis) {
  const seen=new Map<string,HistoryDetail['posts'][number]>();
  if(!facts.stage || (facts.scope!=='all' && facts.scope!==platform)) return [];
  for(const row of details) {
    if(row.businessId!==businessId || row.stage.startsOn!==facts.stage.startsOn
      && row.stage.endExclusive!==facts.stage.startsOn) continue;
    const connections=new Set(row.connections.filter(c=>c.platform===platform && c.consentRead && c.status==='connected').map(c=>c.id));
    for(const p of row.posts) {
      if(p.simulated || p.deleted || !connections.has(p.connectionId) || p.platform!==platform || p.metric!==PLATFORM_METRIC[platform]) continue;
      const at=Date.parse(p.postedAt);
      if(!Number.isFinite(at) || at>Date.parse(facts.asOf)) continue;
      const day=localDate(p.postedAt,row.stage.timeZone);
      if(day>=row.stage.startsOn && day<row.stage.endExclusive) seen.set(p.id,p);
    }
  }
  return [...seen.values()].sort((a,b)=>Date.parse(a.postedAt)-Date.parse(b.postedAt));
}

function median(values:number[]) {
  const sorted=[...values].sort((a,b)=>a-b);
  const i=Math.floor(sorted.length/2);
  return sorted.length%2 ? sorted[i] : (sorted[i]+sorted[i-1])/2;
}

export function analyze(sequence:(number|null)[], per:number) {
  const known=sequence.filter(v=>v!==null);
  const ordinary:number[]=[];
  let before:number|undefined, hit=-1, count=0;
  for(const [i,v] of known.entries()) {
    const base=median(ordinary.slice(-6));
    if(ordinary.length>=3 && v>=3000 && v>=5*base) {
      before=base;
      hit=i;
      count=ordinary.length;
    } else ordinary.push(v);
  }
  const after=ordinary.slice(count);
  const recent=after.slice(-5);
  const level=recent.length ? median(recent) : null;
  const wait=hit<0 ? 0 : Math.max(0,3-after.length);
  const uncertain=!(per>0) || !Number.isFinite(per) || before===0;
  const kind:'unknown'|'fresh'|'up'|'once'|'normal'|'low'=uncertain ? 'unknown' : wait ? 'fresh' : level===null ? 'unknown' :
    before!==undefined ? (level>=before*1.5 && level>per*1.2 ? 'up':'once') :
    recent.length<5 ? 'unknown' : level>=per*1.5 ? 'up' : level<per*0.6 ? 'low':'normal';
  return {kind,wait,before,level,peak:known[hit],mean:known.length ? sum(known)/known.length : null};
}

export function status(b:Basis) {
  const row=b.facts.goal?.platforms.find(g=>g.platform===b.platform);
  const week=b.facts.stage?.week;
  const weekly=b.weekly[b.platform];
  const per=week && row && weekly ? sum(row.weeks.slice(week-1))/((5-week)*weekly) : 0;
  const posts=collect(b);
  const incomplete=b.facts.unknown.some(u=>u.platform===b.platform && ['never_read','not_connected'].includes(u.code));
  const trend=analyze(posts.map(p=>p.reach),incomplete ? 0 : per);
  return {row,week,per,posts,...trend};
}

export function allocate(b:Basis,total:number,scope:GrowthPlatform|'all') {
  const week=b.facts.stage?.week;
  const rows=b.facts.goal?.platforms.filter(g=>scope==='all'||g.platform===scope);
  if(!week || !rows?.length || new Set(rows.map(r=>r.metric)).size!==1 ||
    !Number.isSafeInteger(total) || total>1e9) return null;
  const past=rows.map(g=>sum(g.weeks.slice(0,week-1)));
  const open=rows.map((g,i)=>g.target-past[i]);
  const weight=sum(open);
  if(!weight || total<=sum(past)+100) return null;
  let cumulative=0, assigned=0;
  return rows.map((g,i)=>{
    cumulative+=open[i];
    const end=Math.round((total-sum(past))*cumulative/weight/10)*10;
    assertWeeks(g.weeks);
    const weeks=reviseWeeks(g.weeks,past[i]+end-assigned,week);
    assigned=end;
    return {...g,total:goalTotal(weeks),weeks};
  });
}

export function proposal(b:Basis,id:string,title:string,n:number,scope:GrowthPlatform|'all',reason:string):Values|null {
  const rows=allocate(b,n,scope);
  if(!rows) return null;
  const total=sum(rows.map(g=>g.total));
  const detail=rows.map(g=>{
    const week=b.facts.stage!.week!;
    const slots=b.fewer ?? ((b.weekly[g.platform] ?? 0)*(5-week));
    const per=slots ? sum(g.weeks.slice(week-1))/slots : null;
    const trend=status({...b,platform:g.platform});
    const usual=trend.kind==='unknown' ? null : trend.level;
    const ratio=per!==null && usual ? per/usual : null;
    const past=sum(g.weeks.slice(0,week-1));
    const factor=b.fewer!==undefined || g.target===past ? 1 : (g.total-past)/(g.target-past);
    const future=['1','2','3','4–6','7–12'].slice(b.facts.stage!.number).map((range,i)=>{
      const name='第 '+range+' 个月';
      const original=b.future[g.platform]?.[i];
      if(original===undefined) return name+'未知';
      const estimate=original*factor;
      const round=estimate<1000?20:estimate<20000?100:1000;
      const revised=Math.round(estimate/round)*round;
      return name+'约 '+num(revised)+(revised===original?'（不变）':'（原来 '+num(original)+'）');
    });
    const missing=g.value===null || g.state==='unknown'
      || trend.posts.some(p=>p.reach===null && p.postedAt.slice(0,10)>=b.facts.stage!.startsOn) ? null : Math.max(0,g.total-g.value);
    const gap=missing===null || !slots?'实际差额未知':'还差 '+num(missing)+'，平均每条需 '+num(Math.ceil(missing/slots));
    return [g.platform+' '+num(g.target)+' → '+num(g.total),
      gap,'计划每条 '+(per===null?'未知':num(Math.round(per)))+(ratio===null?'':'，日常的 '+ratio.toFixed(2)+' 倍'),
      future.join('\n')].join('\n');
  }).join('\n');
  return {id,label:title+' · '+num(total),total:String(total),detail,reason};
}

export function goalChoices(b:Basis) {
  const {kind,wait,row,per,level,week,mean}=status(b);
  if(!row || !week) return [];
  const past=sum(row.weeks.slice(0,week-1));
  const options:Values[]=[];
  function add(id:string,label:string,r:number,reason:string) {
    const n=past+Math.round((row!.target-past)*r/10)*10;
    const choice=proposal(b,id,label,n,b.platform,reason);
    if(choice) options.push(choice);
  }
  const keep=(label='维持原数',reason='只观察，不改变后续目标')=>add('keep',label,1,reason);
  const high=()=>add('push','冲高两成',1.2,'剩余每条压力增加两成');
  if(b.fewer!==undefined && per) {
    add('few','按条数调低',b.fewer*per/(row.target-past),'每条要求不变，下月不变');
    keep('条数减少，目标不变','余下每条的要求提高');
  } else if(kind==='fresh') {
    keep('先不变，再看 '+wait+' 条');
    high();
  } else if(kind==='once') {
    const slots=b.facts.plan.slots.filter(s=>s.state==='open' && !s.workItemId && s.unpublished.includes(b.platform)
      && s.plannedOn>=b.facts.today && !b.blocked.includes(s.plannedOn)).slice(0,2);
    keep('目标不变，可再试 '+slots.length+' 条','沿用方向和开头 · '+(slots.map(s=>s.plannedOn).join('、')||'没有空位'));
    high();
    add('hit','把爆款也算进去（不建议）',Math.max(1.2,mean!/per),'异常值会抬高预期');
  } else if(kind==='up') {
    add('full','按新水平调高',level!/per,'不计爆款，压力更大');
    add('half','只调一半',(1+level!/per)/2,'留出波动空间');
    keep();
  } else if(kind==='low') {
    add('lower','日常水平上浮一成',level!*1.1/per,'降低压力，先改开头');
    keep('先改开头，目标不变');
  } else {
    keep();
    high();
    add('ease','放低两成',0.8,'先稳住频率');
  }
  return options;
}

export function combinedChoices(b:Basis) {
  const week=b.facts.stage?.week;
  const rows=b.facts.goal?.platforms;
  if(!week || !rows?.length) return [];
  const past=sum(rows.map(row=>sum(row.weeks.slice(0,week-1))));
  const rest=sum(rows.map(row=>row.target))-past;
  return [1,1.2,0.8].flatMap((factor,i)=>{
    const choice=proposal(b,'combined'+i,['维持原数','冲高两成','放低两成'][i],
      past+Math.round(rest*factor),'all','各平台按剩余目标比例分配');
    return choice?[choice]:[];
  });
}
