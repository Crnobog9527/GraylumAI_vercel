/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
import { existsSync } from 'node:fs';
import { createRequire } from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { chromium, expect as browserExpect, type Browser, type Page } from '@playwright/test';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { CHECKOUT_COPY } from './methodCheckout';

let browser: Browser;
let code: string;
const entry = fileURLToPath(new URL('./__report_paywall_fixture__.js', import.meta.url));

beforeAll(async () => {
  const require = createRequire(import.meta.url);
  const vite = createRequire(require.resolve('vitest/package.json')).resolve('vite');
  const { build } = await import(pathToFileURL(vite).href);
  const source = fileURLToPath(new URL('../../app/(zh-hans)/app/positioning/[draftId]/report-panel.tsx', import.meta.url));
  // Server double. window.plans is the catalog, window.membership the methodMembership answer;
  // window.report is what the report hook reports; window.checkouts records methodCheckout inputs.
  // window.checkoutMode: 'open' (default, window.checkoutUrl), 'hang', 'recovery' or 'error' (window.checkoutError).
  const trpcMock = `
    import {useState} from 'react';
    window.checkouts = [];
    const q = value => ({data: value, isLoading: false, isError: false});
    export const trpc = {
      fusionReview: {versionMarks: {useQuery: () => q({})}},
      publishMonitor: {features: {useQuery: () => q(window.publishMonitorFeatures)}},
      runtime: {reportAvailable: {useQuery: () => q({enabled: true, priceCredits: 500})},
        reportPreflight: {useQuery: () => {
          const [data,setData]=useState(window.preflight ?? {canGenerate:true,qualified:3,required:3,rounds:2,card:null});
          const [isFetching,setFetching]=useState(false);
          window.setPreflightFetching=setFetching;window.setPreflightData=setData;
          return {...q(data),isFetching,refetch:async()=>{setData(window.preflight);return {data:window.preflight};}};
        }}},
      research: {chooseShortfall: {useMutation: () => ({isPending:false,mutateAsync:async input=>{
        window.shortfallChoices=(window.shortfallChoices ?? []).concat([input]);
        window.preflight={...window.preflight,canGenerate:input.choice==='generate',
          card:{...window.preflight.card,choice:input.choice}};
        return window.preflight.card;
      }})}},
      useUtils: () => ({research:{shortfall:{invalidate:async()=>{}}}}),
      user: {getEntitlements: {useQuery: (_input, options) => {
        if (options?.enabled) window.entitlementReads = (window.entitlementReads ?? 0) + 1;
        const fresh = window.entitlementsFresh !== false;
        return {...q(options?.enabled ? window.entitlements : undefined), isSuccess: Boolean(options?.enabled),
          isFetchedAfterMount: Boolean(options?.enabled) && fresh, isFetching: Boolean(options?.enabled) && !fresh};
      }}},
      settings: {getMembershipPlans: {useQuery: () => window.plansFail ? {data: window.stalePlans, isLoading: false, isError: true}
        : q(window.plans)}},
      payments: {
        getMembershipEligibilityMatrix: {useQuery: () => q(window.matrix ?? {entries: []})},
        methodMembership: {useQuery: () => q(window.membership)},
        methodCheckout: {useMutation: () => {
          const [isPending, setPending] = useState(false);
          return {isPending, mutateAsync: async input => {
            window.checkouts.push(input); window.recordCheckout?.(input); setPending(true);
            try {
              if (window.checkoutMode === 'hang') await new Promise(r => { window.releaseCheckout = r; });
              if (window.checkoutMode === 'error') {
                throw Object.assign(new Error(window.checkoutError.message), {data: {code: window.checkoutError.code}});
              }
              if (window.checkoutMode === 'recovery') return {orderId: 'o1', state: 'recovery_required', url: null};
              return {orderId: 'o1', state: 'open', url: window.checkoutUrl ?? 'https://checkout.stripe.com/c/pay/cs_test_1'};
            } finally { setPending(false); }
          }};
        }},
      },
    };
  `;
  const reportMock = `
    export function useReportGen() {
      return {...window.report, payg: {turnNotices: () => []}, start: () => { window.starts = (window.starts ?? 0) + 1; },
        restart: () => {}, stop: () => {},
        retryStop: () => {}};
    }
  `;
  const bundle = await build({
    configFile: false, logLevel: 'silent', define: { 'process.env.NODE_ENV': JSON.stringify('development') },
    oxc: { jsx: { runtime: 'automatic' } },
    resolve: { alias: { '@': fileURLToPath(new URL('../../', import.meta.url)) } },
    plugins: [{ name: 'report-paywall-fixture', enforce: 'pre', resolveId(id: string) {
      if (id === entry) return id;
      if (id === '@/trpc/client' || id.endsWith('/trpc/client')) return '\0paywall-trpc';
      if (id === './use-report-gen' || id.endsWith('/use-report-gen')) return '\0paywall-report';
      // The jury entry next to the report entry links and navigates; it renders nothing here (no report version).
      if (id === 'next/navigation' || id === 'next/link') return '\0paywall-' + id;
    }, load(id: string) {
      if (id === '\0paywall-next/navigation') return 'export const useRouter=()=>({push:()=>{},replace:()=>{}});';
      if (id === '\0paywall-next/link') return "import React from 'react'; export default function Link(p){return React.createElement('a',p)}";
      if (id === '\0paywall-trpc') return trpcMock;
      if (id === '\0paywall-report') return reportMock;
      if (id === entry) return `import React from 'react'; import { createRoot } from 'react-dom/client';
        import {ReportEntry} from ${JSON.stringify(source)};
        createRoot(document.getElementById('root')).render(React.createElement(ReportEntry,
          {draftId: 'd', sessionId: 's', projectId: 'p', roundId: 'r', confirmed: true, busy: false}));`;
    } }],
    build: { write: false, minify: false, lib: { entry, name: 'ReportPaywallTest', formats: ['iife'] } },
  });
  const output = Array.isArray(bundle) ? bundle[0].output : bundle.output;
  code = output.find((item: { type: string }) => item.type === 'chunk').code;
  const chrome = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
  browser = await chromium.launch({ executablePath: !process.env.PAYWALL_BUNDLED_CHROMIUM && existsSync(chrome) ? chrome : undefined, headless: true });
}, 30000);
afterAll(async () => { await browser?.close(); }, 30000);

