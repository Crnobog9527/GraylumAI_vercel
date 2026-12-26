/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
import { describe, expect, it } from "vitest";
import { STOPPED_NOTICE } from "./stop-reply";
import {
  readReportRecord, REPORT_DISABLED_NOTICE, REPORT_EMPTY_NOTICE, REPORT_INCOMPLETE_NOTICE, REPORT_INTRO, REPORT_STOPPED_NOTICE,
  REPORT_TRUNCATED_NOTICE, REPORT_UNCONFIRMED_NOTICE, reportCanStart, reportProgressing, reportRecordKey,
  reportResultRefusal, reportStartRefusal, reportView, writeReportRecord, type ReportStatus,
  generationOffer, reportActionLabel, reportFeeText, nextRequestId, REPORT_ALREADY_EXISTS_NOTICE, shownExecution,
} from "./report-gen";

const id = "11111111-2222-4333-8444-555555555555";
const status = (fields: Partial<ReportStatus>): ReportStatus =>
  ({ executionId: id, state: "completed", cursor: 1, epoch: 0, body: "## A\nx", completeness: "complete", candidate: true, ...fields });

describe("reportStartRefusal", () => {
  it.each([
    "REPORT_MEMBERSHIP_REQUIRED", "REPORT_ENTITLEMENTS_UNAVAILABLE", "REPORT_SOURCE_CONFLICT", "REPORT_CONFIRMATION_REQUIRED",
    "REPORT_MANIFEST_REQUIRED", "REPORT_PAYG_REQUIRED", "REPORT_FACTS_TOO_LARGE", "OPC_CAPTURE_PENDING", "REPORT_BENCHMARKS_REQUIRED",
  ])("maps %s to fixed Chinese text without credits, models or admins", code => {
    const { text } = reportStartRefusal(new Error(code));
    expect(text).not.toBe(REPORT_UNCONFIRMED_NOTICE);
    expect(text).toMatch(/[一-鿿]/);
    expect(text).not.toMatch(/积分|credit|管理员|配置|Claude|Sonnet|GPT|Gemini|模型/i);
  });
  it("offers membership only for the membership refusal", () => {
    expect(reportStartRefusal(new Error("REPORT_MEMBERSHIP_REQUIRED")).membership).toBe(true);
    expect(reportStartRefusal(new Error("REPORT_ENTITLEMENTS_UNAVAILABLE")).membership).toBeUndefined();
    // A round whose Skill has no report manifest is refused before membership (#755): never a paywall.
    expect(reportStartRefusal(new Error("REPORT_MANIFEST_REQUIRED"))).toEqual({ text: "这个定位流程暂时不支持生成完整报告。" });
  });
  it("hides the entry when the switch turned off", () => {
    expect(reportStartRefusal(new Error("REPORT_DISABLED"))).toEqual({ text: REPORT_DISABLED_NOTICE, hideEntry: true });
  });
  it.each([new Error("REPORT_UNAVAILABLE"), new Error("fetch failed"), "x", null])("never shows server text (%s)", cause => {
    expect(reportStartRefusal(cause)).toEqual({ text: REPORT_UNCONFIRMED_NOTICE });
  });
  it("keeps the intro free of predicted cost", () => {
    expect(REPORT_INTRO).not.toMatch(/积分|费|标价/);
  });
});

describe("reportView", () => {
  it("shows a complete candidate as the report", () => {
    expect(reportView(status({}))).toEqual({ kind: "report", body: "## A\nx", notices: [], candidate: true });
  });
  it("shows a length_limit report with the truncation notice and never as a candidate", () => {
    expect(reportView(status({ completeness: "length_limit", candidate: false })))
      .toEqual({ kind: "report", body: "## A\nx", notices: [REPORT_TRUNCATED_NOTICE], candidate: false });
    // A malformed status claiming candidacy for a truncated body still is not one.
    expect(reportView(status({ completeness: "length_limit", candidate: true }))).toMatchObject({ candidate: false });
  });
  it("marks a complete body that failed structure validation", () => {
    expect(reportView(status({ candidate: false }))).toMatchObject({ notices: [REPORT_INCOMPLETE_NOTICE], candidate: false });
  });
  it("keeps a stopped report readable and not final", () => {
    expect(reportView(status({ state: "completed", completeness: "stopped", candidate: false })))
      .toMatchObject({ notices: [STOPPED_NOTICE, REPORT_STOPPED_NOTICE], candidate: false });
  });
  it.each(["waiting_credits", "waiting_resume"])("hands %s to the PAYG notices", state => {
    expect(reportView(status({ state, body: null, completeness: null, candidate: false }))).toEqual({ kind: "waiting" });
  });
  it.each(["prepared", "running", "stopping", "interrupted", "cost_pending"])("%s is still progressing", state => {
    const view = reportView(status({ state, body: null, completeness: null, candidate: false }));
    expect(view.kind).toBe("progress");
    expect(reportProgressing({ state })).toBe(true);
  });
  it.each(["completed", "cancelled"])("%s without a body has no report and allows a new request", state => {
    const saved = status({ state, body: null, completeness: null, candidate: false });
    expect(reportView(saved)).toEqual({ kind: "empty", notice: REPORT_EMPTY_NOTICE });
    expect(reportCanStart(saved)).toBe(true);
  });
  it("never offers a new paid request over a saved or running report", () => {
    expect(reportCanStart(status({}))).toBe(false);
    // A cut-off report had its fixed price refunded (0295): a new paid request is offered again.
    expect(reportCanStart(status({ completeness: "length_limit", candidate: false }))).toBe(true);
    expect(reportCanStart(status({ state: "running", body: null }))).toBe(false);
    expect(reportCanStart(status({ state: "waiting_credits", body: null }))).toBe(false);
    expect(reportCanStart(null)).toBe(true);
  });
});

