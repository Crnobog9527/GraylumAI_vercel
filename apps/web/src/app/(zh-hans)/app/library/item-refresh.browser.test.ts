/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
import { createRequire } from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { chromium, expect as ui, type Browser } from '@playwright/test';
import { afterAll, beforeAll, expect, it } from 'vitest';

let browser: Browser;
let code: string;
let css: string;
beforeAll(async () => {
  const require = createRequire(import.meta.url);
  const vite = createRequire(require.resolve('vitest/package.json')).resolve('vite');
  const { build } = await import(pathToFileURL(vite).href);
  const src = fileURLToPath(new URL('../../../../', import.meta.url));
  const entry = src + 'library-fixture.tsx';
  const stubs: Record<string,string> = {
    'next/link': 'import {createElement} from "react"; export default function Link({href,children}){return createElement("a",{href},children)}',
    'next/dynamic': `
      import { createElement, lazy, Suspense } from 'react';
      export default load => {
        const Loaded = lazy(async () => ({default: await load()}));
        return props => createElement(Suspense, {}, createElement(Loaded, props));
      }`,
    '@/components/opc/strategy-overview-dialog': 'export const StrategyOverviewDialog=()=>null',
    '@/components/library/my-documents': 'export const MyDocuments=()=>null',
    '@/components/voice/my-voice': 'export const MyVoice=()=>null',
    '@/components/research/library-evidence': 'export const LibraryEvidence=()=>null',
    '../publish-monitor/publish/publish-entry': 'export const PublishEntry=()=>null',
    '@/components/opc/workspace-frame': 'export const WorkspaceFrame=({children})=>children',
    '@/lib/session-user': 'export const readSessionUserIdSync=()=>window.actor||"user-a"',
    '@/hooks/use-scan-recognition': 'export const useScanRecognition=()=>({})',
    '@/trpc/client': `
      import { useState } from 'react';
      const read=data=>({data,isSuccess:true,refetch:async()=>{
        if(location.search.includes('slow') && !window.refreshStarted){
          window.refreshStarted=true;
          await new Promise(resolve=>setTimeout(resolve,2500));
          window.refreshFinished=true;
        }
        return {data};
      }});
      window.writes=[];
      import { useMutation } from '@tanstack/react-query';
      const write={useMutation:options=>useMutation({...options,mutationFn:async input=>{
        window.writes.push(input);
        if(location.search.includes('hold') && window.writes.length===1)await new Promise(resolve=>window.finishSave=resolve);
        if(input.patch && location.search.includes('lost') && window.writes.length===1) throw new Error('offline');
        const failure=new URLSearchParams(location.search).get('failure');
        if(failure==='FORBIDDEN')throw Object.assign(new Error('拒绝'),{data:{code:failure,httpStatus:403,path:'opc.editLibrary'}});
        if(failure)throw new Error(failure);
        const version=(input.expectedVersion??1)+1;
        return {revision:3,id:'v'+version,version,status:input.status}}})};
      const item={workItemId:'a',revision:1,title:'旧题',brief:'旧简报',day:'2025-02-01',sourceAvailable:true,
        contentType:'article',content:[{kind:'brief',id:'v',version:1,status:location.search.includes('draft')?'draft':'final',body:'正文',contentAvailable:true}]};
      const id='e09b7908-9c3d-4009-a393-cdccf4f31515';
      export const trpc={
        useUtils:()=>({}), useQueries:()=>[read({items:[]})],
        workspaceV3:{summary:{useQuery:()=>({...read({brands:[{id,platforms:[{platform:'x'},{platform:'tiktok'}]}]}),isFetchedAfterMount:true})}},
        growth:{summary:{useQuery:()=>read({businessId:id,slots:location.search.includes('oldStage')?[]:[{workItemId:'a',direction:'手作',platforms:['x','tiktok']}],
          publications:[{workItemId:'a',state:'published',platform:'tiktok',simulated:false}]})}},
        voice:{state:{useQuery:()=>read({})}},
        library:{directory:{useQuery:()=>read([{ordinal:0,title:'第 1 页'}])},
          segments:{useQuery:()=>read([{ordinal:0,title:'第 1 页',body:'陶泥揉制步骤'}])},list:{useQuery:()=>read({documents:[{id:'doc',filename:'陶艺手册.pdf',status:'ready'}]})},delete:write,setPurpose:write},
        opc:{library:{useQuery(){
        const [value,set]=useState(item);
        window.refresh=()=>set({...item,revision:2,title:'新题',brief:'新简报',day:'2025-02-02',contentType:'image_text',
          publication:{revision:2,status:'published',publishedDate:'2025-02-03',plannedDate:'2025-02-02',publishedVersion:1}});
        const [failed,fail]=useState(false);
        window.failRead=()=>fail(true); window.denyRead=()=>fail('deny');
        if(location.search.includes('pendingWorks'))return {isPending:true};
        if(location.search.includes('failedWorks'))return {isPending:false,error:{message:'network'}};
        const view=location.search.includes('returnTo');
        const data=read({businesses:[{businessId:id,accounts:[{projectId:'p',account:'陶艺',platform:'x',
          items:[view?{...value,sourceAvailable:false,lastActivityAt:'2026-12-29T17:30:00Z'}:value]}]},
          ...(view?[{businessId:'other',accounts:[{projectId:'q',account:'烘焙',platform:'x',items:[{...value,title:'别的品牌'}]}]}]:[])]});
        return failed?{...data,isSuccess:false,error:{message:'server unavailable',data:{httpStatus:failed==='deny'?403:503}}}:data;
      }},list:{useQuery:()=>read({drafts:[]})},editLibrary:write,publicationUiChange:write,saveContentManual:write},
      fusionReview:{versionMarks:{useQuery:()=>read({})}}};`,
  };
  const bundle = await build({configFile:false,logLevel:'silent',oxc:{jsx:{runtime:'automatic'}},
    define:{'process.env.NODE_ENV':'"test"','process.env':'{}'},resolve:{alias:{'@':src}},
    plugins:[{ name:'library-refresh',enforce:'pre',
      resolveId(id:string){
        if(id===entry)return id;
        for(const key of Object.keys(stubs)){
          if(id===key||(key.startsWith('@/')&&id.endsWith('/'+key.slice(2))))return '\0'+key;
        }
      },
      load(id:string){
        if(id===entry)return `import {createRoot} from 'react-dom/client';
          import Library from '@/app/(zh-hans)/app/library/page';
          import {QueryClient,QueryClientProvider} from '@tanstack/react-query';
          const root=createRoot(document.getElementById('root'));
          const client=new QueryClient();
          window.visit=on=>root.render(<QueryClientProvider client={client}>{on&&<Library/>}</QueryClientProvider>);
          window.logout=()=>client.clear();
          window.visit(true);`;
        if(id.startsWith('\0'))return stubs[id.slice(1)];
      },
    }],build:{write:false,lib:{entry,name:'LibraryTest',formats:['iife']}}});
  const output = Array.isArray(bundle) ? bundle[0].output : bundle.output;
  code = output.find((item:{type:string})=>item.type==='chunk').code;
  css = output.filter((asset:{type:string;fileName:string})=>asset.type==='asset' && asset.fileName.endsWith('.css'))
    .map((asset:{source:string})=>asset.source).join('\n');
  if(process.env.WORKSPACE_V3_SHOTS) await (await import('node:fs/promises')).writeFile(process.env.WORKSPACE_V3_SHOTS+'/library.html',
    '<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width"><style>'+css+
    '</style><div id="root"></div><script>'+code.replaceAll('</script','<\\/script')+'</script>');
  browser = await chromium.launch();
},60000);
afterAll(async()=>{await browser?.close();});

