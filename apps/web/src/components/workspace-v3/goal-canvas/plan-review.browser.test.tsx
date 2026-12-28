/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
import { chromium, expect as ui, type Browser } from '@playwright/test';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { buildWorkspacePage, openTab, ORIGIN } from '../__tests__/workspace-test-harness';

// Only the transport is simulated. Mount separately because work locks and erasure are not wired yet.
const client = `
  import { createElement as el } from 'react';
  import { createRoot as mount } from 'react-dom/client';
  import { PlanWorkspace } from '@/components/workspace-v3/goal-canvas/plan-review';
  const id = n => '50000000-0000-4000-a000-' + String(n).padStart(12,'0');
  const scope = { businessId:id(1), stageId:id(2), actorId:id(3) };
  const basis = { businessId:scope.businessId, stageId:scope.stageId, today:'2026-12-03', zone:'UTC', revision:1, planRevision:4 };
  const row = { slotId:id(4), revision:3, workId:null, title:'原题', direction:'成型', platforms:['youtube'], plannedOn:'2026-12-01',
    state:'open', reminderEnabled:true };
  const calendar = {
    ...basis, lastChange:null, goals:[{platform:'instagram',version:2,weeks:[0,0,0,0],ready:true},{platform:'youtube',version:1,weeks:[1,2,3,4],ready:true}],
    days:Array.from({length:28},(_,i)=>({day:'2026-12-'+String(i+1).padStart(2,'0'),weekend:i%7===4||i%7===5,commitments:i<3?1:0,
      reminders:i===0?1:0,platforms:i<3?['youtube']:[]})),
    slots:[{...row,reason:null,effective:true},
      {...row,slotId:id(5),title:'来源失效',state:'taken',workId:id(8),plannedOn:'2026-12-02',reason:'unavailable',effective:false},
      {...row,slotId:id(6),title:'静默的计划',plannedOn:'2026-12-03',reminderEnabled:false,reason:null,effective:false}],
  };
  const state=window.planTest={writes:[],reads:[],gone:false};
  const work = new URLSearchParams(location.search).get('work');
  const direct = { businessId:scope.businessId, actorId:scope.actorId, workId:id(22), name:'茶杯把手怎么接才牢' };
  const api={
    read:async()=>{
      if(work==='planned')throw Error('GROWTH_WORK_PLANNED');
      if(work && state.undone) {
        if(state.readOffline)throw Error('offline');
        return {businessId:scope.businessId,workId:direct.workId,zone:basis.zone,today:basis.today,
          revision:2,reminderOn:'2027-01-05',lastChange:null};
      }
      if(work)return {businessId:scope.businessId,workId:direct.workId,zone:basis.zone,today:basis.today,revision:1,
        reminderOn:state.conflict?'2027-01-06':work==='clear'?'2027-01-05':null,lastChange:work==='undo'?id(12):null};
      if(state.readOffline)throw Error('offline');
      if(state.erased)return {...calendar,slots:calendar.slots.slice(1)};
      return calendar;
    },
    review:async input=>{
      if(input.undoOf && state.undone)throw Error('GROWTH_ALREADY_UNDONE');
      if(work)return {...basis,stageId:null,revision:null,planRevision:null,changes:[],goals:[],trials:[],
        previewHash:'f'.repeat(64),undoOf:input.undoOf??null,reminder:{workId:direct.workId,
          before:work==='clear'?'2027-01-05':null,after:input.undoOf?'2027-01-05':input.reminderOn}};
      const c=input.changes[0], skip=c.op==='skip';
      return {...basis,today:state.gone?'2026-12-04':basis.today,previewHash:'f'.repeat(64),undoOf:null,goals:[],reminder:null,
        changes:[{...row,...c.slot,state:skip?'skipped':'open',revision:4,remove:false}],
        trials:skip?[{slotId:row.slotId,id:id(7),platform:'youtube',variable:'opening'}]:[]};
    },
    confirm:async command=>{
      state.writes.push(command);
      if(state.conflict) {
        await new Promise(resolve=>setTimeout(resolve,50));
        throw Error('GROWTH_VERSION_CONFLICT');
      }
      if(command.undoOf && state.undone)throw Error('GROWTH_ALREADY_UNDONE');
      throw Error('offline');
    },
    receipt:async requestId=>{
      state.reads.push(requestId);
      if(state.erased)throw Error('GROWTH_NOT_FOUND');
      if(state.empty)return null;
      if(state.writes.length)throw Error('offline');
      return {changeId:id(9),stageId:scope.stageId,revision:1,planRevision:5,reminderRevision:null};
    },
  };
  document.getElementById('root').hidden=true;
  const host=document.createElement('main'); document.body.append(host);
  mount(host).render(el(PlanWorkspace,{scope:work?direct:scope,api}));
`;
let browser: Browser;
let html: string;
beforeAll(async () => {
  html = await buildWorkspacePage(client);
  browser = await chromium.launch();
}, 60000);
afterAll(async () => { await browser?.close(); });

