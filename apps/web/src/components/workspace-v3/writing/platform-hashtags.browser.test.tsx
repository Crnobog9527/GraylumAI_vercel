/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
import { chromium, expect as ui, type Browser, type Page } from '@playwright/test';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { buildWorkspacePage, openTab, ORIGIN } from '../__tests__/workspace-test-harness';
import { hashtagIdeas } from './platform-hashtags';

let browser: Browser;
let html: string;
beforeAll(async () => {
  html = await buildWorkspacePage(`
    import { createElement } from 'react';
    import { createRoot } from 'react-dom/client';
    import { PlatformCanvas } from '@/components/workspace-v3/writing/platform-canvas';
    const mode = location.pathname.slice(1);
    const targets = ['instagram','tiktok','x','youtube'].map((platform, i) => ({
      platform, targetId: platform, form: ['image_text','video','article','video'][i], version:1,
      state: mode === 'locked' ? 'locked' : 'draft', reason: mode === 'locked' ? 'published' : null,
    }));
    const original = { title: 'Coffee Latte', body:'Espresso roast',
      description:mode === 'long' ? '茶'.repeat(2193) : '抹茶  拿铁\\n＃ＣＯＦＦＥＥ', assets:[], manual:[], outdated:[] };
    if (mode === 'dessert') Object.assign(original, {
      title:'提拉米苏 舒芙蕾', description:'比星巴克便宜', body:'甜点'
    });
    if (mode === 'family') Object.assign(original, {
      title:'宝宝 辅食', description:'妈妈 早餐', body:'奶奶'
    });
    if (mode === 'five') original.description = '#one #two #three #four ＃five';
    if (mode === 'basque') Object.assign(original, {
      title:'在家做巴斯克蛋糕的三个方法', description:'新手也能一次成功', body:'今天教你做巴斯克蛋糕。'
    });
    if (mode === 'english') Object.assign(original, {
      title:'How to brew coffee at home', description:'It is easier than you think', body:'If you want to make better coffee, start with fresh beans.'
    });
    if (mode === 'question') Object.assign(original, {
      title:'为什么你的蛋糕总是塌？', description:'因为你没有注意这一点', body:'很多人都会遇到这个问题。'
    });
    const details = targets.map(({targetId}, i) => ({
      targetId, targetRevision:1, selectedId:targetId+'1', media:[], final:mode==='final',
      content: i ? {...original, title:'Cakes', body:'Bakery Cookies', description:'生日蛋糕'} : original,
    }));
    const data = {title:'短标题', originalTitle:'原题', businessId:'garden', workItemId:'work', primary:'instagram', form:'image_text',
      view:{workItemId:'work',targets,manifestRevision:9}, shared:{...original, description:'共用稿简介'}, choices:[], details};
    const versions = new Map(details.map(d => [d.targetId, [d.content]]));
    const sent = window.sent = [];
    const io = { change: async input => {
      sent.push(input);
      if(mode==='conflict') throw Error('GROWTH_VERSION_CONFLICT');
      if(mode==='retry' && sent.length===1) throw Error('lost');
      const i = details.findIndex(d => d.targetId===input.targetId);
      const d = details[i];
      const saved = versions.get(d.targetId);
      const source = input.action === 'undo' || input.action === 'restore'
        ? saved.find((_, n) => d.targetId + (n + 1) === input.sourceId)
        : {...d.content,...input.fields,manual:['description']};
      if (!source || input.selectedId !== d.selectedId || input.targetRevision !== d.targetRevision ||
          (input.action === 'undo' && input.sourceId !== d.targetId + (saved.length - 1))) throw Error('GROWTH_VERSION_CONFLICT');
      d.content = source;
      saved.push(source);
      d.selectedId = input.targetId + (++targets[i].version);
      return {versionId:d.selectedId, revision:++d.targetRevision};
    }, load:async () => structuredClone(data), history: async ({workItemId,targetId,version}) => {
      const saved = versions.get(targetId)[version - 1];
      return {workItemId,targetId,version,content:saved ? {
        versionId:targetId+version, title:saved.title, description:saved.description, body:saved.body, status:'draft', simulated:false
      } : null};
    }};
    const mount = document.body.appendChild(document.createElement('main'));
    mount.style.height = '100dvh';
    createRoot(mount).render(createElement(PlatformCanvas,{initial:structuredClone(data), io, readOnly:mode==='readonly'}));
  `);
  browser = await chromium.launch();
}, 60000);
afterAll(async () => { await browser?.close(); });