describe("report record", () => {
  const memory = () => {
    const values = new Map<string, string>();
    return { getItem: (k: string) => values.get(k) ?? null, setItem: (k: string, v: string) => void values.set(k, v),
      removeItem: (k: string) => void values.delete(k) };
  };
  it("is keyed by draft and round, so a revised round starts fresh", () => {
    expect(reportRecordKey("d", "r1")).not.toBe(reportRecordKey("d", "r2"));
  });
  it("round-trips the retained request and execution", () => {
    const storage = memory(), key = reportRecordKey("d", "r");
    writeReportRecord(storage, key, { requestId: id });
    expect(readReportRecord(storage, key)).toEqual({ requestId: id });
    writeReportRecord(storage, key, { requestId: id, executionId: id });
    expect(readReportRecord(storage, key)).toEqual({ requestId: id, executionId: id });
  });
  it.each(["not json", "null", '{"requestId":"x"}', '{"executionId":"' + id + '"}'])("ignores a malformed record %s", raw => {
    const storage = memory();
    storage.setItem("k", raw);
    expect(readReportRecord(storage, "k")).toBeNull();
  });
  it("drops a malformed executionId but keeps the request", () => {
    const storage = memory();
    storage.setItem("k", JSON.stringify({ requestId: id, executionId: "nope" }));
    expect(readReportRecord(storage, "k")).toEqual({ requestId: id });
  });
  it("survives unusable storage", () => {
    const broken = { getItem: () => { throw new Error("denied"); }, setItem: () => { throw new Error("full"); }, removeItem: () => undefined };
    expect(readReportRecord(broken, "k")).toBeNull();
    expect(() => writeReportRecord(broken, "k", { requestId: id })).not.toThrow();
    expect(readReportRecord(null, "k")).toBeNull();
  });
});

describe("reportResultRefusal", () => {
  it("turns a lapsed membership on resume into the membership prompt", () => {
    expect(reportResultRefusal({ state: "cancelled", code: "REPORT_MEMBERSHIP_REQUIRED" })).toMatchObject({ membership: true });
  });
  it.each(["REPORT_ENTITLEMENTS_UNAVAILABLE", "REPORT_SOURCE_CONFLICT"])("explains %s", code => {
    expect(reportResultRefusal({ code })?.text).toBe(reportStartRefusal(new Error(code)).text);
  });
  it.each([{ code: "RUNTIME_WAITING_CREDITS" }, { state: "completed" }, null, "x"])("ignores %j", result => {
    expect(reportResultRefusal(result)).toBeNull();
  });
});

