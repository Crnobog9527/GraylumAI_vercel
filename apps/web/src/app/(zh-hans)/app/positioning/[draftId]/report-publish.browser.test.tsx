/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
import { existsSync } from 'node:fs';
import { createRequire } from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { chromium, expect as ui, type Browser } from '@playwright/test';
import { afterAll, beforeAll, expect, it } from 'vitest';

// The real positioning page against an opc.read answer shaped like staging's (R5, #811 acceptance steps 1, 2, 4).
let browser: Browser;
let code: string;
const entry = fileURLToPath(new URL('./__report_publish_fixture__.js', import.meta.url));
const read = (state: 'draft' | 'published', reportGeneration: boolean) => ({
  draftId: 'draft', projectId: 'project', roundId: 'round', sessionId: 'session', mode: 'manual', plans: [], turns: [],
  runtimeMode: 'isolated', report: state === 'published' ? { available: true, version: 1 } : undefined,
  snapshot: { state, currentVersion: state === 'published' ? 1 : 0,
    workflow: { id: 'w', version: 8, kind: 'document', reportGeneration, steps: [{ id: 's', title: '了解你' }] },
    steps: { s: { version: 1, reviewVersion: 0, valid: true } } },
  information: { s: { schema: [{ id: 'a', title: '目标', required: true }],
    values: { a: { value: '已确认目标', status: 'confirmed', nature: 'decision' } } } },
});

beforeAll(async () => {
  const require = createRequire(import.meta.url);
  const { build } = await import(pathToFileURL(createRequire(require.resolve('vitest/package.json')).resolve('vite')).href);
  const positioning = fileURLToPath(new URL('./page.tsx', import.meta.url));
  const client = fileURLToPath(new URL('../../../../../trpc/client.ts', import.meta.url));
  const bundle = await build({ configFile: false, logLevel: 'silent',
    define: { 'process.env.NODE_ENV': JSON.stringify('development') },
    oxc: { jsx: { runtime: 'automatic' } },
    resolve: { alias: { '@': fileURLToPath(new URL('../../../../../', import.meta.url)) } },
    plugins: [{ name: 'report-publish-fixture', enforce: 'pre',
      resolveId(id: string) { if (id === entry || id.endsWith('/lib/supabase') || id === 'next/navigation' || id === 'next/link' ||
          id.endsWith('/components/opc/workspace-frame')) return id; },
      load(id: string) {
        if (id === 'next/navigation') return `export const useRouter=()=>({replace:()=>{},push:()=>{}}); export const useParams=()=>({draftId:'draft'});
          export const usePathname=()=>'/app/positioning/draft'; export const useSearchParams=()=>new URLSearchParams();`;
        if (id === 'next/link') return `import React from 'react'; export default function Link(p){return React.createElement('a',p)}`;
        if (id.endsWith('/components/opc/workspace-frame')) return `import React from 'react';
          export function WorkspaceFrame(p){return React.createElement('div',null,p.children,p.rightOpen===false?null:p.right)}`;
        if (id.endsWith('/lib/supabase')) return `export const createClient=()=>({auth:{
          getSession:async()=>({data:{session:{user:{id:'synthetic-user'}}},error:null}),
          onAuthStateChange:cb=>{cb('INITIAL_SESSION',{user:{id:'synthetic-user'}});return {data:{subscription:{unsubscribe(){}}}}}}});`;
        if (id !== entry) return;
        return `import React from 'react'; import {createRoot} from 'react-dom/client';
          import {QueryClient,QueryClientProvider} from '@tanstack/react-query';
          import {httpLink} from '@trpc/client'; import {trpc} from ${JSON.stringify(client)};
          import PositioningDraft from ${JSON.stringify(positioning)};
          const queryClient=new QueryClient({defaultOptions:{queries:{retry:false}}});
          const client=trpc.createClient({links:[httpLink({url:'http://report.test/api/trpc'})]});
          createRoot(document.getElementById('root')).render(React.createElement(trpc.Provider,{client,queryClient},
            React.createElement(QueryClientProvider,{client:queryClient},React.createElement(React.Suspense,{fallback:'加载'},
              React.createElement(PositioningDraft,{params:Promise.resolve({draftId:'draft'})})))));`;
      } }],
    build: { write: false, minify: false, lib: { entry, name: 'ReportPublishTest', formats: ['iife'] } },
  });
  const output = Array.isArray(bundle) ? bundle[0].output : bundle.output;
  code = output.find((item: { type: string }) => item.type === 'chunk').code;
  const chrome = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
  browser = await chromium.launch({ executablePath: !process.env.REPORT_BUNDLED_CHROMIUM && existsSync(chrome) ? chrome : undefined, headless: true });
}, 30000);
afterAll(async () => { await browser?.close(); });

