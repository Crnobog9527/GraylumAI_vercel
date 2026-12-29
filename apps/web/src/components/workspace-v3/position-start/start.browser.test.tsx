/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
import { chromium, expect as ui, type Browser } from '@playwright/test';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { buildWorkspacePage, openTab, ORIGIN } from '../__tests__/workspace-test-harness';

import { confirmationMutation } from '../__tests__/position-confirmation';

const client = `
  import { useSyncExternalStore } from 'react';
  const businessId = 'brand', draftId = 'draft', sessionId = 'session', roundId = 'round';
  const brand = {businessId, name:'手工作坊', drafts: [{draftId,sessionId,roundId}]};
  const readers = new Set();
  let rows = window.testSummary?.brands?.length ? [brand] : [];
  if (location.search === '?multiple') brand.drafts.unshift({draftId:'history',sessionId:'old',roundId:'old'});
  let actor = 'u1';
  const subscribe = fn => { readers.add(fn); return () => readers.delete(fn); };
  const signal = () => readers.forEach(fn => fn());
  let readError = false;
  window.failPositionRead = () => { readError = true; signal(); };
  window.withdrawPosition = () => { rows = []; signal(); };
  window.switchPositionActor = newActor => { actor = newActor; signal(); };
  trpc.user.getUserProfile.useQuery = () => answer({id:useSyncExternalStore(subscribe, () => actor),nickname:'小王'});
  const writes = window.positionWrites = [];
  const answers = data => ({ ...answer(data), refetch: async () => answer(data) });
  const registration = 'manual-workflow';
  trpc.firstLoop.access.useQuery = () => answer(location.search === '?simulation'
    ? { actor: 'u1', localSimulation: true, simulationRegistration: 'sim-blank-seven' } : null);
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
  let draft = { draftId, sessionId, roundId, projectId:'project',moduleId:'module', snapshot: { state:'draft', workflow:{ steps:[{id:'goal',title:'目标'}] },
    steps:{goal:{ valid:false,version:3,reviewVersion:7,evidenceIds:[] }} },
    information:{goal:{schema:[{id:'who',title:'目标受众',required:true},{id:'given',title:'已确认'}],
    values:{given:{value:'保留',status:'confirmed',nature:'fact'}}}} };
  window.stepBounds = bounds => {
    draft = structuredClone(draft);
    Object.assign(draft.snapshot.workflow.steps[0], bounds);
    signal();
  };
  window.requireMore = () => {
    draft = structuredClone(draft);
    draft.information.goal.schema.push({id:'extra',title:'下一项',required:true});
    signal();
  };
  trpc.opc.read = { useQuery: () => ({
    ...answer(useSyncExternalStore(fn => { readers.add(fn); return () => readers.delete(fn); }, () => draft)),
    isError:useSyncExternalStore(subscribe, () => readError),
    refetch:async () => {
      if (window.suggestionOnly) {
        draft = structuredClone(draft);
        draft.information.goal.meta = {given:{suggestion:{
          executionId:'mentor',hash:'update',value:'新建议',status:'provisional',nature:'fact',
        }}};
      } else if (window.anotherPositionWriter) {
        const goal = draft.information.goal;
        draft = { ...draft, snapshot:{...draft.snapshot,steps:{goal:{...draft.snapshot.steps.goal,version:4}}}, information: {goal: { ...goal, values:{...goal.values, who: { ...goal.values.who, value:'另一窗口的内容' }} }} };
      }
      readError = false; signal(); return answer(draft);
    },
  }) };
  trpc.useUtils = () => ({opc:{read:{
    cancel:async () => {}, getData:() => draft,
    setData:(_, next) => { draft = next; readers.forEach(fn => fn()); },
  }}});
  ${confirmationMutation}
  trpc.opc.information = {useMutation: () => ({mutateAsync: async input => {
    writes.push(input);
    if (writes.length === 2) throw new Error('unknown');
    if (window.holdPositionSave) await new Promise(resolve => { window.finishPositionSave = resolve; });
    draft = { ...draft, snapshot:{ ...draft.snapshot, steps:{goal:{...draft.snapshot.steps.goal,valid:false,version:input.expectedVersion+1}} },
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

async function setup(report: unknown, existing = false) {
  const tab = await openTab(browser, html, { width: 360, summary: { source: 'live', brands: [] } });
  const { page } = tab;
  const reads: string[] = [];
  await page.route('**/api/turn/**', async route => {
    reads.push(route.request().method() + ' ' + new URL(route.request().url()).pathname);
    await route.fulfill({ json: { report } });
  });
  await page.goto(url + (existing ? '?simulation' : ''));
  await page.getByRole('button', { name: existing ? '我已有定位' : '建立定位草稿' }).click({ timeout: 4000 });
  return { ...tab, reads };
}

it('starts a real draft without opening a mentor turn, preserves confirmed values and retries the exact save', async () => {
  const { page, errors, reads, close } = await setup(null);
  try {
    await page.evaluate('window.requireMore()');
    await page.getByLabel('目标受众').fill('刚入门的陶艺爱好者', { timeout: 4000 });
    await ui(page.getByLabel('已确认')).not.toBeEditable();
    const save = page.getByRole('button', { name: '暂存草稿' });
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

it('restores only the same actor’s unsaved input after tab changes and a failed read, without storing text', async () => {
  const summary = { source: 'live', brands: [{ id: 'brand', name: '手工作坊', asOf: '2026-12-26', platforms: [], works: [] }] };
  const { page, errors, close } = await openTab(browser, html, { summary });
  try {
    await page.route('**/api/turn/**', route => route.fulfill({ json: { report: null } }));
    await page.goto(url);
    await page.evaluate('window.requireMore()');
    const field = page.getByLabel('目标受众');
    const text = '未提交的定位资料';
    await field.fill(text, { timeout: 4000 });
    const navigation = page.getByRole('navigation', { name: '账号页面' });
    await navigation.getByRole('link', { name: '选题' }).click();
    await ui(field).toHaveCount(0);
    expect(await page.evaluate(() => window.dispatchEvent(new Event('beforeunload', { cancelable: true })))).toBe(false);
    await navigation.getByRole('link', { name: '目标' }).click();
    await ui(field).toHaveValue(text);
    const switchUser = (user: string) => page.evaluate(actor => {
      (window as unknown as { switchPositionActor: (id: string) => void }).switchPositionActor(actor);
    }, user);
    await switchUser('u2');
    await ui(field).toHaveValue('');
    expect(await page.evaluate(() => window.dispatchEvent(new Event('beforeunload', { cancelable: true })))).toBe(true);
    await switchUser('u1');
    await ui(field).toHaveValue(text);
    await page.evaluate(() => (window as unknown as { failPositionRead: () => void }).failPositionRead());
    await ui(page.getByRole('alert')).toContainText('暂时无法读取定位草稿');
    await ui(field).toHaveCount(0);
    await page.getByRole('button', { name: '重试' }).click();
    await ui(field).toHaveValue(text);
    expect(await page.evaluate(() => JSON.stringify([sessionStorage, localStorage, location.href, history.state]))).not.toContain(text);
    await page.getByRole('button', { name: '暂存草稿' }).click();
    await ui(page.getByRole('status')).toContainText('资料已保存');
    expect(await page.evaluate(() => window.dispatchEvent(new Event('beforeunload', { cancelable: true })))).toBe(true);
    expect(errors).toEqual([]);
  } finally { await close(); }
}, 15000);

it('keeps the chosen draft when confirmation finishes across tabs, scoped to the current actor', async () => {
  const summary = { source: 'live', brands: [{ id: 'brand', name: '手工作坊', asOf: '2026-12-26', platforms: [], works: [] }] };
  const { page, errors, close } = await openTab(browser, html, { summary });
  try {
    await page.route('**/api/turn/**', route => route.fulfill({ json: { report: null } }));
    await page.goto(url + '?multiple');
    const record = page.getByLabel('选择定位记录');
    const navigation = page.getByRole('navigation', { name: '账号页面' });
    const roundTrip = async () => {
      await navigation.getByRole('link', { name: '选题' }).click();
      await ui(record).toHaveCount(0);
      await navigation.getByRole('link', { name: '目标' }).click();
      await ui(record).toHaveValue('draft');
    };
    await ui(record).toHaveValue('history');
    await record.selectOption('draft');
    await page.getByLabel('目标受众').fill('手工爱好者');
    await page.evaluate('window.holdConfirm = true');
    await page.getByRole('button', { name: '确认这一步' }).click();
    await page.waitForFunction('!!window.finishConfirm');
    await roundTrip();
    await ui(record).toBeDisabled();
    await page.evaluate('window.finishConfirm()');
    await ui(record).toBeEnabled();
    await ui(record).toHaveValue('draft');
    await ui(page.getByText(/已确认 1 \/ 1 步/)).toBeVisible();
    await roundTrip();
    await ui(page.getByLabel('目标受众')).toHaveValue('手工爱好者');
    expect(await page.evaluate('window.positionWrites.map(x => x.draftId)')).toEqual(['draft']);
    await page.evaluate("window.switchPositionActor('u2')");
    await ui(record).toHaveValue('history');
    await page.evaluate("window.switchPositionActor('u1')");
    await ui(record).toHaveValue('draft');
    expect(errors).toEqual([]);
  } finally { await close(); }
}, 15000);

it('does not clear newer typing when an earlier save returns after navigation', async () => {
  const summary = { source: 'live', brands: [{ id: 'brand', name: '手工作坊', asOf: '2026-12-26', platforms: [], works: [] }] };
  const { page, errors, close } = await openTab(browser, html, { summary });
  try {
    await page.route('**/api/turn/**', route => route.fulfill({ json: { report: null } }));
    await page.goto(url);
    await page.evaluate(() => { Object.assign(window, { holdPositionSave: true }); });
    await page.evaluate('window.requireMore()');
    const field = page.getByLabel('目标受众');
    await field.fill('先保存的内容', { timeout: 4000 });
    await page.getByRole('button', { name: '暂存草稿' }).click();
    await ui(page.getByRole('button', { name: '保存中…' })).toBeDisabled();
    const navigation = page.getByRole('navigation', { name: '账号页面' });
    await navigation.getByRole('link', { name: '选题' }).click();
    await ui(field).toHaveCount(0);
    await navigation.getByRole('link', { name: '目标' }).click();
    await field.fill('返回后继续修改的内容');
    await page.evaluate(() => (window as unknown as { finishPositionSave: () => void }).finishPositionSave());
    await ui(page.getByRole('alert')).toContainText('资料版本已变化');
    await ui(field).toHaveValue('返回后继续修改的内容');
    expect(await page.evaluate(() => window.dispatchEvent(new Event('beforeunload', { cancelable: true })))).toBe(false);
    expect(errors).toEqual([]);
  } finally { await close(); }
}, 15000);

it('requires missing details, confirms edits in one request, retries the same confirmation and reopens for edits', async () => {
  const { page, errors, reads, close } = await setup(null);
  try {
    await page.evaluate(() => { Object.assign(window, { loseConfirmation: true }); });
    const field = page.getByLabel('目标受众');
    const confirm = page.getByRole('button', { name: '确认这一步' });
    const save = page.getByRole('button', { name: '暂存草稿' });
    await ui(confirm).toBeVisible();
    await ui(page.getByText('请补充「目标受众」')).toHaveCount(0);
    await confirm.click();
    await ui(page.getByText('请补充「目标受众」')).toBeVisible();
    await field.fill('手工爱好者');
    await ui(save).toHaveCount(0);
    await ui(page.getByText(/已确认 0 \/ 1 步/)).toBeVisible();
    await confirm.click();
    await ui(page.getByRole('status')).toContainText('没有收到确认结果');
    await page.getByRole('button', { name: '重试确认' }).click();
    await ui(page.getByText(/已确认 1 \/ 1 步/)).toBeVisible();
    await ui(field).not.toBeEditable();
    await page.getByRole('button', { name: '修改这一步' }).click();
    await field.fill('第一次做陶艺的人');
    await confirm.click();
    await ui(field).not.toBeEditable();
    await ui(page.getByText(/已确认 1 \/ 1 步/)).toBeVisible();
    const writes = await page.evaluate(() => (window as unknown as { positionWrites: unknown[] }).positionWrites);
    expect(writes).toHaveLength(4);
    expect(writes[1]).toMatchObject({expectedVersion:3,expectedReviewVersion:7,values:{who:{value:'手工爱好者',status:'confirmed'}}});
    expect(writes[2]).toEqual(writes[1]);
    expect(writes[3]).toMatchObject({expectedVersion:5,expectedReviewVersion:9,values:{who:{value:'第一次做陶艺的人'}}});
    expect(reads).toEqual(['GET /api/turn/report']);
    expect(errors).toEqual([]);
  } finally { await close(); }
}, 15000);

it('refuses to confirm changed server values the user has not reviewed', async () => {
  const { page, errors, close } = await setup(null);
  try {
    const field = page.getByLabel('目标受众');
    await field.fill('正在核对的内容');
    await page.evaluate(() => { Object.assign(window, { anotherPositionWriter: true }); });
    await page.getByRole('button', { name: '确认这一步' }).click();
    await ui(page.getByRole('status')).toContainText('请核对最新内容');
    await ui(field).toHaveValue('正在核对的内容');
    await ui(page.getByRole('alert')).toContainText('资料版本已变化');
    expect(await page.evaluate(() => (window as unknown as { positionWrites: unknown[] }).positionWrites.length)).toBe(2);
    expect(errors).toEqual([]);
  } finally { await close(); }
}, 15000);

it('keeps the coach answer and the selected field in sync while changing the canvas display', async () => {
  const { page, close, errors } = await setup(null);
  try {
    const coach = page.getByRole('complementary', { name: '定位教练' });
    await ui(page.getByRole('heading', { name: '梳理账号定位' })).toBeVisible();
    await coach.getByLabel('回答教练').fill('初学者');
    const target = page.getByLabel('目标受众', {exact: true});
    await ui(target).toHaveValue('初学者');
    await target.fill('第一次拉坯的人');
    await ui(coach.getByLabel('回答教练')).toHaveValue('第一次拉坯的人');
    await page.getByRole('button', {name:'全部展开'}).click();
    await ui(page.getByRole('button', {name:'全部展开'})).toHaveAttribute('aria-pressed', 'true');
    await page.getByRole('button', {name:'只展开当前'}).click();
    await ui(target).toHaveValue('第一次拉坯的人');
    expect(await page.locator('main').evaluate(node => node.scrollWidth - node.clientWidth)).toBe(0);
    expect(errors).toEqual([]);
  } finally { await close(); }
}, 15000);

it('starts the allowed seven-field draft and pastes only unfilled fields into the current step', async () => {
  const { page, errors, close } = await setup(null, true);
  try {
    await page.getByLabel('已有定位内容').fill('已确认：不可覆盖\n目标受众：第一次学陶艺的人');
    await page.getByRole('button', { name: '填入这一步' }).click();
    await ui(page.getByLabel('目标受众')).toHaveValue('第一次学陶艺的人');
    await ui(page.getByLabel('已确认')).toHaveValue('保留');
    const writes = await page.evaluate(() => (window as unknown as { positionWrites: unknown[] }).positionWrites);
    expect(writes).toEqual([expect.objectContaining({ mode: 'manual', registration: 'sim-blank-seven', businessId: null })]);
    expect(errors).toEqual([]);
  } finally { await close(); }
}, 15000);

it('holds a single confirmation while the server is saving, without an intermediate save button', async () => {
  const {page, close, errors} = await setup(null);
  try {
    await page.evaluate('window.holdConfirm = true');
    await page.getByLabel('目标受众').fill('刚学习陶艺的人');
    await page.getByRole('button', {name:'确认这一步'}).click();
    const pending = page.getByRole('button', {name:'确认中…'});
    await ui(pending).toBeDisabled();
    await ui(page.getByLabel('目标受众')).toBeDisabled();
    await ui(page.getByRole('button', {name:/保存这一步|暂存草稿|确认这一步/})).toHaveCount(0);
    await pending.evaluate(button => (button as HTMLButtonElement).click());
    await page.evaluate('window.finishConfirm()');
    await ui(page.getByRole('status')).toContainText('这一步已确认');
    expect(await page.evaluate('window.positionWrites.length')).toBe(2);
    expect(errors).toEqual([]);
  } finally { await close(); }
}, 15000);

it('explains how to recover an edit when only the mentor suggestion changed', async () => {
  const {page, close} = await setup(null);
  try {
    const field = page.getByLabel('目标受众');
    await field.fill('我的草稿');
    await page.evaluate('window.suggestionOnly = window.anotherPositionWriter = true');
    await page.getByRole('button', {name:'确认这一步'}).click();
    await ui(page.getByRole('alert')).toContainText('请先复制内容，再刷新核对');
    await ui(field).toHaveValue('我的草稿');
  } finally { await close(); }
}, 15000);

it.each([['minLength','补充'],['maxLength','精简']])('explains a %s refusal and keeps input', async (key, message) => {
  const {page, close} = await setup(null);
  try {
    await page.evaluate(key => (window as unknown as {stepBounds:(v:object)=>void}).stepBounds({
      [key]:key === 'minLength' ? 100 : 3,
    }), key);
    const field = page.getByLabel('目标受众');
    await field.fill('保留输入');
    await page.getByRole('button', {name:'确认这一步'}).click();
    const feedback = field.locator('xpath=ancestor::section[1]').getByRole('status');
    await ui(feedback).toContainText(message);
    await ui(feedback).toBeInViewport({ ratio: 1 });
    await ui(field).toHaveValue('保留输入');
    expect(await page.evaluate('window.positionWrites.length')).toBe(1);
  } finally { await close(); }
}, 15000);

it('stops guarding pasted text once the last step is saved and confirmed', async () => {
  const { page, close } = await setup(null, true);
  try {
    const canLeave = () => page.evaluate(() => window.dispatchEvent(new Event('beforeunload', { cancelable: true })));
    await page.getByLabel('已有定位内容').fill('目标受众：准备学习陶艺的人');
    await page.getByRole('button', { name: '填入这一步' }).click();
    expect(await canLeave()).toBe(false);
    await page.getByRole('button', { name: '确认这一步' }).click();
    await ui(page.getByText(/已确认 1 \/ 1 步/)).toBeVisible();
    expect(await canLeave()).toBe(true);
  } finally { await close(); }
}, 15000);

it('ignores reverted text and drafts no longer in the account', async () => {
  const { page, close } = await setup(null);
  try {
    const field = page.getByLabel('目标受众');
    const canLeave = () => page.evaluate(() => window.dispatchEvent(new Event('beforeunload', { cancelable: true })));
    await field.fill('临时文字');
    await field.fill('');
    expect(await canLeave()).toBe(true);
    await field.fill('临时文字');
    expect(await canLeave()).toBe(false);
    await page.evaluate('window.withdrawPosition()');
    await ui(field).toHaveCount(0);
    expect(await canLeave()).toBe(true);
  } finally { await close(); }
}, 15000);
