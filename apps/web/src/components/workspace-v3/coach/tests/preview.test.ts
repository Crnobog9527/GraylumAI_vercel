/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
import type { Server } from 'node:http';
import { chromium, expect as ui, type Browser, type Page } from '@playwright/test';
import { beforeAll, afterAll, expect, it } from 'vitest';
import { preview } from './preview.mjs';

let browser: Browser;
let server: Server;
let url: string;
beforeAll(async () => {
  server = await preview();
  const address = server.address();
  if (!address || typeof address === 'string') throw Error('no port');
  url = 'http://127.0.0.1:' + address.port;
  browser = await chromium.launch({ headless: true });
}, 60000);
afterAll(async () => { server?.close(); await browser?.close(); }, 60000);
const stats = async () => (await (await fetch(url + '/state', { headers: { 'x-fixture': 'normal' } })).json()).stats;
const button = (page: Page, name: RegExp) => page.getByRole('button', { name });
const field = (page: Page, title: string) => page.locator('article').filter({ has: page.getByText(title, { exact: true }) });
const input = (p: Page) => p.getByRole('textbox', { name: '给教练的回复' });
const send = async (p: Page, text: string) => {
  await input(p).fill(text);
  await button(p, /^发送/).click();
};
const idle = async (p: Page) => {
  await ui(p.getByText('本轮尚未确认保存')).toHaveCount(0, {timeout:15000});
  await ui(button(p, /只查结果/)).toHaveCount(0);
};
const bakery = '我在杭州开烘焙店，每周只有三小时，不想露脸。更缺周末订单。';
async function start(width: number) {
  await fetch(url + '/reset', {method:'POST', headers:{'x-fixture':'normal'}});
  const context = await browser.newContext({ viewport: {width, height:840} });
  const p = await context.newPage();
  p.on('pageerror', err => console.error(err.message));
  p.setDefaultTimeout(6000);
  await p.goto(url);
  await button(p, /建立访谈草稿/).click();
  await ui(button(p,/开始对话/)).toBeVisible();
  expect((await stats()).posts).toBe(0);
  await button(p,/开始对话/).evaluate((b: HTMLButtonElement) => { b.click(); b.click(); });
  await ui(p.getByText(/先说说你希望/)).toBeVisible();
  await idle(p);
  expect((await stats()).posts).toBe(1);
  return p;
}
const shot = async (p: Page, name: string) => {
  if (process.env.COACH_SHOTS) await p.screenshot({ path: process.env.COACH_SHOTS + '/' + name + '.png', fullPage:true });
};

