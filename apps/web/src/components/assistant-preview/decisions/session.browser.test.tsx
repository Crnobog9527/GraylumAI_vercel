/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
import { chromium, expect as ui, type Browser } from '@playwright/test';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { buildWorkspacePage, openTab, ORIGIN } from '../../workspace-v3/__tests__/workspace-test-harness';

const entry=`import {createElement as h} from 'react';
import {createRoot} from 'react-dom/client';
import '@/app/globals.css';
import {Preview} from '@/components/assistant-preview/decisions/preview.fixture';
createRoot(document.getElementById('root')).render(h(Preview));`;
let browser:Browser, html:string;
beforeAll(async()=>{
  html=await buildWorkspacePage('',entry,false,false,{},true);
  browser=await chromium.launch();
},60000);
afterAll(async()=>{
  if(!browser) return;
  const remaining=browser.contexts().length;
  await browser.close();
  expect(remaining).toBe(0);
  expect(browser.isConnected()).toBe(false);
},60000);
it('requires an explicit choice and keeps multiple angles, drafts and focus without writes',async()=>{
  const {page,errors,close}=await openTab(browser,html,{width:1280});
  const writes:string[]=[];
  page.on('request',r=>{if(r.method()!=='GET') writes.push(r.url());});
  const btn=(name:string)=>page.getByRole('button',{name,exact:true});
  const box=page.getByLabel('给教练发消息');
  const start=btn('换个角度，再做几条');
  const apply=btn('确认想法');
  try {
    await page.goto(ORIGIN);
    await start.click();
    await ui(apply).toBeDisabled();
    const choices=page.getByLabel('可多选').locator('button');
    await choices.nth(0).click();
    await choices.nth(1).click();
    await ui(choices.nth(2)).toBeDisabled();
    await btn('换一批角度').click();
    await ui(apply).toBeDisabled();
    await ui(choices).toHaveCount(6);
    await apply.click();
    await ui(start).toBeFocused();
    await start.click();
    await ui(page.locator('button[aria-pressed=true]')).toHaveCount(2);
    await box.fill('还没发');
    await page.keyboard.press('Escape');
    await ui(start).toBeFocused();
    await start.click();
    await ui(box).toHaveValue('还没发');
    await btn('模拟换版').click();
    await ui(apply).toBeDisabled();
    await ui(page.getByRole('alert')).toHaveCount(0);
    await ui(choices).toHaveCount(4);
    await ui(box).toHaveValue('还没发');
    await page.getByLabel('身份').selectOption('乙');
    await ui(box).toHaveValue('');
    await btn('撤权').click();
    await ui(box).toHaveCount(0);
    await btn('恢复权限').click();
    await ui(box).toHaveValue('');
    expect(writes).toEqual([]);
    expect(errors).toEqual([]);
  } finally {await close();}
},30000);
it('keeps the twelve answers independent, including same-name accounts on different platforms',async()=>{
  const {page,errors,close}=await openTab(browser,html,{width:1440});
  const box=page.getByLabel('给教练发消息');
  try {
    await page.goto(ORIGIN);
    await page.getByRole('button',{name:'平台适配',exact:true}).click();
    const use=page.getByRole('button',{name:/用途 ·/});
    await box.fill('只在这里');
    await page.getByRole('button',{name:/形式 ·/}).click();
    await ui(box).toHaveValue('');
    await use.click();
    await ui(box).toHaveValue('只在这里');
    await page.getByLabel('平台').selectOption('Instagram');
    await ui(box).toHaveValue('');
    await page.getByLabel('平台').selectOption('TikTok');
    await ui(box).toHaveValue('只在这里');
    expect(errors).toEqual([]);
  } finally {await close();}
},20000);

