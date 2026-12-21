/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
import { createRequire } from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { chromium, expect as ui, type Browser, type Page } from '@playwright/test';
import tailwind from '@tailwindcss/postcss';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { adminMenuItems } from './adminNav';

// The admin shell (AdminGuard with its sidebar and phone drawer) with the app's own styles, in a real browser. What only a
// rendered page can show: the menu is longer than a screen, so every entry must be reachable by scrolling the menu and
// 返回应用 must stay in view. Found on staging 2026-12-03: the phone drawer did not scroll and its last group was cut off.
let browser: Browser;
let code: string;
let css: string;
const entry = fileURLToPath(new URL('./__admin_sidebar_fixture__.js', import.meta.url));
const file = (path: string) => JSON.stringify(fileURLToPath(new URL(path, import.meta.url)));
const LAST = adminMenuItems[adminMenuItems.length - 1];

beforeAll(async () => {
  const require = createRequire(import.meta.url);
  const { build } = await import(pathToFileURL(createRequire(require.resolve('vitest/package.json')).resolve('vite')).href);
  const bundle = await build({ configFile: false, logLevel: 'silent',
    define: { 'process.env.NODE_ENV': JSON.stringify('development') },
    oxc: { jsx: { runtime: 'automatic' } },
    css: { postcss: { plugins: [tailwind({ base: fileURLToPath(new URL('../../', import.meta.url)) })] } },
    resolve: { alias: { '@': fileURLToPath(new URL('../../', import.meta.url)) } },
    plugins: [{ name: 'admin-sidebar-fixture', enforce: 'pre',
      resolveId(target: string) {
        if (target === entry || target === 'next/navigation' || target === 'next/link') return target;
        if (target === '@/trpc/client' || target.endsWith('/trpc/client')) return '\0admin-sidebar-trpc';
      },
      load(target: string) {
        if (target === 'next/navigation') return `export const useRouter = () => ({ replace() {}, push() {} });
          export const usePathname = () => window.adminPath ?? '/admin';`;
        if (target === 'next/link') return `import React from 'react';
          export default function Link(props) { return React.createElement('a', { ...props, onClick: event => {
            event.preventDefault(); window.clicked = props.href; props.onClick?.(event); } }); }`;
        if (target === '\0admin-sidebar-trpc') return `export const trpc = {
          admin: { access: { useQuery: () => ({ isLoading: false, error: null }) } },
          settings: { getSystemSettings: { useQuery: () => ({ data: { site_name: 'Graylum' } }) } } };`;
        if (target !== entry) return;
        return `import React from 'react'; import { createRoot } from 'react-dom/client';
          import ${file('../../app/globals.css')};
          import AdminGuard from ${file('./AdminGuard.tsx')};
          // A page taller than the window, as every admin page is.
          createRoot(document.getElementById('root')).render(React.createElement(AdminGuard, null,
            React.createElement('div', { style: { height: 3000 }, 'data-testid': 'admin-page' }, '页面内容')));`;
      } }],
    build: { write: false, minify: false, cssCodeSplit: false, lib: { entry, name: 'AdminSidebarTest', formats: ['iife'] } },
  });
  const output = (Array.isArray(bundle) ? bundle[0].output : bundle.output) as Array<{ type: string; fileName: string;
    code?: string; source?: string | Uint8Array }>;
  code = output.find(item => item.type === 'chunk')!.code!;
  css = output.filter(item => item.type === 'asset' && item.fileName.endsWith('.css')).map(item => String(item.source)).join('\n');
  browser = await chromium.launch({ headless: true });
}, 120000);
afterAll(async () => { await browser?.close(); }, 60000);

async function open(width: number, height: number) {
  const page = await browser.newPage({ viewport: { width, height } });
  const errors: string[] = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.route('**/*', route => route.abort());
  await page.setContent('<div id="root"></div>');
  await page.addStyleTag({ content: css });
  await page.addScriptTag({ content: code });
  return { page, errors };
}
/** Whether the element lies wholly inside the window, where a person can see and press it. */
const inWindow = (page: Page, locator: ReturnType<Page['locator']>) => locator.evaluate((element, size) => {
  const box = element.getBoundingClientRect();
  return box.top >= 0 && box.bottom <= size.height && box.left >= 0 && box.right <= size.width && box.height > 0;
}, page.viewportSize()!);

it('phone 390×844: the drawer scrolls to its last entry, which can be pressed, and 返回应用 is in view throughout', async () => {
  const { page, errors } = await open(390, 844);
  try {
    await page.getByRole('button', { name: '打开后台菜单' }).click();
    const drawer = page.getByRole('dialog');
    const back = drawer.getByRole('link', { name: '返回应用' });
    const last = drawer.getByRole('link', { name: LAST.name, exact: true });
    await ui(drawer.getByRole('link', { name: '仪表盘', exact: true })).toBeVisible();
    expect(await inWindow(page, back)).toBe(true);
    expect(await inWindow(page, last)).toBe(false); // the list is longer than the screen
    const nav = drawer.getByRole('navigation', { name: '后台栏目' });
    // the menu, and only the menu, scrolls: the drawer never grows past the screen
    expect(await nav.evaluate(element => element.scrollHeight > element.clientHeight)).toBe(true);
    expect(await drawer.evaluate(element => element.scrollHeight <= element.clientHeight + 1)).toBe(true);
    await last.scrollIntoViewIfNeeded();
    expect(await nav.evaluate(element => element.scrollTop)).toBeGreaterThan(0);
    expect(await inWindow(page, last)).toBe(true);
    expect(await inWindow(page, back)).toBe(true);
    await last.click();
    expect(await page.evaluate('window.clicked')).toBe(LAST.href);
    await ui(drawer).toBeHidden(); // choosing an entry closes the drawer
    expect(await page.evaluate('document.documentElement.scrollWidth <= window.innerWidth')).toBe(true);
    expect(errors).toEqual([]);
  } finally { await page.close(); }
}, 60000);

it('desktop 1280×800: the sidebar stays one window high while the page scrolls; its entries scroll inside it', async () => {
  const { page, errors } = await open(1280, 800);
  try {
    const nav = page.getByRole('navigation', { name: '后台栏目' });
    const back = page.getByRole('link', { name: '返回应用' });
    const last = nav.getByRole('link', { name: LAST.name, exact: true });
    expect(await inWindow(page, back)).toBe(true);
    expect(await inWindow(page, last)).toBe(false);
    await last.scrollIntoViewIfNeeded();
    expect(await inWindow(page, last)).toBe(true);
    expect(await inWindow(page, back)).toBe(true);
    await last.click();
    expect(await page.evaluate('window.clicked')).toBe(LAST.href);
    // scrolling the long page does not carry the sidebar away
    await page.mouse.move(900, 400);
    await page.mouse.wheel(0, 1500);
    await ui.poll(() => page.evaluate('window.scrollY')).toBeGreaterThan(1000);
    expect(await inWindow(page, back)).toBe(true);
    expect(await inWindow(page, page.getByRole('heading', { name: '管理后台' }))).toBe(true);
    expect(errors).toEqual([]);
  } finally { await page.close(); }
}, 60000);
