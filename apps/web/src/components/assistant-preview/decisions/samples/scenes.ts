/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
import { option, add, describe, reject, askingWhy, advice, pending, postponed, undecided, own, type Scene } from '../discussion';
const custom=(text:string,reason:string)=>add(option('user:'+text,text,reason));
export type Matrix=Record<string,string[]>;
const grid=(m:Matrix)=>Object.entries(m).map(([k,v])=>k+' → '+v.join('、')).join('\n');

export function division(matrix:Matrix, platforms:string[]):Scene {
  const minimal={...matrix,客人故事:['Instagram']};
  const focused={...minimal,过程揭秘:['TikTok'],定价透明:['Instagram']};
  return {
    title:'改平台分工',context:'现在的分工\n'+grid(matrix),
    intro:'只调整以后出题和新作品默认勾选的平台，现有稿件与排期不变。',
    initial:[{...option('focus','各有侧重','覆盖面会缩小',grid(focused)),matrix:JSON.stringify(focused)},
      {...option('soft','只改客人故事','其余方向照旧',grid(minimal)),matrix:JSON.stringify(minimal)}],
    quick:['为什么这么分？','少改一点行不行？'],placeholder:'比如，客人故事也发 X',
    async respond(q,options,picked){
      if(askingWhy(q)) return describe('focus','过程揭秘适合短视频，故事在 TikTok 的样本偏少。先集中在 Instagram，再看表现。');
      if(/^少改一点行不行[？?]?$/.test(q)) return describe('soft','只改客人故事，原来的其他格子都保留。');
      const text=q.replace(/\s/g,'').replace(/^把/,'').replace(/[。！!]+$/,'');
      if(postponed(q)) return pending();
      const direction=Object.keys(matrix).find(k=>text.startsWith(k));
      const command=direction && text.slice(direction.length).match(/^([^a-z]+)([a-z]+)$/i);
      const platform=command && platforms.find(p=>p.toLowerCase()===command[2].toLowerCase());
      const clarify=()=>reject('请说清一个方向和一个平台，比如「客人故事也发 X」或「客人故事不发 X」。');
      if(!direction || !command || !platform) return clarify();
      const verb=command[1];
      const remove=/^(?:(?:不要|别|不想|不|停止|暂停|停)(?:再)?发(?:到|去)?|取消|撤下|撤掉|撤|移除|去掉)$/.test(verb);
      const only=/^只发到?$/.test(verb);
      if(!remove && !only && !/^(?:也|还|再)?发到?$/.test(verb)) return clarify();
      const previous=picked[0] ?? options.find(o=>o.id.startsWith('edit:'));
      const base:Matrix=previous ? JSON.parse(previous.matrix) : matrix;
      const current=base[direction];
      if(remove && !current.includes(platform)) return reject(direction+'已经不发 '+platform+'，没有修改。');
      const next=remove ? current.filter(p=>p!==platform) : only ? [platform] : [...new Set([...current,platform])];
      if(!next.length) return reject('这个方向至少要保留一个平台。');
      const result={...base,[direction]:next};
      return add({...option('edit:'+grid(result),direction+' → '+next.join('、'),'只影响以后默认值',grid(result)),
        matrix:JSON.stringify(result)},'只调整了这一行。');
    },
  };
}

export function revision(stats:string):Scene {
  const wait=option('wait','暂不改，再看两条客人故事','沿用原版，不产生新版本');
  return {title:'修订定位报告',context:'第 2 版 · TikTok\n过程揭秘和客人故事交替发布。',
    intro:'想改的是这一句。会影响后续选题和默认平台，不改旧稿。你也可以自己写一版。',
    quick:['为什么要改？','能不能温和一点？','不改会怎么样？'],
    initial:[option('focus','TikTok 先只发过程揭秘','方向更集中，但暂时看不到客人反馈'),
      option('soft','过程为主，每月留一条客人故事','保留尝试，判断会慢一些'),
      wait],
    async respond(q){
      if(q===wait.label || /^不改了[。！!]*$/.test(q)) return {...add(wait,'保留原版，再看两条客人故事。'),highlight:wait.id};
      if(/^不改会怎么样[？?]?$/.test(q)) return describe('wait','仍会推荐两个方向。再看两条后判断，暂不动定位。');
      if(advice(q) || q.includes('为什么')) return describe('focus',stats+'。样本有限，先集中试一个方向。');
      if(undecided(q)) return pending();
      if(q.includes('温和')) return describe('soft','可以每月留一条客人故事，观察时间会更长。');
      return custom(own(q),'只替换 TikTok 这一句，后续推荐会跟着变');
    }};
}

