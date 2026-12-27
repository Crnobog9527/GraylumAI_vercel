/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
import { chromium, expect as ui, type Browser } from '@playwright/test';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { buildWorkspacePage, openTab, ORIGIN } from '../__tests__/workspace-test-harness';

const client = `
  import { useState } from 'react';
  import { SAMPLE_REPORT_BODY } from '@/components/chat-display/fixtures/report';
  import { SAMPLE_REPORT_DATA } from '@repo/api/src/shared/reportDataSample';
  const params = new URLSearchParams(location.search);
  const businessId = 'fb5c6059-1d9d-4386-a513-9a29b7ab79e8', actor = 'u1';
  const brand = { id: businessId, name: '山间陶房', asOf: '2026-12-27', works: [], platforms: [
    { platform: 'instagram', name: '山间陶房', handle: null, fans: 300, weekNewFans: null, readOn: null },
  ] };
  window.testSummary = { source: 'live', brands: [brand] };
  const rows = [2, 1].map(v => ({ draftId: 'ceramics', roundId: 'round' + v, version: v, createdAt: '2026-12-2' + v + 'T01:00:00Z' }));
  rows[0].current = true;
  if (params.has('multi') && !params.has('partial')) rows.splice(1, 0, {
    draftId: 'platform', roundId: 'tik', platform: 'tiktok', current: true, version: 1, createdAt: '2026-12-24T01:00:00Z',
  });
  trpc.user.getEntitlements.useQuery = () => answer({ level: params.has('free') ? 'free' : 'gold', allowFusionReview: true });
  trpc.firstLoop.access.useQuery = () => answer({ localSimulation: true, actor });
  trpc.opc.businesses.useQuery = () => answer([{ businessId, currentSourceVersionId: 'new', drafts: [{ draftId: 'ceramics' }] }]);
  trpc.opc.read = { useQuery: ({ draftId }) => answer({ draftId, snapshot: { state: 'published' }, report: { id: 'new', available: true,
    report: { generatedReport: { body: '## 账号定位\\n在家做陶艺', data: { data: { platforms: [{ role: 'main', platform: 'Instagram' }],
      topics: [{ title: '一只杯子怎么做', forWhom: '陶艺爱好者', tests: '开头吸引力' }], content: { pillars: ['手作'] } } } } } } }) };
  const opinions = [
    { section: '目标读者', original: '给第一次接触陶艺的人讲解手捏杯。', note: '把受众说具体，方便判断选题是否适合他们。',
      revised: '先写下一个目标读者最常问的问题，再用一个真实场景回答。\\n\\n给第一次接触陶艺的人讲解手捏杯。' },
    { section: '更新计划', original: '每周分享一次上釉过程。', note: '加一个可复盘的动作，便于决定下一条怎么改。',
      revised: '发布后记下评论里反复出现的问题，下一条只挑一个展开。\\n\\n每周分享一次上釉过程。' },
  ];
  const strategy = params.has('charts') ? { data: SAMPLE_REPORT_DATA, textEdited: ['funnel'], dropped: [] } : undefined;
  const chapters = SAMPLE_REPORT_BODY.split(/^## /m).slice(1);
  if (strategy) opinions.forEach((row,i) => {
    row.section = chapters[i].split('\\n')[0];
    row.original = chapters[i].slice(row.section.length).replace('你已有烘焙手艺和老客户','**能用的优势**：已有烘焙手艺和老客户');
    row.revised = row.revised.split('\\n')[0] + '\\n' + row.original;
  });
  const report = (choices = []) => opinions.map((o,i) => '## ' + o.section + '\\n' +
    (choices[i]?.use === 'revised' ? o.revised : o.original)).join('\\n\\n') + (strategy ? '\\n\\n## ' + chapters.slice(2).join('## ') : '');
  trpc.firstLoop.fusionReview = {
    history: { useQuery: () => answer({ actor, rows }) },
    report: { useQuery: ({ draftId, roundId, reviewId }) => {
      if (params.has('denied') && roundId === 'round1') return { isError: true, refetch() {} };
      if (reviewId && !['receipt-' + roundId, 'request-' + roundId].includes(reviewId)) throw Error('wrong task');
      const current = roundId !== 'round1';
      return answer({ actor, draftId, roundId, current, platform: roundId === 'tik' ? 'tiktok' : null, strategy, versionId: current ? 'new' : 'old',
        body: current && !strategy ? '## 账号定位\\n在家做陶艺\\n\\n' + report() : report(), quote: { credits: 1730, maxRounds: 2, requestId: 'request-' + roundId },
        result: !reviewId ? null : params.has('failed') ? { state: 'failed' } : { state: 'completed', reviewId: 'receipt-' + roundId, opinions } });
    } },
    simulate: { useMutation: () => {
      const [isPending, wait] = useState(false);
      return { isPending, mutateAsync: async input => {
      wait(true);
      sessionStorage.count = String(Number(sessionStorage.count || 0) + 1);
      if (input.acceptedCredits !== 1730) throw Error('wrong quote');
      if (params.has('slow')) await new Promise(resolve => setTimeout(resolve, 10000));
      wait(false);
      return { reviewId: 'receipt-' + input.roundId };
    } }; } },
    preview: { useMutation: () => {
      const [data, set] = useState(null);
      return { data, isError: params.has('previewError') && data === false, reset: () => set(null),
        mutate: ({ choices }) => set(params.has('previewError') ? false : { body: report(choices), strategy,
        adopted: choices.filter(c => c.use === 'revised').map(c => c.section) }) };
    } },
  };
`;

