/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
import { createRequire } from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { chromium, expect as ui, type Browser, type Page } from '@playwright/test';
import tailwind from '@tailwindcss/postcss';
import { afterAll, beforeAll, expect, it } from 'vitest';

// UI-POLISH U2: 删除文风画像, 移除对标账号 and 关闭工单 used to happen on one click. The three real components, with the
// app's own styles, against simulated tRPC answers (no request leaves the browser): the click only asks; 取消 sends
// nothing; the confirm button sends once, waits while the request runs, keeps the dialog open with a plain sentence when
// it fails, and closes it when it succeeds. The ticket list's failure sentence and its 重新加载 button are checked too.
let browser: Browser;
let code: string;
let css: string;
const src = fileURLToPath(new URL('../../', import.meta.url));
const entry = fileURLToPath(new URL('./__confirm_dialog_fixture__.js', import.meta.url));
const SHOTS = process.env.CONFIRM_SHOTS;
const RAW = 'RAW_INTERNAL_ERROR_TEXT';

const profile = { tone: '像跟朋友唠嗑', sentenceLength: '短句多', openings: '先吐槽', stance: '', phrases: ['咋整'], avoid: ['家人们'],
  platforms: '', samples: ['哎下班到家都七点了，咋整。', '一口锅搞定呗。'] };
const confirmed = { id: '11111111-1111-4111-8111-111111111111', version: 1, status: 'confirmed', profile, failure: null,
  createdAt: '2026-11-01T00:00:00Z', confirmedAt: '2026-11-01T00:00:00Z', sources: [{ documentId: 'd1', filename: '旧笔记.md' }] };
const voiceState = (deleted: boolean) => ({ enabled: true, revision: deleted ? 2 : 1, needsUpdate: false,
  confirmed: deleted ? null : confirmed, latest: null, documents: [{ id: 'd1', filename: '旧笔记.md', textBytes: 3000, preferred: false }] });
const TICKET = { id: 't1', ticket_number: 'TK-20261203', title: '示例工单：积分没有到账', description: '这是问题描述。',
  category: 'technical_support', status: 'pending', created_at: '2026-12-01T08:30:00Z', attachments: [], replies: [] };

