/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
import { chromium, expect as ui, type Browser } from '@playwright/test';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { buildWorkspacePage, openTab, ORIGIN } from '../__tests__/workspace-test-harness';

// Preview only. No application entry, service grant or publishing action.
const fixture = `
  import { createElement as el, useState as state } from 'react';
  import { createRoot as mount } from 'react-dom/client';
  import { Today } from '@/components/workspace-v3/goal-canvas/today';
  const uuid = n => '50000000-0000-4000-a000-' + String(n).padStart(12,'0');
  const businessId=uuid(1), actorId=uuid(2);
  const demo = window.todayDemo = { writes:[], reads:[], lost:false, conflict:false, pending:null };
  const tasks = [
    ['failed','publish','为什么拉坯时杯口会歪？',['youtube'],'P1'],
    ['paused','publish','给新手的三种上釉方法',['instagram'],'P0'],
    ['open','start','一只杯子要烧几次？',['youtube','instagram'],'P0'],
    ['unknown','publish','窑炉里的颜色变化',['youtube'],'P1'],
    ['await_review','review','茶杯把手怎么接才牢',['instagram'],'P2'],
    ['done','final','开窑前最后一次检查',['youtube'],'P2'],
    ['done','publish','用一块泥做一只碗',['instagram'],'P2'],
  ].map(([status,node,label,platforms,auto],i)=>({
    taskKey:'key/'+i,slotId:uuid(10+i),workId:node==='start'?null:uuid(20+i),stageId:uuid(3),
    publicationId:['publish','review'].includes(node)?uuid(30+i):null,revision:1,manual:i===0&&location.search.includes('readonly')?'P2':null,
    dueOn:auto==='P2'?null:auto==='P0'?'2026-12-29':'2026-12-31',reason:auto==='P2'?'no_date':auto==='P0'?'imminent':'soon',
    remaining:2,node,platforms,status,label,auto,simulated:i===6,occurredAt:status==='done'?'2026-12-28T02:15:00Z':null,
  }));
  const recover=location.search.includes('recover');
  if (recover) sessionStorage.setItem('today/'+actorId+'/'+businessId,uuid(88));
  if (location.search.includes('timing')) {
    Object.assign(tasks[3],{status:'time_pending',auto:'P2',reason:'no_date',dueOn:'2026-12-27'});
    if (location.search.includes('legacy')) Object.assign(tasks[3],{auto:'P0',reason:'imminent'});
  }
  const rank=t=>['failed','paused'].includes(t.status)?0:t.status==='done'?2:1;
  const api = {
    read: async()=>recover&&!demo.synced ?
      {snapshot:'a'.repeat(64),nextOffset:null,businessId,day:'2026-12-28',zone:'Asia/Shanghai',recorded:false,global:[0,0],selected:[0,0],simulated:[0,0],tasks:[]} :
      ({snapshot:'a'.repeat(64),nextOffset:null,businessId,day:'2026-12-28',zone:'Asia/Shanghai',recorded:true,
      global:[6,1],selected:[6,1],simulated:[1,1],tasks:[...tasks].sort((x,y)=>
        rank(x)-rank(y)||(x.manual??x.auto).localeCompare(y.manual??y.auto)||x.taskKey.localeCompare(y.taskKey))}),
    apply: async p=>{
      demo.writes.push(p);
      if (p.op==='sync') {
        if(location.search.includes('refused')) throw Error('GROWTH_VERSION_CONFLICT');
        demo.synced=true;
        return {op:p.op,day:p.day};
      }
      const t=tasks.find(x=>x.taskKey===p.taskKey);
      if (demo.conflict || t.revision!==p.revision) throw Error('GROWTH_VERSION_CONFLICT');
      t.manual=p.level;
      const result={op:p.op,revision:++t.revision,day:p.day};
      if (demo.lost) {demo.pending={id:p.requestId,result};throw Error('offline')}
      return result;
    },
    receipt: async id=>{demo.reads.push(id);if(recover)return {op:'sync',day:location.search.includes('same')?'2026-12-28':'2026-12-27'};return demo.pending?.id===id?demo.pending.result:null},
  };
  function Demo() {
    const [scope,setScope]=state('all');
    const [item,open]=state(null);
    return el('div',null,
      el('div',{style:{display:'flex',gap:18,marginBottom:14}},...Object.entries({all:'全部',youtube:'YouTube',instagram:'Instagram'})
        .map(([id,label])=>el('button',{key:id,'aria-pressed':scope===id,onClick:()=>setScope(id),
          style:{fontWeight:scope===id?650:400,cursor:'pointer',borderBottom:scope===id?'2px solid #a1824d':'none'}},label))),
      el(Today,{actorId,businessId,scope,api,readOnly:location.search.includes('readonly'),open,route:[{total:6,done:3},{total:2,done:2}]}),
      item && el('dialog',{ref:d=>{if(d&&!d.open)d.showModal()},onClose:()=>open(null),
        style:{margin:'auto',borderRadius:14,padding:28,maxWidth:440}},
        el('h3',null,item.label),el('p',{style:{margin:'12px 0'}},
          ({time_pending:'平台已确认发布，尚未取得发布时间。',unknown:'发布结果仍待查，请勿重复发布。',failed:'平台未发布成功。',paused:'已排期的版本和当前稿不同。',
            done:'已保存完成记录。',open:'等待接手选题。',await_review:'已发布，等待复盘。'})[item.status]),
        el('small',null,'隔离预览 · ',item.platforms.join(' / '),' · ',item.publicationId||item.slotId),
        el('button',{style:{display:'block',marginTop:18,cursor:'pointer'},onClick:event=>event.currentTarget.closest('dialog').close()},'返回清单')));
  }
  document.getElementById('root').hidden=true;
  document.body.style.background='#f7f7f5';
  const main = document.createElement('main');
  main.style.cssText='width:640px;margin:38px auto;color:#242421';
  document.body.append(main);
  mount(main).render(el(Demo));
`;
let browser: Browser;
let html: string;
beforeAll(async () => {
  html = await buildWorkspacePage(fixture);
  browser = await chromium.launch();
}, 60000);
afterAll(async () => { await browser?.close(); });

