/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
import { existsSync } from "node:fs";
import { createRequire } from "node:module";
import { fileURLToPath, pathToFileURL } from "node:url";
import { chromium, expect as ui, type Browser } from "@playwright/test";
import { afterAll, beforeAll, expect, it } from "vitest";

// RT-5 phase 2: what the positioning conversation mounts (the session's cards, the benchmark table and the live
// search rows of a turn) through the real tRPC client, against the `research.cards` / `research.confirmCard` /
// `research.benchmarks` shapes served by a fake API.
let browser: Browser;
let code: string;
let css: string;
const here = (path: string) => fileURLToPath(new URL(path, import.meta.url));
const entry = here("./__research_session_fixture__.js");
const SESSION = "22222222-2222-4222-8222-222222222222";
const KEYWORD_CARD = "33333333-3333-4333-8333-333333333333";
const CANDIDATE_CARD = "44444444-4444-4444-8444-444444444444";
const CONFIRMATION = "77777777-7777-4777-8777-777777777777";
const REFRESH = "99999999-9999-4999-8999-999999999999";

beforeAll(async () => {
  const require = createRequire(import.meta.url);
  const { build } = await import(pathToFileURL(createRequire(require.resolve("vitest/package.json")).resolve("vite")).href);
  const [client, session, list] = ["../../../trpc/client.ts", "../research-session.tsx", "../research-call-list.tsx"]
    .map(path => JSON.stringify(here(path)));
  const bundle = await build({ configFile: false, logLevel: "silent",
    define: { "process.env.NODE_ENV": JSON.stringify("development") },
    oxc: { jsx: { runtime: "automatic" } },
    resolve: { alias: { "@": here("../../../") } },
    plugins: [{ name: "research-session-fixture", enforce: "pre",
      resolveId(id: string) { if (id === entry) return id; },
      load(id: string) {
        if (id !== entry) return;
        return `import React from 'react'; import {createRoot} from 'react-dom/client';
          import {QueryClient,QueryClientProvider} from '@tanstack/react-query';
          import {httpLink} from '@trpc/client'; import {trpc} from ${client};
          import {ResearchSessionPanel,useResearchCalls} from ${session}; import {ResearchCallList} from ${list};
          const queryClient=new QueryClient({defaultOptions:{queries:{retry:false}}});
          const c=trpc.createClient({links:[httpLink({url:'http://research.test/api/trpc'})]});
          const e=React.createElement;
          window.sent=[];
          function Conversation(){
            const research=useResearchCalls(${JSON.stringify(SESSION)});
            const [settled,setSettled]=React.useState(0);
            const [busy,setBusy]=React.useState(Boolean(window.startBusy));
            const [shown,setShown]=React.useState(true);
            window.setBusy=setBusy;
            window.setShown=setShown;
            window.emit=event=>research.observe('exec-1',event);
            window.settle=()=>setSettled(value=>value+1);
            return e('main',{style:{maxWidth:760,margin:'0 auto',padding:16,display:'grid',gap:16}},
              e(ResearchCallList,{calls:research.of('exec-1')}),
              shown&&e(ResearchSessionPanel,{sessionId:${JSON.stringify(SESSION)},disabled:busy,settledTurns:settled,
                ...research.panel,onSend:(text,refreshId)=>{window.sent.push(refreshId?[text,refreshId]:text);}}));
          }
          createRoot(document.getElementById('root')).render(e(trpc.Provider,{client:c,queryClient},
            e(QueryClientProvider,{client:queryClient},e(Conversation))));`;
      } }],
    build: { write: false, minify: false, cssCodeSplit: false, lib: { entry, name: "ResearchSessionTest", formats: ["iife"] } },
  });
  const output = (Array.isArray(bundle) ? bundle[0].output : bundle.output) as Array<{ type: string; code?: string; source?: string; fileName: string }>;
  code = output.find(item => item.type === "chunk")!.code!;
  css = output.filter(item => item.fileName.endsWith(".css")).map(item => String(item.source)).join("\n");
  const chrome = "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
  browser = await chromium.launch({ executablePath: existsSync(chrome) ? chrome : undefined, headless: true });
}, 60000);
afterAll(async () => { await browser?.close(); }, 30000);

