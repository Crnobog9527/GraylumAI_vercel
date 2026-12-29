/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
import { writeFile } from 'node:fs/promises';
import { chromium, expect as ui, type Browser, type Page } from '@playwright/test';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { buildWorkspacePage, ORIGIN } from '../__tests__/workspace-test-harness';

let browser: Browser;
let html: string;
const path = '/app/workspace?business=garden&platform=instagram&tab=works&slot=first';
const summary = { source: 'live', brands: [{ id: 'garden', name: '阳台花园', asOf: '2026-12-26', works: [],
  platforms: [{ platform: 'instagram', name: '花园', handle: null, fans: 0, weekNewFans: null, readOn: null }] }] };
beforeAll(async () => {
  html = await buildWorkspacePage(`
    const flags = new URLSearchParams(location.search);
    const enabled = !flags.has('free');
    window.testAccess = {enabled:true};
    window.testSummary = ${JSON.stringify(summary)};
    const query = get => ({useQuery() {
      const [, refresh] = useSummaryState(0);
      return {...answer(get()),refetch:async()=>refresh(x=>x+1)};
    }});
    const saved = trpc.growth.summary.useQuery;
    trpc.growth.summary.useQuery = input => answer({...saved(input).data,
      goals:[{platform:'instagram', positioningVersionId:'active', weeks:[1,2,3,4]}],
      slots:[{id:'first',title:'薄荷分盆',plannedOn:'2026-12-26',platforms:['instagram'],state:'taken',workItemId:'mint'}],
    });
    trpc.firstLoop.access = query(()=>enabled ? { actor:'test',localSimulation:true }:null);
    trpc.user.getEntitlements = query(()=>({level:flags.has('pro')?'pro':enabled?'gold':'free',allowFusionCompare:enabled && !flags.has('denied')}));
    if (flags.has('recheck')) {
      const entitlement = trpc.user.getEntitlements.useQuery;
      trpc.user.getEntitlements.useQuery = () => {
        const [status, change] = useSummaryState(0);
        window.checks ??= new Set();
        window.checks.add(change);
        return { ...entitlement(), isError: !!status, error: status ? {data:{httpStatus:status}} : null };
      };
    }
    const title = '薄荷分盆，先选对花盆';
    const copy = {title,description:'给薄荷新手的分盆指南',version:1};
    trpc.growth.workCopy = query(()=>({copy}));
    const original = {id:'v1',kind:flags.has('video')?'script':'brief',title,contentAvailable:true,version:1,status:'draft',
      body:flags.has('medium')?'薄荷长得快，盆太小根就会挤在一起。先看盆底有没有排水孔，再看土是不是板结。'.repeat(9)
        :flags.has('long')?'First check the drainage holes. '.repeat(400):'先检查盆底的排水孔。\\n轻轻分开根系，填土后再浇水。'};
    const key = 'mock-' + location.search;
    const read = () => JSON.parse(localStorage.getItem(key) || 'null') || [original];
    const write = next => localStorage.setItem(key,JSON.stringify([...read(),next]));
    trpc.opc.library = query(()=>({businesses:[{businessId:'garden',accounts:[{items:[
      {workItemId:'mint',title:'薄荷分盆',sourceAvailable:true,contentType:flags.has('video')?'video':'image_text',content:read(),
        publication:{status:flags.has('locked')?'published':'unpublished'}}
    ]}]}]}));
    const forbid = {useMutation:()=>({mutateAsync:async()=>{window.unexpected=true;throw Error();}})};
    trpc.growth.saveCopy = forbid;
    trpc.opc.saveContentManual = {useMutation:()=>({mutateAsync:async input=>{
      const current = read().at(-1);
      if (input.expectedVersion!==current.version || input.sourceContentId!==current.id || !input.requestId) throw Error();
      const row = {...current,body:input.body,id:'v'+(current.version+1),version:current.version+1,status:'final'};
      window.calls.push('manual');
      write(row);
      return row;
    }})};
    const models = ['模拟 · 青竹','模拟 · 松柏','模拟 · 白桦','模拟 · 银杏'].map((name,i)=>({id:String(i),name}));
    trpc.opc.manuscriptOptions = query(()=>({enabled:true,usable:!flags.has('empty'),models,
      minModels:2,maxModels:3,defaultModelIds:['0','1']}));
    window.calls = [];
    trpc.opc.manuscriptCompare = {useMutation:()=>({mutateAsync:async input=>{
      const {step,modelIds}=input;
      window.calls.push(step.action);
      if(!enabled || input.businessId!=='garden' || input.workItemId!=='mint') throw Error();
      const current = read().at(-1);
      const columns = modelIds.map((id,i)=>({modelId:id,index:i,name:models[id].name,credits:3+Number(id)}));
      if(step.action==='quote'){
        if(flags.has('noquote')) throw Error();
        return {state:'quoted',quote:'offer',credits:columns.reduce((n,c)=>n+c.credits,0),columns};
      }
      if(step.quote!=='offer') throw Error();
      const results = columns.map((c,i)=>{
        const topic = input.includeDescription ? copy.description : title;
        const line = input.quick==='action' ? ['先试试这一步','今天就动手','一起看个例子'][i]+' · '+topic
          : topic+'，'+['先从哪里开始？','第一步怎么做？','最容易忽略什么？'][i];
        const text = input.skill==='opening'?line+'\\n'+current.body:current.body+'\\n'+line;
        return {...c,proposal:c.modelId,text:flags.has('partial') && !i?null:text};
      });
      if(step.action==='compare'){
        if(flags.has('slow')) await new Promise(r=>setTimeout(r,1200));
        return {state:'compared',results};
      }
      if(flags.has('conflict') && current.version===1) write({...current,version:2,id:'v2',body:'另一窗口的手改'});
      if(input.expectedVersion!==read().length || input.sourceContentId!==read().at(-1).id) throw Error('OPC_COMPARE_STALE');
      const picked = results.find(r=>r.modelId===step.modelId && r.proposal===step.proposal);
      if(!picked?.text || !step.requestId) throw Error();
      const row = {...current,body:picked.text,id:'v'+(read().length+1),version:read().length+1,status:'final'};
      write(row);
      if(flags.has('lost')) throw Error();
      return {state:'saved',row};
    }})};
  `);
  if (process.env.G3_PREVIEW) await writeFile(process.env.G3_PREVIEW, html);
  browser = await chromium.launch();
}, 60000);
afterAll(async () => { await browser?.close(); });

