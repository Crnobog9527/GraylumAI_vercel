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
  const summaryWatchers = new Set();
  const read = trpc.growth.summary.useQuery;
  trpc.growth.summary.useQuery = p => {
    const [,update]=useSummaryState(0);
    summaryWatchers.add(update);
    const publications=['instagram','x'].map(result).filter(Boolean).map(r=>({
      id:r.publicationId,workItemId,platform:r.platform,simulated:true,state:r.state,
      simulationScheduled:r.state==='pending'&&!r.cancelRequestedAt?true:undefined,
    }));
    if(location.search.includes('live=1')) publications.push({
      id:'live-ig',workItemId,platform:'instagram',simulated:false,state:'published',publishedAt:today+'T15:00:00Z',
    });
    const slots=[slot];
    if(location.search.includes('next=1')) slots.push({...slot,id:'next',workItemId:'next',title:'春天怎么种香菜',platforms:['x']});
    const goals = slot.platforms.map(platform=>({platform,positioningVersionId:'current',weeks:[100,200,300,400]}));
    return answer({...read(p).data,today,stage:{...stage,planRevision:1},goals,daysFrom:stage.startsOn,slots,publications});
  };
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
  const sim = location.search.includes('simulate=1');
  const result = id => JSON.parse(sessionStorage.getItem('receipt:'+id)||'null');
  const simulationRows = () => rows().map(r=>{
    const receipt=result(r.targetId);
    const ready=r.platform!=='instagram'||!location.search.includes('missing=1');
    const wall={ day:today, time:r.platform==='x'?'11:20':'10:35',offset:-300 };
    return {...r,version:2,revision:1,batch:1,active:!receipt,locked:!!receipt,oldSchedule:wall,schedule:wall,
      oldOverrides:{title:'薄荷换盆'},overrides:{title:'薄荷换盆'},missing:ready?[]:['slides'],
      simulation:{receipt,preview:!receipt&&ready?{draftId:r.platform,selectedId:'source',targetRevision:2,
        body:'等盆土稍干再浇水',assets:r.platform==='x'?0:2,form:r.platform==='x'?'article':'image_text'}:null}};
  });
  const query = ({workItemId:w,from,to}) => sim ? ({
    today,zone:stage.timeZone,works:[{workItemId,title}],next:null,rows:w?simulationRows():[],canSimulate:!location.search.includes('readOnly=1'),
    events:simulationRows().filter(()=>today>=from&&today<to).map(r=>({
      targetId:r.targetId,title,workItemId,platform:r.platform,...r.oldSchedule,conflicts:[],
      status:r.simulation.receipt?.state,publicationId:r.simulation.receipt?.publicationId
    }))
  }) : ({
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
      oldOverrides:mode==='fold'?{title:'窗台上的薄荷'}:{},
      oldSchedule:mode==='fold'?{day:today,time:'01:30',offset:-240}:mode==='discard'?empty:{day:mode==='start'?today:'2032-11-08',time:'12:30',offset:-300}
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
  const makeReceipt = r => {
    const publicationId='sim-'+r.targetId;
    return {publicationId,workItemId,platform:r.targetId,targetId:r.targetId,batch:1,
      kind:'schedule',state:'pending',lockReason:'pending',title:r.overrides.title,description:r.source.description,
      body:r.simulation.preview.body,zone:stage.timeZone,localTime:today+'T'+r.schedule.time,
      scheduledAt:new Date(today+'T'+r.schedule.time+':00-05:00').toISOString(),
      assets:Array.from({length:r.simulation.preview.assets},(_,i)=>({order:i+1}))};
  };
  if (location.search.includes('confirmed=1')) {
    for (const row of simulationRows()) {
      if (!row.simulation.receipt) sessionStorage.setItem('receipt:'+row.targetId,JSON.stringify(makeReceipt(row)));
    }
  }
  trpc.growth.scheduleConfirm=mutation(async p=>{
    const log=JSON.parse(sessionStorage.sent||'[]');
    sessionStorage.sent=JSON.stringify([...log,p]);
    const r=simulationRows().find(r=>r.targetId===p.targetId);
    const undelivered=location.search.includes('undelivered=1');
    if (undelivered && p.targetId==='x' && !log.some(m=>m.targetId==='x')) throw Error('GROWTH_UNAVAILABLE');
    const receipt=makeReceipt(r);
    const {publicationId}=receipt;
    sessionStorage.setItem('saved:'+p.requestId,JSON.stringify(receipt));
    if (p.targetId==='x' && !undelivered) throw Error('offline');
    sessionStorage.setItem('receipt:'+p.targetId,JSON.stringify(receipt));
    return {publicationId};
  });
  trpc.useUtils=()=>({growth:{summary:{invalidate:async()=>summaryWatchers.forEach(fn=>fn(n=>n+1))},scheduleResult:{fetch: async p=>{
    sessionStorage.checked=p.requestId;
    const saved=sessionStorage.getItem('saved:'+p.requestId);
    if(!saved)return null;
    sessionStorage.setItem('receipt:'+p.targetId,saved);
    return JSON.parse(saved);
  }},scheduleRead:{invalidate:async()=>watchers.forEach(fn=>fn(n=>n+1))},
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

it('week, calendar, work, explicit fold choice, review without posting and keyboard close', async () => {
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
    expect(errors).toEqual([]);
  } finally { await close(); }
});

it('recovers a lost draft save from the calendar after reload', async () => {
  const { page, errors, close } = await openTab(browser, html, { summary, width:1280, height:860 });
  try {
    const click = (name: string) => page.getByRole('button',{name,exact:true}).click();
    const dialog = page.getByRole('dialog',{name:'日历草案'});
    await page.goto(ORIGIN + '/app/workspace?business=' + businessId + '&platform=all&tab=schedule&lost=1');
    await page.evaluate("window.cardChange('fold')");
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


const simulationUrl = ORIGIN + '/app/workspace?business=' + businessId + '&platform=all&tab=works&slot=' + slotId + '&simulate=1';
async function simulationTab() {
  const tab = await openTab(browser, html, { summary, width:1280, height:860 });
  const click = (name: string) => tab.page.getByRole('button',{name,exact:true}).click();
  const open = async () => { await click('日历草案'); await click('核对模拟排期'); };
  const dialog = tab.page.getByRole('dialog');
  const confirmBoth = async () => {
    await open();
    await dialog.getByLabel('模拟排期 Instagram').check();
    await dialog.getByLabel('模拟排期 X').check();
    await click('确认模拟排期（2）');
    await check(dialog).toContainText('确认结果待核');
  };
  return {...tab, click, open, dialog, confirmBoth};
}

it('disables missing media and requires explicit selection', async () => {
  const { page, errors, close, open, dialog } = await simulationTab();
  try {
    await page.goto(simulationUrl + '&missing=1');
    await open();
    await check(dialog).toContainText('请核对图片');
    await check(dialog.getByRole('checkbox')).toHaveCount(1);
    await check(dialog.getByRole('button',{name:'确认模拟排期（0）'})).toBeDisabled();
    expect(errors).toEqual([]);
  } finally { await close(); }
});

it('confirms only selected ready drafts with distinct request IDs and frozen assets', async () => {
  const { page, errors, close, open, dialog, click } = await simulationTab();
  try {
    await page.goto(simulationUrl);
    await open();
    await check(dialog).toContainText('不会真实发布');
    await check(dialog).toContainText('薄荷换盆');
    await dialog.getByLabel('模拟排期 Instagram').check();
    await check(dialog.getByRole('button',{name:'确认模拟排期（1）'})).toBeEnabled();
    await dialog.getByLabel('模拟排期 X').check();
    expect(await page.evaluate(()=>sessionStorage.sent)).toBeUndefined();
    await click('确认模拟排期（2）');
    await check(dialog).toContainText('模拟已排');
    await check(dialog).toContainText('确认结果待核');
    await dialog.locator('summary').filter({hasText:'查看回执'}).click();
    await check(dialog).toContainText('确认时附带 2 份素材');
    await check(dialog).toContainText('2032-11-07T15:35:00.000Z');
    const sent = await page.evaluate(()=>JSON.parse(sessionStorage.sent));
    expect(sent).toHaveLength(2);
    expect(sent[0].requestId).not.toEqual(sent[1].requestId);
    expect(errors).toEqual([]);
  } finally { await close(); }
});

it('recovers just the lost response after reload even in read-only mode', async () => {
  const { page, errors, close, confirmBoth, open, dialog, click } = await simulationTab();
  try {
    await page.goto(simulationUrl);
    await confirmBoth();
    const sent = await page.evaluate(()=>JSON.parse(sessionStorage.sent));
    await page.reload();
    await open();
    await check(dialog.getByRole('checkbox')).toHaveCount(0);
    await page.goto(simulationUrl + '&readOnly=1');
    await open();
    await check(dialog.getByRole('button',{name:/确认模拟排期/})).toHaveCount(0);
    await click('按原请求查回 X');
    await check(dialog.getByText(/模拟已排 · 第 1 批/)).toHaveCount(2);
    expect(await page.evaluate(()=>sessionStorage.checked)).toBe(sent.find((p:{targetId:string})=>p.targetId==='x').requestId);
    expect(await page.evaluate(()=>JSON.parse(sessionStorage.sent))).toEqual(sent);
    await click('关闭草案');
    await check(page.getByRole('region',{name:'今天的安排'})).toContainText('模拟已排');
    expect(errors).toEqual([]);
  } finally { await close(); }
});

it('keeps simulated schedules consistent across the work list, today and calendar', async () => {
  const { page, errors, close, confirmBoth, click } = await simulationTab();
  try {
    await page.goto(simulationUrl + '&next=1');
    await confirmBoth();
    await click('按原请求查回 X');
    await click('关闭草案');
    const today = page.getByRole('region',{name:'今天的安排'});
    await check(today).toContainText('模拟已排');
    await check(today.getByRole('button',{name:/春天怎么种香菜/})).toContainText('接着做');
    await check(page.getByRole('button',{name:'日历草案',exact:true})).toBeFocused();
    await click('回到作品列表');
    const work = page.getByRole('main').getByRole('button',{name:/秋天怎么给薄荷换盆/}).first();
    await check(work).toContainText('模拟已排');
    await check(work).not.toContainText('待核对');
    await page.goto(simulationUrl.replace('tab=works','tab=schedule'));
    await check(page.getByRole('button',{name:/模拟已排 · 11:20 · X/}).first()).toBeVisible();
    const rail = page.getByRole('region',{name:'今天的安排'});
    await check(rail).toContainText('模拟已排');
    await check(rail).not.toContainText('去核对');
    await check(page.getByRole('button',{name:/秋天怎么给薄荷换盆 · 模拟已排/}).first()).toBeVisible();
    await check(page.getByRole('button',{name:/秋天怎么给薄荷换盆 · 结果待核/})).toHaveCount(0);
    expect(errors).toEqual([]);
  } finally { await close(); }
});

it('retries only an undelivered request with its exact original input and explicit consent', async () => {
  const { page, errors, close, confirmBoth, click, open, dialog } = await simulationTab();
  try {
    await page.goto(simulationUrl + '&undelivered=1');
    await confirmBoth();
    await page.reload();
    await open();
    await check(dialog.getByRole('button',{name:'按原请求重试 X'})).toHaveCount(0);
    await click('按原请求查回 X');
    await check(dialog).toContainText('暂未查到结果');
    const sent = await page.evaluate(()=>JSON.parse(sessionStorage.sent));
    expect(sent).toHaveLength(2);
    await click('按原请求重试 X');
    await check(dialog.getByText(/模拟已排 · 第 1 批/)).toHaveCount(2);
    expect(await page.evaluate(()=>JSON.parse(sessionStorage.sent))).toEqual([...sent, sent.find((p:{targetId:string})=>p.targetId==='x')]);
    expect(errors).toEqual([]);
  } finally { await close(); }
});

it('labels simulated slots in the weekly goal card without crediting a publication', async () => {
  const { page, errors, close, confirmBoth, click } = await simulationTab();
  try {
    await page.goto(simulationUrl);
    await confirmBoth();
    await click('按原请求查回 X');
    await click('关闭草案');
    await page.goto(simulationUrl.replace('tab=works','tab=goals').replace('&slot=' + slotId,''));
    const coach = page.getByRole('region',{name:'AI 教练'});
    const card = coach.getByRole('button',{name:/秋天怎么给薄荷换盆/});
    await check(card).toContainText('模拟已排',{timeout:1200});
    await check(coach).toContainText('已登记发布 0 / 1 条');
    await card.click();
    await check(page.getByRole('button',{name:/模拟已排 · 11:20 · X/}).first()).toBeVisible({timeout:1200});
    expect(errors).toEqual([]);
  } finally { await close(); }
});

it('keeps a live post visible alongside a scheduled simulation on the same platform', async () => {
  const { page, errors, close, confirmBoth, click } = await simulationTab();
  try {
    await page.goto(simulationUrl);
    await confirmBoth();
    await click('按原请求查回 X');
    await click('关闭草案');
    await check(page.getByText('模拟已排，已确认的版本只能查看。')).toBeVisible();
    await page.goto(simulationUrl + '&live=1');
    await check(page.getByText('这条作品已登记发布，另有模拟排期，只能查看。')).toBeVisible();
    expect(errors).toEqual([]);
  } finally { await close(); }
});

it('shows one review for a live post alongside scheduled simulations', async () => {
  const { page, errors, close } = await simulationTab();
  try {
    await page.goto(ORIGIN + '/app/workspace?business=' + businessId + '&platform=all&tab=review&simulate=1&live=1&confirmed=1');
    await check(page.getByText(/Instagram · 计划 .* · 已发布/)).toBeVisible();
    await check(page.getByText('另有模拟排期', { exact: true })).toBeVisible();
    await check(page.getByText(/X · 计划 .* · 模拟已排/)).toBeVisible();
    await check(page.getByRole('button', { name: '查看单条复盘' })).toHaveCount(1);
    expect(errors).toEqual([]);
  } finally { await close(); }
});

it('credits only the live platform in goals alongside scheduled simulations', async () => {
  const { page, errors, close } = await simulationTab();
  try {
    const goals = ORIGIN + '/app/workspace?business=' + businessId + '&tab=goals&simulate=1&live=1&confirmed=1&platform=';
    const coach = page.getByRole('region', { name: 'AI 教练' });
    await page.goto(goals + 'all');
    await check(coach).toContainText('已登记发布 0 / 1 条');
    await page.goto(goals + 'instagram');
    await check(coach).toContainText('已登记发布 1 / 1 条，本周已完成', { timeout: 1200 });
    await check(page.getByRole('region', { name: '这周的安排' })).toContainText('发了 1 / 1 条');
    const card = coach.getByRole('button', { name: /秋天怎么给薄荷换盆/ });
    await check(card).toContainText('已发布');
    await check(card).toContainText('另有模拟排期');
    await card.click();
    await check(page.getByRole('button', { name: /模拟已排 · 10:35 · Instagram/ }).first()).toBeVisible();
    expect(errors).toEqual([]);
  } finally { await close(); }
});
