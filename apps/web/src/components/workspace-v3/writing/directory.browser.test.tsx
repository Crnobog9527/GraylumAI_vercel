/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
import { chromium, expect as ui, type Browser } from '@playwright/test';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { buildWorkspacePage, openTab, ORIGIN } from '../__tests__/workspace-test-harness';

const brand = { id: 'garden', name: '阳台花园', asOf: '2026-12-26', works: [], platforms: [
  { platform: 'instagram', name: '花园', handle: null, fans: 0, weekNewFans: null, readOn: null },
] };
const summary = { source: 'live', brands: [brand] };
let browser: Browser;
let html: string;
let preview: string;

beforeAll(async () => {
  const client = `
    const saved = trpc.growth.summary.useQuery;
    const slot = (id, title, direction, plannedOn, workItemId = null) => ({ id, title, direction, plannedOn,
      state:workItemId?'taken':'open', workItemId, platforms:['instagram'] });
    const length = Number(new URLSearchParams(location.search).get('length'));
    const topic = '记录日常陶杯制作，从挑选陶泥到检查杯把。每条教程先展示成品，再演示一个实用动作，让初学者在家练习并对照效果。'.repeat(8).slice(0,length);
    const direction = topic.slice(0,80);
    const empty = location.search.includes('empty');
    trpc.growth.summary.useQuery = input => answer({...saved(input).data,
      goals:[{platform:'instagram', positioningVersionId:'active', weeks:[1,2,3,4]}],
      publications:[{id:'pub', simulated:true, state:'published', workItemId:'a', platform:'instagram'},
        ...(location.search.includes('mixed') ? [{id:'real',simulated:false,state:'published',workItemId:'a',platform:'instagram'}] : [])],
      slots:[slot('open',location.search.includes('named')?'花盆选择':null,'分盆','2026-12-27'),slot('plan',topic.slice(0,120)||'薄荷养护',direction||'浇水','2026-12-28'),
        ...(empty?[]:[slot('one','荷花选盆',direction||'分盆','2026-12-19','a'),slot('two','清晨浇水','浇水','2026-12-26','b')])],
    });
    trpc.opc.businesses.useQuery = () => answer([{businessId:'garden', currentSourceVersionId:'active', drafts:[{draftId:'d'}]}]);
    trpc.opc.read = {useQuery:()=>answer({draftId:'d',snapshot:{state:'published'},report:{id:'active',available:true,
      report:{generatedReport:{body:topic||'本月练习给植物换盆',data:{data:{
        topics:[{title:'薄荷养护',tests:'浇水频率',forWhom:'薄荷新手'},{title:'小盆栽',tests:'光照',forWhom:'花友'}],
        positioning:{statement:topic||'花园里有四季',differentiators:[{point:topic||'只用阳台空间'}]},
        audience:{core:topic||'园艺新手'},content:{pillars:topic?[topic]:['分盆','浇水']},income:{order:'从种子开始'}
      }}}}}})};
    trpc.opc.library = {useQuery:()=>answer({businesses:[{businessId:'garden',accounts:[{items:[
      {workItemId:'a',title:topic.slice(0,120)||'荷花选盆',content:[],sourceAvailable:true},
      {workItemId:'b',title:'清晨浇水',content:[],sourceAvailable:true}
    ]}]}]})};
    trpc.growth.workCopy = {useQuery:()=>answer({copy:null})};
    const deny = {useMutation:()=>({mutateAsync:async()=>{throw Error('read only')}})};
    trpc.growth.saveCopy = trpc.growth.simulateScript = trpc.opc.saveContentManual = deny;
    trpc.growth.simulationReceipt={useQuery:()=>answer({contentVersion:2,copyVersion:1})};
    trpc.growth.decideReview={useMutation:()=>({})};
    trpc.growth.startWork = {useMutation:()=>({})};
    if (location.search.includes('localPlan')) {
      const rows = [
        [['goal','目标'],['topic','赛道与内容'],['audience','人群']],
        [['platform','平台'],['reference','对标']],
        [['limits','投入与限制'],['resources','已有条件']]
      ];
      const information = {};
      const steps = rows.map((row,i)=>{
        const id = 'step-'+i;
        information[id] = {schema:row.map(([id,title])=>({id,title,required:true})),
          values:Object.fromEntries(row.map(([k])=>[k,{value:k==='topic'?topic:'练习',status:'confirmed'}]))};
        return {id,title:'资料'};
      });
      const workflow = {id:'sim-blank-seven',kind:'document',reportGeneration:false,steps};
      trpc.firstLoop.access.useQuery = () => answer({actor:'u1',localSimulation:true});
      trpc.opc.read.useQuery = () => answer({draftId:'d',information,snapshot:{state:'published',workflow},report:{id:'active',available:true}});
    }
    if (location.search.includes('readonly')) trpc.user.getEntitlements.useQuery = () => answer({level:'free'});
  `;
  html = await buildWorkspacePage(client);
  if (process.env.WORKSPACE_V3_SHOTS) {
    const pottery = { ...brand, id:'e09b7908-9c3d-4009-a393-cdccf4f31515', name:'陶艺',
      platforms:[{...brand.platforms[0],name:'陶艺',platform:'tiktok'}] };
    const init = JSON.stringify({ testAccess: { enabled: true }, testSummary: { ...summary, brands:[brand,pottery] } });
    await (await import('node:fs/promises')).writeFile(process.env.WORKSPACE_V3_SHOTS + '/works.html',
      html.replace('<body>', '<body><script>Object.assign(window,' + init + ')</script>'));
  }
  preview = await buildWorkspacePage(client, undefined, false, true);
  browser = await chromium.launch();
},60000);
afterAll(async()=>{await browser?.close();});