const option = (n: number) => ({ id: `c${n}`, platform: "douyin", account: `sample_${n}`, evidenceRef: `ev${n}#1`,
  label: `样例账号 ${n}`, selectable: true });
const benchmark = (account: string, extra: Record<string, unknown> = {}) => ({
  platform: "douyin", account, followers: 38200, medianViews: 52000, engagementRate: 0.0634, postsPerWeek: 4.2,
  lastPublishedAt: "2026-10-13T10:00:00Z", postsAnalyzed: 24, category: "imitable", qualified: true, excluded: null,
  fetchedAt: "2026-10-15T08:00:00Z",
  refs: { followers: [`${account}-op#1`], medianViews: [`${account}-op#2`], engagementRate: [`${account}-op#2`],
    postsPerWeek: [`${account}-op#2`], lastPublishedAt: [`${account}-op#2`] }, ...extra,
});

for (const width of [375, 1440]) {
  it(`confirms a card once, sends the choice on and shows the session's benchmark table at ${width}px`, async () => {
    const page = await browser.newPage({ viewport: { width, height: 1000 } });
    const errors: string[] = [];
    const calls: Array<{ method: string; path: string; input: unknown }> = [];
    let keywordsConfirmed = false;
    page.on("pageerror", error => errors.push(error.message));
    try {
      await page.route("**/*", async route => {
        const request = route.request();
        const url = new URL(request.url());
        if (url.pathname === "/") return route.fulfill({ contentType: "text/html", body: '<div id="root"></div>' });
        const raw = request.method() === "POST" ? request.postData() : url.searchParams.get("input");
        const input = raw ? JSON.parse(raw) : null;
        calls.push({ method: request.method(), path: url.pathname, input });
        let data: unknown = {};
        if (url.pathname.endsWith("/research.cards")) data = { items: [
          { cardId: KEYWORD_CARD, kind: "keywords", minSelect: 1, maxSelect: 5,
            options: [{ id: "k1", text: "职场穿搭" }, { id: "k2", text: "通勤穿搭" }],
            confirmationId: keywordsConfirmed ? CONFIRMATION : null, items: keywordsConfirmed ? ["职场穿搭"] : null },
          { cardId: CANDIDATE_CARD, kind: "candidates", minSelect: 3, maxSelect: 5,
            options: [option(1), option(2), option(3), { ...option(9), id: "h1", selectable: false }],
            confirmationId: "88888888-8888-4888-8888-888888888888",
            items: [1, 2, 3].map(n => ({ id: `c${n}`, platform: "douyin", account: `sample_${n}`, evidenceRef: `ev${n}#1` })) },
        ] };
        else if (url.pathname.endsWith("/research.confirmCard")) {
          keywordsConfirmed = true;
          data = { cardId: KEYWORD_CARD, confirmationId: CONFIRMATION, kind: "keywords", items: ["职场穿搭"] };
        } else if (url.pathname.endsWith("/research.createRefresh")) data = { refreshId: REFRESH };
        else if (url.pathname.endsWith("/research.benchmarks")) data = { items: [
          benchmark("sample_1"),
          benchmark("sample_2", { medianViews: null, engagementRate: null,
            refs: { followers: ["sample_2-op#1"], medianViews: [], engagementRate: [], postsPerWeek: ["sample_2-op#2"],
              lastPublishedAt: ["sample_2-op#2"] }, fetchedAt: "2026-10-16T09:30:00Z" }),
          benchmark("sample_head", { followers: 2_350_000, category: "head_reference", qualified: false }),
        ] };
        await route.fulfill({ contentType: "application/json", body: JSON.stringify({ result: { data } }) });
      });
      await page.goto("http://research.test/");
      await page.addStyleTag({ content: css });
      await page.addScriptTag({ content: code });

      // Cards: the confirmed candidate card is a read-only echo; the open keyword card is answered once.
      const keywords = page.getByRole("region", { name: "关键词选择" });
      await ui(keywords).toBeVisible({ timeout: 5000 });
      await ui(page.getByText("样例账号 3")).toBeVisible();
      await ui(page.getByText("sample_3")).toHaveCount(0);
      await ui(page.getByRole("button", { name: "确认选择" })).toHaveCount(0);
      await keywords.getByRole("checkbox", { name: "使用关键词 通勤穿搭" }).uncheck();
      await keywords.getByRole("button", { name: "确认关键词" }).click();
      await ui(page.getByRole("button", { name: "确认关键词" })).toHaveCount(0);
      const confirms = calls.filter(call => call.path.endsWith("/research.confirmCard"));
      expect(confirms).toEqual([{ method: "POST", path: "/api/trpc/research.confirmCard",
        input: { cardId: KEYWORD_CARD, selected: ["k1"] } }]);
      await ui.poll(() => page.evaluate(() => (window as unknown as { sent: string[] }).sent)).toEqual(["我确认了这些关键词：职场穿搭"]);
      // The stored cards are read again after the confirmation.
      await ui.poll(() => calls.filter(call => call.path.endsWith("/research.cards")).length).toBeGreaterThan(1);
      expect(calls.filter(call => call.path.endsWith("/research.cards")).map(call => call.input))
        .toContainEqual({ sessionId: SESSION });

      // Benchmark table: missing numbers stay missing, the report's minimum is spelled out.
      const table = page.getByRole("region", { name: "对标表" });
      await ui(table).toContainText("3 个账号 · 数据条件达标 2 个");
      await ui(table).toContainText("这次没查到");
      // #716: numeric eligibility is not a claim that the account's content suits this creator.
      await ui(table).not.toContainText("可以照着学");
      await ui(table).toContainText("内容主题是否适合你，仍需结合具体作品判断");
      await ui(table.locator("tr").filter({ hasText: "sample_2" })).toContainText("数据条件达标");
      await ui(table).toContainText("头部账号");
      await ui(table).toContainText("生成定位报告需要至少 3 个数据条件达标的对标账号，目前 2 个");
      await ui(table).toContainText("查询时间：");
      // Each number cites a source number; the missing ones cite none; sources are listed below the table.
      await ui(table.getByRole("list", { name: "数据来源" })).toContainText("[1]");
      await ui(table.locator("tr").filter({ hasText: "sample_2" }).locator("td").nth(1)).not.toContainText("[");
      // Refresh: one click asks the host for one grant, then the next mentor message carries it. While the grant is
      // being created, the other rows are already locked (a second click cannot make a second grant).
      await table.getByRole("button", { name: "刷新 sample_1 的数据" }).click();
      await ui(table.getByRole("button", { name: "刷新 sample_1 的数据" })).toContainText("已申请刷新");
      expect(calls.filter(item => item.path.endsWith("/research.createRefresh"))).toEqual([{ method: "POST",
        path: "/api/trpc/research.createRefresh", input: { sessionId: SESSION, platform: "douyin", account: "sample_1" } }]);
      expect(await page.evaluate(() => (window as unknown as { sent: unknown[] }).sent)).toEqual([
        "我确认了这些关键词：职场穿搭", ["请重新读取对标账号 抖音 sample_1 的最新数据", REFRESH]]);
      // One refresh at a time for the whole table: the other rows stay locked until the turn it started is over.
      const other = table.getByRole("button", { name: "刷新 sample_2 的数据" });
      await ui(other).toBeDisabled();
      await page.evaluate(() => (window as unknown as { setBusy: (value: boolean) => void }).setBusy(true));
      await ui(other).toBeDisabled();
      await page.evaluate(() => (window as unknown as { setBusy: (value: boolean) => void }).setBusy(false));
      await ui(other).toBeEnabled();

      // Live search rows of a turn: running, then settled with the user's credits.
      const before = calls.filter(call => call.path.endsWith("/research.benchmarks")).length;
      const call = { type: "research_call", callId: "call-1", toolName: "benchmark_fetch", args: {}, query: "sample_1",
        platform: "douyin", dataKind: "account_posts" };
      await page.evaluate(event => (window as unknown as { emit: (event: unknown) => void }).emit(event), { ...call, state: "running" });
      const rows = page.getByRole("list", { name: "搜索记录" });
      await ui(rows).toContainText("正在搜");
      await page.evaluate(event => (window as unknown as { emit: (event: unknown) => void }).emit(event),
        { ...call, state: "succeeded", evidenceId: "ev1", credits: "1.5999999999" });
      await ui(rows).toContainText("成功");
      // The server's high-precision decimal is rounded for the page (turn 6640 showed "扣 1.5999999999 积分").
      await ui(rows).toContainText("扣 1.6 积分");
      await ui(rows).not.toContainText("1.5999");
      // The row is committed only as the turn finishes: no re-read on the call's own event, one once the turn is saved.
      await page.waitForTimeout(300);
      expect(calls.filter(item => item.path.endsWith("/research.benchmarks")).length).toBe(before);
      const cardReads = calls.filter(item => item.path.endsWith("/research.cards")).length;
      await page.evaluate(() => (window as unknown as { settle: () => void }).settle());
      await ui.poll(() => calls.filter(item => item.path.endsWith("/research.benchmarks")).length).toBe(before + 1);
      await ui.poll(() => calls.filter(item => item.path.endsWith("/research.cards")).length).toBe(cardReads + 1);

      const text = await page.locator("main").innerText();
      for (const word of ["TikHub", "tikhub", "Parallel", "Firecrawl", "美元", "$"]) expect(text).not.toContain(word);
      expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(0);
      if (process.env.RESEARCH_SESSION_SHOTS)
        await page.screenshot({ path: `${process.env.RESEARCH_SESSION_SHOTS}/research-session-${width}.png`, fullPage: true });
      expect(errors).toEqual([]);
    } finally {
      await page.close();
    }
  }, 30000);
}