it('explains a save started offline and sends the frozen request only on manual recovery', async () => {
  const page = await browser.newPage();
  page.setDefaultTimeout(3500);
  try {
    await page.route('**/*', route => route.fulfill({ contentType:'text/html', body:'<div id="root"></div>' }));
    await page.goto('https://library.test/app/library');
    await page.addScriptTag({ content:code });
    const click = (name:string) => page.getByRole('button',{ name, exact:true }).click();
    await page.locator('#item-a button').first().click();
    await click('编辑稿件');
    await page.getByRole('button',{ name:/选题方向/ }).click();
    const field = page.getByLabel('方向名称',{ exact:true });
    await field.fill('离线修改');
    await page.context().setOffline(true);
    await page.waitForFunction(() => !navigator.onLine);
    await click('保存选题方向');
    await ui(page.getByRole('alert')).toContainText('还不确定有没有保存成功',{ timeout:1200 });
    await ui(field).toHaveValue('离线修改');
    const frozen = await page.evaluate(() => JSON.parse(localStorage.getItem('opc-library-edit:a')!));
    expect(frozen.patch.title).toBe('离线修改');
    await page.context().setOffline(false);
    await page.waitForFunction(() => navigator.onLine);
    expect(await page.evaluate('window.writes')).toEqual([]);
    await click('恢复原保存');
    await ui(page.getByText('选题方向已保存')).toBeVisible();
    expect(await page.evaluate('window.writes')).toEqual([frozen]);
    expect(await page.evaluate(() => localStorage.getItem('opc-library-edit:a'))).toBeNull();
  } finally { await page.close(); }
});