it('selects a new proposal, splits experiments, keeps checked angles and advances four answers',async()=>{
  const {page,errors,close}=await openTab(browser,html,{width:1440});
  const box=page.getByLabel('给教练发消息');
  const click=(name:string)=>page.getByRole('button',{name,exact:true}).click();
  const selected=page.locator('button[aria-pressed=true]');
  const ask=async(text:string)=>{await box.fill(text);await box.press('Enter');await page.getByText('正在回复…').waitFor({state:'hidden'});};
  try {
    await page.goto(ORIGIN);
    await click('改平台分工');
    await page.getByText('各有侧重').click();
    await ask('客人故事也发 X');
    await ui(selected).toContainText('客人故事 → Instagram、X');
    await ui(selected).not.toContainText('过程揭秘 → TikTok、Instagram');
    await ui(selected).toContainText('新');
    await click('先不定');await click('下一条验证什么');
    await ask('开头改成先报价格，结尾改成提问');
    await ui(page.getByText('确认想法')).toBeDisabled();
    await page.getByRole('button',{name:/结尾改成提问/}).click();
    await ui(selected).toHaveCount(1);
    await ui(selected).not.toContainText('开头改成');
    await click('先不定');await click('换个角度，再做几条');
    await page.getByLabel('可多选').locator('button').first().click();await ask('讲给新手听');
    await ui(selected).toHaveCount(2);
    await click('先不定');await click('平台适配');
    for(const name of ['拉新','30 秒内的过程短视频','每周 4 条','置顶播放最好的一条，简介写明在湾区']) await click(name);
    await ui(page.getByText('你定的',{exact:true})).toHaveCount(4);
    await ui(page.getByText('确认想法')).toHaveCount(0);
    expect(errors).toEqual([]);
  } finally {await close();}
},30000);

it.each(['history','revision','target','failure','confirm'])('follows prototype flow: %s',async mode=>{
  const {page,errors,close}=await openTab(browser,html,{width:1280});
  const btn=(name:string)=>page.getByRole('button',{name,exact:true});
  const box=page.getByLabel('给教练发消息');
  const log=page.getByRole('log');
  try {
    await page.goto(ORIGIN);
    if(mode==='history'||mode==='revision'){
      await btn('平台适配').click();
      await btn('拉新').click();
      await btn('30 秒内的过程短视频').click();
      if(mode==='revision'){
        await btn('模拟换版').click();
        await ui(page.getByText('你定的',{exact:true})).toHaveCount(2);
      }
      await ui(log).toContainText('拉新');
      await ui(log).toContainText('30 秒内的过程短视频');
      await ui(log).toContainText('用途');
      await ui(log).toContainText('频率');
    }else if(mode==='target'){
      await btn('和教练商量目标').click();
      await ui(btn('全部平台一起调')).toHaveCount(0);
      await page.getByLabel('平台',{exact:true}).selectOption('all');
      await ui(page.getByLabel('选一个')).toContainText('16,000');
    }else{
      const start=btn('下一条验证什么');
      await start.click();
      await page.getByLabel('选一个').locator('button').first().click();
      if(mode==='failure'){
        await box.fill('没有发出的条件');
        await page.context().setOffline(true);await box.press('Enter');
        await ui(btn('重试')).toBeVisible();await page.context().setOffline(false);
        await ui(btn('确认想法')).toBeEnabled();
      }else{
        await btn('确认想法').click();
        await ui(start).toBeFocused();
      }
    }
    expect(errors).toEqual([]);
  }finally{await close();}
},20000);

it('does not confirm a previous weekly choice after the new cap is refused', async () => {
  const occupied = await buildWorkspacePage('', entry, false, false, {
    './samples/calendar': `import {calendar as sample} from '@/components/assistant-preview/decisions/samples/calendar';
      export function calendar(late) {
        const base = sample(late);
        base.slots[0].reason = base.slots[3].reason = 'protected';
        return base;
      }`,
  }, true);
  const {page, errors, close} = await openTab(browser, occupied, {width:1280});
  const button = (name:string) => page.getByRole('button', {name, exact:true});
  try {
    await page.goto(ORIGIN);
    await button('按剩下的时间重排').click();
    await button('无漏发').click();
    const two = page.getByRole('button', {name:/每周 2 条/});
    await two.click();
    await ui(button('确认想法')).toBeEnabled();
    const box = page.getByLabel('给教练发消息');
    await box.fill('每周一条');
    await box.press('Enter');
    await ui(page.getByRole('button', {name:/每周 1 条 新/})).toBeDisabled();
    await ui(button('确认想法')).toBeDisabled();
    await ui(page.getByRole('log')).toContainText('本阶段空位不足或与保留项冲突');
    await two.click();
    await ui(button('确认想法')).toBeEnabled();
    expect(errors).toEqual([]);
  } finally { await close(); }
}, 30000);

