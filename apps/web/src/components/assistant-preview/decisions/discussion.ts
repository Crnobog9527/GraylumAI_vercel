/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
import type { Values } from '../panel';
import type { Basis } from './goals';
import { goalChoices, num, proposal, status } from './goals';
import { schedule } from './schedule';

export type Reply = {reply:string; add?:Values[]; highlight?:string; replace?:Values[]};
export type Scene = {
  title:string; intro:string; context:string; quick:string[]; initial:Values[]; multi?:boolean; placeholder?:string;
  respond:(q:string, options:Values[], picked:Values[])=>Reply;
};
export const option=(id:string,label:string,reason:string,detail=''):Values=>({id,label,reason,detail});
const describe=(id:string,reply:string)=>({highlight:id,reply});
const add=(item:Values,reply='已另列一版。原方案还在，选好后再确认。')=>({add:[item],reply});
const custom=(text:string,reason:string)=>add(option('user:'+text,text,reason));
const own=(q:string)=>q.replace(/^(我想|改成|还是|换成)/,'').trim();
export type Matrix=Record<string,string[]>;
const grid=(m:Matrix)=>Object.entries(m).map(([k,v])=>k+' → '+v.join('、')).join('\n');

export function division(matrix:Matrix, platforms:string[]):Scene {
  const minimal={...matrix,客人故事:['Instagram']};
  const focused={...minimal,过程揭秘:['TikTok'],定价透明:['Instagram']};
  return {
    title:'改平台分工',context:'现在的分工\n'+grid(matrix),
    intro:'只调整以后出题和新作品默认勾选的平台，现有稿件与排期不变。',
    initial:[option('focus','各有侧重','覆盖面会缩小',grid(focused)),
      option('soft','只改客人故事','其余方向照旧',grid(minimal)),option('keep','沿用原分工','继续积累样本',grid(matrix))],
    quick:['为什么这么分？','少改一点行不行？'],placeholder:'比如，客人故事也发 X',
    respond(q,options,picked){
      if(q.includes('为什么')) return describe('focus','过程揭秘适合短视频，故事在 TikTok 的样本偏少。先集中在 Instagram，再看表现。');
      if(q.includes('少改')) return describe('soft','只改客人故事，原来的其他格子都保留。');
      const direction=Object.keys(matrix).find(k=>q.includes(k));
      const platform=platforms.find(p=>q.toLowerCase().includes(p.toLowerCase()));
      if(!direction || !platform) return {reply:'要改哪个方向，发到哪个平台？请一起说。'};
      const previous=options.find(o=>o.matrix);
      const base:Matrix=previous ? JSON.parse(previous.matrix) : matrix;
      const next=/不发|取消|撤下|移除/.test(q) ? base[direction].filter(p=>p!==platform) :
        /只发/.test(q)?[platform]:[...new Set([...base[direction],platform])];
      if(!next.length) return {reply:'这个方向至少要保留一个平台。'};
      const result={...base,[direction]:next};
      return add({...option('edit:'+grid(result),direction+' → '+next.join('、'),'只影响以后默认值',grid(result)),
        matrix:JSON.stringify(result)},picked.length?'已保留原选择，新分工请另选。':'只调整了这一行。');
    },
  };
}

export function revision(stats:string):Scene {
  return {title:'修订定位报告',context:'第 2 版 · TikTok\n过程揭秘和客人故事交替发布。',
    intro:'想改的是这一句。会影响后续选题和默认平台，不改旧稿。你也可以自己写一版。',
    quick:['为什么要改？','能不能温和一点？','不改会怎么样？'],
    initial:[option('focus','TikTok 先只发过程揭秘','方向更集中，但暂时看不到客人反馈'),
      option('soft','过程为主，每月留一条客人故事','保留尝试，判断会慢一些'),
      option('wait','暂不改，再看两条客人故事','沿用原版，不产生新版本')],
    respond(q){
      if(q.includes('为什么')) return describe('focus',stats+'。样本有限，先集中试一个方向。');
      if(q.includes('温和')) return describe('soft','可以每月留一条客人故事，观察时间会更长。');
      if(q.includes('不改')) return describe('wait','仍会推荐两个方向。再看两条后判断，暂不动定位。');
      return custom(own(q),'只替换 TikTok 这一句，后续推荐会跟着变');
    }};
}