const plan = (level: string, monthly: number, yearly: number, ready = true) => ({
  id: level + '-plan', name: level, level, price: { monthly, yearly }, credits: { monthly: level === 'pro' ? 3480 : 8970,
    monthlyBonus: 0 }, discount: level === 'pro' ? 0.05 : 0.1, checkoutReady: { monthly: ready, yearly: ready },
});
const PLANS = [plan('free', 0, 0), plan('pro', 29, 279), plan('gold', 69, 621)];
const ROUTES = { version: 7, card: { enabled: true }, card_cn: { enabled: true },
  wechat_pay: { enabled: false, annualVerified: false }, alipay: { enabled: false, annualVerified: false } };
const ENTRY = { mode: 'test', routes: ROUTES, checkoutReady: true, termsVersion: 'terms-v3', goldFirstMonthEligible: false, goldFirstMonthUsd: 49, founderUsd: 496,
  checkoutMethods: ['card', 'card_cn'],
  founder: { total: 50, sold: 50, reserved: 0, available: 0 }, memberships: [] };
const WITH_SEATS = { ...ENTRY, founder: { total: 50, sold: 37, reserved: 0, available: 13 } };
const MEMBERSHIP = { executionId: null, refusal: { text: '生成完整报告需要开通会员。', membership: true } };

async function open(setup: Record<string, unknown>, width = 1280, openReport = true) {
  const page = await browser.newPage({ viewport: { width, height: 900 } });
  const errors: string[] = [];
  page.on('pageerror', error => errors.push(error.message));
  // A real origin, so the page can use sessionStorage; every other request is blocked.
  await page.route('**/*', route => {
    const url = route.request().url();
    if (url === 'http://paywall.test/') return route.fulfill({ contentType: 'text/html', body: '<!doctype html><div id="root"></div>' });
    // Stands in for the Stripe-hosted page; nothing leaves the machine.
    if (url.startsWith('https://checkout.stripe.com/') || url.startsWith('https://pancake.waffo.ai/')) return route.fulfill({ contentType: 'text/html', body: 'stripe' });
    return route.abort();
  });
  const sent: unknown[] = [];
  sentByPage.set(page, sent);
  await page.exposeFunction('recordCheckout', (input: unknown) => { sent.push(input); });
  await page.goto('http://paywall.test/');
  await page.evaluate(value => { Object.assign(window, value); }, { plans: PLANS, membership: ENTRY, report: MEMBERSHIP, ...setup });
  if (setup.sessionFlag) await page.evaluate(() => sessionStorage.setItem('opc-report-paywall:d:r', 'membership'));
  await page.addScriptTag({ content: code });
  if (openReport) await page.getByRole('button', { name: '生成完整报告' }).click();
  return { page, errors };
}
// Recorded on the test side too: a hand-off to checkout.stripe.com replaces the page and its window.
const sentByPage = new WeakMap<Page, unknown[]>();
const checkouts = async (page: Page) => sentByPage.get(page) ?? [];

for (const width of [1280, 390]) it(`resolves a two-benchmark shortfall before offering or confirming any report charge at ${width}px`, async () => {
  const card = { cardId: 'shortfall-1', required: 3, offeredQualified: 2, offeredRounds: 2,
    choice: null, chosenQualified: null };
  const { page, errors } = await open({ report: { executionId: null, offer: 'start' },
    preflight: { canGenerate: false, qualified: 2, required: 3, rounds: 2, card } }, width, false);
  try {
    await browserExpect(page.getByRole('region', { name: '报告生成条件' })).toContainText('目前有 2 个合格对标');
    await browserExpect(page.getByRole('button', { name: /500/ })).toHaveCount(0);
    await browserExpect(page.getByRole('group', { name: '确认扣费' })).toHaveCount(0);
    expect(await page.evaluate(() => (window as unknown as { starts?: number }).starts ?? 0)).toBe(0);
    if (process.env.REPORT_PREFLIGHT_SHOTS) await page.screenshot({
      path: `${process.env.REPORT_PREFLIGHT_SHOTS}/report-shortfall-${width}.png`, fullPage: true });
    await page.getByRole('radio', { name: /用现有 2 个对标先生成报告/ }).check();
    await page.getByRole('button', { name: '确认选择' }).click();
    await browserExpect(page.getByRole('button', { name: '生成完整报告（500 积分）' })).toBeVisible();
    expect(await page.evaluate(() => (window as unknown as { starts?: number }).starts ?? 0)).toBe(0);
    await page.getByRole('button', { name: '生成完整报告（500 积分）' }).click();
    await page.getByRole('dialog', { name: '完整运营策略报告' })
      .getByRole('button', { name: '生成完整报告（500 积分）' }).click();
    await browserExpect(page.getByRole('group', { name: '确认扣费' })).toContainText('确认后将扣除 500 积分');
    expect(await page.evaluate(() => (window as unknown as { starts?: number }).starts ?? 0)).toBe(0);
    await page.getByRole('button', { name: '确认并扣 500 积分' }).click();
    expect(await page.evaluate(() => (window as unknown as { starts?: number }).starts)).toBe(1);
    expect(await page.evaluate(() => (window as unknown as { shortfallChoices: unknown[] }).shortfallChoices))
      .toEqual([{ cardId: 'shortfall-1', choice: 'generate' }]);
    expect(errors).toEqual([]);
  } finally { await page.close(); }
}, 30000);

