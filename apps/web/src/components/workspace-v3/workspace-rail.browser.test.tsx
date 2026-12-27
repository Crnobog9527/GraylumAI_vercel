/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
// The new workspace's platform cards, brand switch and phone layout in a real browser (WORKSPACE-V3, unfinished).
// WORKSPACE_V3_SHOTS=<dir> saves screenshots.
import { mkdirSync } from 'node:fs';
import { chromium, expect as browserExpect, type Browser, type Page } from '@playwright/test';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildWorkspacePage, openTab, ORIGIN } from './__tests__/workspace-test-harness';

const shots = process.env.WORKSPACE_V3_SHOTS;
let browser: Browser;
let html = '';
beforeAll(async () => {
  html = await buildWorkspacePage(`
    const read = trpc.growth.summary.useQuery;
    trpc.growth.summary.useQuery = input => {
      const result = read(input);
      if (input.businessId !== 'rail') return result;
      return answer({ ...result.data, today: '2026-12-30', stage: { startsOn: '2026-12-28', number: 1 },
        slots: [28, 29, 30].map(day => ({ id: String(day), state: 'taken', plannedOn: '2026-12-' + day,
          title: '手作' + day, workItemId: String(day), platforms: ['instagram'] })),
        publications: [28, 29].map(day => ({ workItemId: String(day), platform: 'instagram', state: 'published', simulated: day === 28 })),
      });
    };
  `);
  browser = await chromium.launch({ headless: true });
  if (shots) mkdirSync(shots, { recursive: true });
}, 60000);
afterAll(async () => { await browser?.close(); }, 30000);