it.each([360,1440])('keeps real topic and publication states distinct when searching and filtering at %i', async width => {
  const { page, errors, close } = await openTab(browser, html, {width,summary});
  try {
    page.setDefaultTimeout(4000);
    const path = ORIGIN + '/app/workspace?business=garden&platform=all&tab=';
    const main = page.getByRole('main');
    const click = (name: RegExp) => main.getByRole('button',{name}).click();
    const fits = () => main.evaluate(node=>node.scrollWidth <= node.clientWidth);
    const shot = async (name: string) => {
      if (process.env.WORKSPACE_V3_SHOTS) await page.screenshot({path:process.env.WORKSPACE_V3_SHOTS+'/'+name+'-'+width+'.png'});
    };
    await page.goto(path+'topics');
    await ui(main).toContainText('花园里有四季');
    await ui(main).toContainText('定位备选 · 未排期');
    await ui(main).toContainText('待定选题');
    await click(/^定了没做\s*1$/);
    const selected = main.getByRole('button', { name: /^定了没做/ });
    await selected.hover();
    await ui(selected).toHaveCSS('background-color', 'rgb(245, 243, 236)');
    await ui(main).toContainText('薄荷新手');
    await ui(main).toContainText('浇水频率');
    expect(await fits()).toBe(true);
    await shot('topics-directory');
    await click(/^已做成作品\s*2$/);
    await ui(main).toContainText('清晨浇水');
    await page.goto(path+'works');
    await ui(main).toContainText('上周');
    await ui(main).toContainText('本周');
    await ui(main).toContainText('模拟发布');
    await ui(main.getByRole('button',{name:/^已发布\s*0$/})).toBeVisible();
    await click(/^模拟成功\s*1$/);
    await ui(main).toContainText('荷花选盆');
    await ui(main).not.toContainText('清晨浇水');
    await click(/^全部\s*2$/);
    await ui(main).toContainText('计划 12月26日 周六');
    const all = main.getByRole('button', { name: /^全部\s*2$/ });
    await all.hover();
    await ui(all).toHaveCSS('background-color', 'rgb(245, 243, 236)');
    await ui(main.getByRole('button',{name:/^已排期\s*0$/})).toBeVisible();
    expect(await fits()).toBe(true);
    await shot('works-directory');
    await click(/^网格视图$/);
    await ui(main).toContainText('暂无封面');
    await ui(main).not.toContainText(/33%|67%|100%/);
    const text = await main.innerText();
    expect(text.indexOf('本周')).toBeLessThan(text.indexOf('上周'));
    expect(await fits()).toBe(true);
    await shot('works-grid');
    await click(/^正在做\s*1$/);
    await ui(main).not.toContainText('荷花选盆');
    await page.getByLabel('搜作品标题').fill('没有这个标题');
    await ui(main).toContainText('没有符合筛选条件的作品');
    await click(/^清除筛选$/);
    await page.getByLabel('内容方向',{exact:true}).selectOption('分盆');
    await ui(main).not.toContainText('清晨浇水');
    await click(/^看复盘$/);
    await ui(main).toContainText('正文第 2 版');
    expect(new URL(page.url()).searchParams.get('slot')).toBe('one');
    await page.goto(path+'works&empty');
    await ui(main).toContainText('还没有作品');
    await ui(main).not.toContainText('没有符合筛选条件的作品');
    expect(errors).toEqual([]);
  } finally { await close(); }
},30000);

