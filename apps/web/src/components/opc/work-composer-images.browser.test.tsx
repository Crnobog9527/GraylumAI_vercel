/*
 * Copyright (c) 2026 Grayscale Luminary LLC.
 * All rights reserved.
 * This code is proprietary and confidential.
 */
import { existsSync } from 'node:fs';
import { createRequire } from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { chromium, expect as ui, type Browser, type Page } from '@playwright/test';
import { afterAll, beforeAll, expect, it } from 'vitest';

/**
 * Owner 2026-12-14: "对话编辑框…拖动上传，和粘贴图片进编辑框…图片最多一次支持 10 张。允许多张拖动和上传按钮多选批量上传。"
 * The real WorkComposer with the real image hooks (useChatImages, useImageDrop) in a page shaped like a conversation: several images
 * picked at once with the "+" picker, dropped at once on the conversation, or pasted into the box join the message, at most ten; the
 * rest are refused with a sentence, and every image sent is a JPEG small enough that ten fit in one request.
 */
let browser: Browser;
let code: string;
let css: string;
const entry = fileURLToPath(new URL('./__composer_images_fixture__.js', import.meta.url));
const TRPC = '\0fake-trpc';
const LINK = '\0fake-link';
const ORIGIN = 'https://composer-images.test/';

beforeAll(async () => {
  const require = createRequire(import.meta.url);
  const { build } = await import(pathToFileURL(createRequire(require.resolve('vitest/package.json')).resolve('vite')).href);
  const composer = fileURLToPath(new URL('./work-composer.tsx', import.meta.url));
  const images = fileURLToPath(new URL('./composer-image.tsx', import.meta.url));
  const handoff = fileURLToPath(new URL('../../lib/chat-image-handoff.ts', import.meta.url));
  const bundle = await build({
    configFile: false, logLevel: 'silent', define: { 'process.env.NODE_ENV': JSON.stringify('development'),
      'process.env.NEXT_PUBLIC_COMPOSER_REFERENCES': JSON.stringify('') },
    oxc: { jsx: { runtime: 'automatic' } },
    resolve: { alias: { '@': fileURLToPath(new URL('../../', import.meta.url)) } },
    plugins: [{ name: 'composer-images-fixture', enforce: 'pre', resolveId(id: string) {
      if (id === entry) return id;
      if (id === '@/trpc/client' || id.endsWith('/trpc/client')) return TRPC;
      if (id === 'next/link') return LINK;
    }, load(id: string) {
      if (id === TRPC) return `const none={useQuery:()=>({isLoading:false,error:null,data:undefined,refetch(){}}),
          useMutation:()=>({mutateAsync:async()=>({}),isPending:false})};
        const library=new Proxy({},{get:()=>none});
        export const trpc={useUtils:()=>({library:{invalidate:async()=>{},search:{fetch:async()=>({documents:[]})}}}),library,
          runtime:{choices:none,start:none}};`;
      if (id === LINK) return `import React from 'react'; export default function Link(p){return React.createElement('a',p)}`;
      if (id === entry) return `import React from 'react'; import {createRoot} from 'react-dom/client';
        import {WorkComposer} from ${JSON.stringify(composer)};
        import {ImageDropHint,useChatImages,useImageDrop} from ${JSON.stringify(images)};
        import * as handoff from ${JSON.stringify(handoff)};
        window.handoff=handoff;
        let uuid=0; if(!crypto.randomUUID)crypto.randomUUID=()=>'00000000-0000-4000-8000-'+String(++uuid).padStart(12,'0');
        window.sent=[];
        function Host(){
          const [value,setValue]=React.useState('看看这些图');
          const images=useChatImages(), drop=useImageDrop(images);
          window.imageState={count:images.images.length,busy:images.busy,error:images.error};
          return React.createElement('main',{'aria-label':'对话',style:{position:'relative',height:'100dvh',display:'flex',flexDirection:'column',
              justifyContent:'flex-end'},...drop.props},
            React.createElement(ImageDropHint,{show:drop.dragging}),
            React.createElement(WorkComposer,{value,onChange:setValue,label:'消息',placeholder:'写点什么',references:false,images,
              onSend:()=>{window.sent.push(images.images.map(image=>image.url));images.set([]);}}));
        }
        createRoot(document.getElementById('root')).render(React.createElement(Host));`;
    } }],
    build: { write: false, minify: false, lib: { entry, name: 'ComposerImagesTest', formats: ['iife'] } },
  });
  const output = Array.isArray(bundle) ? bundle[0].output : bundle.output;
  code = output.find((item: { type: string }) => item.type === 'chunk').code;
  css = output.filter((item: { fileName: string }) => item.fileName.endsWith('.css'))
    .map((item: { source: string }) => item.source).join('\n');
  const chrome = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
  browser = await chromium.launch({ executablePath: existsSync(chrome) ? chrome : undefined, headless: true });
}, 60000);
afterAll(async () => { await browser?.close(); }, 30000);

