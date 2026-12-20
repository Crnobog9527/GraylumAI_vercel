/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
// The positioning conversation keeps room to read (Owner's new-account run, 2026-11-26): with the step's confirmation card above
// the box and a question card docked in it, the message list had shrunk to about one sentence, and the confirmation card's list
// covered the conversation. In a real browser, the real page and its CSS, built as phone-keyboard.browser.test.tsx builds it;
// the frame is a stand-in with the geometry a conversation page has (the whole screen less a 48px row on top).
// Second round (Owner's real-model run, 2026-11-27): at 1280x800 the list was still only about 190px and at 360x640 the card's
// content scrolled away; the completion summary stays inside the log, the list keeps half the step on a desktop and
// 180px on a phone.
import { positioningFont } from '../../../../../../tests/positioning-font';
import tailwind from '@tailwindcss/postcss';
import { createRequire } from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { chromium, expect as ui, type Browser, type Page } from '@playwright/test';
import { afterAll, beforeAll, expect, it } from 'vitest';

let browser: Browser;
let code: string;
let css: string;
const entry = fileURLToPath(new URL('./__conversation_room_fixture__.js', import.meta.url));
const long = (label: string) => `${label}：` + '下班后二十分钟做好一顿家常晚餐，少洗碗，食材在楼下超市就能买齐。'.repeat(3);
const fields = ['目标', '受众', '平台', '时间', '已有条件', '内容方向'].map((title, index) => ({ id: 'f' + index, title, required: true }));
const ready = Object.fromEntries(fields.map(field => [field.id, { value: long(field.title), status: 'provisional', nature: 'fact' }]));
const missing = { ...ready, f4: { value: '', status: 'unknown', nature: 'unknown' }, f5: { value: '', status: 'unknown', nature: 'unknown' } };
const fixture = (values: Record<string, unknown>) => ({ draftId: 'draft', projectId: 'project', roundId: 'round', sessionId: '00000000-0000-4000-8000-000000000001',
  mode: 'mentor', plans: [], turns: [], runtimeMode: 'staging_test',
  snapshot: { state: 'draft', workflow: { steps: [{ id: 's', title: '了解你' }, { id: 't', title: '诊断与对标' }] },
    steps: { s: { version: 1, reviewVersion: 0, valid: false }, t: { version: 1, reviewVersion: 0, valid: false } } },
  information: { s: { schema: fields, values, meta: {} }, t: { schema: [{ id: 'g', title: '对标', required: true }], values: {}, meta: {} } } });
type Card = { question: string; options: string[]; recommended: number | null; message: string; recommendationReason: string | null };
const card: Card = { question: '你每周大概能拿出多少时间做这个账号？', options: ['3 小时以内', '3 到 6 小时', '6 小时以上'], recommended: null,
  message: '下面是中性的范围或类别，请按实际情况选择。', recommendationReason: null };
// The host's fixed goal question (Owner 2026-11-27 option C), five options: the most a fixed card has.
const goalCard = { question: '你做这个账号，最希望它最后带来什么？', options: ['每月多份零花钱', '给生意带客户', '慢慢做成主业', '卖课程或产品', '先试试适不适合'],
  recommended: null, message: '你做这个账号，最希望它最后带来什么？', recommendationReason: null };
const reply = (text: string, shown: typeof card | null) =>
  JSON.stringify({ format: 'agent-turn.v1', message: text, card: shown, stepId: 's', roundId: 'round' });
const messages = (withCard: boolean, shown = card) => Array.from({ length: 6 }, (_, index) => [
  { seq: index * 2 + 1, role: 'user', turnId: index + 1, content: `第 ${index + 1} 轮：` + '我是上海的上班族，想做小红书快手晚餐。'.repeat(2) },
  { seq: index * 2 + 2, role: 'assistant', turnId: index + 1,
    content: reply(`第 ${index + 1} 段回复。` + '我们先把你的目标和受众说清楚，再看平台和时间。'.repeat(4), withCard && index === 5 ? shown : null) },
]).flat();