const button = (page: Page, name: string | RegExp) => page.getByRole('button', { name, exact: typeof name === 'string' });
const open = (page: Page) => button(page, '加话题标签');
const sent = (page: Page) => page.evaluate(() => Reflect.get(window, 'sent'));

it('deduplicates against original tags and other sources and ignores URLs, addresses and handles', () => {
  const data = { title:'Coffee 抹茶 Latte', description:'＃ＣＯＦＦＥＥ #抹茶 @barista foo@example.com https://coffee.test',
    body:'LATTE beans' };
  expect(hashtagIdeas('instagram', data)).toEqual([{ tag:'#Latte', source:'标题' }, { tag:'#beans', source:'稿件' }]);
  expect(hashtagIdeas('tiktok', data)[0]).toEqual({tag:'#LATTE', source:'视频脚本'});
  expect(hashtagIdeas('tiktok', { ...data, title:'抹茶', body:'Coffee' })).toEqual([]);
});

it('previews both descriptions, cancels, writes one field and undoes only the saved target', async () => {
  const {page, errors, close} = await openTab(browser, html);
  try {
    await page.goto(ORIGIN + '/canvas');
    const dialog = page.getByRole('dialog');
    await open(page).click();
    await ui(dialog).toContainText('不代表实时热度');
    await ui(dialog).toContainText('来自标题');
    await ui(dialog.getByRole('checkbox', {name:/coffee/i})).toHaveCount(0);
    await button(page,'不加了').click();
    await open(page).click();
    await page.keyboard.press('Escape');
    await ui(open(page)).toBeFocused();
    expect(await sent(page)).toEqual([]);
    await button(page,/TikTok · v1/).click();
    await open(page).click();
    await ui(dialog).toContainText('#Bakery');
    await ui(dialog).not.toContainText('Latte');
    await button(page,'不加了').click();
    await button(page,/Instagram · v1/).click();
    await open(page).click();
    for (const item of await dialog.getByRole('checkbox').all()) await item.uncheck();
    await ui(button(page,/确认添加/)).toBeDisabled();
    await dialog.getByRole('checkbox', {name:/Latte/}).check();
    const original = '抹茶  拿铁\n＃ＣＯＦＦＥＥ';
    const description = original + '\n#Latte';
    expect(await dialog.locator('div > p').allTextContents()).toEqual([original, description]);
    await button(page,'确认添加 1 个标签').click();
    await ui(page.getByLabel('简介',{exact:true})).toHaveValue(description);
    const [edit] = await sent(page);
    expect(edit).toMatchObject({op:'save', action:'edit', targetId:'instagram', selectedId:'instagram1', targetRevision:1, manifestRevision:9});
    expect(edit.fields).toEqual({description});
    expect(edit).not.toHaveProperty('assets');
    await button(page,'共用稿').click();
    await ui(open(page)).toHaveCount(0);
    await ui(page.getByLabel('简介',{exact:true})).toHaveValue('共用稿简介');
    await button(page,/TikTok · v1/).click();
    await ui(button(page,'撤销添加标签')).toHaveCount(0);
    await ui(page.getByLabel('简介',{exact:true})).toHaveValue('生日蛋糕');
    await button(page,/Instagram · v2/).click();
    await button(page,'撤销添加标签').click();
    await ui(page.getByLabel('简介',{exact:true})).toHaveValue(original);
    await ui(button(page,'撤销添加标签')).toHaveCount(0);
    expect(await sent(page)).toEqual([edit, expect.objectContaining({
      action:'undo', targetId:'instagram', selectedId:'instagram2', sourceId:'instagram1', targetRevision:2, fields:{} })]);
    expect(errors).toEqual([]);
  } finally { await close(); }
}, 30000);

