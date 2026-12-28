/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
// The new workspace shell in a real browser (WORKSPACE-V3, unfinished): who may see it, the five pages, the address, and back.
// WORKSPACE_V3_SHOTS=<dir> saves screenshots.
import { mkdirSync } from 'node:fs';
import { chromium, expect as browserExpect, type Browser, type Page } from '@playwright/test';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildWorkspacePage, openTab, ORIGIN, type Access } from './__tests__/workspace-test-harness';

const shots = process.env.WORKSPACE_V3_SHOTS;
let browser: Browser;
let html = '';
beforeAll(async () => {
  html = await buildWorkspacePage(`
    trpc.ticket = { createTicket: { useMutation: () => ({}) } };
    trpc.user.getUserProfile.useQuery = () => answer({ id: 'u1', nickname: '小王', membership_level: 'pro', avatar_url: null });
  `);
  browser = await chromium.launch({ headless: true });
  if (shots) mkdirSync(shots, { recursive: true });
}, 60000);
afterAll(async () => { await browser?.close(); }, 30000);

const URL_ = `${ORIGIN}/app/workspace`;
const tabs = (page: Page) => page.getByRole('navigation', { name: '账号页面' });
const back = (page: Page) => page.getByRole('button', { name: /^返回/ });
const SAMPLE_WORDS = /示例数据|阿宁|小禾|@sample/;

describe('who sees it', () => {
  it('shows 404 and no sample content for an unlisted account', async () => {
    const tab = await openTab(browser, html, { access: { enabled: false } });
    await tab.page.goto(URL_);
    await browserExpect(tab.page.locator('#stopped')).toHaveText('NOT_FOUND');
    expect(await tab.page.locator('body').innerText()).not.toMatch(SAMPLE_WORDS);
    await tab.close();
  });
  it('offers a retry without exposing the summary when the first permission check fails', async () => {
    const tab = await openTab(browser, html, { access: 'failed' });
    await tab.page.goto(URL_);
    await browserExpect(tab.page.getByRole('alert')).toContainText('无法核对访问权限');
    expect(await tab.page.locator('body').innerText()).not.toMatch(SAMPLE_WORDS);
    await tab.page.getByRole('button', { name: '重试' }).click();
    await browserExpect(tabs(tab.page)).toBeVisible();
    await tab.close();
  });
  it('shows only the empty frame while the answer is on its way', async () => {
    const tab = await openTab(browser, html, { access: undefined });
    await tab.page.goto(URL_);
    await browserExpect(tab.page.getByTestId('signed-in-shell')).toBeVisible();
    expect(await tab.page.locator('body').innerText()).not.toMatch(SAMPLE_WORDS);
    await tab.close();
  });
  it('puts the way in on 个人中心 for a listed account only', async () => {
    const listed = await openTab(browser, html);
    await listed.page.goto(`${ORIGIN}/app/profile`);
    await browserExpect(listed.page.getByRole('link', { name: '试用新版工作区' })).toHaveAttribute('href', '/app/workspace');
    await listed.close();
    for (const access of [{ enabled: false }, 'failed', undefined] as Access[]) {
      const other = await openTab(browser, html, { access });
      await other.page.goto(`${ORIGIN}/app/profile`);
      await browserExpect(other.page.locator('#root')).toBeEmpty();
      await other.close();
    }
  });
});

const LIVE = '5a000000-0000-4000-8000-000000000001';
const live = (brands = [{ id: LIVE, name: '我的手作', asOf: '2026-12-26',
  platforms: [{ platform: 'instagram', name: '我的手作', handle: null, fans: 321, weekNewFans: null, readOn: '2026-12-26' }],
  works: [{ id: 'w1', publications: [{ platform: 'instagram', status: 'published', publishedOn: '2026-12-05', reach: 777, likes: null }] }] }]) =>
  ({ source: 'live', brands });

