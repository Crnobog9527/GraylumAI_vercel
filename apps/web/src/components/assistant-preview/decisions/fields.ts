/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
import { option, type Scene } from './discussion';

export const fields=[
  ['用途','先建立信任，再接定制单','先吸引附近的新客','先介绍生日定制流程'],
  ['形式','制作过程短视频','成品和切面图集','顾客问答短片'],
  ['频率','每周三条','每周两条','周末集中拍一条'],
  ['主页','置顶报价、作品和预约方式','先放一组作品集','按庆典场景分类'],
  ['受众','本地庆典家庭','第一次买定制蛋糕的人','喜欢自己烘焙的人'],
  ['对标','本地私房店','同品类工作室','甜品教学账号'],
  ['选题比重','过程六条、报价三条、故事一条','过程和报价各五条','十条都做制作过程'],
  ['开头结构','先给切面，再拆步骤','先问一个问题','先报总价'],
  ['包装','一句话说明成品变化','把价格放标题','用前后对比做封面'],
  ['标签','本地地名和品类','只写场合','按原料分类'],
  ['转化','私信询价','主页预约','先收集意向'],
  ['验证方法','对比同方向的留存','看有效询价','看同类作品收藏率'],
];
export const evidence=['本人数据','数据偏少','其他平台推测','经验待验证','本人说过的'];

export function adapt(platform:string,index:number,source:string,why:string):Scene {
  const [key,first,second,other]=fields[index];
  const label=platform+' · '+key;
  const reason=source+' · '+why;
  return {title:label,context:'草案 · '+first,intro:'正在聊「'+key+'」。你可以选一种，或直接说自己的想法。',
    quick:['为什么这么建议？','换个打法'],initial:[option('default',first,reason),option('alt',second,'另一种做法，需另行验证')],
    respond(q){
      if(q.includes('为什么')) return {reply:reason+'。先试「'+first+'」，再看效果。',highlight:'default'};
      const next=q.includes('换个打法') ? other : q;
      return {reply:'只给「'+key+'」加一版，其他答案不动。',add:[option('own:'+next,next,'还需验证，不改其他项')]};
    }};
}

export type Profile={platform:string; name:string; bio:string; origin:'已授权'|'手填'|'未授权'};
export function profileField(profile:Profile,field:'name'|'bio'):Scene {
  const name=field==='name';
  const title=name?'账号名':'账号简介';
  const current=profile.origin==='未授权'?'未授权，未读取':profile[field];
  return {title,context:profile.platform+' · '+profile.origin+'\n'+current,
    intro:'只针对当前平台的'+title+'。手填资料只参考你填的内容。',initial:[],
    quick:name?['给我 5 个']:['重写','更短'],
    respond(q){
      if(profile.origin==='未授权' || !current.trim()) return {reply:'缺少当前平台资料，请先授权或填写。'};
      const results=name && q==='给我 5 个' ? ['的烘焙笔记','的蛋糕房','做甜点','的厨房','说烘焙'].map(s=>current+s) :
        !name && q==='更短'?[current.split(/[，。·]/)[0].slice(0,Math.max(1,Math.floor(current.length*0.7)))]:
        !name && q==='重写'?['在这里分享'+current.replace(/[。]$/,'')+'。']: [q];
      return {reply:'只预览当前平台的'+title+'，请选择。',replace:results.map(t=>option(t,t,'只涉及'+profile.platform+' 的'+title))};
    }};
}
