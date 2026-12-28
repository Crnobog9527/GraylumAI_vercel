/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
import { chromium, expect as check, type Browser } from '@playwright/test';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { buildWorkspacePage, openTab, ORIGIN } from '../__tests__/workspace-test-harness';

const businessId = '60000000-0000-4000-8000-000000000001';
const workItemId = '60000000-0000-4000-8000-000000000002';
const slotId = '60000000-0000-4000-8000-000000000003';
const summary = { source: 'live', brands: [{ id: businessId, name: '阳台花园', asOf: '2032-11-07', works: [],
  platforms: ['instagram','x'].map(platform => ({ platform, name: '阳台花园', handle: null, fans: 10, weekNewFans: null, readOn: null })) }] };
const shell = `
  const businessId = '${businessId}', workItemId = '${workItemId}', title = '秋天怎么给薄荷换盆', today = '2032-11-07';
  const stage = { startsOn: '2032-11-04', timeZone: 'America/New_York', number: 1 };
  const slot = { id:'${slotId}', workItemId, title, revision: 1, plannedOn: today, state:'taken', platforms:['instagram','x'] };
  const read = trpc.growth.summary.useQuery;
  trpc.growth.summary.useQuery = p => answer({...read(p).data, today, stage, daysFrom: stage.startsOn, slots:[slot]});
  const item = { title, workItemId, contentType:'image_text', sourceAvailable:true, archived:false, deleted:false, content:[] };
  trpc.opc.library.useQuery = () => answer({businesses:[{businessId, accounts:[{items:[item]}]}]});
  trpc.growth.workCopy = {useQuery: () => answer({copy:null})};
  trpc.growth.saveCopy = trpc.growth.startWork = trpc.growth.simulateScript = trpc.opc.saveContentManual = {useMutation: () => ({})};
`;
const responses = `
  const empty = {day:null,time:null,offset:null};
  const rows = () => JSON.parse(sessionStorage.rows || 'null') || ['instagram','x'].map((platform,i)=>({
    platform,targetId:platform,token:platform,manifestRevision:1,revision:0,active:false,stale:false,locked:false,
    oldOverrides:{}, oldSchedule:empty,oldSource:{title,description:'薄荷'},source:{title,description:'薄荷'},
    missing:i?['time']:['slides','time'],conflicts:[]
  }));
  const query = ({workItemId:w,from,to}) => ({
    today,zone:stage.timeZone,works:[{workItemId,title}],next:null,rows:w ? rows():[],
    events:rows().filter(r=>r.active && r.oldSchedule.day>=from && r.oldSchedule.day<to).map(r=>({
      targetId:r.targetId,title,workItemId,platform:r.platform,...r.oldSchedule,conflicts:[]
    }))
  });
  const project = p => rows().map(r=>{
    const c=p.changes.find(c=>c.targetId===r.targetId);
    return c ? {...r, ...c,selected:true,missing:r.missing.filter(k=>k!=='time')} : r;
  });
  const mutation = mutateAsync => ({useMutation:()=>({mutateAsync})});
  const watchers = new Set();
  window.updateDraft = (platform,remove=false) => {
    sessionStorage.rows=JSON.stringify(rows().flatMap(r=>r.platform!==platform?[r]:remove?[]:
      [{...r,token:r.token+'+',revision:r.revision+1,version:2,source:{...r.source,title:'新标题'}}]));
    watchers.forEach(fn=>fn(n=>n+1));
  };
  window.cardChange = mode => {
    window.readFailed = mode==='offline';
    if(!window.readFailed) sessionStorage.rows=JSON.stringify(rows().map(r=>r.platform!=='instagram'?r:{
      ...r,active:mode!=='discard',revision:r.revision+1,oldZone:stage.timeZone,
      oldSchedule:mode==='discard'?empty:{day:mode==='start'?today:'2032-11-08',time:'12:30',offset:-300}
    }));
    watchers.forEach(fn=>fn(n=>n+1));
  };
  trpc.growth.scheduleRead = {useQuery:input=>{
    const [,update]=useSummaryState(0);
    watchers.add(update);
    return {...answer(query(input)),isError:window.readFailed,refetch:async()=>update(n=>n+1)};
  }};
  trpc.growth.schedulePreview = mutation(async p=>({previewHash:'review',rows:project(p)}));
  trpc.growth.scheduleSave = mutation(async p=>{
    sessionStorage.rows=JSON.stringify(project(p).map(r=>!r.selected?r:({...r,selected:false,revision:r.revision+1,
      active:r.action==='save',oldZone:stage.timeZone,oldSchedule:r.schedule||empty,oldOverrides:r.overrides})));
    sessionStorage.result=p.requestId;
    if(location.search.includes('lost'))throw Error('offline');
    return {workItemId};
  });
  trpc.useUtils=()=>({growth:{scheduleRead:{invalidate:async()=>watchers.forEach(fn=>fn(n=>n+1))},
    scheduleReceipt:{fetch:async p=>{
      if(location.search.includes('revoked'))throw Error('GROWTH_NOT_FOUND');
      return p.requestId===sessionStorage.result?{workItemId}:null;
    }}}});
`;
let browser: Browser;
let html: string;
beforeAll(async () => {
  html = await buildWorkspacePage(shell + responses, undefined, true);
  browser = await chromium.launch({headless:true});
}, 60000);
afterAll(async () => { await browser?.close(); });

