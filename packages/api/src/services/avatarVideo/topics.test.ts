/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
import { expect, it } from 'vitest';
import { finalTopics, resolveTopic, selection } from './topics';

const workItemId = crypto.randomUUID();
const script = { id: crypto.randomUUID(), kind: 'script', status: 'final', contentAvailable: true, sourceAvailable: true,
  body: '定稿', title: '标题', createdAt: '2026-12-20T00:00:00Z', version: 2 };
const item = { workItemId, title: '选题', contentType: 'video', sourceAvailable: true, deleted: false, archived: false, content: [script] };
const library = (...items: unknown[]) => ({ businesses: [{ name: '品牌', accounts: [{ platform: '视频号',
  displayName: '账号', sourceVersionId: crypto.randomUUID(), items }] }] });
const input = selection.parse({ workItemId, versionId: script.id, kind: 'photo', ratio: '9:16', quality: 'standard' });

it('uses the latest available final script even if a newer draft or storyboard exists', () => {
  const content = [{ ...script, version: 3, status: 'draft' }, script, { ...script, version: 4, kind: 'storyboard' }, { ...script, version: 1 }];
  expect(finalTopics(library({ ...item, content }))).toMatchObject([{ account: '账号', topic: '选题', title: '标题', version: 2, script: '定稿' }]);
});

it('excludes archived, deleted, non-video and withdrawn sources even when retained text can still be read', () => {
  expect(finalTopics(library({ ...item, deleted: true }, { ...item, archived: true }, { ...item, contentType: 'article' },
    { ...item, sourceAvailable: false }, { ...item, content: [{ ...script, sourceAvailable: false }] },
    { ...item, content: [{ ...script, contentAvailable: false }] }))).toEqual([]);
});

it('rejects foreign topics, submitted text, deleted and superseded selections', () => {
  expect(resolveTopic(library(item), input)?.script).toBe('定稿');
  expect(resolveTopic(library(), input)).toBeUndefined();
  expect(resolveTopic(library(item), { ...input, workItemId: crypto.randomUUID() })).toBeUndefined();
  expect(selection.safeParse({ ...input, script: 'replacement' }).success).toBe(false);
  expect(resolveTopic(library({ ...item, content: [script, { ...script, version: 3, id: crypto.randomUUID() }] }), input)).toBeUndefined();
});
