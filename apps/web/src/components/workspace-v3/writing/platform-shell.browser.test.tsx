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
const fixture = `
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
      scheduleRead:{invalidate:async () => update()},
      canvas:{fetch:async key => canvas(key)},
      canvasPreview:{fetch:async work => ({...work,originalTitle:slots()[1].title,previewHash:'hash',targets:[]})}
    }});
    trpc.growth.startWork = trpc.growth.changeWorkBasis = trpc.growth.requestCancellation =
      trpc.growth.confirmLegacyWork = mutation(async () => ({}));
    trpc.growth.createCanvas = mutation(async () => {
      sessionStorage.work = 'new';
      return {workItemId:'new'};
    });
    trpc.growth.changeCanvas = mutation(async command => {
      if (command.op === 'confirm') {
        window.direct = (window.direct || 0) + 1;
        if (sessionStorage.scenario === 'race') {
          sessionStorage.scenario = 'active';
          throw Error('GROWTH_VERSION_CONFLICT');
        }
      }
      return command.op === 'derive' ? {workItemId:'new'} : {};
    });
    trpc.growth.previewLegacyWork = query(() => ({mapped:true}));
    const canvas = ({workItemId}) => ({
      businessId,workItemId,title:workItemId === 'new' ? '新作品' : '旧作品',originalTitle:'原题',primary:'x',form:'article',
      view:{workItemId,targets:[{platform:'x',targetId:'x',form:'article',version:1,state:'draft',
        confirmation:sessionStorage.scenario ? {targetId:'x',selectedId:'v1',targetRevision:1,batch:1} : null}],manifestRevision:1},
      shared:null,choices:[],details:[{targetId:'x',targetRevision:1,selectedId:'v1',media:[],final:!!sessionStorage.scenario,
        content:{title:'短标题',description:'简介',body:'原文',assets:[],manual:[],outdated:[]}}]
    });
    trpc.growth.canvas = query(canvas);
    trpc.growth.schedulePreview = mutation(async input => ({
      previewHash:'hash',rows:input.changes.map(c => ({...c,platform:'x',active:true,selected:true,oldSchedule:null,oldOverrides:{},oldSource:{}}))
    }));
    trpc.growth.scheduleSave = mutation(async input => {
      if (input.changes.length !== 1 || input.changes[0].targetId !== 'x' || input.changes[0].action !== 'discard') throw Error();
      sessionStorage.scenario = 'discarded';
      return {workItemId:input.workItemId};
    });
    trpc.growth.scheduleRead = {useQuery(input) {
      if (input.workItemId) window.draftKey = input;
      const rows = ['x','youtube'].map((platform,i) => ({
        targetId:platform,platform,active:i === 1 || !['discarded','race','other'].includes(sessionStorage.scenario),
        source:{title:'旧作品',description:'介绍'},
        revision:1,token:platform,manifestRevision:1,oldZone:'Asia/Shanghai',oldOverrides:{description:i?'长片介绍':'短帖介绍'},
        oldSchedule:{day:'2026-12-31',time:i?'17:23':'16:42',offset:480},oldSource:{title:'旧作品'},missing:[],conflicts:[]
      }));
      const data = {events:[],works:[],rows:input.workItemId === 'old' ? rows : [],zone:'Asia/Shanghai',today:'2026-12-26'};
      return {...answer(data),isError:sessionStorage.scenario === 'error',refetch:async () => update()};
    }};
  `;