let browser: Browser;
let html: string;
beforeAll(async () => {
  html = await buildWorkspacePage(client);
  browser = await chromium.launch();
}, 60000);
afterAll(async () => { await browser?.close(); });

const url = ORIGIN + '/app/workspace?tab=goals';
it.each([1280, 1440])('reads history and resumes one confirmed task with independent choices at %i', async width => {
  const { page, close, errors } = await openTab(browser, html, { width });
  try {
    await page.goto(url);
    const click = (name: string) => page.getByRole('button', { name, exact: true }).click({ timeout: 4000 });
    await click('报告与评审');
    const dialog = page.getByRole('dialog');
    await ui(dialog).toContainText('当前定稿');
    await ui(dialog.getByRole('textbox')).toHaveCount(0);
    await dialog.getByText('第 1 版').click();
    await ui(dialog).toContainText('历史报告');
    await click('请评审团审阅');
    await ui(dialog).toContainText('1,730 积分');
    await click('先不用');
    expect(await page.evaluate(() => sessionStorage.count)).toBeUndefined();
    await click('请评审团审阅');
    await click('确认模拟评审');
    await ui(dialog).toContainText('已选 0 / 2');
    const compose = dialog.getByRole('button', { name: '合成修订预览' });
    await dialog.getByRole('button', { name: '采用修订版' }).first().click();
    await ui(compose).toBeDisabled();
    await click('稍后再看');
    await page.reload();
    await click('报告与评审');
    await dialog.getByText('查看模拟评审').click();
    await ui(dialog).toContainText('已选 1 / 2');
    await dialog.getByRole('button', { name: '保留原文' }).last().click();
    await compose.click();
    await ui(dialog).toContainText('采用 1 章');
    await ui(dialog).toContainText('最常问的问题');
    await ui(dialog).not.toContainText('评论里');
    await ui(dialog).toContainText('每周分享一次');
    await click('返回取舍');
    await ui(dialog).toContainText('已选 2 / 2');
    await dialog.getByText('第 2 版').click();
    await ui(dialog).toContainText('当前定稿');
    await ui(dialog).not.toContainText('已选 2 / 2');
    expect(await page.evaluate(() => sessionStorage.count)).toBe('1');
    expect(await page.evaluate(() => JSON.stringify(localStorage))).not.toContain('上釉');
    expect(errors).toEqual([]);
  } finally { await close(); }
}, 30000);

