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
    ...basis, lastChange:null, goals:[{platform:'youtube',version:1,weeks:[1,2,3,4],ready:true}],
    days:Array.from({length:28},(_,i)=>({day:'2026-12-'+String(i+1).padStart(2,'0'),weekend:i%7===4||i%7===5,commitments:i<3?1:0,
      reminders:i===0?1:0,platforms:i<3?['youtube']:[]})),
    slots:[{...row,reason:null,effective:true},
      {...row,slotId:id(5),title:'来源失效',state:'taken',workId:id(8),plannedOn:'2026-12-02',reason:'unavailable',effective:false},
      {...row,slotId:id(6),title:'静默的计划',plannedOn:'2026-12-03',reminderEnabled:false,reason:null,effective:false}],
  };
  const state=window.planTest={writes:[],reads:[],gone:false};
  const api={
    read:async()=>calendar,
    review:async input=>{
      const c=input.changes[0], skip=c.op==='skip';
      return {...basis,today:state.gone?'2026-12-04':basis.today,previewHash:'f'.repeat(64),undoOf:null,goals:[],reminder:null,
        changes:[{...row,...c.slot,state:skip?'skipped':'open',revision:4,remove:false}],
        trials:skip?[{slotId:row.slotId,id:id(7),platform:'youtube',variable:'opening'}]:[]};
    },
    confirm:async command=>{
      state.writes.push(command);
      throw Error('offline');
    },
    receipt:async requestId=>{
      state.reads.push(requestId);
      if(state.writes.length)throw Error('offline');
      return {changeId:id(9),stageId:scope.stageId,revision:1,planRevision:5,reminderRevision:null};
    },
  };
  document.getElementById('root').hidden=true;
  const host=document.createElement('main'); document.body.append(host);
  mount(host).render(el(PlanWorkspace,{scope,api}));
`;
let browser: Browser;
let html: string;
beforeAll(async () => {
  html = await buildWorkspacePage(client);
  browser = await chromium.launch();
}, 60000);
afterAll(async () => { await browser?.close(); });

async function open() {
  const tab = await openTab(browser, html);
  tab.page.setDefaultTimeout(3500);
  await tab.page.goto(ORIGIN + '/review');
  const main = tab.page.locator('body > main');
  const click = (name: string) => main.getByRole('button', { name, exact: true }).click();
  const first = () => main.locator('li').filter({ hasText: '原题' }).getByRole('button').click();
  return { ...tab, main, click, first };
}

it('keeps quiet dates occupied, excludes unavailable works and refuses a preview from another day', async () => {
  const { page, main, close, click, errors } = await open();
  try {
    await ui(main).toContainText('作品或来源不可用');
    await click('补排逾期的 1 条');
    await ui(main).toContainText('12月4日');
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
    await click('预览调整');
    await click('返回');
    await ui(main.locator('textarea')).toHaveValue(text);
    await click('取消');
    await first();
    await click('跳过这条');
    await ui(main).toContainText('同时撤下试验 · YouTube · 开头');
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