it('removes an old charge confirmation while benchmark eligibility is being refreshed', async () => {
  const { page, errors } = await open({ report: { executionId: null, offer: 'start' } }, 1280, false);
  try {
    await page.getByRole('button', { name: '生成完整报告（500 积分）' }).click();
    await page.getByRole('dialog', { name: '完整运营策略报告' })
      .getByRole('button', { name: '生成完整报告（500 积分）' }).click();
    await browserExpect(page.getByRole('group', { name: '确认扣费' })).toBeVisible();
    await page.evaluate(() => (window as unknown as { setPreflightFetching: (value: boolean) => void }).setPreflightFetching(true));
    await browserExpect(page.getByText('正在确认对标条件…')).toBeVisible();
    await browserExpect(page.getByRole('group', { name: '确认扣费' })).toHaveCount(0);
    await browserExpect(page.getByRole('button', { name: /500/ })).toHaveCount(0);
    await page.evaluate(() => {
      const target = window as unknown as { setPreflightFetching: (value: boolean) => void; setPreflightData: (value: unknown) => void };
      target.setPreflightData({ canGenerate: false, qualified: 2, required: 3, rounds: 1, card: null });
      target.setPreflightFetching(false);
    });
    await browserExpect(page.getByRole('region', { name: '报告生成条件' })).toContainText('目前有 2 个合格对标');
    await browserExpect(page.getByRole('button', { name: /500/ })).toHaveCount(0);
    expect(await page.evaluate(() => (window as unknown as { starts?: number }).starts ?? 0)).toBe(0);
    expect(errors).toEqual([]);
  } finally { await page.close(); }
}, 30000);

it('a membership refusal opens the paywall with server prices, monthly by default, and pays the chosen plan by card', async () => {
  const { page, errors } = await open({});
  try {
    const dialog = page.getByTestId('report-paywall');
    await browserExpect(dialog).toBeVisible();
    await browserExpect(dialog).toContainText('你的运营策略报告，只差最后一步');
    await browserExpect(dialog).toContainText('$29 / 月起');
    await browserExpect(page.getByRole('radio', { name: /月付/ })).toBeChecked();
    await browserExpect(page.getByTestId('report-paywall-pay')).toContainText('生成我的完整报告 · $29');
    await browserExpect(page.getByTestId('report-paywall-renewal')).toHaveText('每月自动续费 $29，可随时在个人中心取消，取消后用到当期结束。');
    // Record W: a short refund line beside checkout, without the 7-day window (that stays in the FAQ and terms).
    await browserExpect(page.getByTestId('report-paywall-refund')).toHaveText('退款说明：从这次付款起，整个账户没有用过任何积分（包括之前的和赠送的积分）才可以申请退款；续费不退款。具体条件见《退款政策》。');
    // Owner copy rules: no credit-cost estimate, no model names, no 7-day refund promise, no countdown, no tax amount.
    const text = await dialog.innerText();
    expect(text).not.toMatch(/预计|消耗|模型|7 天|倒计时|首月 \$49|创始|税额/);

    await page.getByText('年付').click();
    await browserExpect(page.getByText('最高省 25%')).toBeVisible();
    await page.getByTestId('paywall-plan-gold').click();
    await browserExpect(page.getByTestId('paywall-plan-gold')).toContainText('比按月付 12 个月省 $207');
    await browserExpect(page.getByTestId('report-paywall-pay')).toContainText('$621');

    // Unticked terms: no purchase possible.
    await browserExpect(page.getByTestId('report-paywall-terms')).not.toBeChecked();
    await page.getByTestId('report-paywall-pay').click();
    await browserExpect(page.getByRole('alert')).toContainText('请先勾选同意《服务条款》和《退款政策》');
    await browserExpect(page.getByTestId('report-paywall-terms')).toBeFocused();
    expect(await checkouts(page)).toEqual([]);
    await page.getByTestId('report-paywall-terms').check();

    await page.evaluate(() => { Object.assign(window, { checkoutMode: 'hang' }); });
    await page.getByTestId('report-paywall-pay').click();
    await page.getByTestId('report-paywall-pay').click({ force: true });
    await browserExpect(page.getByTestId('report-paywall-pay')).toBeDisabled();
    await page.evaluate(() => { (window as unknown as { releaseCheckout: () => void }).releaseCheckout(); });
    await browserExpect(page).toHaveURL('https://checkout.stripe.com/c/pay/cs_test_1');
    expect(await checkouts(page)).toEqual([{ itemType: 'membership_plan', itemId: 'gold-plan', billingCycle: 'yearly', offer: 'standard',
      method: 'card', routingVersion: 7, acceptedTerms: true, termsVersion: 'terms-v3' }]);
    expect(errors).toEqual([]);
  } finally { await page.close(); }
}, 30000);

