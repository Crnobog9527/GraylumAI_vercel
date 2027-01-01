/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
import { addDays, type PlanCalendar } from '@repo/api/src/shared/growth';

export function calendar(late=false):PlanCalendar {
  const day=(n:number)=>addDays('2026-12-01',n);
  const titles=['开头先拍切面','客人故事','定价透明','过程揭秘','再谈定价','第二个故事'];
  return {
    today:day(14),zone:'UTC',planRevision:1,revision:1,stageId:'stage',businessId:'brand',lastChange:null,goals:[],
    days:Array.from({length:28},(_,i)=>({day:day(i),weekend:[0,6].includes(new Date(day(i)+'T00:00Z').getUTCDay()),
      platforms:[],commitments:0,reminders:0})),
    slots:titles.map((t,i)=>({
      slotId:String(i),revision:1,title:t,direction:titles[i%3],state:'open',plannedOn:day((late?10:15)+2*i),
      workId:null,reason:null,platforms:['tiktok'],publications:[],effective:false,reminderEnabled:true,
    })),
  };
}
