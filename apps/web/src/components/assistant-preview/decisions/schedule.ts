/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
import { stageWeek, type PlanCalendar } from '@repo/api/src/shared/growth';
import { monthOptions } from '../../workspace-v3/goal-canvas/month-replan';
import { editable, title } from '../../workspace-v3/goal-canvas/plan-proposal';
import type { Values } from '../panel';

// The three standard choices and all protection checks come from the plan editor.
export function replanOptions(base:PlanCalendar) {
  const {late,options}=monthOptions(base);
  const initial:Values[]=options.map(({name,hint,dates,issue,skipped})=>({
    id:name,label:name,reason:hint,detail:'保留 '+dates.length+' 条，减少 '+skipped+' 条\n'+dates.join('、'),
    disabled:issue,limit:name.match(/\d+/)?.[0]??'',
  }));
  return {late,initial};
}

// Only the explicit weekday / frequency follow-up constrains the available days.
export function customPlan(base:PlanCalendar,weekend:boolean,limit:number):Values {
  const active=base.slots.filter(r=>r.state==='open'||r.state==='taken');
  const open=active.filter(s=>editable(s)&&!s.workId&&!s.publications?.length)
    .sort((a,b)=>a.plannedOn.localeCompare(b.plannedOn));
  const fixed=active.filter(s=>!open.includes(s));
  const dates:string[]=[];
  const week=(day:string)=>stageWeek(base.days[0].day,day);
  for(const {day,weekend:free} of base.days) {
    if(day<=base.today || weekend&&!free || fixed.some(s=>s.plannedOn===day)) continue;
    const count=fixed.filter(s=>week(s.plannedOn)===week(day)).length+dates.filter(d=>week(d)===week(day)).length;
    if(count<limit && dates.length<open.length) dates.push(day);
  }
  const seen=new Set(fixed.map(s=>s.direction).filter(Boolean));
  const repeats=open.filter(s=>{
    if(!s.direction) return false;
    if(seen.has(s.direction)) return true;
    seen.add(s.direction);
    return false;
  });
  const ordered=[...open.filter(r=>!repeats.includes(r)),...repeats];
  const dropped=ordered.slice(dates.length).map(title);
  const label=(weekend?'只排周末 · ':'')+'每周最多 '+limit+' 条';
  return {id:label,label,reason:'能排 '+dates.length+' 条'+(dropped.length?'，舍弃 '+dropped.join('、'):'，保留全部可调项'),
    limit:String(limit),weekend:String(weekend),disabled:dates.length?'':'没有空位',
    detail:dates.map((day,i)=>day+' '+title(ordered[i])).join(' · ')};
}