it('shows each card method with its own tax line and sends the mainland card when chosen', async () => {
  const { page, errors } = await open({});
  try {
    await browserExpect(page.getByTestId('report-paywall-method-card')).toContainText('国际银行卡');
    await browserExpect(page.getByTestId('report-paywall-tax')).toHaveText('税另计，结账时按所在地计算');
    await browserExpect(page.getByTestId('report-paywall-method-card_cn')).toContainText('仅限中国大陆用户');
    await page.getByTestId('report-paywall-method-card_cn').click();
    await browserExpect(page.getByTestId('report-paywall-tax')).toHaveText('不另收税');
    await page.getByTestId('report-paywall-terms').check();
    await page.getByTestId('report-paywall-pay').click();
    await browserExpect(page).toHaveURL(/checkout\.stripe\.com/);
    expect(await checkouts(page)).toMatchObject([{ method: 'card_cn', itemId: 'pro-plan', billingCycle: 'monthly' }]);
    expect(errors).toEqual([]);
  } finally { await page.close(); }
}, 30000);

it('shows both wallets alongside both cards when staging routes are enabled, and sends wallet checkout in Stripe test mode', async () => {
  const routes = { ...ROUTES, wechat_pay: { enabled: true, annualVerified: true }, alipay: { enabled: true, annualVerified: true } };
  const membership = { ...ENTRY, routes, checkoutMethods: ['card', 'card_cn', 'wechat_pay', 'alipay'] };
  const { page, errors } = await open({ membership });
  try {
    for (const [method, label] of [['card', '国际银行卡'], ['card_cn', '中国大陆银行卡'],
      ['wechat_pay', '微信支付'], ['alipay', '支付宝']] as const) {
      await browserExpect(page.getByTestId(`report-paywall-method-${method}`)).toContainText(label);
    }
    await page.getByTestId('report-paywall-method-wechat_pay').click();
    await browserExpect(page.getByTestId('report-paywall-tax')).toHaveText('不另收税');
    await browserExpect(page.getByTestId('report-paywall-renewal')).toHaveText('一次性付款，不自动续费。');
    await page.getByTestId('report-paywall-terms').check();
    await page.getByTestId('report-paywall-pay').click();
    await browserExpect(page).toHaveURL('https://checkout.stripe.com/c/pay/cs_test_1');
    expect(await checkouts(page)).toMatchObject([{ method: 'wechat_pay', itemId: 'pro-plan', billingCycle: 'monthly', routingVersion: 7 }]);
    expect(errors).toEqual([]);
  } finally { await page.close(); }
}, 30000);

it('disables yearly selection for wallet-only routes without annual verification and preserves monthly wallet checkout', async () => {
  const routes = { ...ROUTES, card: { enabled: false }, card_cn: { enabled: false },
    wechat_pay: { enabled: true, annualVerified: false }, alipay: { enabled: true, annualVerified: false } };
  const membership = { ...ENTRY, routes, checkoutMethods: ['wechat_pay', 'alipay'] };
  const { page, errors } = await open({ membership });
  try {
    const yearly = page.getByRole('radio', { name: /年付/ });
    await browserExpect(yearly).toBeDisabled();
    await browserExpect(page.getByTestId('report-paywall-method-wechat_pay')).toBeVisible();
    await page.getByTestId('report-paywall-method-wechat_pay').click();
    await page.getByTestId('report-paywall-terms').check();
    await page.getByTestId('report-paywall-pay').click();
    await browserExpect(page).toHaveURL('https://checkout.stripe.com/c/pay/cs_test_1');
    expect(await checkouts(page)).toMatchObject([{ method: 'wechat_pay', billingCycle: 'monthly' }]);
    expect(errors).toEqual([]);
  } finally { await page.close(); }
}, 30000);

it('shows no card entry until the server says checkout is ready and terms are published', async () => {
  for (const membership of [{ ...ENTRY, checkoutReady: false }, { ...ENTRY, termsVersion: null }]) {
    const { page, errors } = await open({ membership });
    try {
      await browserExpect(page.getByTestId('report-paywall-closed')).toHaveText('付款暂未开放，请稍后再来。');
      await browserExpect(page.getByTestId('report-paywall-pay')).toHaveCount(0);
      await browserExpect(page.getByTestId('report-paywall-terms')).toHaveCount(0);
      expect(errors).toEqual([]);
    } finally { await page.close(); }
  }
}, 30000);

it('keeps the pay button disabled when the plan is not ready to sell', async () => {
  const notReady = [plan('pro', 29, 279, false), plan('gold', 69, 621, false)];
  const { page, errors } = await open({ plans: notReady });
  try {
    await page.getByTestId('report-paywall-terms').check();
    await browserExpect(page.getByTestId('report-paywall-pay')).toBeDisabled();
    await browserExpect(page.getByText('这个方案暂不可购买，请稍后再试或换一个方案。')).toBeVisible();
    expect(await checkouts(page)).toEqual([]);
    expect(errors).toEqual([]);
  } finally { await page.close(); }
}, 20000);