it.each([162,400])('keeps a %i-character positioning readable without pushing the first action below the fold', async length => {
  const { page, errors, close } = await openTab(browser, html, {width:1440,height:900,summary});
  try {
    page.setDefaultTimeout(4000);
    const main = page.getByRole('main');
    const brief = main.getByRole('region',{name:'账号资料和定位'});
    for (const tab of ['topics','works']) {
      await page.goto(ORIGIN+'/app/workspace?business=garden&platform=all&tab='+tab+'&length='+length);
      await ui(brief.locator('summary')).toBeVisible();
      const full = await brief.locator('h2').innerText();
      expect(full.length).toBe(length);
      expect(await brief.evaluate(el=>el.clientHeight)).toBeLessThanOrEqual(280);
      await brief.locator('summary').click();
      await ui(brief.locator('details')).toContainText(full);
      await brief.locator('summary').click();
      if (tab === 'topics') {
        await main.getByRole('button',{name:/^定了没做/}).click();
        const card = main.getByRole('article').filter({hasText:'开始做'});
        await ui(card).toBeInViewport({ratio:1});
        await ui(card.getByTitle(full.slice(0,120),{exact:true})).toHaveCSS('-webkit-line-clamp','2');
        await ui(main.getByTitle(full.slice(0,80),{exact:true})).toHaveCSS('-webkit-line-clamp','2');
      } else {
        const row = main.getByRole('button',{name:/^记录日常/});
        await ui(row).toBeInViewport({ratio:1});
        expect(await row.evaluate(el=>el.parentElement!.offsetHeight)).toBeLessThanOrEqual(56);
        await ui(row.locator('b')).toHaveAttribute('title',full.slice(0,120));
        await ui(row.getByTitle(full.slice(0,80),{exact:true})).toHaveCSS('white-space','nowrap');
        await ui(main.getByRole('button',{name:'看复盘'})).toBeInViewport({ratio:1});
      }
      expect(await main.evaluate(el=>el.scrollWidth<=el.clientWidth)).toBe(true);
    }
    expect(errors).toEqual([]);
  } finally { await close(); }
},30000);

it('R7 counts a mixed work once in each relevant filter and once overall', async () => {
  const { page, errors, close } = await openTab(browser,html,{summary});
  try {
    await page.goto(ORIGIN + '/app/workspace?business=garden&platform=all&tab=works&mixed');
    const main = page.getByRole('main');
    await ui(main.getByRole('button',{name:/^全部\s*2$/})).toBeVisible();
    for (const name of [/^已发布\s*1$/, /^模拟成功\s*1$/]) {
      await main.getByRole('button',{name}).click({timeout:3000});
      await ui(main).toContainText('已发布 · 另有模拟成功');
      await ui(main).not.toContainText('清晨浇水');
    }
    expect(errors).toEqual([]);
  } finally { await close(); }
}, 15000);

