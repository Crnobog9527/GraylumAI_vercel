/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
import { chromium, expect as ui } from '@playwright/test';
import { expect, it } from 'vitest';
import { buildWorkspacePage, openTab, ORIGIN } from './__tests__/workspace-test-harness';

const fixture = `
  import { QueryClient, useQuery } from '@tanstack/react-query';
  const client = new QueryClient({ defaultOptions: { queries: { staleTime: 30000, retry: false } } });
  const businessId = '30000000-0000-4000-a000-000000000000';
  const today = '2026-12-28';
  const platform = 'instagram';
  window.testSummary = { source: 'live', brands: [{ id: businessId, name: '手作', asOf: today,
    platforms: [platform, 'tiktok'].map(platform => ({ platform, name: '手作', fans: 1 })), works: [] }] };
  const plan = trpc.growth.summary.useQuery({ businessId }).data;
  const results = {
    'growth.summary': { ...plan, stage: { id: 'stage', startsOn: today, number: 1, revision: 1, planRevision: 1, timeZone: 'Asia/Shanghai' },
      goals: [{ id: platform, platform, version: 1, weeks: [100,200,300,400], positioningVersionId: 'v1' }] },
    'user.getUserProfile': { id: 'new', nickname: '新用户' },
    'user.getEntitlements': { level: 'gold' },
    'firstLoop.access': { actor: 'new', localSimulation: false },
    'opc.businesses': [{ businessId, currentSourceVersionId: 'v1', drafts: [{ draftId: 'd' }] }],
  };
  trpc.opc.read = { useQuery: () => ({ isFetchedAfterMount: true, isError: true, error: { data: { code: 'NOT_FOUND' } } }) };
  window.calls = [];
  window.release = {};
  for (const [name, result] of Object.entries(results)) {
    const [domain, key] = name.split('.');
    client.setQueryData([name], name === 'firstLoop.access' ? { actor: 'old', localSimulation: true }
      : name === 'user.getUserProfile' ? { id: 'old', nickname: '旧用户' } : result);
    trpc[domain][key].useQuery = (_, opts) => useQuery({
      ...opts, queryKey: [name], queryFn: () => new Promise(resolve => {
        window.calls.push(name);
        window.release[key] = (value = result) => resolve(value);
      }),
    }, client);
  }
`;

it('starts independent goal reads together and waits for fresh grants, actor and ownership even with a warm cache', async () => {
  const html = await buildWorkspacePage(fixture);
  const browser = await chromium.launch();
  try {
    const { page, errors } = await openTab(browser, html);
    await page.goto(ORIGIN + '/app/workspace');
    const calls = () => page.evaluate('window.calls') as Promise<string[]>;
    await expect.poll(calls).toHaveLength(5);
    const change = page.getByRole('button', { name: '调整 Instagram 目标' });
    await page.evaluate('window.release.summary()');
    await ui(page.getByText('正在核对会员资格…')).toBeVisible();
    await ui(page.getByText('看整个月')).toHaveCount(0);
    await page.evaluate('window.release.getEntitlements()');
    await ui(page.getByText('看整个月')).toBeVisible();
    await ui(page.getByText('报告与评审')).toHaveCount(0);
    await ui(page.getByText('旧用户')).toHaveCount(0);
    await ui(change).toHaveCount(0);
    await page.evaluate('window.release.getUserProfile(); window.release.access()');
    await ui(page.getByText('正在核对定位…')).toBeVisible();
    await ui(change).toHaveCount(0);
    await page.evaluate('window.release.businesses()');
    await ui(change).toBeEnabled();
    expect(await calls()).toHaveLength(5);
    expect(errors).toEqual([]);
  } finally {
    await browser.close();
  }
}, 60000);

it('keeps the rail and tabs mounted during navigation, and rechecks each goals visit before enabling changes', async () => {
  const html = await buildWorkspacePage(fixture);
  const browser = await chromium.launch();
  try {
    const { page, errors } = await openTab(browser, html);
    await page.goto(ORIGIN + '/app/workspace');
    const tabs = page.getByRole('navigation', { name: '账号页面' });
    const change = page.getByRole('button', { name: '调整 Instagram 目标' });
    const release = () => page.evaluate('Object.values(window.release).forEach(fn => fn())');
    await page.waitForFunction('window.calls.length === 5');
    await release();
    await ui(change).toBeEnabled();
    const header = await tabs.elementHandle();
    const rail = await page.getByLabel('账号和平台').elementHandle();
    const top = await page.getByRole('group', { name: '看哪个平台' }).elementHandle();
    const stable = async () => {
      await ui(tabs).toBeVisible();
      for (const node of [header, rail, top]) expect(await node?.evaluate(el => el.isConnected)).toBe(true);
    };
    for (const name of ['选题', '发布排期', '复盘']) {
      await tabs.getByText(name, { exact: false }).click();
      await stable();
      await release();
      if (name === '选题') await ui(page.getByLabel('账号资料和定位')).toBeVisible();
      await stable();
      await tabs.getByText('目标', { exact: true }).click();
      await ui(page.getByText('正在核对会员资格…')).toBeVisible();
      await ui(change).toHaveCount(0);
      await stable();
      await release();
      await ui(change).toBeEnabled();
      await stable();
    }
    await page.getByRole('group', { name: '看哪个平台' }).getByText('Instagram').click();
    await ui(page.getByText('正在核对会员资格…')).toBeVisible();
    await stable();
    await page.evaluate('window.release.getUserProfile(); window.release.businesses(); window.release.access()');
    await ui(change).toHaveCount(0);
    await page.evaluate("window.release.getEntitlements({ level: 'free' })");
    await ui(page.getByText('看整个月')).toBeVisible();
    await ui(change).toHaveCount(0);
    await page.getByText('看整个月').click();
    await ui(page.getByRole('button', { name: '加题' })).toHaveCount(0);
    await stable();
    expect(errors).toEqual([]);
  } finally { await browser.close(); }
}, 30000);
