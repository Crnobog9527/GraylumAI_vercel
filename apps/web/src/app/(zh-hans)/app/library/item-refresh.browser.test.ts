/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
import { createRequire } from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { chromium, expect as ui, type Browser } from '@playwright/test';
import { afterAll, beforeAll, expect, it } from 'vitest';

let browser: Browser;
let code: string;
beforeAll(async () => {
  const require = createRequire(import.meta.url);
  const vite = createRequire(require.resolve('vitest/package.json')).resolve('vite');
  const { build } = await import(pathToFileURL(vite).href);
  const src = fileURLToPath(new URL('../../../../', import.meta.url));
  const entry = src + 'library-fixture.tsx';
  const stubs: Record<string,string> = {
    'next/link': 'export default function Link(){return null}',
    'next/dynamic': 'export default () => () => null',
    '@/components/opc/workspace-frame': 'export const WorkspaceFrame=({children})=>children',
    '@/hooks/use-scan-recognition': 'export const useScanRecognition=()=>({})',
    '@/trpc/client': `
      import { useState } from 'react';
      const read=data=>({data,isSuccess:true,refetch:async()=>({data})});
      window.writes=[];
      const write={useMutation:()=>({mutateAsync:async input=>{window.writes.push(input);return {revision:3}}})};
      const item={workItemId:'a',revision:1,title:'旧题',brief:'旧简报',day:'2025-02-01',sourceAvailable:true,
        contentType:'article',content:[{kind:'brief',id:'v',version:1,status:'final',body:'正文',contentAvailable:true}]};
      export const trpc={opc:{library:{useQuery(){
        const [value,set]=useState(item);
        window.refresh=()=>set({...item,revision:2,title:'新题',brief:'新简报',day:'2025-02-02',contentType:'image_text',
          publication:{revision:2,status:'published',publishedDate:'2025-02-03',plannedDate:'2025-02-02',publishedVersion:1}});
        return read({businesses:[{businessId:'b',accounts:[{projectId:'p',account:'陶艺',platform:'x',items:[value]}]}]});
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
          createRoot(document.getElementById('root')).render(<Library/>);`;
        if(id.startsWith('\0'))return stubs[id.slice(1)];
      },
    }],build:{write:false,lib:{entry,name:'LibraryTest',formats:['iife']}}});
  const output = Array.isArray(bundle) ? bundle[0].output : bundle.output;
  code = output.find((item:{type:string})=>item.type==='chunk').code;
  browser = await chromium.launch();
},60000);
afterAll(async()=>{await browser?.close();});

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
