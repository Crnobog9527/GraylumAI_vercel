/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
import { chromium, expect as check } from '@playwright/test';
import { expect, it } from 'vitest';
import { advanceTrial, initialTrial, trialInput, trialView } from '../../../../../../packages/api/src/services/positioningTrial/flow';
import { buildWorkspacePage, openTab, ORIGIN } from '../__tests__/workspace-test-harness';

const client = `
import { useEffect, useState } from 'react';
let update;
trpc.positioningTrial = {
  read: { useQuery() {
    const [data, set] = useState();
    const [status, setStatus] = useState({});
    update = set;
    const refetch = () => window.readTrial().then(next => { set(next); setStatus({}); });
    useEffect(() => { void refetch(); }, []);
    window.readStatus = setStatus;
    return { data, refetch, ...status };
  } },
  advance: { useMutation: () => ({ mutateAsync: input => window.advanceTrial(input) }) },
};
trpc.runtime = { reportAvailable: { useQuery: () => ({ data: {priceCredits:1000} }) } };
trpc.useUtils = () => ({ positioningTrial: { read: { setData: (_, next) => update(next) } } });
`;

it('walks the free diagnosis, edit, reload, upgrade and interrupted first plan in Chromium', async () => {
  const html = await buildWorkspacePage(client);
  const browser = await chromium.launch({ headless: true });
  try {
    const { page, errors } = await openTab(browser, html, { width: 390, height: 844, touch: true });
    page.setDefaultTimeout(4000);
    let now = '2026-12-26T09:00:00Z';
    let state = initialTrial(now);
    let paid = false, attempts = 0;
    const read = () => trialView(state, paid, now);
    await page.exposeFunction('readTrial', read);
    await page.exposeFunction('advanceTrial', (value: unknown) => {
      const input = trialInput.parse(value);
      state = advanceTrial(state, input, paid, { priceCredits: 1000 }, now);
      if (input.action.kind === 'plan' && !attempts++) throw new Error('simulated lost response');
      return read();
    });
    const click = (name: string) => page.getByRole('button', { name, exact: true }).click();
    const open = async () => {
      await page.goto(ORIGIN + '/app/workspace?business=sample-bakery&tab=goals&platform=instagram');
      await click('体验定位到目标 · Instagram');
    };
    const generate = async () => {
      for (const label of ['七项已核对，进入诊断', '认可诊断，查看定位', '确认这版定位', '模拟生成 · 1000 积分', '确认模拟扣 1000 积分'])
        await click(label);
      await check(page.getByText(/只读选题样例 ·/)).toBeVisible();
    };
    await open();
    const field = page.locator('#trial-answer');
    await field.fill('没提交的草稿');
    await page.evaluate(() => (window as unknown as {readStatus: (s:object)=>void}).readStatus({isFetching:true}));
    await check(page.getByText('正在核对最新进度…')).toBeVisible();
    await page.evaluate(() => (window as unknown as {readStatus: (s:object)=>void}).readStatus({isError:true}));
    await check(page.getByText('重新读取进度')).toBeVisible();
    await page.evaluate(() => (window as unknown as {readStatus: (s:object)=>void}).readStatus({}));
    await check(field).toHaveValue('没提交的草稿');
    await field.fill('');
    await click('换个问法');
    for (const item of ['给生意带客户','家庭烘焙','湾区办庆典的家庭','Instagram','本地同行','不露脸','有熟客和基本设备']) {
      await page.locator('form').getByRole('button', { name: item, exact: true }).click();
      if (item === '不露脸') await click('暂不花钱');
      await click('保存并继续');
    }
    await generate();
    expect(await page.locator('body').innerText()).not.toContain('每条只试一个变化');
    await page.getByRole('button', { name: /赛道与内容/ }).click();
    await page.locator('form textarea').fill('手工蛋糕');
    await click('保存并继续');
    await check(page.getByText(/报告已过期/)).toBeVisible();
    await generate();
    await check(page.getByText('确认这版报告')).toHaveCount(0);
    const version = state.report!.id;
    await open();
    await check(page.getByText(/只读选题样例 ·/)).toBeVisible();
    expect(state.report!.id).toBe(version);
    expect(state.facts.stage).toBeNull();
    paid = true;
    await click('重新核对会员资格');
    await click('确认这版报告');
    await check(page.getByText('定位已定稿。')).toBeVisible();
    await check(page.getByText('1,200 次播放')).toBeVisible();
    await page.setViewportSize({ width: 1280, height: 800 });
    await check(page.getByText('这一页还在制作。', { exact: true })).toBeVisible();
    const goal = page.getByLabel('四周播放目标');
    await goal.fill('8000');
    await page.evaluate(() => (window as unknown as {readStatus: (s:object)=>void}).readStatus({isError:true}));
    await check(page.getByText(/更新失败，已保留输入/)).toBeVisible();
    const savingOnReadError = await page.getByText('正在保存，请稍候…').isVisible();
    now = '2026-12-26T09:01:00Z';
    await click('重新读取进度');
    await check(page.getByText('重新读取进度')).toHaveCount(0);
    expect({ savingOnReadError, total: await goal.inputValue() }).toEqual({ savingOnReadError: false, total: '8000' });
    await click('确认目标，预览计划');
    await click('采用这个安排');
    await click('先不采用');
    expect(state.facts.slots).toHaveLength(0);
    await click('采用这个安排');
    await click('确认计划和第一条');
    await click('重试原计划');
    await check(page.getByText(/已确认 12 个模拟计划位/)).toBeVisible();
    expect(state.facts.goals).toHaveLength(1);
    expect(state.facts.goals[0]!.weeks.reduce((sum, week) => sum + week, 0)).toBe(8000);
    expect(state.facts.slots).toHaveLength(12);
    expect(errors).toEqual([]);
  } finally { await browser.close(); }
}, 60000);