beforeAll(async () => {
  const require = createRequire(import.meta.url);
  const { build } = await import(pathToFileURL(createRequire(require.resolve('vitest/package.json')).resolve('vite')).href);
  const positioning = fileURLToPath(new URL('./page.tsx', import.meta.url));
  const client = fileURLToPath(new URL('../../../../../trpc/client.ts', import.meta.url));
  const bundle = await build({ configFile: false, logLevel: 'silent',
    define: { 'process.env.NODE_ENV': JSON.stringify('development') },
    css: { postcss: { plugins: [tailwind({ base: fileURLToPath(new URL('../../../../../', import.meta.url)) })] } },
    oxc: { jsx: { runtime: 'automatic' } },
    resolve: { alias: { '@': fileURLToPath(new URL('../../../../../', import.meta.url)) } },
    plugins: [{ name: 'room-fixture', enforce: 'pre',
      resolveId(id: string) { if (id === entry || id.endsWith('/lib/supabase') || id === 'next/navigation' || id === 'next/link' ||
          id.endsWith('/components/opc/workspace-frame')) return id; },
      load(id: string) {
        if (id === 'next/navigation') return `export const useRouter=()=>({replace:()=>{},push:()=>{}}); export const useParams=()=>({draftId:'draft'});
          export const usePathname=()=>'/app/positioning/draft'; export const useSearchParams=()=>new URLSearchParams();`;
        if (id === 'next/link') return `import React from 'react'; export default function Link(p){return React.createElement('a',p)}`;
        if (id.endsWith('/components/opc/workspace-frame')) return `import React from 'react';
          const shell={height:'100dvh',display:'flex',flexDirection:'column',overflow:'hidden',background:'#fff',color:'#262626'};
          const row={height:48,boxSizing:'border-box',flex:'none',borderBottom:'1px solid #f0f0f0',padding:'12px 10px'};
          const body={flex:1,minHeight:0,display:'flex'};
          const side={width:'min(380px,40vw)',flex:'none',overflow:'auto',borderLeft:'1px solid #eee'};
          export function WorkspaceFrame(p){const [closed,setClosed]=React.useState(0),phone=innerWidth<640;
            return React.createElement('div',{style:shell},
            React.createElement('div',{style:{...row,display:'flex',alignItems:'center',gap:6,padding:'0 8px'}},'‹',phone?p.phoneBar:'对话'),
            React.createElement('div',{style:body},
              React.createElement('div',{style:{flex:1,minWidth:0,minHeight:0}},p.children),
              p.right&&p.rightOpen&&(!phone||p.revealRight&&p.revealRight!==closed)?React.createElement('aside',{style:!phone?side:
                {position:'fixed',inset:'48px 0 0 0',overflow:'auto',background:'#fff',display:'flex',flexDirection:'column'},'aria-label':'当前成果'},
                phone&&React.createElement('button',{type:'button','aria-label':'收起成果面板',onClick:()=>setClosed(p.revealRight)},'×'),p.right):null))}`;
        if (id.endsWith('/lib/supabase')) return `export const createClient=()=>({auth:{getSession:async()=>({data:{session:{user:{id:'u'}}},error:null}),
          onAuthStateChange:cb=>{cb('INITIAL_SESSION',{user:{id:'u'}});return {data:{subscription:{unsubscribe:()=>{}}}}}}});`;
        if (id !== entry) return;
        return `import '@/app/globals.css'; import React from 'react'; import {createRoot} from 'react-dom/client';
          import {QueryClient,QueryClientProvider} from '@tanstack/react-query';
          import {httpLink} from '@trpc/client'; import {trpc} from ${JSON.stringify(client)};
          import PositioningDraft from ${JSON.stringify(positioning)};
          const queryClient=new QueryClient({defaultOptions:{queries:{retry:false}}});
          const client=trpc.createClient({links:[httpLink({url:'http://room.test/api/trpc'})]});
          createRoot(document.getElementById('root')).render(React.createElement(trpc.Provider,{client,queryClient},
            React.createElement(QueryClientProvider,{client:queryClient},React.createElement(React.Suspense,{fallback:'加载'},
              React.createElement(PositioningDraft,{params:Promise.resolve({draftId:'draft'})})))));`;
      } }],
    build: { write: false, minify: false, lib: { entry, name: 'ConversationRoomTest', formats: ['iife'] } },
  });
  const output = Array.isArray(bundle) ? bundle[0].output : bundle.output;
  code = output.find((item: { type: string }) => item.type === 'chunk').code;
  css = output.filter((item: { fileName: string }) => item.fileName.endsWith('.css'))
    .map((item: { source: string }) => item.source).join('\n');
  browser = await chromium.launch({ headless: true });
}, 60000);
afterAll(async () => { await browser?.close(); }, 30000);