it('refuses to follow a payment address that is not checkout.stripe.com', async () => {
  const { page, errors } = await open({ checkoutUrl: 'https://checkout.stripe.com.evil.test/pay' });
  try {
    await page.getByTestId('report-paywall-terms').check();
    await page.getByTestId('report-paywall-pay').click();
    await browserExpect(page.getByTestId('report-paywall-outcome')).toContainText('付款页面地址异常，已停止跳转');
    await browserExpect(page).toHaveURL('http://paywall.test/');
    await browserExpect(page.getByTestId('report-paywall-pay')).toBeDisabled();
    expect(errors).toEqual([]);
  } finally { await page.close(); }
}, 20000);

it('sends the user to billing records instead of buying again when the old payment page is gone', async () => {
  const { page, errors } = await open({ checkoutMode: 'recovery' });
  try {
    await page.getByTestId('report-paywall-terms').check();
    await page.getByTestId('report-paywall-pay').click();
    await browserExpect(page.getByTestId('report-paywall-outcome')).toContainText('请不要重新下单，稍后到个人中心的账单记录查看');
    await browserExpect(page).toHaveURL('http://paywall.test/');
    await browserExpect(page.getByTestId('report-paywall-pay')).toBeDisabled();
    expect(await checkouts(page)).toHaveLength(1);
    expect(errors).toEqual([]);
  } finally { await page.close(); }
}, 20000);

it('shows business refusals in the server words and outages as one generic line', async () => {
  const cases: Array<[string, string, string]> = [
    ['PRECONDITION_FAILED', '你已有生效中的会员，不能重复购买。会员到期前无需再次付款。', '你已有生效中的会员，不能重复购买。会员到期前无需再次付款。'],
    ['CONFLICT', '你有一笔付款还在处理中，请先完成它，或等它超时关闭后再试。', '你有一笔付款还在处理中，请先完成它，或等它超时关闭后再试。'],
    ['FORBIDDEN', '账号已停用或正在注销，不能购买。', '账号已停用或正在注销，不能购买。'],
    ['BAD_REQUEST', '这个优惠不适用于所选套餐，请刷新页面后重试。', '这个优惠不适用于所选套餐，请刷新页面后重试。'],
    ['TOO_MANY_REQUESTS', 'Too many', '下单太频繁了，请稍等一分钟再试。'],
    ['SERVICE_UNAVAILABLE', 'internal reason', '暂时无法创建付款，请稍后查看原订单状态'],
  ];
  for (const [code, message, shown] of cases) {
    const { page, errors } = await open({ checkoutMode: 'error', checkoutError: { code, message } });
    try {
      await page.getByTestId('report-paywall-terms').check();
      await page.getByTestId('report-paywall-pay').click();
      await browserExpect(page.getByRole('alert')).toHaveText(shown);
      await browserExpect(page.getByTestId('report-paywall-pay')).toBeEnabled();
      expect(errors).toEqual([]);
    } finally { await page.close(); }
  }
}, 60000);

it('offers Gold at $49 for the first month when eligible, and switches to the standard price after a refusal', async () => {
  const { page, errors } = await open({ membership: { ...ENTRY, goldFirstMonthEligible: true }, checkoutMode: 'error',
    checkoutError: { code: 'PRECONDITION_FAILED', message: 'Gold 首月优惠仅限首次购买 Gold 的账号，你的账号不符合条件。' } });
  try {
    await page.getByTestId('paywall-plan-gold').click();
    await browserExpect(page.getByTestId('paywall-plan-gold')).toContainText('$49首月');
    await browserExpect(page.getByTestId('paywall-plan-gold')).toContainText('之后每月 $69');
    await browserExpect(page.getByTestId('report-paywall-renewal')).toHaveText('首月 $49，之后每月自动续费 $69，可随时在个人中心取消，取消后用到当期结束。');
    await page.getByTestId('report-paywall-terms').check();
    await page.getByTestId('report-paywall-pay').click();
    await browserExpect(page.getByRole('alert')).toContainText('Gold 首月优惠仅限首次购买 Gold 的账号');
    await page.getByRole('button', { name: '改按标准价购买' }).click();
    await browserExpect(page.getByTestId('report-paywall-pay')).toContainText('$69');
    await browserExpect(page.getByRole('alert')).toHaveCount(0);
    await page.evaluate(() => { Object.assign(window, { checkoutMode: 'open' }); });
    await page.getByTestId('report-paywall-pay').click();
    await browserExpect(page).toHaveURL(/checkout\.stripe\.com/);
    const sent = await checkouts(page) as Array<{ offer: string; itemId: string }>;
    expect(sent.map(item => [item.itemId, item.offer])).toEqual([['gold-plan', 'gold_first30'], ['gold-plan', 'standard']]);
    expect(errors).toEqual([]);
  } finally { await page.close(); }
}, 30000);

