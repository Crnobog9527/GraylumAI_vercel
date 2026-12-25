/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
import { createRequire } from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { chromium, expect as check, type Browser } from '@playwright/test';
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
  const bundle = await build({
    configFile: false, logLevel: 'silent', oxc: { jsx: { runtime: 'automatic' } },
    define: { 'process.env': '({})', 'process.env.NODE_ENV': JSON.stringify('development') },
    plugins: [{ name: 'exercise', resolveId: (name: string) => name === entry ? entry : undefined,
      load: (name: string) => name === entry ? `
        import { createRoot } from 'react-dom/client'; import { createElement } from 'react';
        import { Flow } from './flow';
        createRoot(document.getElementById('root')).render(createElement(Flow, { actor: location.search || 'u1' }));
      ` : undefined }],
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
    await click('绑定到当前稿子');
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
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    await page.goto(path + '?another');
    await check(button('用这个选题')).toBeVisible();
    expect(errors).toEqual([]);
  } finally { await close(); }
}, 30000);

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
    await other.getByText('用这个选题').click();
    await check(other.getByRole('alert')).toContainText('另一页已修改');
    await other.reload();
    await check(other.locator('[name=topic]')).toHaveValue('保留我先写的');
  } finally { await close(); }
}, 15000);
