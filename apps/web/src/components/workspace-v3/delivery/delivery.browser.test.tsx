/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
import { chromium, expect as browserExpect } from '@playwright/test';
import { expect, it } from 'vitest';
import { buildWorkspacePage, openTab, ORIGIN } from '../__tests__/workspace-test-harness';

const id = (n: number) => '60000000-0000-4000-8000-' + String(n).padStart(12, '0');
const businessId = id(1);
const brand = { id: businessId, name: '手作', asOf: '2026-12-26', works: [],
  platforms: [{ platform: 'instagram', name: '手作', handle: null, fans: 55, weekNewFans: null, readOn: null }] };
const fixture = `
  const log = window.deliveryLog = [];
  const businessId = '${businessId}';
  const workItemId = '${id(2)}';
  const item = { workItemId, sourceAvailable: true, contentType: 'video', archived: false, deleted: false, content: [
    { id: '${id(3)}', kind: 'script', version: 3, status: 'final', body: '已存的正文', contentAvailable: true, sourceAvailable: true }
  ] };
  const readSummary = trpc.growth.summary.useQuery;
  const reviewing = location.search.includes('tab=review');
  trpc.growth.summary.useQuery = input => answer({ ...readSummary(input).data, asOf: '2026-12-26T12:00:00Z',
    publications: reviewing ? [{id: '${id(6)}', workItemId, platform: 'instagram', state: 'published', simulated: true}] : [],
    slots: [
    { id: '${id(7)}', workItemId: null, revision: 1, title: '周日手作', state: 'open', plannedOn: '2026-12-27', platforms: ['instagram'] },
    { id: '${id(5)}', workItemId, revision: 1, title: '周末手作', state: 'taken', plannedOn: '2026-12-26', platforms: ['instagram'] },
  ] });
  trpc.opc.library = { useQuery: () => answer({ businesses: [{ businessId, accounts: [{ items: [item] }] }] }) };
  trpc.growth.workCopy = { useQuery: () => answer({ copy: {
    id: '${id(4)}', title: '一起来做手工', description: '', version: 2,
  } }) };
  trpc.growth.simulatePublication = { useMutation: () => ({ mutateAsync: async cmd => {
    log.push(cmd);
    throw new Error('response lost');
  } }) };
  trpc.growth.decideReview = trpc.growth.simulatePublication;
  trpc.useUtils = () => ({ growth: { summary: { invalidate: async () => { log.push('check'); } } } });
`;

it('reviews the selected date and rechecks then reuses the identical simulation after a lost response', async () => {
  const html = await buildWorkspacePage(fixture);
  const browser = await chromium.launch({ headless: true });
  try {
    const { page, errors } = await openTab(browser, html, { width: 340, height: 780, summary: { source: 'live', brands: [brand] } });
    page.setDefaultTimeout(5000);
    await page.goto(ORIGIN + '/app/workspace?business=' + businessId + '&tab=schedule&platform=all');
    const click = (name: string) => page.getByRole('button', { name, exact: true }).click();
    await click('下一个月');
    await browserExpect(page.getByRole('heading', { name: '2027年1月' })).toBeVisible();
    await click('今天');
    await click('周');
    await click('2026-12-26 · Instagram · 周末手作 · 计划');
    await browserExpect(page.getByText('已存的正文')).toBeVisible();
    await click('预览模拟发布');
    await click('取消');
    const read = () => page.evaluate(() => (window as unknown as { deliveryLog: unknown[] }).deliveryLog);
    expect(await read()).toEqual([]);
    await click('预览模拟发布');
    await click('确认模拟发布');
    await click('重试同一次模拟');
    await browserExpect(page.getByRole('button', { name: '重试同一次模拟' })).toBeVisible();
    const log = await read();
    expect(log[0]).toMatchObject({ businessId, workItemId: id(2), contentVersionId: id(3), copyVersionId: id(4),
      slotId: id(5), platform: 'instagram', requestId: expect.any(String) });
    expect(log).toEqual([log[0], 'check', log[0], 'check']);
    expect(await page.locator('main').evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);
    await page.goto(ORIGIN + '/app/workspace?business=' + businessId + '&tab=review&platform=all');
    await click('预览下一条');
    await click('确认采纳');
    await click('重试同一决定');
    await browserExpect(page.getByRole('button', { name: '重试同一决定' })).toBeVisible();
    const decisions = await read();
    expect(decisions[0]).toMatchObject({ publicationId: id(6), target: { kind: 'slot', id: id(7) },
      decision: 'accepted', basis: { watchedVideo: false, comparedPosts: 0, facts: [] } });
    expect(decisions).toEqual([decisions[0], 'check', decisions[0], 'check']);
    expect(await page.locator('main').evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);
    expect(errors).toEqual([]);
  } finally {
    await browser.close();
  }
}, 60000);