for (const state of ['draft', 'published'] as const) for (const reportGeneration of [true, false]) {
  it(`${reportGeneration ? 'hides' : 'keeps'} the old 「确认正式定位」 for a ${state} ${reportGeneration ? 'report' : 'legacy'} flow`, async () => {
    const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
    const errors: string[] = [];
    page.on('pageerror', error => errors.push(error.message));
    try {
      await page.route('**/*', async route => {
        const path = new URL(route.request().url()).pathname;
        if (path === '/') return route.fulfill({ contentType: 'text/html', body: '<div id="root"></div>' });
      if (path === '/api/turn/report') return route.fulfill({ contentType: 'application/json', body: JSON.stringify({ report: null }) });
        if (path === '/api/turn/report') return route.fulfill({ contentType: 'application/json', body: JSON.stringify({ report: null }) });
        const result = path.endsWith('/opc.read') ? read(state, reportGeneration) : path.endsWith('/runtime.view') ? { executions: [] }
          : path.endsWith('/opc.businesses') ? [] : path.endsWith('/opc.list') ? { drafts: [] } : path.endsWith('/opc.library') ? { businesses: [] }
            : path.endsWith('/opc.capturePending') ? { processed: [] } : path.endsWith('/runtime.reportAvailable') ? { enabled: true, priceCredits: 500 }
              // Too few benchmarks for a new report: a draft offers 继续找对标, a published round never does (2188 validation).
              : path.endsWith('/runtime.reportPreflight') ? { rounds: 1, qualified: 0, card: null, required: 3, canGenerate: false } : {};
        await route.fulfill({ contentType: 'application/json', body: JSON.stringify({ result: { data: result } }) });
      });
      await page.goto('http://report.test/');
      await page.addScriptTag({ content: code });
      // Owner 2026-12-20 (g-graylum#1182): a published page keeps the 下一步 card in the conversation; the footer no longer repeats it.
      const footer = state === 'published' ? page.getByRole('region', { name: '下一步' }).getByRole('heading', { name: '定位已定稿' })
        : page.getByText(reportGeneration ? '所有步骤确认后生成完整报告' : '确认后保存为正式定位；生成选题将在下一步单独确认。');
      await ui(footer).toBeVisible({ timeout: 5000 });
      await page.waitForLoadState('networkidle');
      expect(await page.getByRole('button', { name: '确认正式定位' }).count()).toBe(reportGeneration ? 0 : 1);
      if (state === 'published') {
        await ui(page.getByRole('region', { name: '下一步' }).getByRole('heading', { name: '定位已定稿' })).toBeVisible();
        await page.waitForLoadState('networkidle');
        expect(await page.getByRole('button', { name: /修订定位|继续生成第一周选题|导出已确认资料|继续找对标/ }).count()).toBe(0);
        // Only the card leads to the library; neither 下一步 nor 继续下一步 nor the card's old 查看报告 is left (g-graylum#1182).
        expect(await page.getByRole('link', { name: '去资料库修改定位' }).evaluateAll(links => links.map(link => link.getAttribute('href'))))
          .toEqual(['/app/library']);
        expect(await page.getByRole('button', { name: /^(下一步|继续下一步|查看报告)$/ }).count()).toBe(0);
      }
      expect(errors).toEqual([]);
    } finally { await page.close(); }
  }, 20000);
}