it.each([
  ['按剩下的时间重排','为什么推荐第一个？','我周末没空，只能周三'],
  ['按剩下的时间重排','为什么推荐第一个？','这两周每周最多 0 条，先停一下'],
  ['加一个内容方向','为什么推荐第一个？','我先不加，等看完数据再说'],
  ['这一章怎么改','两版差在哪？','不要太短'],
  ['和教练商量目标','为什么这么建议？','这个月定 100'],
  ['改平台分工','为什么这么分？','定价透明不发 Instagram'],
  ['改平台分工','为什么这么分？','定价透明别发 Instagram'],
  ['和教练商量目标','为什么这么建议？','我先不改目标，25,000 只是举例'],
])('clears refused conditions but preserves questions in %s (%s / %s)',async (menu,why,request)=>{
  const {page,errors,close}=await openTab(browser,html,{width:1280});
  const btn=(name:string)=>page.getByRole('button',{name,exact:true});
  const box=page.getByLabel('给教练发消息');
  const selected=page.getByLabel('选一个').locator('[aria-pressed=true]');
  const first=page.getByLabel('选一个').locator('button').first();
  try {
    await page.goto(ORIGIN);
    await btn(menu).click();
    const confirm=btn(menu==='加一个内容方向'?'加上这个方向':'确认想法');
    if(menu==='按剩下的时间重排') await btn('无漏发').click();
    await first.click();
    await btn(why).click();
    await ui(page.getByRole('log')).toContainText(why);
    await ui(confirm).toBeEnabled();
    await ui(selected).toHaveCount(1);
    await box.fill(request);
    await box.press('Enter');
    await ui(page.getByRole('log')).toContainText(request);
    await ui(page.getByText('正在回复…')).toHaveCount(0);
    await ui(selected).toHaveCount(0);
    await ui(confirm).toBeDisabled();
    await first.click();
    await ui(confirm).toBeEnabled();
    expect(errors).toEqual([]);
  } finally {await close();}
},20000);

it.each(['不知道','我还不知道怎么选','这项先跳过，等看完数据再说'])('keeps an undecided adaptation answer open for discussion: %s',async q=>{
  const {page,errors,close}=await openTab(browser,html,{width:1440});
  try {
    await page.goto(ORIGIN);
    await page.getByRole('button',{name:'平台适配',exact:true}).click();
    const box=page.getByLabel('给教练发消息');
    await box.fill(q);
    await box.press('Enter');
    await ui(page.getByRole('log')).toContainText(q);
    await ui(page.getByText('正在回复…')).toHaveCount(0);
    await ui(page.getByText('你定的',{exact:true})).toHaveCount(0);
    await ui(page.getByRole('button',{name:/用途 ·/})).toHaveAttribute('aria-pressed','true');
    await page.getByRole('button',{name:'拉新',exact:true}).click();
    await ui(page.getByText('你定的',{exact:true})).toHaveCount(1);
    expect(errors).toEqual([]);
  } finally {await close();}
},20000);

it('keeps repeated deferrals open and reopens only the requested field',async()=>{
  const {page,errors,close}=await openTab(browser,html,{width:1280});
  const button=(name:string|RegExp)=>page.getByRole('button',{name,exact:true});
  const use=button(/^用途 ·/);
  const decided=page.getByText('你定的',{exact:true});
  const send=async(q:string)=>{
    const box=page.getByLabel('给教练发消息');
    await box.fill(q);
    await box.press('Enter');
    await ui(page.getByRole('log')).toContainText(q);
    await ui(page.getByText('正在回复…')).toHaveCount(0);
  };
  try {
    await page.goto(ORIGIN);
    await button('平台适配').click();
    for(const q of ['让我想想','等看完数据再定','先放着','还没定']) {
      await send(q);
      await ui(decided).toHaveCount(0);
      await ui(use).toHaveAttribute('aria-pressed','true');
    }
    await send('不选拉新，选接单');
    await ui(use).toContainText('用途 · 接单');
    await button('30 秒内的过程短视频').click();
    await use.click();
    await send('拉新是什么意思');
    await ui(decided).toHaveCount(2);
    await ui(use).toContainText('用途 · 接单');
    await send('先不定');
    await ui(decided).toHaveCount(1);
    await button('模拟换版').click();
    await button('取消').click();
    await button('平台适配').click();
    await ui(use).toContainText('要你定');
    await ui(button(/^形式 ·/)).toContainText('你定的');
    await send('先拉新，别的以后再说');
    await ui(use).toContainText('用途 · 拉新');
    await ui(button(/^频率 ·/)).toHaveAttribute('aria-pressed','true');
    expect(errors).toEqual([]);
  } finally {await close();}
},25000);