describe("restoring and offering", () => {
  const other = "99999999-2222-4333-8444-555555555555";
  const at = (executionId: string | null) => ({ kind: "known", executionId }) as const;
  it("takes the server's report over a missing or stale local pointer", () => {
    expect(shownExecution(null, at(id), null)).toBe(id);
    expect(shownExecution(null, at(id), { requestId: other, executionId: other })).toBe(id);
    expect(shownExecution(null, at(null), { requestId: other, executionId: other })).toBeNull();
    expect(shownExecution(null, { kind: "failed" }, { requestId: other, executionId: other })).toBe(other);
    expect(shownExecution(null, { kind: "pending" }, null)).toBeNull();
  });
  it("keeps a just-started report against the page read until the read names it", () => {
    const pin = { executionId: other };
    expect(shownExecution(pin, at(id), null)).toBe(other);
    expect(shownExecution(pin, { kind: "pending" }, null)).toBe(other);
  });
  const known = { kind: "known", executionId: null } as const;
  it("offers a first start only for a round the server shows without a report", () => {
    expect(generationOffer({ canGenerate: true, working: false, server: known, executionId: null, status: null })).toBe("start");
    for (const server of [{ kind: "pending" }, { kind: "failed" }] as const)
      expect(generationOffer({ canGenerate: true, working: false, server, executionId: null, status: null })).toBeNull();
    expect(generationOffer({ canGenerate: false, working: false, server: known, executionId: null, status: null })).toBeNull();
    expect(generationOffer({ canGenerate: true, working: true, server: known, executionId: null, status: null })).toBeNull();
  });
  it.each([
    ["a saved report", status({})],
    ["a running report", status({ state: "running", body: null })], ["a report waiting for credits", status({ state: "waiting_credits", body: null })],
    ["a delivered free diagnosis whose text could not be read", status({ body: null, restricted: true, diagnosis: null })],
    ["a status still loading", null], ["a status of another execution", status({ executionId: other, body: null, state: "cancelled" })],
  ])("never offers a paid start over %s", (_name, saved) => {
    expect(generationOffer({ canGenerate: true, working: false, server: { kind: "known", executionId: id }, executionId: id, status: saved }))
      .toBeNull();
  });
  it("offers a new request only after the round's last report ended without a complete report", () => {
    const empty = status({ state: "cancelled", body: null, completeness: null, candidate: false });
    const cut = status({ completeness: "length_limit", candidate: false });
    for (const ended of [empty, cut])
      expect(generationOffer({ canGenerate: true, working: false, server: { kind: "known", executionId: id }, executionId: id, status: ended }))
        .toBe("restart");
  });
  it("names the fixed price on the button and says what the report cost (0295)", () => {
    expect(reportActionLabel("生成完整报告", 500)).toBe("生成完整报告（500 积分）");
    expect(reportActionLabel("重新生成", 1200)).toBe("重新生成（1,200 积分）");
    expect(reportActionLabel("生成完整报告", null)).toBe("生成完整报告");
    expect(reportFeeText({ credits: 500, state: "charged", chargedCredits: 500 })).toBe("本次报告扣了 500 积分。");
    expect(reportFeeText({ credits: 500, state: "charged", chargedCredits: 189 })).toBe("本次报告扣了 189 积分。");
    expect(reportFeeText({ credits: 500, state: "refunded", chargedCredits: 0 })).toMatch(/^没有生成出完整报告，500 积分已全额退回。/);
    expect(reportFeeText({ credits: 500, state: "held", chargedCredits: null })).toBeNull();
    expect(reportFeeText(null)).toBeNull();
    expect(reportStartRefusal(new Error("REPORT_CREDITS")).text).toBe("可用积分不够，报告没有开始生成。充值后再试。");
  });
});

describe("one report per round", () => {
  it("opens the existing report when the server refuses a second one", () => {
    expect(reportStartRefusal(new Error("REPORT_ALREADY_EXISTS"))).toEqual({ text: REPORT_ALREADY_EXISTS_NOTICE, opened: true });
    expect(REPORT_ALREADY_EXISTS_NOTICE).not.toMatch(/积分|模型|管理员/);
  });
  it("resends a pending request on 重新生成 until the server answers with an execution", () => {
    const mint = () => "22222222-2222-4333-8444-555555555555";
    // The restart's admission answer was lost: only its requestId was kept.
    expect(nextRequestId({ requestId: id }, mint)).toBe(id);
    // Clicked again and lost again: still the same request.
    expect(nextRequestId({ requestId: id }, mint)).toBe(id);
    // The server answered with an execution (which later ended empty): only now a new request.
    expect(nextRequestId({ requestId: id, executionId: id }, mint)).toBe(mint());
    expect(nextRequestId(null, mint)).toBe(mint());
  });
});

// #716 2026-10-20: a reload while the report was written left it behind a closed dialog until the page was reopened.
describe("reportReadyAfter", async () => {
  const { reportReadyAfter, reportUnfinished } = await import("./report-gen");
  it("counts writing, settling and waiting for credits as unfinished", () => {
    for (const state of ["prepared", "running", "interrupted", "stopping", "cost_pending", "waiting_credits", "waiting_resume"])
      expect(reportUnfinished(status({ state, body: null }))).toBe(true);
    for (const state of ["completed", "cancelled"]) expect(reportUnfinished(status({ state }))).toBe(false);
    expect(reportUnfinished(null)).toBe(false);
  });
  it("signals a completion once after polling or streaming, never for an old or incomplete report", () => {
    const running = status({ state: "running", body: null, completeness: null });
    for (const first of [reportReadyAfter(null, id, null), reportReadyAfter(null, undefined, running)]) {
      expect(first).toEqual({ observed: id, ready: false });
      expect(reportReadyAfter(id, undefined, status({ executionId: "old" })).ready).toBe(false);
      expect(reportReadyAfter(id, undefined, status({ candidate: false, completeness: "length_limit" })).ready).toBe(false);
      expect(reportReadyAfter(id, undefined, status({ state: "cancelled", body: null, candidate: false })).ready).toBe(false);
      const done = reportReadyAfter(first.observed, undefined, status({}));
      expect(done).toEqual({ observed: null, ready: true });
      expect(reportReadyAfter(done.observed, undefined, status({})).ready).toBe(false);
    }
  });
});

it("reports exhausted free capacity and changed quotes before and after admission", () => {
  for (const code of ["REPORT_DAILY_LIMIT", "REPORT_PRICE_CHANGED"]) {
    expect(reportResultRefusal({ code })).toEqual(reportStartRefusal(new Error(code)));
    expect(reportResultRefusal({ code })?.text).toMatch(/名额已满|价格刚刚调整/);
  }
});
