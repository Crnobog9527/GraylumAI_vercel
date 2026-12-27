/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
import { chromium, expect as ui, type Browser } from '@playwright/test';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { buildWorkspacePage, openTab, ORIGIN } from '../__tests__/workspace-test-harness';

const client = `
  import { useSyncExternalStore } from 'react';
  const businessId = 'brand', draftId = 'draft', sessionId = 'session', roundId = 'round';
  const brand = {businessId, name:'手工作坊', drafts: [{draftId,sessionId,roundId}]};
  const readers = new Set();
  let rows = [];
  const writes = window.positionWrites = [];
  const answers = data => ({ ...answer(data), refetch: async () => answer(data) });
  const registration = 'manual-workflow';
  trpc.opc.catalog.useQuery = () => answer([{id:registration}]);
  trpc.opc.start.useMutation = () => ({ mutateAsync: async input => {
    writes.push(input);
    rows = [brand];
    return {draftId};
  }});
  trpc.opc.businesses.useQuery = () => ({
    ...answer(useSyncExternalStore(fn => { readers.add(fn); return () => readers.delete(fn); }, () => rows)),
    refetch:async () => { readers.forEach(fn => fn()); return answer(rows); },
  });
  let draft = { draftId, sessionId, roundId, snapshot: { state:'draft', workflow:{ steps:[{id:'goal',title:'目标'}] },
    steps:{goal:{ valid:false,version:3 }} }, information:{goal:{schema:[{id:'who',title:'目标受众'},{id:'given',title:'已确认'}],
    values:{given:{value:'保留',status:'confirmed',nature:'fact'}}}} };
  trpc.opc.read = { useQuery: () => ({
    ...answer(useSyncExternalStore(fn => { readers.add(fn); return () => readers.delete(fn); }, () => draft)),
    refetch:async () => { readers.forEach(fn => fn()); return answer(draft); },
  }) };
  trpc.opc.information = {useMutation: () => ({mutateAsync: async input => {
    writes.push(input);
    if (writes.length === 2) throw new Error('unknown');
    draft = { ...draft, snapshot:{ ...draft.snapshot, steps:{goal:{valid:false,version:4}} },
      information:{goal:{ ...draft.information.goal, values:input.values }} };
  }})};
  trpc.user.getEntitlements.useQuery = () => answers({level: 'free'});
`;
let browser: Browser;
let html: string;
const url = ORIGIN + '/app/workspace';

beforeAll(async () => {
  html = await buildWorkspacePage(client);
  browser = await chromium.launch();
}, 60000);
afterAll(async () => { await browser?.close(); });

async function setup(report: unknown) {
  const tab = await openTab(browser, html, { width: 360, summary: { source: 'live', brands: [] } });
  const { page } = tab;
  const reads: string[] = [];
  await page.route('**/api/turn/**', async route => {
    reads.push(route.request().method() + ' ' + new URL(route.request().url()).pathname);
    await route.fulfill({ json: { report } });
  });
  await page.goto(url);
  await page.getByRole('button', { name: '建立定位草稿' }).click({ timeout: 4000 });
  return { ...tab, reads };
}

it('starts a real draft without opening a mentor turn, preserves confirmed values and retries the exact save', async () => {
  const { page, errors, reads, close } = await setup(null);
  try {
    await page.getByLabel('目标受众').fill('刚入门的陶艺爱好者', { timeout: 4000 });
    await ui(page.getByLabel('已确认')).not.toBeEditable();
    const save = page.getByRole('button', { name: '保存这一步' });
    await save.click();
    await ui(page.getByRole('status')).toContainText('没有确认保存成功');
    await save.click();
    await ui(page.getByRole('status')).toContainText('资料已保存');
    const writes = await page.evaluate(() => (window as unknown as { positionWrites: unknown[] }).positionWrites);
    expect(writes[0]).toMatchObject({ businessId: null, mode: 'manual', registration: 'manual-workflow' });
    expect(writes[1]).toMatchObject({ expectedVersion: 3, stepId: 'goal', values: {
      who: { value: '刚入门的陶艺爱好者', status: 'provisional' }, given: { value: '保留', status: 'confirmed', nature: 'fact' },
    } });
    expect(writes[2]).toEqual(writes[1]);
    expect(reads).toEqual(['GET /api/turn/report']);
    expect(errors).toEqual([]);
  } finally { await close(); }
}, 15000);

it.each([true, false])('never exposes a full report to a free account (restricted=%s)', async restricted => {
  const { page, errors, reads, close } = await setup({
    state: 'closed', delivered: true, requestId: 'saved', body: '不应展示完整报告', restricted,
    diagnosis: { platform: 'Instagram', statement: '诊断结论', verdict: '方向可行', reasons: ['理由'], sample: '一只陶杯的诞生' },
  });
  try {
    await ui(page.getByText(restricted ? '一只陶杯的诞生' : '订阅后可查看完整报告。')).toBeVisible();
    expect(await page.locator('body').innerText()).not.toMatch(/不应展示完整报告|修改报告|确定定稿/);
    expect(reads).toEqual(['GET /api/turn/report']);
    expect(errors).toEqual([]);
  } finally { await close(); }
}, 15000);