// BENCHMARK-SHORTFALL (0320, Owner 2026-10-20 choice B): after two searches with 1–2 qualified benchmarks the host's
// choice card is shown; the user answers once, the answer is sent on, and the table says the report notes the short sample.
const SHORTFALL_CARD = "55555555-5555-4555-8555-555555555555";
for (const width of [375, 1440]) {
  it(`answers the shortfall choice card once and says the report will note it at ${width}px`, async () => {
    const page = await browser.newPage({ viewport: { width, height: 1000 } });
    const errors: string[] = [];
    const calls: Array<{ path: string; input: unknown }> = [];
    let chosen: string | null = null;
    page.on("pageerror", error => errors.push(error.message));
    try {
      await page.route("**/*", async route => {
        const request = route.request();
        const url = new URL(request.url());
        if (url.pathname === "/") return route.fulfill({ contentType: "text/html", body: '<div id="root"></div>' });
        const raw = request.method() === "POST" ? request.postData() : url.searchParams.get("input");
        calls.push({ path: url.pathname, input: raw ? JSON.parse(raw) : null });
        const card = { cardId: SHORTFALL_CARD, required: 3, offeredQualified: 2, offeredRounds: 2, choice: chosen,
          confirmationId: chosen ? CONFIRMATION : null, chosenQualified: chosen ? 2 : null, chosenRounds: chosen ? 2 : null,
          chosenAt: chosen ? "2026-10-20T08:00:00Z" : null };
        let data: unknown = {};
        if (url.pathname.endsWith("/research.cards")) data = { items: [] };
        else if (url.pathname.endsWith("/research.benchmarks")) data = { items: [benchmark("sample_1"), benchmark("sample_2")] };
        else if (url.pathname.endsWith("/research.shortfall")) data = { rounds: 2, qualified: 2, card };
        else if (url.pathname.endsWith("/research.chooseShortfall")) {
          chosen = (JSON.parse(raw!) as { choice: string }).choice;
          data = { ...card, choice: chosen, confirmationId: CONFIRMATION, chosenQualified: 2, chosenRounds: 2,
            chosenAt: "2026-10-20T08:00:00Z" };
        }
        await route.fulfill({ contentType: "application/json", body: JSON.stringify({ result: { data } }) });
      });
      await page.goto("http://research.test/");
      await page.addStyleTag({ content: css });
      await page.addScriptTag({ content: code });

      const card = page.getByRole("region", { name: "对标不足时怎么办" });
      await ui(card).toBeVisible({ timeout: 5000 });
      await ui(card).toContainText("已经找了 2 轮，目前有 2 个数据条件达标的对标账号");
      // "Keep searching" is the recommended default; the other option names its limits, never a credit estimate.
      await ui(card.getByRole("radio", { name: /继续找对标（推荐）/ })).toBeChecked();
      await ui(card).toContainText("报告会注明对标样本不足");
      expect(await card.innerText()).not.toContain("积分");
      const table = page.getByRole("region", { name: "对标表" });
      await ui(table).toContainText("生成定位报告需要至少 3 个数据条件达标的对标账号，目前 2 个");
      await card.getByRole("radio", { name: /用现有 2 个对标先生成报告/ }).check();
      await card.getByRole("button", { name: "确认选择" }).click();
      await ui(page.getByRole("button", { name: "确认选择" })).toHaveCount(0);
      expect(calls.filter(call => call.path.endsWith("/research.chooseShortfall")).map(call => call.input))
        .toEqual([{ cardId: SHORTFALL_CARD, choice: "generate" }]);
      await ui.poll(() => page.evaluate(() => (window as unknown as { sent: string[] }).sent))
        .toEqual(["我选择先用现有的 2 个对标账号生成报告"]);
      await ui(page.getByRole("region", { name: "对标不足时怎么办" })).toContainText("用现有 2 个对标先生成报告");
      await ui(table).toContainText("你已选择用现有 2 个对标先生成报告，报告里会注明对标样本不足");
      expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(0);
      if (process.env.RESEARCH_SESSION_SHOTS)
        await page.screenshot({ path: `${process.env.RESEARCH_SESSION_SHOTS}/research-shortfall-${width}.png`, fullPage: true });
      expect(errors).toEqual([]);
    } finally {
      await page.close();
    }
  }, 30000);
}

