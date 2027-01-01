/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
import { option, postponed, undecided, type Scene } from './discussion';

// Only the isolated sample supplies these decisions. Unknown replies never advance the form.
type Answer = {kind:'choose';value:string} | {kind:'ask'} | {kind:'postpone'} | {kind:'unclear'};
export function sampleAnswer(field:string[],q:string):Answer {
  const text=q.trim().replace(/[。！!]+$/,'');
  const choose=(value:string):Answer=>({kind:'choose',value});
  const choices=field.slice(1);
  if(choices.includes(text)) return choose(text);
  if(text==='换个打法') return choose(field[3]);
  if(/为什么|怎么办|什么意思|什么区别|有什么不同|怎么理解|怎么选|选哪个|选什么|哪个好|哪一个|建议呢|行不行|好不好|可不可以/.test(text) ||
    /什么|区别在哪|能不能|是不是|是否|好还是|怎么|怎样|如何|几个|多少|能否|可以不|合适不|[？?]|[吗呢嘛]$/.test(text))
    return {kind:'ask'};

  // “不选拉新，选接单” and “先拉新，别的以后再说” name one specific option.
  const parts=text.split(/[，,]/).map(t=>t.trim());
  if(parts.length===2) {
    const [before,after]=parts;
    const value=after.replace(/^(?:选|就用)/,'');
    if((before==='不换' || choices.some(c=>before==='不选'+c && c!==value)) && choices.includes(value)) return choose(value);
    const first=before.replace(/^先/,'');
    if(choices.includes(first) && /^(?:别的|其他的?|其余的?)以后再说$/.test(after)) return choose(first);
  }
  if(postponed(text)) return {kind:'postpone'};
  if(undecided(text) || /不清楚|不太懂|取消|还是|或者|还没|没定|没法|不出|不了|困难|不合适|不行|不对|只是/.test(text)) return {kind:'unclear'};
  const value=text.replace(/^(?:我想|我|先)?(?:选择|选|就用|改成|改为|定为|换成)/,'').trim();
  if(value && choices.includes(value)) return choose(value);
  // Don't treat a question or an objection following an option as a longer custom answer.
  if(choices.some(c=>value.startsWith(c)) || /^选项/.test(text)) return {kind:'unclear'};
  if(value && value!==text && parts.length===1 && !/^(?:不|别|先不|等|再|什么|哪)/.test(value)) return choose(value);
  if(parts.length===1 && /^(?:这项改为|我的(?=想法|目标是|选择是)|只发|只做|专做|主打|专注|推广|吸引|提高|增加|每周\s*\d).+/.test(text)) return choose(text);
  return {kind:'unclear'};
}

export function adapt(platform:string,field:string[],source:string,why:string,required:boolean):Scene {
  const [key,first,second]=field;
  const label=platform+' · '+key;
  const reason=source+' · '+why;
  return {title:label,context:reason,intro:'正在聊「'+key+'」。你可以选一种，或直接说自己的想法。',
    quick:[first,second,...(field[4]?[field[4]]:[]),...(required?['为什么这么建议？']:[])],initial:[option('default',first,reason),option('alt',second,'另一种做法，需另行验证')],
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