it('guards locked, final, unsaved and read-only drafts, unsupported platforms and overlength captions', async () => {
  const {page, errors, close} = await openTab(browser, html, {width:360,height:760});
  try {
    for (const mode of ['locked','readonly','final']) {
      await page.goto(ORIGIN + '/' + mode);
      await ui(page.getByLabel('简介',{exact:true})).toBeVisible();
      await ui(open(page)).toHaveCount(0);
    }
    await page.goto(ORIGIN + '/long');
    await button(page,'适配全图').click();
    await open(page).click();
    await ui(page.getByRole('alert')).toContainText('超出 Instagram');
    await ui(button(page,/确认添加/)).toBeDisabled();
    const dialog = page.getByRole('dialog');
    await ui(dialog).toBeInViewport();
    const bounds = await dialog.boundingBox();
    expect(bounds?.width).toBeGreaterThan(310);
    expect(bounds?.width).toBeLessThanOrEqual(360);
    expect(await dialog.evaluate(d => d.scrollWidth <= d.clientWidth)).toBe(true);
    for (const item of await dialog.getByRole('checkbox').all()) await item.uncheck();
    const coffee = dialog.getByRole('checkbox', {name:/Coffee/});
    await coffee.check();
    await ui(dialog.getByText(/2201 字/)).toBeVisible();
    await ui(button(page,/确认添加/)).toBeDisabled();
    await coffee.uncheck();
    await dialog.getByRole('checkbox', {name:/Latte/}).check();
    await ui(button(page,/确认添加/)).toBeEnabled();
    await ui(dialog.getByText(/2200 字/)).toBeVisible();
    await button(page,'不加了').click();
    await page.getByLabel('简介',{exact:true}).fill('未存');
    await ui(open(page)).toHaveCount(0);
    for (const platform of [/X · v1/,/YouTube · v1/]) {
      await button(page,platform).click();
      await ui(page.getByText(/暂不提供话题标签/)).toBeVisible();
      await ui(open(page)).toHaveCount(0);
    }
    expect(await sent(page)).toEqual([]);
    expect(errors).toEqual([]);
  } finally { await close(); }
}, 25000);

it('rejects a stale preview and reuses the request after a lost response', async () => {
  const {page, errors, close} = await openTab(browser, html);
  try {
    for (const mode of ['conflict','retry']) {
      await page.goto(ORIGIN + '/' + mode);
      await open(page).click();
      await button(page,/确认添加/).click();
      await ui(page.getByRole('status')).toContainText(mode==='conflict' ? '本次没有保存' : '先查回');
      await ui(button(page,'撤销添加标签')).toHaveCount(0);
      expect(await sent(page)).toHaveLength(1);
    }
    await button(page,'刷新画布').click();
    await button(page,'核对原请求').click();
    await ui(button(page,'撤销添加标签')).toBeVisible();
    const commands = await sent(page);
    expect(commands).toEqual([commands[0],commands[0]]);
    await page.getByLabel('简介',{exact:true}).fill('新的编辑');
    await button(page,'保存平台稿').click();
    await ui(button(page,/Instagram · v3/)).toBeVisible();
    await ui(button(page,'撤销添加标签')).toHaveCount(0);
    expect(errors).toEqual([]);
  } finally { await close(); }
}, 25000);

