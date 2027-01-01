/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
import { chromium, expect as ui, type Browser } from '@playwright/test';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { buildWorkspacePage, openTab, ORIGIN } from '../__tests__/workspace-test-harness';

const business = '00000000-0000-4000-8000-000000000001';
const work = '00000000-0000-4000-8000-000000000002';
const href = ORIGIN + '/app/workspace?business=' + business + '&tab=works&platform=all&slot=work-' + work;
let html: string;
let browser: Browser;
beforeAll(async () => {
  html = await buildWorkspacePage(`
    import { createElement } from 'react';
    import { createRoot } from 'react-dom/client';
    import { PlatformCanvas } from '@/components/workspace-v3/writing/platform-canvas';
    import { libraryHrefForView, workspaceReturn } from '@/components/workspace-v3/library-route';
    import { libraryTrip, rememberLibraryTrip } from '@/lib/library-trip';
    const brand = {id:'${business}',platforms:[{platform:'x'},{platform:'instagram'}]};
    const owner='one/'+brand.id;
    if (location.pathname === '/app/library') {
      window.filters = [libraryTrip(owner), libraryTrip('two/'+brand.id), libraryTrip('one/other')];
    } else {
      rememberLibraryTrip({owner,query:'客人',platform:'instagram'});
    }
    const link = document.body.appendChild(document.createElement('a'));
    if (location.pathname === '/app/library') {
      link.id = 'trip'; link.href = workspaceReturn(new URLSearchParams(location.search).get('returnTo'),[brand]).href;
      link.textContent = '返回作品';
    } else {
      link.id = 'trip'; link.href = libraryHrefForView({brand,tab:'works',platform:'all'},'work-${work}');
      link.textContent = '资料库';
      const targets = (sessionStorage.removed ? ['x'] : ['x','instagram']).map(platform => ({platform, targetId:platform, accountId:platform,
        form:'article',version:1,state:'draft',reason:sessionStorage.locked || null}));
      const content = { title:'标题', description:'简介', body:'原稿', assets:[], manual:[], outdated:[] };
      const data = {title:'标题',businessId:brand.id,workItemId:'${work}',primary:'x',form:'article',
        view:{targets,manifestRevision:1},shared:null,choices:[],
        details:targets.map(t=>({targetId:t.targetId,targetRevision:1,selectedId:sessionStorage.version||'v1',content,media:[]}))};
      const restored = structuredClone(data);
      if (sessionStorage.revoked) {
        Object.assign(data.details[1], {content:null,canReplaceMedia:true});
        Object.assign(restored.details[1], {targetRevision:2,selectedId:'v2'});
      }
      const io = { change: async cmd => { sessionStorage.sent = JSON.stringify(cmd); }, load: async () => restored };
      const mount = document.body.appendChild(document.createElement('main'));
      mount.style.height='95dvh';
      createRoot(mount).render(createElement(PlatformCanvas,{initial:data,io,actor:sessionStorage.actor||'one'}));
    }
  `);
  browser = await chromium.launch();
}, 60000);
afterAll(async () => { await browser?.close(); });

it('restores the clean platform and node layout without blocking ordinary navigation', async () => {
  const { page, close, errors } = await openTab(browser, html);
  try {
    const dialogs: string[] = [];
    page.on('dialog', async d => { dialogs.push(d.message()); await d.dismiss(); });
    await page.goto(href);
    const target = page.getByRole('button',{name:/Instagram · v1/});
    await target.click();
    await page.getByText('只展开当前').click();
    await page.evaluate(() => document.addEventListener('click', e => {
      sessionStorage.normalLink = String(!e.defaultPrevented);
    }, {once:true}));
    await page.locator('#trip').click();
    await page.waitForURL('**/app/library?**');
    expect(await page.evaluate(() => sessionStorage.normalLink)).toBe('true');
    await page.locator('#trip').click();
    await page.waitForURL(href);
    await ui(target).toHaveAttribute('aria-pressed','true');
    await ui(page.getByText('只展开当前')).toHaveAttribute('aria-pressed','true');
    expect(dialogs).toEqual([]);
    expect(errors).toEqual([]);
  } finally { await close(); }
}, 18000);

it('hands directory filters across the dirty reload once, only for the same actor and brand', async () => {
  const { page, close, errors } = await openTab(browser, html);
  try {
    page.on('dialog', d => d.accept());
    await page.goto(href);
    await page.getByLabel('正文',{exact:true}).fill('未保存');
    await page.locator('#trip').click();
    await page.waitForURL('**/app/library?**');
    const filters = () => page.evaluate('window.filters');
    expect(await filters()).toEqual([{ owner:'one/'+business, query:'客人', platform:'instagram' }, undefined, undefined]);
    expect(page.url()).not.toContain(encodeURIComponent('客人'));
    await page.reload();
    expect(await filters()).toEqual([undefined, undefined, undefined]);
    expect(errors).toEqual([]);
  } finally { await close(); }
}, 18000);

for (const scenario of ['return','actor','version','locked','removed','revoked']) it('keeps edits on a library trip: ' + scenario, async () => {
  const { page, close, errors } = await openTab(browser, html);
  try {
    const dialogs: string[] = [];
    page.on('dialog', async dialog => { dialogs.push(dialog.message()); await dialog.accept(); });
    await page.goto(href.replace('&platform=all',''));
    const body = page.getByLabel('正文',{exact:true});
    await body.fill('X 草稿');
    await page.getByRole('button',{name:/Instagram · v1/}).click();
    await page.getByText('只展开当前').click();
    await body.fill('图片说明\n ');
    await page.locator('#trip').click();
    await page.waitForURL('**/app/library?**');
    expect(dialogs).toEqual([expect.stringContaining('暂存')]);
    if (scenario !== 'return') await page.evaluate(key=>sessionStorage.setItem(key,key==='locked'?'published':'two'),scenario);
    await page.locator('#trip').click();
    await page.waitForURL(href);
    if (scenario === 'actor') await ui(body).toHaveValue('原稿');
    else if (scenario === 'removed' || scenario === 'revoked') {
      if (scenario === 'revoked') {
        await ui(body).toHaveValue('图片说明\n ');
        await page.getByRole('button',{name:'移除失效素材并另存'}).click();
        await ui(page.getByText(/已另存稿件并更新素材/)).toBeVisible();
        const sent = await page.evaluate(() => JSON.parse(sessionStorage.sent));
        expect(sent).toMatchObject({targetId:'instagram',assets:[]});
        expect(sent.fields).toEqual({});
        await ui(body).toBeDisabled();
      }
      await page.getByText(/Instagram.*取回未保存的修改/).click();
      await ui(page.locator('details textarea[readonly]')).toHaveValue('图片说明\n ');
      await page.getByRole('button',{name:/X · v1/}).click();
      await ui(body).toHaveValue('X 草稿');
    } else {
      await ui(body).toHaveValue('图片说明\n ');
      if (scenario === 'return') {
        await ui(body).toBeFocused();
        await ui(page.getByText('只展开当前')).toHaveAttribute('aria-pressed','true');
        await page.getByText('放弃修改').click();
        await ui(body).toHaveValue('原稿');
        await page.getByRole('button',{name:/X · v1/}).click();
        await ui(body).toHaveValue('X 草稿');
        await page.reload();
        await ui(body).toHaveValue('原稿');
      } else await ui(body).toBeDisabled();
    }
    expect(errors).toEqual([]);
  } finally { await close(); }
}, 18000);