it('week, calendar, work, explicit fold choice, review without posting, recovery and keyboard close', async () => {
  const { page, errors, close } = await openTab(browser, html, { summary, width:1280, height:860 });
  try {
    const path = ORIGIN + '/app/workspace?business=' + businessId + '&platform=all&tab=';
    await page.goto(path + 'schedule');
    const click = (name: string) => page.getByRole('button',{name,exact:true}).click();
    await page.getByRole('button',{name:/11月7日.*条安排/}).first().click();
    await click('11月7日 · 选作品');
    await click('秋天怎么给薄荷换盆');
    const dialog = page.getByRole('dialog',{name:'日历草案'});
    await dialog.getByRole('checkbox',{name:'Instagram'}).check();
    await dialog.getByRole('checkbox',{name:'X',exact:true}).check();
    await dialog.locator('input[type=time]').first().fill('01:30');
    await check(dialog.getByRole('button',{name:'应用到勾选的平台'})).toBeDisabled();
    await dialog.locator('select').first().selectOption('-240');
    await click('应用到勾选的平台');
    await dialog.getByLabel(/标题 · 沿用平台稿/).first().fill('窗台上的薄荷');
    await click('预览修改');
    await check(dialog).toContainText('手填');
    await check(dialog).toContainText('请核对图片');
    await click('返回修改');
    expect(await page.evaluate(()=>sessionStorage.getItem('rows'))).toBeNull();
    await click('预览修改');
    await click('确认保存草案');
    await check(dialog).toHaveCount(0);
    await page.goto(path + 'works&slot=' + slotId);
    await click('日历草案');
    await check(dialog).toContainText('窗台上的薄荷');
    await page.keyboard.press('Escape');
    await check(dialog).toHaveCount(0);
    await page.goto(path + 'schedule&lost=1');
    await page.getByRole('button',{name:/草案 · 01:30 · Instagram/}).first().click();
    await dialog.getByRole('checkbox',{name:'Instagram'}).check();
    await click('重置标题');
    await click('清空简介');
    await click('预览修改');
    await click('确认保存草案');
    await check(dialog).toContainText('上次保存结果待核');
    await page.reload();
    await page.getByRole('button',{name:/草案 · 01:30 · Instagram/}).first().click();
    await click('查保存结果');
    await check(dialog).toHaveCount(0);
    expect(errors).toEqual([]);
  } finally { await close(); }
});

it('preserves manual edits on independent refresh and asks again on a selected change', async () => {
  const { page, errors, close } = await openTab(browser, html, { summary, width:1024, height:760 });
  try {
    await page.goto(ORIGIN + '/app/workspace?business=' + businessId + '&platform=all&tab=works&slot=' + slotId);
    const opener = page.getByRole('button',{name:'日历草案',exact:true});
    await opener.press('Enter');
    const dialog = page.getByRole('dialog');
    await dialog.getByRole('checkbox',{name:'Instagram'}).check();
    const copy = dialog.locator('textarea').last();
    await copy.fill('写了一半的简介');
    await page.evaluate("window.updateDraft('x')");
    await check(copy).toHaveValue('写了一半的简介',{timeout:1200});
    await dialog.getByRole('button',{name:'预览修改'}).click();
    await page.evaluate("window.updateDraft('instagram')");
    await check(copy).toHaveValue('写了一半的简介',{timeout:1200});
    await check(dialog).toContainText('新标题');
    await check(dialog.getByRole('button',{name:'预览修改'})).toBeDisabled();
    await dialog.getByRole('checkbox',{name:/已核对时间/}).check();
    await dialog.getByRole('button',{name:'预览修改'}).click();
    await check(dialog).toContainText('写了一半的简介');
    await page.keyboard.press('Escape');
    await check(opener).toBeFocused({timeout:1000});
    expect(errors).toEqual([]);
  } finally { await close(); }
});

it('treats a restored field as inherited and returns focus after closing from calendar', async () => {
  const { page, close } = await openTab(browser, html, { summary, width:1280, height:860 });
  try {
    await page.goto(ORIGIN + '/app/workspace?business=' + businessId + '&platform=all&tab=schedule');
    const opener = page.getByRole('button',{name:'11月7日 · 选作品'});
    await opener.click();
    const dialog = page.getByRole('dialog');
    await dialog.getByRole('button',{name:/秋天/}).click();
    await dialog.getByRole('checkbox',{name:'Instagram'}).check();
    const title = dialog.locator('textarea').first();
    await title.fill('秋天怎么给薄荷换盆呀');
    await title.fill('秋天怎么给薄荷换盆');
    await check(dialog).toContainText('标题 · 沿用平台稿',{timeout:1000});
    await dialog.getByRole('button',{name:'关闭草案'}).click();
    await check(opener).toBeFocused({timeout:1000});
  } finally { await close(); }
});

