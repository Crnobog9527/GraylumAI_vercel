/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
import { describe, expect, it } from "vitest";
import {
  benchmarkLabel, cellSourceNumbers, cellText, formatCount, formatFrequency, formatLastUpdate, formatRate, numberSources,
} from "../benchmark-table-model";
import { callCredits, creditAmount, DATA_SOURCE_NOTE, describeCall, MISSING_TEXT } from "../research-model";
import {
  buildCandidateSubmission, buildKeywordSubmission, cardErrorText, initialKeywordDraft, keywordProblem,
} from "../selection-card-model";
import { formatEvidenceTime, publicLink } from "../evidence-list";
import { describeRequest } from "../research-model";
import { refreshErrorText } from "../refresh-button";
import { chargeText, searchSubtotal } from "../search-charges";
import { toEvidenceEntries, toSearchCharges } from "../research-api";
import { CALLS, CANDIDATE_CARD, CHARGES, FOLLOW_UP_CARD, KEYWORD_CARD, NOW, ROWS } from "./fixtures";

describe("describeCall", () => {
  const views = CALLS.map(describeCall);

  it("says 对标数据暂时取不到 when the supplier itself could not serve the call, and keeps 没有取到数据 for an empty answer (round 13)", () => {
    const failed = CALLS.find(call => call.state === "failed")!;
    expect(describeCall({ ...failed, unavailable: true })).toMatchObject({ state: "missing", detail: "对标数据暂时取不到，请稍后再试。" });
    expect(describeCall(failed)).toMatchObject({ state: "missing", detail: "这次没有取到数据。" });
  });

  it("maps the four stream states to 成功 / 这次没查到 / 待核 and 正在搜", () => {
    expect(views.map(view => view.state)).toEqual(["success", "success", "pending", "missing", "running"]);
  });

  it("says what was searched and which kind of data, without suppliers, routes or costs", () => {
    expect(views[0]).toMatchObject({ query: "小红书 职场穿搭 博主 2026", line: "网页搜索", detail: null });
    expect(views[1]).toMatchObject({ line: "抖音 · 关键词作品" });
    expect(views[2]).toMatchObject({ line: "抖音 · 近期作品", detail: "这次没有拿到确定结果，正在核对。" });
    expect(views[3]).toMatchObject({ line: "B 站 · 粉丝数", detail: "这次没有取到数据。" });
    const shown = JSON.stringify(views);
    for (const word of ["tikhub", "parallel", "firecrawl", "TikHub", "Parallel", "Firecrawl", "美元", "积分", "$"]) {
      expect(shown).not.toContain(word);
    }
  });

  it("rounds a call's high-precision credits to at most 2 decimals for display", () => {
    expect(creditAmount("1.5999999999")).toBe("1.6");
    expect(creditAmount("0.30")).toBe("0.3");
    expect(creditAmount("0.004")).toBe("<0.01");
    expect(creditAmount("12")).toBe("12");
    expect(creditAmount("abc")).toBeNull();
    // Rounded on the decimal text: a float would make 1.005 into 1 and 0.285 into 0.28.
    expect(creditAmount("1.005")).toBe("1.01");
    expect(creditAmount("0.285")).toBe("0.29");
    expect(creditAmount("0.0049999")).toBe("<0.01");
    expect(creditAmount("0.005")).toBe("0.01");
    expect(creditAmount("0.05")).toBe("0.05");
    expect(creditAmount("9.999")).toBe("10");
    expect(creditAmount("0.000")).toBe("0");
    for (const bad of ["", "-1", "1.", ".5", "1e3", " 1"]) expect(creditAmount(bad)).toBeNull();
    // The step list (turn 6640's web_fetch) and the credit record's search lines use the same rounding.
    expect(callCredits({ state: "succeeded", credits: "1.5999999999" })).toBe("1.6 积分");
    expect(callCredits({ state: "succeeded", credits: "0.004" })).toBe("<0.01 积分");
    expect(callCredits({ state: "succeeded", credits: "abc" })).toBeNull();
    expect(chargeText({ callId: "x", tool: "web_fetch", args: { url: "https://example.com" }, settlement: "tool_usage",
      userCredits: "1.5999999999" })).toBe("1.6 积分");
    expect(chargeText({ callId: "y", tool: "web_fetch", args: {}, settlement: "tool_usage", userCredits: "0.004" })).toBe("<0.01 积分");
    expect(chargeText({ callId: "z", tool: "web_fetch", args: {}, settlement: "tool_usage", userCredits: "abc" })).toBe("已计费");
  });

  it("shows the user's settled credits of a finished call only", () => {
    expect(callCredits({ state: "succeeded", credits: "0.30" })).toBe("0.3 积分");
    expect(callCredits({ state: "failed", credits: "2" })).toBe("2 积分");
    expect(callCredits({ state: "running", credits: "1" })).toBeNull();
    expect(callCredits({ state: "succeeded", credits: "0.000" })).toBeNull();
    expect(callCredits({ state: "succeeded", credits: null })).toBeNull();
    expect(callCredits({ state: "succeeded", credits: "-1" })).toBeNull();
    expect(describeCall({ ...CALLS[0]!, credits: "1.50" }).credits).toBe("1.5 积分");
  });

  it("uses the Owner-approved source sentence", () => {
    expect(DATA_SOURCE_NOTE).toBe("AI 教练通过数据接口，直接抓取对标账号在社交媒体平台上的真实公开数据。");
  });
});