// Batch 11-23-2 (#2039): the history lists a turn once its reply is saved, a moment before the turn's account fetch commits its
// benchmark row and shortfall card. The one read at that signal found neither, and nothing re-read until a page reload.
it("shows the shortfall card and the new benchmark row that were committed just after the turn settled, without a reload", async () => {
  const page = await browser.newPage({ viewport: { width: 1440, height: 1000 } });
  const errors: string[] = [];
  let committed = false;
  page.on("pageerror", error => errors.push(error.message));
  try {
    await page.route("**/*", async route => {
      const url = new URL(route.request().url());
      if (url.pathname === "/") return route.fulfill({ contentType: "text/html", body: '<div id="root"></div>' });
      let data: unknown = {};
      if (url.pathname.endsWith("/research.cards")) data = { items: [] };
      else if (url.pathname.endsWith("/research.benchmarks"))
        data = { items: committed ? [benchmark("sample_1"), benchmark("sample_2")] : [benchmark("sample_1")] };
      else if (url.pathname.endsWith("/research.shortfall")) data = { rounds: 2, qualified: committed ? 2 : 1,
        card: committed ? { cardId: SHORTFALL_CARD, required: 3, offeredQualified: 2, offeredRounds: 2, choice: null,
          confirmationId: null, chosenQualified: null, chosenRounds: null, chosenAt: null } : null };
      await route.fulfill({ contentType: "application/json", body: JSON.stringify({ result: { data } }) });
    });
    await page.goto("http://research.test/");
    await page.addStyleTag({ content: css });
    await page.addScriptTag({ content: code });
    const table = page.getByRole("region", { name: "对标表" });
    await ui(table).toBeVisible({ timeout: 5000 });
    await ui(page.getByRole("region", { name: "对标不足时怎么办" })).toHaveCount(0);
    // The turn is settled in history; its rows are committed a moment later.
    await page.evaluate(() => (window as unknown as { settle: () => void }).settle());
    await page.waitForTimeout(300);
    committed = true;
    await ui(page.getByRole("region", { name: "对标不足时怎么办" })).toBeVisible({ timeout: 8000 });
    await ui(page.getByRole("region", { name: "对标不足时怎么办" }).getByRole("radio", { name: /用现有 2 个对标先生成报告/ })).toBeVisible();
    await ui(page.locator("main")).toContainText("sample_2");
    expect(errors).toEqual([]);
  } finally {
    await page.close();
  }
}, 30000);