async function open(run: (page: Page) => Promise<void>) {
  const page = await browser.newPage();
  try {
    const errors: string[] = [];
    page.on('pageerror', error => errors.push(error.message));
    // A real origin (not about:blank), so that the page has IndexedDB as the app does.
    await page.route('**/*', route => route.request().url() === ORIGIN
      ? route.fulfill({ contentType: 'text/html', body: '<!doctype html><div id="root"></div>' }) : route.abort());
    await page.goto(ORIGIN);
    await page.addStyleTag({ content: css });
    await page.addScriptTag({ content: code });
    await ui(box(page)).toBeVisible();
    // PNG files made in the page: a large noisy photo-like picture each, so that compression has real work to do.
    await page.evaluate(() => {
      (window as unknown as { pngs: (count: number) => Promise<DataTransfer> }).pngs = async (count: number) => {
        const transfer = new DataTransfer();
        for (let index = 0; index < count; index++) {
          const canvas = document.createElement('canvas'); canvas.width = 2400; canvas.height = 1600;
          const context = canvas.getContext('2d')!, pixels = context.createImageData(2400, 1600);
          for (let i = 0; i < pixels.data.length; i++) pixels.data[i] = (i % 4 === 3) ? 255 : (Math.random() * 255) | 0;
          context.putImageData(pixels, 0, 0);
          const blob = await new Promise<Blob>(done => canvas.toBlob(b => done(b!), 'image/png'));
          transfer.items.add(new File([blob], `图${index + 1}.png`, { type: 'image/png' }));
        }
        return transfer;
      };
    });
    await run(page);
    expect(errors).toEqual([]);
  } finally {
    await page.close();
  }
}
const box = (page: Page) => page.getByRole('textbox', { name: '消息' });
const thumbnails = (page: Page) => page.getByRole('img', { name: /^已附图片 \d+$/ });
const settled = (page: Page) => page.waitForFunction(() => {
  const state = (window as unknown as { imageState: { busy: boolean } }).imageState; return !state.busy;
}, undefined, { timeout: 60000 });
const sendAndRead = async (page: Page) => {
  await page.getByRole('button', { name: '发送' }).click();
  return page.evaluate(() => (window as unknown as { sent: string[][] }).sent.at(-1)!);
};

it('takes up to ten images picked at once with the "+" picker, refuses the rest, and sends small JPEGs', () => open(async page => {
  await page.getByRole('button', { name: '添加资料' }).click();
  await ui(page.getByRole('dialog', { name: '添加资料' })).toContainText('最多 10 张');
  const input = page.locator('input[aria-label="选择附件"]');
  expect(await input.getAttribute('multiple')).not.toBeNull();
  expect(await input.getAttribute('accept')).toContain('image/*');
  await input.evaluate(async node => {
    const field = node as HTMLInputElement;
    field.files = (await (window as unknown as { pngs: (n: number) => Promise<DataTransfer> }).pngs(12)).files;
    field.dispatchEvent(new Event('change', { bubbles: true }));
  });
  await settled(page);
  await ui(thumbnails(page)).toHaveCount(10, { timeout: 60000 });
  await ui(page.getByRole('alert')).toHaveText('一条消息最多附 10 张图片，多出的没有加入。');
  const sent = await sendAndRead(page);
  expect(sent).toHaveLength(10);
  for (const url of sent) {
    expect(url.startsWith('data:image/jpeg;base64,')).toBe(true);
    expect(new TextEncoder().encode(url).length).toBeLessThanOrEqual(340_000);
  }
  expect(sent.reduce((sum, url) => sum + url.length, 0) + 600_000, 'ten images and the longest text fit in 4.5 MB').toBeLessThan(4_500_000);
}), 120000);

