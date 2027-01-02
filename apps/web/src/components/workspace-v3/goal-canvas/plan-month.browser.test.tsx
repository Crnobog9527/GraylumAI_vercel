/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
import { writeFileSync } from 'node:fs';
import { chromium, expect as ui, type Browser, type Page } from '@playwright/test';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { buildWorkspacePage, openTab, ORIGIN } from '../__tests__/workspace-test-harness';

const client = `
  import { useSyncExternalStore } from 'react';
  const params = new URLSearchParams(location.search);
  const businessId = '30000000-0000-4000-a000-000000000000';
  const version = '40000000-0000-4000-a000-000000000000';
  const id = n => '50000000-0000-4000-a000-' + String(n).padStart(12,'0');
  const today = '2026-12-28';
  const platforms = ['instagram','tiktok'];
  const brand = { id:businessId, name:'陶艺手记', asOf:today, works:[], platforms:platforms.map(platform=>({
    platform,name:'手作',handle:null,fans:300,weekNewFans:null,readOn:null,
  })) };
  window.testAccess = {enabled:true};
  window.testSummary = {source:'live',brands:[brand]};
  const stage = {id:id(99),startsOn:'2026-12-25',number:1,revision:2,planRevision:3,timeZone:'Asia/Shanghai'};
  const asOf = today+'T05:00:00Z';
  const goals = platforms.map(platform=>({id:platform,platform,version:1,source:'suggested',
    positioningVersionId:version,weeks:[1000,2000,3000,4000],confirmedAt:asOf}));
  const titles = ['错过的拉坯课','上釉试色','手捏茶杯','比较两种泥料','釉色记录','窑温怎么定','修坯演示','手作茶碗'];
  const dates = ['2026-12-26','2026-12-29','2026-12-31','2027-01-03','2027-01-08','2027-01-11','2027-01-16','2027-01-19'];
  const slots = titles.map((title,i)=>({id:id(i),revision:1,direction:i%2?'釉色':'成型',title,
    plannedOn:dates[i],platforms:i===2?platforms:['instagram'],state:i>=4&&i<7?'taken':'open',
    workItemId:i>=4&&i<7?id(i+10):null}));
  const trial = n => ({id:id(n+20),revision:1,state:'accepted',targetSlotId:id(n),platform:'instagram',
    variable:'opening',change:'先给观众看成品',metric:'views',sourceDeleted:false,decidedAt:asOf});
  if(params.has('full')) while(slots.length<200) slots.push({...slots[0],state:'skipped',id:id(200+slots.length)});
  const publications = ['published','unknown'].map((state,i)=>({id:id(i+30),platform:'instagram',workItemId:id(15+i),
    state,simulated:false,publishedAt:i?null:asOf}));
  let data = {businessId,today:params.has('ended')?'2027-01-22':today,asOf,stage,goals,slots,publications,
    connections:[],daysFrom:stage.startsOn,days:[],tries:[trial(3)],lessons:[],waiting:[],undated:[]};
  if(params.get('mode')==='partialFirstPlan') {
    data.stage.planRevision=0;
    data.slots=[];data.tries=[];data.publications=[];
  }
  let businesses = [{businessId,drafts:[{draftId:'draft'}],currentSourceVersionId:params.has('old')?id(91):version}];
  let level = params.has('free')?'free':'gold';
  const readers = new Set();
  let cache = {data,businesses,level};
  const refresh = () => {cache={data,businesses,level};readers.forEach(fn=>fn())};
  const current = () => useSyncExternalStore(fn=>{readers.add(fn);return ()=>readers.delete(fn)},()=>cache);
  const test = window.scenario = {
    requests:[], refresh, mode:params.get('mode'), get data(){return data},
    take(){data={...data,slots:data.slots.map((s,i)=>i===2?{...s,revision:2,state:'taken',workItemId:id(55)}:s)}},
    tryNext(){data={...data,tries:[...data.tries,trial(2)]}},
    date(){data={...data,today:'2026-12-30'}},
    conflict(){data={...data,stage:{...stage,planRevision:4}}},
    expire(){level='free'},
    replace(){businesses=[{...businesses[0],currentSourceVersionId:id(91)}]},
  };
  trpc.opc.businesses.useQuery = () => answer(current().businesses);
  trpc.user.getEntitlements.useQuery = () => answer({level:current().level});
  trpc.growth.summary.useQuery = () => answer(current().data);
  trpc.useUtils = () => ({
    client:{growth:{summary:{query:async()=>{if(test.unreadable) throw Error('offline');return data}}},
      opc:{businesses:{query:async()=>businesses}},user:{getEntitlements:{query:async()=>{
        if(test.beforeSave) test.tryNext();
        if(test.hold) await new Promise(resolve=>test.resume=resolve);
        return {level};
      }}}},
    growth:{summary:{setData:refresh}},opc:{businesses:{invalidate:refresh}},user:{getEntitlements:{invalidate:refresh}},
  });
  trpc.growth.saveSlots = {useMutation:()=>({mutateAsync:async input=>{
    test.requests.push(structuredClone(input));
    const mode=test.mode;
    test.mode=null;
    if(mode==='slow') await new Promise(resolve=>test.resume=resolve);
    if(mode==='offline') throw Error('offline');
    if(mode==='reject'||input.expectedPlanRevision!==data.stage.planRevision) throw Error('GROWTH_VERSION_CONFLICT');
    const next = structuredClone(data);
    for(const change of input.changes) {
      if(change.op==='add') next.slots.push({...change.slot,id:change.slotId,revision:1,state:'open',workItemId:null});
      else {
        const slot=next.slots.find(s=>s.id===change.slotId);
        if(slot.state!=='open') throw Error('GROWTH_SLOT_TAKEN');
        Object.assign(slot,change.slot,{revision:slot.revision+1});
      }
    }
    next.stage.planRevision++;
    data=next;
    if(mode==='lost'){test.unreadable=true;throw Error('offline')}
    return {stageId:stage.id,planRevision:data.stage.planRevision};
  }})};
`;

