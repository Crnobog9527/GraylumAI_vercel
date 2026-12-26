/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
import { expect, it } from 'vitest';
import { trialWatch } from './watch';
import type { GrowthPublication } from '@repo/api/src/shared/growth';

const id = () => crypto.randomUUID();
const at = new Date().toISOString();
const asset = { id:id(),contentVersionId:id(),seconds:35 };
const pub: GrowthPublication = { id:id(), revision:2, platform:'instagram', workItemId:id(), connectionId:null, jobId:id(),
  simulated:true, contentVersionId:asset.contentVersionId, state:'published', publishedAt:at, url:null, postId:id(), source:'job' };
const failure = trialWatch(pub,asset,null,id(),at);
it('a timeout is not evidence; replay, retry and reopening have different semantics', () => {
  expect(failure).toMatchObject({state:'failed',watchedSeconds:null,chargedCredits:0});
  expect(trialWatch(pub,asset,failure,failure.requestId,at)).toBe(failure);
  const ok = trialWatch(pub,asset,failure,id(),at);
  expect(ok).toMatchObject({state:'simulated', watchedSeconds:35, chargedCredits:0});
  expect(trialWatch(pub,asset,ok,id(),at)).toBe(ok);
});
it('requires the same simulated publication, content version and recording', () => {
  for (const change of [{id:id()},{simulated:false},{contentVersionId:id()}]) {
    expect(() => trialWatch({...pub,...change},asset,failure,id(),at)).toThrow();
  }
  expect(() => trialWatch(pub,{...asset,id:id()},failure,id(),at)).toThrow();
});