it('shows only the switched-on card: mainland only hides the international card, and the reverse', async () => {
  const onlyCn = { ...ENTRY, routes: { ...ROUTES, card: { enabled: false } } };
  const { page, errors } = await open({ membership: onlyCn });
  try {
    await browserExpect(page.getByTestId('report-paywall-method-card_cn')).toBeVisible();
    await browserExpect(page.getByTestId('report-paywall-method-card')).toHaveCount(0);
    await browserExpect(page.getByTestId('report-paywall-tax')).toHaveText('不另收税');
    await page.getByTestId('report-paywall-terms').check();
    await page.getByTestId('report-paywall-pay').click();
    await browserExpect(page).toHaveURL(/checkout\.stripe\.com/);
    expect(await checkouts(page)).toMatchObject([{ method: 'card_cn' }]);
    expect(errors).toEqual([]);
  } finally { await page.close(); }
  const onlyCard = { ...ENTRY, routes: { ...ROUTES, card_cn: { enabled: false } } };
  const second = await open({ membership: onlyCard });
  try {
    await browserExpect(second.page.getByTestId('report-paywall-method-card')).toBeVisible();
    await browserExpect(second.page.getByTestId('report-paywall-method-card_cn')).toHaveCount(0);
    expect(second.errors).toEqual([]);
  } finally { await second.page.close(); }
}, 30000);

it('falls back to a calm message when the catalog cannot be read, and closes back to the page', async () => {
  const { page, errors } = await open({ plansFail: true });
  try {
    await browserExpect(page.getByText('暂时读不到会员方案，请稍后再试。', { exact: false })).toBeVisible();
    await browserExpect(page.getByTestId('report-paywall-pay')).toHaveCount(0);
    await page.getByRole('button', { name: '先不开通' }).click();
    await browserExpect(page.getByTestId('report-paywall')).toHaveCount(0);
    expect(errors).toEqual([]);
  } finally { await page.close(); }
}, 20000);

it('fits a phone screen without horizontal scrolling', async () => {
  const { page, errors } = await open({}, 375);
  try {
    await browserExpect(page.getByTestId('report-paywall')).toBeVisible();
    await page.getByTestId('report-paywall-method-card_cn').scrollIntoViewIfNeeded();
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
    expect(overflow).toBeLessThanOrEqual(0);
    // The card methods, terms and pay button stay inside the phone width.
    for (const id of ['report-paywall-method-card', 'report-paywall-method-card_cn', 'report-paywall-terms', 'report-paywall-pay']) {
      const box = (await page.getByTestId(id).boundingBox())!;
      expect(box.x).toBeGreaterThanOrEqual(0);
      expect(box.x + box.width).toBeLessThanOrEqual(375);
    }
    expect(errors).toEqual([]);
  } finally { await page.close(); }
}, 20000);

it('without a membership refusal the normal report dialog opens, not the paywall', async () => {
  const { page, errors } = await open({ report: { executionId: null, refusal: null, offer: 'start' } });
  try {
    await browserExpect(page.getByRole('dialog', { name: '完整运营策略报告' })).toBeVisible();
    await browserExpect(page.getByTestId('report-paywall')).toHaveCount(0);
    expect(errors).toEqual([]);
  } finally { await page.close(); }
}, 20000);

it('hides the pay button when a catalog refetch failed, even with older prices still cached', async () => {
  const { page, errors } = await open({ plansFail: true, stalePlans: PLANS });
  try {
    await browserExpect(page.getByText('暂时读不到会员方案，请稍后再试。', { exact: false })).toBeVisible();
    await browserExpect(page.getByTestId('report-paywall-pay')).toHaveCount(0);
    expect(await checkouts(page)).toEqual([]);
    expect(errors).toEqual([]);
  } finally { await page.close(); }
}, 20000);

it('a round whose Skill cannot write a report gets the plain refusal, never the paywall', async () => {
  // #755: the server checks report support before membership, so this round answers REPORT_MANIFEST_REQUIRED.
  const { page, errors } = await open({ report: { executionId: null,
    refusal: { text: '这个定位流程暂时不支持生成完整报告。' } } });
  try {
    await browserExpect(page.getByRole('dialog', { name: '完整运营策略报告' })).toContainText('这个定位流程暂时不支持生成完整报告。');
    await browserExpect(page.getByTestId('report-paywall')).toHaveCount(0);
    expect(await checkouts(page)).toEqual([]);
    expect(errors).toEqual([]);
  } finally { await page.close(); }
}, 20000);

it('does not promise follower-count stages the report does not use', async () => {
  const { page, errors } = await open({});
  try {
    const text = await page.getByTestId('report-paywall').innerText();
    expect(text).toContain('满足什么条件再进入下一步');
    expect(text).not.toMatch(/粉丝到多少|粉丝量/);
    expect(errors).toEqual([]);
  } finally { await page.close(); }
}, 20000);

it('coming back to the page after a membership refusal shows the paywall again without a new start', async () => {
  // A fresh page load (e.g. browser back from checkout): no refusal in memory, only this tab's flag.
  const { page, errors } = await open({ sessionFlag: true, entitlements: { level: 'free' },
    report: { executionId: null, refusal: null, offer: 'start' } });
  try {
    await browserExpect(page.getByTestId('report-paywall')).toBeVisible();
    expect(await page.evaluate('window.starts ?? 0')).toBe(0);
    expect(errors).toEqual([]);
  } finally { await page.close(); }
}, 20000);