beforeAll(async () => {
  const require = createRequire(import.meta.url);
  const { build } = await import(pathToFileURL(createRequire(require.resolve('vitest/package.json')).resolve('vite')).href);
  const file = (path: string) => JSON.stringify(src + path);
  const bundle = await build({ configFile: false, logLevel: 'silent',
    define: { 'process.env.NODE_ENV': JSON.stringify('development') },
    oxc: { jsx: { runtime: 'automatic' } },
    css: { postcss: { plugins: [tailwind({ base: src })] } },
    resolve: { alias: { '@': src } },
    plugins: [{ name: 'confirm-dialog-fixture', enforce: 'pre',
      resolveId(id: string) { if (id === entry || id.endsWith('/lib/supabase') || id === 'next/navigation' || id === 'next/link') return id; },
      load(id: string) {
        if (id === 'next/navigation') return `export const useRouter=()=>({replace:()=>{},push:()=>{}});
          export const useSearchParams=()=>new URLSearchParams(location.search);`;
        if (id === 'next/link') return `import React from 'react'; export default function Link(p){return React.createElement('a',p)}`;
        if (id.endsWith('/lib/supabase')) return `export const createClient=()=>({auth:{
          getSession:async()=>({data:{session:null},error:null}),
          onAuthStateChange:()=>({data:{subscription:{unsubscribe(){}}}})}});`;
        if (id !== entry) return;
        return `import React from 'react'; import {createRoot} from 'react-dom/client';
          import {QueryClient,QueryClientProvider} from '@tanstack/react-query';
          import {httpLink} from '@trpc/client'; import {trpc} from ${file('trpc/client.ts')};
          import ${file('app/globals.css')};
          import {DocumentGrants} from ${file('components/library/document-grants.tsx')};
          import {MyVoice} from ${file('components/voice/my-voice.tsx')};
          import {ConnectionsPanel} from ${file('components/publish-monitor/ConnectionsPanel.tsx')};
          import TicketsPanel from ${file('components/profile/TicketsPanel.tsx')};
          const queryClient=new QueryClient({defaultOptions:{queries:{retry:false},mutations:{retry:false}}});
          const client=trpc.createClient({links:[httpLink({url:'http://confirm.test/api/trpc'})]});
          const h=React.createElement;
          const benchmark={id:'22222222-2222-4222-8222-222222222222',businessId:'b1',accountProjectId:null,role:'benchmark',
            source:'tikhub',platform:'douyin',displayHint:'隔壁老王',status:'connected',consentRead:true,consentAutoTrack:true,
            consentPublish:false,lastSuccessAt:'2026-12-01T00:00:00Z',postCount:3};
          function Accounts(){
            const [list,setList]=React.useState([benchmark]);
            return h(ConnectionsPanel,{brands:[{businessId:'b1',name:'测试品牌',accounts:[]}],connections:list,refresh:new Map(),
              gold:true,onChanged:()=>setList([])});
          }
          const which=new URLSearchParams(location.search).get('show');
          createRoot(document.getElementById('root')).render(h(trpc.Provider,{client,queryClient},
            h(QueryClientProvider,{client:queryClient},h('div',{style:{padding:'12px'}},
              which==='grants'?h(DocumentGrants):which==='voice'?h(MyVoice,{onOpenDocuments(){}}):which==='accounts'?h(Accounts):h(TicketsPanel,{user:{}})))));`;
      } }],
    build: { write: false, minify: false, cssCodeSplit: false, lib: { entry, name: 'ConfirmDialogTest', formats: ['iife'] } },
  });
  const output = (Array.isArray(bundle) ? bundle[0].output : bundle.output) as Array<{ type: string; fileName: string;
    code?: string; source?: string | Uint8Array }>;
  code = output.find(item => item.type === 'chunk')!.code!;
  css = output.filter(item => item.type === 'asset' && item.fileName.endsWith('.css')).map(item => String(item.source)).join('\n');
  browser = await chromium.launch({ headless: true });
}, 120000);
afterAll(async () => { await browser?.close(); }, 30000);

type Server = {
  /** Every request that would write, by procedure, in order. */
  writes: string[];
  /** Procedures answered with an error (carrying RAW, which no page may show). */
  failing: Set<string>;
  /** While set, an answer waits for it: the page is seen with the request still running. */
  gate: Promise<void> | null;
  voiceDeleted: boolean;
  ticketClosed: boolean;
  ticketReads: number;
};

async function open(show: 'grants' | 'voice' | 'accounts' | 'tickets') {
  const page = await browser.newPage({ viewport: { width: 1280, height: 800 }, reducedMotion: 'reduce' });
  const errors: string[] = [];
  const server: Server = { writes: [], failing: new Set(), gate: null, voiceDeleted: false, ticketClosed: false, ticketReads: 0 };
  page.on('pageerror', error => errors.push(error.message));
  await page.route('**/*', async route => {
    const url = new URL(route.request().url());
    if (!url.pathname.startsWith('/api/')) {
      return route.fulfill({ contentType: 'text/html', body: '<html data-first-paint="light"><body style="margin:0">'
        + '<span data-first-paint="light" hidden></span><div id="root"></div></body></html>' });
    }
    const procedure = url.pathname.replace('/api/trpc/', '');
    const write = route.request().method() === 'POST';
    if (write) server.writes.push(procedure);
    if (procedure === 'ticket.getTickets') server.ticketReads += 1;
    if (server.gate) await server.gate;
    if (server.failing.has(procedure)) {
      return route.fulfill({ status: 500, contentType: 'application/json',
        body: JSON.stringify({ error: { message: RAW, code: -32603, data: { code: 'INTERNAL_SERVER_ERROR' } } }) });
    }
    if (procedure === 'voice.delete') server.voiceDeleted = true;
    if (procedure === 'ticket.closeTicket') server.ticketClosed = true;
    const data = procedure === 'voice.selection' ? { active:false } : procedure === 'voice.state' || procedure === 'voice.delete' ? voiceState(server.voiceDeleted)
      : procedure === 'voice.importSources' ? []
        : procedure === 'ticket.getTickets' ? [{ ...TICKET, status: server.ticketClosed ? 'closed' : 'pending' }]
          : procedure === 'publishMonitor.disconnect' ? { connectionId: 'c', providerCleanup: false }
            : { success: true };
    await route.fulfill({ contentType: 'application/json', body: JSON.stringify({ result: { data } }) });
  });
  return { page, errors, server, start: async () => {
    await page.goto(`http://confirm.test/?show=${show}`);
    await page.addStyleTag({ content: css });
    await page.addScriptTag({ content: code });
  } };
}