describe("keyword card submission", () => {
  it("sends picks only, edits only when changed, additions last", () => {
    const draft = { ...initialKeywordDraft(KEYWORD_CARD), selected: ["k1", "k3"], additions: [" 西装外套 "],
      texts: { k1: "职场穿搭", k2: "通勤穿搭", k3: "胶囊衣橱 搭配" } };
    expect(buildKeywordSubmission(KEYWORD_CARD, draft)).toEqual({ ok: true,
      submission: { selected: ["k1", "k3"], edits: { k3: "胶囊衣橱 搭配" }, additions: ["西装外套"] } });
  });

  it("refuses an empty, over-long, duplicate or over-limit list", () => {
    const base = initialKeywordDraft(KEYWORD_CARD);
    expect(buildKeywordSubmission(KEYWORD_CARD, { ...base, selected: [] })).toMatchObject({ ok: false });
    expect(buildKeywordSubmission(KEYWORD_CARD, { ...base, texts: { ...base.texts, k1: "长".repeat(41) } }))
      .toEqual({ ok: false, problem: "每个关键词最多 40 个字" });
    expect(buildKeywordSubmission(KEYWORD_CARD, { ...base, additions: ["职场穿搭"] })).toEqual({ ok: false, problem: "关键词有重复" });
    expect(buildKeywordSubmission(KEYWORD_CARD, { ...base, additions: ["a", "b", "c"] })).toEqual({ ok: false, problem: "最多 5 个关键词" });
    expect(keywordProblem("  ")).toBe("关键词不能为空");
  });
});

describe("candidate card submission", () => {
  it("needs at least the host minimum and never sends head references", () => {
    expect(buildCandidateSubmission(CANDIDATE_CARD, ["c1", "c2"])).toEqual({ ok: false, problem: "至少选 3 个" });
    expect(buildCandidateSubmission(CANDIDATE_CARD, ["c1", "c2", "h1"])).toEqual({ ok: false, problem: "至少选 3 个" });
    expect(buildCandidateSubmission(CANDIDATE_CARD, ["c3", "c1", "c2", "h1"])).toEqual({ ok: true, submission: { selected: ["c1", "c2", "c3"] } });
    expect(buildCandidateSubmission(CANDIDATE_CARD, ["c1", "c2", "c3", "c4", "c5", "c6"])).toEqual({ ok: false, problem: "最多选 5 个" });
  });

  it("follows the follow-up card's own minimum", () => {
    expect(buildCandidateSubmission(FOLLOW_UP_CARD, ["c6"])).toEqual({ ok: true, submission: { selected: ["c6"] } });
  });

  it("maps host error codes to plain sentences", () => {
    expect(cardErrorText("RESEARCH_CARD_ALREADY_CONFIRMED")).toBe("这张卡已经确认过了，不能再改。");
    expect(cardErrorText("SOMETHING_ELSE")).toBe("确认没有成功，请稍后再试。");
  });
});