it('recovers the remaining draft without resubmitting after the batch receipt was erased', async () => {
  const { page, close } = await openTab(browser, html, { summary, width:1280, height:860 });
  try {
    await page.goto(ORIGIN + '/app/workspace?business=' + businessId + '&platform=all&tab=works&slot=' + slotId + '&lost&revoked');
    const opener = page.getByRole('button',{name:'日历草案',exact:true});
    await opener.press('Enter');
    const dialog = page.getByRole('dialog');
    for (const name of ['Instagram','X']) await dialog.getByRole('checkbox',{name,exact:true}).check();
    await dialog.locator('textarea').first().fill('保留的标题');
    await dialog.getByRole('button',{name:'预览修改'}).click();
    await dialog.getByRole('button',{name:'确认保存草案'}).click();
    await check(dialog).toContainText('上次保存结果待核');
    await page.evaluate("window.updateDraft('x',true)");
    await page.reload();
    await opener.press('Enter');
    await dialog.getByRole('button',{name:'查保存结果'}).click();
    await dialog.getByRole('button',{name:'重新读取最新草案'}).click({timeout:1200});
    await check(dialog).toContainText('保留的标题');
    await check(dialog).not.toContainText('结果待核');
    await page.keyboard.press('Escape');
    await check(opener).toBeFocused({timeout:1000});
    expect(await page.evaluate(()=>JSON.parse(sessionStorage.rows)[0].revision)).toBe(1);
  } finally { await close(); }
});

it.each(['move','offline','discard'])('keeps the calendar editor open after %s', async mode => {
  const { page, errors, close } = await openTab(browser, html, { summary, width:1024, height:760 });
  try {
    await page.goto(ORIGIN + '/app/workspace?business=' + businessId + '&platform=all&tab=schedule');
    const card = page.getByRole('button',{name:/草案 · 12:30 · Instagram/});
    await page.evaluate("window.cardChange('start')");
    await card.click();
    const dialog = page.getByRole('dialog');
    const platform = dialog.getByRole('checkbox',{name:'Instagram'});
    await platform.check();
    const copy = dialog.locator('textarea').last();
    await copy.fill('不要丢失的手写简介');
    if (mode === 'move') await platform.uncheck();
    await page.evaluate("window.cardChange('" + mode + "')");
    await check(dialog).toBeVisible({timeout:1000});
    if (mode === 'move') await platform.check();
    await check(copy).toHaveValue('不要丢失的手写简介',{timeout:1000});
    if (mode === 'offline') {
      await check(dialog).toContainText('暂时无法刷新',{timeout:1000});
    } else {
      await check(dialog.getByRole('button',{name:'预览修改'})).toBeDisabled();
      await dialog.getByRole('checkbox',{name:/已核对时间/}).check();
      await check(dialog.getByRole('button',{name:'预览修改'})).toBeEnabled();
    }
    await page.keyboard.press('Escape');
    if (mode === 'discard') await check(page.getByRole('button',{name:/11月7日 · 选作品/})).toBeFocused({timeout:1000});
    else await check(card).toBeFocused({timeout:1000});
    expect(errors).toEqual([]);
  } finally { await close(); }
});

it('normalizes padded inherited text and keeps keyboard focus when saving to a different day', async () => {
  const { page, errors, close } = await openTab(browser, html, { summary, width:1280, height:860 });
  try {
    await page.goto(ORIGIN + '/app/workspace?business=' + businessId + '&platform=all&tab=schedule');
    await page.evaluate("window.cardChange('start')");
    await page.getByRole('button',{name:/草案 · 12:30 · Instagram/}).click();
    const dialog = page.getByRole('dialog');
    await dialog.getByRole('checkbox',{name:'Instagram'}).check();
    const title = dialog.locator('textarea').first();
    await title.fill(' 秋天怎么给薄荷换盆 ');
    await title.blur();
    await check(dialog).toContainText('标题 · 沿用平台稿');
    await dialog.locator('input[type=date]').last().fill('2032-11-08');
    await dialog.getByRole('button',{name:'预览修改'}).click();
    await dialog.getByRole('button',{name:'确认保存草案'}).click();
    await check(dialog).toHaveCount(0);
    await check(page.getByRole('button',{name:/11月7日 · 选作品/})).toBeFocused();
    expect(await page.evaluate(()=>JSON.parse(sessionStorage.rows)[0].oldSchedule.day)).toBe('2032-11-08');
    expect(errors).toEqual([]);
  } finally { await close(); }
});
