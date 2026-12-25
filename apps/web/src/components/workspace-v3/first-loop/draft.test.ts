/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
import { expect, it } from 'vitest';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { DraftSteps, matchesPackaging, savePackaging, saveScript } from './draft';

const empty = {packaging: null, script: null};
const pack = {topic:'烘焙',title:'不开裂',cover:'成品',caption:'三个步骤'};
const prepared = savePackaging(empty,pack);
const written = saveScript(prepared, pack, ' 先看切面 ', 'v1');
it('requires a complete, selected package before writing', () => {
  expect(() => saveScript(empty,pack,'稿','v1')).toThrow('PACKAGING_CHANGED');
  expect(() => savePackaging(empty,{...pack,cover:' '})).toThrow();
  expect(() => saveScript(prepared,pack,' ','v1')).toThrow();
});
it('keeps the original when repackaging, refusing a stale save', () => {
  for (const key of Object.keys(pack)) {
    const updated = savePackaging(written, {...pack,[key]:'新内容'});
    expect(updated.script).toBe(written.script);
    expect(matchesPackaging(updated.packaging!,written.script!)).toBe(false);
    expect(() => saveScript(updated,pack,'旧稿','v2')).toThrow('PACKAGING_CHANGED');
  }
});
it('deduplicates saves but gives changed text a new version', () => {
  expect(saveScript(written,pack,'先看切面','v2')).toBe(written);
  expect(() => saveScript(written,pack,'新稿','v1')).toThrow();
  expect(saveScript(written,pack,'新稿','v2').script?.id).toBe('v2');
  expect(written.script?.text).toBe('先看切面');
});

it('does not prescribe an opening when the author has not chosen one', () => {
  const html = renderToStaticMarkup(createElement(DraftSteps, {
    topic: pack.topic, draft: prepared, onSave: () => {},
  }));
  expect(html).toContain('按已确认的「不开裂」写稿');
  expect(html).not.toContain('开头先呈现结果');
});