it.each(['draft','final'])('keeps the next %s while the library refresh is slow', async action => {
  const page = await browser.newPage();
  page.setDefaultTimeout(5000);
  try {
    await page.route('**/*', route => route.fulfill({ contentType:'text/html', body:'<div id="root"></div>' }));
    await page.goto('https://library.test/app/library?draft&slow&hold');
    await page.addScriptTag({ content:code });
    await page.locator('#item-a button').first().click();
    const button = (name:string) => page.getByRole('button',{ name, exact:true });
    await button('编辑稿件').click();
    const field = page.getByLabel('文章正文',{exact:true});
    await field.fill('正文A');
    await page.waitForFunction('window.finishSave !== undefined');
    if (action === 'draft') await field.fill('正文AB');
    await page.evaluate('window.finishSave()');
    await page.waitForFunction('window.refreshStarted');
    if (action === 'final') {
      await ui(button('确认定稿文章')).toBeEnabled();
      await button('确认定稿文章').click();
      expect(await page.evaluate('!!window.refreshFinished')).toBe(false);
    }
    await page.waitForFunction('window.refreshFinished');
    await ui.poll(() => page.evaluate('window.writes.length'),{timeout:2000}).toBe(2);
    expect(await page.evaluate('window.writes')).toMatchObject([
      {status:'draft',body:'正文A',expectedVersion:1},
      {status:action,body:action === 'draft' ? '正文AB' : '正文A',expectedVersion:2,sourceContentId:'v2'},
    ]);
    if (action === 'draft') {
      await ui(field).toHaveValue('正文AB');
      await ui(page.getByRole('status')).toContainText('已保存 v3');
    } else await ui(page.getByRole('dialog')).toHaveCount(0);
    expect(await page.evaluate(() => localStorage.getItem('opc-content-draft:a:brief'))).toBeNull();
  } finally { await page.close(); }
}, 15000);

it('does not repeat an already confirmed final while its refresh is slow', async () => {
  const page = await browser.newPage();
  page.setDefaultTimeout(5000);
  try {
    await page.route('**/*', route => route.fulfill({contentType:'text/html',body:'<div id="root"></div>'}));
    await page.goto('https://library.test/app/library?draft&slow');
    await page.addScriptTag({content:code});
    await page.locator('#item-a button').first().click();
    await page.getByRole('button',{name:'编辑稿件',exact:true}).click();
    const finalize=page.getByRole('button',{name:'确认定稿文章',exact:true});
    await finalize.click();
    await page.waitForFunction('window.refreshStarted');
    await finalize.click();
    await page.waitForFunction('window.refreshFinished');
    await ui(page.getByRole('dialog')).toHaveCount(0);
    expect(await page.evaluate('window.writes.length')).toBe(1);
  } finally { await page.close(); }
}, 10000);