const button = (page: Page, name: string) => page.getByRole('button', { name, exact: true });
async function open(flags: string, width = 1280) {
  const page = await browser.newPage({ viewport: { width, height: width === 1440 ? 900 : 800 } });
  page.setDefaultTimeout(3500);
  const errors: string[] = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.route('**/*', route => route.request().isNavigationRequest()
    ? route.fulfill({ contentType: 'text/html', body: html }) : route.fulfill({ status: 204 }));
  await page.goto(ORIGIN + path + flags);
  await button(page,'全部展开').click();
  const click = (name: string) => button(page, name).click();
  return { page, click, dialog: page.getByRole('dialog'), body: page.getByRole('textbox',{name:'正文',exact:true}),
    calls: () => page.evaluate('window.calls'), close: async () => {
      expect(await page.evaluate('!!window.unexpected')).toBe(false);
      await page.close();
      expect(errors).toEqual([]);
    } };
}

it.each([1280,1440])('quotes the chosen models and adopts one proposal only on explicit confirmation at %i', async width => {
  const f = await open(width === 1440 ? '&video' : '',width);
  try {
    await ui(f.page.getByLabel('对话输入')).toHaveCount(0);
    await f.click('多版对比');
    await f.click('补充结尾');
    await f.click('给一个行动建议');
    await f.click('带入简介');
    await f.click('3 版');
    await ui(button(f.page,'模拟 · 银杏')).toBeDisabled();
    await f.click('模拟 · 松柏');
    await f.click('查看报价');
    await ui(f.dialog).toContainText('最多 8 积分');
    expect(await f.calls()).toEqual(['quote']);
    await f.click('重新选择');
    await f.click('查看报价');
    await f.click('开始模拟对比');
    await ui(f.dialog.locator('article')).toHaveCount(3);
    await ui(f.dialog.locator('mark').first()).toContainText('先试试这一步 · 给薄荷新手的分盆指南');
    await ui(button(f.page,'采纳并另存新版')).toBeDisabled();
    await button(f.page,'选这版').first().click();
    await button(f.page,'选这版').click();
    await f.click('移除');
    await ui(f.dialog.locator('article')).toHaveCount(2);
    await button(f.page,'采纳并另存新版').evaluate(node=>{(node as HTMLElement).click();(node as HTMLElement).click();});
    await ui(f.dialog).toHaveCount(0);
    expect(await f.calls()).toEqual(['quote','quote','compare','adopt']);
    await ui(f.body).toHaveValue(/浇水。\n今天就动手 · 给薄荷新手的分盆指南$/);
    await f.page.reload();
    await f.click('全部展开');
    await ui(f.body).toHaveValue(/今天就动手/);
    await f.click(width === 1440 ? '口播稿历史版本' : '正文历史版本');
    await ui(f.dialog).toContainText('第 2 版 / 共 2 版');
  } finally { await f.close(); }
});
it.each(['&pro','&denied','&free','&locked'])('has no new proposal action without access (%s)',async flags=>{
  const f = await open(flags);
  try {
    await ui(f.body).toBeVisible();
    await ui(button(f.page,'多版对比')).toHaveCount(0);
    expect(await f.calls()).toEqual([]);
  } finally { await f.close(); }
});
it('fails closed without a price',async()=>{
  const f = await open('&noquote');
  try {
    await f.click('多版对比');
    await f.click('查看报价');
    await ui(f.dialog.getByRole('alert')).toBeVisible();
    await ui(button(f.page,'开始模拟对比')).toHaveCount(0);
    expect(await f.calls()).toEqual(['quote']);
  } finally { await f.close(); }
});
it.each(['&partial','&slow','&lost','&conflict'])('protects the manuscript through partial or late responses (%s)',async flags=>{
  const f = await open(flags);
  try {
    await f.click('多版对比');
    await f.click('查看报价');
    await f.click('开始模拟对比');
    if (flags === '&slow') {
      await f.page.keyboard.press('Escape');
      await f.body.fill('本地手改');
      await f.page.waitForTimeout(1300);
      await ui(f.body).toHaveValue('本地手改');
      await ui(button(f.page,'多版对比')).toBeDisabled();
      await ui(f.page.getByText('先保存修改，再对比。')).toBeVisible();
      expect(await f.calls()).toEqual(['quote','compare']);
      return;
    }
    if (flags === '&partial') {
      await ui(f.dialog.getByRole('alert')).toContainText('未生成可用稿件');
      await f.click('选这版');
      await f.click('拒绝全部');
      await ui(f.body).toHaveValue(/^先检查盆底/);
      expect(await f.calls()).toEqual(['quote','compare']);
      return;
    }
    await button(f.page,'选这版').first().click();
    await f.click('采纳并另存新版');
    await ui(f.body).toHaveValue(flags === '&lost' ? /先从哪里开始/ : /另一窗口的手改/);
    await ui(f.page.getByRole('alert')).toContainText(flags === '&lost' ? '未收到保存确认' : '已变化');
    expect(await f.calls()).toEqual(['quote','compare','adopt']);
  } finally { await f.close(); }
});