/** A request held open until `release()`: the page can be looked at while the request is still running. */
function hold(server: Server) {
  let release = () => undefined as void;
  server.gate = new Promise<void>(resolve => { release = resolve; });
  return () => { server.gate = null; release(); };
}

/**
 * The same four steps for each action: the click only asks; 取消 sends nothing; a failed confirm sends once, waits, and
 * leaves the dialog open with `failure`; a second confirm that succeeds closes it.
 */
async function confirmFlow(page: Page, server: Server, the: { trigger: string; title: RegExp; consequence: string; confirm: string;
  procedure: string; failure: string; shot: string }) {
  const dialog = page.getByRole('dialog');
  const trigger = page.getByRole('button', { name: the.trigger, exact: true }).first();
  await trigger.click();
  await ui(dialog).toBeVisible();
  await ui(dialog.getByRole('heading')).toHaveText(the.title);
  await ui(dialog).toContainText(the.consequence);
  expect(server.writes).toEqual([]);
  if (SHOTS) await page.screenshot({ path: `${SHOTS}/confirm-${the.shot}.png` });
  await dialog.getByRole('button', { name: '取消' }).click();
  await ui(dialog).toBeHidden();
  expect(server.writes).toEqual([]);
  // The keyboard focus goes back to the button that asked, by 取消 and by Esc alike, so Tab continues from there.
  await ui(trigger).toBeFocused();
  await trigger.press('Enter');
  await ui(dialog).toBeVisible();
  await page.keyboard.press('Escape');
  await ui(dialog).toBeHidden();
  await ui(trigger).toBeFocused();
  expect(server.writes).toEqual([]);

  await trigger.click();
  server.failing.add(the.procedure);
  const release = hold(server);
  const confirm = dialog.getByRole('button', { name: the.confirm, exact: true });
  await confirm.click();
  await ui(confirm).toBeDisabled();
  await ui(dialog.getByRole('button', { name: '取消' })).toBeDisabled();
  release();
  await ui(dialog.getByRole('alert')).toHaveText(the.failure);
  await ui(dialog).toBeVisible();
  await ui(confirm).toBeEnabled();
  expect(await page.locator('body').innerText()).not.toContain(RAW);
  expect(server.writes).toEqual([the.procedure]);
  if (SHOTS) await page.screenshot({ path: `${SHOTS}/confirm-${the.shot}-failed.png` });

  server.failing.delete(the.procedure);
  await confirm.click();
  await ui(dialog).toBeHidden();
  expect(server.writes).toEqual([the.procedure, the.procedure]);
}