let browser: Browser;
let html: string;
const shots = process.env.WORKSPACE_V3_SHOTS;
beforeAll(async () => {
  html = await buildWorkspacePage(client);
  if (shots) writeFileSync(shots + '/f4.html', html);
  browser = await chromium.launch();
}, 60000);
afterAll(async () => { await browser?.close(); });

const button = (page: Page, name: string) => page.getByRole('button', { name, exact: true });
const click = (page: Page, name: string) => button(page, name).click();
const month = (page: Page) => page.getByRole('dialog', { name: '四周计划' });
const row = (page: Page, title: string) => month(page).getByRole('listitem').filter({ hasText: title });
const edit = (page: Page, title: string) => row(page, title).getByRole('button').click();
const requests = (page: Page) => page.evaluate('window.scenario.requests') as Promise<unknown[]>;
const shot = async (page: Page, file: string) => {
  if (shots) await page.screenshot({ path: shots + '/' + file + '.png' });
};
async function workspace(query = '', width = 1440) {
  const tab = await openTab(browser, html, { width });
  tab.page.setDefaultTimeout(3000);
  await tab.page.goto(ORIGIN + '/app/workspace?' + query);
  await click(tab.page, '看整个月');
  return tab;
}
async function exchange(page: Page) {
  await edit(page, '上釉试色');
  await page.getByLabel('提醒日', { exact:true }).selectOption('50000000-0000-4000-a000-000000000002');
  await click(page, '预览调整');
  await ui(button(page, '确认调整')).toBeVisible();
}

