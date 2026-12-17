/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it } from "vitest";
import { indexChannels, channelText } from "./checklist-channels";
import { FieldChange } from "./field-change";
import type { SessionCard } from "../research/research-session-model";

function selected(account: string, evidenceRef = "ev#1"): SessionCard {
  const item = { id: "one", platform: "youtube" as const, account, evidenceRef: "ev#1" };
  return {
    card: { kind: "candidates", cardId: "one", minSelect: 1, maxSelect: 1,
      options: [{ ...item, label: "会计课堂", followers: 0, selectable: true, avatarUrl: "https://yt3.ggpht.com/fixture" }] },
    confirmation: { kind: "candidates", cardId: "one", confirmationId: "test", items: [{ ...item, evidenceRef }] },
  };
}
const a = selected("@a");
const show = (value: string, cards: SessionCard[]) => renderToStaticMarkup(<p>{channelText(value, indexChannels(cards))}</p>);
it("matches a confirmed URL or name, keeping zero, comments and the source text", () => {
  for (const key of ["https://youtube.com/@a?feature=shared", "会计课堂", "YouTube @a"]) {
    const rendered = show(key + "、只参考开头", [a]);
    expect(rendered).toContain("会计课堂");
    expect(rendered).toContain("0 粉丝");
    expect(rendered).toContain("只参考开头");
    expect(rendered).toContain("yt3.ggpht.com");
  }
});
it("does not attach an ambiguous, unconfirmed, unrelated or mismatched profile", () => {
  expect(show("会计课堂", [a, selected("@b")])).toBe("<p>会计课堂</p>");
  for (const value of ["@a更多文字", "https://elsewhere.example/@a", "@B"]) expect(show(value, [a])).not.toContain("粉丝");
  expect(show("@a", [{ ...a, confirmation: null }, selected("@a", "other#1")])).toBe("<p>@a</p>");
});
it("keeps hidden unchanged entries out of the comparison", () => {
  const html = renderToStaticMarkup(<FieldChange before="@b、@a" after="@b、@new" accounts renderAccount={value => channelText(value, indexChannels([a]))}/>);
  expect(html).toContain("去掉");
  expect(html).toContain("会计课堂");
  expect(html).toContain("另有 1 个没变");
  expect(html).not.toContain("@b");
});