it.each(['publication','editor','autosave'])('shows offline %s feedback and recovery without scrolling on a phone', async action => {
  const page = await browser.newPage({viewport:{width:390,height:844},hasTouch:true,isMobile:true});
  page.setDefaultTimeout(4000);
  try {
    const html = '<!doctype html><meta name="viewport" content="width=device-width,initial-scale=1"><div id="root"></div>';
    await page.route('**/*', route => route.fulfill({ contentType:'text/html', body:html }));
    await page.goto('https://library.test/app/library?draft');
    await page.addStyleTag({content:'*{box-sizing:border-box}body{margin:0;font:14px system-ui}'+css});
    await page.addScriptTag({content:code});
    const button = (name:string) => page.getByRole('button',{name,exact:true});
    await page.locator('#item-a button').first().tap();
    if (action === 'publication') await page.getByLabel('预计发布日期').fill('2026-02-01');
    else await button('编辑稿件').tap();
    await page.context().setOffline(true);
    await page.waitForFunction(() => !navigator.onLine);
    const field = page.getByLabel('文章正文',{exact:true});
    if (action === 'autosave') await field.fill('断网改字');
    else await button(action === 'publication' ? '保存发布信息' : '确认定稿文章').tap();
    const alert = page.getByRole('alert');
    const recover = button(action === 'publication' ? '恢复原保存' : action === 'editor' ? '恢复原定稿' : '恢复草稿同步');
    await ui(alert).toContainText('网络已断开');
    await ui(alert).toBeInViewport({ratio:1,timeout:1000});
    await ui(recover).toBeInViewport({ratio:1,timeout:1000});
    if (action === 'autosave') {
      await field.fill('断网改字后继续');
      await ui(alert).toContainText('网络已断开');
      await ui(page.getByText('正在自动同步草稿…')).toHaveCount(0);
      await page.context().setOffline(false);
      await page.waitForFunction(() => navigator.onLine);
      await recover.tap();
      await ui.poll(() => page.evaluate('window.writes.length')).toBe(2);
      expect(await page.evaluate('window.writes')).toMatchObject([
        {status:'draft',body:'断网改字',expectedVersion:1},
        {status:'draft',body:'断网改字后继续',expectedVersion:2},
      ]);
    } else expect(await page.evaluate('window.writes')).toEqual([]);
  } finally { await page.close(); }
}, 15000);

it.each(['final', 'publication', 'editor', 'autosave'])(
  'keeps an offline %s for explicit recovery only, including after reconnect', async action => {
    const page = await browser.newPage();
    page.setDefaultTimeout(3500);
    try {
      await page.route('**/*', route => route.fulfill({ contentType:'text/html', body:'<div id="root"></div>' }));
      await page.goto('https://library.test/app/library?draft');
      await page.addScriptTag({ content:code });
      const button = (name:string) => page.getByRole('button',{ name, exact:true });
      await page.locator('#item-a button').first().click();
      const publication = action === 'publication', editor = action === 'editor' || action === 'autosave';
      const key = publication ? 'opc-publication:a' : editor ? 'opc-content-save:a:brief' : 'opc-library-final:a';
      const stored = () => page.evaluate(k => (k.startsWith('opc-publication') ? sessionStorage : localStorage).getItem(k), key);
      if (publication) await page.getByLabel('预计发布日期').fill('2026-02-01');
      if (editor) await button('编辑稿件').click();
      await page.context().setOffline(true);
      await page.waitForFunction(() => !navigator.onLine);
      if (editor) await page.getByLabel('稿件标题',{exact:true}).fill('编辑后的稿件');
      if (action !== 'autosave') await button(publication ? '保存发布信息' : editor ? '确认定稿文章' : '确认定稿当前稿件').click();
      await ui(page.getByRole('alert')).toContainText('网络已断开', { timeout:action === 'autosave' ? 3500 : 1200 });
      const frozen = JSON.parse((await stored())!);
      expect(frozen.requestId).toBeTruthy();
      if (editor) expect(frozen.title).toBe('编辑后的稿件');
      if (publication) expect(frozen.plannedDate).toBe('2026-02-01');
      else expect(frozen.status).toBe(action === 'autosave' ? 'draft' : 'final');
      await page.context().setOffline(false);
      await page.waitForFunction(() => navigator.onLine);
      expect(await page.evaluate('window.writes')).toEqual([]);
      await page.evaluate('window.visit(false)');
      await ui(page.locator('#item-a')).toHaveCount(0);
      await page.evaluate('window.visit(true)');
      await page.locator('#item-a button').first().click();
      if (editor) await button('编辑稿件').click();
      if (publication) await ui(page.getByLabel('预计发布日期')).toHaveValue(frozen.plannedDate);
      if (editor) await ui(page.getByLabel('稿件标题',{exact:true})).toHaveValue(frozen.title);
      const recover = button(publication ? '恢复原保存' : action === 'autosave' ? '恢复草稿同步' : '恢复原定稿');
      await recover.evaluate((el:HTMLButtonElement) => { el.click(); el.click(); });
      await ui.poll(stored).toBeNull();
      await ui(recover).toHaveCount(0);
      await page.evaluate(k => navigator.locks.request(k, () => {}),key);
      expect(await page.evaluate('window.writes')).toEqual([expect.objectContaining({
        requestId:frozen.requestId, status:frozen.status, ...(editor ? {title:frozen.title,body:frozen.body} : {}),
      })]);
    } finally { await page.close(); }
  }, 15000);

