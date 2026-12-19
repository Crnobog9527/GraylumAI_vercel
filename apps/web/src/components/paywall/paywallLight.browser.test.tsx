/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
import { existsSync, mkdirSync } from 'node:fs';
import { createRequire } from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';
import tailwind from '@tailwindcss/postcss';
import { chromium, expect as browserExpect, type Browser, type Page } from '@playwright/test';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

/*
 * UI-UNIFY A (paywall dialogs): every paywall entry is the light signed-in dialog (DESIGN.md "Dialog": white, 18px radius, the dialog
 * shadow, a light backdrop) wherever it is opened, and works on a phone. The real components with globals.css and Tailwind in Chrome, on a
 * page with the dark root values (no light workbench around them), at 390 and 360px: no dark surface is left, nothing scrolls sideways,
 * the controls are 44px touch targets, captions reach 4.5:1, and the last control can be scrolled into view.
 * PAYWALL_LIGHT_SHOTS=<dir> saves a screenshot of each case.
 */
let browser: Browser;
let code = '';
let css = '';
const entry = fileURLToPath(new URL('./__paywall_light_fixture__.js', import.meta.url));
const src = fileURLToPath(new URL('../../', import.meta.url));
const shots = process.env.PAYWALL_LIGHT_SHOTS;

const trpcMock = `
  const q = value => ({ data: value, isLoading: false, isError: false, isSuccess: true });
  const plan = (level, monthly, yearly) => ({ id: level + '-plan', name: level, level, price: { monthly, yearly },
    credits: { monthly: level === 'pro' ? 3480 : 8970, monthlyBonus: 0 }, discount: level === 'pro' ? 0.05 : 0.1,
    checkoutReady: { monthly: true, yearly: true }, fusionReviewEnabled: true, fusionCompareEnabled: true, allowFusionReview: level === 'gold', allowFusionCompare: level === 'gold' });
  const routes = { version: 7, card: { enabled: true }, card_cn: { enabled: true }, wechat_pay: { enabled: true, annualVerified: true },
    alipay: { enabled: true, annualVerified: true } };
  export const trpc = {
    fusionReview: { available: { useQuery: () => q({ enabled: true, debate: true }) } },
    publishMonitor: { features: { useQuery: () => q({ publish: true, ownData: true, weeklyReview: true }) } },
    user: { getEntitlements: { useQuery: () => q({ level: window.__level ?? 'free' }) } },
    settings: { getMembershipPlans: { useQuery: () => window.__failed === "loading" ? { isLoading: true } : window.__failed ? { ...q(null), isError: true } : q([plan('free', 0, 0), plan('pro', 29, 279), plan('gold', 69, 621)]) } },
    payments: {
      getMembershipEligibilityMatrix: { useQuery: () => q({ entries: [] }) },
      methodMembership: { useQuery: () => q({ mode: 'test', routes, checkoutReady: true, termsVersion: 'terms-v3', goldFirstMonthEligible: true, goldFirstMonthUsd: 49, founderUsd: 496,
        checkoutMethods: ['card', 'card_cn', 'wechat_pay', 'alipay'], founder: { total: 50, sold: 37, reserved: 0, available: 13 }, memberships: [] }) },
      methodCheckout: { useMutation: () => ({ isPending: false, mutateAsync: async () => ({ orderId: 'o1', state: 'open', url: null }) }) },
    },
  };
`;

