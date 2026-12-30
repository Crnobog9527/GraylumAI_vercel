/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
import { addDays, stageWeek } from '@repo/api/src/shared/growth';
import type { Basis } from './goals';

export function schedule({facts,blocked,platform}:Basis, weekend:boolean, limit:number) {
  const {stage,today,plan}=facts;
  const slots=plan.slots.filter(s=>s.unpublished.includes(platform));
  const open=slots.filter(s=>s.state==='open' && !s.workItemId && !blocked.includes(s.plannedOn));
  const occupied=slots.filter(s=>!open.includes(s));
  const dates:string[]=[];
  if(stage?.week) {
    for(let day=today;day<=stage.endsOn && dates.length<open.length;day=addDays(day,1)) {
      const week=stageWeek(stage.startsOn,day);
      const same=(d:string)=>stageWeek(stage.startsOn,d)===week;
      if(weekend && ![0,6].includes(new Date(day+'T00:00Z').getUTCDay())) continue;
      if(blocked.includes(day) || occupied.some(s=>s.plannedOn===day)) continue;
      const used=occupied.filter(s=>same(s.plannedOn)).length+dates.filter(same).length;
      if(used<limit) dates.push(day);
    }
  }
  const seen=new Set<string>();
  const first:string[]=[], repeated:string[]=[];
  for(const s of open) {
    const key=s.direction ?? s.id;
    (seen.has(key)?repeated:first).push(s.title ?? key);
    seen.add(key);
  }
  const ordered=[...first,...repeated];
  return {dates,dropped:ordered.slice(dates.length),kept:ordered.slice(0,dates.length)};
}