export function pillar(weekly:number):Scene {
  return {title:'加一个内容方向',context:'原有方向 · 过程揭秘、定价透明、客人故事',
    intro:'原来的方向都保留。一次挑一个新方向，看看能不能持续做下去。',
    quick:['为什么推荐第一个？','换几个','加多了会不会散？'],
    initial:[option('faq','新手答疑','从反复出现的问题起步'),option('holiday','节日限定','接近下单场景，但过季会断更'),
      option('tools','工具和原料','便于搜索，也容易吸引同行')],
    async respond(q){
      if(advice(q) || q.includes('为什么')) return describe('faq','新手问题全年都有，节日限定得等节点，工具更容易吸引同行。');
      if(undecided(q)) return pending();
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
    async respond(q){
      if(advice(q) || q.includes('差在哪')) return describe('rev','原文「'+original+'」改成「'+revised+'」，把范围和做法说得更清楚。');
      if(undecided(q)) return pending();
      const request=own(q).replace(/[。！!]+$/,'');
      if(/^折中(?:一下)?$/.test(request)) return add(option('both','先用「'+original+'」，再试「'+revised+'」','要分两次验证'));
      if(/^(?:用更短的话说|(?:太长了[，,])?(?:再|更|写|改|写得)?短(?:一点|一些|点)?)$/.test(request)) return add(option('short',short,'一句话，省去细节'));
      if(/短(?!视频)|折中/.test(request)) return pending();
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
    async respond(q,options,picked){
      const first=options.find(o=>!o.disabled);
      if(first && advice(q)) return describe(first.id,'先做「'+first.label+'」，便于和原作比较。');
      if(undecided(q)) return pending();
      if(q.includes('换一批')) return first?.id===more[0]?{reply:'已列出第二批，可以自己再提一个。'}:
        {reply:'换了四个角度，勾选的留着。',replace:[...batch(more),...picked.filter(p=>!more.includes(p.id))]};
      if(!first) return {reply:'这一批都做过了，请换一批。'};
      if(/^(?:说得|写得|语气|再|更)?轻松(?:一点|一些|点)?[。！!]*$/.test(own(q))) {
        const angle=picked.at(-1)??first;
        return add(option('light:'+angle.id,'说真的，'+angle.label,'只改语气',work));
      }
      if(q.includes('轻松')) return pending();
      if(q.includes('值得')) return describe(first.id,'先做「'+first.label+'」。只换一个开头，便于和原作比较。');
      return add(option('own:'+q,own(q),'沿用原作，另试一个角度',work));
    }};
}

export function experiment(work:string,evidence:string|null):Scene {
  const disabled=evidence?'':'没有可验证的目标作品';
  return {title:'下一条验证什么',context:work+' · '+(evidence??disabled),
    intro:'每次只验证一处。',
    quick:['为什么先验证它？','一次能验证两件吗？'],
    initial:[{...option('open','第一句先说结果','只换开头，看留存'),disabled},
      {...option('frame','前十秒加快切换画面','需要补拍镜头'),disabled},
      {...option('end','结尾只问一个问题，留言更多','看的是留言数，不影响留存'),disabled}],
    async respond(q){
      if(advice(q) || q.includes('为什么')) return evidence?describe('open',evidence+'。先换第一句，改动最少。'):{reply:disabled};
      if(!evidence) return {reply:disabled};
      const parts=new Map<string,string>();
      const sections=q.split(/(?:[、，,。；;]|同时|并且|以及|还要|又要|然后|也要|再把|和(?=开头|第一句|开场|结尾|最后一句|收尾|中段|标题|封面|节奏))+/);
      let constrained=false;
      for(const section of sections) {
        const part=section.match(/开头|第一句|开场|结尾|最后一句|收尾|中段|标题|封面|节奏/);
        if(part && /不变|不动|别动|不改|保持原样|不用改|别改|不要改/.test(section)) {
          constrained=true;
          continue;
        }
        if(undecided(section)) return pending();
        if(!part) continue;
        const key=part[0].replace(/第一句|开场/,'开头').replace(/最后一句|收尾/,'结尾');
        parts.set(key,own(section.trim()).replace(/都改$/,''));
      }
      if(constrained && !parts.size) return pending();
      if(parts.size>1) {
        const choices=[...parts.values()].map(t=>option('try:'+t,t,'一次只试一处'));
        return {reply:'两处一起改，没法分清原因。先选一处。',add:choices,split:true};
      }
      if(q.includes('两件')) return {reply:'两处一起改，没法分清原因。分两条试，先选一处。'};
      return custom(own(q),'用户猜想 · 还没有证据，只试这一处');
    }};
}