beforeAll(async () => {
  const require = createRequire(import.meta.url);
  const vite = createRequire(require.resolve('vitest/package.json')).resolve('vite');
  const { build } = await import(pathToFileURL(vite).href);
  const styles = fileURLToPath(new URL('../../app/globals.css', import.meta.url));
  const bundle = await build({
    configFile: false, logLevel: 'silent', define: { 'process.env.NODE_ENV': JSON.stringify('development') },
    oxc: { jsx: { runtime: 'automatic' } }, css: { postcss: { plugins: [tailwind({ base: src })] } },
    resolve: { alias: { '@': src } },
    plugins: [{ name: 'paywall-light-fixture', enforce: 'pre', resolveId(id: string) {
      if (id === entry) return id;
      if (id === '@/trpc/client' || id.endsWith('/trpc/client')) return '\0paywall-light-trpc';
    }, load(id: string) {
      if (id === '\0paywall-light-trpc') return trpcMock;
      if (id === entry) return `import React from 'react'; import { createRoot } from 'react-dom/client';
        import ${JSON.stringify(styles)};
        import footer from '@/components/opc/positioning-result.module.css';
        document.getElementById('root').className = footer.panelFooter;
        import { ReportPaywallDialog } from ${JSON.stringify(src + 'components/paywall/ReportPaywallDialog.tsx')};
        import { MethodCheckoutDialog } from ${JSON.stringify(src + 'components/paywall/MethodCheckoutDialog.tsx')};
        import { useMethodCheckout } from ${JSON.stringify(src + 'components/paywall/useMethodCheckout.ts')};
        import { Sheet, SheetContent, SheetTitle } from ${JSON.stringify(src + 'components/ui/sheet.tsx')};
        const target = { title: '开通 Pro 会员', description: '每月 3,480 积分，可随时取消。', price: '$29 / 月', renewal: '每月自动续费 $29。',
          cta: '确认并支付 $29', details: ['每月 3,480 积分', '积分包 95 折'],
          purchase: { itemType: 'membership_plan', itemId: 'pro-plan', billingCycle: 'monthly', offer: 'standard' } };
        function Checkout() { return React.createElement(MethodCheckoutDialog, { target, checkout: useMethodCheckout(), onClose() {} }); }
        const views = {
          report: () => React.createElement(ReportPaywallDialog, { onClose() {} }),
          coach: () => React.createElement(ReportPaywallDialog, { scene: 'coach', minLevel: 'pro', onClose() {} }),
          jury: () => React.createElement(ReportPaywallDialog, { scene: 'jury', onClose() { window.__closes = (window.__closes ?? 0) + 1; } }),
          'compare-pro': () => React.createElement(ReportPaywallDialog, { scene: 'compare', onClose() {} }),
          checkout: () => React.createElement(Checkout),
          // The profile center's phone menu (app/profile/page.tsx), same props.
          sheet: () => React.createElement(Sheet, { open: true }, React.createElement(SheetContent, { tone: 'light', side: 'left',
            className: 'w-[88vw] max-w-80 p-0 pt-6', 'data-testid': 'profile-menu',
            style: { background: 'var(--bg-secondary)', borderColor: 'var(--border-primary)' } },
            React.createElement(SheetTitle, null, '个人中心'))),
        };
        createRoot(document.getElementById('root')).render(React.createElement(views[window.__view]));`;
    } }],
    build: { write: false, minify: false, cssCodeSplit: false, lib: { entry, name: 'PaywallLightTest', formats: ['iife'] } },
  });
  const output: { type: string; fileName: string; code?: string; source?: string }[] =
    Array.isArray(bundle) ? bundle[0].output : bundle.output;
  code = output.find(item => item.type === 'chunk')?.code ?? '';
  css = String(output.find(item => item.fileName.endsWith('.css'))?.source ?? '');
  const chrome = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
  browser = await chromium.launch({ executablePath: !process.env.PAYWALL_BUNDLED_CHROMIUM && existsSync(chrome) ? chrome : undefined, headless: true });
  if (shots) mkdirSync(shots, { recursive: true });
}, 60000);
afterAll(async () => { await browser?.close(); }, 30000);

async function open(view: string, width: number, level = 'free', failed: boolean | 'loading' = false): Promise<{ page: Page; errors: string[] }> {
  const page = await browser.newPage({ viewport: { width, height: 760 } });
  const errors: string[] = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.route('**/*', route => route.abort());
  // The dark root values (globals.css :root), as on a page outside the light workbench.
  await page.setContent(`<!doctype html><html><head><meta name="viewport" content="width=device-width,initial-scale=1"><style>${css}</style>`
    + '</head><body><div id="root"></div></body></html>');
  await page.evaluate(([name, member, error]) => Object.assign(window, { __view: name, __level: member, __failed: error }), [view, level, failed]);
  await page.addScriptTag({ content: code });
  return { page, errors };
}

