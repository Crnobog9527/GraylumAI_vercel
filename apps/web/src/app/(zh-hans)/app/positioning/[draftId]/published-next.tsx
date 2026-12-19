/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
"use client";
import type { ReactNode } from "react";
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

export function PublishedNextCard({ draftId, report, busy, onTopics }:
  { draftId: string; report: { available?: boolean; id?: string | null } | null | undefined; busy: boolean; onTopics: () => void }) {
  return <section id={NEXT_CARD_ID} tabIndex={-1} aria-label="下一步" className={styles.chatNext}>
    <h3>定位已定稿</h3>
    <p>报告已存进资料库。以后想改，去资料库点“修改定位”，会另存成新的一版，这一版保留。</p>
    {/* The jury starts here (its price confirmation and the rail's ?jury=1 arrival): the footer no longer carries JuryEntry. */}
    <ReportNext draftId={draftId} sourceVersionId={report?.id ?? ""} busy={busy} onTopics={onTopics}
      startJury={<JuryEntry draftId={draftId} report={report} busy={busy}/>}/>
  </section>;
}

/** The footer's 下一步: bring the card in the conversation into view (on a phone the checklist sheet closes first). */
export function showNextCard() {
  const card = document.getElementById(NEXT_CARD_ID);
  card?.scrollIntoView({ block: "center", behavior: "smooth" });
  card?.focus({ preventScroll: true });
}

export function PublishedFooter({ onNext, report }: { onNext: () => void; report: ReactNode }) {
  return <div className={styles.footerNext}>
    <Button onClick={onNext}>下一步</Button>
    <span>{report}<Link href="/app/library">去资料库修改定位</Link></span>
  </div>;
}