it.each([
  ['How to brew coffee at home', 'It is easier than you think', 'If you want to make better coffee, start with fresh beans.',
    ['#brew', '#coffee', '#beans']],
  ['为什么你的蛋糕总是塌？', '因为你没有注意这一点', '很多人都会遇到这个问题。', ['#蛋糕']],
  ['在家做巴斯克蛋糕的三个方法', '新手也能一次成功', '今天教你做巴斯克蛋糕。', ['#巴斯克', '#蛋糕', '#新手']],
] as const)('extracts topic words from complete sentences in %s', (title, description, body, tags) => {
  for (const platform of ['instagram','tiktok'] as const) {
    const ideas = hashtagIdeas(platform, {title, description, body});
    expect(ideas.map(item => item.tag).sort()).toEqual([...tags].sort());
  }
});

it('undo and history use the selected TikTok script and never the Instagram draft', async () => {
  const {page, errors, close} = await openTab(browser, html);
  try {
    await page.goto(ORIGIN + '/canvas');
    await button(page,/TikTok · v1/).click();
    await open(page).click();
    for (const item of await page.getByRole('checkbox').all()) await item.uncheck();
    await page.getByRole('checkbox',{name:/Bakery/}).check();
    await button(page,'确认添加 1 个标签').click();
    await ui(page.getByLabel('简介',{exact:true})).toHaveValue('生日蛋糕\n#Bakery');
    await button(page,'撤销添加标签').click();
    await ui(button(page,/TikTok · v3/)).toBeVisible();
    await ui(page.getByLabel('标题',{exact:true})).toHaveValue('Cakes');
    await ui(page.getByLabel('简介',{exact:true})).toHaveValue('生日蛋糕');
    await ui(page.getByLabel('脚本',{exact:true})).toHaveValue('Bakery Cookies');
    expect((await sent(page))[1]).toMatchObject({targetId:'tiktok', action:'undo', selectedId:'tiktok2', sourceId:'tiktok1'});
    await button(page,'平台与版本').click();
    await button(page,'TikTok 查看版本').click();
    const history = page.getByRole('article');
    await ui(history).toContainText('简介 · 生日蛋糕');
    await button(page,'上一版').click();
    await ui(history).toContainText('简介 · 生日蛋糕 #Bakery');
    await button(page,'上一版').click();
    await ui(history).not.toContainText('#Bakery');
    await ui(history).toContainText('Bakery Cookies');
    expect(errors).toEqual([]);
  } finally { await close(); }
}, 25000);


it('defaults to available topics without padding to three or exceeding five existing tags', async () => {
  const {page, errors, close} = await openTab(browser, html);
  try {
    for (const [mode, expected] of [
      ['english', ['#brew', '#coffee', '#beans']],
      ['question', ['#蛋糕']],
      ['basque', ['#巴斯克', '#蛋糕', '#新手']],
      ['dessert', ['#提拉米苏', '#舒芙蕾', '#星巴克']],
      ['family', ['#宝宝', '#辅食', '#妈妈']],
      ['five', []],
    ] as const) {
      await page.goto(ORIGIN + '/' + mode);
      await open(page).click();
      const dialog = page.getByRole('dialog');
      await ui(dialog.getByRole('checkbox').first()).toBeVisible();
      expect(await dialog.locator('input:checked + b').allTextContents()).toEqual(expected);
      if (mode === 'five') {
        await ui(dialog.getByText(/已有 5 个/)).toBeVisible();
        await ui(button(page,/确认添加/)).toBeDisabled();
      }
    }
    expect(errors).toEqual([]);
  } finally { await close(); }
}, 25000);

it.each([
  ['提拉米苏 教程', ['#提拉米苏', '#教程']],
  ['舒芙蕾 教程', ['#舒芙蕾', '#教程']],
  ['比星巴克便宜', ['#星巴克', '#便宜']],
  ['宝宝 辅食', ['#宝宝', '#辅食']],
  ['妈妈 早餐', ['#妈妈', '#早餐']],
  ['奶奶', ['#奶奶']],
] as const)('keeps short names and reduplicated words intact in %s', (title, expected) => {
  const text = {title, description:'', body:''};
  expect(hashtagIdeas('instagram', text).map(item => item.tag)).toEqual(expected);
});
