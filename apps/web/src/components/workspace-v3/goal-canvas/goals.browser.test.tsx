/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
import { chromium, expect as ui, type Browser } from '@playwright/test';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { buildWorkspacePage, openTab, ORIGIN } from '../__tests__/workspace-test-harness';

const id = 'fb5c6059-1d9d-4386-a513-9a29b7ab79e8';
const brand = { id, name: '手作', asOf: '2026-12-27', works: [], platforms: [
  { platform: 'instagram', name: '手作', handle: null, fans: 300, weekNewFans: null, readOn: null },
] };
const summary = { source: 'live', brands: [brand] };

// The plan refresh is shared between the page, side rail and confirmation, like the tRPC query cache.
const client = `
  import { useSyncExternalStore } from 'react';
  const businessId = '${id}', version = '40000000-0000-4000-a000-000000000000';
  const data = { platforms: [{ role: 'main', platform: 'Instagram' }], topics: [{ title: '一只杯子怎么做' }], content: { pillars: ['手作'] } };
  const brands = [{ name: '手作', businessId, drafts: [{ draftId: 'draft' }], currentSourceVersionId: version, isArchived: false }];
  const readers = new Set();
  let snapshot = {
    businessId, today: '2026-12-27', asOf: '2026-12-27T06:00:00Z', slots: [], goals: [], stage: null, tries: [], lessons: [],
    connections: [], publications: [], waiting: [], undated: [], days: [], daysFrom: '2026-12-27',
  };
  const refresh = () => { readers.forEach(notify => notify()); return Promise.resolve(answer(snapshot)); };
  trpc.opc.businesses.useQuery = () => ({ ...answer(brands), refetch: async () => answer(brands) });
  trpc.opc.read = { useQuery: () => answer({ draftId: 'draft', snapshot: { state: 'published' },
    report: { available: true, id: version, report: { generatedReport: { data: { data } } } } }) };
  trpc.growth.summary.useQuery = () => ({
    ...answer(useSyncExternalStore(notify => { readers.add(notify); return () => readers.delete(notify); }, () => snapshot)),
    refetch: refresh,
  });
  trpc.growth.acceptGoals = { useMutation: () => ({ mutateAsync: async input => {
    snapshot = { ...snapshot, goals: input.goals.map(goal => ({ ...goal, version: 1 })),
      stage: { ...input.stage, id: '20000000-0000-4000-a000-000000000000', revision: 1, planRevision: 0 } };
  } }) };
  trpc.growth.saveSlots = { useMutation: () => ({ mutateAsync: async input => {
    snapshot = { ...snapshot, stage: { ...snapshot.stage, planRevision: 1 },
      slots: input.changes.map(change => ({ ...change.slot, id: change.slotId, workItemId: null, state: 'open', revision: 1 })) };
  } }) };
  let copy = null, item = null;
  trpc.useUtils = () => ({ growth: { summary: { invalidate: refresh } } });
  const mutation = apply => ({ useMutation: () => ({ mutateAsync: async input => apply(input) }) });
  trpc.growth.startWork = mutation(input => {
    item = { title: input.title, workItemId: 'work', sourceAvailable: true, contentType: 'image_text', content: [] };
    snapshot = { ...snapshot, slots: snapshot.slots.map(row => row.id === input.slotId ?
      { ...row, revision: 2, state: 'taken', workItemId: 'work' } : row) };
    return { workItemId: 'work' };
  });
  trpc.growth.workCopy = { useQuery: () => answer({ copy }) };
  trpc.opc.library = { useQuery: () => answer({ businesses: [{ businessId, accounts: [{ items: [item] }] }] }) };
  trpc.growth.saveCopy = mutation(input => copy = { ...input, version: 1, id: 'copy' });
  trpc.opc.saveContentManual = mutation(input => {
    const text = { ...input, version: 1, id: 'body', sourceAvailable: true, contentAvailable: true };
    item.content.push(text);
    return text;
  });
  trpc.growth.simulatePublication = mutation(input => {
    if (input.contentVersionId !== 'body' || input.copyVersionId !== 'copy' || snapshot.publications.length) throw Error();
    snapshot = { ...snapshot, publications: [{ ...input, id: crypto.randomUUID(), state: 'published', simulated: true }] };
    return { publicationId: 'pub' };
  });
  trpc.growth.decideReview = mutation(input => {
    snapshot = { ...snapshot, tries: [{ ...input, id: 'attempt', state: input.decision, targetSlotId: input.target.id }] };
    return { tryId: 'attempt' };
  });
`;

let browser: Browser;
let html: string;
beforeAll(async () => {
  html = await buildWorkspacePage(client);
  browser = await chromium.launch();
}, 60000);
afterAll(async () => { await browser?.close(); });

it.each([1440, 360])('keeps positioning through review and the next topic in the same workspace at %i', async width => {
  const { page, close, errors } = await openTab(browser, html, { width, summary });
  const url = ORIGIN + '/app/workspace';
  const click = (name: string) => page.getByRole('button', { name, exact: true }).click({ timeout: 5000 });
  const overflow = () => page.locator('main').evaluate(node => node.scrollWidth - node.clientWidth);
  try {
    await page.goto(url);
    await click('查看首月目标和计划');
    await click('确认目标，预览计划');
    expect(await overflow()).toBe(0);
    await click('采用这个安排');
    await click('确认计划和第一条');
    await ui(page.getByRole('region', { name: 'AI 教练' })).toContainText('这周做这 3 条');
    await ui(page.getByRole('region', { name: 'Instagram 四周播放' })).toContainText('第 4 周');
    await ui(page).toHaveURL(url);
    if (process.env.WORKSPACE_V3_SHOTS) {
      await page.screenshot({ path: process.env.WORKSPACE_V3_SHOTS + '/goal-canvas-' + width + '.png' });
    }
    expect(await overflow()).toBe(0);
    const shot = async (name: string) => {
      expect(await overflow()).toBe(0);
      if (process.env.WORKSPACE_V3_SHOTS) await page.screenshot({ path: process.env.WORKSPACE_V3_SHOTS + '/' + name + '-' + width + '.png' });
    };
    await click('去定选题');
    await shot('topics');
    await click('就做这条');
    await page.getByRole('button', { name: '用这条' }).first().click({ timeout: 5000 });
    await page.getByLabel('简介', { exact: true }).fill('一个手作练习');
    await click('保存标题和简介');
    await page.getByLabel('正文', { exact: true }).fill('从一块陶泥到一只杯子。');
    await click('保存正文');
    await shot('writing');
    await click('下一步：模拟发布');
    await click('预览模拟发布');
    await shot('schedule');
    await click('确认模拟发布');
    await click('看复盘');
    await click('预览下一条');
    await shot('review');
    await click('确认采纳');
    await click('打开下一条');
    await ui(page.getByText('上次复盘，这次试试')).toBeVisible();
    expect(new URL(page.url()).pathname).toBe('/app/workspace');
    expect(errors).toEqual([]);
  } finally {
    await close();
  }
}, 30000);
