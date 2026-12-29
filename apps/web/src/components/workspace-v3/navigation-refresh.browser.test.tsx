/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
import { chromium, expect as ui, type Browser } from '@playwright/test';
import { afterEach, afterAll, beforeAll, expect, it } from 'vitest';
import { buildWorkspacePage, openTab, ORIGIN } from './__tests__/workspace-test-harness';

const fixture = `
  import { QueryClient, useQuery } from '@tanstack/react-query';
  const client = new QueryClient({ defaultOptions: { queries: { staleTime: 30000, retry: false, refetchOnWindowFocus: false } } });
  const businessId = '30000000-0000-4000-a000-000000000000', today = '2026-12-28';

  window.testSummary = { source: 'live', brands: [{ id: businessId, name: '手作', asOf: today,
    platforms: ['instagram', 'tiktok'].map(platform => ({ platform, name: '手作', fans: 1 })), works: [] }] };
  const plan = trpc.growth.summary.useQuery({ businessId }).data;
  const pub = (id, workItemId, platform) => ({ id, workItemId, platform, revision: 1, state: 'published', simulated: false, publishedAt: today + 'T01:00:00Z' });
  const s = window.state = { title: '旧作品名', version: 'v1', drafts: ['d'], level: 'gold', stage: true, reportVersion: 'v1' };
  const cfg = JSON.parse(sessionStorage.getItem('cfg') ?? '{}');
  Object.assign(s, cfg);
  const server = {
    'growth.summary': () => ({ ...plan, today, asOf: new Date(), ...(s.stage ? { stage: { id: 'stage', startsOn: today, endsOn: '2027-01-24', number: 1, revision: 1, planRevision: 1, timeZone: 'Asia/Shanghai' },
      goals: [{ id: 'instagram', platform: 'instagram', version: 1, weeks: [100,200,300,400], positioningVersionId: 'v1' }],
      slots: [{ id: 's', title: '原计划', workItemId: 'w', platforms: ['instagram'], state: 'taken', plannedOn: today, revision: 1 },
        { id: 't', title: '另一条', workItemId: 'x', platforms: ['tiktok'], state: 'taken', plannedOn: today, revision: 1 },
        { id: 'o', title: '待写选题', workItemId: null, platforms: ['instagram'], state: 'open', plannedOn: today, revision: 1 }] } : {}),
      ...(s.review ? { reviewAvailable: true, publications: [pub('p1','w','instagram'), pub('p2','x','tiktok')] } : {}),
      ...(s.canvas ? { independentWorks: [] } : {}) }),
    'growth.reviewResults': ({ publicationIds }) => publicationIds.map(id => ({ id, revision: 1, platform: id === 'p1' ? 'instagram' : 'tiktok', metrics: {}, manual: false,
      day7: null, samples: 0, place: null, attempt: null, reach: 777, interactions: 1, rate: null, includesSaves: false, shares: 0, comments: 0, suggestion: 'opening' })),
    'growth.previewLegacyWork': () => ({ mapped: true }),
    'growth.canvas': () => new Promise(() => {}),
    'user.getUserProfile': () => ({ id: 'u', nickname: '用户' }),
    'user.getEntitlements': () => ({ level: s.level }),
    'firstLoop.access': () => ({ actor: 'u', localSimulation: false }),
    'opc.businesses': () => [{ businessId, name: '手作', currentSourceVersionId: s.version, drafts: s.drafts.map(draftId => ({ draftId, sessionId: 's', roundId: 'r' })) }],
    'opc.catalog': () => [{ id: 'r1' }],
    'opc.library': () => ({ businesses: [{ businessId, accounts: [{ items: [{ workItemId: 'w', title: s.title, content: [], sourceAvailable: true }] }] }] }),
    'opc.read': ({ draftId }) => { if (draftId === 'missing') throw { data: { code: 'NOT_FOUND', httpStatus: 404 } };
      return { draftId, snapshot: { state: 'published' }, report: { id: s.reportVersion, available: true,
        report: { generatedReport: { data: { data: { positioning: { statement: '已核对的定位' } } } } } } }; },
  };
  if (s.sim) {
    const rows = [
      [['goal','目标'],['topic','赛道与内容'],['audience','人群']],
      [['platform','平台'],['reference','对标']],
      [['limits','投入与限制'],['resources','已有条件']]
    ];
    const information = {}, steps = {};
    const workflow = { id: 'sim-blank-seven', kind: 'document', reportGeneration: false, steps: rows.map((row, i) => {
      const id = 'step-' + i;
      information[id] = { schema: row.map(([id,title]) => ({ id, title, required: true })),
        values: Object.fromEntries(row.map(([key]) => [key, {value: key === 'platform' ? 'YouTube' : '手作', status: 'confirmed'}])) };
      steps[id] = { version: 1, valid: true, body: '手作' };
      return { id, title: '资料' + i };
    }) };
    server['opc.read'] = ({ draftId }) => ({ draftId, information, sessionId: 's', roundId: 'r',
      snapshot: { state: s.version ? 'published' : 'draft', steps, workflow }, report: s.version ? {available:true,id:s.version} : null });
    server['firstLoop.access'] = () => ({ actor: 'u', localSimulation: true });
    server['opc.library'] = () => ({ businesses: [{ businessId, sourceVersionId: s.version, accounts: [] }] });
    trpc.opc.confirmStep = trpc.opc.information = trpc.opc.attachDraftAccount = { useMutation: () => ({}) };
    trpc.workbench = { execute: { useMutation: () => ({}) } };
  }
  if (s.account) {
    server['opc.library'] = () => ({ businesses: [{ businessId, sourceVersionId: s.version,
      accounts: [{ account: '练习', platform: 'youtube', items: [] }] }] });
  }
  if (s.report) {
    server['opc.read'] = ({ draftId }) => ({ draftId, sessionId: 's', roundId: 'r', information: {},
      snapshot: { state: 'draft', steps: {}, workflow: { id: 'real', kind: 'document', steps: [] } }, report: null });
    server['runtime.reportDocument'] = () => ({ executionId: 'e', revision: 1, body: '## 我的定位\\n原来的报告正文',
      bodyHash: 'h', manuallyEdited: false, completeness: 'complete', candidate: true, finalized: false,
      versionId: null, version: null, next: null, strategy: null });
    trpc.runtime = { reportSave: { useMutation: () => ({}) }, reportFinalize: { useMutation: () => ({}) } };
    trpc.opc.accountUiChange = { useMutation: () => ({}) };
  }
  client.mount();
  if (s.two) {
    const other = '40000000-0000-4000-a000-000000000000';
    window.testSummary.brands.push({ ...window.testSummary.brands[0], id: other, name: '陶艺', platforms: [{ platform: 'instagram', name: '陶艺', fans: 1 }] });
    const one = { ...server };
    server['growth.summary'] = i => { const r = one['growth.summary'](); return i.businessId === other ? { ...r, businessId: other,
      slots: [{ ...r.slots[0], workItemId: 'w2', title: '陶艺计划' }], publications: [] } : r; };
    server['opc.businesses'] = () => [...one['opc.businesses'](), { businessId: other, name: '陶艺', currentSourceVersionId: 'v9', drafts: [{ draftId: 'e' }] }];
    server['opc.library'] = () => ({ businesses: [...one['opc.library']().businesses, { businessId: other, accounts: [{ items: [{ workItemId: 'w2', title: '陶艺作品', content: [], sourceAvailable: true }] }] }] });
    server['opc.read'] = i => { const r = one['opc.read'](i); if (i.draftId === 'e') { r.report.id = 'v9'; r.report.report.generatedReport.data.data.positioning.statement = '陶艺的定位'; } return r; };
  }
  if (s.second) { const read = server['opc.read']; server['opc.read'] = i => i.draftId !== 'd0' ? read(i) : s.version === 'v2'
    ? { ...read(i), report: { ...read(i).report, id: 'v2' } } : { ...read(i), snapshot: { state: 'draft' }, report: null }; }
  if (s.cached) client.setQueryData(['opc.library', { search: '', from: null, to: null }], server['opc.library'](), { updatedAt: Date.now() - 9000 });
  window.log = []; window.hold = {}; window.fail = {}; window.waiting = {};
  window.count = name => window.log.filter(x => x === name).length;
  window.go = name => { window.hold[name] = false; (window.waiting[name] ?? []).splice(0).forEach(fn => fn()); };
  for (const [name, answer] of Object.entries(server)) {
    const [domain, key] = name.split('.');
    trpc[domain] ??= {};
    trpc[domain][key] = { useQuery: (input, opts) => useQuery({ ...opts, queryKey: [name, input ?? null], queryFn: async () => {
      window.log.push(name);
      if (window.hold[name]) await new Promise(r => (window.waiting[name] ??= []).push(r));
      if (window.fail[name]) throw { data: { httpStatus: window.fail[name] === true ? 503 : window.fail[name] } };
      return answer(input);
    } }, client) };
  }
  window.invalidate = name => client.invalidateQueries({ queryKey: [name] });
  const mutation = { useMutation: () => ({ mutateAsync: async () => ({}) }) };
  for (const key of ['startWork','changeCanvas','changeWorkBasis','resolveAttempt','requestCancellation','createCanvas','confirmLegacyWork','decideReview','settleTry','acceptGoals','saveSlots','startPlan']) trpc.growth[key] = mutation;
  const any = new Proxy(() => any, { get: (_, k) => k === 'then' ? undefined : any, apply: () => any });
  trpc.useUtils = () => any;
`;
let browser: Browser, html: string;
beforeAll(async () => { [html, browser] = await Promise.all([buildWorkspacePage(fixture), chromium.launch()]); }, 60000);
afterEach(async () => { for (const context of browser.contexts()) await context.close(); });
afterAll(() => browser?.close());