it('retains a chosen use on requests for help and deferrals for other fields',async()=>{
  const {page,errors,close}=await openTab(browser,html,{width:1440});
  const use=page.getByRole('button',{name:/^用途 ·/});
  const box=page.getByLabel('给教练发消息');
  const send=async(q:string)=>{
    await box.fill(q);
    await box.press('Enter');
    await ui(page.getByRole('log')).toContainText(q);
    await ui(page.getByText('正在回复…')).toHaveCount(0);
  };
  try {
    await page.goto(ORIGIN);
    await page.getByRole('button',{name:'平台适配',exact:true}).click();
    await send('选第二个');
    await ui(use).toContainText('用途 · 接单');
    await use.click();
    for(const q of ['帮我想想','给我看看数据','形式先不定','频率以后再说','选错了']){
      await send(q);
      await ui(use).toHaveAttribute('aria-pressed','true');
      await ui(use).toContainText('用途 · 接单');
      await ui(use).toContainText('你定的');
    }
    await send('就用接单，别的以后再说');
    await ui(use).toContainText('用途 · 接单');
    await ui(page.getByRole('button',{name:/^形式 ·/})).toHaveAttribute('aria-pressed','true');
    expect(errors).toEqual([]);
  } finally {await close();}
},25000);

it.each(['数据','区别','受众','取消','生效','方向'])('preview repair · %s',async(test)=>{
  const {page,errors,close}=await openTab(browser,html,{width:1440});
  const btn=(name:string)=>page.getByRole('button',{name,exact:true});
  const send=async(text:string)=>{
    const box=page.getByLabel('给教练发消息');
    await box.fill(text);
    await box.press('Enter');
    await ui(page.getByRole('log')).toContainText(text);
    await ui(page.getByText('正在回复…')).toHaveCount(0);
  };
  try {
    await page.goto(ORIGIN);
    if(test==='方向'){
      const start=btn('加一个内容方向');
      await start.click();
      await send('蛋糕怎么选');
      await ui(btn('加上这个方向')).toBeEnabled({timeout:1200});
      await btn('加上这个方向').click();
      await ui(start).toBeFocused();
      await ui(page.getByRole('status')).toContainText('模拟加上了：蛋糕怎么选');
      await page.getByLabel('身份').selectOption('乙');
      await ui(page.getByText(/蛋糕怎么选/)).toHaveCount(0);
    } else {
      await btn('平台适配').click();
      await btn('接单').click();
      const use=page.getByRole('button',{name:/^用途 ·/});
      if(test==='生效'){
        await ui(page.getByText(/还有 3 件没定/)).toBeVisible({timeout:1200});
        await btn('30 秒内的过程短视频').click();
        await btn('每周 2 条').click();
        await btn('置顶报价视频，简介放下单链接').click();
        await btn('让方案生效').click();
        await ui(page.getByRole('heading')).toContainText('TikTok 适配方案生效了（模拟）');
        await ui(page.getByText('每周 2 条',{exact:true})).toBeVisible();
        await btn('好了').click();
        await ui(btn('平台适配')).toBeFocused();
      } else if(test==='受众'){
        const audience=page.getByRole('button',{name:/^受众 ·/});
        await audience.click();
        await send('改成给第一次定制蛋糕的人');
        await ui(audience).toContainText('第一次定制蛋糕的人',{timeout:1200});
        await ui(audience).toContainText('你定的');
      } else {
        await use.click();
        if(test==='取消'){
          await ui(btn('取消')).toBeVisible({timeout:1200});
          await btn('取消').click();
          await btn('平台适配').click();
        } else {
          await send(test==='数据'?'给我看看数据':'两个有什么区别');
          await ui(page.getByRole('log')).toContainText(test==='数据'?'没有可核对的明细':'接单看询价和订单',{timeout:1200});
        }
      }
      if(test!=='生效') await ui(use).toContainText('接单');
    }
    expect(errors).toEqual([]);
  } finally {await close();}
},20000);
