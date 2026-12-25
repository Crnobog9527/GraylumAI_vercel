/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
import { expect, it } from 'vitest';
import { countPublished } from '@repo/api/src/shared/growth';
import { confirmSimulation, mockReceipt, mockMetrics } from './publish';

const id = () => crypto.randomUUID();
const ids = {workItemId:id(), requestId:id(), businessId:id(), jobId:id(), publicationId:id()};
const script = {id:id(), topic:'烘焙',title:'标题',cover:'成品',caption:'简介',text:'先看结果'};
const asset = {id:id(),contentVersionId:script.id,seconds:10};
const pending = confirmSimulation({script,asset},ids);
const postId = id();
const sent = mockReceipt(pending,pending.providerId,new Date().toISOString(),postId);

it('freezes a matching script and video before timeout; never counts toward actuals', () => {
  expect(() => confirmSimulation({script,asset:{...asset,contentVersionId:id()}},ids)).toThrow('STALE_VIDEO');
  expect(pending.frozen.script).not.toBe(script);
  expect(pending.publication.state).toBe('unknown');
  expect(sent.publication.state).toBe('published');
  expect(countPublished([sent.publication])).toEqual({works:0,publications:0});
});
it('replays the original success, rejects other receipts and keeps missing metrics unknown', () => {
  expect(() => mockReceipt(pending,'sim_'+id(),'later',postId)).toThrow();
  expect(() => mockMetrics(pending,postId)).toThrow();
  expect(() => mockMetrics(sent,id())).toThrow();
  expect(sent.views).toBeNull();
  const result = mockMetrics(sent,postId);
  expect(mockReceipt(result,result.providerId,'later',id())).toBe(result);
  expect(mockMetrics(result,postId)).toMatchObject({views:460,saves:null});
});