it.each(['final', 'publication'])('a %s cannot consume a lost topic save or replace the next title', async action => {
  const page = await browser.newPage();
  page.setDefaultTimeout(3500);
  try {
    await page.route('**/*', route => route.fulfill({ contentType:'text/html', body:'<div id="root"></div>' }));
    await page.goto('https://library.test/app/library?draft&lost');
    await page.addScriptTag({ content:code });
    const button = (name:string) => page.getByRole('button',{ name, exact:true });
    const open = () => page.locator('#item-a button').first().click();
    const topic = () => page.getByRole('button',{ name:/选题方向/ }).click();
    const field = page.getByLabel('方向名称',{exact:true});
    await open();
    await button('编辑稿件').click();
    await topic();
    await field.fill('第一次标题');
    await button('保存选题方向').click();
    await ui(page.getByRole('alert')).toContainText('还不确定');
    await button('← 返回稿件').click();
    await button('← 返回详情').click();
    await ui(button('恢复原定稿')).toHaveCount(0);
    await ui(button('恢复原保存')).toHaveCount(0);
    if (action === 'final') {
      await button('确认定稿当前稿件').click();
      await ui(page.getByRole('dialog')).toHaveCount(0);
      await open();
    } else {
      await button('保存发布信息').click();
      await ui.poll(() => page.evaluate('window.writes.length')).toBe(2);
    }
    await button('编辑稿件').click();
    await topic();
    await ui(field).toBeDisabled();
    await ui(field).toHaveValue('第一次标题');
    await button('恢复原保存').evaluate((el:HTMLButtonElement) => { el.click(); el.click(); });
    await ui(page.getByText('选题方向已保存')).toBeVisible();
    await topic();
    await field.fill('第二次标题');
    await button('保存选题方向').click();
    await ui(page.getByText('选题方向已保存')).toBeVisible();
    const writes = await page.evaluate('window.writes') as {requestId:string;patch?:{title:string}}[];
    expect(writes.map(w => w.patch?.title)).toEqual(['第一次标题',undefined,'第一次标题','第二次标题']);
    expect(writes[2]).toEqual(writes[0]);
    expect(writes[3]!.requestId).not.toBe(writes[0]!.requestId);
  } finally { await page.close(); }
}, 15000);