const topicsUrl = ORIGIN + '/app/workspace?business=garden&platform=all&tab=topics';
it('counts unplanned ideas even with a fully named plan, without exposing the preview', async () => {
  const {page, errors, close} = await openTab(browser, html, {summary});
  try {
    page.setDefaultTimeout(3000);
    await page.goto(topicsUrl+'&named&preview=1');
    await ui(page.getByRole('button',{name:/^等你定\s*1$/})).toHaveAttribute('aria-pressed','true');
    await ui(page.getByText('和策划聊选题')).toHaveCount(0);
    await ui(page.getByText('再出一批')).toHaveCount(0);
    await page.getByRole('button',{name:'小盆栽'}).click();
    await ui(page.getByRole('dialog')).toContainText('光照');
    await ui(page.getByRole('dialog')).toBeInViewport({ratio:1});
    await page.keyboard.press('Escape');
    await page.getByRole('button',{name:/^定了没做/}).click();
    await page.getByRole('button',{name:'推荐理由'}).click();
    await ui(page.getByRole('dialog')).toContainText('浇水频率');
    await page.keyboard.press('Escape');
    await page.getByRole('button',{name:'薄荷养护'}).click();
    await ui(page.getByRole('textbox',{name:'定下选题'})).toHaveValue('薄荷养护');
    expect(errors).toEqual([]);
  } finally { await close(); }
},15000);

it.each([360,1440])('keeps the batch, notes, edits and trial picks separate at %i', async width => {
  const { page, errors, close } = await openTab(browser,preview,{summary,width});
  try {
    page.setDefaultTimeout(3500);
    await page.goto(topicsUrl);
    const main = page.getByRole('main');
    const button = (name: string) => main.getByRole('button',{name,exact:true});
    const shot = async (name: string) => {
      if (process.env.WORKSPACE_V3_SHOTS) await page.screenshot({path:process.env.WORKSPACE_V3_SHOTS+'/'+name+'-'+width+'.png'});
    };
    await button('加减内容方向').click();
    await ui(page.getByRole('dialog')).toContainText('分盆、浇水');
    await page.keyboard.press('Escape');
    await shot('planner-start');
    await button('再出一批').click();
    await ui(main).toContainText('新增 2 条模拟选题');
    await button('再补一条').first().click();
    await ui(main).toContainText('新增 3 条模拟选题');
    await shot('planner-directory');
    await button('和策划聊选题').click();
    const dock = page.getByRole('complementary',{name:'选题策划'});
    const draft = dock.getByRole('textbox',{name:'讨论草稿'});
    await ui(draft).toBeInViewport({ratio:1});
    await draft.fill('整批想法');
    const idea = (title:string) => main.getByRole('button',{name:new RegExp('^2\\.\\d+.*'+title)});
    await shot('planner-batch');
    await idea('薄荷养护').click();
    await ui(draft).toHaveValue('');
    await ui(dock).toContainText('薄荷养护');
    await draft.fill('雨后不浇水');
    await button('记下').click();
    await draft.fill('待补充的笔记');
    const branch = main.getByRole('region',{name:'选题分支 2',exact:true});
    await branch.getByLabel('给谁看').fill('北方花友');
    await shot('planner-branch');
    await branch.getByLabel('计划发布日').fill('2026-12-30');
    await button('就做这条').click();
    await ui(main).toContainText('试选了 1 条');
    await ui(idea('薄荷养护')).toContainText('试选日期 · 12月30日');
    await main.getByRole('button',{name:/看汇总/}).click();
    const summaryCard = main.getByRole('region',{name:'试选汇总'});
    await ui(summaryCard).toBeInViewport();
    await ui(summaryCard).toContainText('薄荷养护 · 12月30日 周三');
    await idea('小盆栽').click();
    await ui(dock).not.toContainText('雨后不浇水');
    await ui(draft).toHaveValue('');
    await ui(dock).toContainText('小盆栽');
    await button('聊整批').click();
    await ui(draft).toHaveValue('整批想法');
    await main.getByLabel('切换选题').selectOption({label:'2. 薄荷养护'});
    await ui(draft).toHaveValue('待补充的笔记');
    await ui(dock).toContainText('雨后不浇水');
    await ui(branch.getByLabel('计划发布日')).toHaveValue('2026-12-30');
    await ui(branch.getByLabel('给谁看')).toHaveValue('北方花友');
    await button('先不定了').click();
    await button('返回选题').click();
    await main.getByRole('article').filter({hasText:'小盆栽'}).getByText('聊这条').click();
    await ui(dock).toContainText('小盆栽');
    await main.getByRole('button',{name:'再出一批',exact:true}).first().click();
    const count = main.getByRole('region',{name:'讨论选题'}).getByRole('status');
    await ui(count).toBeInViewport({ratio:1});
    await ui(count).toHaveText('新增 2 条 · 共 8 条');
    await shot('planner-more');
    await ui(dock).toContainText('小盆栽');
    await ui(main.getByLabel('切换选题')).toHaveValue('report:1:小盆栽');
    await ui(main.getByRole('region',{name:'选题分支 4',exact:true})).toContainText('第一次尝试');
    await ui(draft).toHaveValue('');
    await button('聊整批').click();
    await dock.getByText('再出一批').click();
    await ui(count).toBeInViewport({ratio:1});
    await ui(count).toHaveText('新增 2 条 · 共 10 条');
    await ui(draft).toHaveValue('整批想法');
    await ui(main.getByLabel('切换选题')).toHaveValue('');
    await ui(main.getByRole('region',{name:/^选题分支 /})).toHaveCount(10);
    expect(await main.evaluate(el=>el.scrollWidth<=el.clientWidth)).toBe(true);
    expect(errors).toEqual([]);
  } finally { await close(); }
},30000);