const URL_ = `${ORIGIN}/app/workspace`;
const PHONE = { width: 390, height: 844, touch: true };
const current = (page: Page) => page.getByRole('navigation', { name: '账号页面' }).locator('[aria-current=page]');
const cards = (page: Page) => page.getByRole('group', { name: '各平台的账号' });
const card = (page: Page, platform: string) => cards(page).locator(`[data-platform=${platform}]`);
const month = (page: Page) => page.getByRole('region', { name: '本月数字' });
const BAD_WORDS = /undefined|null|NaN|\[object/;
const text = (page: Page) => page.locator('body').innerText();

describe('the platform cards', () => {
  it('show only one platform when pressed, and all of them when pressed again', async () => {
    const { page, errors, close } = await openTab(browser, html);
    await page.goto(URL_ + '?tab=review');
    await browserExpect(cards(page).locator('button')).toHaveCount(4);
    await browserExpect(cards(page).locator('button').last()).toHaveText('添加平台');
    await browserExpect(card(page, 'tiktok')).toHaveAttribute('title', '只看 TikTok');
    await browserExpect(card(page, 'tiktok')).toHaveAttribute('aria-label', /粉丝 2,143，本月 12月1日–12月31日，本月播放 11,566.*点一下只看它/);
    const entries = await page.evaluate(() => history.length);
    await card(page, 'tiktok').click();
    await browserExpect(card(page, 'tiktok')).toHaveAttribute('aria-pressed', 'true');
    await browserExpect(card(page, 'tiktok')).toHaveAttribute('title', '再点一次回到全部平台');
    await browserExpect(page.getByRole('group', { name: '看哪个平台' }).getByRole('button', { name: 'TikTok' })).toHaveAttribute('aria-pressed', 'true');
    await browserExpect(current(page)).toHaveText('TikTok 复盘');
    await browserExpect(page).toHaveURL(/platform=tiktok/);
    await browserExpect(page.getByRole('link', { name: '对话', exact: true })).toHaveAttribute('href',
      '/app/workspace?business=sample-bakery&tab=review&platform=tiktok');
    await card(page, 'tiktok').click();
    await browserExpect(card(page, 'tiktok')).toHaveAttribute('aria-pressed', 'false');
    await browserExpect(current(page)).toHaveText('全平台复盘');
    await page.getByRole('group', { name: '看哪个平台' }).getByRole('button', { name: 'X' }).click();
    await browserExpect(card(page, 'x')).toHaveAttribute('aria-pressed', 'true');
    await page.getByTitle('看全部平台').click();
    await browserExpect(current(page)).toHaveText('全平台复盘');
    expect(await page.evaluate(() => history.length)).toBe(entries);
    expect(errors).toEqual([]);
    await close();
  }, 20000);

  it('keep views and impressions apart, and count a work once', async () => {
    const { page, close } = await openTab(browser, html);
    await page.goto(URL_);
    await browserExpect(month(page)).toContainText('12月1日–12月31日');
    await browserExpect(month(page).locator('dl > div')).toHaveText(['发布的作品3 条', '播放22,444', '展示640']);
    await card(page, 'x').click();
    await browserExpect(month(page).locator('dl > div')).toHaveText(['发布的作品2 条', '展示640']);
    await browserExpect(card(page, 'x')).toContainText('本月展示');
    expect(await text(page)).not.toContain('23,084');
    await close();
  }, 20000);

  it('take one line on a short screen with more than two platforms, except the chosen one', async () => {
    const { page, close } = await openTab(browser, html, { width: 1280, height: 640 });
    await page.goto(URL_ + '?platform=tiktok');
    await browserExpect(card(page, 'tiktok').getByText('本月播放')).toBeVisible();
    await browserExpect(card(page, 'instagram').getByText('本月播放')).toBeHidden();
    await browserExpect(card(page, 'instagram').getByText('1,379')).toBeVisible();
    await page.setViewportSize({ width: 1280, height: 1100 });
    await browserExpect(card(page, 'instagram').getByText('本月播放')).toBeVisible();
    await close();
  }, 20000);
});

describe('another brand', () => {
  it('leaves nothing of the one before, and back returns to it', async () => {
    const { page, errors, close } = await openTab(browser, html);
    await page.goto(URL_ + '?business=sample-bakery&tab=goals&platform=tiktok');
    await page.getByRole('button', { name: '切换账号' }).click();
    const sheet = page.getByRole('dialog', { name: '切换账号' });
    await sheet.getByRole('button', { name: /小禾的阳台植物/ }).click();
    await browserExpect(sheet).toBeHidden();
    await browserExpect(page).toHaveURL(URL_ + '?business=sample-plants&tab=goals&platform=all');
    await browserExpect(cards(page).locator('[data-platform]')).toHaveCount(1);
    await browserExpect(page.getByRole('button', { name: '返回上一页' })).toBeVisible();
    await browserExpect(page.getByRole('button', { name: '切换账号' })).toBeFocused();
    const shown = await text(page) + await page.locator('[data-workspace-v3]').innerHTML();
    expect(shown).not.toMatch(/阿宁|bakery|TikTok|Instagram/);
    // The platform gave no followers and no likes: said so, not 0.
    await browserExpect(card(page, 'youtube')).toContainText('暂无数据订阅者');
    await browserExpect(card(page, 'youtube')).toContainText('暂无数据本月点赞');
    expect(await text(page)).not.toMatch(BAD_WORDS);
    await browserExpect(current(page).locator('..').getByRole('link').last()).toHaveText('YouTube 复盘');
    await page.goBack();
    await browserExpect(card(page, 'tiktok')).toHaveAttribute('aria-pressed', 'true');
    await browserExpect(sheet).toBeHidden();
    expect(await text(page)).not.toContain('小禾');
    expect(errors).toEqual([]);
    await close();
  }, 20000);
});

describe('a phone', () => {
  it('has the cards under 今日 on 目标 and the pages in a bar at the foot', async () => {
    const { page, errors, close } = await openTab(browser, html, PHONE);
    await page.goto(URL_);
    const today = (await page.getByRole('heading', { name: '今日' }).boundingBox())!;
    const first = (await card(page, 'instagram').boundingBox())!;
    const second = (await card(page, 'tiktok').boundingBox())!;
    expect(first.y).toBeGreaterThan(today.y);
    expect(second.y).toBe(first.y);
    expect(await cards(page).evaluate(row => row.scrollWidth > row.clientWidth)).toBe(true);
    await browserExpect(page.getByRole('complementary', { name: '账号和平台' })).toBeHidden();
    await browserExpect(page.getByRole('navigation', { name: '账号页面' }).getByRole('link')).toHaveText(['目标', '选题', '作品', '排期', '全平台复盘']);
    await card(page, 'instagram').tap();
    await page.getByRole('link', { name: 'Instagram 复盘' }).tap();
    await browserExpect(page.getByRole('heading', { level: 2 })).toHaveText('Instagram 复盘');
    await browserExpect(page.getByRole('button', { name: '返回目标' })).toBeVisible();
    await browserExpect(cards(page)).toHaveCount(0);
    expect(errors).toEqual([]);
    await close();
  }, 20000);

  it.each([['切换账号', async (page: Page) => page.getByTitle('切换账号').tap()],
    ['添加平台', async (page: Page) => cards(page).getByRole('button', { name: '添加平台' }).tap()]])(
    'back closes the sheet %s before it leaves the page', async (name, open) => {
      const { page, close } = await openTab(browser, html, PHONE);
      await page.goto(`${ORIGIN}/app/profile`);
      await page.getByRole('link', { name: '试用新版工作区' }).click();
      const sheet = page.getByRole('dialog', { name });
      await open(page);
      await browserExpect(sheet).toBeVisible();
      if (name === '添加平台') {
        await browserExpect(sheet).toContainText('还在制作');
        await browserExpect(sheet.getByRole('link')).toHaveCount(0);
      }
      await page.goBack();
      await browserExpect(sheet).toBeHidden();
      await browserExpect(page).toHaveURL(/\/app\/workspace/);
      await page.goBack();
      await browserExpect(page).toHaveURL(`${ORIGIN}/app/profile`);
      await close();
    }, 20000);

  it.each([390, 320])('%ipx wide: everything to press is at least 44px high', async width => {
    const { page, close } = await openTab(browser, html, { ...PHONE, width });
    await page.goto(URL_ + '?platform=tiktok');
    await browserExpect(card(page, 'tiktok')).toBeVisible();
    const low = await page.evaluate(() => [...document.querySelectorAll('main :is(a, button), [class*=accountHeader] :is(a, button), [class*=bottomTabs] a')]
      .map(element => ({ name: element.textContent, box: element.getBoundingClientRect() }))
      .filter(({ box }) => box.height > 0 && (box.height < 44 || box.width < 44)).map(({ name }) => name));
    expect(low).toEqual([]);
    await close();
  }, 20000);
});

it.each([[1440, 900], [1280, 640], [1200, 800], [1024, 768], [768, 900], [390, 844], [320, 640]])('%ix%i: nothing is cut off', async (width, height) => {
  const { page, close } = await openTab(browser, html, { width, height });
  for (const [name, search] of [['goals', '?tab=goals'], ['review', '?tab=review&platform=instagram'], ['brand', '?business=sample-plants']]) {
    await page.goto(URL_ + search);
    await browserExpect(month(page).or(page.getByRole('heading', { level: 2, name: /复盘/ })).first()).toBeVisible();
    const cut = await page.evaluate(() => {
      const main = document.querySelector('main')!;
      const outside = [...document.querySelectorAll('[class*=accountHeader] > *, main > *, aside > *')].filter(element => {
        const box = element.getBoundingClientRect();
        return box.width > 1 && (box.left < 0 || box.right > innerWidth + 0.5);
      }).map(element => element.textContent);
      const scrolls = [main, ...document.querySelectorAll('nav[aria-label=账号页面], [aria-label=看哪个平台]')]
        .filter(element => element.scrollWidth > element.clientWidth + 1).map(element => element.textContent);
      return { outside, scrolls };
    });
    if (shots) await page.screenshot({ path: `${shots}/b-${name}-${width}x${height}.png` });
    expect(cut.outside, name).toEqual([]);
    // On the smallest phone the platforms scroll in their own row.
    if (width >= 390) expect(cut.scrolls, name).toEqual([]);
    expect(await text(page)).not.toMatch(BAD_WORDS);
  }
  if (shots && (width === 1440 || width === 390)) {
    await page.goto(URL_ + '?platform=tiktok');
    await browserExpect(month(page)).toBeVisible();
    await page.screenshot({ path: `${shots}/b-tiktok-${width}x${height}.png` });
    await page.locator('[data-brand-button]:visible').click();
    await page.waitForTimeout(700);
    await page.screenshot({ path: `${shots}/b-sheet-${width}x${height}.png` });
  }
  await close();
}, 40000);

it('keeps the active platform and date in the phone menu, separate from the old workspace', async () => {
  const { page, errors, close } = await openTab(browser, html, PHONE);
  try {
    const address = '/app/workspace?business=sample-bakery&tab=schedule&platform=tiktok&date=2026-12-29';
    await page.goto(ORIGIN + address);
    await page.getByRole('button', { name: '打开导航' }).click();
    const menu = page.getByRole('dialog');
    await browserExpect(menu.getByRole('link', { name: '对话' })).toHaveAttribute('href', address);
    await browserExpect(menu.locator('a[href^="/app/positioning"]')).toHaveCount(0);
    expect(errors).toEqual([]);
  } finally { await close(); }
}, 12000);

it('shows separate simulation and published marks, and jumps to the clicked empty day in the next month', async () => {
  const brand = { id: 'rail', name: '手作', asOf: '2026-12-30', works: [], platforms: [
    { platform: 'instagram', name: '手作', fans: 300, readOn: null, handle: null, weekNewFans: null },
  ] };
  const { page, errors, close } = await openTab(browser, html, { summary: { source: 'live', brands: [brand] } });
  try {
    await page.goto(URL_ + '?tab=schedule&platform=instagram');
    const rail = page.getByRole('complementary', { name: '账号和平台' });
    const week = rail.getByLabel('这周的安排');
    await browserExpect(rail.getByTitle('看全部平台')).toHaveText('手手作1 个平台');
    await browserExpect(rail.getByRole('button', { name: '切换账号' })).toHaveCSS('width', '24px');
    await browserExpect(rail.getByRole('button', { name: '添加平台' })).toHaveCSS('height', '28px');
    await browserExpect(week.getByTitle('12月28日已模拟').locator('i')).toHaveCSS('border-style', 'dashed');
    await browserExpect(week.getByTitle('12月29日已发布').locator('i')).toHaveCSS('background-color', 'rgb(236, 220, 180)');
    await browserExpect(week.getByTitle('1月1日没有安排').locator('i')).toHaveCSS('height', '22px');
    expect((await page.getByRole('main').boundingBox())?.x).toBe(300);
    await week.getByTitle('1月1日没有安排').click();
    await browserExpect(page).toHaveURL(/tab=schedule&platform=instagram&date=2027-01-01$/);
    await browserExpect(page.getByRole('status')).toHaveText('1月1日没有安排');
    await browserExpect(page.getByRole('heading', { name: '2027年1月' })).toBeVisible();
    expect(errors).toEqual([]);
  } finally { await close(); }
}, 15000);
