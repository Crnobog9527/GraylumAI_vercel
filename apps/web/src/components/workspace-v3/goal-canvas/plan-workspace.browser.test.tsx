/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
import { chromium, expect as ui, type Browser } from '@playwright/test';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { buildWorkspacePage, openTab, ORIGIN } from '../__tests__/workspace-test-harness';

const businessId = 'fb5c6059-1d9d-4386-a513-9a29b7ab79e8';
const summary = { source: 'live', brands: [{ id: businessId, name: '陶艺', asOf: '2026-12-27', works: [],
  platforms: ['instagram','youtube'].map(platform => ({ platform, name: '陶艺', fans: 300, weekNewFans: null, handle: null, readOn: null })) }] };
const client = `
  const businessId = '${businessId}', day = '2026-12-27', slotId = '40000000-0000-4000-a000-000000000000';
  const status = window.planDemo = { calls: [], gone: '' };
  const facts = { businessId, today: day, asOf: day + 'T06:00:00Z', goals: [{id:crypto.randomUUID(),version:1,platform:'instagram',
      weeks:[1,1,1,1],source:'suggested',positioningVersionId:null,confirmedAt:day+'T06:00:00Z'}], tries: [], lessons: [],
    connections: [], publications: [], waiting: [], undated: [], days: [], daysFrom: day,
    stage:{id:'20000000-0000-4000-a000-000000000000',revision:1,planRevision:1,number:1,startsOn:day,timeZone:'UTC'},
    slots: [{ id:slotId, title:'选一只杯子', plannedOn:day, state:'open', direction:'陶艺', revision:1,
      platforms:['instagram'], workItemId:null }] };

  facts.planActorId = 'u1';
  trpc.growth.summary.useQuery = () => answer(facts);
  for (const op of ['startWork','saveSlots','acceptGoals']) trpc.growth[op] = {useMutation:()=>({})};
  const initial = {...facts.slots[0],slotId,workId:null,reminderEnabled:true};
  delete initial.id; delete initial.workItemId;
  const basis = {businessId,stageId:facts.stage.id,today:day,zone:'UTC',revision:1,planRevision:1};
  const changeId=crypto.randomUUID();
  let slots=[initial], lastChange=null;
  trpc.useUtils=()=>({growth:{summary:{invalidate:async()=>status.calls.push('refresh')}},client:{growth:{
    planCalendar:{query:async()=>({...basis,lastChange,slots:slots.map(s=>({...s,reason:null,effective:true})),
      goals:['instagram','youtube'].map(platform=>({platform,weeks:[1,1,1,1],ready:true,version:1})),
      days:Array.from({length:28},(_,i)=>({day:new Date(Date.parse(day)+86400000*i).toISOString().slice(0,10),
        weekend:false,commitments:i?0:1,reminders:i?0:1,platforms:i?[]:['instagram']}))})},
    planPreview:{mutate:async input=>({...basis,previewHash:'a'.repeat(64),goals:[],reminder:null,trials:[],
      undoOf:input.undoOf??null,changes:input.undoOf?[{...initial,remove:false},{...slots[1],state:'removed',remove:true}]:
        input.changes.map(c=>({...initial,slotId:c.slotId,...c.slot,remove:false}))})},
    planReceipt:{query:async () => {
      if(status.offline) throw Error('offline');
      return null;
    }},
    planConfirm:{mutate:async input=>{
      status.calls.push(input.undoOf?'undo':input.changes.length);
      (status.sent??=[]).push(input);
      if(status.offline)throw Error('offline');
      if(status.refusal)throw Error(status.refusal);
      if(status.stale)throw Error('GROWTH_VERSION_CONFLICT');
      slots=input.undoOf?[initial]:input.changes.map(c=>({...initial,slotId:c.slotId,...c.slot}));
      lastChange=input.undoOf?null:changeId;
      return {...{stageId:basis.stageId,revision:1,planRevision:++basis.planRevision,changeId,reminderRevision:null}};
    }}
  }}});
`;
let browser: Browser;
let html: string;
beforeAll(async () => {
  html = await buildWorkspacePage(client);
  browser = await chromium.launch();
}, 60000);
afterAll(async () => { await browser?.close(); });
const base = ORIGIN + '/app/workspace';