async function open(search = '') {
  const tab = await openTab(browser, html);
  tab.page.setDefaultTimeout(3500);
  await tab.page.goto(ORIGIN + '/review' + search);
  const main = tab.page.locator('body > main');
  const click = (name: string) => main.getByRole('button', { name, exact: true }).click();
  const first = () => main.locator('li').filter({ hasText: '原题' }).getByRole('button').click();
  return { ...tab, main, click, first };
}

it('keeps quiet dates occupied, excludes unavailable works and refuses a preview from another day', async () => {
  const { page, main, close, click, errors } = await open();
  try {
    await ui(main).toContainText('作品或来源不可用');
    await ui(main.getByText('已逾期', { exact: true })).toHaveCount(1);
    await click('加题');
    await ui(main.getByLabel('YouTube')).toBeChecked();
    await ui(main.getByLabel('Instagram')).toHaveCount(0);
    await click('取消');
    await click('补排逾期的 1 条');
    await ui(main).toContainText('12月4日');
    await main.getByText(/查看原因/).click();
    await ui(main.getByText('来源失效 · 作品或来源不可用').filter({ visible: true })).toBeVisible();
    await click('返回');
    await page.evaluate('window.planTest.gone=true');
    await click('补排逾期的 1 条');
    await ui(main.getByRole('status')).toContainText('请刷新后重新预览');
    await ui(main.getByRole('button', { name: '确认调整' })).toHaveCount(0);
    expect(await page.evaluate('window.planTest.writes.length')).toBe(0);
    expect(errors).toEqual([]);
  } finally { await close(); }
}, 15000);

it('preserves an unsent draft on back and recovers only by the original request id after reload', async () => {
  const { page, main, close, click, first, errors } = await open();
  try {
    await first();
    const text = '陶'.repeat(187);
    await main.locator('textarea').fill(text);
    await ui(main.getByRole('button', { name: '刷新' })).toHaveCount(0);
    await click('预览调整');
    await click('返回');
    await ui(main.locator('textarea')).toHaveValue(text);
    await click('取消');
    await first();
    await click('跳过这条');
    await ui(main).toContainText('确认后，YouTube 上的「开头」试验会一起撤下。');
    expect(await page.evaluate('window.planTest.writes.length')).toBe(0);
    await click('确认调整');
    await ui(main.getByRole('button', { name: '核对保存结果' })).toBeEnabled();
    const commands = await page.evaluate('window.planTest.writes') as { requestId: string; trialIds: string[] }[];
    expect(commands).toHaveLength(1);
    expect(commands[0].trialIds).toEqual(['50000000-0000-4000-a000-000000000007']);
    expect(await page.evaluate('Object.values(sessionStorage)')).toEqual([commands[0].requestId]);
    await page.reload();
    await ui(main.getByRole('status')).toContainText('已保存');
    expect(await page.evaluate('window.planTest.reads')).toEqual([commands[0].requestId]);
    expect(await page.evaluate('window.planTest.writes.length')).toBe(0);
    expect(await page.evaluate('Object.values(sessionStorage)')).toEqual([]);
    expect(errors).toEqual([]);
  } finally { await close(); }
}, 15000);

it.each([false, true])('recovers an erased receipt after a lost response, including from the empty-receipt exit (%s)', async empty => {
  const { page, main, close, click, first, errors } = await open();
  try {
    if (empty) await page.evaluate('window.planTest.empty=true');
    await first();
    await click('跳过这条');
    await click('确认调整');
    await ui(main.getByRole('button', { name: '核对保存结果' })).toBeEnabled();
    const id = await page.evaluate('window.planTest.writes[0].requestId');
    await page.evaluate('Object.assign(window.planTest,{erased:true, readOffline:true})');
    await click(empty ? '返回查看最新安排' : '核对保存结果');
    await ui(main.getByRole('status')).toContainText('暂时无法核对');
    expect(await page.evaluate('Object.values(sessionStorage)')).toEqual([id]);
    await ui(main.locator('li')).toHaveCount(0);
    await page.evaluate('window.planTest.readOffline=false');
    await click('核对保存结果');
    await ui(main.getByRole('status')).toHaveText('上次提交涉及的内容已不可用，请核对最新安排。');
    await ui(main.locator('li')).toHaveCount(2);
    await ui(main.getByRole('button', { name: '加题' })).toBeEnabled();
    expect(await page.evaluate('window.planTest.reads')).toEqual([id, id, id]);
    expect(await page.evaluate('window.planTest.writes.length')).toBe(1);
    expect(await page.evaluate('Object.values(sessionStorage)')).toEqual([]);
    expect(errors).toEqual([]);
  } finally { await close(); }
}, 15000);

