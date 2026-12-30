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
    await ui(page.getByText('已确认 2 项意图 · 还没生效')).toBeVisible();
    await btn('撤回确认').click();
    await box.fill('还没发');
    await page.keyboard.press('Escape');
    await ui(start).toBeFocused();
    await start.click();
    await ui(box).toHaveValue('还没发');
    await btn('模拟换版').click();
    await ui(apply).toBeDisabled();
    await ui(page.getByRole('alert')).toContainText('过期');
    await btn('重新预览').click();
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