it("continues an unfinished discovery once for the user, not after a stop, and never again after the panel remounts", async () => {
  const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
  const errors: string[] = [];
  page.on("pageerror", error => errors.push(error.message));
  try {
    await page.route("**/*", async route => {
      const url = new URL(route.request().url());
      if (url.pathname === "/") return route.fulfill({ contentType: "text/html", body: '<div id="root"></div>' });
      await route.fulfill({ contentType: "application/json", body: JSON.stringify({ result: { data: { items: [] } } }) });
    });
    await page.goto("http://research.test/");
    await page.addScriptTag({ content: code });
    await page.waitForFunction(() => typeof (window as unknown as { emit?: unknown }).emit === "function");
    const sent = () => page.evaluate(() => (window as unknown as { sent: unknown[] }).sent);
    const emit = (event: unknown) => page.evaluate(value => (window as unknown as { emit: (e: unknown) => void }).emit(value), event);
    // A turn whose lookups ran out, then its normal end: sent once for the user.
    await page.evaluate(() => (window as unknown as { setBusy: (b: boolean) => void }).setBusy(true));
    await emit({ type: "research_continue", discoveryId: "d1" });
    await emit({ type: "result", result: { state: "completed", completeness: "complete" } });
    expect(await sent()).toEqual([]);
    await page.evaluate(() => (window as unknown as { setBusy: (b: boolean) => void }).setBusy(false));
    await page.waitForFunction(() => (window as unknown as { sent: unknown[] }).sent.length === 1);
    expect(await sent()).toEqual(["继续搜索对标账号"]);
    // Switching steps remounts the panel: the consumed signal is never sent again.
    await page.evaluate(() => (window as unknown as { setShown: (b: boolean) => void }).setShown(false));
    await page.evaluate(() => (window as unknown as { setShown: (b: boolean) => void }).setShown(true));
    await page.waitForTimeout(300);
    expect(await sent()).toEqual(["继续搜索对标账号"]);
    // A turn the user stopped never continues on its own.
    await emit({ type: "research_continue", discoveryId: "d1" });
    await emit({ type: "result", result: { state: "completed", stopped: true, completeness: "stopped" } });
    await page.waitForTimeout(300);
    expect(await sent()).toEqual(["继续搜索对标账号"]);
    expect(errors).toEqual([]);
  } finally {
    await page.close();
  }
}, 60000);