describe('whose data it is', () => {
  it('shows the account\'s own brands without the sample mark or anything of the sample', async () => {
    const { page, errors, close } = await openTab(browser, html, { summary: live() });
    await page.goto(URL_);
    await browserExpect(page.getByRole('heading', { level: 1 })).toHaveText('我的手作');
    await browserExpect(page.getByText('777').first()).toBeVisible();
    expect(await page.locator('body').innerText()).not.toMatch(/示例|阿宁|小禾|@sample|null/);
    await tabs(page).getByRole('link', { name: '作品' }).click();
    await browserExpect(page).toHaveURL(`${URL_}?business=${LIVE}&tab=works&platform=all`);
    expect(errors).toEqual([]);
    await close();
  }, 20000);
  it('does not claim zero works for a brand without any platform', async () => {
    const [mine] = live().brands;
    const summary = { source: 'live', brands: [{ ...mine, works: [], platforms: [] }] };
    const { page, close } = await openTab(browser, html, { summary });
    await page.goto(URL_);
    const totals = page.getByRole('region', { name: '本月数字' });
    await browserExpect(totals).toBeHidden();
    await page.setViewportSize({ width: 1199, height: 900 });
    await browserExpect(totals).toContainText('暂无数据');
    expect(await totals.innerText()).not.toMatch(/0 条|还没发/);
    await close();
  });
  it.each<[string, string | null, object[], RegExp, RegExp]>([
    ['last read earlier this month', '2026-12-03', [], /截至12月3日还没发[^]*发布的作品\s*暂无数据/, /0 条/],
    ['nothing was read yet', null, [], /这个月的作品暂无数据[^]*发布的作品\s*暂无数据[^]*还没读全，不代表没有发过/, /0 条|还没发/],
    ['only some of it was read', null, live().brands[0].works, /作品还没读全，可能偏少[^]*发布的作品\s*1 条[^]*还没读全，上面的数字可能偏少/, /还没发/],
    ['it was read, and there is none', '2026-12-26', [], /这个月还没发[^]*发布的作品\s*0 条/, /没读全/]])('%s', async (_n, readOn, works, says, never) => {
    const [mine] = live().brands;
    const { page, close } = await openTab(browser, html, { summary: { source: 'live', brands: [{ ...mine, works, platforms: [{ ...mine.platforms[0], readOn }] }] } });
    await page.goto(URL_);
    await browserExpect(tabs(page)).toBeVisible();
    const totals = page.getByRole('region', { name: '本月数字' });
    await browserExpect(totals).toBeHidden();
    const cards = page.getByRole('group', { name: '各平台的账号' }).getByRole('button').first();
    const desktop = await cards.innerText();
    await page.setViewportSize({ width: 1199, height: 900 });
    await browserExpect(totals).toBeVisible();
    await browserExpect(cards).toHaveText(desktop.replace(/\s+/g, ' '), { useInnerText: true });
    const text = (await cards.innerText()) + '\n' + (await totals.innerText());
    expect(text).toMatch(says);
    expect(text).not.toMatch(never);
    await close();
  });
  it('keeps the invented brands behind an address that names one, marked as a sample', async () => {
    const { page, close } = await openTab(browser, html, { summary: live() });
    await page.goto(`${URL_}?business=sample-plants&tab=goals&platform=all`);
    await browserExpect(page.getByText('示例数据')).toBeVisible();
    await browserExpect(page.getByText('我的手作')).toHaveCount(0);
    await page.evaluate(() => {
      window.history.pushState({}, '', '/app/workspace');
      window.dispatchEvent(new PopStateEvent('popstate'));
    });
    await browserExpect(page.getByRole('heading', { level: 1 })).toHaveText('我的手作');
    await browserExpect(page.getByText('示例数据')).toHaveCount(0);
    await close();
  });
  it('says there is no account yet, and does not fill the page with the sample', async () => {
    const { page, close } = await openTab(browser, html, { summary: live([]) });
    await page.goto(URL_);
    await browserExpect(page.getByRole('heading', { level: 1, name: '还没有账号' })).toHaveClass(/sr-only/);
    expect(await page.locator('body').innerText()).not.toMatch(SAMPLE_WORDS);
    await close();
  });
  it('waits with the empty frame, says when the read failed, and reads again on 重试', async () => {
    const waiting = await openTab(browser, html, { summary: 'pending' });
    await waiting.page.goto(URL_);
    await browserExpect(waiting.page.getByTestId('signed-in-shell')).toBeVisible();
    await waiting.close();
    const { page, close } = await openTab(browser, html, { summary: 'failed' });
    await page.goto(URL_);
    await browserExpect(page.getByRole('alert')).toHaveText('账号数据没有读到，请再试一次。');
    await browserExpect(page.getByRole('link', { name: '回首页' })).toHaveAttribute('href', '/app');
    await browserExpect(page.locator('a[href^="/app/positioning"]')).toHaveCount(0);
    expect(await page.locator('body').innerText()).not.toMatch(SAMPLE_WORDS);
    await page.getByRole('button', { name: '重试' }).click();
    await browserExpect(tabs(page)).toBeVisible();
    await close();
  }, 20000);
});

