/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
import { chromium, expect as ui, type Browser } from '@playwright/test';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { buildWorkspacePage, openTab, ORIGIN } from '../__tests__/workspace-test-harness';

const id = (n: number) => '40000000-0000-4000-a000-' + String(n).padStart(12, '0');
const summary = { source: 'live', brands: [{ id: id(1), name: '陶艺', asOf: '2026-12-27', works: [],
  platforms: ['instagram', 'youtube'].map(platform => ({ platform, name: '陶艺', fans: 30, weekNewFans: null, handle: null, readOn: null })) }] };
const client = `
  const businessId = '${id(1)}', day = '2026-12-27', slotId = '${id(2)}', workItemId = '${id(3)}';
  const make = (id, revision, hour, simulated=false) => ({ id, revision, workItemId, platform:'instagram',
    state:'published', simulated, publishedAt:day+'T'+hour+':00:00Z' });
  const old = make('${id(4)}', 3, '08', !!sessionStorage.mixed), latest = make('${id(5)}', 7, '13');
  const other = {...make('${id(6)}', 9, '12'), workItemId:'${id(7)}'};
  const publications = [latest, other, old];
  const tries = JSON.parse(sessionStorage.tries || '[]');
  const facts = { businessId, today: day, asOf:day+'T16:00:00Z', goals:[], connections:[], waiting:[], undated:[],
    days:[], daysFrom:day, lessons:[], independentWorks:[], dayActorId:'u1', reviewAvailable:true,
    stage:{ id:'${id(8)}',revision:1,planRevision:1,number:1,startsOn:day,timeZone:'UTC' },
    slots:[{ id:slotId, title:'拉坯', plannedOn:day, state:'taken', direction:'陶艺', revision:1, platforms:['instagram'], workItemId }] };
  if (sessionStorage.long) facts.slots.push({...facts.slots[0],id:'${id(9)}',title:'下一个',state:'open',workItemId:null});
  const decisions = window.decisions = [];
  let refresh;
  trpc.growth.summary.useQuery=()=>{
    const [tick,set]=useSummaryState(1);
    refresh=()=>set(n=>n+1);
    window.refreshFacts=()=>{facts.asOf=day+'T16:01:00Z';refresh();};
    return {...answer({...facts,tries:[...tries],publications:sessionStorage.long ? [latest,...Array.from({length:199},(_,i)=>({...other,id:'old-'+i}))] : [...publications]}),dataUpdatedAt:tick};
  };
  trpc.opc.library.useQuery=()=>answer({businesses:[{businessId,accounts:[{items:[{workItemId,title:'拉坯'}]}]}]});
  for (const op of ['saveSlots','acceptGoals']) trpc.growth[op]={useMutation:()=>({})};
  let resultsUpdatedAt = 1;
  trpc.growth.reviewResults={useQuery:({publicationIds})=>({
    dataUpdatedAt: resultsUpdatedAt,
    refetch: async () => { resultsUpdatedAt++; refresh(); },
    ...answer(publications.filter(p=>publicationIds.includes(p.id)).map(p=>({
    id:p.id,revision:p.revision,platform:p.platform,manual:true,reach:p===old?123:987,comments:3,shares:1,
    interactions:11,rate:0.1,includesSaves:true,day7:null,samples:1,place:null,suggestion:'opening',attempt:null
  })))})};
  trpc.growth.simulationReceipt={useQuery:({publicationId})=>answer({contentVersion:publicationId===old.id?3:7,copyVersion:1})};
  trpc.growth.decideReview={useMutation:()=>({mutateAsync:async p=>{
    decisions.push(p);
    tries.push({id:crypto.randomUUID(),publicationId:p.publicationId,platform:'instagram',revision:1,state:p.decision,sourceDeleted:false});
    sessionStorage.tries=JSON.stringify(tries);
  }})};
  const today=async()=>{
    const tasks=[old,latest].map((p,i)=>{
      const done=!!sessionStorage.delivery || tries.some(t=>t.publicationId===p.id);
      return {taskKey:p.id,publicationId:p.id,stageId:facts.stage.id,revision:1,slotId,workId:workItemId,
        platforms:['instagram'],label:i?'下午那条':'早上那条',node:sessionStorage.delivery?'publish':'review',
        simulated:p.simulated,canvasReceipt:false,status:done?'done':'await_review',occurredAt:done?facts.asOf:null,
        auto:'P1',manual:null,reason:'soon',remaining:1,dueOn:null};
    });
    const count=sim=>{const rows=tasks.filter(t=>t.simulated===sim);return [rows.length,rows.filter(t=>t.status==='done').length]};
    return {businessId,day,zone:'UTC',recorded:true,global:count(false),selected:count(false),simulated:count(true),tasks};
  };
  trpc.useUtils=()=>({client:{growth:{publications:{query:async p=>{
    if(p.businessId!==businessId || p.cursor!=='old-198')throw Error('wrong history cursor');
    return {rows:[old],nextCursor:null};
  }},today:{query:today},dayApply:{mutate:async p=>({day,op:p.op})}}},
    growth:{summary:{invalidate:async()=>refresh()}}});
`;
let browser: Browser;
let html: string;
beforeAll(async () => {
  html = await buildWorkspacePage(client);
  browser = await chromium.launch();
}, 60000);
afterAll(async () => { await browser?.close(); });
const base = ORIGIN + '/app/workspace';
const review = base + '?tab=review&platform=instagram&slot=' + id(2);

