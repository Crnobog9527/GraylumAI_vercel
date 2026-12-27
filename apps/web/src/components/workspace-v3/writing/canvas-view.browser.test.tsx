/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
import { chromium, expect as ui, type Browser } from '@playwright/test';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { buildWorkspacePage, openTab, ORIGIN } from '../__tests__/workspace-test-harness';

const summary = { source: 'live', brands: [{ id: 'garden', name: '阳台花园', asOf: '2026-12-26', works: [],
  platforms: [{ platform: 'instagram', name: '花园', handle: null, fans: 0, weekNewFans: null, readOn: null }] }] };
const path = '/app/workspace?business=garden&platform=instagram&tab=works&slot=first';
let browser: Browser;
let html: string;
beforeAll(async () => {
  html = await buildWorkspacePage(`
    import { QueryClient, useQuery } from '@tanstack/react-query';
    const client = new QueryClient({defaultOptions:{queries:{staleTime:30000}}});
    const saved = trpc.growth.summary.useQuery;
    const hidden = location.search.includes('hidden');
    trpc.growth.summary.useQuery = input => answer({...saved(input).data,
      goals:[{platform:'instagram', positioningVersionId:'active', weeks:[1,2,3,4]}],
      slots:[{id:'first',title:'薄荷分盆',plannedOn:'2026-12-26',platforms:['instagram'],state:'taken',workItemId:'mint'}],
    });
    const forbid = {useMutation:()=>({mutateAsync:()=>{window.writes = true; throw Error();}})};
    trpc.growth.saveCopy = trpc.opc.saveContentManual = forbid;
    const title = '薄荷分盆，先选对花盆';
    const middle = '薄荷喜欢明亮的散射光，浇水前可以先摸一摸盆土。'.repeat(40);
    trpc.growth.workCopy = {useQuery:(input,options)=>useQuery({
      queryKey:['workCopy',input], ...options, queryFn: async () => {
        const version = input.version ?? 3;
        if (version === 1) return {copy:{version,title:'薄荷入门',description:'第一篇'}};
        if (version === 2) return {copy:{version:hidden ? 4 : 2,title:'第一次分盆',description:'给新手的建议'}};
        return {copy:{version,title,description:'让薄荷长出更多新叶'}};
      }
    },client)};
    trpc.opc.library = {useQuery:()=>answer({businesses:[{businessId:'garden',accounts:[{items:[
      {workItemId:'mint',title:'薄荷分盆',sourceAvailable:true,contentType:'image_text',content:[
        {kind:'brief',version:1,title,body:'先浇水。'+middle+'明天再来看。',contentAvailable:!hidden},
        {kind:'brief',version:2,title,body:'先检查盆底的排水孔。'+middle+'后天再来看。',contentAvailable:true,status:'final'},
        {kind:'script',version:3,title,body:'其他类型',contentAvailable:true}
      ]}
    ]}]}]})};
  `);
  browser = await chromium.launch();
},60000);
afterAll(async () => { await browser?.close(); });

it.each([1280,1440])('fits the work and compares saved revisions without touching edits at %i', async width => {
  const {page, errors, close} = await openTab(browser, html, { width, summary });
  const button = (name: string) => page.getByRole('button', { name, exact: true });
  const dialog = page.getByRole('dialog');
  page.setDefaultTimeout(4000);
  try {
    await page.goto(ORIGIN + path);
    await button('全部展开').click();
    const body = page.getByRole('textbox', { name:'正文', exact:true });
    await body.fill('未保存的新开头');
    await button('包装').click();
    await ui(body).toBeVisible();
    await button('稿子').click();
    await ui(button('包装')).toHaveAttribute('aria-expanded','false');
    await button('全部展开').click();
    await button('放大').click();
    await ui(button('恢复原始大小')).toHaveText('110%');
    await button('缩小').click();
    await ui(button('恢复原始大小')).toHaveText('100%');
    await button('适配全图').click();
    await ui.poll(() => page.locator('[data-fit=true]').evaluate(node => {
      const box = node.parentElement!;
      return box.scrollHeight <= box.clientHeight + 1 && box.scrollWidth <= box.clientWidth + 1;
    })).toBe(true);
    await button('恢复原始大小').click();
    await button('历史版本').click();
    await ui(dialog).toContainText('第一次分盆');
    await ui(dialog).toContainText('让薄荷长出更多新叶');
    await button('上一版').click();
    await ui(dialog).toContainText('薄荷入门');
    await button('上一版').click();
    await ui(button('上一版')).toBeDisabled();
    await ui(dialog).toContainText('第一篇');
    await button('下一版').click();
    await ui(dialog).toContainText('给新手的建议');
    await button('下一版').click();
    await ui(dialog).toContainText('让薄荷长出更多新叶');
    await page.keyboard.press('Escape');
    await ui(button('历史版本')).toBeFocused();
    await button('正文历史版本').click();
    await ui(dialog).toContainText('先浇水');
    await ui(dialog).toContainText('先检查盆底');
    await ui(dialog).not.toContainText('未保存的新开头');
    await ui(dialog).not.toContainText('其他类型');
    await ui(dialog.locator('mark')).toHaveText(['先浇水。','明天再来看。','先检查盆底的排水孔。','后天再来看。']);
    await button('退出对比').click();
    await ui(body).toHaveValue('未保存的新开头');
    await page.goto(ORIGIN + path + '&hidden');
    await button('全部展开').click();
    for (const label of ['历史版本','正文历史版本']) {
      await button(label).click();
      await ui(dialog).toContainText('这一版暂不可用');
      await ui(dialog).not.toContainText(/先浇水|第一次分盆/);
      await button('退出对比').click();
    }
    expect(await page.evaluate(() => 'writes' in window)).toBe(false);
    expect(errors).toEqual([]);
  } finally { await close(); }
},30000);