/** A stand-in for the turn path: what POST /api/turn answers, and what GET /api/turn reads after it. */
type TurnServer = { post: (body: Record<string, unknown>) => { status: number; body: string; sse?: boolean }; view?: () => Record<string, unknown> };
async function open(width: number, height: number,
  state: { second?: "ready" | "updates" | "missing"; values: Record<string, unknown>; withCard: boolean; card?: typeof card; turn?: TurnServer; messages?: object[] }) {
  const page = await browser.newPage({ viewport: { width, height } });
  const errors: string[] = [];
  page.on('pageerror', error => errors.push(error.message));
  const data = fixture(state.values);
  const changes: string[] = [];
  const profiles = ['陈税务师讲税','华人报税事务所','理财小算盘'].map((label, i) => ({
    id: 'c' + i, account: '@sample' + i, evidenceRef: 'e' + i + '#1', platform: 'youtube', label, selectable: true, followers: 21500 + i * 3000,
  }));
  if (state.second) {
    Object.assign(data.snapshot.workflow, { reportGeneration: true });
    data.snapshot.workflow.steps.unshift({ id: 'intro', title: '了解你' });
    Object.assign(data.snapshot.steps, { intro: { version: 1, reviewVersion: 1, valid: true } });
    Object.assign(data.information, { intro: { schema: [], values: {}, meta: {} } });
    data.information.t.schema[0].title = '账号名称';
    data.snapshot.workflow.steps[1].title = '诊断与平台对标';
    data.snapshot.workflow.steps[2].title = '定位与执行方案';
    const schema = ['变现可行性判断', '平台建议', '对标结论'].map((title, i) => ({ id: ['income','platform','benchmarks'][i], title, required: true }));
    const values = ['先从一对一咨询收第一笔钱。','YouTube 长视频，先做中文版，每周六更新。','陈税务师讲税、华人报税事务所、理财小算盘'];
    const suggestion = (value: string) => ({ suggestion: { value, hash: 'hash', executionId: 'turn', nature: 'decision', status: 'provisional' } });
    data.information.s = { schema, values: Object.fromEntries(schema.map(({id}, i) => [id,
      { value: state.second === 'missing' && i === 2 ? '' : values[i], status: 'provisional', nature: 'fact' }])),
      meta: state.second === 'updates' ? { platform: suggestion('YouTube 长视频，先做中文版，每两周更新。'),
        benchmarks: suggestion('陈税务师讲税、华人报税事务所、税务答疑室') } : {} };
  }
  await page.route('**/*', async route => {
    const url = new URL(route.request().url()), path = url.pathname;
    if (path === '/graylum-logo.png') return route.fulfill({ path: 'public/graylum-logo.png' });
    if (path === '/') return route.fulfill({ contentType: 'text/html',
      body: '<!doctype html><meta name="viewport" content="width=device-width,initial-scale=1"><style>body{margin:0}</style><div id="root"></div>' });
    if (path === '/api/turn' && route.request().method() === 'POST' && state.turn) {
      const answer = state.turn.post(JSON.parse(route.request().postData() ?? '{}'));
      return route.fulfill({ status: answer.status, contentType: answer.sse ? 'text/event-stream' : 'application/json', body: answer.body });
    }
    if (path === '/api/turn') return route.fulfill({ contentType: 'application/json',
      body: JSON.stringify({ activeTurn: null, lastTurn: null, messages: state.messages ?? messages(state.withCard, state.card), calls: [],
        ...state.turn?.view?.() }) });
    if (state.second && path.endsWith('/opc.information')) {
      changes.push('information');
      data.information.s.values = route.request().postDataJSON().values;
    }
    if (state.second && path.endsWith('/workbench.execute')) {
      const input = route.request().postDataJSON();
      changes.push(input.action);
      if (input.action === 'save') Object.assign(data.snapshot.steps.s, { body: input.body, version: 2 });
      if (input.action === 'confirm') data.snapshot.steps.s.valid = true;
    }
    const result = state.second && state.second !== 'missing' && path.endsWith('/research.cards')
      ? { items: [{ cardId: 'card', kind: 'candidates', confirmationId: 'confirmed', options: profiles, items: profiles }] }
      : path.endsWith('/opc.read') ? data : path.endsWith('/runtime.choices') ? {}
      : path.endsWith('/opc.businesses') ? [] : path.endsWith('/opc.list') ? { drafts: [] } : path.endsWith('/opc.library') ? { businesses: [] }
        : path.endsWith('/opc.capturePending') ? { processed: [] } : {};
    await route.fulfill({ contentType: 'application/json', body: JSON.stringify({ result: { data: result } }) });
  });
  await page.goto('http://room.test/');
  // http://room.test is not a secure context, so it has no crypto.randomUUID; a send needs one for its request id.
  await page.evaluate(() => { let n = 0; Object.assign(crypto, { randomUUID: () => `00000000-0000-4000-8000-${String(++n).padStart(12, '0')}` }); });
  await page.addStyleTag({ content: css });
  await positioningFont(page);
  await page.addScriptTag({ content: code });
  await page.getByRole('textbox', { name: '给 AI 教练的回复' }).waitFor();
  await ui(page.getByText(state.second ? '先用中文' : '第 6 段回复', { exact: false }).first()).toBeVisible();
  return { page, errors, changes };
}

/** POST /api/turn refused before anything is stored (a fixed code, nothing kept): the click changes nothing on the server. */
const refused: TurnServer = { post: () => ({ status: 429, body: JSON.stringify({ error: 'TURN_RATE_LIMITED' }) }) };
/** One SSE body: the events of one turn, as POST /api/turn streams them. */
const sse = (...events: object[]) => events.map(event => `data: ${JSON.stringify(event)}\n\n`).join('');
/**
 * Owner 2026-12-07: the missing items are named only once the user tries to move on. "让教练接着问我" is that attempt; the server
 * refuses it here, so nothing else changes on the page.
 */
async function moveOn(page: Page) {
  // POSITIONING-LAYOUT: the button is at the foot of the right "定位清单"; on a phone that is the sheet the 清单 button opens.
  const phone = await page.evaluate(() => innerWidth < 640);
  if (phone) await page.getByRole('button', { name: /^清单/ }).click();
  await page.getByRole('button', { name: '让教练接着问我' }).click();
  if (phone) await page.getByRole('button', { name: '收起成果面板' }).click();
  await ui(page.getByRole('region', { name: '本步确认' })).toBeVisible();
}

/** The part of the message list on screen, uncovered: its box clipped to the viewport, less anything drawn over it. */
const logRoom = (page: Page) => page.evaluate(() => {
  const log = document.querySelector('[role=log][aria-label="完整 AI 教练消息"]')!;
  const box = log.getBoundingClientRect();
  const top = Math.max(box.top, 0), bottom = Math.min(box.bottom, innerHeight);
  let covered = 0;
  for (let y = Math.ceil(top) + 1; y < bottom - 1; y += 4) {
    const hit = document.elementFromPoint(box.left + box.width / 2, y);
    if (hit && !log.contains(hit)) covered += 4;
  }
  return { visible: Math.max(bottom - top, 0), covered, scrollable: log.scrollHeight > log.clientHeight };
});