it('does not create another final from details while the unchanged editor final is unconfirmed', async () => {
  const page = await browser.newPage();
  page.setDefaultTimeout(3500);
  try {
    await page.route('**/*', route => route.fulfill({ contentType:'text/html', body:'<div id="root"></div>' }));
    await page.goto('https://library.test/app/library?draft');
    await page.addScriptTag({ content:code });
    const click = (name:string) => page.getByRole('button',{ name, exact:true }).click();
    await page.locator('#item-a button').first().click();
    await click('编辑稿件');
    await page.context().setOffline(true);
    await page.waitForFunction(() => !navigator.onLine);
    await click('确认定稿文章');
    await ui(page.getByRole('alert')).toContainText('网络已断开');
    const frozen = await page.evaluate(() => JSON.parse(localStorage.getItem('opc-content-save:a:brief')!));
    await click('← 返回详情');
    await page.context().setOffline(false);
    await page.waitForFunction(() => navigator.onLine);
    await click('确认定稿当前稿件');
    await ui(page.getByRole('alert')).toContainText('稿件编辑');
    expect(await page.evaluate('window.writes')).toEqual([]);
    await click('编辑稿件');
    await click('恢复原定稿');
    await ui(page.getByRole('dialog')).toHaveCount(0);
    expect(await page.evaluate('window.writes')).toEqual([expect.objectContaining({requestId:frozen.requestId,status:'final'})]);
  } finally { await page.close(); }
}, 15000);

it.each(['final','publication','editor'])('a refused %s clears only its own recovery', async action => {
  const page = await browser.newPage();
  page.setDefaultTimeout(3500);
  try {
    await page.route('**/*', route => route.fulfill({ contentType:'text/html', body:'<div id="root"></div>' }));
    await page.goto('https://library.test/app/library?draft&failure=OPC_CONTENT_BINDING');
    await page.addScriptTag({ content:code });
    const button = (name:string) => page.getByRole('button',{ name, exact:true });
    await page.locator('#item-a button').first().click();
    if (action === 'editor') await button('编辑稿件').click();
    const submit = button(action === 'editor' ? '确认定稿文章' : action === 'final' ? '确认定稿当前稿件' : '保存发布信息');
    await submit.click();
    await ui(page.getByRole('alert')).toContainText(action === 'publication' ? '没有保存成功' : '没有定稿成功');
    await ui(submit).toBeEnabled();
    await ui(page.getByRole('button',{name:/恢复原|恢复草稿/})).toHaveCount(0);
    expect(await page.evaluate('window.writes.length')).toBe(1);
  } finally { await page.close(); }
});

it.each(['OPC_CONTENT_BINDING','OPC_BUSINESS_ARCHIVED','FORBIDDEN','offline'])(
  'keeps the typed title and only freezes an uncertain save (%s)',async failure=>{
    const page=await browser.newPage();
    page.setDefaultTimeout(3500);
    try {
      await page.route('**/*',route=>route.fulfill({contentType:'text/html',body:'<div id="root"></div>'}));
      await page.goto('https://library.test/app/library?failure='+failure);
      await page.addScriptTag({content:code});
      const button=(name:string)=>page.getByRole('button',{name,exact:true});
      await page.locator('#item-a button').first().click();
      await button('编辑稿件').click();
      await page.getByRole('button',{name:/选题方向/}).click();
      const field=page.getByLabel('方向名称',{exact:true});
      await field.fill('修改后的标题');
      await button('保存选题方向').click();
      const uncertain=failure==='offline';
      const alert=page.getByRole('alert');
      await ui(alert).toContainText(uncertain?'还不确定有没有保存成功':'这次没有保存成功',{timeout:1200});
      await ui(alert).not.toContainText('上一版内容');
      await ui(field).toHaveValue('修改后的标题');
      const key='opc-library-edit:a';
      expect(await page.evaluate(k=>!!localStorage.getItem(k),key)).toBe(uncertain);
      await ui(button(uncertain?'恢复原保存':'保存选题方向')).toBeEnabled();
      if(!uncertain){
        await ui(button('恢复原保存')).toHaveCount(0);
        await field.fill('继续改');
      }
      expect(await page.evaluate('window.writes.length')).toBe(1);
    }finally{await page.close();}
  });

