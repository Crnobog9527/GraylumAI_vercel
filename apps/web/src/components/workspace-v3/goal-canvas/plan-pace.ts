/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
import { stageWeek, type PlanCalendar } from '@repo/api/src/shared/growth';
import { monthOptions } from './month-replan';
import { editable, title } from './plan-proposal';

type Option=ReturnType<typeof monthOptions>['options'][number];
export type Pace=Pick<Option,'dates'|'issue'|'hint'|'name'|'skipped'>;

// Read-only extension for a constraint the three cards don't offer. Never builds writes.
export function pacedMonth(base:PlanCalendar,weekend:boolean,limit:number,existing?:Option):Pace {
  const name='每周 '+limit+' 条';
  const card=existing??monthOptions(base).options.find(o=>o.name===name);

  const rows=base.slots.filter(r=>r.state==='open'||r.state==='taken');
  const open=rows.filter(r=>editable(r)&&!r.workId&&!r.publications?.length)
    .sort((a,b)=>a.plannedOn.localeCompare(b.plannedOn)||a.slotId.localeCompare(b.slotId));
  const fixed=rows.filter(r=>!open.includes(r));
  const days=base.days.filter(d=>d.day>base.today);
  const week=(day:string)=>stageWeek(base.days[0].day,day);
  const room=(day:string,dates:string[])=>{
    const w=week(day);
    return w!==null && fixed.filter(r=>week(r.plannedOn)===w).length+dates.filter(d=>week(d)===w).length<limit;
  };
  // Existing proposals spread movable slots only. Reuse their dates if the whole week fits.
  if(!weekend && card && card.dates.every((day,i)=>room(day,card.dates.slice(0,i)))) return card;

  const free=days.filter(d=>(!weekend||d.weekend)&&!fixed.some(r=>r.plannedOn===d.day));
  const capacity=weekend?free.length:Math.max(1,Math.round(days.length*limit/7));
  const end=Math.round((capacity-1)*7/limit);
  const within=free.filter(d=>days.indexOf(d)<=end);
  const pool=weekend||within.length<Math.min(open.length,capacity)?free:within;
  const count=Math.min(open.length,capacity,pool.length);
  const dates:string[]=[];
  for(let i=0;i<count;i++){
    const target=weekend?i:Math.round(i*(pool.length-1)/Math.max(1,count-1));
    const available=free.filter(d=>!dates.includes(d.day)&&room(d.day,dates));
    const day=available.find(d=>d.day>=pool[target].day)??available.at(-1);
    if(!day) break;
    dates.push(day.day);
  }
  dates.sort();
  const seen=new Set(fixed.filter(r=>r.state==='taken').map(r=>r.direction));
  const repeats=open.filter(r=>{
    if(!r.direction) return false;
    if(seen.has(r.direction)) return true;
    seen.add(r.direction);
    return false;
  });
  const dropped=[...open.filter(r=>!repeats.includes(r)),...repeats].slice(dates.length).map(title);
  const issue=(!weekend && card?.issue) || (dates.length?'':'没有空位');
  return {name:(weekend?'只排周末 · ':'')+name,dates,skipped:dropped.length,issue,
    hint:'能排 '+dates.length+' 条'+(dropped.length?'，舍弃 '+dropped.join('、'):'，保留全部可调项')};
}