it('删除文风画像 asks first, and the profile is only deleted by the dialog\'s 删除', async () => {
  const { page, errors, server, start } = await open('voice');
  try {
    await start();
    await ui(page.getByRole('heading', { name: '当前使用的文风画像' })).toBeVisible({ timeout: 10000 });
    await confirmFlow(page, server, { trigger: '删除', title: /^删除当前使用的文风画像？$/, consequence: '画像也不能恢复', confirm: '删除',
      procedure: 'voice.delete', failure: '暂时无法完成，请稍后再试。', shot: 'voice' });
    await ui(page.getByRole('heading', { name: '当前使用的文风画像' })).toBeHidden();
    expect(errors).toEqual([]);
  } finally { await page.close(); }
}, 45000);

it('移除对标账号 asks first, naming the account, and only the dialog\'s 移除 removes it', async () => {
  const { page, errors, server, start } = await open('accounts');
  try {
    await start();
    await ui(page.getByText('隔壁老王')).toBeVisible({ timeout: 10000 });
    await confirmFlow(page, server, { trigger: '移除', title: /^移除对标账号「抖音 · 隔壁老王」？$/, consequence: '已读到的作品数据会一起删除',
      confirm: '移除', procedure: 'publishMonitor.disconnect', failure: '没有移除成功，请稍后再试。', shot: 'benchmark' });
    await ui(page.getByText('隔壁老王')).toBeHidden();
    expect(errors).toEqual([]);
  } finally { await page.close(); }
}, 45000);

it('关闭工单 asks first, naming the ticket, and only the dialog\'s 关闭工单 closes it', async () => {
  const { page, errors, server, start } = await open('tickets');
  try {
    await start();
    await page.getByTestId('ticket-list-item').first().click({ timeout: 10000 });
    await ui(page.getByTestId('ticket-detail-view')).toBeVisible();
    await confirmFlow(page, server, { trigger: '关闭工单', title: /^关闭工单「示例工单：积分没有到账」？$/, consequence: '不能再回复，也不能重新打开',
      confirm: '关闭工单', procedure: 'ticket.closeTicket', failure: '工单没有关闭，请稍后再试。', shot: 'ticket' });
    // Closed: back on the list, and the ticket is under 已关闭.
    await ui(page.getByRole('heading', { name: '我的工单' })).toBeVisible();
    await page.getByRole('button', { name: /已关闭/ }).click();
    await ui(page.getByTestId('ticket-list-item')).toHaveCount(1);
    expect(errors).toEqual([]);
  } finally { await page.close(); }
}, 45000);

it('a ticket list that fails to load says so in a plain sentence, and 重新加载 shows the loading state while it reads again', async () => {
  const { page, errors, server, start } = await open('tickets');
  try {
    server.failing.add('ticket.getTickets');
    await start();
    await ui(page.getByText('工单没有加载出来，请稍后再试。')).toBeVisible({ timeout: 10000 });
    expect(await page.locator('body').innerText()).not.toContain(RAW);
    const retry = page.getByRole('button', { name: '重新加载' });
    // The icon is a reload arrow: before, it was the spinner icon standing still.
    await ui(retry.locator('svg')).toHaveClass(/lucide-refresh-cw/);
    const release = hold(server);
    server.failing.delete('ticket.getTickets');
    await retry.click();
    // Reading again: the failure block gives way to the loading skeleton (which is what moves), then to the list.
    await ui(page.getByLabel('工单读取中')).toBeVisible();
    await ui(retry).toBeHidden();
    release();
    await ui(page.getByTestId('ticket-list-item')).toHaveCount(1);
    expect(server.ticketReads).toBe(2);
    expect(server.writes).toEqual([]);
    expect(errors).toEqual([]);
  } finally { await page.close(); }
}, 45000);