type Measured = {
  background: string; radius: string; overflow: number; inner: number; dark: string[]; small: string[]; faint: string[];
  closeWidth: number; lastBottom: number; viewport: number;
  /** Where the panel rests: its edges against the screen, and its bottom corners. */
  edges: { left: number; right: number; top: number; bottom: number; width: number; bottomRadius: string };
};

/** What the dialog looks like: its panel, any dark surface or faint text inside it, sideways overflow, and undersized targets. */
const measure = (page: Page, selector: string) => page.evaluate((target): Measured => {
  const dialog = document.querySelector(target) as HTMLElement;
  const rgb = (value: string) => (value.match(/[\d.]+/g) ?? []).map(Number);
  const lum = ([r, g, b]: number[]) => [r, g, b].map(v => { const c = v / 255; return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4; })
    .reduce((sum, c, i) => sum + c * [0.2126, 0.7152, 0.0722][i], 0);
  const name = (element: Element) => `${element.tagName.toLowerCase()} "${(element.textContent ?? '').trim().slice(0, 24)}"`;
  const all = [dialog, ...dialog.querySelectorAll('*')] as HTMLElement[];
  const dark = all.filter(element => {
    const [r, g, b, a = 1] = rgb(getComputedStyle(element).backgroundColor);
    // The one dark primary action per area (DESIGN.md "Button") is meant to be dark.
    return a > 0.1 && lum([r, g, b]) < 0.5 && !element.closest('button, a, [data-story]');
  }).map(name);
  // Each piece of text against the surface it sits on (the white panel, the #f7f7f7 aside, a dark button); disabled controls are exempt.
  const surface = (element: Element | null): number[] => {
    for (let node = element; node; node = node.parentElement) {
      const [r, g, b, a = 1] = rgb(getComputedStyle(node).backgroundColor);
      if (a > 0.1) return [r, g, b];
    }
    return [255, 255, 255];
  };
  const ratio = (one: number, two: number) => (Math.max(one, two) + 0.05) / (Math.min(one, two) + 0.05);
  const faint = all.filter(element => [...element.childNodes].some(node => node.nodeType === 3 && node.textContent!.trim())
    && !element.closest('button:disabled, label:has(input:disabled)'))
    .filter(element => ratio(lum(rgb(getComputedStyle(element).color)), lum(surface(element))) < 4.5)
    .map(element => `${name(element)} ${getComputedStyle(element).color} on ${surface(element)}`);
  const visible = (element: Element) => (element as HTMLElement).getClientRects().length > 0;
  const targets = [...dialog.querySelectorAll('button, label:has(input), a[href*="tab=subscription"], [data-testid$="support-ticket"]')]
    .filter(visible);
  const small = targets.filter(element => element.getBoundingClientRect().height < 44).map(name);
  const close = [...dialog.querySelectorAll('button')].find(button => /关闭|Close/.test(button.getAttribute('aria-label') ?? button.textContent ?? ''));
  const style = getComputedStyle(dialog);
  const box = dialog.getBoundingClientRect();
  const edges = { left: Math.round(box.left), right: Math.round(box.right), top: Math.round(box.top), bottom: Math.round(box.bottom),
    width: innerWidth, bottomRadius: style.borderBottomLeftRadius };
  dialog.scrollTop = dialog.scrollHeight;
  const last = targets.at(-1)?.getBoundingClientRect();
  return { background: style.backgroundColor, radius: style.borderTopLeftRadius, overflow: document.documentElement.scrollWidth - innerWidth,
    inner: dialog.scrollWidth - dialog.clientWidth, dark, small, faint, closeWidth: close?.getBoundingClientRect().width ?? 0,
    lastBottom: last?.bottom ?? Infinity, viewport: innerHeight, edges };
}, selector);

const CASES: Array<[string, string, string, string]> = [
  ['report', 'free', '[data-testid="report-paywall"]', '你的运营策略报告，只差最后一步'],
  ['coach', 'free', '[data-testid="report-paywall"]', 'Pro'],
  ['jury', 'free', '[data-testid="report-paywall"]', 'Gold'],
  ['compare-pro', 'pro', '[data-testid="report-paywall"]', '下一步：选付款方式'],
  ['checkout', 'free', '[data-testid="method-checkout-dialog"]', '开通 Pro 会员'],
];