// A reload or a lost connection mid-round drops the stream's signal; the host's stored unfinished round (`research.unfinishedRound`)
// takes its place (#1308 staging 10-25: the page was reloaded while the round ran and the user was left to type "继续").
it("after a reload, continues the round the host stored once, never twice for one turn, and stops at the limit", async () => {
  const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
  const errors: string[] = [];
  page.on("pageerror", error => errors.push(error.message));
  try {
    let stored: unknown = { discoveryId: "d1", executionId: "exec-before-reload", replies: 2 };
    let release!: () => void;
    const gate = new Promise<void>(resolve => { release = resolve; });
    await page.route("**/*", async route => {
      const url = new URL(route.request().url());
      if (url.pathname === "/") return route.fulfill({ contentType: "text/html", body: '<div id="root"></div>' });
      if (url.pathname.endsWith("/research.unfinishedRound")) {
        await gate;
        return route.fulfill({ contentType: "application/json", body: JSON.stringify({ result: { data: stored } }) });
      }
      await route.fulfill({ contentType: "application/json", body: JSON.stringify({ result: { data: { items: [] } } }) });
    });
    await page.goto("http://research.test/");
    await page.addScriptTag({ content: code });
    await page.waitForFunction(() => typeof (window as unknown as { emit?: unknown }).emit === "function");
    const sent = () => page.evaluate(() => (window as unknown as { sent: unknown[] }).sent);
    const setBusy = (value: boolean) => page.evaluate(v => (window as unknown as { setBusy: (b: boolean) => void }).setBusy(v), value);
    // The reply that stopped the round is still being written: nothing is sent until the conversation takes a message.
    await setBusy(true);
    release();
    await page.waitForTimeout(400);
    expect(await sent()).toEqual([]);
    await setBusy(false);
    await page.waitForFunction(() => (window as unknown as { sent: unknown[] }).sent.length === 1);
    expect(await sent()).toEqual(["继续搜索对标账号"]);
    // The host counted two replies before the reload: the reply this sent is the third batch.
    await setBusy(true);
    await ui(page.getByText("正在扩大搜索，第 3 批")).toBeVisible();
    await setBusy(false);
    // Switching steps remounts the panel: the same turn is never sent again.
    await page.evaluate(() => (window as unknown as { setShown: (b: boolean) => void }).setShown(false));
    await page.evaluate(() => (window as unknown as { setShown: (b: boolean) => void }).setShown(true));
    await page.waitForTimeout(400);
    expect(await sent()).toEqual(["继续搜索对标账号"]);
    // The continuation's own turn ran out again: the host now names that turn, and it is sent once more.
    stored = { discoveryId: "d1", executionId: "exec-second", replies: 3 };
    await page.evaluate(() => (window as unknown as { settle: () => void }).settle());
    await page.waitForFunction(() => (window as unknown as { sent: unknown[] }).sent.length === 2);
    await page.waitForTimeout(400);
    expect(await sent()).toEqual(["继续搜索对标账号", "继续搜索对标账号"]);
    // The live signal and the stored round name the same turn: still once.
    stored = { discoveryId: "d2", executionId: "exec-1", replies: 2 };
    await page.evaluate(() => {
      const w = window as unknown as { emit: (e: unknown) => void; settle: () => void };
      w.emit({ type: "research_continue", discoveryId: "d2" });
      w.emit({ type: "result", result: { state: "completed", completeness: "complete" } });
      w.settle();
    });
    await page.waitForFunction(() => (window as unknown as { sent: unknown[] }).sent.length === 3);
    await page.waitForTimeout(500);
    expect(await sent()).toHaveLength(3);
    // A round already past the limit is not continued by reloading: the user replies "继续" themselves.
    stored = { discoveryId: "d3", executionId: "exec-late", replies: 7 };
    await page.evaluate(() => (window as unknown as { settle: () => void }).settle());
    await ui(page.getByText("已经自动接着搜了 6 次")).toBeVisible();
    await page.waitForTimeout(300);
    expect(await sent()).toHaveLength(3);
    // No stored round (or one the host no longer reports): nothing is sent.
    stored = null;
    await page.evaluate(() => (window as unknown as { settle: () => void }).settle());
    await page.waitForTimeout(400);
    expect(await sent()).toHaveLength(3);
    expect(errors).toEqual([]);
  } finally {
    await page.close();
  }
}, 60000);

