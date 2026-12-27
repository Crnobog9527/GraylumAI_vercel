/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
import { chromium, expect as ui, type Browser, type Page } from '@playwright/test';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { buildWorkspacePage, openTab } from '../__tests__/workspace-test-harness';

const client = `
  import { useSyncExternalStore } from 'react';
  const opts = new URL(location.href).searchParams;
  const account = {actor:'u1',localSimulation:true};
  trpc.firstLoop = { access: { useQuery: () => ({
    ...answer(opts.has('denied') ? {actor:'u1'} : opts.has('foreign') ? {...account, actor:'u2'} : account),
    refetch: async () => answer(opts.has('revoked') ? null : account),
  }) } };
  const ids = {draftId:'test',projectId:'project',roundId:'round',sessionId:'session'};
  trpc.opc.businesses.useQuery = () => answer([{businessId:'brand', name:'练习账号', drafts:[ids]}]);
  const info = {}, states = {}, readers = new Set();
  const rows = [
    [['goal','目标','找第一批观众'],['topic','赛道与内容','手作'],['audience','人群','陶艺初学者']],
    [['platform','平台','YouTube'],['reference','对标','用户填写的对标']],
    [['limits','投入与限制','一周两小时'],['resources','已有条件','手机']]
  ];
  const steps = rows.map((row, i) => {
    const id = 'step-'+i;
    info[id] = {schema:row.map(([id,title]) => ({id,title,required:true})),
      values:Object.fromEntries(row.map(([key,_,value]) => [key,{value,status:'confirmed',nature:'fact'}]))};
    states[id] = {version:3+i,reviewVersion:i,valid:true,body:row.map(([_,title,value])=>title+'\\n'+value).join('\\n\\n')};
    return { id, title: '资料'+i };
  });
  const workflow = { id:'sim-blank-seven', kind:'document', reportGeneration:opts.has('paid'), steps };
  let draft = {...ids,information:info,snapshot:{ state:'draft',workflow,steps:states }};
  const writes = window.writes = [];
  trpc.opc.read = {useQuery: () => ({
    ...answer(useSyncExternalStore(fn => {readers.add(fn);return () => readers.delete(fn);}, () => draft)),
    refetch: async () => {
      if (opts.has('changed')) states['step-0'].version++;
      readers.forEach(fn => fn());
      return answer(draft);
    },
  })};
  trpc.opc.information={useMutation:()=>({})};
  trpc.workbench={execute:{useMutation:()=>({mutateAsync: async input => {
    writes.push(input);
    if (opts.has('retry') && writes.length === 1) throw new Error('unknown');
    draft = {...draft,snapshot:{...draft.snapshot,state:'published'}};
    return {accepted:true};
  }})}};
`;

let browser: Browser;
let html: string;
beforeAll(async () => {
  html = await buildWorkspacePage(client);
  browser = await chromium.launch();
}, 60000);
afterAll(async () => { await browser?.close(); });

async function load(flag: string) {
  const tab = await openTab(browser, html, { summary: { source: 'live', brands: [] } });
  await tab.page.route('**/api/turn/report*', route => route.fulfill({ json: {report: null} }));
  await tab.page.goto('https://staging.example.test/app/workspace?' + flag);
  if (flag === 'denied' || flag === 'foreign') {
    await ui(tab.page.getByText('当前账号没有模拟报告权限。')).toBeVisible();
    return tab;
  }
  await ui(tab.page.getByLabel('人群')).toHaveValue('陶艺初学者');
  return tab;
}
const writes = (page: Page) => page.evaluate(() => (window as unknown as {writes: unknown[]}).writes);