// #1079/#1003: a jury adoption published a new round; the report execution stays in the first round (the turn read finds none).
it('opens the saved formal report of an adopted version with its chapter list, never 「生成完整报告」', async () => {
  const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
  const errors: string[] = [];
  page.on('pageerror', error => errors.push(error.message));
  const adopted = { ...read('published', true), report: { available: true, version: 3, id: '370a4dae-6ebd-4e45-8a27-dbb2db6b0e4f',
    report: { generatedReport: { body: '## 结论\n采用后的结论正文\n\n## 第一章 定位\n定位内容\n\n## 第二章 内容\n内容规划' } } } };
  try {
    await page.route('**/*', async route => {
      const path = new URL(route.request().url()).pathname;
      if (path === '/') return route.fulfill({ contentType: 'text/html', body: '<div id="root"></div>' });
      const result = path.endsWith('/opc.read') ? adopted : path.endsWith('/runtime.view') ? { executions: [] }
        : path.endsWith('/runtime.reportAvailable') ? { enabled: true, priceCredits: 500 }
          : path.endsWith('/opc.businesses') ? [] : path.endsWith('/opc.list') ? { drafts: [] } : path.endsWith('/opc.library') ? { businesses: [] }
            : path.endsWith('/opc.capturePending') ? { processed: [] } : {};
      await route.fulfill({ contentType: 'application/json', body: JSON.stringify({ result: { data: result } }) });
    });
    await page.goto('http://report.test/');
    await page.addScriptTag({ content: code });
    // The footer's single 查看完整报告 opens the saved report (Owner 2026-12-20, g-graylum#1182).
    await page.getByRole('button', { name: '查看完整报告', exact: true }).click({ timeout: 5000 });
    const dialog = page.getByRole('dialog', { name: '完整运营策略报告' });
    await ui(dialog.getByText('采用后的结论正文')).toBeVisible();
    await ui(dialog.getByRole('navigation')).toContainText('第二章 内容');
    expect(await page.getByRole('button', { name: '生成完整报告' }).count()).toBe(0);
    expect(errors).toEqual([]);
  } finally { await page.close(); }
}, 20000);

// T-247 #28 review: with the footer's JuryEntry gone, the 下一步 card itself starts a review (its price card), not a link back here.
it('starts the jury from the 下一步 card of a published report for a member with the jury', async () => {
  const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
  const errors: string[] = [];
  page.on('pageerror', error => errors.push(error.message));
  const published = { ...read('published', true), report: { available: true, version: 1, id: '370a4dae-6ebd-4e45-8a27-dbb2db6b0e4f' } };
  try {
    await page.route('**/*', async route => {
      const path = new URL(route.request().url()).pathname;
      if (path === '/') return route.fulfill({ contentType: 'text/html', body: '<div id="root"></div>' });
      if (path === '/api/turn/report') return route.fulfill({ contentType: 'application/json', body: JSON.stringify({ report: null }) });
      if (path === '/api/turn/estimate') return route.fulfill({ contentType: 'application/json', body: JSON.stringify({ estimateCredits: 300 }) });
      const result = path.endsWith('/opc.read') ? published : path.endsWith('/runtime.view') ? { executions: [] }
        : path.endsWith('/fusionReview.available') ? { enabled: true } : path.endsWith('/user.getEntitlements') ? { allowFusionReview: true }
          : path.endsWith('/fusionReview.mine') ? [] : path.endsWith('/opc.topicWorkspace') ? { bound: false }
            : path.endsWith('/opc.businesses') ? [] : path.endsWith('/opc.list') ? { drafts: [] } : path.endsWith('/opc.library') ? { businesses: [] }
              : path.endsWith('/opc.capturePending') ? { processed: [] } : path.endsWith('/runtime.reportAvailable') ? { enabled: true, priceCredits: 500 } : null;
      await route.fulfill({ contentType: 'application/json', body: JSON.stringify({ result: { data: result } }) });
    });
    await page.goto('http://report.test/');
    await page.addScriptTag({ content: code });
    const card = page.getByRole('region', { name: '下一步' });
    await card.getByRole('button', { name: '请评审团审阅报告' }).click({ timeout: 5000 });
    await ui(card.getByRole('region', { name: '评审团' })).toBeVisible();
    expect(await card.getByRole('link', { name: '请评审团审阅报告' }).count()).toBe(0);
    expect(errors).toEqual([]);
  } finally { await page.close(); }
}, 20000);