it.each([['publication',false],['topic',false],['publication',true],['topic',true]] as const)(
  'keeps %s fields bound to their own revision on refresh (edited: %s)',async (form,dirty)=>{
  const page=await browser.newPage();
  page.setDefaultTimeout(3500);
  try {
    await page.route('**/*',route=>route.fulfill({contentType:'text/html',body:'<div id="root"></div>'}));
    const button=(name:string)=>page.getByRole('button',{name,exact:true});
      await page.goto('https://library.test/app/library');
      await page.addScriptTag({content:code});
      await page.locator('#item-a button').first().click();
      const topic=form==='topic';
      if(topic){
        await button('编辑稿件').click();
        await page.getByRole('button',{name:/选题方向/}).click();
      }
      const field=page.getByLabel(topic?'方向名称':'预计发布日期',{exact:true});
      const mine=topic?'我正在改':'2025-02-09';
      if(dirty)await field.fill(mine);
      await page.evaluate('window.refresh()');
      await ui(page.locator('#item-a button').first()).toContainText('新题');
      await ui(field).toHaveValue(dirty?mine:topic?'新题':'2025-02-02',{timeout:1200});
      if(!dirty){
        if(topic){
          await ui(page.getByLabel('选题简报')).toHaveValue('新简报');
          await ui(page.getByLabel('时间节点')).toHaveValue('2025-02-02');
          await ui(page.getByLabel('内容类型')).toHaveValue('image_text');
        }else{
          await ui(page.getByLabel('发布状态')).toHaveValue('published');
          await ui(page.getByLabel('实际发布日期')).toHaveValue('2025-02-03');
        }
      }
      const save=button(topic?'保存选题方向':'保存发布信息');
      if(await save.isEnabled())await save.click();
      if(dirty){
        await ui(page.getByRole('alert')).toContainText('版本',{timeout:1000});
        expect(await page.evaluate('window.writes')).toEqual([]);
        await ui(field).toHaveValue(mine);
        await button('载入最新版本').click();
        await ui(field).toHaveValue(topic?'新题':'2025-02-02');
      }else{
        await ui.poll(()=>page.evaluate('window.writes')).toEqual([expect.objectContaining(topic?
          {expectedRevision:2,patch:expect.objectContaining({title:'新题'})}:
          {expectedRevision:2,status:'published',publishedDate:'2025-02-03'})]);
      }
  }finally{await page.close();}
},30000);

it.each([390,1440])('filters the same library in both views without changing the return link at %i',async width=>{
  const page=await browser.newPage({viewport:{width,height:900},timezoneId:'Asia/Shanghai'});
  const errors:string[]=[];
  page.on('pageerror',error=>errors.push(error.message));
  page.setDefaultTimeout(3000);
  try {
    await page.route('**/*',route=>route.fulfill({contentType:'text/html',body:'<!doctype html><div id="root"></div>'}));
    const target='/app/workspace?business=e09b7908-9c3d-4009-a393-cdccf4f31515&tab=review&platform=tiktok';
    await page.goto('https://library.test/app/library?'+new URLSearchParams({returnTo:target}));
    await page.addStyleTag({content:css});
    await page.addScriptTag({content:code});
    const dir=page.getByRole('region',{name:'全部资料'});
    await ui(dir).toContainText('陶艺手册.pdf');
    if(process.env.WORKSPACE_V3_SHOTS) await page.screenshot({path:process.env.WORKSPACE_V3_SHOTS+'/library-'+width+'.png'});
    await ui(dir).not.toContainText('别的品牌');
    await ui(dir.getByRole('button',{name:/旧题/})).toContainText('2026-12-30');
    await dir.getByRole('button',{name:/陶艺手册/}).click();
    await ui(page.getByRole('dialog')).toContainText('陶泥揉制步骤');
    await page.keyboard.press('Escape');
    await dir.getByRole('button',{name:/^TikTok/}).click();
    await ui(dir.getByRole('button',{name:/旧题/})).toContainText('已发布');
    await dir.getByLabel('搜索资料').fill('正文');
    await ui(dir).not.toContainText('陶艺手册.pdf');
    await dir.getByLabel('内容方向').selectOption('手作');
    await dir.getByLabel('作品形式').selectOption('文章');
    await dir.getByLabel('分组').selectOption('direction');
    await dir.getByLabel('排序').selectOption('name');
    await dir.getByLabel('网格视图').click();
    await dir.getByRole('button',{name:/旧题/}).click();
    await ui(page.getByRole('dialog')).toContainText('正文');
    await page.evaluate('window.failRead()');
    await ui(page.getByText(/现有资料不会因此消失/)).toBeVisible();
    await ui(page.getByRole('dialog')).toContainText('正文');
    await page.getByText('关闭',{exact:true}).click();
    await dir.getByRole('button',{name:/封面和视频/}).click();
    await ui(dir).toContainText('暂无可展示');
    await dir.getByText('清除筛选').click();
    await ui(dir).toContainText('陶艺手册.pdf');
    await ui(page.getByRole('link')).toHaveAttribute('href',target);
    expect(await dir.evaluate(el=>el.scrollWidth<=el.clientWidth)).toBe(true);
    expect(await page.evaluate('window.writes')).toEqual([]);
    expect(errors).toEqual([]);
  }finally{await page.close();}
},20000);

