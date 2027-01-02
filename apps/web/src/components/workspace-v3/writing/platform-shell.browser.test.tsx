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
const daySlot = '5a000000-0000-4000-8000-0000000000aa';
const dayWork = '5a000000-0000-4000-8000-0000000000bb';
const fixture = `
    import { workspaceReturn } from '@/components/workspace-v3/library-route';
    if (location.pathname === '/app/library') {
      const back = document.body.appendChild(document.createElement('a'));
      back.href = workspaceReturn(new URLSearchParams(location.search).get('returnTo'), window.testSummary.brands).href;
      back.textContent = '返回作品';
    }
    if (location.search.includes('profileTest')) trpc.user.getUserProfile.useQuery = () => {
      const [failed, setFailed] = useSummaryState(true);
      window.failProfile = setFailed;
      return { ...answer({id:failed==='switch'?'u2':'u1',nickname:'小王'}), isError:!!failed && failed!=='switch',
        error:typeof failed==='number'?{data:{httpStatus:failed}}:failed ? Error('offline') : null,
        refetch:()=>setFailed(false) };
    };
    const query = fn => ({useQuery: input => answer(fn(input))});
    const mutation = mutateAsync => ({ useMutation: () => ({ mutateAsync }) });
    if (sessionStorage.expired) trpc.user.getEntitlements = query(() => ({level:'free'}));
    const businessId = '${id}';
    if (sessionStorage.missing) trpc.opc.businesses = query(() => [
      {businessId,currentSourceVersionId:'version',drafts:[{draftId:'draft'}]}
    ]);
    const source = () => ({title:'旧作品',workItemId:'old',action:sessionStorage.child});
    const slots = () => [
      {id:'old',title:'旧作品',platforms:['x'],plannedOn:'2026-12-26',state:'taken',workItemId:'old'},
      {id:'first',title:sessionStorage.long || '种薄荷',platforms:sessionStorage.missing ? ['x','tiktok'] : ['x'],
       plannedOn:'2026-12-27',state:sessionStorage.work ? 'taken' : 'open',workItemId:sessionStorage.work || null}
    ];
    const task = sessionStorage.dayTask;
    const daily = location.search.includes('daily');
    const facts = () => ({businessId,dayActorId:daily||task?'u1':undefined,calendarReady:sessionStorage.scenario==='off' ? undefined : !sessionStorage.noPosition,
      independentWorks:sessionStorage.legacy ? undefined : sessionStorage.child ? [
      {workItemId:'new',platforms:['x'],createdOn:'2026-12-26',title:'新作品',source:source()}
    ] : [], today:'2026-12-26',stage:{id:'stage',revision:1,planRevision:1,timeZone:'Asia/Shanghai',number:1,startsOn:'2026-12-26',endsOn:'2027-01-22'},
      goals:[{platform:'x',weeks:[100,200,300,400]}], primaryPlatform:'x', days:[],undated:[],waiting:[],lessons:[],
      publications:[],tries:[],connections:[],slots:task ? [] : slots()});
    let update;
    trpc.growth.summary.useQuery = () => {
      const [value, set] = useSummaryState(facts);
      update = () => set(facts());
      window.refreshCapabilities = patch => set({...facts(), ...patch});
      return {...answer(value),dataUpdatedAt:value.stamp || 1};
    };
    const media = new URLSearchParams(location.search).get('media');
    const signed = 'https://'+'a'.repeat(32)+'.r2.cloudflarestorage.com/mock/library-documents/sample'
      +'?X-Amz-SignedHeaders=host&X-Amz-Signature='+'a'.repeat(64);
    const album = !!sessionStorage.album;
    const library = media ? {
      thumbnail:{mutate:async ({documentId}) => {
        if(album && (window.thumbs=(window.thumbs||0)+1)>60) throw {data:{code:'TOO_MANY_REQUESTS'}};
        if(documentId==='泥' && !window.throttled) {
          window.throttled=true;
          throw {data:{code:'TOO_MANY_REQUESTS'}};
        }
        if(documentId==='釉' && !window.retried) {
          window.retried=true;
          return {url:'https://invalid.example/image'};
        }
        return {jpeg:document.createElement('canvas').toDataURL('image/jpeg').split(',')[1]};
      }},
      download:{mutate:async () => {
        window.reads=(window.reads||0)+1;
        return {url:signed+'&request='+window.reads};
      }},
      grantPage:{query:async ({afterId}) => ({
        items:(album ? afterId ? ['图50'] : ['4K', ...Array.from({length:49},(_,i)=>'图'+(i+1))] : ['泥','釉'])
          .map(id=>({id,filename:id,version:1,revision:0,accessRevision:0,businessId:null})),
        brands:[{id:businessId,name:'花园',accounts:[{id:'ac',name:'小花',platform:'x'}]}],more:album && !afterId,
      })},
      mediaEdit:{mutate:async input=>{window.sent=input; throw Error('offline')}},
      grantReceipt:{query:async input=>{
        if(input.requestId!==window.sent.command.requestId)throw Error('wrong receipt');
        window.checked=true;
        return {versionId:'saved',revision:2};
      }},
    }:undefined;
    trpc.useUtils = () => ({client:{library,growth:{
      targetReceipt:{query:async key => {
        if (daily && key.publicationId==='old-receipt' && key.workItemId==='old') {
          return {...key,accountId:'ac',targetId:'t',platform:'tiktok',state:'unknown',batch:1,confirmedAt:'2026-12-26T10:00Z',contentUnavailable:true};
        }
        const row = receipt();
        if (window.holdReceipt) await new Promise(resolve => { window.releaseReceipt = resolve; });
        return row;
      }},
      today:{query:async()=>{
        window.todayReads = (window.todayReads || 0) + 1;
        if (window.holdDaily) await new Promise(resolve => { window.finishDaily = resolve; });
        if (window.failDaily || window.todayReads === window.failRead) throw Error('network');
        if (window.listStatus) {
          const message = window.listStatus === 408 ? 'TIMEOUT' : 'GROWTH_VERSION_CONFLICT';
          throw Object.assign(Error(message), { data:{httpStatus:window.listStatus} });
        }
        if (window.denied) throw Object.assign(Error('denied'), { data:{httpStatus:403} });
        if (window.dayOff) {
          window.refusedDaily = true;
          throw Error('GROWTH_OFF');
        }
        return {businessId:window.wrongBrand ? 'other' : businessId,day:'2026-12-26',zone:'UTC',recorded:true,
        global:[0,0],selected:[0,0],simulated:[1,0],
        tasks:window.withdrawn ? [] : task ? [{slotId:task==='outside'?null:'${daySlot}',workId:'${dayWork}',taskKey:'draft',
          platforms:[window.taskPlatform || 'x'],label:'今日新稿',
          stageId:task==='previous'?'old':task==='outside'?null:'stage',node:'final',simulated:false,status:'open',auto:'P1',manual:null}]
          : [{slotId:'old',workId:'old',taskKey:'attempt',publicationId:'old-receipt',platforms:['tiktok'],label:'核对成片',node:'publish',
          simulated:true,canvasReceipt:true,status:'unknown',auto:'P1',manual:null}]};
      }},
      dayApply:{mutate:async p=>{
        if (window.syncFailure === 'sync') throw Error('network');
        if (window.syncFailure === 'conflict') throw Object.assign(Error('GROWTH_VERSION_CONFLICT'), {data:{httpStatus:409}});
        return {day:p.day,op:p.op};
      }},
      dayReceipt:{query:async()=>{
        if (window.syncFailure === 'receipt') throw Error('network');
        return null;
      }}
    }},growth:{
      summary:{invalidate:async () => update()},
      scheduleRead:{invalidate:async () => update()},
      canvas:{fetch:async key => {
        if (window.holdCanvas) await new Promise(resolve => { window.releaseCanvas = resolve; });
        return canvas(key);
      }},
      canvasPreview:{fetch:async work => ({...work,originalTitle:slots()[1].title,previewHash:'hash',targets:[]})}
    }});
    const receipt = () => JSON.parse(sessionStorage.receipt || 'null');
    trpc.growth.resolveAttempt = trpc.growth.requestCancellation = mutation(async input => {
      const row = receipt();
      if(!input.requestId || input.businessId !== businessId || input.workItemId !== 'old' ||
        input.publicationId !== row.publicationId || input.revision !== row.revision) throw Error('GROWTH_VERSION_CONFLICT');
      if (!input.event) row.cancelRequestedAt = '2026-12-26';
      else row.state = input.event;
      row.revision++;
      sessionStorage.receipt = JSON.stringify(row);
      if(sessionStorage.loseAck) {
        sessionStorage.loseAck='';
        throw Error('network');
      }
      return {publicationId:row.publicationId,revision:row.revision};
    });
    trpc.growth.startWork = trpc.growth.changeWorkBasis = mutation(async () => ({}));
    trpc.growth.createCanvas = mutation(async () => {
      sessionStorage.work = 'new';
      return {workItemId:'new'};
    });
    trpc.growth.changeCanvas = mutation(async command => {
      if (command.op === 'target' && !command.active && command.platform === 'tiktok') {
        window.secondPlatform = false;
        return {targetId:'t'};
      }
      if (command.op === 'save' && window.holdSave) await new Promise(resolve => { window.finishSave = resolve; });
      if (command.op === 'save' && command.workItemId === 'new') sessionStorage.body = command.fields.body;
      if (command.op === 'confirm') {
        if (sessionStorage.scenario === 'result') {
          sessionStorage.receipt = JSON.stringify({platform:'x',publicationId:'pub',workItemId:'old',targetId:'x',accountId:'ac',versionId:'v1',revision:1,state:'pending',batch:1,
            kind:'submit',confirmedAt:'2026-12-26',title:'原稿',body:'原文',assets:[]});
          return {publicationId:'pub'};
        }
        window.direct = (window.direct || 0) + 1;
        if (sessionStorage.scenario === 'race') {
          sessionStorage.scenario = 'active';
          throw Error('GROWTH_VERSION_CONFLICT');
        }
      }
      if (command.op === 'derive') sessionStorage.child = command.action;
      return command.op === 'derive' ? {workItemId:'new'} : {};
    });
    const initialCanvas = ({workItemId}) => ({
      businessId,workItemId,source:workItemId === 'new' && sessionStorage.child ? source() : null,title:workItemId === 'new' ? '新作品' : '旧作品',originalTitle:'原题',primary:'x',form:'article',
      view:{workItemId,targets:[{platform:'x',targetId:'x',accountId:'ac',form:media || 'article',version:1,state:'draft',
        reason:receipt()?.cancelRequestedAt && receipt()?.state !== 'cancelled' ? 'cancelling'
          : ['pending','unknown','published'].includes(receipt()?.state) ? receipt().state : null,
        confirmation:sessionStorage.scenario && !receipt() ? {targetId:'x',selectedId:'v1',targetRevision:1,batch:1} : null}],manifestRevision:1},
      receipts:{attempts:receipt()?[receipt()]:[],more:false},
      shared:null,choices:[],details:[{targetId:'x',targetRevision:1,selectedId:'v1',media:[],final:!!sessionStorage.scenario,
        content:{title:'短标题',description:'简介',body:workItemId==='new' ? sessionStorage.body || '新稿' : '原文',assets:[],manual:[],outdated:[]}}]
    });
    const canvas = key => {
      const data = initialCanvas(key);
      const detail = data.details[0];
      const target = data.view.targets[0];
      if (window.unavailable) {
        detail.content = null;
        detail.canReplaceMedia = window.unavailable === 'media';
        if (window.unavailable === 'empty') detail.selectedId = target.version = null;
      }
      if (window.secondPlatform) {
        data.view.targets.push({...target,platform:'tiktok',targetId:'t',form:'video'});
        data.details.push({...detail,targetId:'t'});
      }
      if (window.account) target.accountId = window.account;
      if (window.version) detail.selectedId = window.version;
      return data;
    };
    trpc.growth.canvas = query(key => {
      const data = canvas(key);
      if (daily) {
        data.receipts.attempts = [
          {publicationId:'new-receipt',platform:'tiktok',state:'published',batch:2,confirmedAt:'2026-12-26T11:00Z'},
          {publicationId:'old-receipt',platform:'tiktok',state:'unknown',batch:1,confirmedAt:'2026-12-26T10:00Z'},
        ];
        if (sessionStorage.older) {
          data.receipts.attempts.pop();
          data.receipts.more = true;
        }
        if (sessionStorage.removed) return data;
        data.view.targets.push({...data.view.targets[0],platform:'tiktok',targetId:'t',form:'video'});
        data.details.push({...data.details[0],targetId:'t'});
      }
      return data;
    });
    if (location.search.includes('profileTest')) {
      const read = trpc.growth.canvas.useQuery;
      trpc.growth.canvas.useQuery = key => ({...read(key),isError:!!window.refused});
    }
    trpc.growth.schedulePreview = mutation(async input => ({
      previewHash:'hash',rows:input.changes.map(c => ({...c,platform:'x',active:true,selected:true,oldSchedule:null,oldOverrides:{},oldSource:{}}))
    }));
    trpc.growth.scheduleSave = mutation(async input => {
      if (input.changes.length !== 1 || input.changes[0].targetId !== 'x' || input.changes[0].action !== 'discard') throw Error();
      sessionStorage.scenario = 'discarded';
      return {workItemId:input.workItemId};
    });
    trpc.growth.scheduleRead = {useQuery(input) {
      if(sessionStorage.noPosition) window.calendarCalled=true;
      if (input.workItemId) window.draftKey = input;
      const rows = ['x','youtube'].map((platform,i) => ({
        targetId:platform,platform,active:i === 1 || !['discarded','race','other','result'].includes(sessionStorage.scenario),
        source:{title:'旧作品',description:'介绍'},
        revision:1,token:platform,manifestRevision:1,oldZone:'Asia/Shanghai',oldOverrides:{description:i?'长片介绍':'短帖介绍'},
        oldSchedule:{day:'2026-12-31',time:i?'17:23':'16:42',offset:480},oldSource:{title:'旧作品'},missing:[],conflicts:[]
      }));
      const data = {events:[],works:[],rows:input.workItemId === 'old' ? rows : [],zone:'Asia/Shanghai',today:'2026-12-26'};
      return {...answer(data),isError:sessionStorage.scenario === 'error',refetch:async () => update()};
    }};
  `;