async function start(cfg: object, search = '') {
  const tab = await openTab(browser, html);
  await tab.page.addInitScript(v => sessionStorage.setItem('cfg', JSON.stringify(v)), cfg);
  await tab.page.route('**/api/turn/report**', r => r.fulfill({ json: { report: {
    turnId: 1, requestId: 'e', state: 'closed', closeKind: 'completed', delivered: true,
    chargedCredits: 0, settlement: 'done', fixedCredits: null, body: '## 我的定位',
  } } }));
  await tab.page.clock.install({ time: new Date('2026-12-28T03:00:00Z') });
  await tab.page.goto(ORIGIN + '/app/workspace' + search);
  const nav = tab.page.getByRole('navigation', { name: '账号页面' });
  await ui(nav).toBeVisible({ timeout: 20000 });
  const main = tab.page.getByRole('main');
  const click = (name: string) => nav.getByText(name, { exact: true }).click({ timeout: 5000 });
  const count = (name: string) => tab.page.evaluate(`window.count('${name}')`) as Promise<number>;
  const settle = async () => { for (let i = 0; i < 4; i++) { await tab.page.clock.runFor(50); await tab.page.waitForTimeout(60); } };
  await settle();
  return { ...tab, nav, main, click, count, settle };
}
const T = 60000;
it('switching account never shows the account before it, not even from a late answer', async () => {
  const t = await start({ two: true, review: true });
  await t.click('作品'); await ui(t.main).toContainText('旧作品名'); await ui(t.main).toContainText('已核对的定位');
  await t.page.evaluate("for (const k of ['opc.read','opc.library','opc.businesses','growth.summary','growth.reviewResults']) { window.hold[k] = true; void window.invalidate(k); } 1");
  await t.settle();
  await t.page.getByRole('button', { name: '切换账号' }).first().click({ timeout: 5000 });
  await t.page.getByRole('dialog', { name: '切换账号' }).getByRole('button', { name: /陶艺/ }).click({ timeout: 5000 });
  const whole: string[] = [];
  await t.settle(); whole.push(await t.page.locator('main').innerText());
  for (const k of ['growth.summary','opc.library','opc.businesses','opc.read','growth.reviewResults']) {
    await t.page.evaluate("window.go('" + k + "'); 1"); await t.settle(); whole.push(await t.page.locator('main').innerText()); }
  for (const text of whole) { expect(text).not.toContain('旧作品名'); expect(text).not.toContain('已核对的定位'); }
  await ui(t.main).toContainText('陶艺作品'); await ui(t.main).toContainText('陶艺的定位');
}, 40000);
it('a refused library read hides the names at once', async () => {
  const t = await start({});
  await t.click('作品'); await ui(t.main).toContainText('旧作品名');
  await t.page.evaluate("window.fail['opc.library'] = 403; window.invalidate('opc.library')"); await t.settle();
  await ui(t.main).not.toContainText('旧作品名', { timeout: 2000 });
}, T);
it('closing one review keeps the numbers already read', async () => {
  const t = await start({ review: true });
  expect(await t.count('growth.reviewResults')).toBe(1);
  await t.nav.getByText('复盘').first().click({ timeout: 5000 }); await t.settle(); await ui(t.main).toContainText('777');
  await t.main.getByRole('button', { name: '查看单条复盘' }).first().click(); await t.settle();
  await t.page.evaluate("window.hold['growth.reviewResults'] = true");
  await t.page.getByRole('button', { name: '关闭单条复盘' }).click(); await t.settle();
  await ui(t.main).toContainText('777', { timeout: 2000 });
}, T);
it('a second draft finished elsewhere is found, not reported as withdrawn', async () => {
  const t = await start({ second: true, drafts: ['d0', 'd'] });
  await t.page.evaluate("window.state.version = 'v2'; window.invalidate('opc.businesses')"); await t.settle();
  await t.main.getByRole('button', { name: /定位/ }).first().click(); await t.settle();
  const text = await t.main.innerText();
  expect(text).not.toContain('已不可用');
  expect(await t.count('opc.read')).toBeGreaterThan(1);
}, T);
it('reopening the editor directly, then the list shows the title saved there', async () => {
  const t = await start({ canvas: true, cached: true }, '?business=30000000-0000-4000-a000-000000000000&tab=works&platform=all&slot=s');
  await ui(t.main).toContainText('正在读取画布');
  await t.page.evaluate("window.state.title = '新作品名'");
  await t.click('选题'); await t.settle(); await t.click('作品'); await t.settle();
  await ui(t.main).toContainText('新作品名', { timeout: 2000 });
}, T);
it('a failed background read of the plan on a switch, then typing', async () => {
  const t = await start({});
  await t.click('选题');
  await t.main.getByText('定了没做').first().click();
  await t.main.getByRole('button', { name: '待写选题' }).click();
  await t.page.getByRole('textbox', { name: '定下选题' }).fill('x');
  await t.page.evaluate("window.fail['growth.summary'] = true; window.dispatchEvent(new Event('visibilitychange'))");
  await t.settle();
  expect(await t.page.getByRole('textbox', { name: '定下选题' }).count()).toBe(1);
}, T);

