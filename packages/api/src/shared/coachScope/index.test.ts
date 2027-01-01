/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
import { it, expect } from 'vitest';
import { coachScope, type ResolvedCoachScope } from './index';

const id = (n:number) => '00000000-0000-4000-8000-'+String(n).padStart(12,'0');
const common = { businessId:id(1), segmentId:id(2) };
const goal = { businessId:id(1), entry:'goal',node:'goal',view:'all',stageId:null,seenGoalRevision:null } as const;
const work = { ...common, entry:'work',projectId:id(3),workItemId:id(4),node:'title',
  seenEdition:{kind:'general',revision:3} } as const;
const specific = { ...work, seenEdition:{kind:'specific',platform:'youtube',revision:1} } as const;
const chapter = { ...common, entry:'report',node:'chapter',projectId:id(3),chapterId:id(5),seenChapterRevision:2 };

it.each([goal,{...goal,view:'instagram',stageId:id(6),seenGoalRevision:2},chapter,work,specific,
  {...specific,node:'shot',shotId:id(7)}])('accepts a single seen scope %#', value=>{
  expect(coachScope.parse(value)).toEqual(value);
});

it.each([{...goal,segmentId:id(14)},{...goal,actorId:id(9)},{...goal,accountProjectId:id(3)},{...goal,bindingId:id(6)},
  {...goal,view:undefined},{...goal,stageId:undefined},{...goal,entry:'chat'},{...goal,sessionId:id(8)},
  {...work,node:'shot'},{...work,businessId:null},{...work,segmentId:undefined},{...work,accessRevision:2},
  {...work,targetId:id(8)},{...work,selectedId:id(7)},{...work,editions:[specific.seenEdition]},
  {...work,seenEdition:{...work.seenEdition,platform:'youtube'}},{...specific,seenEdition:{kind:'specific',revision:1}},
  {...chapter,chapterId:undefined},{...chapter,seenChapterRevision:0}])('rejects a missing key or client override %#',value=>{
  expect(coachScope.safeParse(value).success).toBe(false);
});

it('same display name does not equate brands, views or discussions, even with one carrier account',()=>{
  const resolved:ResolvedCoachScope={actorId:id(10),sessionId:id(11),accountProjectId:id(12),purpose:'goal',scope:goal};
  for(const other of [{...goal,businessId:id(13)},{...goal,view:'youtube'}]){
    expect(coachScope.parse(other)).not.toEqual(resolved.scope);
  }
});

it('a general revision changes independently of a separate edition of the same work',()=>{
  const updated=coachScope.parse({...work,seenEdition:{kind:'general',revision:4}});
  expect(updated).not.toEqual(work);
  expect(specific.workItemId).toEqual(work.workItemId);
  expect(coachScope.parse(specific)).toEqual({...work,seenEdition:{kind:'specific',platform:'youtube',revision:1}});
});
