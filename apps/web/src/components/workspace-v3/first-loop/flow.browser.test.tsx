/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
import { createRequire } from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { chromium, expect as check, type Browser, type Page } from '@playwright/test';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { openTab, ORIGIN } from '../__tests__/workspace-test-harness';

// One second of solid green, silent, made with ffmpeg color=c=green:s=80x80:d=1:r=3.
const video = Buffer.from('GkXfo59ChoEBQveBAULygQRC84EIQoKEd2VibUKHgQJChYECGFOAZwEAAAAAAAJIEU2bdLpNu4tTq4QVSalmU6yBoU27i1OrhBZUrmtTrIHWTbuMU6uEElTDZ1OsggEyTbuMU6uEHFO7a1OsggIy7AEAAAAAAABZAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAVSalmsCrXsYMPQkBNgIxMYXZmNjMuMS4xMDJXQYxMYXZmNjMuMS4xMDJEiYhAj0AAAAAAABZUrmvXrgEAAAAAAABO14EBc8WIGMr1igqW6e2cgQAitZyDdW5kiIEAhoVWX1ZQOIOBASPjg4QT3kNV4JCwgVC6gVCagQJVsIRVuYEBVe6BAOwBAAAAAAAAAgAAElTDZ/pzc59jwIBnyJlFo4dFTkNPREVSRIeMTGF2ZjYzLjEuMTAyc3PVY8CLY8WIGMr1igqW6e1nyKBFo4dFTkNPREVSRIeTTGF2YzYzLjEuMTAyIGxpYnZweGfIoUWjiERVUkFUSU9ORIeTMDA6MDA6MDEuMDAwMDAwMDAwAB9DtnX854EAo8eBAACAUAQAnQEqUABQAABHCIWFiIWEiAICAnWqA/gD+gIG8mzT6hw4cOHDhw4b8AD+/W7z/+K1h1nF/4rf/9Nk8VeM/+mLAKOWgQFNANEBAAUQrAAYABhYL/QACIjAAKOWgQKbANEBAAUQrAAYABhYL/QACIjAABxTu2uRu4+zgQC3iveBAfGCAbHwgQM=', 'base64');
let browser: Browser;
let html: string;

beforeAll(async () => {
  const require = createRequire(import.meta.url);
  const { build } = await import(pathToFileURL(createRequire(require.resolve('vitest/package.json')).resolve('vite')).href);
  const entry = fileURLToPath(new URL('./example.js', import.meta.url));
  const stubs: Record<string, string> = {
    'next/dynamic': 'export default () => props => window.renderFlow(props)',
    'next/navigation': "export function notFound() { throw new Error('NOT_FOUND') }",
    '@/components/opc/signed-in-shell': 'export const SignedInShell = () => null',
    '@/trpc/client': 'export const trpc = {firstLoop:{access:{useQuery: (...args) => window.useAccess(...args)}}}',
  };
  const bundle = await build({
    configFile: false, logLevel: 'silent', oxc: { jsx: { runtime: 'automatic' } },
    define: { 'process.env': '({})', 'process.env.NODE_ENV': JSON.stringify('development') },
    resolve: { alias: { '@': fileURLToPath(new URL('../../../', import.meta.url)) } },
    plugins: [{ name: 'exercise', enforce: 'pre', resolveId(name: string) {
      if (name === entry) return entry;
      const stub = Object.keys(stubs).find(k => name === k || (k.startsWith('@/') && name.endsWith(k.slice(1))));
      if (stub) return '\0' + stub;
    }, load: (name: string) => name === entry ? `
        import { createRoot } from 'react-dom/client'; import { createElement, Component, useEffect } from 'react';
        import { QueryClient, QueryClientProvider, useQuery } from '@tanstack/react-query';
        import { Flow } from './flow';
        import { FirstLoopGate } from './gate';
        window.renderFlow = props => createElement(Flow, props);
        const client = new QueryClient();
        const queryKey = ['access'];
        let status = 200;
        window.useAccess = (_, options) => {
          const result = useQuery({ ...options, retry: false, queryKey, queryFn: async () => {
            if (!status) throw new Error('offline');
            if (status === 204) return null;
            if (status !== 200) throw { meta: { response: { status } } };
            return { actor: location.search || 'u1' };
          } });
          useEffect(() => {
            if (!result.isFetching) document.body.dataset.access = String(status);
          }, [result.error, result.dataUpdatedAt, result.isFetching]);
          return result;
        };
        window.refresh = code => { status = code; return client.refetchQueries({ queryKey }) };
        class Boundary extends Component {
          state = {};
          static getDerivedStateFromError(error) { return { error } }
          render() { return this.state.error ? this.state.error.message : this.props.children; }
        }
        createRoot(document.getElementById('root')).render(createElement(QueryClientProvider, { client },
          createElement(Boundary, null, createElement(FirstLoopGate))));
      ` : stubs[name.slice(1)] }],
    build: { write: false, minify: false, cssCodeSplit: false, lib: { entry, name:'Exercise', formats:['iife'] } },
  });
  const files: { type: string; code?: string; source?: string }[] = (Array.isArray(bundle) ? bundle[0] : bundle).output;
  const css = files.filter(f => f.type === 'asset').map(f => f.source).join('');
  const js = files.find(f => f.type === 'chunk')!.code!;
  html = '<!doctype html><html lang="zh"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">'
    + '<style>*{box-sizing:border-box}body{margin:0}' + css + '</style><body><div id="root"></div><script>'
    + js.replaceAll('</script', '<\\/script') + '</script></body></html>';
  browser = await chromium.launch({ headless: true });
}, 60000);
afterAll(async () => { await browser?.close(); });

