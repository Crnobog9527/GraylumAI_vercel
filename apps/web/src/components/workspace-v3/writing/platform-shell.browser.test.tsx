/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
import { chromium, expect as ui, type Browser } from '@playwright/test';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { buildWorkspacePage, openTab, ORIGIN } from '../__tests__/workspace-test-harness';

const id = '5a000000-0000-4000-8000-000000000001';
const brand = { id, name: '花园', asOf: '2026-12-26', works: [],
  platforms: ['x','tiktok'].map(platform => ({ platform, name:'花园', handle:null, fans:10, weekNewFans:null, readOn:null })) };
const summary = { source:'live', brands:[brand, { ...brand, name:'阳台', id:id.slice(0,-1)+'2' }] };
const base = ORIGIN + '/app/workspace?business=' + id + '&platform=all&tab=';
let browser: Browser;
let html: string;
beforeAll(async () => {
  html = await buildWorkspacePage(`
    const query = fn => ({useQuery: input => answer(fn(input))});
    const mutation = mutateAsync => ({ useMutation: () => ({ mutateAsync }) });
    if (sessionStorage.expired) trpc.user.getEntitlements = query(() => ({level:'free'}));
    const businessId = '${id}';
    if (sessionStorage.missing) trpc.opc.businesses = query(() => [
      {businessId,currentSourceVersionId:'version',drafts:[{draftId:'draft'}]}
    ]);
    const slots = () => [
      {id:'old',title:'旧作品',platforms:['x'],plannedOn:'2026-12-26',state:'taken',workItemId:'old'},
      {id:'first',title:sessionStorage.long || '种薄荷',platforms:sessionStorage.missing ? ['x','tiktok'] : ['x'],
       plannedOn:'2026-12-27',state:sessionStorage.work ? 'taken' : 'open',workItemId:sessionStorage.work || null}
    ];
    const facts = () => ({businessId, today:'2026-12-26',stage:{id:'stage',revision:1,planRevision:1,timeZone:'Asia/Shanghai',number:1,startsOn:'2026-12-26',endsOn:'2027-01-22'},
      goals:[{platform:'x',weeks:[100,200,300,400]}], primaryPlatform:'x', days:[],undated:[],waiting:[],lessons:[],
      publications:[],tries:[],connections:[],slots:slots()});
    let update;
    trpc.growth.summary.useQuery = () => {
      const [value, set] = useSummaryState(facts);
      update = () => set(facts());
      return answer(value);
    };
    trpc.useUtils = () => ({growth:{
      summary:{invalidate:async () => update()},
      canvas:{fetch:async key => canvas(key)},
      canvasPreview:{fetch:async work => ({...work,originalTitle:slots()[1].title,previewHash:'hash',targets:[]})}
    }});
    trpc.growth.startWork = trpc.growth.changeWorkBasis = trpc.growth.requestCancellation =
      trpc.growth.schedulePreview = trpc.growth.scheduleSave = trpc.growth.confirmLegacyWork = mutation(async () => ({}));
    trpc.growth.createCanvas = mutation(async () => {
      sessionStorage.work = 'new';
      return {workItemId:'new'};
    });
    trpc.growth.changeCanvas = mutation(async command => command.op === 'derive' ? {workItemId:'new'} : {});
    trpc.growth.previewLegacyWork = query(() => ({mapped:true}));
    const canvas = ({workItemId}) => ({
      businessId,workItemId,title:workItemId === 'new' ? '新作品' : '旧作品',originalTitle:'原题',primary:'x',form:'article',
      view:{workItemId,targets:[{platform:'x',targetId:'x',form:'article',version:1,state:'draft'}],manifestRevision:1},
      shared:null,choices:[],details:[{targetId:'x',targetRevision:1,selectedId:'v1',media:[],
        content:{title:'短标题',description:'简介',body:'原文',assets:[],manual:[],outdated:[]}}]
    });
    trpc.growth.canvas = query(canvas);
    trpc.growth.scheduleRead = query(input => {
      if (input.workItemId) window.draftKey = input;
      const rows = ['x','youtube'].map((platform,i) => ({
        targetId:platform,platform,active:true,oldZone:'Asia/Shanghai',oldOverrides:{description:i?'长片介绍':'短帖介绍'},
        oldSchedule:{day:'2026-12-31',time:i?'17:23':'16:42',offset:480},oldSource:{title:'旧作品'},missing:[],conflicts:[]
      }));
      return {events:[],works:[],rows:input.workItemId === 'old' ? rows : [],zone:'Asia/Shanghai',today:'2026-12-26'};
    });
  `, undefined, true, true);
  browser = await chromium.launch();
}, 60000);
afterAll(async () => { await browser?.close(); });

