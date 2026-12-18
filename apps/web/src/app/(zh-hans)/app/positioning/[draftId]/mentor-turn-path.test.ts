/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
import { describe, expect, it, vi } from "vitest";
import { STREAM_INTERRUPTED } from "./mentor-turn";
import { envelopeWithExecution, isRefusedBeforeAdmission, parseStepEnvelope } from "./mentor-turn";
import { envelopeExecution } from "./step-recovery";
import { benchmarkPlacement, releaseResumedRequests, mentorContinueBody, mentorTurnBody, mentorTurnEvents, readTurnView, stepOpened, turnHistory, TurnRefused } from "./mentor-turn-path";

const view = (messages: unknown[], activeTurn: unknown = null) => ({ activeTurn, lastTurn: null, messages, calls: [] }) as never;
const reply = (seq: number, turnId: number, stepId = "s1") => ({ seq, role: "assistant", turnId, content: JSON.stringify({ format: "agent-turn.v1", message: "好", card: null, stepId }) });

describe("mentor on the turn path", () => {
  it("turns saved exchanges into executions and bindings, and the running turn into the active one", () => {
    const history = turnHistory(view([{ seq: 1, role: "user", turnId: 4, content: "我做健身" }, reply(2, 4)],
      { turnId: 5, kind: "mentor", state: "running", pauseReason: null, openedAt: "", updatedAt: "" }));
    expect(history.turns).toEqual([{ executionId: "turn:4", stepId: "s1", questionId: null, kind: "mentor" }]);
    expect(history.executions.map(e => [e.executionId, e.state, e.input])).toEqual([["turn:4", "completed", "我做健身"], ["turn:5", "running", null]]);
    expect(history.activeExecution).toBe("turn:5");
  });
  it("BILL-ACTUAL: continues a cut reply on its step; the continuation is a reply with no message of the user's", () => {
    const ids = { sessionId: "s", moduleId: "m", stepId: "s1" };
    expect(mentorContinueBody(4, ids, "r")).toEqual({ kind: "mentor", ...ids, requestId: "r", text: "继续", organizeAfter: false, continueOf: 4 });
    const history = turnHistory(view([{ seq: 1, role: "user", turnId: 4, content: "我做健身" }, reply(2, 4), reply(3, 6)]));
    expect(history.executions.map(e => [e.executionId, e.input])).toEqual([["turn:4", "我做健身"], ["turn:6", null]]);
    expect(history.turns.map(turn => [turn.stepId, turn.kind])).toEqual([["s1", "mentor"], ["s1", "mentor"]]);
  });
  it("names the request each saved exchange answered and the one a resumed turn continued (review of #2095)", () => {
    const own = "6f1c2b3a-1111-4222-8333-444455556666", root = "7a2d3c4b-2222-4333-8444-555566667777";
    const history = turnHistory(view([{ seq: 1, role: "user", turnId: 9, content: "我做健身", requestId: own, rootRequestId: root },
      { ...reply(2, 9), requestId: own }, reply(4, 10)]));
    expect(history.executions[0]!.requestIds).toEqual([own, root]);
    expect(Object.hasOwn(history.executions[1]!, "requestIds")).toBe(false);
  });
  it("carries the steps a reply kept onto its execution, so a reload shows them; a reply without any carries none", () => {
    const steps = [{ id: "method", tool: "load_skill", state: "done", label: "选定位方向" }];
    const history = turnHistory(view([{ ...reply(2, 4), steps }, reply(4, 6)]));
    expect(history.executions[0]!.steps).toEqual(steps);
    expect(Object.hasOwn(history.executions[1]!, "steps")).toBe(false);
  });
  it("binds a reply to its round; a reply saved without one still reads", () => {
    const withRound = { seq: 2, role: "assistant", turnId: 4, content: JSON.stringify({ message: "好", stepId: "s1", roundId: "r1" }) };
    expect(turnHistory(view([withRound])).turns).toEqual([{ executionId: "turn:4", stepId: "s1", roundId: "r1", questionId: null, kind: "mentor" }]);
    expect(Object.hasOwn(turnHistory(view([reply(2, 4)])).turns[0]!, "roundId")).toBe(false);
  });
  it("a new round opens its step: an older round's turn does not count, this round's and a roundless one do", () => {
    const turn = (roundId?: string) => ({ stepId: "s1", kind: "mentor", ...(roundId ? { roundId } : {}) });
    expect(stepOpened([turn("old")], "s1", "new")).toBe(false);
    expect(stepOpened([turn("new")], "s1", "new")).toBe(true);
    expect(stepOpened([turn()], "s1", "new")).toBe(true);
    expect(stepOpened([turn("new")], "s2", "new")).toBe(false);
  });
  it("names an answered card by the message it answered, and carries the refresh grant", () => {
    const history = turnHistory(view([reply(2, 4)]));
    const body = mentorTurnBody({ draftId: "d", stepId: "s1", purpose: "mentor", requestId: "r", input: "选A", organizeAfter: true,
      answerSource: { executionId: "turn:4", optionIndex: 1 }, researchRefreshId: "g" }, { sessionId: "x", moduleId: "m" }, history);
    expect(body).toMatchObject({ kind: "mentor", text: "选A", organizeAfter: true, answer: { sourceSeq: 2, optionIndex: 1 }, researchRefreshId: "g" });
  });
  it("streams text with code-point offsets and ends on the result", async () => {
    const seen = [];
    for await (const event of mentorTurnEvents({}, async (_body, onEvent) => {
      onEvent({ type: "opened", turnId: 7, reservedCredits: 1, replay: false });
      onEvent({ type: "text", delta: "好😀" }); onEvent({ type: "text", delta: "的" });
      const last = { type: "result", turnId: 7, body: "x", chargedCredits: 1, settlement: "done" } as const;
      onEvent(last); return { state: "finished", last };
    })) seen.push(event);
    expect(seen).toEqual([{ type: "admitted", executionId: "turn:7" }, { type: "textDelta", text: "好😀", offset: 0, rev: 1 },
      { type: "textDelta", text: "的", offset: 2, rev: 1 }, { type: "result", result: { state: "completed", executionId: "turn:7" } }]);
  });
  it("passes the tool steps of the turn on to the page", async () => {
    const seen = [];
    const step = { type: "step", id: "1", tool: "research", state: "running", detail: "早起" } as const;
    for await (const event of mentorTurnEvents({}, async (_body, onEvent) => {
      onEvent({ type: "opened", turnId: 7, reservedCredits: 1, replay: false }); onEvent(step);
      const last = { type: "result", turnId: 7, body: "x", chargedCredits: 1, settlement: "done" } as const;
      onEvent(last); return { state: "finished", last };
    })) seen.push(event);
    expect(seen).toContainEqual(step);
  });
  it("a refusal carries its notice; a dropped stream is the page's interrupted case", async () => {
    const drain = async (opener: Parameters<typeof mentorTurnEvents>[1]) => { for await (const _ of mentorTurnEvents({}, opener)) void _; };
    await expect(drain(async () => ({ state: "refused", code: "TURN_INSUFFICIENT_CREDITS", status: 200 }))).rejects.toBeInstanceOf(TurnRefused);
    await expect(drain(async () => ({ state: "lost" }))).rejects.toThrow(STREAM_INTERRUPTED);
  });
  it("keeps the calls of every page: a later page never drops an earlier reply's rows", async () => {
    const call = (turnId: number) => ({ turnId, seq: 2, toolName: "web_search", status: "ok", usage: {}, q: 100, multiplier: "6", arguments: null });
    const full = Array.from({ length: 50 }, (_, i) => ({ seq: i + 1, role: "user", turnId: 1, content: "" }));
    const fetcher = vi.fn(async (url: string) => new Response(JSON.stringify(url.endsWith("afterSeq=0")
      ? { activeTurn: null, lastTurn: null, messages: full, calls: [call(1)] } : { activeTurn: null, lastTurn: null, messages: [], calls: [] })));
    expect((await readTurnView("s", fetcher as never))?.calls.map(c => c.turnId)).toEqual([1]);
  });
  it("keeps a turn id in the retained request, and recovery finds the saved reply by it", () => {
    const raw = JSON.stringify({ request: { draftId: "d", stepId: "s1", purpose: "mentor", requestId: "r1", input: "我做健身" } });
    const kept = envelopeWithExecution(raw, "r1", "turn:4");
    expect(kept).not.toBeNull();
    expect(parseStepEnvelope(kept!)?.executionId).toBe("turn:4");
    expect(envelopeWithExecution(raw, "r1", "turn:abc")).toBeNull();
    const history = turnHistory(view([{ seq: 1, role: "user", turnId: 4, content: "我做健身" }, reply(2, 4)]));
    expect(envelopeExecution(history as never, parseStepEnvelope(kept!)!)?.executionId).toBe("turn:4");
  });
  it("a refusal before admission releases the retained request; one after admission does not", () => {
    const refused = new TurnRefused("TURN_INPUT_TOO_LARGE", "太长", true);
    expect(isRefusedBeforeAdmission(refused, false)).toBe(true);
    expect(isRefusedBeforeAdmission(refused, true)).toBe(false);
    expect(isRefusedBeforeAdmission(new TurnRefused("TURN_FAILED", "未完成", false), false)).toBe(false);
  });
  it("releases the request record of a turn that was continued, and only that one", () => {
    const store = new Map<string, string>();
    const storage = { getItem: (key: string) => store.get(key) ?? null, removeItem: (key: string) => void store.delete(key),
      key: (index: number) => [...store.keys()][index] ?? null, get length() { return store.size; } };
    const request = (requestId: string) => ({ draftId: "d", stepId: "s1", purpose: "mentor", requestId, input: "x" });
    store.set("opc-step:d:s1", JSON.stringify({ request: request("r1"), executionId: "turn:4" }));
    store.set("opc-step:d:s2", JSON.stringify({ request: request("r2"), executionId: "turn:9" }));
    expect(releaseResumedRequests(storage, "d", "turn:4")).toBe(1);
    expect([...store.keys()]).toEqual(["opc-step:d:s2"]);
  });
  it("a refused read is an answer (nothing to show, nothing to read again); a failed one is read again", async () => {
    const status = (code: number) => vi.fn(async () => new Response("{}", { status: code })) as never;
    expect(await readTurnView("s", status(403))).toMatchObject({ messages: [], calls: [], activeTurn: null });
    expect(await readTurnView("s", status(503))).toBeNull();
    expect(await readTurnView("s", vi.fn(async () => { throw new Error("network"); }) as never)).toBeNull();
  });
  it("reads every page of saved messages", async () => {
    const page = (from: number, n: number) => Array.from({ length: n }, (_, i) => ({ seq: from + i, role: "user", turnId: 1, content: "" }));
    const fetcher = vi.fn(async (url: string) => new Response(JSON.stringify(view(url.endsWith("afterSeq=0") ? page(1, 50) : page(51, 3)))));
    expect((await readTurnView("s", fetcher as never))?.messages).toHaveLength(53);
  });
});

it("keeps the table at its first completed account lookup across reloads and later replies", () => {
  const turns = [4, 6, 7, 8].map(id => ({ executionId: "turn:" + id }));
  const calls = [2, 6, 7].map(turnId => ({ turnId, toolName: "benchmark_fetch", status: "ok" }));
  expect(benchmarkPlacement(turns, calls)).toBe("turn:6");
  expect(benchmarkPlacement(turns, [{ ...calls[1]!, toolName: "benchmark_discover" }])).toBeUndefined();
  expect(benchmarkPlacement(turns, [{ ...calls[1]!, status: "unusable" }])).toBeUndefined();
});