it('one failed minute check of the membership keeps the text being typed', async () => {
  const t = await start({});
  await t.click('选题');
  await t.main.getByText('定了没做').first().click();
  await t.main.getByRole('button', { name: '待写选题' }).click();
  const box = t.page.getByRole('textbox', { name: '定下选题' });
  await box.fill('我刚写了很久的选题');
  await t.page.evaluate("window.fail['user.getEntitlements'] = true");
  await t.page.clock.runFor(61000); await t.settle();
  expect(await t.count('user.getEntitlements')).toBeGreaterThan(1);
  await ui(box).toHaveValue('我刚写了很久的选题');
  await t.page.evaluate("window.fail['user.getEntitlements'] = false");
  await t.page.clock.runFor(61000); await t.settle();
  expect(await box.inputValue({ timeout: 2000 }).catch(() => '')).toBe('我刚写了很久的选题');
}, T);

for (const focus of [false, true]) it('the works list shows a title saved in the canvas, focus while editing=' + focus, async () => {
  const t = await start({ canvas: true });
  await t.click('作品');
  await t.main.getByRole('button', { name: /旧作品名/ }).click();
  await ui(t.main).toContainText('正在读取画布');
  if (focus) { await t.page.evaluate("document.dispatchEvent(new Event('visibilitychange', { bubbles: true })); window.dispatchEvent(new Event('visibilitychange'))"); await t.settle(); }
  const before = await t.count('opc.library');
  await t.page.evaluate("window.state.title = '新作品名'");
  await t.page.evaluate('history.back()'); await t.settle();
  expect(await t.count('opc.library')).toBeGreaterThan(before);
  await ui(t.main).toContainText('新作品名', { timeout: 2000 });
}, T);

