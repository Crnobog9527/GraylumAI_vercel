/*
 * Copyright (c) 2026 Grayscale Luminary LLC.
 * All rights reserved.
 * This code is proprietary and confidential.
 */
import { mkdirSync } from 'node:fs';
import tailwind from '@tailwindcss/postcss';
import { createRequire } from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { chromium, expect as ui, type Browser, type Page } from '@playwright/test';
import { afterAll, beforeAll, expect, it } from 'vitest';

let browser: Browser;
let code: string;
let css: string;
const id = '00000000-0000-4000-8000-000000000001';
const shots = process.env.REPORT_PROGRESS_SHOTS;

beforeAll(async () => {
  const require = createRequire(import.meta.url);
  const { build } = await import(pathToFileURL(createRequire(require.resolve('vitest/package.json')).resolve('vite')).href);
  const entry = fileURLToPath(new URL('./__report_stop_fixture__.tsx', import.meta.url));
  const directory = fileURLToPath(new URL('./', import.meta.url));
  // Only the transport is synthetic: the real hook, controller and report dialog handle the answer.
  const transport = `
    const id=${JSON.stringify(id)}, queue=[], hold=new URL(location.href).searchParams.has('hold'); let wake, release, offset=hold?0:4;
    window.fixture={requests:[],defer:false,release(){release?.();release=null;},append(text){queue.push({type:'textDelta',text,offset,rev:1,source:'final'});
      offset+=Array.from(text).length;wake?.();wake=null;}};
    const mutation={isPending:false,mutateAsync:async()=>{}};
    const noop=async()=>{};
    const utils={credits:{getBalance:{invalidate:noop}}};
    export const trpc={useUtils:()=>utils,runtime:{
      choices: { useQuery: () => ({ data: { corePathV2: true }, isSuccess: true, isError: false }) },
      reportAvailable:{useQuery:()=>({data:{enabled:true,priceCredits:500}})},
      reportPreflight:{useQuery:()=>({data:{canGenerate:true},isFetching:false,isError:false})},
      resume:{useMutation:()=>mutation}},
      research:{chooseShortfall:{useMutation:()=>mutation}},user:{getEntitlements:{useQuery:()=>({})}}};
    async function* events(){if(!hold)yield {type:'textDelta',text:'起始正文',offset:0,rev:1,source:'final'};
      while(true){if(!queue.length)await new Promise(resolve=>wake=resolve);yield queue.shift();}}
    const none={data:null};
    // The turn hook is synthetic too: the report's open stream and its stop request are what this test drives (use-turn-report.ts).
    export function useTurnReport(){return {on:true,known:true,server:{kind:'known',executionId:null},status:null,
      refetch:async()=>none,
      events:(body,onOpened)=>{onOpened();return events();},
      stop:async request=>{window.fixture.requests.push(request);
        if(window.fixture.defer)await new Promise(resolve=>release=resolve);
        return {state:request.confirmed?'stopping':'confirmation_required'};}};}`;
  const bundle = await build({
    css: { postcss: { plugins: [tailwind({ base: fileURLToPath(new URL('../../../../../', import.meta.url)) })] } },
    configFile: false, logLevel: 'silent', define: { 'process.env': JSON.stringify({ NODE_ENV: 'development' }) },
    oxc: { jsx: { runtime: 'automatic' } },
    resolve: { alias: {
      '@/trpc/client': '\0report-stop-transport',
      './use-turn-report': '\0report-stop-turn',
      '@/components/fusion-review/JuryEntry': '\0report-stop-jury',
      '@/components/fusion-review/VersionMark': '\0report-stop-marks',
      '@': fileURLToPath(new URL('../../../../../', import.meta.url)),
    } },
    plugins: [{ name: 'report-stop-fixture', enforce: 'pre',
      resolveId(path: string) {
        if (path === entry || path.startsWith('\0report-stop-')) return path;
      },
      load(path: string) {
        if (path === '\0report-stop-transport') return transport;
        if (path === '\0report-stop-turn') return "export {useTurnReport} from '\0report-stop-transport';";
        if (path === '\0report-stop-marks') return 'export const useVersionMarks=()=>({});export const VersionMark=()=>null;';
        if (path === '\0report-stop-jury') return 'export const JuryEntry=()=>null;';
        if (path !== entry) return;
        return `import React from 'react';import {createRoot} from 'react-dom/client';
          import '@/app/globals.css';
          import {ReportEntry} from ${JSON.stringify(directory + 'report-panel.tsx')};
          import {ReportReader} from '@/components/chat-display/report-view/report-reader';
          import {SAMPLE_REPORT_BODY_WITH_DATA} from '@/components/chat-display/fixtures/report';
          import footer from '@/components/opc/positioning-result.module.css';
          function App(){return location.search === '?reader' ? <main style={{background:'white',color:'#262626',maxWidth:960,margin:'auto',padding:16}}>
            <ReportReader body={SAMPLE_REPORT_BODY_WITH_DATA}/></main> : <div className={footer.panelFooter}><ReportEntry draftId="draft" sessionId="session" projectId="project" roundId="round"
            confirmed={true} busy={false} onTopics={()=>{}}/></div>;}
          createRoot(document.getElementById('root')).render(<App/>);`;
      } }],
    build: { write: false, minify: false, cssCodeSplit: false, lib: { entry, name: 'ReportStopTest', formats: ['iife'] } },
  });
  const output = Array.isArray(bundle) ? bundle[0].output : bundle.output;
  code = output.find((item: { type: string }) => item.type === 'chunk').code;
  css = output.find((item: { type: string }) => item.type === 'asset' && (item as {fileName?:string}).fileName?.endsWith('.css'))?.source ?? '';
  if (shots) mkdirSync(shots, { recursive: true });
  browser = await chromium.launch({ headless: true });
}, 30000);
afterAll(async () => { await browser?.close(); }, 30000);

