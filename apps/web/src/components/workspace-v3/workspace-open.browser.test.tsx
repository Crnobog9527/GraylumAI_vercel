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
      'opc.businesses': [{businessId,currentSourceVersionId:'v1',drafts:[{draftId:'d'},{draftId:'next'}]}],
      'growth.summary': {...plan,stage:{id:'s',number:1,planRevision:1,startsOn:brand.asOf},slots:[]},
      'opc.library': {businesses:[]},
      'opc.read': {draftId:'d',snapshot:{state:'published'},report:{id:'v1',available:true}},
    };
    window.calls = [];
    window.release = {};
    for (const [name,result] of Object.entries(results)) {
      const [domain,key] = name.split('.');
      client.setQueryData([name],result);
      trpc[domain][key].useQuery = (input,opts) => {
        const call = input?.draftId === 'next' ? 'opc.read.next' : name;
        return useQuery({...opts, queryKey:[call], queryFn:() => new Promise(resolve=>{
          window.calls.push(call);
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
    await page.evaluate(explicit ? "window.finish('workspaceV3.access')" : "window.finish('user.getEntitlements')");
    await hidden();
    await page.evaluate(explicit ? "window.finish('user.getEntitlements')" : "window.finish('workspaceV3.access')");
    await expect.poll(calls).toEqual(expect.arrayContaining(['opc.read', 'opc.read.next', 'opc.library']));
    await page.evaluate("window.finish('growth.summary','opc.library','opc.read','opc.read.next')");
    await ui(page.locator('[data-workspace-v3]')).toBeVisible();
    await ui(page.locator('body')).toContainText('私有账号');
    expect((await calls()).sort()).toEqual([...first,'growth.summary','opc.library','opc.read','opc.read.next'].sort());
    expect(errors).toEqual([]);
  } finally { await close(); }
}, 20000);