it.each([1440,1280])('swaps dates in a single save and preserves both platform sets at %i', async width => {
  const { page, close, errors } = await workspace('', width);
  try {
    for (const reason of ['作品已接手','已发布','结果待核','已安排试验']) await ui(month(page)).toContainText(reason + ' · 暂不能调整');
    await ui(row(page,'手作茶碗')).toContainText('换个例子能否再有回应');
    await shot(page,'month-'+width);
    await exchange(page);
    await ui(month(page)).toContainText('8 条 → 8 条');
    await shot(page,'swap-'+width);
    await click(page, '先不改');
    await exchange(page);
    await page.keyboard.press('Escape');
    await ui(button(page,'继续编辑')).toBeFocused();
    await click(page,'放弃修改');
    await ui(month(page)).not.toBeVisible();
    expect(await requests(page)).toEqual([]);
    await click(page,'看整个月');
    await exchange(page);
    await click(page,'确认调整');
    await ui(row(page,'上釉试色')).toContainText('12月31日');
    await ui(row(page,'手捏茶杯')).toContainText('12月29日');
    await ui(row(page,'比较两种泥料')).toContainText('已安排试验');
    expect(await requests(page)).toEqual([expect.objectContaining({expectedPlanRevision:3,changes:[
      {op:'edit',slotId:'50000000-0000-4000-a000-000000000001',slot:{platforms:['instagram'],title:'上釉试色',direction:'釉色',plannedOn:'2026-12-31'}},
      {op:'edit',slotId:'50000000-0000-4000-a000-000000000002',slot:{platforms:['instagram','tiktok'],title:'手捏茶杯',direction:'成型',plannedOn:'2026-12-29'}},
    ]})]);
    await ui(row(page,'比较两种泥料')).toContainText('换个例子能否再有回应');
    await shot(page,'saved-'+width);
    expect(errors).toEqual([]);
  } finally { await close(); }
});

it('adds a long topic, renames and moves an overdue item without losing the original month', async () => {
  const {page,close,errors} = await workspace();
  try {
    await click(page,'加题');
    await ui(button(page,'预览调整')).toBeDisabled();
    await page.getByLabel('题目',{exact:true}).fill('杯'.repeat(187));
    await page.getByLabel('方向（选填）').fill('新方向');
    await shot(page,'add');
    await click(page,'预览调整');
    await ui(month(page)).toContainText('8 条 → 9 条');
    await click(page,'返回修改');
    await ui(page.getByLabel('题目',{exact:true})).toHaveValue('杯'.repeat(187));
    await click(page,'预览调整');
    await click(page,'确认调整');
    await ui(row(page,'新方向')).toContainText('杯'.repeat(187));
    await shot(page,'long');
    await edit(page,'错过的拉坯课');
    const select = page.getByLabel('提醒日',{exact:true});
    expect(await select.locator('option').evaluateAll(nodes=>nodes.map(n=>n.getAttribute('value')))).not.toContain('2026-12-26');
    await select.selectOption('2027-01-21');
    await page.getByLabel('题目',{exact:true}).fill('拉坯补课');
    await click(page,'预览调整');
    await click(page,'确认调整');
    await ui(row(page,'拉坯补课')).toContainText('1月21日');
    expect(await requests(page)).toHaveLength(2);
    expect(errors).toEqual([]);
  } finally { await close(); }
});

it.each(['take','tryNext','conflict','date','expire','replace'])('stops the entire swap after %s',async command=>{
  const {page,close} = await workspace();
  try {
    await exchange(page);
    await page.evaluate('window.scenario.'+command+'()');
    await click(page,'确认调整');
    await ui(month(page)).toContainText(/变化|更新/);
    if (command === 'take') {
      await ui(month(page)).toContainText('没有保存。「手捏茶杯」');
      await shot(page, 'conflict');
    }
    expect(await requests(page)).toEqual([]);
  } finally { await close(); }
});

it.each(['free','ended','old','full'])('prevents new slots in %s', async flag=>{
  const {page,close} = await workspace(flag);
  try {
    await ui(button(page,'加题')).toHaveCount(0);
    if(flag!=='full') await ui(button(page,'调整安排')).toHaveCount(0);
    else await ui(month(page)).toContainText('已满 200 条');
  } finally { await close(); }
});

it.each(['reject','lost','offline','slow'])('handles %s without a partial write',async mode=>{
  const {page,close} = await workspace('mode='+mode);
  try {
    await exchange(page);
    await click(page,'确认调整');
    if(mode==='reject'){
      await ui(month(page)).toContainText('未保存');
      await ui(row(page,'上釉试色')).toContainText('12月29日');
      return;
    }
    if(mode==='slow'){
      await page.keyboard.press('Escape');
      await page.keyboard.press('Escape');
      await ui(month(page)).toBeVisible();
      await page.evaluate('window.scenario.resume()');
    } else {
      await ui(month(page)).toContainText('还没查到');
      await click(page,'关闭');
      await click(page,'看整个月');
      await page.evaluate('window.scenario.unreadable=false');
      await click(page,'再次核对并重试');
    }
    await ui(row(page,'上釉试色')).toContainText('12月31日');
    const saved=await requests(page);
    expect(saved).toHaveLength(mode==='offline'?2:1);
    if(mode==='offline') expect(saved[0]).toEqual(saved[1]);
  } finally { await close(); }
});

