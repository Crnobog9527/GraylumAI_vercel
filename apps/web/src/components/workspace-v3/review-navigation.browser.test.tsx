/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
import { chromium, expect as ui, type Browser } from '@playwright/test';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { buildWorkspacePage, openTab, ORIGIN } from './__tests__/workspace-test-harness';
import { workspaceReturn } from './library-route';

const business = '60000000-0000-4000-8000-000000000001';
const source = '60000000-0000-4000-8000-000000000002';
const target = '60000000-0000-4000-8000-000000000003';
const platforms = ['instagram', 'youtube'] as const;
const brand = { id: business, name: '陶艺', asOf: '2026-12-26', works: [],
  platforms: platforms.map(platform => ({ platform, name: '陶艺', handle: null, fans: 30, weekNewFans: null, readOn: null })) };
const summary = { source: 'live', brands: [brand] };
const path = '/app/workspace?business=' + business + '&tab=';
const url = (tab: string, slot?: string) => ORIGIN + path + tab + '&platform=instagram' + (slot ? '&slot=' + slot : '');
const fixture = `
  const summary = trpc.growth.summary.useQuery;
  const platform = 'instagram';
  const row = { platforms:[platform], plannedOn:'2026-12-26', direction:'陶艺', revision:1 };
  const item = { workItemId:'work', title:'手作杯', sourceAvailable:true, contentType:'image_text', content:[] };
  trpc.growth.summary.useQuery = input => answer({ ...summary(input).data, asOf:'2026-12-26T12:00:00Z',
    stage:{id:'stage',startsOn:'2026-12-26',number:1,endsOn:'2027-01-22',planRevision:1,timeZone:'Asia/Shanghai'},
    goals:[{platform, weeks:[30,40,50,60], positioningVersionId:'v'}],
    slots:[{...row,id:'${source}',title:'手作杯',workItemId:'work',state:'taken'},
      {...row,id:'${target}',title:'杯把',state:'open',plannedOn:'2026-12-27'}],
    publications:[{id:'pub',platform,workItemId:'work',state:'published',simulated:true}],
    tries:[{id:'try',publicationId:'pub',platform,targetSlotId:'${target}',state:'accepted',variable:'opening',
      change:'先展示成品',metric:'views',sourceDeleted:false}]
  });
  trpc.opc.library.useQuery = () => answer({businesses:[{businessId:'${business}',accounts:[{items:[item]}]}]});
  trpc.growth.simulationReceipt = {useQuery:()=>answer({contentVersion:2,copyVersion:1})};
  trpc.growth.workCopy = {useQuery:()=>answer({copy:null})};
  for(const method of ['startWork','decideReview','settleTry','simulateScript','saveCopy','simulatePublication'])
    trpc.growth[method]={useMutation:()=>({})};
  trpc.opc.saveContentManual={useMutation:()=>({})};
`;
let browser: Browser;
let html: string;
beforeAll(async () => {
  html = await buildWorkspacePage(fixture);
  browser = await chromium.launch();
}, 60000);
afterAll(async () => { await browser?.close(); });

it.each([
  ['works', undefined, '看复盘'],
  ['schedule', source, '看复盘'],
  ['review', undefined, '查看单条复盘'],
  ['review', undefined, '查看复盘建议'],
  ['goals', undefined, '左栏'],
  ['goals', undefined, '本周'],
  ['works', source, '查看复盘'],
  ['topics', target, '查看来源复盘'],
] as const)('opens from %s %s %s and back returns to the exact entry', async (tab, slot, name) => {
  const { page, errors, close } = await openTab(browser, html, { summary });
  try {
    page.setDefaultTimeout(3500);
    const entry = url(tab, slot);
    await page.goto(entry);
    const opener = name === '左栏' ? page.getByLabel('今天的安排').getByRole('button', { name: /手作杯/ })
      : name === '本周' ? page.locator('main').getByRole('button', { name: /手作杯/ })
      : page.getByRole('button', { name, exact: true });
    await opener.press('Enter');
    const dialog = page.getByRole('dialog', { name: /复盘 · 手作杯/ });
    await ui(dialog).toBeVisible();
    await ui(page).toHaveURL(url('review', source));
    await page.goBack();
    await ui(page).toHaveURL(entry);
    await ui(dialog).toHaveCount(0);
    if (tab === 'review') await ui(opener).toBeFocused();
    expect(errors).toEqual([]);
  } finally { await close(); }
}, 12000);

it('keeps the slot on reload and library return, and dismisses without reopening on Back', async () => {
  const { page, errors, close } = await openTab(browser, html, { summary });
  try {
    page.setDefaultTimeout(4000);
    await page.goto(url('works'));
    await page.getByRole('button', { name:'看复盘' }).click();
    const dialog = page.getByRole('dialog', { name:/复盘 · 手作杯/ });
    await ui(dialog).toBeVisible();
    await page.reload();
    await ui(dialog).toBeVisible();
    const link = await dialog.getByRole('link', {name:/资料库/}).getAttribute('href');
    const dest = new URL(link!, ORIGIN).searchParams.get('returnTo')!;
    expect(workspaceReturn(dest, [brand])?.href).toBe(url('review', source).slice(ORIGIN.length));
    await page.keyboard.press('Escape');
    await ui(page).toHaveURL(url('review'));
    await ui(dialog).toHaveCount(0);
    await ui(page.getByText('每条作品', {exact:true})).toBeVisible();
    await page.goBack();
    await ui(page).toHaveURL(url('works'));
    for (const action of ['关闭单条复盘', '遮罩']) {
      await page.goto(url('review'));
      const opener = page.getByRole('button', { name:'查看单条复盘' });
      await opener.click();
      await ui(dialog).toBeVisible();
      if (action === '遮罩') await page.mouse.click(2,2);
      else await dialog.getByRole('button', { name:action }).click();
      await ui(opener).toBeFocused();
      await ui(page).toHaveURL(url('review'));
    }
    expect(errors).toEqual([]);
  } finally { await close(); }
}, 20000);

it('uses one entry for the review and library when adjacent history is unavailable', async () => {
  const { page, errors, close } = await openTab(browser, html, { summary });
  try {
    await page.addInitScript(() => Object.defineProperty(window, 'navigation', { value: undefined }));
    await page.goto(url('works'));
    await page.getByRole('button', { name: '看复盘' }).click({ timeout: 4000 });
    const dialog = page.getByRole('dialog', { name: /复盘 · 手作杯/ });
    await dialog.getByRole('link', { name: '资料库' }).click({ timeout: 4000 });
    await ui(page).toHaveURL(/\/app\/library\?/);
    const target = new URL(page.url()).searchParams.get('returnTo');
    expect(target).toBe(url('review', source).slice(ORIGIN.length));
    await page.evaluate(destination => location.replace(destination!), target);
    await ui(dialog).toBeVisible();
    await page.keyboard.press('Escape');
    await ui(page).toHaveURL(url('review'));
    await page.goBack();
    await ui(page).toHaveURL(url('works'));
    expect(errors).toEqual([]);
  } finally { await close(); }
}, 16000);