describe("benchmark table", () => {
  it("formats numbers and shows missing values as missing, never 0", () => {
    expect([formatCount(9800), formatCount(38200), formatCount(126000), formatCount(2_350_000), formatCount(3.4e8)])
      .toEqual(["9,800", "3.8 万", "12.6 万", "235 万", "3.4 亿"]);
    expect([formatRate(0.0634), formatRate(0.112), formatFrequency(4.2), formatFrequency(2)]).toEqual(["6.34%", "11.2%", "每周 4.2 条", "每周 2 条"]);
    expect([formatCount(null), formatRate(null), formatFrequency(null), formatLastUpdate(null, NOW)]).toEqual(Array(4).fill(MISSING_TEXT));
    const youtube = { ...ROWS[0]!, platform: "youtube" as const, metrics: { ...ROWS[0]!.metrics, followers: { value: 18800, refs: ["d#1"] } } };
    expect(cellText(youtube, "followers", NOW)).toBe("约 1.88 万（YouTube 只公开约数）");
    expect(cellText({ ...youtube, platform: "tiktok" }, "followers", NOW)).toBe("1.9 万");
    expect(formatCount(0)).toBe("0");
    expect(formatLastUpdate("2026-10-13T10:00:00Z", NOW)).toBe("2026-10-13（1 天前）");
    // 20:30 UTC on 31 Oct is already 1 Nov east of UTC: the date is the UTC one whatever the viewer's zone.
    expect(formatLastUpdate("2026-10-31T20:30:00Z", NOW)).toContain("2026-10-31");
    expect(cellText(ROWS[1]!, "medianViews", NOW)).toBe(MISSING_TEXT);
  });

  it("never promotes a channel ID to the display name or the source label", () => {
    const account = "UC" + "x".repeat(22);
    const row = { ...ROWS[0]!, platform: "youtube" as const, account };
    expect(benchmarkLabel(row, 0)).toBe("频道 1（未获取名称）");
    expect(benchmarkLabel({ ...row, displayName: account }, 1)).toBe("频道 2（未获取名称）");
    expect(benchmarkLabel({ ...row, displayName: "@craft手作" }, 0)).toBe("@craft手作");
    expect(numberSources([row]).entries[0]?.account).toBe("YouTube 频道 1（未获取名称）");
    expect(benchmarkLabel({ ...row, displayName: account + " · 活跃度待核对" }, 2)).toBe("频道 3（未获取名称） · 活跃度待核对");
    expect(row.account).toBe(account);
  });

  it("numbers sources by evidence record in reading order; a missing cell cites nothing", () => {
    const { entries, numberOf } = numberSources(ROWS);
    expect(entries.slice(0, 3).map(entry => entry.evidenceId)).toEqual(["ev1", "ev2", "ev3"]);
    expect(cellSourceNumbers(ROWS[0]!, "medianViews", numberOf)).toEqual([2]);
    expect(cellSourceNumbers(ROWS[1]!, "medianViews", numberOf)).toEqual([]);
    expect(cellSourceNumbers(ROWS[1]!, "lastPublishedAt", numberOf)).toEqual([4]);
  });
});

describe("search charges and evidence", () => {
  it("shows an amount only for a paid search and says free otherwise", () => {
    expect(CHARGES.map(chargeText)).toEqual(["0.3 积分", "1.6 积分", "没取到数据，不收费", "结果待核，不收费", "不收费（这次没有拿到用量记录）"]);
  });

  it("links only plain public http(s) sources", () => {
    expect(publicLink("https://www.douyin.com/user/a")).toBe("https://www.douyin.com/user/a");
    expect(publicLink("javascript:alert(1)")).toBeNull();
    expect(publicLink("https://user:pw@example.com/")).toBeNull();
  });

  it("maps refresh errors to plain sentences", () => {
    expect(refreshErrorText(new Error("RESEARCH_REFRESH_INVALID"))).toBe("这个账号现在不能刷新，可能正在读取中，请稍后再试。");
    expect(refreshErrorText(new Error("boom"))).toBe("刷新没有成功，请稍后再试。");
  });
});