it('a second switch while a missing draft is rechecked keeps the verified page', async () => {
  const t = await start({ drafts: ['missing', 'd'] });
  await t.click('选题'); await ui(t.main).toContainText('已核对的定位');
  await t.page.clock.runFor(31000);
  await t.page.evaluate("window.hold['opc.read'] = true");
  await t.click('作品'); await t.settle();
  await t.click('选题'); await t.settle();
  await ui(t.main).toContainText('已核对的定位', { timeout: 2000 });
}, T);

it('a version published elsewhere is read, not reported as withdrawn', async () => {
  const t = await start({});
  await t.page.evaluate("window.state.version = 'v2'; window.state.reportVersion = 'v2'; window.invalidate('opc.businesses')");
  await t.settle();
  await t.main.getByRole('button', { name: /定位/ }).first().click(); await t.settle();
  const text = await t.main.innerText();
  expect(text).not.toContain('已不可用');
  expect(await t.count('opc.read')).toBeGreaterThan(1);
}, T);

it('goals page of an account without a plan does not wait again', async () => {
  const t = await start({ stage: false, version: null, drafts: [] });
  await ui(t.main).toContainText('建立定位草稿');
  await t.click('选题'); await t.settle();
  await t.page.evaluate("window.hold['opc.catalog'] = true");
  await t.click('目标'); await t.settle();
  await ui(t.main).toContainText('建立定位草稿', { timeout: 2000 });
}, T);