it('keeps paid ideas and preview tools out of read-only accounts', async () => {
  const {page,errors,close} = await openTab(browser,preview,{summary});
  try {
    await page.goto(topicsUrl+'&readonly');
    await ui(page.getByRole('main')).toContainText('查看计划');
    await ui(page.getByRole('main')).not.toContainText(/和策划聊选题|聊这条|小盆栽|再出一批|加减内容方向|花园里有四季/);
    expect(errors).toEqual([]);
  } finally { await close(); }
},15000);

it('uses the same 80-character direction for the local report and the plan', async () => {
  const {page,errors,close} = await openTab(browser,html,{summary});
  try {
    await page.goto(topicsUrl+'&length=162&localPlan&empty');
    const directory = page.getByRole('region',{name:'选题目录'});
    await ui(directory.locator('header')).toHaveCount(2);
    await ui(page.getByRole('main')).toContainText('模拟');
    await ui(directory.locator('header').last()).toContainText('记录日常陶杯制作');
    expect(errors).toEqual([]);
  } finally { await close(); }
},15000);

it.each([false,true])('opens the same manuscript from both views (grid %s)', async grid => {
  const {page,errors,close} = await openTab(browser,html,{summary});
  try {
    await page.goto(ORIGIN+'/app/workspace?business=garden&platform=all&tab=works');
    await page.getByLabel('搜作品标题').fill('清晨');
    await page.getByLabel('内容方向',{exact:true}).selectOption('浇水');
    if (grid) await page.getByLabel('网格视图').click();
    await page.getByRole('main').getByRole('button',{name:/清晨浇水/}).click();
    await ui(page.getByRole('button',{name:'全部展开'})).toBeVisible();
    expect(new URL(page.url()).searchParams.get('slot')).toBe('two');
    await page.getByRole('button',{name:'返回作品',exact:true}).click();
    await ui(page.getByLabel('搜作品标题')).toHaveValue('清晨');
    await ui(page.getByLabel('内容方向',{exact:true})).toHaveValue('浇水');
    await ui(page.getByLabel('网格视图')).toHaveAttribute('aria-pressed',String(grid));
    expect(errors).toEqual([]);
  } finally {await close();}
},15000);
