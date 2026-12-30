/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
import { chromium, expect as ui, type Browser } from '@playwright/test';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { buildWorkspacePage, openTab, ORIGIN } from './__tests__/workspace-test-harness';

const id = '30000000-0000-4000-a000-000000000000';
let browser: Browser;
let html: string;
beforeAll(async () => {
  html = await buildWorkspacePage(`
    import { QueryClient, useQuery } from '@tanstack/react-query';
    const client = new QueryClient({defaultOptions:{queries:{retry:false, staleTime:30000}}});
    const businessId = '${id}';
    const brand = {id:businessId, name:'私有账号', platforms:[], works:[], asOf:'2026-12-28'};
    const plan = trpc.growth.summary.useQuery({ businessId }).data;
    const results = {
      'workspaceV3.access': {enabled:true},
      'workspaceV3.summary': {source:'live',brands:[brand]},
      'user.getEntitlements': {level:'gold'},
      'user.getUserProfile': {id:'new',nickname:'私有昵称'},
      'firstLoop.access': {actor:'new',localSimulation:false},
      'opc.businesses': [{businessId,currentSourceVersionId:'v1',drafts:[{draftId:'d'},{draftId:'next'},{draftId:'last'}]}],
      'growth.summary': {...plan,stage:{id:'s',number:1,planRevision:1,startsOn:brand.asOf},slots:[]},
      'opc.library': {businesses:[]},
      'opc.read': {draftId:'d',snapshot:{state:'published'},report:{id:'v1',available:true}},
    };
    window.calls = [];
    window.release = {};
    window.reject = {};
    const cold = location.search.includes('cold');
    for (const [name,result] of Object.entries(results)) {
      const [domain,key] = name.split('.');
      if (!cold) client.setQueryData([name],result);
      trpc[domain][key].useQuery = (input,opts) => {
        const call = input?.draftId && input.draftId !== 'd' ? name+'.'+input.draftId : name;
        return useQuery({...opts, queryKey:[call], queryFn:() => new Promise((resolve,reject)=>{
          window.calls.push(call);
          window.reject[call] = () => reject(new Error('offline'));
          window.release[call] = (value=result) => resolve(value);
        })},client);
      };
    }
    window.finish = (...names) => names.forEach(name=>window.release[name]());
  `);
  browser = await chromium.launch();
}, 60000);
afterAll(async () => { await browser?.close(); });

for (const explicit of [true, false]) it('starts reads before admission, explicit account = ' + explicit, async () => {
  const { page, errors, close } = await openTab(browser, html);
  try {
    await page.goto(ORIGIN + '/app/workspace' + (explicit ? '?business=' + id : ''));
    const calls = () => page.evaluate('window.calls') as Promise<string[]>;
    const hidden = async () => {
      await ui(page.getByTestId('signed-in-shell')).toBeVisible();
      await ui(page.locator('body')).not.toContainText('私有');
      await ui(page.locator('[data-workspace-v3]')).toHaveCount(0);
    };
    const first = ['workspaceV3.access','workspaceV3.summary','user.getEntitlements','user.getUserProfile','firstLoop.access','opc.businesses'];
    await expect.poll(calls, { timeout: 2500 }).toEqual(expect.arrayContaining(first));
    expect((await calls()).includes('growth.summary')).toBe(explicit);
    await hidden();
    await page.evaluate("window.finish('workspaceV3.summary','user.getUserProfile','firstLoop.access','opc.businesses')");
    await expect.poll(calls).toContain('growth.summary');
    await page.evaluate("window.finish('growth.summary','opc.library')");
    await page.evaluate(explicit ? "window.finish('workspaceV3.access')" : "window.finish('user.getEntitlements')");
    // Nothing else blocks the shell. Allow even a suspended render to commit before checking for leaks.
    await page.waitForTimeout(450);
    await hidden();
    await page.evaluate(explicit ? "window.finish('user.getEntitlements')" : "window.finish('workspaceV3.access')");
    await expect.poll(calls).toEqual(expect.arrayContaining(['opc.read', 'opc.read.next', 'opc.library']));
    await page.evaluate("window.finish('opc.read','opc.read.next')");
    await ui(page.locator('[data-workspace-v3]')).toBeVisible();
    await ui(page.locator('body')).toContainText('私有账号');
    expect((await calls()).sort()).toEqual([...first,'growth.summary','opc.library','opc.read','opc.read.next'].sort());
    expect(errors).toEqual([]);
  } finally { await close(); }
}, 20000);

const direct = ORIGIN + '/app/workspace?cold&business=' + id;
const releaseAccount = "window.finish('workspaceV3.access','workspaceV3.summary','user.getUserProfile','firstLoop.access','opc.businesses','opc.library')";