/** On screen, and the topmost thing at its centre is the element itself (a click lands on it). */
const reachable = (target: import('@playwright/test').Locator) => target.evaluate(element => {
  const box = element.getBoundingClientRect(), x = box.left + box.width / 2, y = box.top + Math.min(box.height / 2, 20);
  const hit = document.elementFromPoint(x, y);
  return box.height > 0 && y >= 0 && y <= innerHeight && Boolean(hit && (element === hit || element.contains(hit)));
});

/**
 * Room to read: on a desktop, half the step's own height (the area under the step tabs) for the list together with a docked
 * question card (the coach's latest question, scrolling in its own frame); on a phone, 180px for the list itself.
 */
const SIZES: Array<[number, number, number | 'half']> = [[1440, 900, 'half'], [1280, 800, 'half'], [390, 844, 180], [360, 640, 180]];
const stepHeight = (page: Page) => page.evaluate(() => document.querySelector('section[aria-label="当前定位步骤"]')!.getBoundingClientRect().height);
for (const [width, height, floor] of SIZES) {
  for (const state of [{ name: 'step ready (every field listed) and an open question card', values: ready, withCard: true },
    { name: 'two fields still missing, after trying to move on', values: missing, withCard: false, turn: refused }]) {
    it(`${width}x${height}, ${state.name}: the message list keeps ${floor === 'half' ? 'half the step' : floor + 'px'} on screen, uncovered`, async () => {
      const { page, errors } = await open(width, height, state);
      try {
        if (state.values === missing) await moveOn(page);
        await ui(page.getByRole('region', { name: '本步确认' })).toBeVisible();
        const minimum = floor === 'half' ? Math.floor(await stepHeight(page) / 2) : floor;
        // The summary lives in the log. Show the first sentence in at most two lines, preserving the full text in review.
        if (state.values === ready) {
          const values = page.getByRole('region', { name: '本步确认' }).locator('dd');
          await ui(values).toHaveCount(fields.length);
          expect(await values.evaluateAll(nodes => nodes.every(el => el.clientHeight <= 42 && el.scrollWidth <= el.clientWidth))).toBe(true);
        }
        if (state.withCard) await ui(page.getByRole('button', { name: '3 到 6 小时' })).toBeVisible();
        const room = await logRoom(page);
        // POSITIONING-LAYOUT: the question card is a message in the list, so the list alone keeps the room.
        expect(room.visible, 'visible height of the message list').toBeGreaterThanOrEqual(minimum);
        expect(room.covered, 'pixels of the message list covered by something else').toBe(0);
        // The box, and the step card's buttons, are on screen and nothing is drawn over them.
        // A short phone (360x640) with both cards scrolls the step as a whole to reach them.
        for (const [name, target] of [['message box', page.getByRole('textbox', { name: '给 AI 教练的回复' })],
          ['send', page.getByRole('button', { name: '发送', exact: true })],
          ['step card button', page.getByRole('region', { name: '本步确认' }).getByRole('button').first()]] as const) {
          if (height < 700) await target.scrollIntoViewIfNeeded();
          expect(await reachable(target), name).toBe(true);
        }
        expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBeLessThanOrEqual(0);
        expect(errors).toEqual([]);
      } finally { await page.close(); }
    }, 60000);
  }
}

it('the confirmation card\'s buttons work: "去右侧补充" opens the checklist at the first missing field', async () => {
  const { page, errors } = await open(1280, 800, { values: missing, withCard: false, turn: refused });
  try {
    await moveOn(page);
    const region = page.getByRole('region', { name: '本步确认' });
    const add = region.getByRole('button', { name: '去右侧补充' });
    await ui(add).toBeEnabled();
    await add.click();
    await ui(page.locator('#s-f4')).toBeFocused();
    await page.locator('#s-f4').click();
    const field = page.getByRole('textbox', { name: '已有条件' });
    await ui(field).toBeFocused();
    await field.fill('每天 1 小时');
    await page.getByRole('button', { name: '完成编辑' }).click();
    await ui(page.getByText('每天 1 小时', { exact: true }).first()).toBeVisible();
    expect(errors).toEqual([]);
  } finally { await page.close(); }
}, 60000);

it('the confirmation card\'s "暂时无法确定，写原因暂缓" opens the step review on a phone, above the box', async () => {
  const { page, errors } = await open(390, 844, { values: missing, withCard: false, turn: refused });
  try {
    await moveOn(page);
    const defer = page.getByRole('region', { name: '本步确认' }).getByRole('button', { name: '暂时无法确定，写原因暂缓' });
    await ui(defer).toBeEnabled();
    expect(await reachable(defer)).toBe(true);
    await defer.click();
    await ui(page.getByRole('dialog')).toBeVisible();
    expect(errors).toEqual([]);
  } finally { await page.close(); }
}, 60000);

