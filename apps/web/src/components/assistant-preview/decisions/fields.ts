/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
import { option, postponed, undecided, type Scene } from './discussion';

// Only the isolated sample supplies these decisions. Unknown replies never advance the form.
type Answer = {kind:'choose';value:string} | {kind:'ask'} | {kind:'postpone'} | {kind:'unclear'};
// The alternative from “换个打法” is not one of the numbered quick choices.
function quickChoices(field:string[]) {
  return [field[1],field[2],...(field[4]?[field[4]]:[])];
}

function namedChoice(field:string[],text:string) {
  if(field.slice(1).includes(text)) return text;
  const name=text.replace(/^(?:那就|我要|先)?(?:我想|我)?(?:选择|选|就用|用|改成|改为|定为|换成)?/,'').trim();
  if(field.slice(1).includes(name)) return name;
  if(/^(?:你推荐的|推荐的|推荐项)$/.test(name)) return field[1];
  const ordinal=name.match(/^第([一二三123])(?:个|项|种)$/);
  if(ordinal) {
    const index=['一1','二2','三3'].findIndex(digits=>digits.includes(ordinal[1]));
    return quickChoices(field)[index];
  }
}

function customAnswer(field:string[],text:string) {
  const value=text.replace(/^(?:我想|我)?(?:选择|选|就用|用|改成|改为|定为|换成)/,'').trim();
  // A number embedded in feedback is not an instruction to change the frequency.
  if(field[0]==='频率' && /^(?:每周|一周|每天)/.test(value)) {
    const frequency=/^(?:每周|一周|每天)\s*([1-9]\d*|[一两二三四五六七八九十])(?:\s*到\s*([1-9]\d*|[一两二三四五六七八九十]))?\s*(?:条|次)$/;
    const range=value.match(frequency);
    if(!range) return;
    const count=(n:string)=>Number(n) || '一二三四五六七八九十'.indexOf(n.replace('两','二'))+1;
    return !range[2] || count(range[1])<=count(range[2]) ? value : undefined;
  }
  if(/太多|太少|不了|不合适|不行|不对|不想|不够|不到|困难|错了|只是|待定|再说|再定|做不到|算了/.test(value)) return;
  if(value===text && /^(?:本地|新客|老客|复购|预约|推广)/.test(value)) return;
  if(value!==text && field[0]==='形式' && /^(?:图文|短视频|直播|图片)(?:为主|切片|连载|问答)?$/.test(value)) return value;
  if(value!==text && field[0]==='主页' && /^只放.+表$/.test(value)) return value;
  if(/^我的想法(?:是.+)?$/.test(value)) return value;
  if(/^这项改为(?:周末|置顶|每周|提高|推广|吸引).+/.test(value)) return value;
  const parts=value.split(/[，,]/).map(s=>s.trim());
  if(parts.every(s=>/^(?:只发|只做|专做|主打|专注|推广|吸引|提高|增加|置顶|简介写|简介放|(?:周末|每周|先)(?:拍|发)|面向|本地|新客|老客|复购|预约|我的目标是|我的选择是).+/.test(s)))
    return value;
}

export function sampleAnswer(field:string[],q:string):Answer {
  const text=q.trim().replace(/[。！!]+$/,'').replace(/吧$/,'').trim();
  const choose=(value:string):Answer=>({kind:'choose',value});
  if(text==='换个打法') return choose(field[3]);
  const named=namedChoice(field,text);
  if(named) return choose(named);
  if(/为什么|怎么办|有什么不同|哪个好|哪一个|建议呢|行不行|好不好|可不可以|选啥|给我看看|帮我想|帮我看|解释一下/.test(text) ||
    /什么|区别在哪|能不能|是不是|是否|好还是|怎么|怎样|如何|几个|多少|能否|可以不|合适不|[？?]|[吗呢嘛]$/.test(text))
    return {kind:'ask'};

  const parts=text.split(/[，,]/).map(t=>t.trim());
  if(parts.length===2) {
    const [before,after]=parts;
    const value=namedChoice(field,after);
    if(value && (before==='不换' || field.slice(1).some(c=>before==='不选'+c && c!==value))) return choose(value);
    const first=namedChoice(field,before);
    if(first && /^(?:别的|其他的?|其余的?)以后再说$/.test(after)) return choose(first);
  }
  // A deferral must refer to this field. A trailing “再说” alone cannot erase a prior decision.
  const subject=parts[0].startsWith(field[0]) ? parts[0].slice(field[0].length) : parts[0];
  if(postponed(subject)) return {kind:'postpone'};
  if(undecided(text) || /不清楚|不太懂|取消|还是|或者|还没|没定|没法/.test(text)) return {kind:'unclear'};
  const custom=customAnswer(field,text);
  return custom ? choose(custom) : {kind:'unclear'};
}

export function adapt(platform:string,field:string[],source:string,why:string,required:boolean):Scene {
  const [key,first,second]=field;
  const label=platform+' · '+key;
  const reason=source+' · '+why;
  return {title:label,context:reason,intro:'正在聊「'+key+'」。你可以选一种，或直接说自己的想法。',
    quick:[...quickChoices(field),...(required?['为什么这么建议？']:[])],initial:[option('default',first,reason),option('alt',second,'另一种做法，需另行验证')],
    async respond(q){
      const answer=sampleAnswer(field,q);
      if(answer.kind==='postpone') return {reply:'这项先留着，想好再定。'};
      if(answer.kind==='unclear') return {reply:'还没记下新选择。你可以点一个选项，或直接说自己的决定，比如「就用'+first+'」。'};
      if(answer.kind==='ask') return {reply:reason+'。先试「'+first+'」，再看效果。',highlight:'default'};
      const next=answer.value;
      return {reply:next,add:[option('own:'+next,next,'还需验证，不改其他项')]};
    }};
}

export type Profile={platform:string; name:string; bio:string; origin:'已授权'|'手填'|'未授权'};
export function profileField(profile:Profile,field:'name'|'bio',suffixes:string[]):Scene {
  const name=field==='name';
  const title=name?'账号名':'账号简介';
  const current=profile.origin==='未授权'?'':profile[field];
  return {title,context:profile.platform+'\n'+current,
    intro:'只针对当前平台的'+title+'。',initial:[],
    quick:name?['给我 5 个']:['重写','更短'],
    async respond(q){
      if(profile.origin==='未授权' || !current.trim()) return {reply:'缺少当前平台资料，请先授权或填写。'};
      const results=name && q==='给我 5 个' ? suffixes.map(s=>current+s) :
        !name && q==='更短'?[current.split(/[，。·]/)[0].slice(0,Math.max(1,Math.floor(current.length*0.7)))]:
        !name && q==='重写'?['在这里分享'+current.replace(/[。]$/,'')+'。']: [q];
      return {reply:'只预览当前平台的'+title+'，请选择。',replace:results.map(t=>option(t,t,'只涉及'+profile.platform+' 的'+title))};
    }};
}