for (const name of ['topics', 'works']) it('reads each draft once on direct entry to ' + name, async () => {
  const { page, errors, close } = await openTab(browser, html);
  try {
    await page.goto(direct + '&tab=' + name);
    await page.waitForFunction("window.release['growth.summary'] && !!window.release['workspaceV3.access']");
    await page.evaluate(releaseAccount + "; window.finish('user.getEntitlements','growth.summary')");
    await page.waitForFunction("!!window.release['opc.read.next']");
    await page.evaluate("window.release['opc.read.next']({draftId:'next',snapshot:{state:'draft'}})");
    // The second miss must not advance the search while the first answer is outstanding.
    await ui(page.getByText('正在读取定位…')).toBeVisible();
    await page.evaluate('new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)))');
    const reads = () => page.evaluate("window.calls.filter(n=>n.startsWith('opc.read')).sort()");
    expect(await reads()).toEqual(['opc.read', 'opc.read.next']);
    await page.evaluate("window.release['opc.read']({draftId:'d',snapshot:{state:'draft'}})");
    await page.waitForFunction("!!window.release['opc.read.last']");
    await page.evaluate("window.release['opc.read.last']({draftId:'last',snapshot:{state:'published'},report:{id:'v1',available:true}})");
    await ui(page.getByLabel('账号资料和定位')).toBeVisible();
    expect(await reads()).toEqual(['opc.read', 'opc.read.last', 'opc.read.next']);
    expect(errors).toEqual([]);
  } finally { await close(); }
}, 15000);

for (const width of [390, 1440]) it('keeps a single frame while retrying a plan at ' + width, async () => {
  const { page, close } = await openTab(browser, html, { width });
  try {
    await page.goto(direct);
    await page.waitForFunction("!!window.reject['growth.summary']");
    await page.evaluate(releaseAccount + "; window.finish('user.getEntitlements'); window.reject['growth.summary']()");
    await ui(page.getByRole('alert')).toContainText('暂时读不到当前账号的计划');
    await page.getByRole('button', { name: '重试' }).click();
    await ui(page.getByText('正在读取目标和计划…')).toBeVisible();
    await ui(page.locator('[data-workspace-v3]')).toHaveCount(1);
    await ui(page.getByTestId('signed-in-shell')).toHaveCount(0);
    await page.evaluate("window.finish('growth.summary')");
    await ui(page.locator('[data-workspace-pane]')).toBeVisible();
  } finally { await close(); }
}, 15000);

it('offers retry and a way home on membership failure without exposing the cached account', async () => {
  const { page, close } = await openTab(browser, html);
  try {
    await page.goto(ORIGIN + '/app/workspace?business=' + id);
    await page.waitForFunction("!!window.reject['user.getEntitlements']");
    await page.evaluate(releaseAccount + "; window.finish('growth.summary'); window.reject['user.getEntitlements']()");
    await ui(page.getByRole('alert')).toContainText('暂时无法核对会员资格');
    await ui(page.locator('body')).not.toContainText('私有');
    await ui(page.getByRole('link', {name:'回首页'})).toHaveAttribute('href', '/app', { timeout: 2000 });
    await page.getByRole('button', {name:'重试'}).click();
    await page.waitForFunction("window.calls.filter(n=>n==='user.getEntitlements').length === 2");
    await page.evaluate("window.finish('user.getEntitlements')");
    await page.waitForFunction("window.calls.filter(n=>n==='growth.summary').length === 2");
    await page.evaluate("window.finish('growth.summary')");
    await ui(page.locator('body')).toContainText('私有账号');
  } finally { await close(); }
}, 15000);

it('retries a failed preload instead of using the previous visit’s cached report', async () => {
  const { page, errors, close } = await openTab(browser, html);
  try {
    await page.goto(ORIGIN + '/app/workspace?business=' + id + '&tab=topics');
    await page.waitForFunction("!!window.release['growth.summary']");
    await page.evaluate(releaseAccount + "; window.finish('user.getEntitlements')");
    await page.waitForFunction("!!window.reject['opc.read']");
    await page.evaluate("window.reject['opc.read'](); window.finish('opc.read.next')");
    await page.evaluate('new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)))');
    await page.evaluate("window.finish('growth.summary')");
    await page.waitForFunction("window.calls.filter(n=>n==='opc.read').length === 2", null, { timeout: 5000 });
    await ui(page.getByLabel('账号资料和定位')).toHaveCount(0);
    await page.evaluate("window.finish('opc.read')");
    await ui(page.getByLabel('账号资料和定位')).toBeVisible();
    expect(errors).toEqual([]);
  } finally { await close(); }
}, 15000);