it('更新自写文章后可手动按原范围重新授权，图片仍禁止重复确认', async () => {
  const {page,start,errors} = await open('grants');
  try {
    await page.addInitScript(() => {
      if (!crypto.randomUUID) Object.defineProperty(crypto,'randomUUID',{value:()=>String(Math.random())});
    });
    const writes:object[] = [];
    const item = {businessId:'b1',mode:'shared',version:2,revision:1,targets:{},drafts:0,voices:1};
    await page.route('**/api/trpc/library.*',route=>{
      const procedure = new URL(route.request().url()).pathname.split('.').at(-1);
      if (procedure==='grantEdit') {
        writes.push(route.request().postDataJSON());
        if (writes.length===1) {
          item.version++;
          return route.fulfill({status:409,contentType:'application/json',body:JSON.stringify({
            error:{message:'GROWTH_VERSION_CONFLICT',code:-32009,data:{code:'CONFLICT'}}})});
        }
      }
      const data = procedure==='grantPage' ? {brands:[{id:'b1',name:'陶艺',accounts:[]}],items:[
        {...item,id:'d1',kind:'document',filename:'文章'}, {...item,id:'d2',kind:'image',filename:'图片'}]} : true;
      return route.fulfill({contentType:'application/json',body:JSON.stringify({result:{data}})});
    });
    await start();
    await page.getByText(/管理自写文章/).click();
    await page.getByText('图片 · 陶艺').click();
    await ui(page.getByRole('button',{name:'确认授权',exact:true})).toBeDisabled();
    await page.getByText('文章 · 陶艺').click();
    const renew = page.getByRole('button',{name:'按原范围重新确认授权'});
    page.once('dialog',dialog=>dialog.dismiss());
    await renew.click();
    expect(writes).toEqual([]);
    page.once('dialog',dialog=>dialog.accept());
    await renew.click();
    await ui.poll(()=>writes.length).toBe(1);
    expect(writes[0]).toMatchObject({id:'d1',businessId:'b1',version:2,revision:1,mode:'shared',targets:{}});
    await ui(page.getByText(/当前内容版本：3/)).toBeVisible();
    expect(writes).toHaveLength(1);
    page.once('dialog',dialog=>dialog.accept());
    await renew.click();
    await ui.poll(()=>writes.length).toBe(2);
    expect(writes[1]).toMatchObject({id:'d1',businessId:'b1',version:3,revision:1,mode:'shared',targets:{}});
    expect(errors).toEqual([]);
  } finally { await page.close(); }
},45000);