describe('paywall dialogs are the light signed-in dialog on a phone', () => {
  for (const width of [390, 360]) for (const [view, level, selector, text] of CASES) {
    // The paywall is a sheet on the bottom edge on a phone (Owner 2026-11-12, mobile plan A; design/bottom-sheet.module.css): as wide
    // as the screen, rounded on top only. The checkout dialog is not part of that change and stays the centred 18px dialog.
    const isSheet = selector.includes('report-paywall');
    const shape = isSheet ? 'bottom sheet' : '18px panel';
    it(`${view} at ${width}px: white ${shape}, no dark leftover or faint caption, no sideways scroll, 44px targets`, async () => {
      const { page, errors } = await open(view, width, level);
      try {
        await browserExpect(page.locator(selector)).toContainText(text);
        await page.waitForFunction(target => document.querySelector(target)!.getAnimations()
          .every(animation => animation.playState === 'finished'), selector);
        if (shots) await page.screenshot({ path: `${shots}/${view}-${width}.png` });
        const measured = await measure(page, selector);
        expect(measured.background).toBe('rgb(255, 255, 255)');
        if (isSheet) {
          expect([measured.radius, measured.edges.bottomRadius]).toEqual(['24px', '0px']);
          expect([measured.edges.left, measured.edges.right, measured.edges.bottom]).toEqual([0, measured.edges.width, measured.viewport]);
          expect(measured.edges.top, 'the page behind stays visible above the sheet').toBeGreaterThanOrEqual(28);
        } else expect(measured.radius).toBe('18px');
        expect(measured.dark, 'dark surfaces inside the dialog').toEqual([]);
        expect(measured.faint, 'text under 4.5:1 on its surface').toEqual([]);
        expect(measured.overflow, 'the page scrolls sideways').toBeLessThanOrEqual(0);
        expect(measured.inner, 'the dialog scrolls sideways').toBeLessThanOrEqual(0);
        expect(measured.small, 'touch targets under 44px').toEqual([]);
        expect(measured.closeWidth).toBeGreaterThanOrEqual(44);
        expect(measured.lastBottom, 'the last control scrolls into view').toBeLessThanOrEqual(measured.viewport);
        expect(errors).toEqual([]);
      } finally { await page.close(); }
    }, 30000);
  }

  for (const width of [390, 360]) it(`the profile phone menu at ${width}px: light backdrop, a 44px close button where the icon was`, async () => {
    const { page, errors } = await open('sheet', width);
    try {
      await browserExpect(page.getByTestId('profile-menu')).toBeVisible();
      if (shots) await page.screenshot({ path: `${shots}/profile-menu-${width}.png` });
      const measured = await page.evaluate(() => {
        const sheet = document.querySelector('[data-testid="profile-menu"]')!;
        const close = [...sheet.querySelectorAll('button')].find(button => /Close/.test(button.textContent ?? ''))!;
        const icon = close.querySelector('svg')!.getBoundingClientRect();
        const box = close.getBoundingClientRect();
        const panel = sheet.getBoundingClientRect();
        return { backdrop: getComputedStyle(sheet.previousElementSibling!).backgroundColor, width: box.width, height: box.height,
          iconRight: panel.right - parseFloat(getComputedStyle(sheet).borderRightWidth) - icon.right,
          iconTop: icon.top - panel.top - parseFloat(getComputedStyle(sheet).borderTopWidth) };
      });
      expect(measured.backdrop).toMatch(/^(rgba\(0, 0, 0, 0\.4\)|oklab\(0 0 0 \/ 0\.4\))$/);
      expect(measured.width).toBeGreaterThanOrEqual(44);
      expect(measured.height).toBeGreaterThanOrEqual(44);
      // The 16px icon keeps its place: 16px inside the right and the top edge (right-4 top-4 before).
      expect(Math.round(measured.iconRight)).toBe(16);
      expect(Math.round(measured.iconTop)).toBe(16);
      expect(errors).toEqual([]);
    } finally { await page.close(); }
  }, 30000);

  // Batch 11-24-2R: at 390px a tap on the dimmed strip above the sheet did nothing; only the close button closed it.
  for (const width of [390, 1280]) it(`at ${width}px a press outside the paywall closes it, a press inside does not, and Escape closes it`, async () => {
    const { page, errors } = await open('jury', width);
    try {
      const panel = page.getByTestId('report-paywall');
      await browserExpect(panel).toContainText('Gold');
      await page.waitForFunction(() => document.querySelector('[data-testid="report-paywall"]')!.getAnimations()
        .every(animation => animation.playState === 'finished'));
      const closes = () => page.evaluate(() => (window as unknown as { __closes?: number }).__closes ?? 0);
      await panel.getByRole('heading', { level: 2 }).click();
      expect(await closes(), 'a press inside the panel').toBe(0);
      // Starting inside the panel and letting go outside is a drag, not a tap on the backdrop.
      const box = (await panel.boundingBox())!;
      await page.mouse.move(box.x + box.width / 2, box.y + 40);
      await page.mouse.down();
      await page.mouse.move(width / 2, 6);
      await page.mouse.up();
      expect(await closes(), 'a drag that ends outside').toBe(0);
      await page.mouse.click(width / 2, Math.max(1, Math.floor(box.y / 2)));
      expect(await closes(), 'a press on the backdrop').toBe(1);
      await panel.focus();
      await page.keyboard.press('Escape');
      expect(await closes(), 'Escape').toBe(2);
      expect(errors).toEqual([]);
    } finally { await page.close(); }
  }, 30000);

  it('the backdrop is the light one and the desktop dialog keeps its 36px controls', async () => {
    const { page, errors } = await open('report', 1280);
    try {
      await browserExpect(page.getByTestId('report-paywall')).toBeVisible();
      const backdrop = await page.getByTestId('report-paywall').evaluate(element => getComputedStyle(element.parentElement!).backgroundColor);
      expect(backdrop).toMatch(/^(rgba\(0, 0, 0, 0\.4\)|oklab\(0 0 0 \/ 0\.4\))$/);
      const later = await page.getByRole('button', { name: '先不开通' }).boundingBox();
      expect(later?.height).toBe(36);
      expect(errors).toEqual([]);
    } finally { await page.close(); }
  }, 30000);
});