// T-247 #28 review: a review paid for before a downgrade stays reachable from the 下一步 card; no new start is offered.
it('keeps a paid review reachable from the 下一步 card after a downgrade', async () => {
  const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
  const errors: string[] = [];
  page.on('pageerror', error => errors.push(error.message));
  const published = { ...read('published', true), report: { available: true, version: 1, id: '370a4dae-6ebd-4e45-8a27-dbb2db6b0e4f' } };
  const review = { reviewId: '5d0f3c1e-1a2b-4c3d-8e4f-000000000001', state: 'completed', awaitingChoice: true,
    sourceVersionId: '370a4dae-6ebd-4e45-8a27-dbb2db6b0e4f' };
  try {
    await page.route('**/*', async route => {
      const path = new URL(route.request().url()).pathname;
      if (path === '/') return route.fulfill({ contentType: 'text/html', body: '<div id="root"></div>' });
      if (path === '/api/turn/report') return route.fulfill({ contentType: 'application/json', body: JSON.stringify({ report: null }) });
      const result = path.endsWith('/opc.read') ? published : path.endsWith('/runtime.view') ? { executions: [] }
        : path.endsWith('/fusionReview.available') ? { enabled: true } : path.endsWith('/user.getEntitlements') ? { allowFusionReview: false }
          : path.endsWith('/fusionReview.mine') ? [review] : path.endsWith('/opc.topicWorkspace') ? { bound: false }
            : path.endsWith('/opc.businesses') ? [] : path.endsWith('/opc.list') ? { drafts: [] } : path.endsWith('/opc.library') ? { businesses: [] }
              : path.endsWith('/opc.capturePending') ? { processed: [] } : path.endsWith('/runtime.reportAvailable') ? { enabled: true, priceCredits: 500 } : null;
      await route.fulfill({ contentType: 'application/json', body: JSON.stringify({ result: { data: result } }) });
    });
    await page.goto('http://report.test/');
    await page.addScriptTag({ content: code });
    const card = page.getByRole('region', { name: '下一步' });
    await ui(card.getByRole('link', { name: '评审完成，去逐章选择' })).toBeVisible({ timeout: 5000 });
    expect(await card.getByRole('link', { name: '评审完成，去逐章选择' }).getAttribute('href')).toContain(review.reviewId);
    expect(await card.getByText('请评审团审阅报告').count()).toBe(0);
    await ui(card.getByRole('button', { name: '生成第一周选题' })).toBeVisible();
    expect(errors).toEqual([]);
  } finally { await page.close(); }
}, 20000);

// T-247 #28 review: an ended review of this version (here a failed one) keeps a new start in the card, with its result beside it.
it('offers a new review next to an ended one of the same version', async () => {
  const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
  const errors: string[] = [];
  page.on('pageerror', error => errors.push(error.message));
  const versionId = '370a4dae-6ebd-4e45-8a27-dbb2db6b0e4f';
  const published = { ...read('published', true), report: { available: true, version: 1, id: versionId } };
  const review = { reviewId: '5d0f3c1e-1a2b-4c3d-8e4f-000000000002', state: 'revision_failed', awaitingChoice: false, sourceVersionId: versionId };
  try {
    await page.route('**/*', async route => {
      const path = new URL(route.request().url()).pathname;
      if (path === '/') return route.fulfill({ contentType: 'text/html', body: '<div id="root"></div>' });
      if (path === '/api/turn/report') return route.fulfill({ contentType: 'application/json', body: JSON.stringify({ report: null }) });
      const result = path.endsWith('/opc.read') ? published : path.endsWith('/runtime.view') ? { executions: [] }
        : path.endsWith('/fusionReview.available') ? { enabled: true } : path.endsWith('/user.getEntitlements') ? { allowFusionReview: true }
          : path.endsWith('/fusionReview.mine') ? [review] : path.endsWith('/opc.topicWorkspace') ? { bound: false }
            : path.endsWith('/opc.businesses') ? [] : path.endsWith('/opc.list') ? { drafts: [] } : path.endsWith('/opc.library') ? { businesses: [] }
              : path.endsWith('/opc.capturePending') ? { processed: [] } : path.endsWith('/runtime.reportAvailable') ? { enabled: true, priceCredits: 500 } : null;
      await route.fulfill({ contentType: 'application/json', body: JSON.stringify({ result: { data: result } }) });
    });
    await page.goto('http://report.test/');
    await page.addScriptTag({ content: code });
    const card = page.getByRole('region', { name: '下一步' });
    await ui(card.getByRole('button', { name: '请评审团审阅报告' })).toBeVisible({ timeout: 5000 });
    await ui(card.getByRole('link', { name: '查看上次评审 →' })).toBeVisible();
    expect(errors).toEqual([]);
  } finally { await page.close(); }
}, 20000);