it.each(['set', 'clear', 'undo'])('names the direct work and compares reminder dates before %s', async action => {
  const { page, main, close, click, errors } = await open('?work=' + action);
  try {
    if (action === 'set') await main.locator('input[type=date]').fill('2027-01-05');
    await click(action === 'undo' ? '撤销上次调整' : action === 'set' ? '预览提醒' : '关闭提醒');
    await ui(main.getByRole('heading', { name: '茶杯把手怎么接才牢' })).toBeVisible();
    await ui(main.getByText('提醒日按 UTC 计算，不改变作品的发布时间。')).toBeVisible();
    const from = action === 'clear' ? '2027年1月5日 周二' : '没有提醒';
    const to = action === 'clear' ? '没有提醒' : '2027年1月5日 周二';
    await ui(main.getByText('现在', { exact: true }).locator('..')).toContainText(from);
    await ui(main.getByText('确认后', { exact: true }).locator('..')).toContainText(to);
    await ui(main.getByRole('button', { name: '刷新' })).toHaveCount(0);
    await click('返回');
    expect(await page.evaluate('window.planTest.writes.length')).toBe(0);
    expect(errors).toEqual([]);
  } finally { await close(); }
}, 15000);

it.each(['direct', 'calendar'])('retains the %s draft when another tab saves after preview', async kind => {
  const direct = kind === 'direct';
  const { page, main, close, click, first, errors } = await open(direct ? '?work=set' : '');
  try {
    const field = main.locator(direct ? 'input[type=date]' : 'textarea');
    const draft = direct ? '2027-01-07' : '我手动改的选题';
    if (!direct) await first();
    await field.fill(draft);
    await click(direct ? '预览提醒' : '预览调整');
    await page.evaluate('window.planTest.conflict=true');
    await click('确认调整');
    await ui(main.getByRole('status')).toContainText('已有变化');
    await ui(field).toBeVisible();
    await ui(field).toHaveValue(draft);
    await ui(main.getByRole('button', { name: '确认调整' })).toHaveCount(0);
    expect(await page.evaluate('Object.values(sessionStorage)')).toEqual([]);
    await click('放弃修改并刷新');
    if (direct) await ui(field).toHaveValue('2027-01-06');
    else await ui(field).toHaveCount(0);
    expect(await page.evaluate('[window.planTest.writes.length,window.planTest.reads.length]')).toEqual([1, 0]);
    expect(errors).toEqual([]);
  } finally { await close(); }
}, 15000);

it('directs a newly assigned work back to its calendar', async () => {
  const { main, close } = await open('?work=planned');
  try {
    await ui(main.getByRole('status')).toContainText('已加入四周计划，请到计划里改提醒');
    await ui(main.getByRole('button', { name: '预览提醒' })).toHaveCount(0);
  } finally { await close(); }
}, 15000);

it.each(['preview', 'confirm', 'offline'])('reads the new date after another tab has undone the change at %s', async step => {
  const { page, main, close, click, errors } = await open('?work=undo');
  try {
    await ui(main.locator('input[type=date]')).toHaveValue('');
    if (step === 'confirm') await click('撤销上次调整');
    await page.evaluate(offline => Object.assign(Reflect.get(window, 'planTest'), { undone: true, readOffline: offline }), step === 'offline');
    await click(step === 'confirm' ? '确认撤销' : '撤销上次调整');
    await ui(main.getByRole('status')).toContainText('已经撤销');
    await ui(main.getByRole('button', { name: '撤销上次调整' })).toHaveCount(0);
    if (step === 'offline') {
      await ui(main.locator('input[type=date]')).toHaveCount(0);
      await page.evaluate('window.planTest.readOffline=false');
      await click('刷新');
    }
    await ui(main.locator('input[type=date]')).toHaveValue('2027-01-05');
    expect(await page.evaluate('window.planTest.writes.length')).toBe(step === 'confirm' ? 1 : 0);
    expect(await page.evaluate('Object.values(sessionStorage)')).toEqual([]);
    expect(errors).toEqual([]);
  } finally { await close(); }
}, 15000);