it.each([false,true])('reviews only the earlier task and reopens its saved decision (simulation %s)', async mixed => {
  const { page, close, errors } = await openTab(browser, html, { summary });
  try {
    if (mixed) await page.addInitScript(() => { sessionStorage.mixed = '1'; });
    await page.goto(base);
    const tasks = page.getByRole('region', { name: '今日任务' });
    const early = tasks.locator('li').filter({ hasText: '早上那条' });
    const late = tasks.locator('li').filter({ hasText: '下午那条' });
    const dialog = page.getByRole('dialog');
    const evidence = mixed ? '模拟回执 · 正文第 3 版' : '123累计播放';
    await early.getByText('做复盘').click();
    await ui(dialog).toContainText(evidence);
    await page.reload();
    await ui(dialog).toContainText(evidence);
    await page.goBack();
    await ui(early).toContainText('做复盘');
    await page.goForward();
    await ui(dialog).toContainText(evidence);
    await dialog.getByRole('button', { name: 'YouTube' }).click();
    await ui(page).toHaveURL(/platform=youtube/);
    await ui(dialog).toContainText('这条发布记录不可用');
    await dialog.getByRole('button', { name: 'Instagram' }).click();
    await ui(dialog).toContainText(evidence);
    await dialog.getByText('先不试', {exact:true}).click();
    await ui(dialog).toContainText('原计划保持不变');
    expect(await page.evaluate('decisions')).toMatchObject([{publicationId:id(4),expectedPublicationRevision:3,decision:'rejected'}]);
    await page.goBack();
    await ui(early).toContainText('已完成');
    await ui(late).toContainText('已发待复盘');
    await early.getByText('查看记录').click();
    await ui(dialog).toContainText('原计划保持不变');
    await ui(dialog).toContainText(evidence);
    await page.goto(review);
    await ui(dialog).toContainText('987 次播放');
    await ui(dialog).not.toContainText('原计划保持不变');
    expect(errors).toEqual([]);
  } finally { await close(); }
}, 30000);

it('never substitutes the latest publication for an invalid, removed or unrelated id', async () => {
  const { page, close, errors } = await openTab(browser, html, { summary });
  try {
    for (const value of ['', 'bad', id(6), id(99), id(4) + '&business=' + id(99)]) {
      await page.goto(review + '&publicationId=' + value);
      const dialog = page.getByRole('dialog');
      await ui(dialog).toContainText('这条发布记录不可用');
      await ui(dialog.getByText('先不试')).toHaveCount(0);
      await ui(dialog).not.toContainText('987 次播放');
    }
    expect(errors).toEqual([]);
  } finally { await close(); }
}, 20000);

it('resolves an earlier publication past the first 200 records for the same brand', async () => {
  const { page, close, errors } = await openTab(browser, html, { summary });
  try {
    await page.addInitScript(() => { sessionStorage.long = '1'; });
    await page.goto(base);
    await page.locator('li').filter({ hasText: '早上那条' }).getByText('做复盘').click();
    const dialog = page.getByRole('dialog');
    await ui(dialog).toContainText('123累计播放');
    await dialog.getByText('换一处试').click();
    const choice = dialog.getByRole('radio').nth(1);
    await choice.check();
    await page.evaluate('window.refreshFacts()');
    await ui(choice).toBeChecked();
    expect(errors).toEqual([]);
  } finally { await close(); }
});

it('identifies the exact earlier real receipt from a completed publication task', async () => {
  const { page, close, errors } = await openTab(browser, html, { summary });
  try {
    await page.addInitScript(() => { sessionStorage.delivery = '1'; });
    await page.goto(base);
    await page.locator('li').filter({ hasText: '早上那条' }).getByText('查看记录').click();
    const dialog = page.getByRole('dialog');
    await ui(dialog).toContainText('已发布');
    await ui(dialog).toContainText(id(4).slice(-8));
    await ui(dialog).not.toContainText(id(5).slice(-8));
    expect(errors).toEqual([]);
  } finally { await close(); }
});

it('keeps the simulated receipt and its review distinct from a later actual publication', async () => {
  const { page, close, errors } = await openTab(browser, html, { summary });
  try {
    await page.addInitScript(() => { sessionStorage.delivery = sessionStorage.mixed = '1'; });
    await page.goto(base);
    await page.locator('li').filter({ hasText: '早上那条' }).getByText('查看记录').click();
    const dialog = page.getByRole('dialog');
    await ui(page).toHaveURL(/tab=schedule/);
    await ui(dialog).toContainText('模拟回执 · 正文第 3 版');
    await dialog.getByText('看复盘').click();
    await ui(dialog).toContainText('模拟回执 · 正文第 3 版');
    await ui(dialog).toContainText('先不试');
    expect(errors).toEqual([]);
  } finally { await close(); }
});
