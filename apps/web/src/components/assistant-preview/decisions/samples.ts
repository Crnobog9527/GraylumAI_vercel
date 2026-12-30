/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
import { addDays, coachFacts, type GrowthSummary, type HistoryDetail } from '@repo/api/src/shared/growth';
import type { Basis } from './goals';

const spike=[900,1000,1100,10000];
const once=[...spike,900,1000,1100];
export const sequences:Record<string,(number|null)[]>={
  有效后缺数:[...spike,1500,1600,1700,null],YouTube:[...spike,1500,1600,1700],
  上涨:[...spike,1500,1600,1700],观察:spike,再看两条:[...spike,900],再看一条:[...spike,900,1100],
  偶发:once,仅一空位:once,无空位:once,五条上涨:Array(5).fill(1500),偏低:Array(5).fill(500),
  临界:Array(5).fill(600),正常:Array(5).fill(1000),不足:Array(4).fill(500),缺数:[null,0,300,400,500],
  少发:Array(5).fill(1000),零值:[0,0,0,0,0],
};
const id=(n:number)=>'00000000-0000-4000-8000-'+String(n).padStart(12,'0');
const businessId=id(1), startsOn='2026-12-01', today='2026-12-15', asOf=today+'T12:00:00Z';
const stage={id:id(2),number:2,startsOn,timeZone:'UTC',revision:1,planRevision:1};
const connection={id:id(3),platform:'tiktok' as const,status:'connected',lastSuccessAt:asOf,readThrough:today};
const titles=['开头先拍切面','客人故事','定价透明','过程揭秘','再谈定价','第二个故事'];
const directions=['过程揭秘','客人故事','定价透明','过程揭秘','定价透明','客人故事'];

export function sample(name:string):Basis {
  const values=sequences[name];
  const platform:'youtube'|'tiktok'=name==='YouTube'?'youtube':'tiktok';
  const account={...connection,platform} as const;
  const split=values[3]===10000 ? 3 : 0;
  const posts:HistoryDetail['posts']=values.map((reach,i)=>({
    id:id(50+i),connectionId:connection.id,accountProjectId:id(4),platform,metric:'views',reach,
    postedAt:addDays(startsOn,i-split)+'T12:00:00Z',hasSnapshot:reach!==null,
    likes:null,comments:null,shares:null,observedAt:{},
  }));
  const details=[-28,0].map((offset,i)=>{
    const start=addDays(startsOn,offset);
    return {businessId,connections:[{...account,accountProjectId:id(4),consentRead:true}],
      stage:{...stage,number:i+1,id:id(1+i),startsOn:start,today,endExclusive:addDays(start,28),ended:i===0},
      posts:i===0?posts.slice(0,split):posts.slice(split)};
  });
  const slots:GrowthSummary['slots']=titles.map((title,i)=>({
    title,id:id(20+i),revision:1,platforms:[platform],direction:directions[i],plannedOn:addDays(today,2*i),
    state:'open',workItemId:null,
  }));
  const summary:GrowthSummary={
    contractVersion:1,businessId,asOf,today,stage,daysFrom:startsOn,slots,connections:[account],
    goals:([platform,'instagram'] as const).map((platform,i)=>({platform,id:id(10+i),version:1,
      weeks:Array(4).fill(i?1000:3000),positioningVersionId:id(8),confirmedAt:startsOn+'T00:00:00Z',source:'user'})),
    days:details[1].posts.map(p=>({platform:p.platform,metric:p.metric,on:p.postedAt.slice(0,10),posts:1,unread:p.reach===null?1:0,value:p.reach})),
    waiting:[],lessons:[],tries:[],publications:[],undated:[],
  };
  const blocked=name==='无空位' ? Array.from({length:14},(_,i)=>addDays(today,i)) :
    name==='仅一空位'?slots.slice(1).map(s=>s.plannedOn):[];
  return {businessId,facts:coachFacts(summary),details,platform,blocked,
    weekly:{youtube:3,tiktok:3,instagram:3},future:{youtube:[15000,18000],tiktok:[15000,18000],instagram:[5000,6000]},fewer:name==='少发'?4:undefined};
}