it.each([390, 1280])('recovers the simulation and respects the decision at width %i', async width => {
  const { page, close, errors } = await openTab(browser, html, { width, touch: width < 500 });
  const button = (name: string) => page.getByRole('button', { name, exact: true });
  const click = (name: string) => button(name).click({ timeout: 10000 });
  const visible = (text: string) => check(page.getByText(text, { exact: false }).first()).toBeVisible();
  const path = ORIGIN + '/app/workspace/first-loop';
  try {
    await page.goto(path);
    await click('用这个选题');
    await page.locator('[name="cover"]').fill('成品切面');
    await page.locator('[name="caption"]').fill('三个技巧');
    await click('确认包装');
    const script = page.locator('[name="script"]');
    await script.fill('第一版先展示结果');
    await click('保存稿子');
    const file = page.locator('[type=file]');
    await file.setInputFiles({name:'broken.mp4',mimeType:'video/mp4',buffer:Buffer.from('bad')});
    await visible('视频无法播放');
    await file.setInputFiles({name:'example.webm',mimeType:'video/webm',buffer:video});
    const caption = page.locator('form').filter({ has: page.locator('[name=caption]') });
    await caption.locator('textarea').fill('未保存的简介');
    await click('绑定到当前稿子');
    await visible('请先保存或放弃');
    await check(button('绑定到当前稿子')).toBeEnabled();
    await check(page.getByLabel('自录成片预览')).toHaveJSProperty('videoWidth', 80);
    await caption.getByText('放弃编辑').click();
    if (width > 500) {
      // Fail the next browser write after the UI has accepted the selection.
      await page.evaluate(() => {
        const original = IDBObjectStore.prototype.put;
        IDBObjectStore.prototype.put = function (...args) {
          IDBObjectStore.prototype.put = original;
          const request = original.apply(this, args);
          this.transaction.abort();
          return request;
        };
      });
      await click('绑定到当前稿子');
      await check(page.getByRole('alert')).toBeVisible();
      await check(button('绑定到当前稿子')).toBeEnabled();
    }
    await click('绑定到当前稿子');
    await check(button('绑定到当前稿子')).toHaveCount(0);
    await click('预览模拟发布');
    await click('返回修改');
    await click('预览模拟发布');
    await click('确认模拟发布');
    await visible('首个回执超时');
    await page.reload();
    await visible('模拟成功 · 1 帖');
    await check(script).toHaveValue('第一版先展示结果');
    await check(page.getByLabel('自录成片预览')).toHaveJSProperty('videoWidth',80);
    await click('重放同一回执');
    await visible('播放量等待回传');
    await click('模拟数据回传');
    await visible('还差 740');
    await visible('收藏 未提供');
    await click('开始模拟复盘');
    await visible('未看成片');
    await click('重试模拟观看');
    await visible('模拟观看成功');
    if (process.env.LOOP_SHOTS) await page.screenshot({ path: process.env.LOOP_SHOTS + '/' + width + '.png' });
    await script.fill('改过的文稿');
    await click('保存稿子');
    await visible('成片对应旧稿');
    await click('成片就是现在这一版');
    await visible('已绑定当前稿子');
    await page.reload();
    await visible('已绑定当前稿子');
    await check(script).toHaveValue('改过的文稿');
    await page.locator('summary').filter({ hasText: '查看锁定版' }).click();
    await check(page.locator('pre')).toHaveText('第一版先展示结果');
    await click('预览第二条');
    await click(width < 500 ? '不采纳' : '确认采纳');
    await click('打开第二条');
    await visible('第二条 · 阿宁');
    await page.reload();
    await visible('第二条 · 阿宁');
    await check(page.locator('aside')).toHaveCount(width < 500 ? 0 : 1);
    if (width > 500) await visible('来自第一条');
    await check(page.locator('[name=topic]')).toHaveValue('出炉后别急着脱模');
    await click('用这个选题');
    await page.locator('[name=cover]').fill('出炉照');
    await page.locator('[name=caption]').fill('注意事项');
    await click('确认包装');
    await check(script).toBeEditable();
    await check(page.getByText('开头先呈现结果', { exact: false })).toHaveCount(0);
    await check(page.locator('aside')).toHaveCount(width < 500 ? 0 : 1);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    await page.goto(path + '?another');
    await check(button('用这个选题')).toBeVisible();
    expect(errors).toEqual([]);
  } finally { await close(); }
}, 30000);