it('drops the remembered paywall once the server reports a paid member', async () => {
  const { page, errors } = await open({ sessionFlag: true, entitlements: { level: 'pro' },
    report: { executionId: null, refusal: null, offer: 'start' } });
  try {
    await browserExpect(page.getByRole('dialog', { name: '完整运营策略报告' })).toBeVisible();
    await browserExpect(page.getByTestId('report-paywall')).toHaveCount(0);
    expect(await page.evaluate(() => sessionStorage.getItem('opc-report-paywall:d:r'))).toBeNull();
    expect(errors).toEqual([]);
  } finally { await page.close(); }
}, 20000);

it('remembers a membership refusal in this tab, and never reads membership without one', async () => {
  const { page, errors } = await open({});
  try {
    await browserExpect(page.getByTestId('report-paywall')).toBeVisible();
    expect(await page.evaluate(() => sessionStorage.getItem('opc-report-paywall:d:r'))).toBe('membership');
    await page.close();
    const second = await open({ report: { executionId: null, refusal: null, offer: 'start' } });
    expect(await second.page.evaluate('window.entitlementReads ?? 0')).toBe(0);
    await browserExpect(second.page.getByTestId('report-paywall')).toHaveCount(0);
    expect([...errors, ...second.errors]).toEqual([]);
    await second.page.close();
  } finally { if (!page.isClosed()) await page.close(); }
}, 30000);

it('keeps the remembered paywall while only a cached paid level is known', async () => {
  // A cached `pro` from before an expiry, while the fresh read is still running: must not clear the flag.
  const { page, errors } = await open({ sessionFlag: true, entitlements: { level: 'pro' }, entitlementsFresh: false,
    report: { executionId: null, refusal: null, offer: 'start' } });
  try {
    await browserExpect(page.getByTestId('report-paywall')).toBeVisible();
    expect(await page.evaluate(() => sessionStorage.getItem('opc-report-paywall:d:r'))).toBe('membership');
    expect(await page.evaluate('window.starts ?? 0')).toBe(0);
    expect(errors).toEqual([]);
  } finally { await page.close(); }
}, 20000);

it('with founder seats left, Gold yearly is the $496 founder price with the real seats and the founder offer', async () => {
  const { page, errors } = await open({ membership: WITH_SEATS });
  try {
    await page.getByText('年付').click();
    await browserExpect(page.getByText('最高省 40%')).toBeVisible();
    await page.getByTestId('paywall-plan-gold').click();
    await browserExpect(page.getByTestId('paywall-plan-gold')).toContainText('$496');
    await browserExpect(page.getByTestId('paywall-plan-gold')).toContainText('创始会员 · 比按月付 12 个月省 $332');
    await browserExpect(page.getByTestId('paywall-founder-seats')).toContainText('还剩 13 个名额（共 50 个）');
    await browserExpect(page.getByTestId('report-paywall-renewal')).toHaveText(/首年 \$496，之后每年自动续费 \$496/);
    await browserExpect(page.getByTestId('report-paywall-fineprint')).toContainText('创始会员终身 6 折续费（只要连续续费不中断）');
    // The benefit itself never hard-codes a future amount (item 51); only the renewal line states today's charge.
    await browserExpect(page.getByTestId('report-paywall-fineprint')).not.toContainText('$');
    // Only the server's seat count: no countdown or timer copy.
    expect(await page.getByTestId('report-paywall').innerText()).not.toMatch(/倒计时|分钟内|今天截止|社群|徽章/);
    await page.getByTestId('report-paywall-terms').check();
    await page.getByTestId('report-paywall-pay').click();
    await browserExpect(page).toHaveURL(/checkout\.stripe\.com/);
    expect(await checkouts(page)).toMatchObject([{ itemId: 'gold-plan', billingCycle: 'yearly', offer: 'founder' }]);
    expect(errors).toEqual([]);
  } finally { await page.close(); }
}, 30000);

it('with no founder seats, Gold yearly is the $621 standard price and nothing mentions founders', async () => {
  const { page, errors } = await open({});
  try {
    await page.getByText('年付').click();
    await browserExpect(page.getByText('最高省 25%')).toBeVisible();
    await page.getByTestId('paywall-plan-gold').click();
    await browserExpect(page.getByTestId('report-paywall-pay')).toContainText('$621');
    await browserExpect(page.getByTestId('paywall-founder-seats')).toHaveCount(0);
    expect(await page.getByTestId('report-paywall').innerText()).not.toContain('创始');
    await page.getByTestId('report-paywall-terms').check();
    await page.getByTestId('report-paywall-pay').click();
    await browserExpect(page).toHaveURL(/checkout\.stripe\.com/);
    expect(await checkouts(page)).toMatchObject([{ itemId: 'gold-plan', billingCycle: 'yearly', offer: 'standard' }]);
    expect(errors).toEqual([]);
  } finally { await page.close(); }
}, 30000);