it('keeps failed, revoked and free views closed to adoption', async () => {
  const { page, close } = await openTab(browser, html);
  try {
    await page.goto(url + '&failed');
    await page.getByText('报告与评审', { exact: true }).click({ timeout: 4000 });
    const dialog = page.getByRole('dialog');
    await dialog.getByText('第 1 版').click();
    await dialog.getByText('请评审团审阅').click();
    await dialog.getByText('确认模拟评审').click();
    await ui(dialog).toContainText('模拟评审失败');
    await ui(dialog.getByText('合成修订预览')).toHaveCount(0);
    await page.goto(url + '&denied');
    await page.getByText('报告与评审', { exact: true }).click();
    await dialog.getByText('第 1 版').click();
    await ui(dialog).toContainText('无法读取原评审');
    await ui(dialog).not.toContainText('上釉');
    await page.goto(url + '&free&roundId=round1');
    await ui(page.getByText('报告与评审', { exact: true })).toHaveCount(0);
    await ui(page.getByText('每周分享一次上釉过程。')).toHaveCount(0);
  } finally { await close(); }
}, 30000);

it('recovers a lost start acknowledgement without a second start and preserves choices on preview error', async () => {
  const { page, close } = await openTab(browser, html);
  try {
    await page.goto(url + '&slow&previewError');
    const open = () => page.getByRole('button', { name: '报告与评审' }).click({ timeout: 4000 });
    await open();
    const dialog = page.getByRole('dialog');
    await dialog.getByText('请评审团审阅').click();
    await dialog.getByText('确认模拟评审').click();
    await ui(dialog.getByText('正在启动…')).toBeDisabled();
    await page.reload();
    await open();
    await ui(dialog).toContainText('已选 0 / 2');
    await dialog.getByRole('button', { name: '采用修订版' }).first().click();
    await dialog.getByRole('button', { name: '保留原文' }).last().click();
    await dialog.getByText('合成修订预览').click();
    await ui(dialog).toContainText('合成失败');
    await ui(dialog).toContainText('已选 2 / 2');
    await ui(dialog).not.toContainText('模拟修订预览');
    expect(await page.evaluate(() => sessionStorage.count)).toBe('1');
  } finally { await close(); }
}, 20000);

it.each([1280, 1440])('keeps charts, formatted comparisons and independent platform labels at %i', async width => {
  const { page, close, errors } = await openTab(browser, html, { width });
  try {
    await page.goto(url + '&multi&charts');
    await page.getByRole('button', { name: '报告与评审' }).click({ timeout: 4000 });
    const dialog = page.getByRole('dialog');
    const list = dialog.getByRole('navigation');
    const active = list.locator('[aria-current=page]');
    await ui(active).toContainText('品牌共用');
    await ui(active).toContainText('当前定稿');
    await list.getByText('TikTok').click();
    await ui(dialog).toContainText('TikTok · 当前定稿');
    await list.getByRole('button', { name: /品牌共用.*第 1 版/ }).click();
    await ui(dialog).toContainText('品牌共用 · 历史报告');
    await ui(dialog).toContainText('30 秒看懂');
    await ui(dialog).toContainText('怎样算过关');
    await dialog.getByText('请评审团审阅').click();
    await dialog.getByText('确认模拟评审').click();
    const comparison = dialog.locator('article').last();
    await ui(comparison).not.toContainText('**');
    await ui(comparison.locator('li strong')).toHaveCount(2);
    await dialog.getByRole('button', { name: '采用修订版' }).first().click();
    await dialog.getByRole('button', { name: '保留原文' }).last().click();
    await dialog.getByText('合成修订预览').click();
    await ui(dialog).toContainText('图表和数据沿用原报告');
    await ui(dialog).toContainText('采用章节 · 一句话结论');
    const preview = dialog.locator('section').first().locator('> div').filter({ hasText: '30 秒看懂' });
    await ui(preview).toContainText('怎样算过关');
    expect(await dialog.evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);
    expect(errors).toEqual([]);
  } finally { await close(); }
}, 30000);
