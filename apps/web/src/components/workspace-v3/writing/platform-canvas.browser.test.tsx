/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
import { chromium, expect as ui, type Browser } from '@playwright/test';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { buildWorkspacePage, openTab, ORIGIN } from '../__tests__/workspace-test-harness';

let browser: Browser;
let html: string;
beforeAll(async () => {
  html = await buildWorkspacePage(`
    import { createElement } from 'react';
    import { createRoot } from 'react-dom/client';
    import { PlatformCanvas } from '@/components/workspace-v3/writing/platform-canvas';
    const target = { platform:'x', targetId:'x', form:'article', version:1, state:'draft' };
    const content = { title:'短标题', description:'简介', body:'原文', assets:[], manual:[], outdated:[] };
    const data = {
      title:'短标题', originalTitle:'原计划的完整题目', businessId:'garden', workItemId:'work', primary:'x', form:'article',
      view:{workItemId:'work', targets:[target], manifestRevision:1}, shared:null, choices:[],
      details:[{targetId:'x', targetRevision:1, selectedId:'v1', content, media:[]}]
    };
    if (location.search.includes('compare')) {
      trpc.firstLoop.access.useQuery = () => answer({localSimulation:true});
      trpc.user.getEntitlements.useQuery = () => answer({level:'gold',allowFusionCompare:true});
      const models = ['a','b'].map(id=>({id,name:'模拟 '+id}));
      trpc.opc.manuscriptOptions = {useQuery:()=>answer({enabled:true,usable:true,models,minModels:2,maxModels:2,defaultModelIds:['a','b']})};
      const columns = models.map(m=>({modelId:m.id,name:m.name,credits:1}));
      window.adopted=[];
      trpc.opc.manuscriptCompare = {useMutation:()=>({mutateAsync:async ({step,canvas,sourceContentId})=>{
        if (canvas.targetId!=='x'||canvas.targetRevision!==1||sourceContentId!=='v1') throw Error();
        if (step.action==='quote') return {state:'quoted',quote:'ok',credits:2,columns};
        if (step.action==='compare') {
          if (location.search.includes('late')) await new Promise(resolve=>window.finishCompare=resolve);
          return {state:'compared',results:columns.map(c=>({...c,text:c.modelId+' 原文',proposal:c.modelId}))};
        }
        window.adopted.push(step);
        return {state:'applied'};
      }})};
    }
    const io = {change: async input => { window.saved = input.fields; return {}; }, load:async () => window.adopted?.length ? {...data,details:[{...data.details[0],targetRevision:2,
      selectedId:'v2',content:{...content,body:window.adopted[0].modelId+' 原文'}}]} : data};
    const mount = document.body.appendChild(document.createElement('main'));
    mount.style.height = '100dvh';
    createRoot(mount).render(createElement(PlatformCanvas,{initial:data, io}));
  `);
  browser = await chromium.launch();
}, 60000);
afterAll(async () => { await browser?.close(); });

it('keeps typed whitespace until save and trims only the outside of a real edit', async () => {
  const { page, errors, close } = await openTab(browser, html);
  try {
    await page.goto(ORIGIN + '/canvas');
    const field = (name: string) => page.getByRole('textbox', { name, exact: true });
    const save = page.getByRole('button', { name: '保存平台稿' });
    const body = field('正文');
    const end = async (name: string) => field(name).evaluate((el: HTMLTextAreaElement | HTMLInputElement) => {
      el.focus();
      el.setSelectionRange(el.value.length, el.value.length);
    });
    await end('正文');
    await body.press('Enter');
    await body.press('Space');
    expect(await body.inputValue()).toBe('原文\n ');
    await ui(save).toBeDisabled();
    await page.getByRole('button', { name: '共用稿', exact: true }).click();
    await page.getByRole('button', { name: /X · v1/ }).click();
    await ui(body).toHaveValue('原文\n ');
    await end('正文');
    await body.press('b');
    for (const name of ['标题', '简介']) {
      await end(name);
      await field(name).press('Space');
      await field(name).press('a');
      await field(name).press('Space');
    }
    await save.click();
    expect(await page.evaluate(() => Reflect.get(window, 'saved'))).toEqual({ body:'原文\n b', title:'短标题 a', description:'简介 a' });
    expect(errors).toEqual([]);
  } finally { await close(); }
}, 20000);

it('keeps scope legible under the pointer and moves focus into tools on narrow screens', async () => {
  const { page, errors, close } = await openTab(browser, html, { width: 320, height: 640 });
  try {
    await page.goto(ORIGIN + '/canvas');
    const selected = page.getByRole('button', { name: /X · v1/ });
    await selected.click();
    await ui(selected).toHaveCSS('background-color', 'rgb(38, 38, 38)');
    await ui(selected).toHaveCSS('color', 'rgb(255, 255, 255)');
    await ui(page.getByText('原计划的完整题目')).toBeVisible();
    await page.getByRole('button', { name:'调整平台' }).click();
    const tab = page.getByRole('button', { name:'平台与版本' });
    await ui(tab).toBeFocused();
    await ui(tab).toBeInViewport({ ratio: 1 });
    expect(errors).toEqual([]);
  } finally { await close(); }
}, 20000);

it.each([true,false])('isolates platform comparison, including a late result: %s', async late => {
  const { page, errors, close } = await openTab(browser, html);
  try {
    await page.goto(ORIGIN + '/canvas?compare' + (late ? '&late' : ''));
    const click = (name:string) => page.getByRole('button',{name,exact:true}).click({timeout:4000});
    const body=page.getByRole('textbox',{name:'正文',exact:true});
    await click('多版对比');
    await click('查看报价');
    await click('开始模拟对比');
    if (late) {
      await page.waitForFunction('!!window.finishCompare');
      await click('退出对比');
      await body.fill('手写保留');
      await page.evaluate('window.finishCompare()');
      await ui(body).toHaveValue('手写保留');
      await ui(page.getByRole('button',{name:'多版对比'})).toBeDisabled();
      expect(await page.evaluate('window.adopted')).toEqual([]);
    } else {
      const select=page.getByRole('button',{name:'选这版',exact:true});
      await select.first().click();
      await select.last().click();
      await click('移除');
      await page.getByRole('button',{name:'采纳并另存新版'}).evaluate(el=>{
        (el as HTMLButtonElement).click();
        (el as HTMLButtonElement).click();
      });
      await ui(body).toHaveValue('b 原文');
      expect(await page.evaluate('window.adopted')).toEqual([expect.objectContaining({modelId:'b',proposal:'b'})]);
    }
    expect(errors).toEqual([]);
  } finally { await close(); }
}, 20000);
