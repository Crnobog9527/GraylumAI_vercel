/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
import { renderToStaticMarkup as html } from "react-dom/server";
import { expect, it } from "vitest";
import { checklistTitle, compareWords, FieldChange } from "./field-change";
import { channel } from "../research/candidate-card";

it("reconstructs both texts including punctuation, repeated words and emoji", () => {
  const before = "每周六发布两次，周六🌙", after = "每周六发布三次，周六🌞";
  const runs = compareWords(before, after)!;
  expect(runs.filter(r => r.kind !== "add").map(r => r.text).join("")).toBe(before);
  expect(runs.filter(r => r.kind !== "remove").map(r => r.text).join("")).toBe(after);
  const out = html(<FieldChange before={before} after={after} accounts={false}/>);
  for (const marker of ["新增", "去掉", "<del>", "<ins>"]) expect(out).toContain(marker);
});
it("keeps the previous wording accessible on a rewrite", () => {
  expect(html(<FieldChange before="一对一咨询" after="开儿童摄影体验课" accounts={false}/>)).toContain("看原来的");
  expect(compareWords("x".repeat(401), "x")).toBeNull();
});
it("compares account entries independently of order, retaining only a count for unchanged names", () => {
  const out = html(<FieldChange before="甲、乙、丙" after={"丙\n乙\n丁"} accounts/>);
  expect(out).toContain("2 个没变");
  expect(out).not.toMatch(/乙|丙/);
  expect(out).toContain("<del>甲</del>");
  expect(out).toContain("新增　丁");
});
it("changes only the three approved display names", () => {
  expect(["变现可行性判断","平台建议","对标结论","平台"].map(checklistTitle)).toEqual(["能不能赚到钱","在哪个平台做","跟谁学","平台"]);
});
it("keeps the channel ID out of the name and refuses unrelated links", () => {
  const account = "UC1234567890123456789012";
  expect(channel({ platform: "youtube", account, label: account + " · 可能停更" }, 1)).toEqual({
    name: "YouTube 频道 2", activity: "可能停更", href: "https://www.youtube.com/channel/" + account });
  expect(channel({ platform: "youtube", account: "javascript:abc", label: "A" }, 0).href).toBeUndefined();
  expect(channel({ platform: "youtube", account: "@craft手作", label: "" }, 0)).toEqual({
    name: "@craft手作", activity: undefined, href: "https://www.youtube.com/@craft手作" });
});