// POSITIONING-FIX (Owner 2026-12-07): the step's information is no longer listed above the box (a narrow copy of the checklist); the
// card points to the right checklist, whose "确认这一步" opens the one dialog that asks to check each item.
for (const [width, height] of [[1280, 800], [390, 844], [360, 640]] as const) {
  it(`${width}x${height}: a ready step summarizes the fields and opens one review without confirming`, async () => {
    const { page, errors } = await open(width, height, { values: ready, withCard: true });
    try {
      const region = page.getByRole('region', { name: '本步确认' });
      await ui(region.getByText(/聊完了/)).toBeVisible();
      await ui(region.locator('dd').first()).toHaveText('下班后二十分钟做好一顿家常晚餐，少洗碗，食材在楼下超市就能买齐。');
      await ui(region).not.toContainText('目标：目标');
      await ui(region.getByRole('button', { name: /没问题|展开核对/ })).toHaveCount(0);
      const review = region.getByRole('button', { name: '核对并进入第 2 步' });
      await review.scrollIntoViewIfNeeded();
      expect(await reachable(review)).toBe(true);
      const dir = process.env.RESEARCH_SHOTS_DIR;
      if (dir && (width === 390 || width === 1280)) await region.screenshot({ path: dir + '/completion-' + width + '.png' });
      await review.click();
      const dialog = page.getByRole('dialog');
      await ui(dialog.getByText(/越丰富、越准确，最后的评估结果就越好/)).toBeVisible();
      await ui(dialog.getByRole('button', { name: '确认无误，进入下一步' })).toBeVisible();
      await ui(page.getByRole('dialog')).toHaveCount(1);
      expect(errors).toEqual([]);
    } finally { await page.close(); }
  }, 60000);
}

/**
 * Directly visible: inside the viewport and inside every box that clips it (a scrolling frame shows it without being scrolled),
 * and the topmost thing at its centre is the element itself.
 */
const inView = (target: import('@playwright/test').Locator) => target.evaluate(element => {
  const box = element.getBoundingClientRect();
  let top = 0, bottom = innerHeight;
  for (let node = element.parentElement; node; node = node.parentElement) {
    const style = getComputedStyle(node);
    if (/(auto|scroll|hidden|clip)/.test(style.overflowY)) {
      const clip = node.getBoundingClientRect();
      top = Math.max(top, clip.top); bottom = Math.min(bottom, clip.bottom);
    }
  }
  const hit = document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2);
  return { inside: box.height > 0 && box.top >= top - 0.5 && box.bottom <= bottom + 0.5, top: box.top, bottom: box.bottom, clipTop: top,
    clipBottom: bottom, onTop: Boolean(hit && (element === hit || element.contains(hit))) };
});

// Defect E (Owner 2026-11-27, #2060 run): with the step's missing-fields card above the box, the docked card showed only its
// first option. POSITIONING-LAYOUT (Owner 2026-12-08) made the card a message in the conversation: once it is scrolled to, every
// option and "其他" is in view at once, at the four sizes, and the box stays reachable.
for (const [width, height] of SIZES) {
  it(`${width}x${height}, two fields missing and the five-option goal card in the conversation: every option is in view at once`, async () => {
    const { page, errors } = await open(width, height, { values: missing, withCard: true, card: goalCard, turn: refused });
    try {
      await moveOn(page);
      const card = page.getByRole('region', { name: 'AI 教练提问' });
      await card.evaluate(element => element.scrollIntoView({ block: 'nearest' }));
      const options = card.getByRole('group', { name: '建议选项' }).getByRole('button');
      await ui(options).toHaveCount(6);
      for (const label of [...goalCard.options, '其他']) {
        const seen = await inView(options.filter({ hasText: label }).first());
        expect(seen, `${label} at ${width}x${height}: ${JSON.stringify(seen)}`).toMatchObject({ inside: true, onTop: true });
      }
      const box = page.getByRole('textbox', { name: '给 AI 教练的回复' });
      if (height < 700) await box.scrollIntoViewIfNeeded();
      expect(await reachable(box)).toBe(true);
      expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBeLessThanOrEqual(0);
      expect(errors).toEqual([]);
    } finally { await page.close(); }
  }, 60000);
}

// Review of #2061: the docked card is scrolled into view once, when it first shows. Typing re-renders the page and parses the card
// again; that must not pull the step back to the card while the box being typed in keeps its caret in view (360x640).
it('360x640, the goal card open: after "其他", typing with the keyboard up keeps the box in view, no jump back to the card', async () => {
  const { page, errors } = await open(360, 640, { values: missing, withCard: true, card: goalCard });
  try {
    const box = page.getByRole('textbox', { name: '给 AI 教练的回复' });
    await page.getByRole('region', { name: 'AI 教练提问' }).getByRole('button', { name: '其他' }).click();
    await ui(box).toBeFocused();
    // The phone keyboard comes up (300px, as phone-keyboard.browser.test.tsx sets it): the card and the box no longer fit together.
    await page.setViewportSize({ width: 360, height: 340 });
    await page.evaluate(() => document.documentElement.toggleAttribute('data-keyboard', true));
    await box.scrollIntoViewIfNeeded();
    const step = () => page.evaluate(() => document.querySelector('section[aria-label="当前定位步骤"]')!.scrollTop);
    // Count every time the card scrolls itself into view from here on (red before the fix: once on the first key typed).
    await page.evaluate(() => { const w = window as unknown as { cardScrolls: number }; w.cardScrolls = 0;
      const original = Element.prototype.scrollIntoView;
      Element.prototype.scrollIntoView = function (this: Element, ...args: [ScrollIntoViewOptions?]) {
        if (this.matches('[data-question-card]')) w.cardScrolls += 1; return original.apply(this, args); }; });
    const cardScrolls = () => page.evaluate(() => (window as unknown as { cardScrolls: number }).cardScrolls);
    const settled = await step();
    for (const text of ['我', '想', '先', '做', '本', '地', '体', '验', '课']) {
      await page.keyboard.type(text);
      await page.waitForTimeout(60);
      expect(await reachable(box), `box in view after typing ${text}`).toBe(true);
      expect(await step(), `step scroll after typing ${text}`).toBeGreaterThanOrEqual(settled);
      expect(await cardScrolls(), `card scrolled itself after typing ${text}`).toBe(0);
    }
    await ui(box).toHaveText('我想先做本地体验课');
    expect(errors).toEqual([]);
  } finally { await page.close(); }
}, 60000);

