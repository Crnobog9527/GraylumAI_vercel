/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
import { option, undecided, type Scene } from './discussion';

export const needsExplanation=(q:string)=>undecided(q) ||
  /为什么|怎么办|选什么|哪个好|哪一个|建议呢|不清楚|不太懂|还在考虑|不想选|别选|取消|[？?]|[吗呢嘛][。！!]*$/.test(q);

export function adapt(platform:string,field:string[],source:string,why:string,required:boolean):Scene {
  const [key,first,second,other]=field;
  const label=platform+' · '+key;
  const reason=source+' · '+why;
  return {title:label,context:reason,intro:'正在聊「'+key+'」。你可以选一种，或直接说自己的想法。',
    quick:[first,second,...(field[4]?[field[4]]:[]),...(required?['为什么这么建议？']:[])],initial:[option('default',first,reason),option('alt',second,'另一种做法，需另行验证')],
    async respond(q){
      if(needsExplanation(q)) return {reply:reason+'。先试「'+first+'」，再看效果。',highlight:'default'};
      const next=q.includes('换个打法') ? other : q;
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