const refreshAccess = (page: Page, status: number) => page.evaluate(code =>
  (window as unknown as { refresh: (s: number) => Promise<void> }).refresh(code), status);

it.each([401, 403])('closes the mounted editor on an explicit %i', async status => {
  const { page, close } = await openTab(browser, html);
  try {
    await page.goto(ORIGIN + '/app/workspace/first-loop');
    await check(page.getByText('用这个选题')).toBeVisible();
    await refreshAccess(page, status);
    await check(page.getByText('NOT_FOUND')).toBeVisible();
    await check(page.getByText('用这个选题')).toHaveCount(0);
  } finally { await close(); }
});

it('preserves text and an unbound video through access failures, then closes on revocation', async () => {
  const { page, close } = await openTab(browser, html);
  try {
    await page.goto(ORIGIN + '/app/workspace/first-loop');
    await page.getByText('用这个选题').click();
    await page.locator('[name=cover]').fill('封面');
    await page.locator('[name=caption]').fill('简介');
    await page.getByRole('button', { name: '确认包装', exact: true }).click();
    const script = page.locator('[name=script]');
    await script.fill('原稿');
    await page.getByText('保存稿子').click();
    await page.locator('[type=file]').setInputFiles({ name: 'sample.webm', mimeType: 'video/webm', buffer: video });
    const bind = page.getByText('绑定到当前稿子');
    await check(bind).toBeEnabled();
    await script.fill('还没保存');
    for (const status of [429, 503, 0, 200]) {
      await refreshAccess(page, status);
      await check(page.locator('body')).toHaveAttribute('data-access', String(status));
      await check(script).toHaveValue('还没保存');
      await check(bind).toBeEnabled();
      await check(page.getByLabel('自录成片预览')).toHaveJSProperty('videoWidth', 80);
    }
    await page.locator('form').filter({ has: script }).getByText('放弃编辑').click();
    await bind.click();
    await check(page.getByText('已绑定当前稿子', { exact: false })).toBeVisible();
    await refreshAccess(page, 204);
    await check(page.getByText('NOT_FOUND')).toBeVisible();
    await check(script).toHaveCount(0);
  } finally { await close(); }
}, 20000);

it('protects concurrent edits and never overwrites the newer tab', async () => {
  const { page, close } = await openTab(browser, html);
  const other = await page.context().newPage();
  const path = ORIGIN + '/app/workspace/first-loop';
  try {
    await page.goto(path);
    await other.route('**/*', r => r.fulfill({contentType:'text/html',body:html}));
    await other.goto(path);
    await check(other.getByText('用这个选题')).toBeVisible();
    await page.locator('[name=topic]').fill('保留我先写的');
    await page.getByText('用这个选题').click();
    await check(page.locator('[name=cover]')).toBeVisible();
    await other.locator('[name=topic]').fill('还没保存的内容');
    await other.getByText('用这个选题').click();
    await check(other.getByRole('alert')).toContainText('另一页已修改');
    await check(other.locator('[name=topic]')).toHaveValue('还没保存的内容');
    expect(await other.evaluate(() => !window.dispatchEvent(new Event('beforeunload', { cancelable: true })))).toBe(true);
    await other.getByText('放弃编辑').click();
    expect(await other.evaluate(() => window.dispatchEvent(new Event('beforeunload', { cancelable: true })))).toBe(true);
    await other.reload();
    await check(other.locator('[name=topic]')).toHaveValue('保留我先写的');
  } finally { await close(); }
}, 15000);

it('allows reverting a topic by hand or reset before saving the script', async () => {
  const { page, close } = await openTab(browser, html);
  try {
    await page.goto(ORIGIN + '/app/workspace/first-loop');
    await page.getByText('用这个选题').click();
    await page.locator('[name=cover]').fill('封面');
    await page.locator('[name=caption]').fill('简介');
    await page.getByRole('button', { name: '确认包装', exact: true }).click();
    const topic = page.locator('[name=topic]');
    const original = await topic.inputValue();
    const script = page.locator('[name=script]');
    await topic.fill('另一个题目');
    await page.locator('form').filter({ has: topic }).getByText('放弃编辑').click();
    await check(topic).toHaveValue(original);
    await topic.fill(original + '字');
    await topic.press('End');
    await topic.press('Backspace');
    await script.fill('保留脚本');
    await page.getByText('保存稿子').click();
    await check(page.locator('[type=file]')).toBeVisible();
    expect(await page.evaluate(() => window.dispatchEvent(new Event('beforeunload', { cancelable: true })))).toBe(true);
    await page.reload();
    await check(script).toHaveValue('保留脚本');
  } finally { await close(); }
}, 15000);