describe("server rows from research.toolCharges and research.evidence", () => {
  it("keeps attributed tool calls, passes settlement through and marks unsettled ones", () => {
    const charges = toSearchCharges([
      { callId: "a", toolName: "web_search", args: { query: "q" }, source: "tool_usage", credits: "0.25" },
      { callId: "b", toolName: null, args: null, source: "tool_usage", credits: "1" },
      { callId: "c", toolName: "web_fetch", args: null, source: null, credits: null },
    ]);
    expect(charges.map(charge => charge.callId)).toEqual(["a", "c"]);
    expect(charges.map(chargeText)).toEqual(["0.25 积分", "结算中"]);
  });

  it("rebuilds what a turn's subcall searched for from its own query and platform", () => {
    const charges = toSearchCharges([
      { callId: "a", toolName: "web_search", args: null, source: "tool_usage", credits: "6", query: "咖啡", platform: "web" },
      { callId: "b", toolName: "social_search", args: null, source: "tool_usage", credits: "1", query: "穿搭", platform: "douyin" },
      { callId: "c", toolName: "social_account", args: null, source: "tool_unknown", credits: null, query: "sample", platform: "douyin" },
      { callId: "d", toolName: "benchmark_fetch", args: null, source: "tool_usage", credits: "1", query: "aa_one", platform: "tiktok" },
      { callId: "e", toolName: "benchmark_discover", args: null, source: "tool_usage", credits: "1", query: "咖啡店", platform: "douyin",
        dataKind: "search" },
      { callId: "f", toolName: "benchmark_discover", args: null, source: "tool_usage", credits: "1", query: "acct_x", platform: "douyin",
        dataKind: "account_profile" },
      { callId: "g", toolName: "benchmark_discover", args: null, source: "tool_usage", credits: "1", query: "咖啡 对标", platform: "web",
        dataKind: "web_search" },
    ]);
    expect(charges.map(charge => describeRequest(charge.tool, charge.args)?.query)).toEqual(["咖啡", "穿搭", "sample", "aa_one", "咖啡店", "acct_x", "咖啡 对标"]);
    expect(charges.slice(4).map(charge => describeRequest(charge.tool, charge.args)?.line)).toEqual(
      expect.arrayContaining([expect.stringContaining("关键词作品"), expect.stringContaining("账号资料"), "网页搜索"]));
  });

  it("a discovery subcall that searched accounts is not worded as keyword posts", () => {
    const [charge] = toSearchCharges([{ callId: "h", toolName: "benchmark_discover", args: null, source: "tool_usage", credits: "1",
      query: "baby meal prep", platform: "tiktok", dataKind: "account_search" }]);
    expect(describeRequest(charge!.tool, charge!.args)).toEqual({ query: "baby meal prep", line: "TikTok · 搜索账号" });
  });

  it("maps evidence rows without inventing a route or a title", () => {
    const [entry, ...rest] = toEvidenceEntries([
      { operationId: "o1", toolName: "social_account", args: { platform: "douyin", account: "a" }, state: "succeeded",
        fetchedAt: "2026-10-16T00:00:00Z", itemCount: 3, truncated: null, sources: ["https://x.test/a"],
        sessionId: "s1", sessionTitle: null },
      { operationId: "o2", toolName: null, args: null, state: "failed", fetchedAt: null, itemCount: null, truncated: null,
        sources: [], sessionId: "s1", sessionTitle: "t" },
    ]);
    expect(rest).toEqual([]);
    expect(entry).toMatchObject({ evidenceId: "o1", truncated: false, conversationTitle: "未命名对话", sourceUrls: ["https://x.test/a"] });
    expect(entry).not.toHaveProperty("conversationHref");
  });
});

describe("review round 2", () => {
  it("shows evidence times in the viewer's time zone", () => {
    expect(formatEvidenceTime("2026-10-16T18:00:00Z", "Asia/Shanghai")).toBe("2026-10-17 02:00");
    expect(formatEvidenceTime("2026-10-16T18:00:00Z", "America/New_York")).toBe("2026-10-16 14:00");
    expect(formatEvidenceTime(null)).toBe("—");
  });

  it("does not repeat every selected account on each billed fetch", () => {
    const accounts = [{ platform: "douyin", account: "a" }, { platform: "douyin", account: "b" }];
    expect(describeRequest("benchmark_fetch", { accounts })?.query).toBe("选中的对标账号（共 2 个）");
    expect(describeRequest("benchmark_fetch", { accounts: accounts.slice(0, 1) })?.query).toBe("a");
  });
});

it("totals paid search amounts before rounding and waits for settlement", () => {
  const paid = { ...CHARGES[0]!, settlement: "tool_usage" as const, userCredits: "6" };
  expect(searchSubtotal(Array(9).fill(paid))).toBe("54");
  expect(searchSubtotal(Array(12).fill(paid))).toBe("72");
  expect(searchSubtotal(["0.004", "0.001"].map(userCredits => ({ ...paid, userCredits })))).toBe("0.01");
  expect(searchSubtotal([paid, { ...paid, settlement: null }])).toBeNull();
  expect(searchSubtotal([paid, { ...paid, userCredits: null }])).toBeNull();
  expect(searchSubtotal([paid, { ...paid, settlement: "tool_failed_charged" }])).toBe("6");
});