it('previews only saved facts, cancels without a write, retries one versioned publish and asks for account selection', async () => {
  const { page, close, errors } = await load('retry');
  try {
    const button = (name: string) => page.getByRole('button', { name, exact: true });
    await button('预览定位').click();
    await ui(page.getByText('模拟诊断')).toBeVisible();
    await ui(page.getByText(/模拟报告，内容不是真实分析/)).toBeVisible();
    await ui(page.getByText(/先在 YouTube/)).toContainText('陶艺初学者');
    await button('取消').click();
    expect(await writes(page)).toEqual([]);
    await button('预览定位').click();
    await button('确认定稿').click();
    await ui(page.getByRole('alert')).toContainText('请重试');
    await button('确认定稿').click();
    await ui(button('归到账号')).toBeVisible();
    await ui(page.getByText('模拟报告，内容不是真实分析')).toBeVisible();
    await ui(page.getByText('手作 · YouTube')).toBeVisible();
    await ui(page.getByLabel('定位进度')).toContainText('4 / 5');
    const sent = await writes(page);
    expect(sent).toHaveLength(2);
    expect(sent[1]).toEqual(sent[0]);
    expect(sent[0]).toEqual({ action:'publish', projectId:'project', roundId:'round', requestId: expect.any(String),
      expectedSteps:{'step-0':{version:3,reviewVersion:0}, 'step-1':{version:4,reviewVersion:1}, 'step-2':{version:5,reviewVersion:2}} });
    expect(errors).toEqual([]);
  } finally { await close(); }
}, 15000);

it.each(['paid','denied','foreign'])('never offers the local action for %s', async flag => {
  const { page, close, errors } = await load(flag);
  try {
    await ui(page.getByRole('button', { name:'预览定位' })).toHaveCount(0);
    expect(await writes(page)).toEqual([]);
    expect(errors).toEqual([]);
  } finally { await close(); }
}, 12000);

it.each(['changed','revoked'])('refuses to publish when the pre-write check sees %s', async flag => {
  const { page, close, errors } = await load(flag);
  try {
    await page.getByRole('button', {name:'预览定位'}).click();
    await page.getByRole('button', {name:'确认定稿'}).click();
    await ui(page.getByRole('alert')).toBeVisible();
    expect(await writes(page)).toEqual([]);
    expect(errors).toEqual([]);
  } finally { await close(); }
}, 12000);

it('opens the local summary before the full text and returns to the diagnostic without publishing', async () => {
  const { page, close, errors } = await load('review');
  try {
    await page.evaluate(() => window.addEventListener('workspace-position-step', event => {
      document.body.dataset.position = String((event as CustomEvent).detail?.current);
    }));
    await page.getByRole('button', { name: '预览定位' }).click();
    await ui(page.locator('body')).toHaveAttribute('data-position', '2');
    const rail = page.getByLabel('定位进度');
    await ui(rail).toContainText('1 / 5');
    expect((await page.getByRole('main').boundingBox())!.width).toBeGreaterThan(700);
    await page.getByRole('button', { name: '查看定位与执行方案', exact:true }).click();
    await ui(page.locator('body')).toHaveAttribute('data-position', '3');
    await page.getByRole('button', { name: '查看完整报告', exact:true }).click();
    await ui(page.getByRole('heading', {name:'30 秒看懂'})).toBeVisible();
    await ui(page.locator('body')).toHaveAttribute('data-position', '4');
    await ui(rail).toContainText('1 / 5');
    await ui(rail.locator('[data-done=true]')).toHaveCount(1);
    await ui(page.getByText('手作 · YouTube')).toBeVisible();
    await page.getByText('目录与完整报告', {exact:true}).click();
    await ui(page.getByText('用户填写的对标', {exact:true})).toBeVisible();
    await page.getByRole('button', {name:'返回当前步骤'}).click();
    await ui(page.getByRole('heading', {name:'模拟诊断'})).toBeVisible();
    await ui(rail).toContainText('1 / 5');
    await ui(rail.locator('[data-done=true]')).toHaveCount(1);
    await page.getByRole('button', {name:'取消'}).click();
    await ui(page.locator('body')).toHaveAttribute('data-position', '1');
    expect(await writes(page)).toEqual([]);
    expect(errors).toEqual([]);
  } finally { await close(); }
}, 15000);