it('recomputes the first occurrence and week heading when a direction starts in week 4', async () => {
  const {page,close} = await workspace();
  try {
    await click(page, '加题');
    await page.getByLabel('题目',{exact:true}).fill('第一次做小茶壶');
    await page.getByLabel('方向（选填）').fill('茶器设计');
    await page.getByLabel('提醒日',{exact:true}).selectOption('2027-01-20');
    await click(page, '预览调整');
    await click(page, '确认调整');
    await ui(row(page,'第一次做小茶壶')).toContainText('这个方向能否吸引人');
    await ui(month(page).locator('h4').last()).toContainText('试方向');
    await ui(row(page,'手作茶碗')).toContainText('换个例子能否再有回应');
  } finally { await close(); }
});

it('checks for a new trial after slow membership checks, immediately before submitting', async () => {
  const {page,close} = await workspace();
  try {
    await exchange(page);
    await page.evaluate('window.scenario.beforeSave=true');
    await click(page, '确认调整');
    await ui(month(page)).toContainText('有试验', {timeout:1500});
    expect(await requests(page)).toEqual([]);
  } finally { await close(); }
});

it('restores text after a conflicting add and focuses the editor and original trigger', async () => {
  const { page, close } = await workspace();
  try {
    await click(page,'加题');
    const text = '茶'.repeat(187);
    await page.getByLabel('题目',{exact:true}).fill(text);
    await page.getByLabel('方向（选填）').fill('新方向');
    await page.evaluate('window.scenario.conflict()');
    await click(page,'预览调整');
    await click(page,'加题');
    await ui(page.getByLabel('题目',{exact:true})).toHaveValue(text,{timeout:1000});
    await ui(page.getByLabel('方向（选填）')).toHaveValue('新方向');
    await ui(month(page).locator('h2')).toBeFocused();
    await click(page,'先不改');
    await ui(button(page,'加题')).toBeFocused();
    await edit(page,'手捏茶杯');
    await ui(month(page).locator('h2')).toBeFocused();
    await click(page,'先不改');
    await ui(row(page,'手捏茶杯').getByRole('button')).toBeFocused();
    expect(await requests(page)).toEqual([]);
  } finally { await close(); }
});

it.each(['lost','offline'])('retains the unconfirmed %s request across platform switches', async mode => {
  const {page,close} = await workspace('mode='+mode);
  try {
    await exchange(page);
    await click(page,'确认调整');
    await ui(month(page)).toContainText('还没查到');
    await click(page,'关闭');
    await ui(page.getByRole('alertdialog')).toHaveCount(0);
    await ui(month(page)).not.toBeVisible();
    await page.getByRole('group',{name:'看哪个平台'}).getByRole('button',{name:'Instagram'}).click();
    await click(page,'看整个月');
    await ui(button(page,'加题')).toHaveCount(0,{timeout:1000});
    await ui(month(page)).toContainText('保存结果待核对');
    await ui(month(page)).toContainText('手捏茶杯');
    await page.evaluate('window.scenario.unreadable=false');
    await click(page,'再次核对并重试');
    await ui(row(page,'上釉试色')).toContainText('12月31日');
    const sent=await requests(page);
    expect(sent).toHaveLength(mode==='lost'?1:2);
    if(mode==='offline') expect(sent[1]).toEqual(sent[0]);
  } finally { await close(); }
});

