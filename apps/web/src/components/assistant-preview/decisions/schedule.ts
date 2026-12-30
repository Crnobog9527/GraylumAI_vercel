/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
import type { PlanCalendar } from '@repo/api/src/shared/growth';
import { monthOptions } from '../../workspace-v3/goal-canvas/month-replan';
import { pacedMonth, type Pace } from '../../workspace-v3/goal-canvas/plan-pace';
import type { Values } from '../panel';

function card({name,hint,dates,issue,skipped}:Pace):Values {
  return {id:name,label:name,reason:hint,detail:'保留 '+dates.length+' 条，减少 '+skipped+' 条\n'+dates.join('、'),
    disabled:issue.includes('100 条')?'':issue,limit:name.match(/\d+/)?.[0]??''};
}

export function replanOptions(base:PlanCalendar) {
  const {late,options}=monthOptions(base);
  return {late,initial:options.map(card)};
}

export function customPlan(base:PlanCalendar,weekend:boolean,limit:number):Values {
  return {...card(pacedMonth(base,weekend,limit)),weekend:String(weekend)};
}