it('keeps the old long manuscript readable and allows an explicit manual save back as a third version',async()=>{
  const f = await open('&long');
  try {
    await f.click('多版对比');
    await f.click('查看报价');
    await f.click('开始模拟对比');
    await ui(f.dialog.locator('article').last()).toContainText('First check');
    await button(f.page,'选这版').first().click();
    await f.click('采纳并另存新版');
    await f.click('正文历史版本');
    const previous = await f.dialog.locator('article').first().locator('p').last().innerText();
    expect(previous).toMatch(/^First check/);
    await f.page.keyboard.press('Escape');
    await f.body.fill(previous);
    await f.click('保存正文');
    await ui(f.page.getByText('正文已存为第 3 版。')).toBeVisible();
    expect(await f.calls()).toEqual(['quote','compare','adopt','manual']);
  } finally { await f.close(); }
});

it.each([1280, 1440])('shows the change and complete controls without manual scrolling at %i', async width => {
  const f = await open('&medium', width);
  try {
    for (const skill of ['强化开头', '补充结尾']) {
      for (const count of [2, 3]) {
        await f.click('多版对比');
        await f.click(skill);
        await f.click(count + ' 版');
        await f.click('查看报价');
        await f.click('开始模拟对比');
        await ui(f.dialog.locator('article')).toHaveCount(count + 1);
        const visible = await f.dialog.evaluate(dialog => {
          const articles = Array.from(dialog.querySelectorAll('article'));
          const clipped = (element: Element) => {
            const rect = element.getBoundingClientRect();
            for (let parent = element.parentElement; parent; parent = parent.parentElement) {
              const box = parent.getBoundingClientRect();
              if (rect.top < box.top - 1 || rect.bottom > box.bottom + 1) return true;
              if (parent === dialog) break;
            }
            return rect.bottom > window.innerHeight;
          };
          return articles.map((article, i) => {
            const mark = article.querySelector('mark');
            const text = article.querySelector('p')!;
            return {
              controls: !Array.from(article.querySelectorAll('button')).some(clipped),
              change: i === 0 || (!!mark && !clipped(mark)),
              end: text.scrollHeight - text.scrollTop - text.clientHeight <= 1,
            };
          });
        });
        for (const item of visible) {
          expect(item.controls).toBe(true);
          expect(item.change).toBe(true);
          if (skill === '补充结尾') expect(item.end).toBe(true);
        }
        await f.click('拒绝全部');
      }
    }
  } finally { await f.close(); }
}, 20000);

it('keeps comparison results on a membership timeout and hides them on refusal', async () => {
  const f = await open('&recheck');
  try {
    await f.click('多版对比');
    await f.click('查看报价');
    await f.click('开始模拟对比');
    const results = f.dialog.locator('article');
    await ui(results).toHaveCount(3, { timeout: 1200 });
    await f.page.evaluate('window.checks.forEach(change => change(503))');
    await ui(f.page.locator('main')).toContainText('会员资格暂时未能更新', { timeout: 1200 });
    await ui(results).toHaveCount(3, { timeout: 1500 });
    await f.page.evaluate('window.checks.forEach(change => change(403))');
    await ui(results).toHaveCount(0);
  } finally { await f.close(); }
});