it('R1 protects a platform edit across shell navigation and browser back', async () => {
  const { page, errors, close } = await openTab(browser, html, { summary });
  page.setDefaultTimeout(4000);
  try {
    await page.goto(base + 'topics&slot=first');
    await page.locator('[aria-label="今天的安排"]').getByText('旧作品').click();
    const body = page.getByRole('textbox', {name:'正文',exact:true});
    await body.fill('手写修改');
    const url = page.url();
    let prompts = 0;
    let accept = false;
    page.on('dialog', async dialog => {
      prompts++;
      if (accept) await dialog.accept();
      else await dialog.dismiss();
    });
    const filter = page.getByRole('group',{name:'看哪个平台'}).getByRole('button',{name:'X',exact:true});
    await filter.click();
    expect(prompts).toBe(1);
    await page.getByRole('navigation',{name:'账号页面'}).locator('a[href*="tab=topics"]').click();
    await page.locator('[aria-label="这周的安排"] button').first().click();
    await page.locator('[data-brand-button]:visible').first().click();
    await page.getByRole('dialog').getByText('阳台').click();
    expect(prompts).toBe(4);
    await page.keyboard.press('Escape');
    await ui(page.getByRole('dialog')).toHaveCount(0);
    expect(prompts).toBe(4);
    await ui(body).toHaveValue('手写修改');
    const length = await page.evaluate(() => history.length);
    await page.evaluate(() => history.back());
    await ui.poll(() => prompts).toBe(5);
    await ui(page).toHaveURL(url);
    expect(await page.evaluate(() => history.length)).toBe(length);
    await ui(body).toHaveValue('手写修改');
    const globalNav = page.getByRole('navigation',{name:'全局导航'});
    await globalNav.getByRole('link',{name:'对话'}).click();
    await globalNav.getByRole('link',{name:'资料库'}).click();
    await ui(body).toHaveValue('手写修改');
    expect(prompts).toBe(7);
    accept = true;
    await page.getByRole('button',{name:'返回作品',exact:true}).click();
    expect(prompts).toBe(8);
    await ui(body).toHaveCount(0);
    expect(errors).toEqual([]);
  } finally { await close(); }
}, 25000);

it('R3 opens the created work after the plan refresh and on reload', async () => {
  const { page, errors, close } = await openTab(browser, html, { summary });
  page.setDefaultTimeout(4000);
  try {
    await page.goto(base + 'topics&slot=first');
    await page.getByText('核对开作依据').click();
    await page.getByText('确认开作').click();
    await ui(page).toHaveURL(/tab=works.*slot=first/);
    const title = page.getByRole('heading', {name:'新作品'});
    await ui(title).toBeVisible();
    await page.reload();
    await ui(title).toBeVisible();
    expect(errors).toEqual([]);
  } finally { await close(); }
}, 20000);