it.each(['normal', 'interrupted', 'midnight', 'offline', 'stale-positioning'])('only the current finalized brand can save and reopen a plan (%s)', async scenario => {
  const interrupted = scenario === 'interrupted', midnight = scenario === 'midnight';
  const page = await browser.newPage({ viewport: { width: interrupted ? 390 : 1280, height: 850 }, timezoneId: 'Asia/Shanghai' });
  let failRead = false;
  const attempts: string[] = [];
  const version = crypto.randomUUID(), businessId = crypto.randomUUID(), stageId = crypto.randomUUID();
  const data = { platforms: [{ role: 'main', platform: 'Instagram' }], topics: [{ title: '开箱' }], content: { pillars: ['场景'] } };
  const published = { ...read('published', true), report: { available: true, id: version, report: { generatedReport: { data: { data } } } } };
  const brand = { name: '示例品牌', businessId, drafts: [{ draftId: 'draft' }], currentSourceVersionId: version, isArchived: false };
  let member = false, current = false;
  const writes: string[] = [];
  const snapshot: Record<string, unknown> = { asOf: '2026-12-26T05:00:00Z', businessId, stage: null, goals: [], slots: [] };
  try {
    await page.route('**/*', async route => {
      const path = new URL(route.request().url()).pathname;
      if (path === '/') return route.fulfill({ contentType: 'text/html', body: '<div id="root"></div>' });
      if (path === '/api/turn/report') return route.fulfill({ json: { report: null } });
      const op = path.split('/').at(-1)!;
      const input = route.request().postDataJSON();
      if (failRead && op === 'growth.summary') {
        failRead = false;
        return route.abort();
      }
      if (op === 'growth.acceptGoals') {
        attempts.push(input.requestId);
        if (scenario === 'stale-positioning') return route.fulfill({
          status: 409, json: { error: { message: 'GROWTH_POSITIONING_REQUIRED', code: -32009, data: { code: 'CONFLICT' } } },
        });
        if (interrupted && attempts.length === 1) {
          snapshot.asOf = '2026-12-28T05:00:00Z';
          return route.abort();
        }
        expect(input.stage.startsOn).toBe(interrupted ? '2026-12-28' : midnight ? '2026-12-27' : '2026-12-26');
        expect(input.goals[0].weeks.reduce((sum: number, n: number) => sum + n, 0)).toBe(9000);
        writes.push(op);
        expect(input.businessId).toBe(businessId);
        expect(input.goals[0].positioningVersionId).toBe(version);
        snapshot.stage = { ...input.stage, id: stageId, revision: 1, planRevision: 0 };
        snapshot.goals = [{ ...input.goals[0], version: 1 }];
        if (interrupted) return route.abort(); // Stored but the reply never arrived.
      }
      if (op === 'growth.saveSlots') {
        writes.push(op);
        expect(input.stageId).toBe(stageId);
        expect(input.changes).toHaveLength(midnight ? 11 : 12);
        if (midnight) expect(input.changes[0].slot.plannedOn).toBe('2026-12-30');
        expect(input.changes[0].slot.title).toBe('开箱');
        snapshot.stage = { ...snapshot.stage as object, planRevision: 1 };
        snapshot.slots = input.changes.map((c: {slot: object}) => c.slot);
        if (interrupted) return route.abort();
      }
      const answers: Record<string, unknown> = {
        'workspaceV3.access': { enabled: true }, 'opc.read': published, 'runtime.view': { executions: [] },
        'user.getEntitlements': { level: member ? 'gold' : 'free' }, 'opc.topicWorkspace': { bound: false },
        'opc.businesses': [current ? brand : { ...brand, currentSourceVersionId: null }], 'opc.list': { drafts: [] },
        'opc.library': { businesses: [] }, 'opc.capturePending': { processed: [] }, 'fusionReview.available': { enabled: false },
        'growth.summary': snapshot, 'growth.acceptGoals': { stageId }, 'growth.saveSlots': { revision: 1 },
      };
      await route.fulfill({ json: { result: { data: answers[op] ?? null } } });
    });
    const click = (name: string) => page.getByRole('button', { name, exact: true }).click({ timeout: 5000 });
    const open = async () => {
      // Saving uses crypto.randomUUID, which requires a secure origin.
      await page.goto('https://report.test/');
      await page.addScriptTag({ content: code.replaceAll('http://report.test/', 'https://report.test/') });
      await click('查看首月目标和计划');
    };
    await open();
    await ui(page.getByText('请打开当前品牌最新定稿的报告。')).toBeVisible();
    current = true;
    await open();
    await ui(page.getByText('订阅后可启用首月目标和计划。')).toBeVisible();
    member = true;
    await open();
    expect(writes).toEqual([]);
    const amount = page.getByLabel('四周播放目标');
    await amount.fill('9000');
    if (scenario === 'stale-positioning') {
      await click('确认目标，预览计划');
      await ui(page.getByText(/这份定位已更新或已被收回/)).toBeInViewport();
      await ui(page.getByRole('link', { name: '核对当前品牌的最新定稿' }))
        .toHaveAttribute('href', '/app/workspace?business=' + businessId + '&tab=goals&platform=all');
      await ui(page.getByRole('button', { name: '确认目标，预览计划' })).toHaveCount(0);
      expect(attempts).toHaveLength(1);
      expect(writes).toEqual([]);
      return;
    }
    if (scenario === 'offline') {
      failRead = true;
      await click('确认目标，预览计划');
      await ui(page.getByText(/暂时读不到目标和计划/)).toBeInViewport();
      expect(attempts).toEqual([]);
      await click('重试');
      await ui(amount).toHaveValue('9000');
      expect(attempts).toEqual([]);
    }
    if (midnight) {
      snapshot.asOf = '2026-12-27T05:00:00Z';
      await click('确认目标，预览计划');
      await ui(page.getByText(/第 1 周 · 12月27日 周日 至 1月2日 周六/)).toBeVisible();
      await ui(page.getByText(/日期已变化/)).toBeInViewport();
      await ui(amount).toHaveValue('9000');
      expect(attempts).toEqual([]);
    }
    await click('确认目标，预览计划');
    if (interrupted) {
      await ui(page.getByText(/第 1 周 · 12月28日 周一 至 1月3日 周日/)).toBeVisible();
      await ui(amount).toHaveValue('9000');
      expect(writes).toEqual([]);
      await click('确认目标，预览计划');
    }
    await ui(page.getByText('采用这个安排')).toBeVisible();
    expect(new Set(attempts).size).toBe(interrupted ? 2 : 1);
    await open();
    await click('采用这个安排');
    if (scenario === 'offline') {
      failRead = true;
      await click('确认计划和第一条');
      await ui(page.getByText(/暂时读不到目标和计划/)).toBeInViewport();
      expect(writes).toEqual(['growth.acceptGoals']);
      await click('重试');
      await click('采用这个安排');
    }
    if (midnight) {
      snapshot.asOf = '2026-12-28T05:00:00Z';
      await click('确认计划和第一条');
      await ui(page.getByText('采用这个安排')).toBeVisible();
      await ui(page.getByText(/日期已变化/)).toBeInViewport();
      expect(writes).toEqual(['growth.acceptGoals']);
      await click('采用这个安排');
    }
    await click('确认计划和第一条');
    await ui(page.getByText(/首月计划已确认/)).toBeVisible();
    await ui(page.getByRole('link', { name: '在工作区查看目标和计划' }))
      .toHaveAttribute('href', '/app/workspace?business=' + businessId + '&tab=goals&platform=all');
    expect(writes).toEqual(['growth.acceptGoals', 'growth.saveSlots']);
  } finally { await page.close(); }
}, 30000);
