/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
import { describe, expect, it, vi } from "vitest";
import { admissionMessage } from "./admission-message";
import { TurnRefused } from "./mentor-turn-path";
import { endedTurnNotice, lastTurnFailure, lostTurnNotice, RESTORED_NOTE, restoreSentText, sentTurnState, TurnEnded } from "./failed-turn";

const read = (executions: string[], activeExecution: string | null = null, lastTurn: { turnId: number; failureCode: string | null } | null = null) =>
  ({ executions: executions.map(executionId => ({ executionId })), activeExecution, lastTurn });

const REQUEST = "6f1c2b3a-1111-4222-8333-444455556666", CONTINUED = "7a2d3c4b-2222-4333-8444-555566667777";
const sent = { executionId: "turn:7", requestId: REQUEST };

describe("a sent turn, read back (Owner 2026-12-07: a failed turn's message disappeared)", () => {
  it("is lost when it closed without a reply, saved when its reply is there, open while it runs or before it was admitted", () => {
    expect(sentTurnState(read(["turn:6"]), "turn:7")).toBe("lost");
    expect(sentTurnState(read(["turn:6", "turn:7"]), "turn:7")).toBe("saved");
    // Running, or paused for credits (the server's active turn): its retained request stays for 继续 / 重试.
    expect(sentTurnState(read(["turn:6"], "turn:7"), "turn:7")).toBe("open");
    // Never admitted, or the history could not be read: nothing is judged, the request stays retained.
    expect(sentTurnState(read(["turn:6"]), undefined)).toBe("open");
    expect(sentTurnState(undefined, "turn:7")).toBe("open");
    // An execution of the old path is not judged here.
    expect(sentTurnState(read([]), "6f1c2b3a-1111-4222-8333-444455556666")).toBe("open");
  });

  it("takes the failure code of the conversation's last turn only when it is this turn", () => {
    expect(lastTurnFailure({ turnId: 7, failureCode: "turn_provider_402" }, "turn:7")).toBe("TURN_PROVIDER_402");
    expect(lastTurnFailure({ turnId: 8, failureCode: "turn_provider_402" }, "turn:7")).toBeNull();
    expect(lastTurnFailure({ turnId: 7, failureCode: null }, "turn:7")).toBeNull();
    expect(lastTurnFailure(null, "turn:7")).toBeNull();
  });

  it("says plainly what happened and that the words are back; never a code, never 'refresh and read the result'", () => {
    expect(lostTurnNotice("TURN_PROVIDER_402")).toBe("模型服务暂时不可用，本轮已全额退回积分。" + RESTORED_NOTE);
    expect(lostTurnNotice("TURN_CALL_UNKNOWN")).toContain("模型回复中断");
    for (const code of ["TURN_SOMETHING_NEW", null]) {
      const text = lostTurnNotice(code);
      expect(text).toBe("这一轮没有完成，回复没有保存。" + RESTORED_NOTE);
      expect(text).not.toContain("代码");
      expect(text).not.toContain("请刷新");
    }
    // A host click (这一步先到这里) has no words to put back: the notice does not say it put any back.
    expect(lostTurnNotice("TURN_PROVIDER_402", false)).toBe("模型服务暂时不可用，本轮已全额退回积分。");
  });

  it("puts the words back into the box, before anything typed since, and never twice", () => {
    expect(restoreSentText("", "我想卖 AI 产品")).toBe("我想卖 AI 产品");
    expect(restoreSentText("还有一点", "我想卖 AI 产品")).toBe("我想卖 AI 产品\n\n还有一点");
    expect(restoreSentText("我想卖 AI 产品", "我想卖 AI 产品")).toBe("我想卖 AI 产品");
  });

  it("is saved, not lost, when a turn paused for credits was continued elsewhere and its reply saved under the new turn (review of #2095)", () => {
    const history = { executions: [{ executionId: "turn:6" }, { executionId: "turn:9", requestIds: [CONTINUED, REQUEST] }], activeExecution: null };
    expect(sentTurnState(history, "turn:7", REQUEST)).toBe("saved");
    expect(sentTurnState(history, "turn:7", "11111111-1111-4111-8111-111111111111")).toBe("lost");
    const restore = vi.fn(() => true);
    expect(endedTurnNotice({ ...history, lastTurn: null }, sent, null, restore)).toBeNull();
    expect(restore).not.toHaveBeenCalled();
  });

  it("restores and gives one notice only for a lost turn; a saved one with a failure code gives that code's notice", () => {
    const restore = vi.fn(() => true);
    expect(endedTurnNotice(read(["turn:6"], null, { turnId: 7, failureCode: "turn_provider_402" }), sent, null, restore))
      .toBe("模型服务暂时不可用，本轮已全额退回积分。" + RESTORED_NOTE);
    expect(restore).toHaveBeenCalledTimes(1);
    // The code the stream ended with wins over the read-back.
    expect(endedTurnNotice(read([]), sent, "TURN_PROVIDER_BUSY", restore)).toContain("模型服务繁忙");
    restore.mockClear();
    expect(endedTurnNotice(read(["turn:7"]), sent, "TURN_REPLY_CUT", restore)).toContain("已显示的内容已经保存");
    expect(endedTurnNotice(read(["turn:7"]), sent, null, restore)).toBeNull();
    expect(endedTurnNotice(read([], "turn:7"), sent, "TURN_PROVIDER_402", restore)).toBeNull();
    expect(restore).not.toHaveBeenCalled();
  });

  it("BILL-ACTUAL: a reply cut by the balance is said under the reply; a turn the balance could not pay for says so here", () => {
    const restore = vi.fn(() => true);
    expect(endedTurnNotice(read(["turn:7"], null, { turnId: 7, failureCode: "turn_balance_cut" }), sent, null, restore)).toBeNull();
    expect(restore).not.toHaveBeenCalled();
    expect(endedTurnNotice(read([]), sent, "TURN_BALANCE_CUT", restore)).toContain("没有生成内容，没有扣费" );
    expect(endedTurnNotice(read([]), sent, "TURN_INSUFFICIENT_CREDITS", restore)).toBe("余额不足，请充值后继续。这次没有扣费。" + RESTORED_NOTE);
    // refused before the turn opened: the code's own words, not the unspecific failure
    const refused = new TurnRefused("TURN_INSUFFICIENT_CREDITS", "余额不足，请充值后继续。", true);
    expect(admissionMessage(refused)).toBe("余额不足，请充值后继续。");
    expect(admissionMessage(new TurnRefused("TURN_PROVIDER_BUSY", "模型服务繁忙", false))).toBeNull();
  });

  it("is the page's one notice for that send", () => {
    expect(admissionMessage(new TurnEnded("模型服务暂时不可用，本轮已全额退回积分。" + RESTORED_NOTE)))
      .toBe("模型服务暂时不可用，本轮已全额退回积分。" + RESTORED_NOTE);
  });
});
