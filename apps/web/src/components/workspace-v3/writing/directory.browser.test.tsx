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

beforeAll(async () => {
  html = await buildWorkspacePage(`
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
      slots:[slot('open',null,'分盆','2026-12-27'),slot('plan',topic.slice(0,120)||'薄荷养护',direction||'浇水','2026-12-28'),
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
    trpc.growth.simulationReceipt={useQuery:()=>answer({contentVersion:2,copyVersion:1})};
    trpc.growth.decideReview={useMutation:()=>({})};
  `);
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