it.each(['oldStage','pendingWorks','failedWorks'])('keeps accurate platform results and counts for %s', async scenario=>{
  const page=await browser.newPage();
  try {
    await page.route('**/*',route=>route.fulfill({contentType:'text/html',body:'<!doctype html><div id="root"></div>'}));
    const target='/app/workspace?business=e09b7908-9c3d-4009-a393-cdccf4f31515&tab=review&platform=tiktok';
    await page.goto('https://library.test/app/library?'+new URLSearchParams({returnTo:target,scenario}));
    await page.addScriptTag({content:code});
    const dir=page.getByRole('region',{name:'全部资料'});
    await ui(dir).toContainText('陶艺手册.pdf');
    if(scenario==='oldStage'){
      await dir.getByRole('button',{name:/^TikTok/}).click();
      await ui(dir.getByRole('button',{name:/旧题/})).toContainText('已发布');
      await dir.getByRole('button',{name:/^X\s/}).click();
      await ui(dir.getByRole('button',{name:/旧题/})).toContainText('已定稿');
    }else{
      for(const title of ['全部平台','作品与稿件','定位报告']) {
        await ui(dir.getByRole('button',{name:new RegExp('^'+title)})).toContainText('—');
      }
      await dir.getByRole('button',{name:/^作品与稿件/}).click();
      await ui(dir).not.toContainText('没有匹配项');
      await ui(dir.getByLabel('资料管理')).toBeVisible();
    }
  }finally{await page.close();}
},20000);

it('remembers filters within a workspace visit only and drops deleted and refused items', async()=>{
  const page=await browser.newPage();
  try {
    await page.route('**/*',route=>route.fulfill({contentType:'text/html',body:'<!doctype html><div id="root"></div>'}));
    const target='/app/workspace?business=e09b7908-9c3d-4009-a393-cdccf4f31515&tab=review&platform=tiktok';
    await page.goto('https://library.test/app/library?'+new URLSearchParams({returnTo:target}));
    await page.addScriptTag({content:code});
    const dir=page.getByRole('region',{name:'全部资料'});
    const field=dir.getByLabel('搜索资料');
    const platform=dir.getByRole('button',{name:/^TikTok/});
    await page.clock.install();
    await platform.click();
    await field.fill('旧题');
    const leave=async()=>{await page.evaluate('window.visit(false)');await ui(dir).toHaveCount(0);};
    await leave();
    await page.clock.fastForward('06:00');
    await page.evaluate('window.visit(true)');
    await ui(field).toHaveValue('旧题',{timeout:1200});
    await ui(platform).toHaveAttribute('aria-pressed','true');
    await ui(dir).toContainText('旧题');
    await page.evaluate('window.refresh()');
    await ui(dir.getByRole('button',{name:/旧题/})).toHaveCount(0);
    await leave();
    await page.evaluate('window.actor="user-b";window.visit(true)');
    await ui(field).toHaveValue('');
    await ui(dir).toContainText('旧题');
    await page.evaluate('window.denyRead()');
    await ui(dir).not.toContainText('旧题');
    await leave();
    await page.evaluate('window.actor="user-a";window.logout();window.visit(true)');
    await ui(field).toHaveValue('');
    await ui(platform).toHaveAttribute('aria-pressed','false');
  }finally{await page.close();}
},15000);