// Review P1 (#1421): a stored round cached while the panel waited must not send once the host has moved on (the user said
// something else in another step): the page asks the host again right before it sends.
it("never sends a cached stored round the host no longer reports, and sends one it still reports", async () => {
  const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
  const errors: string[] = [];
  page.on("pageerror", error => errors.push(error.message));
  try {
    let stored: unknown = { discoveryId: "d1", executionId: "exec-cached", replies: 2 };
    await page.route("**/*", async route => {
      const url = new URL(route.request().url());
      if (url.pathname === "/") return route.fulfill({ contentType: "text/html", body: '<div id="root"></div>' });
      if (url.pathname.endsWith("/research.unfinishedRound")) {
        return route.fulfill({ contentType: "application/json", body: JSON.stringify({ result: { data: stored } }) });
      }
      await route.fulfill({ contentType: "application/json", body: JSON.stringify({ result: { data: { items: [] } } }) });
    });
    // The conversation is busy from the start, so the stored round is read and cached but cannot be sent yet.
    await page.addInitScript(() => { (window as unknown as { startBusy: boolean }).startBusy = true; });
    await page.goto("http://research.test/");
    await page.addScriptTag({ content: code });
    await page.waitForFunction(() => typeof (window as unknown as { emit?: unknown }).emit === "function");
    const sent = () => page.evaluate(() => (window as unknown as { sent: unknown[] }).sent);
    const setBusy = (value: boolean) => page.evaluate(v => (window as unknown as { setBusy: (b: boolean) => void }).setBusy(v), value);
    await page.waitForTimeout(500);
    // Meanwhile the user sent something else: the host no longer reports the round, but this page's cache still does.
    stored = null;
    await setBusy(false);
    await page.waitForTimeout(700);
    expect(await sent()).toEqual([]);
    // A round the host still reports is sent once, after asking again.
    stored = { discoveryId: "d1", executionId: "exec-live-now", replies: 2 };
    await page.evaluate(() => (window as unknown as { settle: () => void }).settle());
    await page.waitForFunction(() => (window as unknown as { sent: unknown[] }).sent.length === 1);
    await page.waitForTimeout(500);
    expect(await sent()).toEqual(["继续搜索对标账号"]);
    expect(errors).toEqual([]);
  } finally {
    await page.close();
  }
}, 60000);