describe('the five pages', () => {
  it('changes the page and the address, and the browser goes back and forward through them', async () => {
    const { page, errors, close } = await openTab(browser, html);
    await page.goto(URL_);
    await browserExpect(tabs(page).getByRole('link')).toHaveText(['目标', '选题', '作品', '发布排期', '全平台复盘']);
    await browserExpect(page.getByText('示例数据')).toBeVisible();
    await tabs(page).getByRole('link', { name: '作品' }).click();
    await browserExpect(page).toHaveURL(URL_ + '?business=sample-bakery&tab=works&platform=all');
    await browserExpect(back(page)).toHaveText('返回目标');
    await tabs(page).getByRole('link', { name: '全平台复盘' }).click();
    await browserExpect(page.getByRole('heading', { level: 2 })).toHaveText('全平台复盘');
    await browserExpect(back(page)).toHaveText('返回作品');
    await page.goBack();
    await browserExpect(tabs(page).locator('[aria-current=page]')).toHaveText('作品');
    await browserExpect(back(page)).toHaveText('返回目标');
    await page.goForward();
    await browserExpect(back(page)).toHaveText('返回作品');
    await page.reload();
    await browserExpect(back(page)).toHaveText('返回作品');
    await back(page).click();
    await browserExpect(tabs(page).locator('[aria-current=page]')).toHaveText('作品');
    expect(errors).toEqual([]);
    await close();
  }, 20000);

  it('opens a shared link as it is and goes up when there is nothing behind it', async () => {
    const { page, close } = await openTab(browser, html);
    // The tab's first page, as a link opened in a new tab has it (no blank page before it).
    await page.goto(URL_ + '?business=sample-bakery&tab=review&platform=tiktok');
    await browserExpect(tabs(page).locator('[aria-current=page]')).toHaveText('TikTok 复盘');
    await browserExpect(back(page)).toHaveText('返回目标');
    await back(page).click();
    await browserExpect(tabs(page).locator('[aria-current=page]')).toHaveText('目标');
    await browserExpect(back(page)).toHaveText('返回首页');
    await back(page).click();
    await browserExpect(page).toHaveURL(ORIGIN + '/app');
    await close();
  }, 20000);

  it('says 返回上一页 when it was opened from another page of the site, and returns there', async () => {
    const { page, close } = await openTab(browser, html);
    await page.goto(`${ORIGIN}/app/profile`);
    await page.getByRole('link', { name: '试用新版工作区' }).click();
    await browserExpect(back(page)).toHaveText('返回上一页');
    await back(page).click();
    await browserExpect(page).toHaveURL(`${ORIGIN}/app/profile`);
    await close();
  }, 20000);

  it('keeps the new workspace independent and places account controls at the foot of the desktop rail', async () => {
    const { page, close } = await openTab(browser, html);
    await page.goto(URL_);
    await browserExpect(page.locator('a[href^="/app/positioning"]')).toHaveCount(0);
    await browserExpect(page.getByRole('navigation', { name: '全局导航' }).getByRole('link'))
      .toHaveText(['首页', '对话', '资料库', '功能广场', '个人中心']);
    const credits = page.getByRole('link', { name: '12345 积分' });
    await browserExpect(credits).toHaveAttribute('href', '/app/profile?tab=subscription');
    const desktop = (await credits.boundingBox())!;
    expect(desktop.x).toBeLessThan(284);
    expect(desktop.y).toBeGreaterThan(820);
    await browserExpect(page.getByText('小王')).toBeVisible();
    await browserExpect(page.getByText('Pro', { exact: true })).toBeVisible();
    await page.getByRole('button', { name: '在线反馈' }).click();
    const dialog = page.getByRole('dialog', { name: '在线反馈' });
    await browserExpect(dialog.getByLabel('问题描述')).toBeVisible();
    await page.keyboard.press('Escape');
    await browserExpect(dialog).toBeHidden();
    await page.setViewportSize({ width: 1199, height: 900 });
    await browserExpect(credits).toBeVisible();
    expect((await credits.boundingBox())!.y).toBeLessThan(80);
    await browserExpect(page.getByRole('button', { name: /^语言/ })).toBeVisible();
    await close();
  });
});

