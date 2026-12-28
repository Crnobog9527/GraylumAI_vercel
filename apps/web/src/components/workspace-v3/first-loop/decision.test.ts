/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
import { expect, it } from 'vitest';
import { decideOpening, OPENING_CHANGE } from './decision';
import type { GrowthPublication, GrowthSummary } from '@repo/api/src/shared/growth';

const id = () => crypto.randomUUID();
const pub: GrowthPublication = { id:id(), revision:2, platform:'instagram', workItemId:id(), connectionId:null, jobId:id(),
  simulated:true, contentVersionId:id(), state:'published', publishedAt:new Date().toISOString(), url:null, postId:id(), source:'job' };
const next: GrowthSummary['slots'][number] = {id:id(), revision:1, state:'open', platforms:['instagram'], title:'下一条', plannedOn:'2026-12-27',direction:null,workItemId:null};
const ctx: Parameters<typeof decideOpening>[0] = {businessId:id(),slots:[{...next,id:id(),state:'taken',workItemId:pub.workItemId},next],tries:[]};
const accept = {requestId:id(),decision:'accepted' as const,businessId:ctx.businessId,asOf:new Date().toISOString()};
it('links a single variable to the selected slot only on acceptance', () => {
  expect(decideOpening(ctx,pub,next,accept)).toMatchObject({publicationId:pub.id, expectedPublicationRevision:pub.revision, variable:'opening', change:OPENING_CHANGE, target:{kind:'slot',id:next.id},
    basis:{watchedVideo:false,comparedPosts:0,facts:[]},lessonId:null});
  expect(decideOpening(ctx,pub,next,{...accept,decision:'rejected'}).target).toBeNull();
  expect(next.workItemId).toBeNull();
});
it('does not overwrite another plan, platform, active trial or stale revision', () => {
  for (const change of [{revision:2},{platforms:['x'] as ['x']},{workItemId:id()}]) {
    expect(() => decideOpening({...ctx,slots:[ctx.slots[0]!,{...next,...change}]},pub,next,accept)).toThrow('TARGET_CHANGED');
  }
  expect(() => decideOpening(ctx,pub,next,{...accept,businessId:id()})).toThrow('SOURCE_CHANGED');
  expect(() => decideOpening({...ctx,tries:[{id:id(),revision:1,platform:'instagram',variable:'title',change:'标题',metric:'views',state:'accepted',
    sourceDeleted:false,publicationId:pub.id,targetSlotId:next.id,targetWorkItemId:null,lessonId:null,outcome:null,decidedAt:accept.asOf}]},pub,next,accept)).toThrow();
});