export function pillar(weekly:number):Scene {
  return {title:'加一个内容方向',context:'原有方向 · 过程揭秘、定价透明、客人故事',
    intro:'原来的方向都保留。一次挑一个新方向，看看能不能持续做下去。',
    quick:['为什么推荐第一个？','换几个','加多了会不会散？'],
    initial:[option('faq','新手答疑','从反复出现的问题起步'),option('holiday','节日限定','接近下单场景，但过季会断更'),
      option('tools','工具和原料','便于搜索，也容易吸引同行')],
    respond(q){
      if(q.includes('为什么')) return describe('faq','新手问题全年都有，节日限定得等节点，工具更容易吸引同行。');
      if(q.includes('换几个')) return {add:[option('repair','翻车补救','多留一段失败过程'),option('gift','送礼指南','需要多拍几种包装')],
        reply:'另列两种，前面的方向还在。'};
      if(q.includes('散')) return {reply:'每周 '+weekly+' 条，分给四个方向，每个方向平均一周都不到一条，比较会变慢。'};
      return custom(own(q),/蛋糕|烘焙|奶油|甜品|工具|客人|模具/.test(q)?'需要留出新的拍摄时间':'可能偏离烘焙定位，可以再改或坚持这个方向');
    }};
}

export function jury([title,original,revised,short]:string[]):Scene {
  return {title:'这一章怎么改',context:title+' · 第 1 版与评审修订版',
    intro:'只讨论这一章。其他章节的选择不变，定稿另行确认。',
    quick:['两版差在哪？','折中一下','用更短的话说'],
    initial:[option('rev',revised,'评审修订 · 更明确，也更窄'),option('keep',original,'保留原文 · 余地更大')],
    respond(q){
      if(q.includes('差在哪')) return describe('rev','原文「'+original+'」改成「'+revised+'」，把范围和做法说得更清楚。');
      if(q.includes('折中')) return add(option('both','先用「'+original+'」，再试「'+revised+'」','要分两次验证'));
      if(q.includes('短')) return add(option('short',short,'一句话，省去细节'));
      return custom(own(q),'只用于「'+title+'」的预览');
    }};
}

export function fork(work:string,done:string[]):Scene {
  const angles=['别急着嫌贵，先看切面','同一笔钱，少一层奶油会怎样','一张定制蛋糕的明细单','新手也能看懂的用料账'];
  const more=['客人当面砍价，怎么算','两个价位切开比一比','少花钱也能体面送礼','一分钟看懂人工费'];
  function batch(items:string[]) {
    return items.map(t=>({...option(t,t,'只换讲法，保留逐项报价',work),disabled:done.includes(t)?'已经做过':''}));
  }
  return {title:'换个角度，再做几条',context:'来自《'+work+'》 · 保留逐项报价',
    intro:'可以多选。只换一处才知道是什么起了作用。已做过的角度不能再选。',multi:true,
    quick:['换一批角度','说得轻松一点','哪个更值得先做？'],initial:batch(angles),
    respond(q,options,picked){
      const first=options.find(o=>!o.disabled);
      if(q.includes('换一批')) return first?.id===more[0]?{reply:'已列出第二批，可以自己再提一个。'}:
        {reply:'换了四个角度，勾选的留着。',replace:[...batch(more),...picked.filter(p=>!more.includes(p.id))]};
      if(!first) return {reply:'这一批都做过了，请换一批。'};
      if(q.includes('轻松')) return add(option('light:'+(picked.at(-1)??first).id,'说真的，'+(picked.at(-1)??first).label,'只改语气',work));
      if(q.includes('值得')) return describe(first.id,'先做「'+first.label+'」。只换一个开头，便于和原作比较。');
      return add(option('own:'+q,own(q),'沿用原作，另试一个角度',work));
    }};
}

export function experiment(work:string,evidence:string|null):Scene {
  const disabled=evidence?'':'没有可验证的目标作品';
  return {title:'下一条验证什么',context:work+' · '+(evidence??disabled),
    intro:'未看过成片。模拟数字不能证明有效，每次只验证一处。',
    quick:['为什么先验证它？','一次能验证两件吗？'],
    initial:[{...option('open','第一句先说结果','只换开头，看留存'),disabled},
      {...option('frame','前十秒加快切换画面','需要补拍镜头'),disabled}],
    respond(q){
      if(q.includes('为什么')) return evidence?describe('open',evidence+'。先换第一句，改动最少。'):{reply:disabled};
      if(q.includes('两件') || /同时|又要|还要/.test(q)) return {reply:'两处一起改，没法分清原因。分两条试，先选一处。'};
      return evidence?custom(own(q),'用户猜想 · 还没有证据，只试这一处'):{reply:disabled};
    }};
}