async function preview(query = '') {
  const tab = await openTab(browser, html);
  const { page } = tab;
  page.setDefaultTimeout(4000);
  await page.goto(ORIGIN + '/today' + query);
  const main = page.locator('body > main');
  const click = (name: string) => main.getByRole('button', { name, exact: true }).click();
  await ui(main.locator('li')).toHaveCount(3);
  return { ...tab, main, click };
}

it('keeps warnings first, restores auto priority, drills into one receipt and filters without writing', async () => {
  const { page, main, click, close, errors } = await preview();
  try {
    const rows = main.locator('li');
    const failed = rows.filter({ hasText: '发布失败' });
    await ui(main).toContainText('全部平台已完成 1 / 6');
    await ui(main).toContainText('模拟已完成 1 / 1');
    await ui(main).toContainText('75%');
    await failed.locator('select').selectOption('P2');
    await ui(failed.locator('select')).toHaveValue('P2');
    await ui(rows.first()).toContainText('改版暂停');
    await ui(rows.nth(1)).toContainText('发布失败');
    await ui(failed).toContainText('自动 P1');
    await failed.locator('select').selectOption('');
    await ui(failed.locator('select')).toHaveValue('');
    await click('查看全部 7 项（含模拟 1 项）');
    await ui(rows).toHaveCount(7);
    await click('查回结果');
    await ui(page.getByRole('dialog')).toContainText('窑炉里的颜色变化');
    await ui(page.getByRole('dialog')).toContainText('000000000033');
    await page.getByRole('button', { name: '返回清单' }).press('Enter');
    await ui(main.getByRole('button', { name: '查回结果' })).toBeFocused();
    await click('YouTube');
    await ui(main).toContainText('YouTube 已完成 1 / 4');
    await click('Instagram');
    await ui(main).toContainText('Instagram 已完成 0 / 3');
    await click('全部');
    await ui(main).toContainText('全部平台已完成 1 / 6');
    await click('收起');
    await ui(rows).toHaveCount(3);
    expect(await page.evaluate('window.todayDemo.writes.map(x=>x.level??null)')).toEqual([null, 'P2', null]);
    expect(errors).toEqual([]);
  } finally { await close(); }
}, 20000);

