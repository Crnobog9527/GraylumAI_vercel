/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
import { chromium, expect as ui, type Browser } from '@playwright/test';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { buildWorkspacePage, openTab, ORIGIN } from './__tests__/workspace-test-harness';

const brands = ['手作', '陶艺'].map((name, i) => ({
  id: '60000000-0000-4000-8000-00000000000' + i, name, asOf: '2026-12-26', works: [],
  platforms: [{ platform: 'instagram', name, handle: null, fans: 55, weekNewFans: null, readOn: null }],
}));

// Keep the real observer lifecycle: the shared library query is disabled until the selected plan arrives.
const fixture = `
  import { QueryClient, useQuery } from '@tanstack/react-query';
  const client = new QueryClient({ defaultOptions: { queries: { staleTime: 30000, retry: false } } });
  const args = new URLSearchParams(location.search);
  const library = ['手作', '陶艺'].map((name, i) => ({
    businessId: window.testSummary.brands[i].id, accounts: [{ items: [{ workItemId: 'work-' + i, title: name + '新名' }] }]
  }));
  if (args.has('cached')) client.setQueryData(['library'], { businesses: [] });
  window.reads = 0;
  window.offline = args.has('offline');
  window.refreshNames = () => client.refetchQueries({ queryKey: ['library'] });
  const summary = trpc.growth.summary.useQuery;
  trpc.growth.summary.useQuery = (input, options) => useQuery({
    ...options, queryKey: ['summary', input.businessId], queryFn: async () => ({
      ...summary(input).data, slots: [{
        id: 'slot', workItemId: 'work-' + library.findIndex(b => b.businessId === input.businessId),
        title: '计划题名', revision: 1, state: 'taken', plannedOn: '2026-12-26', platforms: ['instagram']
      }]
    })
  }, client);
  trpc.opc.library.useQuery = (_, options) => useQuery({
    ...options, queryKey: ['library'], queryFn: async () => {
      window.reads++;
      if (window.offline) throw new Error('offline');
      return { businesses: library };
    }
  }, client);
`;

let browser: Browser;
let html: string;
beforeAll(async () => {
  html = await buildWorkspacePage(fixture);
  browser = await chromium.launch();
}, 60000);
afterAll(async () => { await browser?.close(); });

async function schedule(flags = '') {
  const tab = await openTab(browser, html, { summary: { source: 'live', brands } });
  await tab.page.goto(ORIGIN + '/app/workspace?tab=schedule&business=' + brands[0]!.id + flags);
  return { ...tab, main: tab.page.getByRole('main') };
}

it('reads names again on return from a freshly cached library', async () => {
  const { page, main, errors, close } = await schedule('&cached');
  try {
    await ui(main).toContainText('手作新名', { timeout: 2000 });
    expect(await page.evaluate('window.reads')).toBe(1);
    expect(errors).toEqual([]);
  } finally { await close(); }
});

it('rechecks names after switching accounts without reloading the document', async () => {
  const { page, main, errors, close } = await schedule();
  try {
    await ui(main).toContainText('手作新名');
    await page.getByRole('button', { name: '切换账号' }).click();
    await page.getByRole('dialog').getByRole('button', { name: /陶艺/ }).click();
    await ui(main).toContainText('陶艺新名', { timeout: 2000 });
    expect(await page.evaluate('window.reads')).toBe(2);
    expect(errors).toEqual([]);
  } finally { await close(); }
});

it('retries the first failure and keeps verified names on a later background failure', async () => {
  const { page, main, errors, close } = await schedule('&cached&offline');
  try {
    await ui(main).toContainText('作品名暂不可用');
    await page.evaluate('window.offline = false');
    await page.getByRole('button', { name: '重新读取' }).click({ timeout: 2000 });
    await ui(main).toContainText('手作新名');
    await page.evaluate('window.offline = true; window.refreshNames()');
    // React Query batches observer notifications after the fetch promise resolves.
    await page.evaluate(() => new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));
    await ui(page.getByRole('button', { name: '重新读取' })).toHaveCount(0);
    await ui(main).toContainText('手作新名');
    expect(await page.evaluate('window.reads')).toBe(3);
    expect(errors).toEqual([]);
  } finally { await close(); }
});
