/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
"use client";
import Link from "next/link";
import { Button } from "@/components/ui/button";
import { JuryEntry } from "@/components/fusion-review/JuryEntry";
import { ReportNext } from "./report-next";
import styles from "./report-account.module.css";

/*
 * T-247 #28 (design 2026-12-17, Owner g-graylum#536/#607): once the positioning is final, the "下一步" card stays in the
 * conversation, and the footer keeps one main button and two small links. "修订定位，保留原版本" is gone from this page: a later
 * revision starts from the account's 定位档案 in the library ("修改定位"), which saves a new version and keeps the old one.
 */
export const NEXT_CARD_ID = "positioning-next-step";

/** `onViewReport` opens the checklist again; the report dialog is then asked for (requestReportOpen). */
export function PublishedNextCard({ draftId, report, busy, onTopics, onViewReport }: { draftId: string; busy: boolean;
  report: { available?: boolean; id?: string | null } | null | undefined; onTopics: () => void; onViewReport: () => void }) {
  return <section id={NEXT_CARD_ID} tabIndex={-1} aria-label="下一步" className={styles.chatNext}>
    <h3>定位已定稿</h3>
    <p>报告已存进资料库。以后想改，去资料库点“修改定位”，会另存成新的一版，这一版保留。</p>
    {/* The jury starts here (its price confirmation and the rail's ?jury=1 arrival): the footer no longer carries JuryEntry. */}
    <ReportNext draftId={draftId} sourceVersionId={report?.id ?? ""} busy={busy} onTopics={onTopics}
      startJury={<JuryEntry draftId={draftId} report={report} busy={busy}/>}/>
    {/* The same two small links as the footer: the checklist (and the footer with it) is folded once the report is final. */}
    <div className={styles.secondary}>
      {report?.available && <button type="button" onClick={() => { onViewReport(); requestReportOpen(); }}>查看报告</button>}
      <Link href="/app/library">去资料库修改定位</Link>
    </div>
  </section>;
}

/** The footer's 下一步: bring the card in the conversation into view (on a phone the checklist sheet closes first). */
export function showNextCard() {
  const card = document.getElementById(NEXT_CARD_ID);
  card?.scrollIntoView({ block: "center", behavior: "smooth" });
  card?.focus({ preventScroll: true });
}

/*
 * 查看报告 from the card: the report dialog lives in the checklist's report entry, which is not mounted while the checklist is folded.
 * The page opens the checklist and asks; the entry answers the ask once it is mounted (or at once when it already is).
 */
const OPEN_REPORT = "graylum:positioning-open-report";
let openPending = false;
export function requestReportOpen() { openPending = true; window.dispatchEvent(new Event(OPEN_REPORT)); }
export function onReportOpenRequest(open: () => void) {
  const take = () => { if (openPending) { openPending = false; open(); } };
  take(); window.addEventListener(OPEN_REPORT, take);
  return () => window.removeEventListener(OPEN_REPORT, take);
}

/** The report entry's 查看报告 follows it as a sibling (page.tsx), so 定稿 does not remount the entry. */
export function PublishedFooter({ onNext }: { onNext: () => void }) {
  return <div className={styles.footerNext}>
    <Button onClick={onNext}>下一步</Button>
    <span><Link href="/app/library">去资料库修改定位</Link></span>
  </div>;
}