async function open(hold = false, width = 1280, reader = false) {
  const page = await browser.newPage({ viewport: { width, height: 900 } });
  const errors: string[] = [];
  page.on('pageerror', error => errors.push(error.stack ?? error.message));
  await page.route('**/*', route => route.fulfill({ contentType: 'text/html', body: '<div id="root"></div>' }));
  await page.goto('http://report-stop.test/' + (reader ? '?reader' : hold ? '?hold' : ''));
  await page.addScriptTag({ content: 'window.process={env:{NODE_ENV:"development"},browser:true};' });
  await page.addScriptTag({ content: `Object.defineProperty(crypto,'randomUUID',{value:()=>${JSON.stringify(id)}});` });
  await page.addStyleTag({ content: css });
  await page.addScriptTag({ content: code });
  if (reader) return page;
  try {
    // The report starts from the entry: open it, ask for the report, confirm the fixed price.
    await page.getByRole('button', { name: '生成完整报告（500 积分）', exact: true }).click();
    const report = page.getByRole('dialog', { name: '完整运营策略报告', exact: true });
    await report.getByRole('button', { name: '生成完整报告（500 积分）', exact: true }).click();
    await report.getByRole('button', { name: '确认并扣 500 积分', exact: true }).click();
    await ui(report.getByText('正在准备', { exact: true })).toBeVisible();
  }
  catch (error) {
    const body = await page.locator('body').innerText();
    await page.close();
    throw new Error(JSON.stringify({ body, errors, cause: String(error) }));
  }
  return page;
}
const requests = (page: Page) => page.evaluate(() =>
  (window as unknown as { fixture: { requests: Array<Record<string, unknown>> } }).fixture.requests);
const append = (page: Page, text: string) => page.evaluate(text =>
  (window as unknown as { fixture: { append: (text: string) => void } }).fixture.append(text), text);

// The report UI no longer offers stop. The controller and billing RPC retain their dedicated tests.
for (const close of ['button', 'Escape', 'background'] as const) {
  it(`keeps the original stream after closing with ${close}, without sending stop or opening a second order`, async () => {
    const page = await open(false, close === 'background' ? 390 : 1280);
    try {
      const modal = page.getByRole('dialog', { name: '完整运营策略报告', exact: true });
      await ui(page.locator('#root [role=dialog]')).toHaveCount(0);
      await ui(modal.getByRole('button', { name: '停止', exact: true })).toHaveCount(0);
      await append(page, '\n## 一句话结论\n正文');
      await ui(modal).toContainText('已写好 1 / 14 部分');
      if (shots) await page.screenshot({path: `${shots}/writing-${page.viewportSize()!.width}.png`});
      if (close === 'Escape') await page.keyboard.press('Escape');
      else await modal.getByRole('button', { name: close === 'button' ? '关闭完整运营策略报告' : '在后台继续写' }).click();
      await ui(modal).toHaveCount(0);
      await append(page, '\n## 一、你的现状盘点\n正文');
      const entry = page.getByRole('button', { name: '完整运营策略报告（生成中）' });
      await ui(entry).toBeFocused();
      await entry.click();
      await ui(modal).toContainText('已写好 2 / 14 部分');
      await ui(page.getByRole('alertdialog')).toHaveCount(0);
      expect(await requests(page)).toEqual([]);
    } finally { await page.close(); }
  }, 20000);
}
for (const width of [1280,390]) it(`opens the full report from the overview at ${width}`, async () => {
  const page = await open(false, width, true);
  try {
    await ui(page.getByLabel('30 秒看懂')).toBeVisible();
    const expand = page.getByRole('button', {name:/展开完整报告/});
    await ui(expand).toHaveAttribute('aria-expanded','false');
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
    if (shots) await page.screenshot({path: `${shots}/overview-${width}.png`,fullPage:true});
    await expand.click();
    await ui(page.locator('h2').first()).toBeVisible();
    await page.getByRole('button', { name: /完整报告.*收起/ }).click();
    await ui(expand).toHaveAttribute('aria-expanded','false');
  } finally { await page.close(); }
}, 20000);

it('before the first chapter it only announces preparation and never offers stop', async () => {
  const page = await open(true);
  try {
    await append(page, '起始正文');
    await ui(page.getByText('正在准备', { exact: true })).toBeVisible();
    await ui(page.getByRole('button', { name: '停止' })).toHaveCount(0);
    expect(await requests(page)).toEqual([]);
  } finally { await page.close(); }
}, 20000);