for (const width of [1280,390]) it('mentor seven notes and one confirmation at ' + width, async () => {
  const p = await start(width);
  if (width === 1280) await p.selectOption('#scenario', 'slow');
  const before = Date.now();
  await send(p,bakery);
  await ui(p.getByText(bakery,{exact:true})).toBeVisible();
  await ui(p.getByText('教练在回复…')).toBeVisible();
  await ui(p.getByRole('log').getByText(/先围绕/)).toBeVisible({timeout:10000});
  const first = Date.now();
  await ui(p.getByText('正在更新笔记…')).toBeVisible();
  await idle(p);
  console.log('synthetic ms',width,first-before,Date.now()-before);
  await p.selectOption('#scenario','normal');
  await ui(field(p,'时间和限制')).toContainText('每周三小时');
  await ui(field(p,'赛道与内容')).toContainText('待补充');
  await send(p,'家长给孩子订生日蛋糕');
  await idle(p);
  await ui(button(p,/YouTube/)).toBeVisible();
  await shot(p,'platform-'+width);
  expect(await p.evaluate(()=>document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
  await p.reload();
  await button(p,/其他/).click();
  await ui(input(p)).toBeFocused();
  expect((await stats()).posts).toBe(3);
  await button(p,/YouTube/).click();
  await idle(p);
  await ui(button(p,/YouTube/)).toHaveCount(0);
  await send(p,'只能拿出两小时，暂时没有对标');
  await idle(p);
  const track = field(p,'赛道与内容');
  await track.locator('summary').click();
  await track.getByRole('button',{name:/杭州/}).click();
  await ui(p.getByRole('textbox',{name:'赛道与内容'})).toHaveValue(bakery);
  await p.getByRole('textbox',{name:'赛道与内容'}).fill('生日蛋糕装饰过程');
  await button(p,/保存笔记/).click();
  await ui(track).toContainText('我改的');
  await shot(p,'notes-'+width);
  await send(p,'继续');
  await ui(p.getByText(/七项资料已齐/).first()).toBeVisible();
  await ui(p.getByRole('link',{name:'去核对并确认'})).toBeInViewport();
  await p.getByRole('link',{name:'去核对并确认'}).click();
  await ui(button(p,/核对无误/)).toBeInViewport();
  const reads: string[] = [];
  p.on('request', r => {if (/\/(access|read|api\/turn)$/.test(r.url())) reads.push(r.url());});
  await button(p,/核对无误/).dblclick();
  await ui(p.getByText('已确认这一步，笔记已保存。')).toBeInViewport();
  await ui(p.getByText('进行中',{exact:true})).toHaveCount(0);
  expect(reads).toEqual([]);
  await ui(p.getByText(/第一步已确认。访谈/)).toBeVisible();
  await p.reload();
  await ui(p.getByText(/第一步已确认。访谈/)).toBeVisible();
  expect(await stats()).toEqual({posts:5,saves:1,confirms:1});
  await p.context().close();
}, 50000);

it('only reads after disconnect, handles lost organizer, stop loss, stale cards and permission loss', async () => {
  const p = await start(1280);
  await p.selectOption('#scenario','lost');
  await send(p,bakery);
  await ui(button(p,/只查结果/)).toBeVisible();
  await p.reload();
  await ui(field(p,'已有条件')).toContainText('杭州');
  expect((await stats()).posts).toBe(2);
  await p.selectOption('#scenario','notes');
  await send(p,'每周两小时');
  await idle(p);
  await ui(field(p,'时间和限制')).toContainText('三小时');
  await ui(p.locator('aside')).toContainText('没有更新完整');
  await p.selectOption('#scenario','limit');
  await send(p,'未保存的句子');
  await input(p).fill('这条还在写');
  await idle(p);
  await ui(input(p)).toHaveValue('未保存的句子\n这条还在写');
  await ui(p.getByRole('log')).not.toContainText('未保存的句子');
  await p.selectOption('#scenario','normal');
  await send(p,'家长');
  await idle(p);
  const other = await p.context().newPage();
  await other.goto(url);
  await button(other,/YouTube/).click();
  await idle(other);
  await button(p,/TikTok/).click();
  await idle(p);
  await ui(field(p,'平台')).toContainText('YouTube');
  await p.selectOption('#scenario','denied');
  await p.evaluate(()=>window.dispatchEvent(new Event('focus')));
  await ui(p.getByText(/检查连接和账号权限/)).toBeVisible();
  await ui(p.getByText(bakery)).toHaveCount(0);
  await p.context().close();
}, 40000);

it('retires the platform card when a manual answer supersedes it, even on reload', async () => {
  const p = await start(390);
  await send(p,'家长');
  await idle(p);
  await ui(button(p,/YouTube/)).toBeVisible();
  await field(p,'平台').getByRole('button',{name:'我来写'}).click();
  await p.getByRole('textbox',{name:'平台'}).fill('X');
  await button(p,/保存笔记/).click();
  await ui(field(p,'平台')).toContainText('我改的');
  await ui(button(p,/YouTube/)).toHaveCount(0);
  await p.reload();
  await ui(input(p)).toBeVisible();
  await ui(button(p,/YouTube/)).toHaveCount(0);
  expect(await stats()).toEqual({posts:2,saves:1,confirms:0});
  await field(p,'赛道与内容').getByRole('button',{name:/让教练接着问.*消耗积分/}).click();
  await ui(p.getByRole('log')).toBeInViewport();
  await ui(p.getByText('请接着问我关于「赛道与内容」的问题。',{exact:true})).toBeVisible();
  await idle(p);
  await ui(field(p,'平台')).toContainText('X');
  expect((await stats()).posts).toBe(3);
  await p.context().close();
}, 30000);

it('keeps simultaneous edits, protects hand edits and resolves a suggestion', async () => {
  const a = await start(390);
  const b = await a.context().newPage();
  await b.goto(url);
  for (const page of [a,b]) await field(page,'时间和限制').getByRole('button',{name:'我来写'}).click();
  await a.getByRole('textbox',{name:'时间和限制'}).fill('四小时');
  await b.getByRole('textbox',{name:'时间和限制'}).fill('六小时');
  await button(a,/保存笔记/).click();
  await ui(field(a,'时间和限制')).toContainText('我改的');
  await button(b,/保存笔记/).click();
  await ui(b.getByRole('alert')).toContainText('其他窗口');
  await ui(b.getByRole('textbox',{name:'时间和限制'})).toHaveValue('六小时');
  await button(b,/取消修改/).click();
  await send(b,'现在两小时');
  await idle(b);
  await button(b,/保留原文/).click();
  await ui(field(b,'时间和限制')).not.toContainText('两小时');
  await ui(field(b,'时间和限制')).toContainText('四小时');
  expect((await stats()).posts).toBe(2);
  await a.context().close();
}, 30000);

it('requires an authoritative idle read and explicit identical retry after a dropped POST', async () => {
  const p = await start(390);
  const bodies: string[] = [];
  let offline = true;
  await p.route('**/api/turn*', async route => {
    if (route.request().method() === 'POST') {
      bodies.push(route.request().postData()!);
      if (bodies.length === 1) return route.abort();
    } else if (offline) return route.fulfill({status:503});
    await route.continue();
  });
  await send(p,bakery);
  await ui(button(p,/只查结果/)).toBeVisible();
  await ui(button(p,/原话重试/)).toHaveCount(0);
  await input(p).fill('下一句');
  offline = false;
  await p.reload();
  const retry = button(p,/原话重试/);
  await ui(retry).toBeVisible();
  await button(p,/只查结果/).click();
  expect(bodies).toHaveLength(1);
  await retry.dblclick();
  await idle(p);
  await ui(field(p,'已有条件')).toContainText('杭州');
  expect(bodies).toEqual([bodies[0],bodies[0]]);
  await ui(input(p)).toHaveValue('下一句');
  await p.context().close();
},30000);

it('restores a failed turn superseded by another tab without resending it', async () => {
  const a = await start(1280);
  await a.selectOption('#scenario','limit');
  await a.route('**/api/turn?*', route => route.fulfill({status:503}));
  await send(a,'原话没有保存');
  await ui(button(a,/只查结果/)).toBeVisible();
  const b = await a.context().newPage();
  await b.goto(url);
  await send(b,bakery);
  await idle(b);
  await a.unroute('**/api/turn?*');
  await a.reload();
  await ui(input(a)).toHaveValue('原话没有保存');
  await ui(button(a,/^发送/)).toBeEnabled();
  expect((await stats()).posts).toBe(3);
  await a.context().close();
},30000);

it('retains the editor through delayed and failed focus checks but clears it on refusal', async () => {
  const p = await start(1280);
  await field(p,'平台').getByRole('button',{name:'我来写'}).click();
  const edit = p.getByRole('textbox',{name:'平台'});
  await edit.fill('甲');
  let release!: () => void;
  const wait = new Promise<void>(r=>{release=r;});
  await p.route('**/api/turn?*', async route => { await wait; await route.fulfill({status:503}); });
  const focus = () => p.evaluate(()=>window.dispatchEvent(new Event('focus')));
  await focus();
  await ui(button(p,/保存笔记/)).toBeDisabled();
  await edit.pressSequentially('乙丙丁');
  release();
  await ui(button(p,/只查结果/)).toBeVisible();
  await edit.pressSequentially('戊');
  await ui(edit).toHaveValue('甲乙丙丁戊');
  await ui(button(p,/保存笔记/)).toBeDisabled();
  await p.unroute('**/api/turn?*');
  await p.route('**/api/turn?*', route => route.fulfill({status:403}));
  await focus();
  await ui(p.getByRole('log')).toHaveCount(0);
  await ui(edit).toHaveCount(0);
  await p.unroute('**/api/turn?*');
  await p.reload();
  await ui(input(p)).toBeVisible();
  await ui(edit).toHaveCount(0);
  await p.context().close();
},30000);

it('changes the selected platform in chat and protects a later manual correction', async () => {
  const p = await start(1280);
  await send(p,'家长');
  await idle(p);
  await button(p,/YouTube/).click();
  await idle(p);
  await send(p,'改成 TikTok');
  await idle(p);
  await ui(field(p,'平台')).toContainText('TikTok');
  await field(p,'平台').getByRole('button',{name:'修改'}).click();
  await p.getByRole('textbox',{name:'平台'}).fill('X');
  await button(p,/保存笔记/).click();
  await ui(field(p,'平台')).toContainText('我改的');
  await send(p,'改成 TikTok');
  await idle(p);
  await ui(field(p,'平台')).toContainText('待核对的新建议');
  await button(p,/保留原文/).click();
  await ui(field(p,'平台')).not.toContainText('TikTok');
  await ui(field(p,'平台')).toContainText('X');
  await p.context().close();
},30000);

it('uses workflow length limits including Unicode characters and excluding whitespace only for the minimum', async () => {
  const { lengthProblem } = await import('../model');
  const draft = { snapshot:{ workflow:{ steps:[{id:'about',minLength:3,maxLength:5}] } } } as Parameters<typeof lengthProblem>[0];
  expect(lengthProblem(draft,'about','😀  甲')).toContain('补充 1');
  expect(lengthProblem(draft,'about','😀  甲乙')).toBe('');
  expect(lengthProblem(draft,'about','😀   甲乙')).toContain('精简 1');
});

async function readyToConfirm() {
  const p = await start(390);
  await send(p, bakery + ' 家长 暂时没有对标');
  await idle(p);
  await button(p,/YouTube/).click();
  await idle(p);
  await field(p,'赛道与内容').getByRole('button',{name:'我来写'}).click();
  await p.getByRole('textbox',{name:'赛道与内容'}).fill('生日蛋糕装饰过程');
  await button(p,/保存笔记/).click();
  await ui(field(p,'赛道与内容')).toContainText('我改的');
  return p;
}

it('only warns about a lost confirmation when the authoritative read still shows an unconfirmed step', async () => {
  const p = await readyToConfirm();
  const confirm = button(p,/核对无误/);
  const warning = p.getByText(/未能核对操作结果/);
  const ids: string[] = [];
  await p.route('**/confirm', async route => {
    ids.push(route.request().postDataJSON().requestId);
    if (ids.length === 2) await route.fetch();
    await route.abort();
  });
  await confirm.click();
  await ui(warning.first()).toBeVisible();
  await ui(confirm).toBeEnabled();
  await confirm.click();
  await ui(p.getByText('已确认这一步，笔记已保存。')).toBeVisible();
  await ui(warning).toHaveCount(0);
  expect(ids).toEqual([ids[0],ids[0]]);
  expect((await stats()).confirms).toBe(1);
  await p.context().close();
},30000);

it('keeps the rejected note visible when another tab confirms before save', async () => {
  const editor = await readyToConfirm();
  const other = await editor.context().newPage();
  await other.goto(url);
  await field(editor,'赛道与内容').getByRole('button',{name:'修改'}).click();
  const text = '手作面包出炉过程';
  await editor.getByRole('textbox',{name:'赛道与内容'}).fill(text);
  await button(other,/核对无误/).click();
  const success = '已确认这一步，笔记已保存。';
  await ui(other.getByText(success)).toBeVisible();

  const rejected = editor.waitForResponse('**/save');
  await button(editor,/保存笔记/).click();
  expect((await rejected).status()).toBe(409);
  await ui(editor.getByText(/第一步已确认。访谈/)).toBeVisible();
  await ui(editor.getByText(success)).toHaveCount(0);
  await ui(editor.getByRole('alert')).toContainText('未保存');
  await ui(field(editor,'赛道与内容')).toContainText('生日蛋糕装饰过程');
  const copy = editor.getByRole('textbox',{name:'未保存的赛道与内容'});
  await ui(copy).toHaveValue(text);
  await ui(copy).not.toBeEditable();
  await ui(button(editor,/保存笔记|核对无误/)).toHaveCount(0);
  await editor.reload();
  await ui(copy).toHaveValue(text);
  expect(await stats()).toEqual({posts:3,saves:1,confirms:1});
  await editor.context().close();
},30000);