it('我的文风只提交当前品牌勾选的文章，断线查回原请求，撤权不回退', async () => {
  const {page,errors,start} = await open('voice');
  try {
    await page.addInitScript(() => {
      if (!crypto.randomUUID) Object.defineProperty(crypto,'randomUUID',{value:()=>String(Math.random())});
    });
    const grant = {shared:true,targets:{}};
    const documents = ['开窑','拉坯','别的品牌'].map((filename,i)=>({...grant,filename,id:'d'+i,
      contentVersion:1,accessRevision:'3',businessId:i===2?'b2':'b1'}));
    const version = {...confirmed,...grant,businessId:'b1',mode:'selected',sources:[{filename:'拉坯',documentId:'d1'}]};
    const writes:object[] = [];
    let phase = 'start';
    await page.route('**/api/trpc/voice.state*',route=>route.fulfill({contentType:'application/json',
      body:JSON.stringify({result:{data:{...voiceState(true),selectionEnabled:true}}})}));
    await page.route('**/api/trpc/voice.selection*',async route=>{
      const procedure = new URL(route.request().url()).pathname.split('.').at(-1);
      const p = route.request().method()==='POST' ? route.request().postDataJSON() : {};
      const reply = (data:unknown)=>route.fulfill({contentType:'application/json',body:JSON.stringify({result:{data}})});
      if (procedure==='selection') return reply({active:true,state:{
        enabled:true,revision:1,needsUpdate:false,documents,brands:[{id:'b1',name:'陶艺',accounts:{}},{id:'b2',name:'摄影',accounts:{}}],
        confirmed:phase==='saved'?version:null,latest:phase==='draft'?{...version,status:'draft'}:null,history:[],
        revoked:phase==='revoked'?[{id:version.id,version:1}]:[],
      }});
      writes.push(p);
      if (procedure==='selectionPreview') return reply({...grant,replaces:false,skipped:[],material:[{documentId:'d1',filename:'拉坯'}]});
      if (procedure==='selectionReceipt') return reply({saved:true});
      phase = p.kind==='generate'?'draft':'saved';
      return phase==='draft'?route.abort():reply({saved:true});
    });
    await start();
    await ui(page.getByText('拉坯',{exact:true})).toBeVisible();
    await ui(page.getByText('别的品牌',{exact:true})).toHaveCount(0);
    const brand = page.getByRole('combobox',{name:'文章所属品牌'});
    await brand.selectOption('b2');
    await page.getByRole('checkbox',{name:/别的品牌/}).click();
    await start();
    await ui(brand).toHaveValue('b2');
    await ui(page.getByRole('checkbox',{name:/别的品牌/})).not.toBeChecked();
    await brand.selectOption('b1');
    expect(writes).toEqual([]);
    await page.getByRole('checkbox',{name:/拉坯/}).click();
    await page.getByRole('button',{name:/预览所选文章/}).click();
    await page.getByRole('button',{name:'生成文风草稿'}).click();
    await ui(page.getByRole('heading',{name:'文风草稿'})).toBeVisible();
    expect(writes[0]).toEqual({businessId:'b1',chosen:[{documentId:'d1',contentVersion:1,accessRevision:'3'}]});
    expect(writes[1]).toMatchObject({...writes[0],kind:'generate'});
    expect(writes[2]).toEqual(writes[1]);
    await page.getByRole('button',{name:'确认使用'}).click();
    await ui(page.getByRole('heading',{name:'当前文风'})).toBeVisible();
    phase='revoked';
    await page.getByRole('button',{name:'重新读取授权'}).click();
    await ui(page.getByText(/文章授权已撤回/)).toBeVisible();
    await ui(page.getByText(/目前没有可用的文风，写稿时不会使用文风/)).toBeVisible();
    await ui(page.getByRole('heading',{name:'当前文风'})).toHaveCount(0);
    expect(errors).toEqual([]);
  } finally { await page.close(); }
},45000);

it.each(['slow','error','missing'])('旧文风页不等待选文功能，开关关闭或旧服务缺少入口时不额外请求 (%s)', async mode => {
  const {page,start,errors} = await open('voice');
  let calls = 0;
  let release = () => undefined as void;
  const blocked = new Promise<void>(resolve=>{release=resolve;});
  try {
    await page.route('**/api/trpc/voice.selection*',async route=>{
      calls++;
      if (mode==='slow') await blocked;
      return route.fulfill({status:mode==='missing'?404:500,body:'{}'});
    });
    if (mode!=='missing') await page.route('**/api/trpc/voice.state*',route=>route.fulfill({contentType:'application/json',
      body:JSON.stringify({result:{data:{...voiceState(false),selectionEnabled:false}}})}));
    await start();
    await ui(page.getByRole('heading',{name:'当前使用的文风画像'})).toBeVisible({timeout:3000});
    expect(calls).toBe(0);
    expect(errors).toEqual([]);
  } finally { release(); await page.close(); }
},15000);

it('开关开启后仍可先确认旧版生成的草稿',async ()=>{
  const {page,start,errors,server} = await open('voice');
  try {
    await page.route('**/api/trpc/voice.state*',route=>route.fulfill({contentType:'application/json',
      body:JSON.stringify({result:{data:{...voiceState(true),selectionEnabled:true,latest:{...confirmed,status:'draft',confirmedAt:null}}}})}));
    await start();
    await ui(page.getByRole('heading',{name:'新的文风画像'})).toBeVisible();
    await ui(page.getByRole('button',{name:'确认使用'})).toBeEnabled();
    await ui(page.getByRole('button',{name:'不用这一版'})).toBeEnabled();
    expect(server.writes).toEqual([]);
    expect(errors).toEqual([]);
  } finally { await page.close(); }
},15000);