it('numbers already read stay on the review page after switching platform and back', async () => {
  const t = await start({ review: true });
  expect(await t.count('growth.reviewResults')).toBe(1);
  await t.nav.getByText('复盘').first().click({ timeout: 5000 }); await t.settle(); await ui(t.main).toContainText('777');
  const pick = (n: string) => t.page.getByRole('group', { name: '看哪个平台' }).getByText(n).click({ timeout: 5000 });
  await pick('Instagram'); await t.settle(); await ui(t.main).toContainText('777');
  await t.page.evaluate("window.hold['growth.reviewResults'] = true");
  await t.page.getByRole('group', { name: '看哪个平台' }).getByRole('button').first().click({ timeout: 5000 }); await t.settle();
  await ui(t.main).toContainText('777', { timeout: 2000 });
  expect(await t.count('growth.reviewResults')).toBe(2);
}, T);

it('a failed background read of the plan on a switch keeps the page', async () => {
  const t = await start({});
  await t.page.clock.runFor(31000);
  await t.page.evaluate("window.fail['growth.summary'] = true");
  await t.click('作品'); await t.settle();
  await ui(t.main).toContainText('旧作品名', { timeout: 2000 });
}, T);

it('a refused membership cannot be restored by a subsequent temporary failure', async () => {
  const t = await start({});
  await t.click('作品');
  await ui(t.main).toContainText('已核对的定位');
  for (const status of [403, 503]) {
    await t.page.evaluate("window.fail['user.getEntitlements'] = " + status + "; window.invalidate('user.getEntitlements')");
    await t.settle();
    await ui(t.main).toContainText(status === 403 ? '当前账号没有访问权限' : '暂时无法核对会员资格');
    await ui(t.main).not.toContainText('已核对的定位');
  }
}, T);