beforeAll(async () => {
  html = await buildWorkspacePage(fixture);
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

it.each([['copy','复制选题'],['angle','换角度'],['split','拆成新选题']])('R8 shows the source and action on the %s child', async (action,label) => {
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
    await ui(page).toHaveURL(/slot=work-new/);
    const body = page.getByRole('textbox',{name:'正文',exact:true});
    await body.fill('独立新稿');
    await page.getByRole('button',{name:'保存平台稿'}).click();
    await ui(page.getByText('X 已另存新版，其他平台不变。')).toBeVisible();
    await page.reload();
    await ui(body).toHaveValue('独立新稿');
    await ui(source).toBeVisible();
    await page.getByText('刷新画布').click();
    await ui(page.getByText('已读取最新版本。')).toBeVisible();
    await ui(source).toBeVisible();
    await page.getByRole('button',{name:'返回作品',exact:true}).click();
    await ui(page.getByRole('heading',{name:'旧作品'})).toBeVisible();
    await ui(source).toHaveCount(0);
    await ui(body).toHaveValue('原文');
    await page.getByRole('button',{name:'返回作品',exact:true}).click();
    await page.getByRole('main').getByRole('button',{name:/新作品.*创建/}).click();
    await ui(source).toBeVisible();
    await ui(body).toHaveValue('独立新稿');
    expect(errors).toEqual([]);
  } finally { await close(); }
}, 15000);

it('lists a new work even if the creation shortcut is skipped', async () => {
  const {page,close,errors} = await openTab(browser,html,{summary});
  try {
    await page.goto(base+'works&slot=old');
    await page.getByText('复制、换角度或拆题').click();
    await page.getByLabel('新作品标题').fill('新作品');
    await page.getByText('核对新选题').click();
    await page.getByText('确认另建 X 作品').click();
    await ui(page.getByText('进入新作品')).toBeVisible();
    await page.getByRole('button',{name:'返回作品',exact:true}).click();
    await ui(page.getByRole('main').getByRole('button',{name:/新作品.*创建/})).toBeVisible();
    expect(errors).toEqual([]);
  } finally { await close(); }
},15000);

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

it.each([true,false])('guards Forward and restores history order with Navigation API %s', async modern => {
  const { page, close, errors } = await openTab(browser, html, { summary });
  page.setDefaultTimeout(3500);
  try {
    if (!modern) await page.addInitScript(() => Object.defineProperty(window,'navigation',{value:undefined}));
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
  const { page, close, errors } = await openTab(browser, html, { summary });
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

it.each(['成功','失败','取消'])('drives simulated %s through the workspace receipt panel', async outcome => {
  const { page, errors, close } = await openTab(browser,html,{summary});
  page.setDefaultTimeout(4000);
  const press = (name:string) => page.getByRole('button',{name,exact:true}).click();
  const check = async () => {
    await press('查回原结果');
    await ui(page.getByText('仅模拟结果 · 不会真实发布')).toBeVisible();
  };
  try {
    await page.addInitScript(failure => {
      sessionStorage.scenario = 'result';
      if (failure) sessionStorage.loseAck = '1';
    },outcome === '失败');
    await page.goto(base+'works&slot=old');
    await press('核对模拟提交');
    await press('确认模拟提交');
    await ui(page.getByText(/第 1 批 · 等待结果/)).toBeVisible();
    await check();
    if (outcome === '取消') {
      await press('模拟结果未知');
      await ui(page.getByText(/第 1 批 · 结果待查/)).toBeVisible();
      await check();
      await page.getByText('申请取消模拟',{exact:true}).click();
      await press('确认申请取消');
      await ui(page.getByText(/第 1 批 · 取消待确认/)).toBeVisible();
      await check();
      await press('模拟取消成功');
    } else await press('模拟'+outcome);
    if (outcome === '失败') {
      await ui(page.getByText(/没有收到确定结果/)).toBeVisible();
      await press('刷新画布');
      await ui(page.getByText(/已查回更新的模拟回执/)).toBeVisible();
      await ui(page.getByRole('button',{name:'核对原请求'})).toHaveCount(0);
    }
    const result = page.getByText('X · 第 1 批 · '+({成功:'模拟成功',失败:'明确失败',取消:'已取消'}[outcome]));
    await ui(result).toBeVisible();
    await page.reload();
    await press('查看模拟回执');
    await ui(result).toBeVisible();
    await press('查回原结果');
    await ui(page.getByText('仅模拟结果 · 不会真实发布')).toHaveCount(0);
    await ui(page.getByRole('button',{name:'查回原结果'})).toHaveCount(1);
    expect(errors).toEqual([]);
  } finally { await close(); }
},20000);

it('does not request drafts for a brand without positions or expose the canvas without the server flag', async () => {
  const {page,close} = await openTab(browser,html,{summary});
  try {
    await page.addInitScript(() => { sessionStorage.noPosition='1'; sessionStorage.legacy='1'; });
    await page.goto(base+'works');
    await ui(page.getByRole('main').getByRole('button',{name:/旧作品/})).toBeVisible();
    await ui(page.getByText('草案待查')).toHaveCount(0);
    expect(await page.evaluate('window.calendarCalled')).toBeUndefined();
    await page.goto(base+'topics&slot=first');
    await ui(page.getByText('就做这条')).toBeVisible();
    await ui(page.getByText('核对开作依据')).toHaveCount(0);
  } finally { await close(); }
},15000);

it.each([false, true])('selects the simulated task on an added target (outside latest receipts: %s)', async older => {
  const { page, close, errors } = await openTab(browser, html, { summary });
  try {
    if (older) await page.addInitScript(() => { sessionStorage.older = '1'; });
    await page.goto(base + 'topics&slot=first&daily');
    await page.getByLabel('今天的安排').getByText('核对成片').click();
    await ui(page).toHaveURL(/platform=tiktok.*slot=old/);
    await ui(page.getByLabel('稿件范围').getByRole('button', { name: /TikTok/ })).toHaveAttribute('aria-pressed', 'true');
    await ui(page.getByRole('button', { name: '回执', exact: true })).toHaveAttribute('aria-pressed', 'true');
    await ui(page.getByText('今日任务对应回执')).toBeVisible();
    await ui(page.getByText('TikTok · 第 1 批')).toBeVisible();
    await ui(page.getByText('TikTok · 第 2 批')).toHaveCount(0);
    await page.getByText('查看全部回执').click();
    await ui(page.getByText('TikTok · 第 2 批')).toBeVisible();
    expect(errors).toEqual([]);
  } finally { await close(); }
});

// Seekable local fixture: ffmpeg -f lavfi -i color=blue:s=16x16:r=4:d=2 -an -c:v libvpx -bitexact sample.webm
const sample = Buffer.from([
  'GkXfo59ChoEBQveBAULygQRC84EIQoKEd2VibUKHgQJChYECGFOAZwEAAAAAAAJ1EU2bdLpNu4tTq4QVSalmU6yBoU27i1Or',
  'hBZUrmtTrIHGTbuMU6uEElTDZ1OsggEiTbuMU6uEHFO7a1OsggJf7AEAAAAAAABZAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA',
  'AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAVSalmoCrX',
  'sYMPQkBNgIRMYXZmV0GETGF2ZkSJiECfQAAAAAAAFlSua9euAQAAAAAAAE7XgQFzxYgAAAAAAAAAAZyBACK1nIN1bmSIgQCG',
  'hVZfVlA4g4EBI+ODhA7msoDgkLCBELqBEJqBAlWwhFW5gQFV7oEA7AEAAAAAAAACAAASVMNn0HNzzWPAi2PFiAAAAAAAAAAB',
  'Z8iYRaOHRU5DT0RFUkSHi0xhdmMgbGlidnB4Z8ihRaOIRFVSQVRJT05Eh5MwMDowMDowMi4wMDAwMDAwMDAAH0O2dUDi54EA',
  'o7yBAACAsAIAnQEqEAAQAABHCIWFiIWEiAICAnWqA/gCDP0oAP7/TRL//FhX8WFfxYV/8WFf/PzO7cX85gCjlYEA+gCxAQAF',
  'EKwAGAAYWC/0AAgAAKOVgQH0ALEBAAUQrAAYABhYL/QACAAAo5WBAu4AsQEABRCsABgAGFgv9AAIAACjlYED6ACxAQAFEKwA',
  'GAAYWC/0AAgAAKOVgQTiALEBAAUQrAAYABhYL/QACAAAo5WBBdwAsQEABRCsABgAGFgv9AAIAACjlYEG1gCxAQAFEBAUYABh',
  'YL/QACAAABxTu2uRu4+zgQC3iveBAfGCAXfwgQM=',
].join(''), 'base64');

it('shows the selected 4K thumbnail after browsing 50 more images within the minute limit', async () => {
  const { page, errors, close } = await openTab(browser,html,{summary});
  page.setDefaultTimeout(4500);
  try {
    await page.addInitScript(() => { sessionStorage.album = '1'; });
    await page.goto(base+'works&slot=old&media=image_text');
    const button = (name:string) => page.getByRole('button',{name,exact:true});
    const choices = page.getByRole('button',{name:/^选择 (4K|图)/});
    const scroll = () => choices.evaluateAll(async buttons => {
      for (const el of buttons) {
        el.scrollIntoView({block:'center',behavior:'instant'});
        await new Promise(resolve => requestAnimationFrame(resolve));
      }
    });
    await button('选图片').click();
    await ui(choices).toHaveCount(50);
    await scroll();
    await ui(page.getByRole('img',{name:/^(4K|图)/})).toHaveCount(50);
    await button('下一页').click();
    await ui(page.getByRole('img',{name:'图50'})).toBeVisible();
    await button('回到第一页').click();
    await ui(choices).toHaveCount(50);
    await scroll();
    await button('选择 4K · 未归属').click();
    const selected = page.locator('article img[alt="4K"]');
    await page.locator('article').getByText('1. 4K',{exact:true}).scrollIntoViewIfNeeded();
    await selected.evaluate((el:HTMLImageElement) => el.decode());
    await ui(page.getByRole('img',{name:/^(4K|图)/})).toHaveCount(51);
    expect(await page.evaluate('window.thumbs')).toBe(51);
    expect(await page.evaluate('window.reads')).toBeUndefined();
    expect(errors).toEqual([]);
  } finally { await close(); }
}, 20000);

it.each(['image_text','video'])('orders %s and saves explicit claims once after a dropped response', async form => {
  const {page,errors,close} = await openTab(browser,html,{summary});
  page.setDefaultTimeout(4500);
  try {
    await page.goto(base+'works&slot=old&media='+form);
    const video = form === 'video';
    const button = (name:string) => page.getByRole('button',{name,exact:true});
    await page.route('https://*.r2.cloudflarestorage.com/**', async route => {
      if (video) {
        const start = Number(route.request().headers().range?.match(/bytes=(\d+)/)?.[1] ?? 0);
        return route.fulfill({status:206, body:sample.subarray(start), contentType:'video/webm',
          headers:{'Accept-Ranges':'bytes','Content-Range':'bytes '+start+'-'+(sample.length-1)+'/'+sample.length}});
      }
      await route.abort();
    });
    await button(video?'选成片':'选图片').click();
    if (video) {
      await button('播放 泥').click();
      await page.waitForFunction(() => (document.querySelector('video')?.currentTime ?? 0) > 0);
      const player = page.locator('video');
      await player.evaluate((v: HTMLVideoElement) => {
        v.pause();
        v.volume = 0.2;
        v.muted = true;
        v.currentTime = 0.8;
      });
      await page.waitForFunction(() => !document.querySelector('video')?.seeking);
      await player.dispatchEvent('error');
      await page.waitForFunction(() => {
        const v = document.querySelector('video');
        return v?.src.endsWith('request=2') && v.paused && Math.abs(v.currentTime - 0.8) < 0.05;
      });
      expect(await player.evaluate((v: HTMLVideoElement) => [v.muted, v.volume])).toEqual([true, 0.2]);
      await page.clock.setFixedTime(new Date(Date.now() + 61_000));
      await player.dispatchEvent('error');
      await page.waitForFunction(() => {
        const v = document.querySelector('video');
        return v?.src.endsWith('request=3') && v.paused && Math.abs(v.currentTime - 0.8) < 0.05;
      });
      await page.clock.setFixedTime(new Date(Date.now() + 122_000));
      await player.evaluate(async (v: HTMLVideoElement) => {
        await v.play();
        v.dispatchEvent(new Event('error'));
      });
      await page.waitForFunction(() => {
        const v = document.querySelector('video');
        return v?.src.endsWith('request=4') && v.currentTime > 0.9;
      });
      await player.dispatchEvent('error');
      await button('预览失败，重试 泥').waitFor();
      expect(await page.evaluate('window.reads')).toBe(4);
    } else {
      await ui(page.getByRole('img',{name:'泥',exact:true})).toBeVisible();
      await button('预览失败，重试 釉').click();
      await page.waitForFunction(() => ['泥','釉'].every(name =>
        Array.from(document.images).some(img => img.alt === name && img.src.startsWith('data:image/jpeg;base64,') && img.naturalWidth > 0)));
    }
    expect(await page.evaluate('window.sent')).toBeUndefined();
    await button('选择 泥 · 未归属').click();
    await button((video?'替换为':'选择')+' 釉 · 未归属').click();
    if (!video) await button('上移').click();
    const save = button('保存平台稿');
    page.once('dialog',prompt=>prompt.dismiss());
    await save.click();
    expect(await page.evaluate('window.sent')).toBeUndefined();
    let question = '';
    page.once('dialog',prompt=>{ question=prompt.message(); void prompt.accept(); });
    await save.click();
    await page.waitForFunction('window.checked');
    expect(question).toContain('花园');
    expect(question).toContain('小花');
    expect(await page.evaluate('sent.command.assets.map(a=>[a.id,a.order,a.grant??null])'))
      .toEqual(video?[['釉',1,null]]:[['釉',1,null],['泥',2,null]]);
    expect(await page.evaluate('sent.claims.map(c=>c.id)')).toEqual(video?['釉']:['釉','泥']);
    expect(errors).toEqual([]);
  } finally { await close(); }
}, 25000);

it.each(['image_text', 'video'])('distinguishes a hidden %s draft from one never written', async form => {
  const { page, errors, close } = await openTab(browser, html, { summary });
  try {
    await page.addInitScript(() => { Reflect.set(window, 'unavailable', 'media'); });
    await page.goto(base + 'works&slot=old&media=' + form);
    const canvas = page.getByLabel('平台制作画布');
    const preview = canvas.locator('aside');
    await ui(preview).toContainText('原稿还在');
    await ui(preview).not.toContainText('还没有稿件');
    const documents = canvas.getByRole('link', { name:'资料库 → 我的文档' });
    await ui(documents).toHaveAttribute('href', '/app/library?tab=documents');
    await ui(documents).toHaveAttribute('target', '_blank');
    await ui(canvas).toContainText('改回「自写」');
    await ui(canvas).toContainText('再刷新画布');
    await ui(canvas).toContainText('断开账号，仅改用途无法恢复');
    await ui(canvas).toContainText('撤回授权');
    await ui(canvas).toContainText('更换或移除素材');
    const refresh = async (value: string) => {
      await page.evaluate(next => { Reflect.set(window, 'unavailable', next); }, value);
      await canvas.getByRole('button', { name:'刷新画布' }).click();
    };
    await refresh('');
    await ui(preview).toContainText('原文');
    await refresh('source');
    await ui(preview).toContainText('来源');
    await ui(preview).not.toContainText('还没有稿件');
    await ui(canvas).not.toContainText('改回「自写」');
    await refresh('empty');
    await ui(preview).toContainText('还没有稿件');
    expect(errors).toEqual([]);
  } finally { await close(); }
}, 20000);

it('keeps one lookup across refresh and drops previous receipt content on scope changes', async () => {
  const { page, errors, close } = await openTab(browser, html, { summary });
  const press = (name: string) => page.getByRole('button', { name, exact:true }).click();
  const panel = page.getByLabel('平台制作画布').locator('aside');
  try {
    await page.addInitScript(() => {
      sessionStorage.receipt = JSON.stringify({
        workItemId:'old', platform:'x', targetId:'x', accountId:'ac', versionId:'v1', publicationId:'pub',
        revision:1, state:'pending', batch:1, kind:'submit', confirmedAt:'2026-12-26',
        title:'薄荷种植记录', body:'窗台上的薄荷长出了新叶。', assets:[],
      });
      Object.assign(window, { holdCanvas:true, secondPlatform:true });
    });
    await page.goto(base + 'works&slot=old');
    await press('查看模拟回执');
    await press('刷新画布');
    await page.waitForFunction('window.releaseCanvas');
    await press('查回原结果');
    await ui(panel).toContainText('画布刷新后将自动查回原结果。');
    await page.evaluate('window.holdCanvas = false; window.releaseCanvas()');
    await ui(page.getByText('已读取最新版本。')).toBeVisible();
    await ui(panel).toContainText('窗台上的薄荷');
    await page.evaluate('window.holdReceipt = true');
    await press('查回原结果');
    await page.waitForFunction('window.releaseReceipt');
    await page.evaluate(() => {
      Reflect.set(window, 'holdReceipt', false);
      const { body, ...rest } = JSON.parse(sessionStorage.receipt);
      sessionStorage.original = body;
      sessionStorage.receipt = JSON.stringify({ ...rest, contentUnavailable:true });
    });
    await press('刷新画布');
    await ui(panel).toContainText('原稿来源不可用，仅显示结果。');
    await page.evaluate('window.releaseReceipt()');
    await ui(panel).not.toContainText('窗台上的薄荷');
    await ui(panel).toContainText('原稿来源不可用，仅显示结果。');
    await page.evaluate(() => {
      sessionStorage.receipt = JSON.stringify({ ...JSON.parse(sessionStorage.receipt), body:sessionStorage.original, contentUnavailable:false });
    });
    await press('刷新画布');
    await ui(panel).toContainText('窗台上的薄荷');
    await page.evaluate('window.unavailable = "media"');
    await press('刷新画布');
    await ui(panel).toContainText('原稿来源不可用，仅显示结果。');
    await ui(panel).not.toContainText('窗台上的薄荷');
    await page.evaluate('window.unavailable = ""');
    await press('刷新画布');
    await ui(panel).toContainText('窗台上的薄荷');
    await press('TikTok · v1');
    await ui(panel).not.toContainText('窗台上的薄荷');
    await press('X · v1');
    await press('查回原结果');
    await ui(panel).toContainText('窗台上的薄荷');
    await page.evaluate('window.version = "v2"');
    await press('刷新画布');
    await ui(panel).not.toContainText('窗台上的薄荷');
    await page.evaluate('window.version = "v1"; window.account = "other"');
    await press('刷新画布');
    await press('查回原结果');
    await ui(panel).toContainText('暂时无法查回');
    await ui(panel).not.toContainText('窗台上的薄荷');
    await page.evaluate('sessionStorage.work = "new"');
    await page.goto(base + 'works&slot=first');
    await ui(page.getByRole('heading', { name:'新作品' })).toBeVisible();
    await press('查看模拟回执');
    await press('查回原结果');
    await ui(panel).toContainText('暂时无法查回');
    await ui(panel).not.toContainText('窗台上的薄荷');
    expect(errors).toEqual([]);
  } finally { await close(); }
}, 25000);

it('reads a failed receipt for an absent platform after removing it from the canvas', async () => {
  const { page, errors, close } = await openTab(browser, html, { summary });
  const press = (name: string) => page.getByRole('button', { name, exact:true }).click();
  const panel = page.getByLabel('平台制作画布').locator('aside');
  try {
    await page.addInitScript(() => {
      Reflect.set(window, 'secondPlatform', true);
      sessionStorage.receipt = JSON.stringify({
        workItemId:'old', platform:'tiktok', targetId:'t', accountId:'ac', versionId:'v1', publicationId:'pub',
        revision:2, state:'failed', batch:1, kind:'submit', confirmedAt:'2026-12-26',
        title:'薄荷种植记录', body:'撤下前保存的脚本', assets:[],
      });
    });
    await page.goto(base + 'works&slot=old');
    await press('TikTok · v1');
    await press('调整平台');
    await page.getByText('撤下 TikTok', { exact:true }).click();
    await press('确认撤下');
    await ui(page.getByText('已撤下平台，历史仍保留。')).toBeVisible();
    await ui(page.getByLabel('稿件范围')).not.toContainText('TikTok');
    await press('回执');
    await press('查回原结果');
    await ui(panel).toContainText('TikTok · 第 1 批 · 明确失败');
    await ui(panel).toContainText('撤下前保存的脚本');
    await page.evaluate(() => {
      sessionStorage.receipt = JSON.stringify({ ...JSON.parse(sessionStorage.receipt), platform:'instagram' });
    });
    await press('查回原结果');
    await ui(panel).toContainText('暂时无法查回');
    await ui(panel).not.toContainText('撤下前保存的脚本');
    expect(errors).toEqual([]);
  } finally { await close(); }
}, 20000);

it('allows recording an outcome for an absent platform with unavailable content', async () => {
  const { page, errors, close } = await openTab(browser, html, { summary });
  const panel = page.getByLabel('平台制作画布').locator('aside');
  try {
    await page.addInitScript(() => {
      sessionStorage.receipt = JSON.stringify({
        workItemId:'old', platform:'tiktok', targetId:'t', accountId:'ac', versionId:'v1', publicationId:'pub',
        revision:1, state:'pending', batch:1, kind:'submit', confirmedAt:'2026-12-26', contentUnavailable:true,
      });
    });
    await page.goto(base + 'works&slot=old');
    await ui(page.getByLabel('稿件范围')).not.toContainText('TikTok');
    await page.getByRole('button', { name:'查看模拟回执' }).click();
    await panel.getByRole('button', { name:'查回原结果' }).click();
    await ui(panel).toContainText('原稿来源不可用，仅显示结果。');
    await ui(panel.getByRole('article')).toHaveCount(0);
    await panel.getByRole('button', { name:'模拟失败' }).click();
    await ui(panel).toContainText('TikTok · 第 1 批 · 明确失败');
    await ui(panel).toContainText('原稿来源不可用，仅显示结果。');
    await ui(panel.getByRole('button', { name:'模拟失败' })).toHaveCount(0);
    expect(await page.evaluate(() => JSON.parse(sessionStorage.receipt).revision)).toBe(2);
    expect(errors).toEqual([]);
  } finally { await close(); }
}, 20000);

it.each([false, true])('opens the daily receipt for an absent platform without leaking it on switch (older: %s)', async older => {
  const { page, errors, close } = await openTab(browser, html, { summary });
  const panel = page.getByLabel('平台制作画布').locator('aside');
  try {
    await page.addInitScript(isOlder => {
      sessionStorage.removed = '1';
      if (isOlder) sessionStorage.older = '1';
    }, older);
    await page.goto(base + 'topics&slot=first&daily');
    await page.getByLabel('今天的安排').getByText('核对成片').click();
    await ui(panel).toContainText('今日任务对应回执');
    await ui(panel).toContainText('TikTok · 第 1 批');
    await ui(panel).not.toContainText('TikTok · 第 2 批');
    const lookup = panel.getByRole('button', { name:'查回原结果' });
    await ui(lookup).toBeEnabled();
    if (!older) await lookup.click();
    await ui(panel).toContainText('原稿来源不可用，仅显示结果。');
    await page.getByRole('button', { name:'共用稿', exact:true }).click();
    await ui(panel).not.toContainText('今日任务对应回执');
    await ui(panel).not.toContainText('原稿来源不可用，仅显示结果。');
    await ui(panel).toContainText('TikTok · 第 2 批');
    expect(errors).toEqual([]);
  } finally { await close(); }
}, 20000);

it('checks account before opening and keeps edits across a failed profile refresh and recovery', async () => {
  const { page, errors, close } = await openTab(browser, html, { summary });
  try {
    await page.goto(base + 'works&slot=old&profileTest=1');
    const body = page.getByRole('textbox', {name:'正文',exact:true});
    const retry = page.getByRole('button',{name:/未能核对账号/});
    await ui(retry).toBeVisible();
    await ui(body).toHaveCount(0);
    await retry.click();
    await body.fill('未保存正文');
    for (const failed of [500,false,true,false]) {
      await page.evaluate(async value => {
        (window as unknown as {failProfile:(v:boolean|number)=>void}).failProfile(value);
        await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
      },failed);
      await ui(body).toHaveValue('未保存正文');
      await ui(page.getByText('未存')).toBeVisible();
    }
    expect(errors).toEqual([]);
  } finally { await close(); }
}, 20000);

it.each([401,403,'switch','refused'])('drops the prior draft on focus refresh: %s', async outcome => {
  const { page, errors, close } = await openTab(browser, html, { summary });
  try {
    await page.goto(base + 'works&slot=old&profileTest=1');
    const retry = page.getByRole('button',{name:/未能核对账号/});
    await retry.click();
    const body = page.getByRole('textbox',{name:'正文',exact:true});
    await body.fill('前一人的草稿');
    await page.evaluate(value => {
      if (value === 'refused') Reflect.set(window,'refused',true);
      (window as unknown as {failProfile:(v:string|number)=>void}).failProfile(value === 'refused' ? 'switch' : value);
    },outcome);
    if (outcome === 'refused') {
      await ui(page.getByRole('button',{name:'重新读取画布'})).toBeVisible();
      await ui(body).toHaveCount(0);
    } else if (outcome === 'switch') await ui(body).not.toHaveValue('前一人的草稿');
    else {
      await ui(retry).toBeVisible();
      await ui(body).toHaveCount(0);
      await retry.click();
      await ui(body).not.toHaveValue('前一人的草稿');
    }
    expect(errors).toEqual([]);
  } finally { await close(); }
},20000);

it.each(['previous','hidden','outside'])('opens the platform canvas from a daily task (%s)', async kind => {
  const { page, close, errors } = await openTab(browser, html, { summary });
  try {
    await page.addInitScript(value => { sessionStorage.dayTask = value; }, kind);
    await page.goto(base + 'topics');
    await page.getByLabel('今天的安排').getByText('今日新稿').click();
    await ui(page).toHaveURL(new RegExp('slot=' + (kind === 'outside' ? 'work-' + dayWork : daySlot)));
    await ui(page.getByLabel('稿件范围')).toBeVisible();
    const body = page.getByRole('textbox', { name:'正文', exact:true });
    await body.fill('日任务未存');
    page.once('dialog', dialog => dialog.accept());
    await page.locator('a[href*="/app/library"]').first().click();
    await page.waitForURL('**/app/library?**');
    await page.getByRole('link', { name:'返回作品', exact:true }).click();
    await ui(body).toHaveValue('日任务未存');
    await ui(page.getByRole('button', { name:'X · v1 · 未存', exact:true })).toBeVisible();
    expect(errors).toEqual([]);
  } finally { await close(); }
}, 15000);

it.each([true,false])('preserves the active platform draft until leaving the work (initial calendar %s)', async on => {
  const { page, errors, close } = await openTab(browser, html, { summary });
  page.setDefaultTimeout(4000);
  try {
    if (!on) await page.addInitScript(() => { sessionStorage.noPosition = '1'; });
    await page.goto(base + 'works&slot=old' + (on ? '&daily' : ''));
    const body = page.getByRole('textbox', {name:'正文',exact:true});
    const button = page.getByRole('button',{name:'日历草案'});
    await body.fill('留在原画布');
    await ui(button).toHaveCount(on ? 1 : 0);
    const original = await body.elementHandle();
    for (const change of [on ? 'dayActorId:undefined' : 'dayActorId:"u1"', 'independentWorks:undefined', 'calendarReady:' + !on]) {
      await page.evaluate('window.refreshCapabilities({' + change + ',stamp:2})');
      await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
      expect(await original.evaluate(node => node.isConnected)).toBe(true);
      await ui(body).toHaveValue('留在原画布');
      await ui(button).toHaveCount(on ? 1 : 0);
    }
    page.on('dialog', dialog => void dialog.accept());
    await page.getByRole('button',{name:'返回作品',exact:true}).click();
    await page.getByRole('main').getByRole('button',{name:/旧作品/}).first().click();
    await ui(body).toBeVisible();
    await ui(button).toHaveCount(on ? 0 : 1);
    expect(errors).toEqual([]);
  } finally { await close(); }
}, 20000);

it.each(['before', 'during', 'unseen', 'offline', 'save', 'discard', 'clean'])('protects platform drafts during daily refresh: %s', async timing => {
  const { page, close, errors } = await openTab(browser, html, { summary });
  page.setDefaultTimeout(4000);
  try {
    await page.addInitScript(() => {
      sessionStorage.dayTask = 'outside';
      Reflect.set(window,'secondPlatform',true);
    });
    await page.goto(base + 'topics');
    await page.getByLabel('今天的安排').getByText('今日新稿').click();
    const body = page.getByRole('textbox', { name:'正文', exact:true });
    if (timing !== 'clean') await body.fill('平台草稿未存');
    const scope = page.getByLabel('稿件范围');
    await scope.getByRole('button',{name:/TikTok/}).click();
    const reads = await page.evaluate<number>('window.todayReads');
    const disable = () => page.evaluate('window.dayOff = true; window.refreshCapabilities({dayActorId:undefined, stamp:2})');
    if (timing === 'before') await disable();
    if (timing === 'unseen') await page.evaluate('window.dayOff = true');
    if (timing === 'offline') await page.evaluate('window.failDaily = true');
    if (timing === 'during') await page.evaluate('window.holdSave = true');
    await page.getByRole('button',{name:'另存一版',exact:true}).click();
    if (timing === 'during') {
      await page.waitForFunction('!!window.finishSave');
      await disable();
      await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
      await page.evaluate('window.finishSave()');
    }
    await ui(page.getByText('已另起草稿，原稿与确认不变。')).toBeVisible();
    expect(await page.evaluate('window.refusedDaily')).toBeUndefined();
    if (timing !== 'clean') {
      expect(await page.evaluate('window.todayReads')).toBe(reads);
      await scope.getByRole('button',{name:/X ·/}).click();
      await ui(body).toHaveValue('平台草稿未存');
      if (timing === 'save') {
        await page.getByRole('button',{name:'保存平台稿',exact:true}).click();
      } else {
        page.once('dialog', dialog => dialog.accept());
        await page.getByRole('button',{name:'放弃修改',exact:true}).click();
      }
      await ui(page.getByRole('button',{name:'放弃修改',exact:true})).toHaveCount(0);
    }
    if (timing === 'before' || timing === 'during') {
      expect(await page.evaluate('window.todayReads')).toBe(reads);
    } else {
      await page.waitForFunction(n => Reflect.get(window,'todayReads') > n, reads);
      expect(!!await page.evaluate('window.refusedDaily')).toBe(timing === 'unseen');
    }
    expect(errors).toEqual([]);
  } finally { await close(); }
}, 15000);

it.each(['in flight', 'summary', 408, 409])('keeps a task-only editor when a daily read fails: %s', async timing => {
  const { page, close, errors } = await openTab(browser, html, { summary });
  page.setDefaultTimeout(4000);
  try {
    await page.addInitScript(() => {
      sessionStorage.dayTask = 'outside';
      Reflect.set(window, 'secondPlatform', true);
    });
    await page.goto(base + 'topics');
    const rail = page.getByLabel('今天的安排');
    await rail.getByText('今日新稿').click();
    const scope = page.getByLabel('稿件范围');
    const body = page.getByRole('textbox', { name:'正文', exact:true });
    await ui(body).toBeVisible();
    const url = page.url();
    if (timing === 'in flight') {
      await scope.getByRole('button', { name:/TikTok/ }).click();
      await page.evaluate('window.holdDaily = true');
      await page.getByRole('button', { name:'另存一版', exact:true }).click();
      await page.waitForFunction('!!window.finishDaily');
      await scope.getByRole('button', { name:/X ·/ }).click();
    }
    await body.fill('尚未保存的今日正文');
    await body.evaluate(el => (el as HTMLTextAreaElement).setSelectionRange(2, 5));
    const editor = await body.elementHandle();
    if (typeof timing === 'number') await page.evaluate(status => { Reflect.set(window, 'listStatus', status); }, timing);
    else await page.evaluate('window.failDaily = true');
    if (timing === 'in flight') await page.evaluate('window.holdDaily = false; window.finishDaily()');
    else await page.evaluate('window.refreshCapabilities({stamp:2})');
    await ui(rail).toContainText('任务已变化或暂时无法读取');
    await ui(rail.getByText('今日新稿')).toHaveCount(0);
    expect(page.url()).toBe(url);
    expect(await editor.evaluate(el => el.isConnected)).toBe(true);
    await ui(body).toHaveValue('尚未保存的今日正文');
    await ui(body).toBeFocused();
    expect(await body.evaluate(el => {
      const text = el as HTMLTextAreaElement;
      return [text.selectionStart, text.selectionEnd];
    })).toEqual([2, 5]);
    if (timing !== 'in flight') {
      await page.evaluate('window.failDaily = false; window.listStatus = undefined; window.refreshCapabilities({stamp:3})');
      await ui(rail.getByText('今日新稿')).toBeEnabled();
      await ui(body).toHaveValue('尚未保存的今日正文');
      await page.getByRole('button', { name:'保存平台稿', exact:true }).click();
      await ui(page.getByRole('button', { name:'放弃修改', exact:true })).toHaveCount(0);
    } else {
      page.once('dialog', dialog => dialog.accept());
      await page.getByRole('button', { name:'返回作品', exact:true }).click();
      await ui(body).toHaveCount(0);
      await page.goBack();
      await ui(page).toHaveURL(url);
      await ui(body).toHaveCount(0);
    }
    expect(errors).toEqual([]);
  } finally { await close(); }
}, 15000);

it.each(['denied', 'dayOff', 'wrongBrand', 'withdrawn'])('does not retain a task-only draft after %s', async outcome => {
  const { page, close, errors } = await openTab(browser, html, { summary });
  try {
    await page.addInitScript(() => { sessionStorage.dayTask = 'outside'; });
    await page.goto(base + 'topics');
    const rail = page.getByLabel('今天的安排');
    await rail.getByText('今日新稿').click();
    const body = page.getByRole('textbox', { name:'正文', exact:true });
    await body.fill('只属于当前作品');
    await page.evaluate('window.failDaily = true; window.refreshCapabilities({stamp:2})');
    await ui(rail).toContainText('任务已变化或暂时无法读取');
    await ui(body).toHaveValue('只属于当前作品');
    await page.evaluate('window.failDaily = false; window.' + outcome + ' = true; window.refreshCapabilities({stamp:3})');
    await ui(body).toHaveCount(0);
    await page.evaluate('window.failDaily = true; window.refreshCapabilities({stamp:4})');
    await page.waitForFunction('window.todayReads >= 5');
    await ui(rail).toHaveAttribute('aria-busy', 'false');
    await ui(body).toHaveCount(0);
    expect(errors).toEqual([]);
  } finally { await close(); }
}, 15000);

it.each(['sync', 'receipt', 'second read', 'conflict'])('respects the first task list if the %s fails', async failure => {
  const { page, close, errors } = await openTab(browser, html, { summary });
  try {
    await page.addInitScript(() => { sessionStorage.dayTask = 'outside'; });
    await page.goto(base + 'topics');
    const rail = page.getByLabel('今天的安排');
    await rail.getByText('今日新稿').click();
    const body = page.getByRole('textbox', { name:'正文', exact:true });
    await body.fill('同一项任务保留');
    const refresh = async (mode: string, stamp: number, withdrawn: boolean) => {
      const reads = await page.evaluate<number>('window.todayReads');
      await page.evaluate(({ mode, stamp, withdrawn, reads }) => {
        Object.assign(window, { syncFailure:mode, withdrawn, failRead:mode === 'second read' ? reads + 2 : 0 });
        Reflect.get(window, 'refreshCapabilities')({ stamp });
      }, { mode, stamp, withdrawn, reads });
      await page.waitForFunction(n => Reflect.get(window, 'todayReads') >= n, reads + (mode === 'second read' ? 2 : 1));
      await ui(rail).toHaveAttribute('aria-busy', 'false');
    };
    if (failure === 'receipt') await refresh('sync', 2, false);
    await refresh(failure, 3, false);
    await ui(body).toHaveValue('同一项任务保留');
    await refresh(failure, 4, true);
    await ui(rail.getByText('今日新稿')).toHaveCount(0);
    expect(await body.count()).toBe(0);
    expect(errors).toEqual([]);
  } finally { await close(); }
}, 15000);

it.each(['platform', 'address'])('never carries a task-only editor to another %s on failure', async change => {
  const { page, close, errors } = await openTab(browser, html, { summary });
  try {
    await page.addInitScript(() => { sessionStorage.dayTask = 'outside'; });
    await page.goto(base + 'topics');
    const rail = page.getByLabel('今天的安排');
    await rail.getByText('今日新稿').click();
    const body = page.getByRole('textbox', { name:'正文', exact:true });
    await ui(body).toBeVisible();
    if (change === 'platform') {
      await body.fill('仅限原平台');
      await page.evaluate("window.taskPlatform='tiktok'; window.syncFailure='sync'; window.refreshCapabilities({stamp:2})");
      await ui(rail).toContainText('这次操作的结果还没确认');
    } else {
      await page.evaluate('window.failDaily=true; window.refreshCapabilities({stamp:2})');
      await ui(rail).toContainText('任务已变化或暂时无法读取');
      await ui(body).toBeVisible();
      await page.evaluate(() => {
        const next = new URL(location.href);
        next.searchParams.set('slot', 'work-other');
        history.pushState({}, '', next);
        window.dispatchEvent(new PopStateEvent('popstate'));
      });
    }
    await ui(body).toHaveCount(0, { timeout:1500 });
    expect(errors).toEqual([]);
  } finally { await close(); }
}, 15000);
