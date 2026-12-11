/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
import { expect, it } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { PositioningHeader, PositioningPanelHead, PositioningPhoneBar, PositioningResultPanel, PositioningStepStrip, recordedCount }
  from './positioning-chrome';

it('renders the header with and without the reopen button', () => {
  const open = renderToStaticMarkup(<PositioningHeader title="我的定位分析" status="整体规划 · 进行中"/>);
  expect(open).toContain('我的定位分析');
  expect(open).toContain('整体规划 · 进行中');
  expect(open).toContain('工作信息');
  expect(open).not.toContain('展开右边栏');
  expect(renderToStaticMarkup(<PositioningHeader title="x" status="y" showExpand/>)).toContain('展开右边栏');
});

it('renders the step strip with the selected and confirmed steps', () => {
  const html = renderToStaticMarkup(<PositioningStepStrip selectedId="diagnose" steps={[
    { id: 'about', title: '了解你', valid: true },
    { id: 'diagnose', title: '诊断与平台对标', valid: false },
    { id: 'plan', title: '定位与执行方案', valid: false, disabled: true },
  ]}/>);
  expect(html).toContain('✓ 了解你');
  expect(html).toContain('2 诊断与平台对标');
  expect(html).toContain('aria-current="step"');
  expect(html).toMatch(/disabled=""[^>]*>3 定位与执行方案/);
});

it('renders the right column frame around its content', () => {
  const html = renderToStaticMarkup(<PositioningResultPanel subtitle="跟着对话自动记录；每一步核对后确认一次"><p>清单内容</p></PositioningResultPanel>);
  expect(html).toContain('定位清单');
  expect(html).toContain('跟着对话自动记录');
  expect(html).toContain('<p>清单内容</p>');
});

it('keeps the title an h1 by default and renders it at the level a page asks for, styled the same', async () => {
  expect(renderToStaticMarkup(<PositioningHeader title="我的定位分析" status="s"/>)).toContain('<h1>我的定位分析</h1>');
  const nested = renderToStaticMarkup(<PositioningHeader title="我的定位分析" status="s" headingLevel="h2"/>);
  expect(nested).toContain('<h2>我的定位分析</h2>');
  expect(nested).not.toContain('<h1');
  const { readFileSync } = await import('node:fs');
  const css = readFileSync(new URL('../opc/positioning-result.module.css', import.meta.url), 'utf8');
  expect(css).toContain('.positionTop :is(h1,h2,:where(');
});

it('marks only the selected step and its neighbours as near, which is all a phone shows, and uses plain buttons', async () => {
  const steps = ['a', 'b', 'c', 'd', 'e', 'f'].map(id => ({ id, title: id.toUpperCase(), valid: false }));
  const near = (selectedId: string) => {
    const html = renderToStaticMarkup(<PositioningStepStrip selectedId={selectedId} steps={steps}/>);
    return [...html.matchAll(/<button[^>]*>(\d )([A-F])<\/button>/g)].filter(m => /data-near="true"/.test(m[0])).map(m => m[2]);
  };
  expect(near('a')).toEqual(['A', 'B']);
  expect(near('c')).toEqual(['B', 'C', 'D']);
  expect(near('f')).toEqual(['E', 'F']);
  const { readFileSync } = await import('node:fs');
  const css = readFileSync(new URL('../opc/positioning-result.module.css', import.meta.url), 'utf8');
  // The phone rule hides every tab that is not near; the tabs carry no !important override of ui/Button.
  expect(css).toMatch(/@media\(max-width:639px\)\{\.stepTabs\{[^}]*\}\.stepTab\{[^}]*\}\.stepTab:not\(\[data-near\]\)\{display:none\}\}/);
  const tabRules = css.split('\n').filter(line => line.startsWith('.stepTab')).join('\n');
  expect(tabRules).not.toContain('!important');
  expect(readFileSync(new URL('./positioning-chrome.tsx', import.meta.url), 'utf8')).not.toContain('ui/button');
});

// POSITIONING-LAYOUT (Owner 2026-12-08): the title, state and steps head the right column; its actions sit at its foot.
it('renders the right column with its head, the checklist line and the actions', () => {
  const html = renderToStaticMarkup(<PositioningResultPanel subtitle="跟着对话自动记录" actions={<button>导出已确认资料</button>}
    head={<PositioningPanelHead title="我的定位分析" status="整体规划 · 第 1 步进行中 · 已记 2/6"
      steps={<PositioningStepStrip thin selectedId="a" steps={[{ id: 'a', title: '了解你', valid: false }]}/>}/>}><p>清单</p></PositioningResultPanel>);
  expect(html.indexOf('<h1>我的定位分析</h1>')).toBeLessThan(html.indexOf('定位步骤'));
  expect(html.indexOf('定位步骤')).toBeLessThan(html.indexOf('<h2>定位清单</h2>'));
  expect(html.indexOf('<h2>定位清单</h2>')).toBeLessThan(html.indexOf('导出已确认资料'));
  expect(html).toContain('整体规划 · 第 1 步进行中 · 已记 2/6');
  expect(html).toContain('工作信息');
  expect(renderToStaticMarkup(<PositioningResultPanel subtitle="s"><p/></PositioningResultPanel>)).not.toContain('导出');
});

it('renders the phone row with the step and the 清单 count', () => {
  const html = renderToStaticMarkup(<PositioningPhoneBar title="我的定位分析" step="第 1 步 了解你 · 进行中" count="2/6" onChecklist={() => {}}/>);
  expect(html).toContain('第 1 步 了解你 · 进行中');
  expect(html).toMatch(/清单<small>2\/6<\/small>/);
});

it('counts the fields that hold something, an unsaved edit included', () => {
  const info = { schema: [{ id: 'a' }, { id: 'b' }, { id: 'c' }], values: { a: { value: '有' }, b: { value: '  ' } } };
  expect(recordedCount(info, undefined)).toBe('1/3');
  expect(recordedCount(info, { c: { value: '刚填' } })).toBe('2/3');
  expect(recordedCount(info, { a: { value: '' } })).toBe('0/3');
  expect(recordedCount(undefined, undefined)).toBe('');
});