describe('a phone', () => {
  it('has the pages of the site in a sheet, which back closes before it leaves the page', async () => {
    const { page, errors, close } = await openTab(browser, html, { width: 390, height: 844, touch: true });
    await page.goto(`${ORIGIN}/app/profile`);
    await page.getByRole('link', { name: '试用新版工作区' }).click();
    const sheet = page.getByRole('dialog', { name: '全部入口' });
    const open = page.getByRole('button', { name: '打开导航' });
    await open.click();
    await browserExpect(sheet.getByRole('link')).toHaveText(['首页', '对话', '资料库', '功能广场', '个人中心']);
    for (const link of await sheet.getByRole('link').all()) expect((await link.boundingBox())!.height).toBeGreaterThanOrEqual(44);
    await page.goBack();
    await browserExpect(sheet).toBeHidden();
    await browserExpect(page).toHaveURL(/\/app\/workspace/);
    // Closed by Esc, the sheet leaves no entry behind: one more back leaves the page.
    await open.click();
    await browserExpect(sheet).toBeVisible();
    await page.keyboard.press('Escape');
    await browserExpect(sheet).toBeHidden();
    await browserExpect(page).toHaveURL(/\/app\/workspace/);
    // A page opened from the sheet takes the sheet's place: back shows the workspace without it.
    await open.click();
    await sheet.getByRole('link', { name: '资料库' }).click();
    await browserExpect(page).toHaveURL(/\/app\/library\?returnTo=%2Fapp%2Fworkspace/);
    await page.goBack();
    await browserExpect(open).toBeVisible();
    await browserExpect(sheet).toBeHidden();
    await page.goBack();
    await browserExpect(page).toHaveURL(`${ORIGIN}/app/profile`);
    expect(errors).toEqual([]);
    await close();
  }, 30000);
});

it.each([[1440, 900], [1280, 640], [768, 900], [390, 844], [320, 640]])('%ix%i: nothing is wider than the screen', async (width, height) => {
  const { page, close } = await openTab(browser, html, { width, height });
  await page.goto(URL_ + '?tab=works');
  await tabs(page).getByRole('link', { name: '全平台复盘' }).click();
  await browserExpect(back(page)).toHaveText('返回作品');
  const wide = await page.evaluate(() => [...document.querySelectorAll('[data-workspace-v3] :is(header, main, h1, h2, button, a)')]
    // The pages and the platforms may be wider than a small phone: they scroll in their own row.
    .filter(element => !element.closest('nav, [role=group]')).map(element => ({ name: element.textContent?.slice(0, 20), box: element.getBoundingClientRect() }))
    .filter(({ box }) => box.width > 0 && (box.left < 0 || box.right > innerWidth + 0.5)).map(({ name }) => name));
  expect(wide).toEqual([]);
  if (shots) await page.screenshot({ path: `${shots}/a-${width}x${height}.png` });
  await close();
}, 20000);
