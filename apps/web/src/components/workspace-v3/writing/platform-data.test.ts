/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
import { expect, it } from 'vitest';
import type { CanvasData } from '@repo/api/src/shared/growth';
import { editPatch, exclusion, syncRows } from './platform-data';

function example() {
  const content = { title: '独有', body: '原稿', description: '简介', manual: ['title'], assets: [], outdated: ['body'] };
  return {
    form: 'article', shared: { body: '新版', title: '标题', description: '简介' },
    view: { targets: [{ form: 'article' }, { form: 'video', reason: 'pending' }] },
    details: [
      { targetId: 'x', targetRevision: 9, selectedId: 'pinned', content },
      { targetId: 'youtube', targetRevision: 2, selectedId: 'locked', content },
    ],
  } as unknown as CanvasData;
}

it('never promotes unchanged values to manual fields, keeps deliberate clears', () => {
  expect(editPatch({ title: '标题 ', body: ' 新正文 ', description: '' },
    { title: '标题', body: '原稿', description: '以前' })).toEqual({ body: '新正文', description: '' });
});
it('pins selected drafts only and distinguishes keeping a revision from excluding a platform', () => {
  const data = example();
  expect(exclusion(data, 0, 'title')).toBe('保留手改');
  expect(exclusion(data, 1, 'body')).toBe('此版本已锁定');
  expect(syncRows(data, {})).toEqual([]);
  expect(syncRows(data, { youtube: ['body'] })).toEqual([]);
  expect(syncRows(data, { x: ['title', 'body'] })).toEqual([{
    targetId: 'x', targetRevision: 9, selectedId: 'pinned', fields: ['body'], keep: ['title', 'description'],
  }]);
  expect(syncRows(data, { x: [] })[0].fields).toEqual([]);
});
it('blocks incompatible bodies, first drafts without a body and finalized versions', () => {
  const data = example();
  data.form = 'video';
  expect(exclusion(data, 0, 'body')).toMatch(/形式/);
  data.details[0].content = null;
  expect(syncRows(data, { x: ['title'] })).toEqual([]);
  data.details[0].final = true;
  expect(exclusion(data, 0, 'title')).toMatch(/草稿/);
});