it('uses a single month dialog for a combined edit, addition, stale refusal and undo', async () => {
  const { page, close, errors } = await openTab(browser, html, { summary });
  const dialog = page.getByRole('dialog', { name: '四周计划' });
  const click = (name: string) => dialog.getByRole('button', { name, exact:true }).click({ timeout: 4000 });
  try {
    await page.goto(base);
    await page.getByText('看整个月', { exact: true }).click({ timeout: 4000 });
    await click('调整');
    await dialog.locator('textarea').fill('手捏杯');
    page.once('dialog', prompt => prompt.dismiss());
    await page.keyboard.press('Escape');
    await ui(dialog.locator('textarea')).toHaveValue('手捏杯');
    await click('预览调整');
    await click('加入本组，继续调整');
    await click('加题');
    await dialog.locator('textarea').fill('拉坯');
    await click('预览调整');
    await ui(dialog).toContainText('手捏杯');
    await ui(dialog).toContainText('拉坯');
    expect(await page.evaluate('planDemo.calls')).toEqual([]);
    await click('确认调整');
    await ui(dialog).toContainText('已保存');
    expect(await page.evaluate('planDemo.calls')).toEqual([2, 'refresh']);
    await click('撤销上次调整');
    await ui(dialog).toContainText('撤回这条新增计划');
    await click('确认撤销');
    await ui(dialog).toContainText('已保存');
    await ui(dialog).toContainText('选一只杯子');
    await ui(dialog).not.toContainText('拉坯');
    await click('调整');
    await dialog.locator('textarea').fill('另一版');
    await click('预览调整');
    await page.evaluate('planDemo.stale=true');
    await click('确认调整');
    await ui(dialog).toContainText('请刷新后重新预览');
    await ui(dialog.locator('textarea')).toHaveValue('另一版');
    expect(await page.evaluate('planDemo.calls')).toEqual([2, 'refresh', 'undo', 'refresh', 1]);
    expect(errors).toEqual([]);
  } finally { await close(); }
}, 30000);

it.each(['offline', 'GROWTH_POSITIONING_REQUIRED', 'GROWTH_MEMBERSHIP_REQUIRED', 'GROWTH_SLOT_TAKEN'])(
  'keeps both additions, projects occupied dates and retries safely after %s', async refusal => {
    const { page, close, errors } = await openTab(browser, html, { summary });
    const dialog = page.getByRole('dialog', { name: '四周计划' });
    const click = (name: string) => dialog.getByRole('button', { name, exact:true }).click({ timeout: 4000 });
    try {
      await page.goto(base);
      await page.getByText('看整个月', { exact: true }).click({ timeout: 4000 });
      for (const name of ['拉坯', '上釉']) {
        await click('加题');
        await dialog.locator('textarea').fill(name);
        const select = dialog.getByLabel('计划日');
        await ui(select).toHaveValue(name === '拉坯' ? '2026-12-28' : '2026-12-29', {timeout: 1000});
        if (name === '上釉') await ui(select.locator('option[value="2026-12-28"]')).toContainText('已有 1 条');
        await click('预览调整');
        if (name === '拉坯') await click('加入本组，继续调整');
      }
      const offline = refusal === 'offline';
      await page.evaluate(offline ? 'planDemo.offline=true' : 'planDemo.refusal="' + refusal + '"');
      await click('确认调整');
      if (offline) {
        await ui(dialog).toContainText('暂时无法核对');
        page.once('dialog', prompt => prompt.dismiss());
        await click('关闭');
        await page.evaluate('planDemo.offline=false');
        await click('核对保存结果');
        await click('返回查看最新安排');
      }
      await ui(dialog).toContainText('拉坯');
      await ui(dialog).toContainText('上釉');
      await page.evaluate('planDemo.refusal=""');
      await click('确认调整');
      await ui(dialog).toContainText('已保存');
      expect(await page.evaluate('planDemo.sent.length')).toBe(2);
      expect(await page.evaluate('JSON.stringify(planDemo.sent[0])===JSON.stringify(planDemo.sent[1])')).toBe(true);
      expect(errors).toEqual([]);
    } finally { await close(); }
  }, 30000);

it('previews a whole month without writes and rejects the group when the version changes', async () => {
  const { page, close, errors } = await openTab(browser, html, { summary });
  const dialog = page.getByRole('dialog', {name:'四周计划'});
  const click = (name: string) => dialog.getByRole('button', {name,exact:true}).click({timeout:4000});
  try {
    await page.goto(base);
    await page.getByText('看整个月', {exact:true}).click();
    await dialog.getByText('按剩下的时间重排').click();
    await click('预览每周 2 条');
    await ui(dialog).toContainText('整月重排 · 每周 2 条');
    await ui(dialog).toContainText('剩余空位');
    await click('返回');
    expect(await page.evaluate('planDemo.calls')).toEqual([]);
    await click('预览每周 1 条');
    await page.evaluate('planDemo.stale=true');
    await click('确认调整');
    await ui(dialog).toContainText('请刷新后重新预览');
    await ui(dialog.getByText('确认调整')).toHaveCount(0);
    expect(await page.evaluate('planDemo.calls')).toEqual([1]);
    expect(errors).toEqual([]);
  } finally { await close(); }
}, 20000);