it('isolates a Pro jury paywall from the positioning footer and carries the billing cycle', async () => {
  const { page, errors } = await open('jury', 1280, 'pro');
  try {
    const panel = page.getByTestId('report-paywall');
    const close = panel.getByRole('button', { name: '关闭' });
    await browserExpect(close).toBeVisible();
    expect(await close.evaluate(button => getComputedStyle(button).backgroundColor)).toBe('rgba(0, 0, 0, 0)');
    expect(await page.locator('#root [role=dialog]').count()).toBe(0);
    await browserExpect(panel.getByTestId('paywall-compare')).toBeVisible();
    const link = panel.locator('a[href*="buy=gold"]');
    await browserExpect(link).toHaveAttribute('href', '/app/profile?tab=subscription&buy=gold&cycle=monthly');
    await panel.locator('label:has(input[value=yearly])').click();
    await browserExpect(link).toHaveAttribute('href', '/app/profile?tab=subscription&buy=gold&cycle=yearly');
    expect(errors).toEqual([]);
  } finally { await page.close(); }
}, 30000);

for (const width of [390, 1440]) for (const view of ['jury', 'compare-pro', 'report', 'coach']) {
  it(`shows the ${view} story and anchored actions at ${width}`, async () => {
    const { page, errors } = await open(view, width, view === 'compare-pro' ? 'pro' : 'free');
    try {
      const panel = page.getByTestId('report-paywall');
      await browserExpect(panel).toBeVisible();
      await panel.evaluate(async node => { await Promise.all(node.getAnimations().map(animation => animation.finished)); });
      if (shots) await page.screenshot({ path: `${shots}/${view}-full-${width}.png` });
      const cta = panel.locator('footer').locator('a,button').first();
      await browserExpect(cta).toBeInViewport({ ratio: 1 });
      if (view !== 'compare-pro') {
        await cta.click();
        const box = panel.getByTestId('report-paywall-terms');
        await browserExpect(box).toBeInViewport({ ratio: 1 });
        await browserExpect(box).toBeFocused();
        await browserExpect(box).toHaveCSS('outline-style', 'solid');
        await browserExpect(box.locator('xpath=ancestor::label')).toHaveCSS('outline-style', 'none');
        await browserExpect(panel.getByRole('alert')).toContainText('请先勾选同意');
        if (shots && view === 'report') await page.screenshot({ path: `${shots}/terms-${width}.png` });
        await box.check();
        await browserExpect(panel.getByRole('alert')).toHaveCount(0);
      } else {
        const rule = panel.getByText(/原来的 Pro 到本期结束后停止续费/);
        await rule.scrollIntoViewIfNeeded();
        if (width === 1440) {
          const card = panel.getByTestId('paywall-plan-gold');
          const header = panel.locator('section header').filter({ has: page.locator('h2') });
          const area = header.locator('..');
          for (const height of [760, 844]) {
            await page.setViewportSize({ width, height });
            await area.evaluate(el => { el.scrollTop = el.scrollHeight; });
            expect(await area.evaluate(el => el.scrollTop)).toBeGreaterThan(0);
            await browserExpect(card).toBeInViewport({ ratio: 1 });
            await browserExpect(rule).toBeInViewport({ ratio: 1 });
            const bounds = (await header.boundingBox())!;
            const gold = (await card.boundingBox())!;
            const close = (await panel.getByRole('button', { name: '关闭' }).boundingBox())!;
            expect(gold.y).toBeGreaterThan(bounds.y + bounds.height);
            expect(gold.x + gold.width).toBeLessThan(close.x);
          }
          const headings = panel.getByTestId('paywall-compare').locator('thead th');
          await browserExpect(headings.nth(1)).toHaveCSS('text-align', 'left');
          await browserExpect(headings.nth(1)).toHaveCSS('padding-right', '22px');
          await browserExpect(headings.nth(2)).toHaveCSS('text-align', 'left');
        }
        if (shots) await page.screenshot({ path: `${shots}/upgrade-${width}.png` });
      }
      if (width === 390) await panel.locator('[data-story] button').click();
      if (view === 'jury') await browserExpect(panel.getByText('意见不一的地方，再辩论一轮')).toBeVisible();
      await panel.getByTestId('paywall-compare').scrollIntoViewIfNeeded();
      await browserExpect(cta).toBeInViewport({ ratio: 1 });
      await browserExpect(panel.getByRole('button', { name: '关闭' })).toBeInViewport({ ratio: 1 });
      expect(errors).toEqual([]);
    } finally { await page.close(); }
  }, 30000);
}