it('failed background reads of the directory and its report keep the current topic', async () => {
  const t = await start({});
  await t.click('选题');
  await t.main.getByText('定了没做').first().click();
  await t.main.getByRole('button', { name: '待写选题' }).click();
  const box = t.page.getByRole('textbox', { name: '定下选题' });
  await box.fill('待保存');
  for (const name of ['opc.businesses', 'opc.read']) {
    await t.page.evaluate("window.fail['" + name + "'] = 503; window.invalidate('" + name + "')");
    await t.settle();
    await ui(box).toHaveValue('待保存');
  }
}, T);

for (const version of [null, 'v1']) it('switching back to a simulated positioning before setting goals, version=' + version, async () => {
  const t = await start({ stage: false, version, sim: true });
  const seen = version ? t.main.getByText('新建 YouTube 账号') : t.page.getByLabel('人群', { exact: true });
  await ui(seen).toBeVisible();
  await t.click('选题'); await t.settle();
  const before = await t.page.evaluate('window.log.length');
  await t.page.evaluate("for (const k of ['opc.read','firstLoop.access','opc.library']) window.hold[k] = true; 1");
  await t.click('目标'); await t.settle();
  await ui(seen).toBeVisible();
  expect(await t.page.evaluate('window.log.length')).toBe(before);
}, T);

for (const report of [true, false]) it('keeps the open ' + (report ? 'report editor' : 'first month form') + ' on a failed minute check', async () => {
  const t = await start(report ? { stage: false, version: null, report } : { stage: false, version: 'v1', sim: true, account: true });
  if (report) await t.main.getByText('目录与完整报告').click();
  await t.main.getByRole('button', { name: report ? '修改报告' : '查看首月目标和计划' }).click();
  const box = report ? t.page.getByRole('textbox', { name: '报告正文' }) : t.main.locator('input,textarea').first();
  const value = report ? '我改了半小时的报告正文' : '4320';
  await box.fill(value, { timeout: 3000 });
  for (const status of [503, 0]) {
    const before = await t.count('user.getEntitlements');
    await t.page.evaluate("window.fail['user.getEntitlements'] = " + status);
    await t.page.clock.runFor(61000); await t.settle();
    expect(await t.count('user.getEntitlements')).toBeGreaterThan(before);
    await ui(box).toHaveValue(value, { timeout: 1500 });
  }
  if (!report) {
    for (const key of ['opc.library', 'opc.businesses', 'growth.summary']) {
      await t.page.evaluate("window.fail['" + key + "'] = 503; window.invalidate('" + key + "')");
      await t.settle();
      await ui(box).toHaveValue(value, { timeout: 1500 });
    }
  }
  await t.page.evaluate("window.state.level = 'free'; window.invalidate('user.getEntitlements')");
  await t.settle();
  await ui(box).toHaveCount(0);
}, T);

it('rate limiting membership and plan reads does not discard the current topic', async () => {
  const t = await start({});
  await t.click('选题');
  await t.main.getByText('定了没做').first().click();
  await t.main.getByRole('button', { name: '待写选题' }).click();
  const box = t.page.getByRole('textbox', { name: '定下选题' });
  await box.fill('正在写');
  for (const name of ['growth.summary', 'user.getEntitlements']) {
    await t.page.evaluate("window.fail['" + name + "'] = 429; window.invalidate('" + name + "')");
    await t.settle();
    await ui(box).toHaveValue('正在写', { timeout: 1500 });
  }
}, T);

it('refreshes the library on a new simulated positioning version', async () => {
  const t = await start({ stage: false, version: 'v1', sim: true });
  const create = t.main.getByText('新建 YouTube 账号');
  await ui(create).toBeVisible();
  const before = await t.count('opc.library');
  await t.page.evaluate("window.state.version = 'v2'; window.invalidate('opc.businesses')");
  await t.settle();
  expect(await t.count('opc.library')).toBe(before + 1);
  await ui(create).toBeVisible({ timeout: 2000 });
}, T);