// Owner 2026-12-07 (3): while the user is still chatting, a step with missing items shows no "还差" banner at all.
it('two fields missing, still chatting: no missing-items banner until the user tries to move on', async () => {
  const { page, errors } = await open(1280, 800, { values: missing, withCard: false, turn: refused });
  try {
    await ui(page.getByRole('button', { name: '让教练接着问我' })).toBeVisible();
    await ui(page.getByRole('region', { name: '本步确认' })).toHaveCount(0);
    await ui(page.getByRole('button', { name: '去右侧补充' })).toHaveCount(0);
    await moveOn(page);
    await ui(page.getByRole('region', { name: '本步确认' })).toContainText('“了解你”还差：已有条件、内容方向');
    expect(errors).toEqual([]);
  } finally { await page.close(); }
}, 60000);

/*
 * Owner 2026-12-07 (1, 2): the user answered the docked card with their own words ("其他"), the model provider refused the turn
 * (OpenRouter 402), and the message was gone: the turn path saves the words only with a reply, the page kept a retained request
 * and a red "操作未完成" next to "重试", and the retry dropped the request. The card was still the latest question, so it came
 * back; typing again failed again, and only a fixed option (sent after the provider recovered) moved on. Now the words go back
 * into the box with one plain notice, nothing is left to retry, and the card stays answerable.
 */
const ownWords = '我想先卖自己的 AI 产品，同时给线下门店带客户。';
const failedTurn = (code: string | null) => ({ lastTurn: { turnId: 7, kind: 'mentor', closeKind: 'failed', failureCode: code,
  settlement: 'done', chargedCredits: 0, closedAt: '2026-12-07T06:43:54Z' } });
async function answerInOwnWords(page: Page) {
  await page.getByRole('region', { name: 'AI 教练提问' }).getByRole('button', { name: '其他' }).click();
  const box = page.getByRole('textbox', { name: '给 AI 教练的回复' });
  await ui(box).toBeFocused();
  await page.keyboard.type(ownWords);
  await page.getByRole('button', { name: '发送', exact: true }).click();
  return box;
}
async function expectWordsBack(page: Page, box: import('@playwright/test').Locator, notice: string) {
  await ui(box).toHaveText(ownWords);
  await ui(page.getByText(notice + '你发的内容已放回输入框，可以直接重新发送。')).toHaveCount(1);
  await ui(page.getByText('操作未完成', { exact: false })).toHaveCount(0);
  await ui(page.getByText('原请求已保留', { exact: false })).toHaveCount(0);
  await ui(page.getByRole('button', { name: '重试' })).toHaveCount(0);
  // The card is still the open question: it can be answered again, with an option or the words in the box.
  await ui(page.getByRole('button', { name: goalCard.options[1] })).toBeEnabled();
  await ui(page.getByRole('button', { name: '发送', exact: true })).toBeEnabled();
}

it('a typed answer to the card whose turn the provider refused goes back into the box, with one plain notice', async () => {
  const sent: Record<string, unknown>[] = [];
  let ended = false;
  const { page, errors } = await open(1280, 800, { values: missing, withCard: true, card: goalCard, turn: {
    post: body => { sent.push(body); ended = true; return { status: 200, sse: true,
      body: sse({ type: 'opened', turnId: 7, reservedCredits: 864, replay: false }, { type: 'error', code: 'TURN_PROVIDER_402', turnId: 7 }) }; },
    view: () => ended ? failedTurn('turn_provider_402') : {} } });
  try {
    const box = await answerInOwnWords(page);
    await expectWordsBack(page, box, '模型服务暂时不可用，本轮已全额退回积分。');
    // The "其他" answer named the card it answered (the latest reply, seq 12) and no option: the server takes the words as the answer.
    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatchObject({ kind: 'mentor', stepId: 's', text: ownWords, answer: { sourceSeq: 12 } });
    expect(sent[0]!.answer).not.toHaveProperty('optionIndex');
    expect(errors).toEqual([]);
  } finally { await page.close(); }
}, 60000);

it('a typed answer whose stream dropped and whose turn then closed without a reply also comes back, without a retry', async () => {
  let reads = 0, posted = false;
  const { page, errors } = await open(1280, 800, { values: missing, withCard: true, card: goalCard, turn: {
    // The connection drops after `opened`: the page reads the turn back; it is still running once, then closes with no reply.
    post: () => { posted = true; return { status: 200, sse: true, body: sse({ type: 'opened', turnId: 7, reservedCredits: 864, replay: false }) }; },
    view: () => !posted ? {} : reads++ < 1
      ? { activeTurn: { turnId: 7, kind: 'mentor', state: 'running', pauseReason: null, openedAt: 'x', updatedAt: 'x' } }
      : failedTurn('turn_call_unknown') } });
  try {
    const box = await answerInOwnWords(page);
    await expectWordsBack(page, box, '模型回复中断，这一轮没有完成，不扣积分；已冻结的积分核对后会退回。');
    expect(errors).toEqual([]);
  } finally { await page.close(); }
}, 90000);