it.each(['preflight','saving'])('keeps the dialog open on delayed Escape during %s, even after Tab', async phase => {
  const { page, close } = await workspace(phase === 'saving' ? 'mode=slow' : '');
  try {
    await exchange(page);
    if (phase === 'preflight') await page.evaluate('window.scenario.hold=true');
    await click(page,'确认调整');
    await page.waitForFunction('!!window.scenario.resume');
    await ui(button(page, '关闭')).toBeDisabled();
    await page.mouse.click(8, 8);
    await ui(month(page)).toBeVisible();
    await ui(page.getByRole('alertdialog')).toHaveCount(0);
    // Chromium resets focus outside the modal after disabling the submit button.
    await page.waitForTimeout(500);
    for (const tab of [false, true]) {
      if (tab) await page.keyboard.press('Tab');
      await page.keyboard.press('Escape');
      await page.keyboard.press('Escape');
      await ui(month(page)).toBeVisible({ timeout: 800 });
      expect(await requests(page)).toHaveLength(phase === 'saving' ? 1 : 0);
    }
    await page.evaluate('window.scenario.resume()');
    await ui(row(page,'上釉试色')).toContainText('12月31日');
    expect(await requests(page)).toHaveLength(1);
  } finally { await close(); }
});

it.each(['before', 'after'])('cancels the write but preserves the preview when preflight resumes %s native close handling', async timing => {
  const { page, close } = await workspace();
  try {
    await exchange(page);
    await page.evaluate('window.scenario.hold=true');
    await click(page,'确认调整');
    await page.waitForFunction('!!window.scenario.resume');
    if (timing === 'before') {
      await page.evaluate("document.querySelector('dialog[open]').close();window.scenario.resume()");
      await ui(button(page, '继续编辑')).toBeFocused();
      await click(page, '继续编辑');
    } else {
      await page.evaluate("document.querySelector('dialog[open]').close()");
      await ui(month(page)).toBeVisible();
      await page.evaluate('window.scenario.resume()');
    }
    await ui(button(page, '确认调整')).toBeEnabled();
    await ui(month(page)).toContainText('互换这两条的提醒日');
    await click(page, '关闭');
    await click(page, '放弃修改');
    await click(page,'看整个月');
    await ui(row(page,'上釉试色')).toContainText('12月29日', { timeout: 1000 });
    expect(await requests(page)).toEqual([]);
  } finally { await close(); }
});

it.each(['focus','midnight'])('keeps typed text after a %s conflict without replaying', async mode => {
  const {page,close} = await workspace('mode=offline');
  try {
    const title = '茶'.repeat(187);
    await click(page,'加题');
    await page.getByLabel('题目',{exact:true}).fill(title);
    if (mode === 'focus') {
      await page.evaluate('window.scenario.conflict();window.scenario.refresh()');
      await ui(button(page,'预览调整')).toBeDisabled();
      await click(page,'先不改');
    } else {
      await click(page,'预览调整');
      await click(page,'确认调整');
      await ui(month(page)).toContainText('还没查到');
      await page.evaluate('window.scenario.date()');
      await click(page,'再次核对并重试');
    }
    await click(page,'加题');
    await ui(page.getByLabel('题目',{exact:true})).toHaveValue(title,{timeout:1000});
    expect(await requests(page)).toHaveLength(mode === 'focus' ? 0 : 1);
  } finally { await close(); }
});

it.each(['add', 'rename', 'move', 'preview'])('protects %s on close, Escape and backdrop without writing', async mode => {
  const { page, close, errors } = await workspace('', mode === 'preview' ? 1280 : 1440);
  try {
    const leave = page.getByRole('alertdialog', { name: '有未保存的修改' });
    const title = page.getByLabel('题目', { exact: true });
    const date = page.getByLabel('提醒日', { exact: true });
    if (mode === 'add' || mode === 'preview') await click(page, '加题');
    else await edit(page, '上釉试色');
    if (mode === 'move') await date.selectOption('2027-01-21');
    else await title.fill('新题目');
    if (mode === 'preview') await click(page, '预览调整');

    for (const action of ['close', 'escape', 'backdrop']) {
      if (action === 'close') await click(page, '关闭');
      if (action === 'escape') await page.keyboard.press('Escape');
      if (action === 'backdrop') await page.mouse.click(8, 8);
      await ui(leave).toBeVisible();
      await ui(button(page, '继续编辑')).toBeFocused();
      if (action === 'close') {
        await shot(page, 'leave-' + mode);
        await page.keyboard.press('Enter');
      } else if (action === 'escape') await page.keyboard.press('Escape');
      else await click(page, '继续编辑');
      await ui(leave).not.toBeVisible();
      await ui(month(page)).toBeVisible();
      if (mode === 'move') await ui(date).toHaveValue('2027-01-21');
      else if (mode === 'preview') await ui(month(page)).toContainText('新题目');
      else await ui(title).toHaveValue('新题目');
    }
    await click(page, '关闭');
    await click(page, '放弃修改');
    await ui(button(page, '看整个月')).toBeFocused();
    await click(page, '看整个月');
    await ui(row(page, '上釉试色')).toContainText('12月29日');
    await ui(month(page)).not.toContainText('新题目');
    expect(await requests(page)).toEqual([]);
    expect(errors).toEqual([]);
  } finally { await close(); }
}, 12000);

