/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
import { chromium, expect as ui, type Browser } from '@playwright/test';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { buildWorkspacePage, openTab, ORIGIN } from '../__tests__/workspace-test-harness';

const businessId = 'fb5c6059-1d9d-4386-a513-9a29b7ab79e8';
const summary = { source: 'live', brands: [{ id: businessId, name: '陶艺', asOf: '2026-12-27', works: [],
  platforms: ['instagram','youtube'].map(platform => ({ platform, name: '陶艺', fans: 300, weekNewFans: null, handle: null, readOn: null })) }] };
const client = `
  const params = new URLSearchParams(location.search);
  const six = params.has('fixed') || params.has('six');
  const businessId = '${businessId}', day = six?'2026-12-15':'2026-12-27', slotId = '40000000-0000-4000-a000-000000000000';
  const status = window.planDemo = { calls: [], gone: '' };
  const facts = { businessId, today: day, asOf: day + 'T06:00:00Z', goals: [{id:crypto.randomUUID(),version:1,platform:'instagram',
      weeks:[1,1,1,1],source:'suggested',positioningVersionId:null,confirmedAt:day+'T06:00:00Z'}], tries: [], lessons: [],
    connections: [], publications: [], waiting: [], undated: [], days: [], daysFrom: day,
    stage:{id:'20000000-0000-4000-a000-000000000000',revision:1,planRevision:1,number:1,startsOn:day,timeZone:'UTC'},
    slots: [{ id:slotId, title:'选一只杯子', plannedOn:day, state:'open', direction:'陶艺', revision:1,
      platforms:['instagram'], workItemId:null }] };

  if(six) facts.stage.startsOn='2026-12-01';
  facts.planActorId = 'u1';
  trpc.growth.summary.useQuery = () => answer(facts);
  for (const op of ['startWork','saveSlots','acceptGoals']) trpc.growth[op] = {useMutation:()=>({})};
  const initial = {...facts.slots[0],slotId,workId:null,reminderEnabled:true};
  delete initial.id; delete initial.workItemId;
  const basis = {businessId,stageId:facts.stage.id,today:day,zone:'UTC',revision:1,planRevision:1};
  const changeId=crypto.randomUUID();
  let slots=[initial], lastChange=null;
  if(six) {
    const fixed=params.has('fixed')?1:-1;
    const titles=['开头先拍切面','客人故事','定价透明','过程揭秘','再谈定价','第二个故事'];
    slots=titles.map((title,i)=>({...initial,title,direction:titles[i%3],slotId:crypto.randomUUID(),
      ...(i===fixed?{platforms:['youtube'],publications:[{platform:'youtube',simulated:false,status:'preparing'}]}:{}),
      state:i===fixed?'taken':'open',workId:i===fixed?crypto.randomUUID():null,plannedOn:'2026-12-'+(16+2*i)}));
  }
  const applyChange=c=>{
    const row=slots.find(s=>s.slotId===c.slotId)??initial;
    return {...row,slotId:c.slotId,...c.slot,...(c.op==='skip'?{state:'skipped',reminderEnabled:false}:{})};
  };
  trpc.useUtils=()=>({growth:{summary:{invalidate:async()=>status.calls.push('refresh')}},client:{growth:{
    planCalendar:{query:async()=>({...basis,lastChange,slots:(status.read=slots).map(s=>({...s,
      reason:s.workId?'reminder_only':s.state==='skipped'?'skipped':null,effective:s.reminderEnabled})),
      goals:['instagram','youtube'].map(platform=>({platform,weeks:[1,1,1,1],ready:true,version:1})),
      days:Array.from({length:28},(_,i)=>{
        const date=new Date(Date.parse(facts.stage.startsOn)+86400000*i);
        const day=date.toISOString().slice(0,10);
        const active=slots.filter(s=>s.plannedOn===day&&s.state!=='skipped');
        return {day,weekend:[0,6].includes(date.getUTCDay()),commitments:active.length,
          reminders:active.filter(s=>s.reminderEnabled).length,platforms:[...new Set(active.flatMap(s=>s.platforms))]};
      })})},
    planPreview:{mutate:async input=>({...basis,previewHash:'a'.repeat(64),goals:[],reminder:null,trials:[],
      undoOf:input.undoOf??null,changes:input.undoOf?[{...initial,remove:false},{...slots[1],state:'removed',remove:true}]:
        (status.reviewed=input.changes).map(c=>({...applyChange(c),remove:false}))})},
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
      if(six) slots=slots.map(s=>{
        const c=input.changes.find(c=>c.slotId===s.slotId);
        return c?applyChange(c):s;
      });
      else slots=input.undoOf?[initial]:input.changes.map(applyChange);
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

it.each([1440,1280])('matches the fixed-work preview, retry and calendar at %i', async width => {
  const { page, close, errors } = await openTab(browser, html, { summary, width });
  const dialog = page.getByRole('dialog', {name:'四周计划'});
  const click = (name:string) => dialog.getByRole('button', {name,exact:true}).click({timeout:4000});
  try {
    await page.goto(base+'?fixed');
    await page.getByText('看整个月', {exact:true}).click();
    await dialog.getByText('按剩下的时间重排').click();
    await ui(dialog.getByRole('listitem').filter({hasText:'已接手，只能改提醒'})).toContainText('客人故事');
    const keptSummary = dialog.getByText('保持原样的 1 条');
    await keptSummary.click();
    const kept = await keptSummary.locator('..').getByRole('paragraph').innerText();
    const original = await page.evaluate<Array<{slotId:string; title:string; direction:string}>>('planDemo.read');
    await ui(dialog).toContainText('12月16日、12月22日、12月24日');
    await click('预览每周 2 条');
    await ui(dialog).toContainText('整月重排 · 每周 2 条');
    await ui(dialog.getByText('已跳过，不再提醒',{exact:true})).toHaveCount(2);
    const previewSummary = dialog.getByText('这次不补排 1 条 · 查看原因');
    await previewSummary.click();
    const preview = await previewSummary.locator('..').getByRole('paragraph').innerText();
    expect({kept,preview}).toEqual({kept:'客人故事 · 已接手',preview:'客人故事 · 已接手'});
    const reviewed = await page.evaluate('planDemo.reviewed');
    expect(reviewed).toEqual([
      ...[2,3].map(i=>({op:'edit',slotId:original[i].slotId,revision:1,slot:{
        title:original[i].title,direction:original[i].direction,platforms:['instagram'],reminderEnabled:true,
        plannedOn:'2026-12-'+(18+2*i),
      }})),
      ...[4,5].map(i=>({op:'skip',slotId:original[i].slotId,revision:1})),
    ]);
    expect(await page.evaluate('planDemo.calls')).toEqual([]);
    await page.evaluate('planDemo.offline=true');
    await click('确认调整');
    await ui(dialog).toContainText('暂时无法核对');
    await page.evaluate('planDemo.offline=false');
    await click('核对保存结果');
    await click('返回查看最新安排');
    expect(await page.evaluate('planDemo.read')).toEqual(original);
    await click('确认调整');
    await ui(dialog).toContainText('已保存');
    const sent = await page.evaluate<Array<{changes:unknown[]}>>('planDemo.sent');
    expect(sent).toEqual([sent[0],sent[0]]);
    expect(sent[0].changes).toEqual(reviewed);
    expect(await page.evaluate('planDemo.read')).toEqual([
      original[0],original[1],{...original[2],plannedOn:'2026-12-22'},{...original[3],plannedOn:'2026-12-24'},
      ...[4,5].map(i=>({...original[i],state:'skipped',reminderEnabled:false})),
    ]);
    expect(errors).toEqual([]);
  } finally { await close(); }
},30000);