// POSITIONING-LAYOUT (Owner 2026-12-08, mockup v5).
/** The fifth reply asked the card and the user's sixth message answered it with the given text. */
const answeredMessages = (answer: string) => messages(false).map(message =>
  message.seq === 10 ? { ...message, content: reply('第 5 段回复。先问一个问题。', card) } : message.seq === 11 ? { ...message, content: answer } : message);

for (const [width, height] of [[1280, 800], [390, 844]] as const) {
  it(`${width}x${height}: an answered card stays on the user's side as the question and "✓ the answer", without the other options`, async () => {
    const { page, errors } = await open(width, height, { values: missing, withCard: false, messages: answeredMessages('3 到 6 小时') });
    try {
      const answered = page.getByRole('region', { name: '已回答的提问' });
      await ui(answered).toHaveCount(1);
      await ui(answered).toContainText(card.question);
      await ui(answered).toContainText('3 到 6 小时');
      await ui(answered.getByText('3 小时以内')).toHaveCount(0);
      await ui(answered.getByText('6 小时以上')).toHaveCount(0);
      await ui(answered.getByText('推荐')).toHaveCount(0);
      // No open card, so no "有 1 个提问等你回答", even with the answer scrolled away.
      await ui(page.getByRole('region', { name: 'AI 教练提问' })).toHaveCount(0);
      await page.getByRole('log', { name: '完整 AI 教练消息' }).evaluate(log => { log.scrollTop = 0; });
      await page.waitForTimeout(200);
      await ui(page.getByRole('button', { name: '有 1 个提问等你回答' })).toHaveCount(0);
      // Its own side: the card ends at the right of the list, like a message the user sent, and is narrower than a reply.
      const box = (await answered.boundingBox())!, log = (await page.getByRole('log', { name: '完整 AI 教练消息' }).boundingBox())!;
      expect(box.x + box.width / 2, 'on the right half').toBeGreaterThan(log.x + log.width / 2);
      if (width >= 640) expect(box.width, 'as wide as its words').toBeLessThan(log.width * 0.7);
      expect(errors).toEqual([]);
    } finally { await page.close(); }
  }, 60000);
}

it('a recommended answer carries the 推荐 tag on the answered card', async () => {
  const recommended = messages(false).map(message => message.seq === 10
    ? { ...message, content: reply('第 5 段回复。', { ...card, recommended: 1, recommendationReason: '时间够拍也够剪。' }) }
    : message.seq === 11 ? { ...message, content: '3 到 6 小时' } : message);
  const { page, errors } = await open(1280, 800, { values: missing, withCard: false, messages: recommended });
  try {
    await ui(page.getByRole('region', { name: '已回答的提问' }).getByText('推荐', { exact: true })).toBeVisible();
    expect(errors).toEqual([]);
  } finally { await page.close(); }
}, 60000);

for (const [width, height] of [[1280, 800], [390, 844]] as const) {
  it(`${width}x${height}: the open card is a message in the list; scrolled away, "有 1 个提问等你回答" brings it back`, async () => {
    const { page, errors } = await open(width, height, { values: missing, withCard: true });
    try {
      const log = page.getByRole('log', { name: '完整 AI 教练消息' }), cardRegion = page.getByRole('region', { name: 'AI 教练提问' });
      expect(await cardRegion.evaluate(element => Boolean(element.closest('[role=log]'))), 'card inside the message list').toBe(true);
      const pill = page.getByRole('button', { name: '有 1 个提问等你回答' });
      await cardRegion.evaluate(element => element.scrollIntoView({ block: 'nearest' }));
      await page.waitForTimeout(200);
      await ui(pill).toHaveCount(0);
      await log.evaluate(element => { element.scrollTop = 0; });
      await ui(pill).toBeVisible();
      expect(await reachable(pill)).toBe(true);
      await pill.click();
      await ui(pill).toHaveCount(0, { timeout: 3000 });
      await expect.poll(async () => (await inView(cardRegion.getByRole('button', { name: '3 到 6 小时' }))).inside).toBe(true);
      expect(errors).toEqual([]);
    } finally { await page.close(); }
  }, 60000);
}

it('1280x800: the title, the steps and the step actions are in the right column; the middle is the conversation only', async () => {
  const { page, errors } = await open(1280, 800, { values: missing, withCard: false });
  try {
    const right = page.getByRole('complementary', { name: '当前成果' });
    await ui(right.getByRole('heading', { name: '我的定位分析' })).toBeVisible();
    await ui(right.getByText(/整体规划 · 第 1 步进行中 · 已记 4\/6/)).toBeVisible();
    await ui(right.getByRole('navigation', { name: '定位步骤' })).toBeVisible();
    await ui(right.getByRole('button', { name: '工作信息' })).toBeVisible();
    await ui(right.getByRole('button', { name: '让教练接着问我' })).toBeVisible();
    await ui(right.getByRole('button', { name: '导出已确认资料' })).toBeVisible();
    // The steps strip is thin and sits above the checklist.
    const strip = (await right.getByRole('navigation', { name: '定位步骤' }).boundingBox())!;
    expect(strip.height).toBeLessThanOrEqual(40);
    expect(strip.y).toBeLessThan((await right.getByLabel('定位清单').first().boundingBox())!.y);
    const main = page.locator('main');
    await ui(main.getByRole('navigation', { name: '定位步骤' })).toHaveCount(0);
    await ui(main.getByRole('button', { name: '导出已确认资料' })).toHaveCount(0);
    await ui(main.getByRole('button', { name: '让教练接着问我' })).toHaveCount(0);
    expect(errors).toEqual([]);
  } finally { await page.close(); }
}, 60000);