// Review P2 (#1421): the confirmation read right before sending may still be in flight when the user leaves this step or page.
it("sends nothing once the panel is gone, even if the host's confirmation arrives afterwards", async () => {
  const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
  const errors: string[] = [];
  page.on("pageerror", error => errors.push(error.message));
  try {
    const stored = { discoveryId: "d1", executionId: "exec-leaving", replies: 2 };
    let hold: Promise<void> | null = null;
    let release!: () => void;
    await page.route("**/*", async route => {
      const url = new URL(route.request().url());
      if (url.pathname === "/") return route.fulfill({ contentType: "text/html", body: '<div id="root"></div>' });
      if (url.pathname.endsWith("/research.unfinishedRound")) {
        if (hold) await hold;
        return route.fulfill({ contentType: "application/json", body: JSON.stringify({ result: { data: stored } }) });
      }
      await route.fulfill({ contentType: "application/json", body: JSON.stringify({ result: { data: { items: [] } } }) });
    });
    await page.addInitScript(() => { (window as unknown as { startBusy: boolean }).startBusy = true; });
    await page.goto("http://research.test/");
    await page.addScriptTag({ content: code });
    await page.waitForFunction(() => typeof (window as unknown as { emit?: unknown }).emit === "function");
    const sent = () => page.evaluate(() => (window as unknown as { sent: unknown[] }).sent);
    const win = (name: "setBusy" | "setShown", value: boolean) =>
      page.evaluate(([n, v]) => (window as unknown as Record<string, (b: boolean) => void>)[n as string]!(v as boolean), [name, value] as const);
    await page.waitForTimeout(500); // the stored round is read and cached while the conversation is busy
    hold = new Promise<void>(resolve => { release = resolve; });
    await win("setBusy", false); // the panel now asks the host again before it sends: that answer is held back
    await page.waitForTimeout(300);
    await win("setShown", false); // the user leaves this step (the panel unmounts) before the answer arrives
    release();
    await page.waitForTimeout(700);
    expect(await sent()).toEqual([]);
    expect(errors).toEqual([]);
  } finally {
    await page.close();
  }
}, 60000);