it('takes several images dropped at once on the conversation, with a hint while they are held over it', () => open(async page => {
  const transfer = await page.evaluateHandle(() => (window as unknown as { pngs: (n: number) => Promise<DataTransfer> }).pngs(3));
  const area = page.getByRole('main', { name: '对话' });
  await area.dispatchEvent('dragenter', { dataTransfer: transfer });
  await ui(page.getByText('松开即可添加图片（一条消息最多 10 张）')).toBeVisible();
  await area.dispatchEvent('drop', { dataTransfer: transfer });
  await ui(page.getByText('松开即可添加图片（一条消息最多 10 张）')).toHaveCount(0);
  await settled(page);
  await ui(thumbnails(page)).toHaveCount(3, { timeout: 60000 });
  await ui(page.getByText(/图片会跟着聊天记录保存/)).toHaveCount(0);
  expect(await sendAndRead(page)).toHaveLength(3);
}), 120000);

it('takes images pasted into the box, adding to those already there up to ten', () => open(async page => {
  const paste = async (count: number) => box(page).evaluate(async (node, n) => {
    const data = await (window as unknown as { pngs: (n: number) => Promise<DataTransfer> }).pngs(n);
    node.dispatchEvent(new ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true }));
  }, count);
  await paste(2);
  await settled(page);
  await ui(thumbnails(page)).toHaveCount(2, { timeout: 60000 });
  await paste(9);
  await settled(page);
  await ui(thumbnails(page)).toHaveCount(10, { timeout: 60000 });
  await ui(page.getByRole('alert')).toHaveText('一条消息最多附 10 张图片，多出的没有加入。');
  // The text is untouched: a pasted image never becomes text in the box.
  await ui(box(page)).toHaveText('看看这些图');
  expect(await sendAndRead(page)).toHaveLength(10);
}), 120000);

// The start page's first message: its images wait in this browser's IndexedDB for the conversation page, which reads them (again after
// a reload) and forgets them once the message has gone out; an abandoned start's images are deleted after a day.
it('keeps a first message\'s images in the browser until the conversation page has sent them', () => open(async page => {
  const result = await page.evaluate(async () => {
    type Handoff = { keepHandoffImages: (id: string, images: unknown[], now?: number) => Promise<void>;
      readHandoffImages: (id: string) => Promise<Array<{ id: string }>>; forgetHandoffImages: (id: string) => Promise<void> };
    const h = (window as unknown as { handoff: Handoff }).handoff;
    const image = (id: string) => ({ id, name: id + '.png', url: 'data:image/jpeg;base64,AA==' });
    await h.keepHandoffImages('old', [image('o')], Date.now() - 2 * 86_400_000);
    await h.keepHandoffImages('s1', [image('a'), image('b')]);
    const first = (await h.readHandoffImages('s1')).map(one => one.id), again = (await h.readHandoffImages('s1')).map(one => one.id);
    const old = (await h.readHandoffImages('old')).length;
    await h.forgetHandoffImages('s1');
    return { first, again, old, after: (await h.readHandoffImages('s1')).length, none: (await h.readHandoffImages('never')).length };
  });
  expect(result).toEqual({ first: ['a', 'b'], again: ['a', 'b'], old: 0, after: 0, none: 0 });
}), 60000);
