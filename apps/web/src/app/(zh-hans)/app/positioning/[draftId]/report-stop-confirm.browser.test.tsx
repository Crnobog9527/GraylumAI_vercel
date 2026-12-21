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
    const params=new URLSearchParams(location.search);
    const existing={projectId:'channel',revision:2,uiRevision:1,platform:'youtube',name:'周末会计'};
    const choices=params.has('failure')?undefined:params.has('new')?{accounts:[],taken:[]}:
      {accounts:[existing],taken:['youtube'],bound:params.has('bound')?'channel':null};
    const doc={body:'## 结论\\n完整报告正文',revision:1,bodyHash:'a'.repeat(64),candidate:true,choices};
    export function useSample(body,data){doc.body=body;doc.strategy={data};}
    const query=data=>({useQuery:()=>({data})});
    const utils={runtime:{reportDocument:{setData:(_,value)=>Object.assign(doc,value)}},credits:{getBalance:{invalidate:noop}},
      opc:{library:{invalidate:noop}}};
    export const trpc={useUtils:()=>utils,runtime:{
      choices: { useQuery: () => ({ data: { corePathV2: true }, isSuccess: true, isError: false }) },
      reportAvailable:{useQuery:()=>({data:{enabled:true,priceCredits:500}})},
      reportPreflight:{useQuery:()=>({data:{canGenerate:true},isFetching:false,isError:false})},
      reportDocument:query(doc),reportSave:{useMutation:()=>mutation},
      reportFinalize:{useMutation:()=>({isPending:false,mutateAsync:async req=>{
        window.fixture.requests.push(req);return {...doc,body:doc.body+'\\n\\n## 选题规划\\n第一周',
          finalized:true,destinationId:'channel',version:1,next:{draftId:'draft',sourceVersionId:'published'}};}})},
      resume:{useMutation:()=>mutation}},
      opc:{topicWorkspace:query({bound:params.has('topics')}),accountUiChange:{useMutation:()=>({isPending:false,mutateAsync:async req=>{
        window.fixture.requests.push({named:req});return {};}})},library:{invalidate:noop}},
      fusionReview:{available:query({enabled:!params.has('disabled')}),
        mine:query(params.has('review')?[{reviewId:'review',sourceVersionId:'published',state:params.get('review')}]:[])},
      research:{chooseShortfall:{useMutation:()=>mutation}},user:{getEntitlements:query({allowFusionReview:params.has('gold')})}};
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
          import {ReportEntry,ReportDialog} from ${JSON.stringify(directory + 'report-panel.tsx')};
          import {ReportReader} from '@/components/chat-display/report-view/report-reader';
          import {SAMPLE_REPORT_BODY_WITH_DATA} from '@/components/chat-display/fixtures/report';
          import footer from '@/components/opc/positioning-result.module.css';
          import {useSample} from '@/trpc/client';
          import {parseReportBody} from '@repo/api/src/shared/reportData';
          const data=parseReportBody(SAMPLE_REPORT_BODY_WITH_DATA).data;
          data.data.benchmarks.accounts.forEach((a,i)=>a.metrics={followers:i?7500:18000});
          if(location.search.includes('dialog')) useSample(SAMPLE_REPORT_BODY_WITH_DATA,data);
          function App(){
            if(location.search.includes('account'))return <ReportDialog busy={false} report={{executionId:'execution',
              status:{candidate:true,completeness:'complete',state:'completed',body:'完整报告正文'}}}
              onClose={()=>document.body.dataset.close='yes'} onTopics={()=>document.body.dataset.topics='yes'}/>;
            return location.search === '?reader' ? <main style={{background:'white',color:'#262626',maxWidth:960,margin:'auto',padding:16}}>
            <ReportReader body={SAMPLE_REPORT_BODY_WITH_DATA} data={data}/></main> : <div className={footer.panelFooter}><ReportEntry draftId="draft" sessionId="session" projectId="project" roundId="round"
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

async function open(hold = false, width = 1280, reader = false, scenario = "", duplicateKeys: string[] = []) {
  const page = await browser.newPage({ viewport: { width, height: 900 } });
  const errors: string[] = [];
  page.on('console', message => { if (message.text().includes('two children with the same key')) duplicateKeys.push(message.text()); });
  page.on('pageerror', error => errors.push(error.stack ?? error.message));
  await page.route('**/*', route => route.fulfill({ contentType: 'text/html', body: '<div id="root"></div>' }));
  await page.goto('http://report-stop.test/' + (scenario || (reader ? '?reader' : hold ? '?hold' : '')));
  await page.addScriptTag({ content: 'window.process={env:{NODE_ENV:"development"},browser:true};' });
  await page.addScriptTag({ content: `Object.defineProperty(crypto,'randomUUID',{value:()=>${JSON.stringify(id)}});` });
  await page.addStyleTag({ content: css });
  await page.addScriptTag({ content: code });
  if (reader || scenario) return page;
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

// Owner 2026-12-20 (g-graylum#1193): 定稿 picks the account itself — this positioning's account on the report's platform, else a
// new one named 我的 <平台> 账号 — and asks only to confirm; "换一个" still opens the choice.
for (const width of [1280, 390]) it('files the report under its own account without asking to pick, then waits for an explicit next step at ' + width,
  async () => {
  const create = width === 390;
  const page = await open(false, width, false, create ? '?account&new' : '?account&gold');
  try {
    const ask = page.getByRole('button', { name: '定稿', exact: true });
    await ask.click({ timeout: 5000 });
    const confirm = page.getByRole('dialog', { name: '定稿这份报告？' });
    await ui(confirm).toBeVisible();
    await page.keyboard.press('Escape');
    await ui(confirm).toHaveCount(0);
    await ui(ask).toBeVisible();
    await ask.click();
    const submit = confirm.getByRole('button', { name: '确定定稿' });
    await ui(confirm.getByText(create ? 'YouTube · 我的 YouTube 账号' : 'YouTube · 周末会计')).toBeVisible();
    await ui(confirm.getByLabel('账号名')).toHaveCount(0);
    await ui(submit).toBeEnabled();
    if (create) {
      // 换一个 opens the old choice: a typed account name must be a valid handle.
      await confirm.getByText('换一个').click();
      await confirm.getByLabel('账号名').fill('@wrong');
      await ui(submit).toBeDisabled();
      await confirm.getByLabel('账号名').fill('weekend');
      await ui(submit).toBeEnabled();
      await page.keyboard.press('Escape');
      await ask.click();
      await ui(submit).toBeEnabled();
    }
    if (shots) await page.screenshot({ path: shots + '/confirm-' + width + '.png' });
    await submit.click();
    await ui(page.getByText('报告已存进资料库')).toBeVisible();
    await ui(page.getByText(create ? /YouTube › 我的 YouTube 账号/ : /YouTube › 周末会计/)).toBeVisible();
    const sent = await requests(page) as { target?: { kind: string; account?: string }; named?: { name: string } }[];
    if (create) {
      expect(sent[0].target).toMatchObject({ kind: 'new', platform: 'youtube' });
      expect(sent[0].target!.account).toMatch(/^youtube-[0-9a-z]{1,8}$/);
      expect(sent[1].named).toMatchObject({ accountProjectId: 'channel', expectedRevision: 1, name: '我的 YouTube 账号' });
    } else expect(sent.map(r => r.target)).toEqual([{ kind: 'existing', projectId: 'channel', revision: 2, uiRevision: 1 }]);
    expect(await page.locator('body').getAttribute('data-topics')).toBeNull();
    await ui(page.getByRole('link', { name: '请评审团审阅报告', exact: true })).toHaveCount(create ? 0 : 1);
    const topics = page.getByRole('button', { name: create ? '生成第一周选题' : '生成选题', exact: true });
    await ui(topics).toBeEnabled();
    if (shots) await page.screenshot({ path: shots + '/done-' + width + '.png' });
    await page.getByText('查看报告').click();
    await ui(page.getByText(/报告已定稿，成为正式定位/)).toBeVisible();
    await ui(ask).toHaveCount(0);
    const chapter = page.getByRole('navigation', { name: '报告目录' }).getByRole('button', { name: '选题规划', exact: true });
    await chapter.click({ timeout: 3500 });
    await ui(chapter).toHaveAttribute('aria-current', 'location');
  } finally { await page.close(); }
}, 20000);

for (const state of ['running', 'completed', 'failure', 'disabled']) it('respects binding, feature and progress: ' + state, async () => {
  const page = await open(false, 390, false, '?account&topics&bound&gold&' + state + '&review=' + state);
  try {
    await page.getByRole('button', { name: '定稿', exact: true }).click({ timeout: 5000 });
    const confirm = page.getByRole('dialog', { name: '定稿这份报告？' });
    await ui(confirm.getByRole('combobox')).toHaveCount(0);
    const submit = confirm.getByRole('button', { name: '确定定稿' });
    if (state === 'failure') {
      await ui(submit).toBeDisabled();
      await ui(confirm.getByText('重新读取')).toBeVisible();
      return;
    }
    await submit.click();
    await ui(page.getByText('打开选题对话')).toHaveAttribute('href', '/app/positioning/draft/topics');
    if (state === 'disabled') await ui(page.getByText(/评审/)).toHaveCount(0);
    else await ui(page.getByText(state === 'running' ? '看评审进度' : '看评审结果')).toHaveAttribute('href', '/app/positioning/draft/review/review');
  } finally { await page.close(); }
}, 20000);

for (const width of [390, 1280]) it('keeps the report header and dark final action in view at ' + width, async () => {
  const duplicateKeys: string[] = [];
  const page = await open(false, width, false, '?account&dialog&bound', duplicateKeys);
  try {
    const finish = page.getByRole('button', { name: '定稿', exact: true });
    await ui(page.getByText(/报告会存进资料库里你的 YouTube 账号/)).toBeVisible();
    await ui(finish).toHaveCSS('background-color', 'rgb(38, 38, 38)');
    await ui(page.getByText(/1.8 万.*粉丝|1.8万.*粉丝|18,000 粉丝|18000 粉丝/)).toBeVisible();
    if (shots) await page.screenshot({ path: shots + '/dialog-' + width + '.png' });
    await page.getByRole('button', { name: /展开完整报告/ }).click();
    await page.getByText('导出报告', { exact: true }).scrollIntoViewIfNeeded({ timeout: 5000 });
    await ui(page.getByRole('button', { name: '关闭完整运营策略报告' })).toBeInViewport({ ratio: 1 });
    await ui(finish).toBeInViewport({ ratio: 1 });
    expect(duplicateKeys).toEqual([]);
    await ui(page.locator('td').last()).toHaveCSS('color', 'rgb(38, 38, 38)');
    if (width === 390) {
      const first = page.locator('td:first-child').last();
      expect(await first.evaluate(el => el.clientWidth / parseFloat(getComputedStyle(el).fontSize))).toBeGreaterThan(7);
    }
    if (shots) await page.screenshot({ path: shots + '/bottom-' + width + '.png' });
  } finally { await page.close(); }
}, 20000);