it('390x844: one row above the conversation (title, step, 清单); the steps are at the top of the 清单 sheet', async () => {
  const { page, errors } = await open(390, 844, { values: missing, withCard: false });
  try {
    await ui(page.getByText('第 1 步 了解你 · 进行中')).toBeVisible();
    await ui(page.getByRole('navigation', { name: '定位步骤' })).toHaveCount(0);
    const open = page.getByRole('button', { name: /^清单/ });
    await ui(open).toContainText('4/6');
    expect((await open.boundingBox())!.height).toBeGreaterThanOrEqual(44);
    await open.click();
    const sheet = page.getByRole('complementary', { name: '当前成果' });
    const steps = sheet.getByRole('navigation', { name: '定位步骤' });
    await ui(steps).toBeVisible();
    for (const title of ['了解你', '诊断与对标']) await ui(steps.getByRole('button', { name: new RegExp(title) })).toBeVisible();
    expect((await steps.boundingBox())!.y).toBeLessThan((await sheet.getByLabel('定位清单').first().boundingBox())!.y);
    await ui(sheet.getByRole('button', { name: '导出已确认资料' })).toBeVisible();
    expect(errors).toEqual([]);
  } finally { await page.close(); }
}, 60000);

for (const width of [1280, 390]) for (const second of ['ready', 'updates', 'missing'] as const) {
  it(`step two ${second} at ${width}, the checklist uses the same review gate as the chat`, async () => {
    const messagesForStep = [
      { seq: 1, role: 'user', turnId: 1, content: '先从咨询做起，视频只做中文版。' },
      { seq: 2, role: 'assistant', turnId: 1, content: reply('先用中文讲清一个报税问题，看看大家最想咨询什么。' +
        (second === 'missing' ? '你想参考哪些账号？' : '我把这一步整理进清单了。'), null) },
    ];
    const { page, changes, errors } = await open(width, 844, { second, values: ready, withCard: false, turn: refused, messages: messagesForStep });
    const dir = process.env.RESEARCH_SHOTS_DIR;
    const snap = async (name: string) => {
      await page.evaluate(() => document.fonts.ready);
      if (dir) await page.screenshot({ path: dir + '/' + name + '-' + width + '.png', animations: 'disabled' });
    };
    try {
      const card = page.getByRole('region', { name: '本步确认' });
      const side = page.getByRole('complementary', { name: '当前成果' });
      const go = side.getByRole('button', { name: '核对并进入第 3 步' });
      if (second === 'ready') {
        await ui(card).toContainText('第 2 步聊完了，可以进入第 3 步');
        await card.scrollIntoViewIfNeeded();
        await snap('step2');
        await card.getByRole('button', { name: '查看清单' }).click();
      } else {
        await ui(card).toHaveCount(0);
        if (width === 390) await page.getByRole('button', { name: /^清单/ }).click();
      }
      if (second === 'updates') {
        await ui(go).toBeDisabled();
        // The word marks wait behind 查看改动 (Owner 2026-12-20, g-graylum#1182); opened, they show as before.
        await snap('updates-folded');
        await side.locator('details:has(> summary:text-is("查看改动"))').evaluateAll(all => all.forEach(d => { (d as HTMLDetailsElement).open = true; }));
        await ui(side.locator('ins').first()).toBeVisible();
        await ui(side.locator('del').last()).toBeVisible();
        await side.locator('ins').first().scrollIntoViewIfNeeded();
        await snap('changes');
        await side.locator('del').last().scrollIntoViewIfNeeded();
      } else if (second === 'missing') await ui(side.getByRole('button', { name: '让教练接着问我' })).toBeEnabled();
      else {
        await ui(go).toBeEnabled();
        await ui(side.locator('[data-channel-row]')).toHaveCount(3);
        await ui(side.getByRole('link', { name: '看陈税务师讲税主页' })).toHaveAttribute('href', 'https://www.youtube.com/@sample0');
      }
      await snap('footer-' + second);
      if (second === 'ready') {
        await go.click();
        const dialog = page.getByRole('dialog');
        const finish = dialog.getByRole('button', { name: '确认无误，进入下一步' });
        await ui(finish).toBeEnabled();
        expect(changes).toEqual([]);
        await ui(dialog.getByRole('heading')).toHaveText('核对第 2 步，然后进入第 3 步');
        await ui(dialog.getByLabel('核对：在哪个平台做')).toBeEnabled();
        await snap('review');
        await finish.click();
        await ui(side).toContainText('第 3 步进行中');
        expect(changes).toEqual(['information','save','confirm']);
        await snap('step3');
      }
      expect(errors).toEqual([]);
    } finally { await page.close(); }
  }, 30000);
}