it('when the last founder seat goes during checkout, it drops to $621, says so, and only charges after a new click', async () => {
  const { page, errors } = await open({ membership: WITH_SEATS, checkoutMode: 'error',
    checkoutError: { code: 'CONFLICT', message: '创始会员名额已售完。' } });
  try {
    await page.getByText('年付').click();
    await page.getByTestId('paywall-plan-gold').click();
    await page.getByTestId('report-paywall-terms').check();
    await page.getByTestId('report-paywall-pay').click();
    await browserExpect(page.getByTestId('report-paywall-notice')).toHaveText('创始会员名额刚刚售完，已改回 Gold 年付标准价，请看清价格后再付款。');
    await browserExpect(page.getByTestId('report-paywall-pay')).toContainText('$621');
    await browserExpect(page.getByText('最高省 25%')).toBeVisible();
    await browserExpect(page.getByTestId('paywall-founder-seats')).toHaveCount(0);
    await browserExpect(page).toHaveURL('http://paywall.test/');
    await page.evaluate(() => { Object.assign(window, { checkoutMode: 'open' }); });
    await page.getByTestId('report-paywall-pay').click();
    await browserExpect(page).toHaveURL(/checkout\.stripe\.com/);
    expect((await checkouts(page) as Array<{ offer: string }>).map(item => item.offer)).toEqual(['founder', 'standard']);
    expect(errors).toEqual([]);
  } finally { await page.close(); }
}, 30000);

it('lets a former founder buy Gold yearly at the standard price after the founder price is refused', async () => {
  const { page, errors } = await open({ membership: WITH_SEATS, checkoutMode: 'error',
    checkoutError: { code: 'PRECONDITION_FAILED', message: '你已购买过创始会员，请通过创始会员续费入口操作。' } });
  try {
    await page.getByText('年付').click();
    await page.getByTestId('paywall-plan-gold').click();
    await page.getByTestId('report-paywall-terms').check();
    await page.getByTestId('report-paywall-pay').click();
    await browserExpect(page.getByRole('alert')).toContainText('你已购买过创始会员');
    await page.getByRole('button', { name: '改按标准价购买' }).click();
    await browserExpect(page.getByTestId('report-paywall-pay')).toContainText('$621');
    await browserExpect(page.getByTestId('paywall-founder-seats')).toHaveCount(0);
    await page.evaluate(() => { Object.assign(window, { checkoutMode: 'open' }); });
    await page.getByTestId('report-paywall-pay').click();
    await browserExpect(page).toHaveURL(/checkout\.stripe\.com/);
    expect((await checkouts(page) as Array<{ offer: string }>).map(item => item.offer)).toEqual(['founder', 'standard']);
    expect(errors).toEqual([]);
  } finally { await page.close(); }
}, 30000);

it('explains a subscription with an unsuccessful payment, and points to a support ticket (#937)', async () => {
  const matrix = { currentLevel: 'free', entries: ['pro-plan', 'gold-plan'].map(planId => ({ planId, billingCycle: 'monthly',
    allowed: false, action: 'resolvePaymentIssue', reasonCode: 'PAYMENT_ATTENTION_REQUIRED', safeMessage: '' })) };
  const { page, errors } = await open({ matrix });
  try {
    await page.getByTestId('report-paywall-terms').check();
    await browserExpect(page.getByTestId('report-paywall-pay')).toBeDisabled();
    await browserExpect(page.getByText(/你还有一个付款没有成功的订阅/)).toBeVisible();
    const ticket = page.getByTestId('report-paywall-support-ticket');
    await browserExpect(ticket).toHaveText('提交工单');
    await browserExpect(ticket).toHaveAttribute('href', '/app/profile?tab=tickets');
    expect(await checkouts(page)).toEqual([]);
    expect(errors).toEqual([]);
  } finally { await page.close(); }
}, 30000);

it('shows no support link without an unsuccessful old subscription', async () => {
  const { page, errors } = await open({});
  try {
    await browserExpect(page.getByTestId('report-paywall-pay')).toBeVisible();
    await browserExpect(page.getByTestId('report-paywall-support-ticket')).toHaveCount(0);
    expect(errors).toEqual([]);
  } finally { await page.close(); }
}, 30000);

it('shows the founder seats only with yearly billing, never next to a monthly Gold price', async () => {
  const { page, errors } = await open({ membership: { ...WITH_SEATS, goldFirstMonthEligible: true } });
  try {
    await page.getByTestId('paywall-plan-gold').click();
    await browserExpect(page.getByTestId('report-paywall-pay')).toContainText('$49');
    await browserExpect(page.getByTestId('paywall-founder-seats')).toHaveCount(0);
    await page.getByText('年付').click();
    await browserExpect(page.getByTestId('paywall-founder-seats')).toContainText('还剩 13 个名额');
    expect(errors).toEqual([]);
  } finally { await page.close(); }
}, 30000);

it('offers the Waffo hosted page as a one-time membership purchase without inventing Alipay', async () => {
  const url = 'https://pancake.waffo.ai/store/test-store/checkout/cs_123?test=true';
  const {page,errors} = await open({membership:{...ENTRY,purchaseChannel:'waffo',checkoutMethods:['card']},checkoutUrl:url});
  try {
    await browserExpect(page.getByTestId('report-paywall-method-card')).toContainText('Waffo 结账页');
    await browserExpect(page.getByTestId('report-paywall-method-alipay')).toHaveCount(0);
    await browserExpect(page.getByTestId('report-paywall-renewal')).toHaveText(CHECKOUT_COPY.waffoMembershipOneTime);
    await browserExpect(page.getByTestId('report-paywall-tax')).toHaveText('不另收税');
    await page.getByTestId('report-paywall-terms').check();
    await page.getByTestId('report-paywall-pay').click();
    await browserExpect(page).toHaveURL(url);
    expect(await checkouts(page)).toHaveLength(1);
    expect(errors).toEqual([]);
  } finally {await page.close();}
},30000);
