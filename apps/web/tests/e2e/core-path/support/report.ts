/*
 * Copyright (c) 2026 Grayscale Luminary LLC.
 * All rights reserved.
 * This code is proprietary and confidential.
 */

import { expect, type Locator, type Page } from '@playwright/test';

import { readCredits } from './ui';

export const REPORT_PRICE = 500;
export const reportDialog = (page: Page): Locator => page.getByRole('dialog', { name: '完整运营策略报告' });

/**
 * Opens the report dialog (if it is not open) and starts generation through the 500-credit confirm. The footer entry reads
 * "生成完整报告（N 积分）" the first time and "完整运营策略报告" (or "…（生成中）") once a report exists; inside the dialog the
 * start button is "生成完整报告" the first time and "重新生成（N 积分）" afterwards.
 */
export async function startReport(page: Page, acceptCredits = REPORT_PRICE) {
  const dialog = reportDialog(page);
  if (!(await dialog.isVisible())) {
    await page.getByRole('button', { name: /^(生成完整报告（[\d,]+ 积分）|完整运营策略报告(（生成中）)?)$/ }).first().click();
    await expect(dialog).toBeVisible();
  }
  // A report that was stopped a moment ago can still show "报告还在后台写…" for a few minutes (observed on staging); wait it out.
  await expect(dialog.getByText('报告还在后台写')).toHaveCount(0, { timeout: 300_000 });
  await dialog.getByRole('button', { name: /^(生成完整报告|重新生成)(（[\d,]+ 积分）)?$/ }).first().click();
  const confirm = dialog.getByRole('group', { name: '确认扣费' });
  await expect(confirm).toContainText(`确认后将扣除 ${acceptCredits} 积分`);
  const [request] = await Promise.all([
    page.waitForRequest(r => r.method() === 'POST' && new URL(r.url()).pathname === '/api/turn' && r.postDataJSON()?.kind === 'report'),
    confirm.getByRole('button', { name: `确认并扣 ${acceptCredits} 积分` }).click(),
  ]);
  await expect(dialog.getByRole('progressbar', { name: '报告进度' })).toBeVisible({ timeout: 90_000 });
  await expect(dialog.getByRole('button', { name: /停止/ })).toHaveCount(0);
  const { sessionId, roundId, requestId } = request.postDataJSON();
  expect(requestId).toBeTruthy();
  return { sessionId, roundId, requestId } as { sessionId: string; roundId: string; requestId: string };
}

/** The UI no longer offers cancellation. Test legacy clients through the same authenticated API, targeting only this start. */
export async function stopReport(page: Page, start: Awaited<ReturnType<typeof startReport>>, mode: 'free' | 'ask' | 'confirm') {
  const { sessionId, roundId, requestId } = start;
  let id = 0;
  await expect.poll(async () => {
    const report = await page.evaluate(async query => {
      const response = await fetch('/api/turn/report?' + query, { cache: 'no-store' });
      if (!response.ok) throw new Error('report read failed');
      return (await response.json()).report;
    }, new URLSearchParams({ sessionId, roundId }).toString());
    if (report?.requestId === requestId && report.state !== 'closed') id = report.turnId;
    return id;
  }, { timeout: 30000 }).toBeGreaterThan(0);
  const answer = await page.evaluate(async input => {
    const response = await fetch('/api/turn/stop', { method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify(input) });
    if (!response.ok) throw new Error('report stop failed');
    return response.json();
  }, { turnId: id, stopAt: 0, confirmed: mode === 'confirm' });
  expect(answer.turnId).toBe(id);
  expect(answer.chargeable).toBe(mode !== 'free');
  if (mode === 'ask') {
    expect(answer.state).toBe('confirmation_required');
    expect(answer.fixedCredits).toBe(REPORT_PRICE);
    await expect(reportDialog(page).getByRole('progressbar')).toBeVisible();
  } else {
    expect(['stopping', 'closed']).toContain(answer.state);
  }
}

/**
 * The page has seen the stop: the progress is gone and the dialog says the report ended. A stop at once (stopAt 0) keeps no text,
 * so the closed report reads "这次没有生成报告。"; one with text keeps it under "已停止…". The money is checked by the caller.
 */
export async function expectReportStopped(page: Page, timeoutMs = 120_000) {
  const dialog = reportDialog(page);
  await expect(dialog.getByRole('progressbar', { name: '报告进度' })).toHaveCount(0, { timeout: timeoutMs });
  await expect(dialog.getByText(/已停止|这次没有生成报告/).first()).toBeVisible({ timeout: timeoutMs });
}

export async function expandReport(page: Page) {
  const dialog = reportDialog(page);
  const expand = dialog.getByRole('button', { name: /展开完整报告/ });
  const outline = dialog.getByRole('navigation', { name: '报告目录' });
  const start = dialog.getByRole('button', { name: /^(生成完整报告|重新生成)/ });
  await expect(expand.or(outline).or(start).first()).toBeVisible({ timeout: 60000 });
  if (await expand.isVisible()) await expand.click();
}

/** Waits until the balance is back to `expected` (the full refund of a stopped report), polling the real balance. */
export async function expectBalanceBack(page: Page, expected: number, timeoutMs = 60_000) {
  await expect.poll(() => readCredits(page), { timeout: timeoutMs, intervals: [2000, 3000, 5000] }).toBe(expected);
}

export async function waitForReportDone(page: Page, timeoutMs = 600_000) {
  await expect(reportDialog(page).getByRole('button', { name: '定稿', exact: true })).toBeVisible({ timeout: timeoutMs });
}

export async function expectThirteenChapters(page: Page) {
  await expandReport(page);
  const outline = reportDialog(page).getByRole('navigation', { name: '报告目录' });
  await expect(outline).toBeVisible();
  // The outline is "一句话结论" followed by the 13 numbered chapters (一 … 十三), so 14 entries (observed on staging 2026-10-28).
  const numbers = ['一', '二', '三', '四', '五', '六', '七', '八', '九', '十', '十一', '十二', '十三'];
  await expect(outline.getByRole('listitem')).toHaveCount(numbers.length + 1);
  const titles = await outline.getByRole('listitem').allInnerTexts();
  expect(titles[0]).toContain('一句话结论');
  numbers.forEach((number, index) => expect(titles[index + 1]!.trim().startsWith(`${number}、`), `chapter ${number}`).toBe(true));
}

export async function finalizeReport(page: Page) {
  const dialog = reportDialog(page);
  await dialog.getByRole('button', { name: '定稿', exact: true }).click();
  const confirm = page.getByRole('dialog', { name: '定稿这份报告？' });
  await expect(confirm).toBeVisible();
  const choose = confirm.getByRole('group', { name: '存到哪个账号' }).getByRole('button').first();
  if (await choose.count()) await choose.click();
  if (await confirm.getByLabel('账号名').count()) await confirm.getByLabel('账号名').fill('test-' + Date.now());
  await confirm.getByRole('button', { name: '确定定稿' }).click();
  await expect(dialog.getByText('报告已存进资料库')).toBeVisible({ timeout: 90_000 });
  await dialog.getByText('查看报告').click();
  await expect(dialog.getByText(/报告已定稿，成为正式定位/).first()).toBeVisible({ timeout: 90_000 });
  await expect(page.getByRole('heading', { name: /现在生成第一周选题吗/ })).toHaveCount(0);
  await expect(page.getByRole('button', { name: '定稿', exact: true })).toHaveCount(0);
}
