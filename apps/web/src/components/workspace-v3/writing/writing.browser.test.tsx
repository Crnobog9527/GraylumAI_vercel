/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
import { chromium, expect as check, type Browser } from '@playwright/test';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { buildWorkspacePage, openTab, ORIGIN } from '../__tests__/workspace-test-harness';

const account = '5a000000-0000-4000-8000-000000000001';
const summary = { source: 'live', brands: [{ id: account, name: '阳台花园', asOf: '2026-12-26',
  platforms: [{ platform: 'instagram', name: '阳台花园', handle: null, fans: 10, weekNewFans: null, readOn: null }], works: [] }] };
let browser: Browser;
let html: string;
beforeAll(async () => {
  html = await buildWorkspacePage(`
    const change = { platform: 'instagram', id: 'test', state: 'accepted', targetSlotId: 'first', change: '开头先展示成品' };
    const query = fn => ({ useQuery(input) {
      const [, refresh] = useSummaryState(0);
      return { ...answer(fn(input)), refetch: async () => refresh(n => n + 1) };
    } });
    const mutation = mutateAsync => ({ useMutation: () => ({ mutateAsync }) });
    trpc.growth.summary = query(({businessId}) => ({
      businessId, today: '2026-12-26', stage: { number: 1, startsOn: '2026-12-26' }, publications: [], tries: [change],
      slots: [{ id: 'first', title:'如何种好薄荷', platforms:['instagram'], plannedOn:'2026-12-26',
        state: sessionStorage.work ? 'taken' : 'open', workItemId: sessionStorage.work || null, revision: 1 }],
    }));
    trpc.useUtils = () => ({growth: {summary: {invalidate: async () => {}}}});
    trpc.growth.startWork = mutation(async ({slotId}) => {
      if (slotId !== 'first' || sessionStorage.work) throw Error();
      sessionStorage.work = 'writing';
      return { workItemId:'writing' };
    });
    const copies = () => JSON.parse(sessionStorage.copies || '[]');
    trpc.growth.workCopy = query(({version}) => ({copy: copies().at(version ? version - 1 : -1) || null}));
    trpc.growth.saveCopy = mutation(async patch => {
      const rows = copies();
      if (patch.expectedVersion !== rows.length) throw Error('GROWTH_VERSION_CONFLICT');
      const copy = { ...rows.at(-1), ...patch, version:rows.length + 1, id:'copy' + rows.length };
      sessionStorage.copies = JSON.stringify([...rows,copy]);
      return copy;
    });
    trpc.opc.library = query(() => ({businesses: [{businessId: '${account}', accounts: [{items: [{
      title: '如何种好薄荷', workItemId:'writing', contentType:'image_text', sourceAvailable:true,
      content: JSON.parse(sessionStorage.bodies || '[]'),
    }]}]}]}));
    trpc.opc.saveContentManual = mutation(async input => {
      if (input.expectedVersion || input.sourceContentId || input.status !== 'final') throw Error();
      const saved = {...input,id:'body1',version:1,sourceAvailable:true,contentAvailable:true};
      sessionStorage.bodies = JSON.stringify([saved]);
      return saved;
    });
  `);
  browser = await chromium.launch({ headless: true });
}, 60000);
afterAll(async () => { await browser?.close(); });

it.each([360, 1440])('keeps a local edit through reload and conflict, and saves only after review (%i)', async width => {
  const { page, close, errors } = await openTab(browser, html, { summary, width });
  page.setDefaultTimeout(5000);
  const button = (name: string) => page.getByRole('button', { name, exact: true });
  const input = (name: string) => page.getByRole('textbox', { name, exact: true });
  try {
    await page.goto(`${ORIGIN}/app/workspace?business=${account}&tab=topics&platform=instagram&slot=first`);
    await check(page.getByText('开头先展示成品')).toBeVisible();
    await button('就做这条').click({ timeout: 5000 });
    await check(button('用这条')).toHaveCount(10);
    await button('用这条').first().click();
    await input('简介').fill('花盆也能种');
    await button('保存标题和简介').click();
    await check(page.getByText('标题和简介已存为第 1 版。')).toBeVisible();
    await input('正文').fill('先从选盆开始');
    await input('简介').fill('我的改动');
    await page.reload();
    await check(input('正文')).toHaveValue('先从选盆开始');
    await check(input('简介')).toHaveValue('我的改动');
    await page.evaluate(() => {
      const rows = JSON.parse(sessionStorage.copies);
      sessionStorage.copies = JSON.stringify([...rows, { ...rows[0], version: 2, title: '另一页的新标题', description: '另一页的改动' }]);
    });
    await button('保存标题和简介').click();
    await check(page.getByText('已有新版本', { exact: false })).toBeVisible();
    await check(input('简介')).toHaveValue('我的改动');
    await check(input('标题')).toHaveValue('另一页的新标题');
    await check(button('保存标题和简介')).toBeDisabled();
    await button('保留我的编辑，继续修改').click();
    await button('保存标题和简介').click();
    await check(page.getByText('标题和简介已存为第 3 版。')).toBeVisible();
    await button('保存正文').click();
    await check(button('下一步：模拟发布')).toBeEnabled();
    await page.reload();
    await check(input('正文')).toHaveValue('先从选盆开始');
    await check(input('标题')).toHaveValue('另一页的新标题');
    await check(button('下一步：模拟发布')).toBeEnabled();
    await button('历史版本').click();
    await button('上一版').click();
    await check(page.getByText('另一页的改动')).toBeVisible();
    expect(await page.locator('main').evaluate(el => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1);
    expect(errors).toEqual([]);
  } finally {
    await close();
  }
}, 30000);