it('recovers a lost response by request id and discards stale actions', async () => {
  const { main, page, click, close, errors } = await preview();
  try {
    await page.evaluate('window.todayDemo.lost=true');
    await main.locator('select').first().selectOption('P1');
    await click('核对结果');
    await ui(main.locator('li').filter({ hasText: '改版暂停' }).locator('select')).toHaveValue('P1');
    expect(await page.evaluate('window.todayDemo.reads[0]===window.todayDemo.writes[1].requestId')).toBe(true);
    expect(await page.evaluate('window.todayDemo.writes.map(p=>p.op)')).toEqual(['sync','priority','sync']);
    await page.evaluate('window.todayDemo.conflict=true');
    await main.locator('select').first().selectOption('P2');
    await ui(main.getByRole('status')).toContainText('请刷新');
    await ui(main.locator('select')).toHaveCount(0);
    expect(errors).toEqual([]);
  } finally { await close(); }
}, 15000);

it('can return to a fresh read when there is no receipt, without submitting a second write', async () => {
  const { page, main, click, close, errors } = await preview();
  try {
    await page.evaluate('window.todayDemo.lost=true');
    await main.locator('select').first().selectOption('P2');
    await ui(main.getByRole('status')).toContainText('还没确认');
    await page.evaluate('window.todayDemo.pending=null');
    await click('核对结果');
    await click('返回查看最新清单');
    await ui(main.getByRole('status')).toContainText('结果未知');
    await ui(main.locator('select').first()).toBeEnabled();
    expect(await page.evaluate('window.todayDemo.writes.length')).toBe(2);
    expect(errors).toEqual([]);
  } finally { await close(); }
}, 15000);

it('only reads on a read-only visit and refresh', async () => {
  const { main, page, click, close, errors } = await preview('?readonly');
  try {
    await ui(main.locator('select')).toHaveCount(0);
    await ui(main.locator('li').filter({ hasText: '发布失败' })).toContainText('手动 P2');
    await ui(main).toContainText('明天提醒');
    await ui(main).not.toContainText('到期');
    await click('刷新');
    await click('查看全部 7 项（含模拟 1 项）');
    expect(await page.evaluate('window.todayDemo.writes')).toEqual([]);
    expect(errors).toEqual([]);
  } finally { await close(); }
}, 15000);

it.each(['?recover','?recover-same'])('syncs current facts after settling a receipt %s', async query => {
  const recovered = await preview(query);
  try {
    expect(await recovered.page.evaluate('window.todayDemo.reads.length')).toBe(1);
    expect(await recovered.page.evaluate('window.todayDemo.writes.map(p=>p.day)')).toEqual(['2026-12-28']);
    await ui(recovered.main).toContainText('全部平台已完成 1 / 6');
  } finally { await recovered.close(); }
}, 15000);

it('keeps readable warnings on sync refusal and never warns about a published post being overdue', async () => {
  const refused = await preview('?refused');
  try {
    await ui(refused.main).toContainText('发布失败');
    await ui(refused.main).toContainText('当前清单只读');
    await ui(refused.main.locator('select')).toHaveCount(0);
  } finally { await refused.close(); }
  const timing = await preview('?timing-legacy');
  try {
    await timing.click('查看全部 7 项（含模拟 1 项）');
    const published = timing.main.locator('li').filter({ hasText: '已发布，时间待核' });
    await ui(published).toContainText('平台已确认发布，等待核对发布时间');
    await ui(published).not.toContainText('提醒');
    await ui(published.locator('[data-urgent=true]')).toHaveCount(0);
    await ui(timing.main).not.toContainText('查回结果');
  } finally { await timing.close(); }
}, 20000);