export function replan(b:Basis):Scene {
  function plan(weekend:boolean,limit:number):Values {
    const {dates,dropped,kept}=schedule(b,weekend,limit);
    const label=(weekend?'只排周末':'按剩余时间')+' · 每周最多 '+limit+' 条';
    const reason='能排 '+dates.length+' 条'+(dropped.length?'，舍弃 '+dropped.join('、'):'，保留全部可调项');
    return {...option(label,label,reason,dates.map((d,i)=>d+' '+kept[i]).join(' · ')),limit:String(limit),
      weekend:String(weekend),disabled:dates.length?'':'没有空位'};
  }
  return {title:'按剩下的时间重排',context:'本阶段至 '+b.facts.stage?.endsOn+' · 只看可调整的提醒日期',
    intro:'先保留没试过的方向和开头。调整日期不会调整目标，也不会发布。',initial:[plan(false,2),plan(false,3),plan(false,1)],
    quick:['我只有周末有空','一周最多 2 条','为什么推荐第一个？'],
    respond(q,options){
      if(q.includes('为什么')) return describe(options[0].id,'优先保留没试过的方向和开头，时间不够先减重复方向。');
      if(/(?:^|[^0-9])(?:[5-9]|[0-9]{2,})\s*条/.test(q)) return {reply:'当前演示支持每周一到四条。'};
      const n=q.match(/([1234一二两三四])\s*条/)?.[1];
      const counts:Record<string,number>={一:1,两:2,二:2,三:3,四:4};
      const limit=n ? counts[n]??Number(n) : Number(options[0].limit);
      const weekend=/不限周末|取消周末/.test(q)?false:q.includes('周末')||options[0].weekend==='true';
      if(!n && !q.includes('周末')) return {reply:'可以说只排周末，或者每周最多几条。'};
      const next=plan(weekend,limit);
      const previous=options.filter(o=>o.id!==next.id).map(o=>{
        const fits=(!weekend || o.weekend==='true') && Number(o.limit)<=limit;
        return {...o,disabled:!o.detail?'没有空位':fits?'':'原排法，条件已变'};
      });
      return {replace:[next,...previous],reply:next.reason};
    }};
}

export function goal(b:Basis):Scene {
  const t=status(b);
  const level=t.level===null?'未知':num(t.level);
  const reason=(t.before===undefined?'':'爆前中位数 '+num(t.before)+'，高点 '+num(t.peak)+'。')+
    '近期普通帖中位数 '+level+'，原计划每条 '+(t.per?num(t.per):'未知')+'。';
  const intro={unknown:'证据不足，先不判断趋势。',fresh:'还要看 '+t.wait+' 条普通帖。',once:'偶发高点，先不变。',
    up:'持续上涨，按普通帖估计。',normal:'接近日常水平。',low:'持续低于计划，先试新开头。'}[t.kind];
  const name={tiktok:'TikTok',instagram:'Instagram',youtube:'YouTube',x:'X'}[b.platform];
  const actual=t.row?.value;
  const missing=t.posts.filter(p=>p.reach===null).length;
  const warning=missing?'（有 '+missing+' 条未读到，合计不完整）':'';
  return {title:'和教练商量目标',context:name+' · 已读 '+(actual==null?'未知':num(actual))+warning+' / '+(t.row?num(t.row.target):'未知')+'\n'+reason,
    intro:b.fewer?'条数少了，要单独调整目标吗？下月不变。':intro,
    quick:['为什么这么建议？','我想自己定一个数','做不到怎么办？'],initial:goalChoices(b),placeholder:'比如，TikTok 定 2 万，或一共 2 万',
    respond(q){
      if(q.includes('为什么')) return describe(goalChoices(b)[0]?.id,reason+(b.fewer?'少发会增加剩余每条的压力。':intro));
      if(q.includes('做不到')) return {reply:'没有惩罚。少发先看时间安排，每条都低再试开头。'};
      if(/条|每周|百分|%/.test(q)) return {reply:'这里调整整月目标，提醒频率请单独商量。'};
      const m=q.replaceAll(',','').match(/(\d+(?:\.\d+)?)\s*(万|千|k|w)?/i);
      if(!m) return {reply:'想给哪个平台定多少？也可以说一共多少。'};
      const n=Number(m[1])*(/万|w/i.test(m[2])?10000:/千|k/i.test(m[2])?1000:1);
      if(/YouTube|\bX\b|负|-\d/i.test(q)) return {reply:'请指定有目标的平台和有效正整数。'};
      const all=/一共|总共|全部|合计|总数/.test(q);
      if(!all && /instagram/i.test(q) && /tiktok/i.test(q)) return {reply:'想分别定还是一共？请再说清楚。'};
      const scope=all?'all':/instagram/i.test(q)?'instagram':/tiktok/i.test(q)?'tiktok':b.platform;
      const item=proposal(b,scope+n,'自定目标',n,scope,'已结束周不动，未来仅作估计');
      return item?add(item,all?'按剩余目标占比分配，左边列出取整结果。':'只调整指定平台，其他平台不变。'):{reply:'请重填。需高于已结束周合计加 100，缺少分配依据时请分平台指定。'};
    }};
}