it('R4 names the missing platform before starting a multi-platform work', async () => {
  const { page, close } = await openTab(browser, html, { summary });
  try {
    await page.addInitScript(() => { sessionStorage.missing = '1'; });
    await page.goto(base + 'topics&slot=first');
    await ui(page.getByText(/TikTok.*未设目标/)).toBeVisible();
    await ui(page.getByText('核对开作依据')).toBeDisabled();
    await page.getByText('去设目标').click();
    await ui(page).toHaveURL(/tab=goals.*platform=tiktok/);
    await ui(page.locator('#stopped')).toHaveCount(0);
    await ui(page.getByRole('button',{name:'设置 TikTok 目标'})).toBeVisible();
  } finally { await close(); }
}, 15000);

it('R2 opens the calendar editor for this exact work and planned date', async () => {
  const { page, close } = await openTab(browser, html, { summary });
  page.setDefaultTimeout(3000);
  try {
    await page.goto(base + 'works&slot=old');
    await page.getByRole('button',{name:'日历草案'}).click();
    const dialog = page.getByRole('dialog',{name:'日历草案'});
    await ui(dialog).toContainText(/X.*16:42.*短帖介绍.*YouTube.*17:23.*长片介绍/s);
    expect(await page.evaluate('window.draftKey')).toMatchObject({
      businessId:id, workItemId:'old', simulation:true, from:'2026-12-26', to:'2026-12-27',
    });
  } finally { await close(); }
}, 15000);

it('R5 preserves the long topic but starts with a valid editable title', async () => {
  const { page, close } = await openTab(browser, html, { summary });
  const long = '题'.repeat(159) + '🌱' + '叶'.repeat(26);
  try {
    await page.addInitScript(value => { sessionStorage.long = value; }, long);
    await page.goto(base + 'topics&slot=first');
    await ui(page.getByText(long)).toBeVisible();
    await ui(page.getByLabel('作品短标题')).toHaveValue('题'.repeat(159));
    await ui(page.getByText('核对开作依据')).toBeEnabled();
    await page.getByText('核对开作依据').click();
    await ui(page.getByText(long)).toBeVisible();
  } finally { await close(); }
}, 15000);

it.each([['copy','复制选题'],['angle','换角度']])('R8 shows the source and action on the %s child', async (action,label) => {
  const { page, errors, close } = await openTab(browser, html, { summary });
  page.setDefaultTimeout(3500);
  try {
    await page.goto(base + 'works&slot=old');
    await page.getByText('复制、换角度或拆题').click();
    await page.getByLabel('新作品来源').selectOption(action);
    await page.getByLabel('新作品标题').fill('新作品');
    await page.getByText('核对新选题').click();
    await page.getByText('确认另建 X 作品').click();
    await page.getByText('进入新作品').click();
    await ui(page.getByRole('heading',{name:'新作品'})).toBeVisible();
    const source = page.getByText('来源《旧作品》 · ' + label);
    await ui(source).toBeVisible();
    await page.getByText('刷新画布').click();
    await ui(page.getByText('已读取最新版本。')).toBeVisible();
    await ui(source).toBeVisible();
    await page.getByRole('button',{name:'返回作品',exact:true}).click();
    await ui(page.getByRole('heading',{name:'旧作品'})).toBeVisible();
    await ui(source).toHaveCount(0);
    expect(errors).toEqual([]);
  } finally { await close(); }
}, 15000);

it('R2 keeps the existing draft read-only for an expired membership', async () => {
  const { page, close, errors } = await openTab(browser, html, { summary });
  try {
    await page.addInitScript(() => { sessionStorage.expired = '1'; });
    await page.goto(base + 'works&slot=old');
    await page.getByRole('button',{name:'日历草案'}).click({timeout:3500});
    const dialog = page.getByRole('dialog',{name:'日历草案'});
    await ui(dialog).toContainText('短帖介绍');
    await ui(dialog.getByRole('checkbox')).toHaveCount(0);
    await ui(dialog.getByRole('button',{name:'预览修改'})).toHaveCount(0);
    expect(errors).toEqual([]);
  } finally { await close(); }
}, 15000);