it('closes unchanged and reverted forms directly, including the default day of an overdue slot', async () => {
  const { page, close } = await workspace();
  try {
    await click(page, '加题');
    await click(page, '关闭');
    await ui(month(page)).not.toBeVisible();
    await click(page, '看整个月');
    await edit(page, '错过的拉坯课');
    await page.keyboard.press('Escape');
    await ui(month(page)).not.toBeVisible();
    await click(page, '看整个月');
    await edit(page, '上釉试色');
    const title = page.getByLabel('题目', { exact: true });
    await title.fill('改过');
    await title.fill('上釉试色');
    const date = page.getByLabel('提醒日', { exact: true });
    await date.selectOption('2027-01-21');
    await date.selectOption('2026-12-29');
    await page.mouse.click(8, 8);
    await ui(month(page)).not.toBeVisible();
    await ui(page.getByRole('alertdialog')).toHaveCount(0);
    expect(await requests(page)).toEqual([]);
  } finally { await close(); }
});


it('retains the edit through repeated Escape, held Escape and forced native dismissal', async () => {
  const { page, close, errors } = await workspace();
  try {
    await click(page, '加题');
    const title = page.getByLabel('题目', { exact: true });
    const prompt = page.getByRole('alertdialog', { name: '有未保存的修改' });
    await title.fill('手捏壶把');
    for (let i = 0; i < 10; i++) {
      await page.keyboard.press('Escape');
      if (i % 2 === 0) await ui(button(page, '继续编辑')).toBeFocused();
      else await ui(prompt).not.toBeVisible();
      await ui(title).toHaveValue('手捏壶把');
    }
    for (const showing of [true, false]) {
      for (let i = 0; i < 10; i++) await page.keyboard.down('Escape');
      await page.keyboard.up('Escape');
      if (showing) await ui(button(page, '继续编辑')).toBeFocused();
      else await ui(prompt).not.toBeVisible();
      await ui(title).toHaveValue('手捏壶把');
    }
    for (const prompted of [false, true]) {
      if (prompted) await click(page, '关闭');
      await page.evaluate(() => new Promise<void>(resolve => {
        const dialog = document.querySelector<HTMLDialogElement>('dialog[aria-label="四周计划"]')!;
        dialog.addEventListener('close', () => resolve(), { once: true });
        dialog.close();
      }));
      await ui(button(page, '继续编辑')).toBeFocused();
      await click(page, '继续编辑');
      await ui(month(page)).toBeVisible();
      await ui(title).toHaveValue('手捏壶把');
    }
    await click(page, '关闭');
    await click(page, '放弃修改');
    await click(page, '看整个月');
    await click(page, '加题');
    await ui(title).toHaveValue('');
    expect(await requests(page)).toEqual([]);
    expect(errors).toEqual([]);
  } finally { await close(); }
}, 15000);

it('keeps manual add unavailable before the shared first plan is confirmed', async () => {
  const { page, close, errors } = await openTab(browser, html, { width: 1440 });
  try {
    await page.goto(ORIGIN + '/app/workspace?mode=partialFirstPlan');
    await ui(page.locator('body')).toContainText('目标已经确认。再看看第一条选题和每周的安排。',{timeout:1000});
    await ui(button(page, '看整个月')).toHaveCount(0);
    await ui(button(page, '加题')).toHaveCount(0);
    expect(await requests(page)).toHaveLength(0);
    expect(errors).toEqual([]);
  } finally { await close(); }
});
