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
    const io = {change: async input => { window.saved = input.fields; return {}; }, load:async () => data};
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
