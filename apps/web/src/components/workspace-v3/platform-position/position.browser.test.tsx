/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
import { chromium, expect as ui } from '@playwright/test';
import { it, expect } from 'vitest';
import { buildWorkspacePage, openTab, ORIGIN } from '../__tests__/workspace-test-harness';

const client = `
  const businessId = '30000000-0000-4000-a000-000000000000';
  const version = '40000000-0000-4000-a000-000000000000';
  const today = '2026-12-28';
  const platforms = ['instagram','tiktok'];
  window.testAccess = { enabled:true };
  window.testSummary = { source:'live', brands:[{id:businessId, name:'手作', asOf:today, works:[],
    platforms:platforms.map(platform=>({platform,name:'手作',handle:null,fans:30,weekNewFans:0,readOn:null}))}] };
  const summary = {businessId,today,stage:null,positionAvailable:true,asOf:today+'T05:00:00Z',slots:[],goals:[],days:[],
    daysFrom:today,tries:[],lessons:[],undated:[],connections:[],waiting:[],publications:[]};
  trpc.opc.businesses.useQuery = () => answer([{businessId,drafts:[{draftId:'draft'}],currentSourceVersionId:version}]);
  trpc.opc.read = {useQuery:()=>answer({draftId:'draft',snapshot:{state:'published'},report:{available:true,id:version,
    report:{generatedReport:{data:{data:{platforms:[{role:'main',platform:'Instagram'}],content:{pillars:['陶艺']},topics:[{title:'上釉'}]}}}}}})};
  trpc.growth.summary.useQuery = () => answer(summary);
  trpc.growth.acceptGoals = {useMutation:()=>({})};
  const initial = {businessId,brandId:version,revision:1,enabled:true,fields:[],history:[{id:version}],goals:[],drafts:[],
    accounts:platforms.map(platform=>({id:platform,name:platform,platform,mode:'follow',active:true,sourceId:version,
      bindingSeq:1,assignment:'unset',directions:[],bio:'保留原文',sources:{},profileHistory:[]}))};
  const data = () => JSON.parse(sessionStorage.facts || 'null') || initial;
  const transport = async (path, input) => {
    const view = data();
    if (path==='receipt') return sessionStorage.receipt===input.requestId ? {requestId:input.requestId} : null;
    if (input.change.action==='read') return view;
    const {accountId,profile} = input.change;
    if (path==='preview') return {...view,previewHash:'a'.repeat(64),proposal:profile,affected:[{accountId,apply:true}]};
    sessionStorage.calls = String(Number(sessionStorage.calls||0)+1);
    sessionStorage.receipt=input.requestId;
    Object.assign(view.accounts.find(x=>x.id===accountId),profile);
    sessionStorage.facts=JSON.stringify(view);
    throw Error('lost response');
  };
  const invalid = {invalidate:()=>{}};
  const tools = {client:{growth:{positionPreview:{query:p=>transport('preview',p)},positionReceipt:{query:p=>transport('receipt',p)}}},
    growth:{summary:invalid},opc:{businesses:invalid,read:invalid}};
  trpc.useUtils=()=>tools;
  trpc.growth.positionConfirm={useMutation:()=>({mutateAsync:p=>transport('confirm',p)})};
  trpc.growth.positionPublish={useMutation:()=>({})};
`;

it('keeps the other platform intact and recovers a lost reply after reopening the real canvas', async () => {
  const html = await buildWorkspacePage(client);
  const browser = await chromium.launch();
  try {
    const { page, errors } = await openTab(browser, html);
    page.setDefaultTimeout(5000);
    await page.goto(ORIGIN + '/app/workspace');
    const click = (name: string) => page.getByRole('button', { name, exact: true }).click();
    await click('平台分工与定位');
    await page.getByRole('button', { name: '分工与简介' }).nth(1).click();
    await page.getByLabel(/^简介/).fill('新介绍');
    await page.setViewportSize({ width: 1280, height: 580 });
    await click('预览分工和资料');
    await ui(page.getByText('采用后会有什么变化')).toBeInViewport({ ratio: 1 });
    await click('取消');
    await ui(page.getByLabel(/^简介/)).toHaveValue('新介绍');
    expect(await page.evaluate(() => sessionStorage.calls)).toBeUndefined();
    await click('预览分工和资料');
    const confirm = page.getByRole('button', { name: '确认采用', exact: true });
    await ui(confirm).toBeInViewport({ ratio: 1 });
    await confirm.dblclick();
    await ui(page.getByRole('dialog')).toBeVisible();
    await ui(page.getByText('核对保存结果')).toBeVisible();
    await page.reload();
    await click('平台分工与定位');
    await click('核对保存结果');
    await ui(page.getByText(/已核对，这次修改已生效/)).toBeVisible();
    expect(await page.evaluate(() => sessionStorage.calls)).toBe('1');
    await page.getByRole('button', { name: '分工与简介' }).first().click();
    await ui(page.getByLabel(/^简介/)).toHaveValue('保留原文');
    expect(errors).toEqual([]);
  } finally { await browser.close(); }
}, 45000);