beforeAll(async () => {
  html = await buildWorkspacePage(fixture, undefined, true, true);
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

it.each([0, 2])('R1 clears the editor when accepting Back after %i cancellations and supports Forward', async cancels => {
  const { page, close, errors } = await openTab(browser, html, { summary });
  page.setDefaultTimeout(3500);
  try {
    await page.goto(base + 'topics&slot=first');
    await page.getByRole('navigation',{name:'账号页面'}).locator('a[href*="tab=works"]').click();
    const directory = page.url();
    const main = page.getByRole('main');
    const entry = main.getByRole('button',{name:/旧作品/});
    await entry.click();
    const work = page.url();
    const editor = page.getByRole('region',{name:'平台制作画布'});
    const body = editor.getByRole('textbox',{name:'正文',exact:true});
    await body.fill('不保留的修改');
    let prompts = 0;
    page.on('dialog', async dialog => {
      if (++prompts <= cancels) await dialog.dismiss();
      else await dialog.accept();
    });
    for (let i = 1; i <= cancels; i++) {
      await page.evaluate(() => history.back());
      await ui.poll(() => prompts).toBe(i);
      await ui(page).toHaveURL(work);
      await ui(body).toHaveValue('不保留的修改');
    }
    await page.evaluate(() => history.back());
    await ui.poll(() => prompts).toBe(cancels + 1);
    await ui(page).toHaveURL(directory);
    await ui(editor).toHaveCount(0);
    await ui(entry).toBeVisible();
    await page.evaluate(() => history.forward());
    await ui(body).toHaveValue('原文');
    await page.evaluate(() => history.back());
    await ui(entry).toBeVisible();
    await entry.click();
    await ui(body).toHaveValue('原文');
    await page.evaluate(() => history.back());
    await ui(entry).toBeVisible();
    expect(prompts).toBe(cancels + 1);
    expect(errors).toEqual([]);
  } finally { await close(); }
}, 20000);

it('R1 guards Forward and discards only on acceptance', async () => {
  const { page, close, errors } = await openTab(browser, html, { summary });
  page.setDefaultTimeout(3500);
  try {
    await page.goto(base + 'works&slot=old');
    await page.getByRole('navigation',{name:'账号页面'}).locator('a[href*="tab=topics"]').click();
    const topics = page.url();
    await page.evaluate(() => history.back());
    const body = page.getByRole('textbox',{name:'正文',exact:true});
    await body.fill('前进取消保留');
    const work = page.url();
    let prompts = 0;
    page.on('dialog', async dialog => {
      if (++prompts === 1) await dialog.dismiss();
      else await dialog.accept();
    });
    await page.evaluate(() => history.forward());
    await ui.poll(() => prompts).toBe(1);
    await ui(page).toHaveURL(work);
    await ui(body).toHaveValue('前进取消保留');
    await page.evaluate(() => history.forward());
    await ui.poll(() => prompts).toBe(2);
    await ui(page).toHaveURL(topics);
    await ui(body).toHaveCount(0);
    await page.evaluate(() => history.back());
    await ui(body).toHaveValue('原文');
    expect(prompts).toBe(2);
    expect(errors).toEqual([]);
  } finally { await close(); }
}, 20000);

const draftHint = '这个平台有日历草案，请在草案里确认模拟，或放弃草案后再提交';
it('G5 uses the same active calendar draft and restores direct submission after discard', async () => {
  const { page, close, errors } = await openTab(browser, html, { summary });
  page.setDefaultTimeout(3500);
  try {
    await page.addInitScript(() => { sessionStorage.scenario = 'active'; });
    await page.goto(base + 'works&slot=old');
    const submit = page.getByRole('button',{name:'核对模拟提交'});
    await ui(page.getByText(draftHint)).toBeVisible();
    await ui(page.getByText('可模拟提交')).toHaveCount(0);
    await ui(submit).toHaveCount(0);
    await page.getByRole('button',{name:'日历草案'}).click();
    const dialog = page.getByRole('dialog',{name:'日历草案'});
    await ui(dialog).toContainText('短帖介绍');
    await dialog.getByRole('checkbox',{name:'X',exact:true}).check();
    await dialog.getByLabel('放弃这份草案，保留原稿和任务').check();
    await dialog.getByText('预览修改').click();
    await dialog.getByText('确认保存草案').click();
    await ui(dialog).toHaveCount(0);
    await ui(page.getByText(draftHint)).toHaveCount(0);
    await submit.click();
    await page.getByRole('button',{name:'确认模拟提交',exact:true}).click();
    expect(await page.evaluate('window.direct')).toBe(1);
    expect(errors).toEqual([]);
  } finally { await close(); }
}, 20000);

it.each(['other','error','off','race'])('G5 direct submit with %s calendar state', async scenario => {
  const bundle = scenario === 'off' ? await buildWorkspacePage(fixture, undefined, false, true) : html;
  const { page, close, errors } = await openTab(browser, bundle, { summary });
  page.setDefaultTimeout(3500);
  try {
    await page.addInitScript(value => { sessionStorage.scenario = value; }, scenario);
    await page.goto(base + 'works&slot=old');
    await page.getByRole('button',{name:'核对模拟提交'}).click();
    await page.getByRole('button',{name:'确认模拟提交',exact:true}).click();
    expect(await page.evaluate('window.direct')).toBe(1);
    if (scenario === 'off') expect(await page.evaluate('window.draftKey')).toBeUndefined();
    if (scenario === 'race') {
      await ui(page.getByRole('status').filter({hasText:'日历草案'})).toBeVisible();
      await page.getByRole('button',{name:'刷新画布',exact:true}).click();
      await ui(page.getByText(draftHint)).toBeVisible();
    }
    expect(errors).toEqual([]);
  } finally { await close(); }
}, 20000);
