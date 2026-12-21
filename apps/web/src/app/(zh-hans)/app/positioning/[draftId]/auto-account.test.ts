/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
import { describe, expect, it } from "vitest";
import { autoAccount, reportHandle, reportPlatform } from "./auto-account";

const allowed = ["x", "youtube", "tiktok", "xiaohongshu"];

describe("定稿自动建账号 (Owner 2026-12-20, g-graylum#1193)", () => {
  it("takes the report's main platform by its name, else any platform it names, else none", () => {
    expect(reportPlatform({ platforms: [{ platform: "X", role: "support" }, { platform: "YouTube", role: "main" }] }, allowed)).toBe("youtube");
    expect(reportPlatform({ platforms: [{ platform: "小红书", role: "support" }] }, allowed)).toBe("xiaohongshu");
    expect(reportPlatform({ platforms: [{ platform: "YouTube Shorts", role: "main" }] }, allowed)).toBe("youtube");
    expect(reportPlatform({ platforms: [{ platform: "微博", role: "main" }] }, allowed)).toBeNull();
    // Review of #2197: an x inside another word is not the X platform; X by its own name or its old one is.
    expect(reportPlatform({ platforms: [{ platform: "Xiaohongshu（小红书）", role: "main" }] }, allowed)).toBe("xiaohongshu");
    expect(reportPlatform({ platforms: [{ platform: "Box 视频号", role: "main" }] }, allowed)).toBeNull();
    expect(reportPlatform({ platforms: [{ platform: "X（原 Twitter）", role: "main" }] }, allowed)).toBe("x");
    expect(reportPlatform({ platforms: [{ platform: "Twitter", role: "main" }] }, allowed)).toBe("x");
    expect(reportPlatform(undefined, allowed)).toBeNull();
  });
  it("uses a plain handle, never a reminder sentence", () => {
    expect(reportHandle({ accountKit: { handle: "@Weekend_Tax" } })).toBe("weekend_tax");
    expect(reportHandle({ accountKit: { handle: "沿用现有 @handle，暂不改" } })).toBeNull();
    expect(reportHandle({})).toBeNull();
  });
  it("names an account without a handle 我的 <平台> 账号, with a key of its own", () => {
    expect(autoAccount("youtube", {}, "AB12CD34-5678")).toEqual({ account: "youtube-ab12cd34", displayName: "我的 YouTube 账号" });
    // The same report asks for the same account every time (a lost answer is replayed, review of #2197).
    expect(autoAccount("youtube", {}, "AB12CD34-5678")).toEqual(autoAccount("youtube", {}, "AB12CD34-5678"));
    expect(autoAccount("youtube", { accountKit: { handle: "@chef.lee" } }, "x")).toEqual({ account: "chef.lee", displayName: null });
  });
});
