/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it, vi } from "vitest";
import type { CaptureChecklistProps } from "./capture-checklist";
import { ResearchChecklist } from "./research-checklist";

const cards = vi.hoisted(() => vi.fn());
vi.mock("@/trpc/client", () => ({ trpc: { research: { cards: { useQuery: cards } } } }));
const props: CaptureChecklistProps = {
  steps: [{ id: "s", title: "了解你" }], selectedStepId: "s", editable: true, manual: false, locked: false,
  information: { s: { schema: [{ id: "benchmarks", title: "对标账号", required: true }],
    values: { benchmarks: { value: "YouTube @demo", status: "provisional", nature: "fact" } } } },
  valid: {}, edits: {}, saveState: {}, conflicts: {}, resolving: null, confirmable: () => true, confirmation: () => "none",
  onEdit: vi.fn(), onComposition: vi.fn(), onResolve: vi.fn(), onReview: vi.fn(),
  onRecoverConfirmation: vi.fn(), onKeepConflict: vi.fn(), onRetrySave: vi.fn(),
};

it("uses only the signed-in mentor session, falling back to the original text without cards", () => {
  expect(renderToStaticMarkup(<ResearchChecklist {...props}/>)).toContain("YouTube @demo");
  renderToStaticMarkup(<ResearchChecklist {...props} sessionId="manual" manual/>);
  renderToStaticMarkup(<ResearchChecklist {...props} sessionId="readonly" editable={false}/>);
  expect(cards).not.toHaveBeenCalled();
  const selected = { id: "option", platform: "youtube", account: "@demo", evidenceRef: "e#1" };
  cards.mockReturnValueOnce({ data: { items: [{ kind: "candidates", cardId: "c", confirmationId: "selected",
    options: [{ ...selected, label: "会计课堂", followers: 123, selectable: true }], items: [selected] }] } });
  const html = renderToStaticMarkup(<ResearchChecklist {...props} sessionId="first"/>);
  expect(cards).toHaveBeenCalledWith({ sessionId: "first" }, { staleTime: 30000 });
  expect(html).toContain("会计课堂");
  expect(html).toContain("123 粉丝");
  cards.mockReturnValueOnce({ data: undefined });
  expect(renderToStaticMarkup(<ResearchChecklist {...props} sessionId="second"/>)).toContain("YouTube @demo");
});