for (const width of [390, 1440]) it('shows available founder seats and protects against failed reads at ' + width, async () => {
  for (const failed of [true, false]) {
    const { page } = await open('report', width, 'free', failed);
    try {
      if (failed) {
        await browserExpect(page.getByText('重新读取')).toBeVisible();
        await browserExpect(page.getByTestId('report-paywall-pay')).toHaveCount(0);
      } else {
        await page.locator('label:has(input[value=yearly])').click({ timeout: 4000 });
        await page.getByTestId('paywall-plan-gold').click();
        const seats = page.getByTestId('paywall-founder-seats');
        await browserExpect(seats).toContainText('还剩 13 个名额');
        await seats.evaluate(el => el.scrollIntoView({ block: 'center' }));
      }
      if (shots) await page.screenshot({ path: `${shots}/${failed ? 'failed' : 'founder'}-${width}.png` });
    } finally { await page.close(); }
  }
}, 30000);

for (const width of [390, 1440]) it('keeps close visible while plans load at ' + width, async () => {
  const { page } = await open('jury', width, 'free', 'loading');
  try {
    await browserExpect(page.getByText('正在读取价格…')).toBeVisible();
    const close = page.getByRole('button', { name: '关闭', exact: true });
    await browserExpect(close).toHaveCSS('color', 'rgb(38, 38, 38)');
    if (shots) await page.screenshot({ path: `${shots}/loading-${width}.png` });
    await close.click();
    expect(await page.evaluate(() => Reflect.get(window, '__closes'))).toBe(1);
  } finally { await page.close(); }
});
