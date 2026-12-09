/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
import { createRequire } from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { chromium, expect, type Browser, type Page } from '@playwright/test';
import { afterAll, beforeAll, it } from 'vitest';

// Build separate ES modules so the browser really has to fetch the menu and the test can hold that response.
let browser: Browser;
const scripts = new Map<string, string>();
beforeAll(async () => {
  const require = createRequire(import.meta.url);
  const vite = createRequire(require.resolve('vitest/package.json')).resolve('vite');
  const { build } = await import(pathToFileURL(vite).href);
  const src = fileURLToPath(new URL('../..', import.meta.url));
  const entry = fileURLToPath(new URL('./__language_menu_fixture__.tsx', import.meta.url));
  const built = await build({
    configFile: false, logLevel: 'silent', define: { 'process.env.NODE_ENV': JSON.stringify('production') },
    oxc: { jsx: { runtime: 'automatic', development: false } },
    resolve: { alias: { '@': src, '@repo/api': fileURLToPath(new URL('../../../../../packages/api', import.meta.url)) } },
    plugins: [{ name: 'language-menu-fixture', enforce: 'pre', resolveId(id: string) {
      if (id === entry) return entry;
      if (id.endsWith('/trpc/client')) return '\0profile';
    }, load(id: string) {
      if (id === '\0profile') return `export const trpc = { useUtils: () => ({}), user: {
        getUserProfile: { useQuery: () => ({data: {reply_language:'zh-Hans'}}) },
        setReplyLanguage: { useMutation: () => ({mutate: ({language}) => { document.title = language; }}) }
      } };`;
      if (id === entry) return `import {createRoot} from 'react-dom/client';
        import {LanguageSwitch} from '@/components/layout/LanguageSwitch';
        createRoot(document.body.appendChild(document.createElement('div'))).render(<><LanguageSwitch/><button>下一项</button></>);`;
    } }],
    build: { write: false, lib: { entry, formats: ['es'] }, rollupOptions: {
      output: { entryFileNames: 'app.js', chunkFileNames: '[name].js' },
    } },
  });
  const output = Array.isArray(built) ? built[0].output : built.output;
  for (const item of output) if (item.type === 'chunk') scripts.set('/' + item.fileName, item.code);
  browser = await chromium.launch();
});
afterAll(async () => { await browser?.close(); });

async function visit(page: Page) {
  let requests = 0;
  let resume!: () => void;
  const held = new Promise<void>(resolve => { resume = resolve; });
  await page.route('https://menu.test/**', async route => {
    const path = new URL(route.request().url()).pathname;
    if (path === '/') return route.fulfill({ contentType: 'text/html', body: '<!doctype html><meta name="viewport" content="width=device-width"><script type="module" src="/app.js"></script>' });
    if (path.includes('LanguageMenuContent')) { requests++; await held; }
    return route.fulfill({ contentType: 'application/javascript', body: scripts.get(path) ?? '', status: scripts.has(path) ? 200 : 404 });
  });
  await page.goto('https://menu.test/');
  const button = page.getByRole('button', { name: '语言：简体中文' });
  await expect(button).toBeVisible();
  expect(requests).toBe(0);
  return { button, resume, requested: () => expect.poll(() => requests).toBe(1) };
}

it('loads on Tab without opening, cancels a pending open and returns focus on Escape', async () => {
  const page = await browser.newPage();
  const { button, resume, requested } = await visit(page);
  try {
    await page.keyboard.press('Tab');
    await expect(button).toBeFocused();
    await requested();
    await expect(button).toHaveAttribute('aria-expanded', 'false');
    await button.press('ArrowDown');
    await page.keyboard.press('Escape');
    resume();
    await page.waitForLoadState('networkidle');
    await expect(page.getByRole('menu')).toHaveCount(0);
    await button.press('Enter');
    await expect(page.getByRole('menuitemradio', { name: '简体中文' })).toBeFocused();
    await page.keyboard.press('ArrowDown');
    await expect(page.getByRole('menuitemradio', { name: '繁體中文' })).toBeFocused();
    await page.keyboard.press('Escape');
    await expect(button).toBeFocused();
  } finally { resume(); await page.close(); }
});

it('opens and selects on the first touch, including when the menu chunk arrives after the tap', async () => {
  const page = await browser.newPage({ isMobile: true, hasTouch: true, viewport: { width: 390, height: 844 } });
  const { button, resume, requested } = await visit(page);
  try {
    await button.tap();
    await requested();
    resume();
    await page.getByRole('menuitemradio', { name: 'English' }).tap();
    await expect(page).toHaveTitle('en');
    await expect(page.getByRole('menu')).toHaveCount(0);
  } finally { resume(); await page.close(); }
});
