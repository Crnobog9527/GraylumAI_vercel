/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { SelectedVoice, type SelectedState } from './selected-voice';

const state: SelectedState = { revision: 3, enabled: true, needsUpdate: false, confirmed: null, latest: null, history: [],
  documents: [{ id: 'one', shared: false, targets: { ac: 'x' }, filename: '第一篇', accessRevision: '2', contentVersion: 1 }] };
const preview = vi.fn(), submit = vi.fn();
const render = (over: Partial<SelectedState>) => renderToStaticMarkup(<SelectedVoice scopeKey="only" state={{ ...state, ...over }}
  accountNames={{ ac: '主账号' }} preview={preview} submit={submit} compare={() => ({ original: '原句', rewrite: '改写', shorter: '精简' })} />);
describe('选择文风演示', () => {
  it('不预选文章，不自动生成，不承诺扣费', () => {
    const html = render({});
    expect(html).toContain('第一篇');
    expect(html).toContain('限用账号 · 主账号');
    expect(html).toContain('预览所选文章（0）');
    expect(html).toContain('不扣积分');
    expect(html).not.toContain('生成文风草稿');
    expect(preview).not.toHaveBeenCalled();
    expect(submit).not.toHaveBeenCalled();
  });
  it('只显示不可用版本的编号和原因，删除前需确认', () => {
    const hidden = { id: 'hidden-id', version: 4, profile: { tone: '隐藏的语气' } };
    const html = render({ archived: [hidden], revoked: [{ id: 'gone', version: 3 }] });
    for (const text of ['所属品牌已归档', '文章授权已撤回', '删除第 4 版', '删除第 3 版']) expect(html).toContain(text);
    for (const text of ['hidden-id', '隐藏的语气', '预览第 4 版', '确认删除']) expect(html).not.toContain(text);
    expect(render({})).not.toContain('暂不可用的文风');
  });
  it('采用前说明替换、适用范围和同句对照，过期后不可确认', () => {
    const draft = { id: 'v', version: 2, status: 'draft' as const, failure: null, confirmedAt: null, createdAt: '', sources: [],
      shared: false, targets: { ac: 'x' }, profile: { tone: '自然', openings: '', sentenceLength: '短', stance: '',
        phrases: [], avoid: [], samples: ['第一句', '第二句'], platforms: '' } };
    expect(render({ latest: draft })).toContain('采用后会成为当前文风');
    const ready = render({ latest: draft, confirmed: { ...draft, id: 'old', status: 'confirmed' } });
    for (const word of ['同一句话', '主账号', '替换本人当前文风', '确认使用', '不用这一版']) expect(ready).toContain(word);
    expect(render({ latest: { ...draft, status: 'stale' } })).not.toContain('确认使用');
    expect(render({ enabled: false, needsUpdate: true, confirmed: { ...draft, status: 'confirmed' } })).toContain('当前文风需要更新');
    const empty = render({ needsUpdate: true });
    expect(empty).not.toContain('当前文风需要更新');
    expect(empty).toContain('写稿时不会使用文风');
    expect(empty).toContain('确认文风后用于写稿');
  });
});
