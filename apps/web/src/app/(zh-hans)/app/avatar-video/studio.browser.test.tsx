/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
import { existsSync } from 'node:fs';
import { createRequire } from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { chromium, type Browser } from '@playwright/test';
import { afterAll, beforeAll, expect, it } from 'vitest';

let browser: Browser;
let html: string;
beforeAll(async () => {
  const require = createRequire(import.meta.url);
  const { build } = await import(pathToFileURL(createRequire(require.resolve('vitest/package.json')).resolve('vite')).href);
  const entry = fileURLToPath(new URL('./__studio_fixture__.tsx', import.meta.url));
  const src = fileURLToPath(new URL('../../../../', import.meta.url));
  const bundle = await build({
    configFile: false, logLevel: 'silent', define: { 'process.env': JSON.stringify({ NODE_ENV: 'development' }) },
    oxc: { jsx: { runtime: 'automatic' } },
    resolve: { alias: { '@': src } },
    plugins: [{ name: 'studio-fixture', enforce: 'pre',
      resolveId(id: string) {
        if (id === entry) return id;
        if (id === 'next/link' || id.endsWith('/trpc/client') || id.endsWith('/ReportPaywallDialog')) return '\0' + id;
      },
      load(id: string) {
        if (id.endsWith('/ReportPaywallDialog')) return 'export function ReportPaywallDialog(){return null}';
        if (id.endsWith('/trpc/client')) return `
          import {useState} from 'react';
          const topics = ['甲','乙'].map((account, i) => ({business:'品牌',platform:'视频号',account,topic:'同名选题',title:'标题'+account,
            versionId:'v'+i,workItemId:'t'+i,version:i+1,script:account+'的定稿'}));
          export const trpc={avatarVideo:{topics:{useQuery:()=>{
            const [rows, update]=useState(window.empty ? [] : topics);
            return {data:{member:true,topics:rows},refetch:()=>update([{...topics[0],version:3,versionId:'new',script:'甲的新定稿'}])};
          }},simulate:{useMutation:()=>{
            const [data,set]=useState(null);
            const [error,fail]=useState(null);
            return {reset:()=>{set(null);fail(null)},data,error,isError:!!error,mutate:input=>{
              window.submitted=input;
              if(window.stale && input.versionId!=='new') fail({data:{code:'CONFLICT'}});
              else set({seconds:1});
            }};
          }}}};`;
        if (id === '\0next/link') return "import {createElement} from 'react'; export default function Link({href,children}){return createElement('a',{href},children)}";
        if (id === entry) return `import {createRoot} from 'react-dom/client';import {Studio} from './studio';createRoot(document.getElementById('root')).render(<Studio/>);`;
      } }],
    build: { write: false, minify: false, cssCodeSplit: false, lib: { entry, name: 'AvatarTest', formats: ['iife'] } },
  });
  const output = Array.isArray(bundle) ? bundle[0].output : bundle.output;
  const code = output.find((v: { type: string }) => v.type === 'chunk').code;
  const css = output.filter((v: { type: string }) => v.type === 'asset').map((v: { source: string }) => v.source).join('\n');
  html = `<!doctype html><style>*{box-sizing:border-box}body{margin:0}${css}</style><div id="root"></div><script>window.process={env:{NODE_ENV:'development'}};</script><script>${code}</script>`;
  const chrome = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
  browser = await chromium.launch({ executablePath: existsSync(chrome) ? chrome : undefined, headless: true });
}, 30000);
afterAll(async () => { await browser?.close(); }, 30000);
it.each([360, 1280])('imports a final by account, replaces it and submits only its ids at %ipx', async width => {
  const tab = await browser.newPage({ viewport: { width, height: 780 } });
  try {
    await tab.setContent(html);
    await tab.getByRole('button', { name: /甲/ }).click();
    await tab.getByText('甲的定稿').waitFor();
    await tab.getByRole('button', { name: /乙/ }).click();
    await tab.getByText('乙的定稿').waitFor();
    expect(await tab.getByText('甲的定稿').count()).toBe(0);
    await tab.getByLabel('生成模式').selectOption('standard');
    await tab.getByText(/预计 30 积分/).waitFor();
    await tab.getByRole('button', { name: '模拟生成口播视频' }).click();
    await tab.getByText(/模拟完成/).waitFor();
    expect(await tab.evaluate('window.submitted')).toEqual({ workItemId: 't1', versionId: 'v1', ratio: '9:16', kind: 'digital_twin', quality: 'standard' });
    expect(await tab.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBeLessThanOrEqual(0);
  } finally { await tab.close(); }
}, 15000);

it.each(['empty', 'stale'])('requires choosing a fresh final after %s', async scenario => {
  const tab = await browser.newPage();
  try {
    await tab.setContent(html.replace('window.process=', 'window.' + scenario + '=true;window.process='));
    const generate = tab.getByRole('button', { name: '模拟生成口播视频' });
    if (scenario === 'empty') {
      await tab.getByText('还没有已定稿的口播稿').waitFor();
    } else {
      await tab.getByRole('button', { name: /甲/ }).click();
      await generate.click();
      await tab.getByRole('alert').filter({ hasText: '定稿已变更' }).waitFor();
      expect(await tab.getByText(/模拟完成/).count()).toBe(0);
    }
    expect(await generate.count()).toBe(0);
    await tab.getByRole('button', { name: /刷新选题|重新读取/ }).click();
    await tab.getByRole('button', { name: /第 3 版/ }).click();
    await tab.getByText('甲的新定稿').waitFor();
    await generate.click();
    await tab.getByText(/模拟完成/).waitFor();
    expect(await tab.evaluate('window.submitted')).toMatchObject({ workItemId: 't0', versionId: 'new' });
  } finally { await tab.close(); }
}, 15000);
