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
    import { Artwork } from '@/components/workspace-v3/writing/artwork';
    const photo = {id:'rose',name:'玫瑰',version:1,claimRevision:0,accessRevision:0};
    const versions = [];
    const io = {
      history: async () => ({versions:[...versions],more:false}),
      choices: async () => ({brand:'花园',account:'小王',items:[photo],more:false}),
      preview: async () => {throw Error('expired')},
      save:async (input,retry)=>{
        if (!retry && !versions.length) {window.first=input.requestId; throw Error('lost');}
        if (!versions.length && window.first!==input.requestId) throw Error('replaced');
        const source = input.action==='restore' ? versions.find(v=>v.versionId===input.sourceId) : input;
        const v = {...source,versionId:crypto.randomUUID(),version:versions.length+1,
          manuscript:1,unavailable:0,images:source.images.map(i=>({...i,name:'玫瑰',claimRevision:null,accessRevision:1}))};
        versions.unshift(v);
        return v;
      }
    };
    const target = {platform:'instagram',accountId:'account'};
    const data = {workItemId:'work',businessId:'brand',title:'种玫瑰',view:{manifestRevision:1}};
    const detail = {targetId:'target',bindingId:'binding',selectedId:'v1',targetRevision:1};
    createRoot(document.body.appendChild(document.createElement('main'))).render(createElement(Artwork,{io,data,target,detail}));
  `);
  browser = await chromium.launch();
},60000);
afterAll(async()=>{ await browser?.close(); });

it('confirms account scope, retries the same request and restores to a new version on a phone',async()=>{
  const {page,errors,close} = await openTab(browser,html,{width:360,height:740});
  try {
    await page.goto(ORIGIN+'/canvas');
    const button = (name:string)=>page.getByRole('button',{name,exact:true});
    await button('封面和配图').click();
    const field = page.getByRole('textbox',{name:'封面方向'});
    await field.fill('留白');
    await button('主体参考').click();
    await button('从资料库选图').click();
    await page.getByText('玫瑰 · 未归属').click();
    const prompts:string[]=[];
    page.on('dialog',async d=>{prompts.push(d.message());await d.accept();});
    await button('确认归属并保存').click();
    await button('核对原请求').click();
    await ui(page.getByText('已保存第 1 版。')).toBeVisible();
    expect(prompts).toEqual([expect.stringMatching(/花园.*Instagram.*小王/)]);
    await ui(button('移除主体参考')).toBeVisible();
    await ui(button('移除封面')).toHaveCount(0);
    await button('移除主体参考').click();
    await field.fill('居中');
    await button('保存包装').click();
    await page.getByText('制作历史 · 最新第 2 版').click();
    await button('恢复第 1 版并另存').click();
    await ui(page.getByText('已保存第 3 版。')).toBeVisible();
    await ui(field).toHaveValue('留白');
    expect(await page.locator('dialog').evaluate(el=>el.scrollWidth<=el.clientWidth)).toBe(true);
    await button('移除主体参考').click();
    await field.fill('新的方向');
    const summary = page.getByText('制作历史 · 最新第 3 版');
    if (!await page.locator('details[open]').count()) await summary.click();
    await button('选用此主体参考').first().click();
    await ui(field).toHaveValue('新的方向');
    await ui(button('移除主体参考')).toBeVisible();
    await ui(button('移除封面')).toHaveCount(0);
    await page.keyboard.press('Escape');
    await ui(page.getByRole('dialog')).toHaveCount(0);
    expect(errors).toEqual([]);
  } finally { await close(); }
},30000);
