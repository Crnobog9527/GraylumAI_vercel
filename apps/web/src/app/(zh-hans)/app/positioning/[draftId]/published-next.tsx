/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
"use client";
import Link from "next/link";
import { Check } from "lucide-react";
import { JuryEntry } from "@/components/fusion-review/JuryEntry";
import { ReportNext } from "./report-next";
import { PublishedGoals } from "./published-goals";
import styles from "@/components/opc/positioning-report/report-account.module.css";

/*
 * T-247 #28 (design 2026-12-17, Owner g-graylum#536/#607): once the positioning is final, the "下一步" card stays in the
 * conversation. "修订定位，保留原版本" is gone from this page: a later revision starts from the account's 定位档案 in the library
 * ("修改定位"), which saves a new version and keeps the old one.
 * Owner 2026-12-20 (g-graylum#1182): the card is the one place for the next step. It no longer carries 查看报告 (the checklist's
 * footer keeps the single 查看完整报告), and the footer no longer repeats 下一步 or 去资料库修改定位.
 */
export const NEXT_CARD_ID = "positioning-next-step";

export function PublishedNextCard({ draftId, report, busy, onTopics }: { draftId: string; busy: boolean;
  report: { available?: boolean; id?: string | null } | null | undefined; onTopics: () => void }) {
  return <section id={NEXT_CARD_ID} tabIndex={-1} aria-label="下一步" className={styles.chatNext}>
    <header className={styles.chatNextHead}>
      <span aria-hidden><Check size={14} strokeWidth={2.5}/></span>
      <div><h3>定位已定稿</h3><p>完整报告已存进资料库，之后的选题都按它来。</p></div>
    </header>
    {/* The jury starts here (its price confirmation and the rail's ?jury=1 arrival): the footer no longer carries JuryEntry. */}
    <PublishedGoals draftId={draftId} report={report} busy={busy}/>
    <ReportNext draftId={draftId} sourceVersionId={report?.id ?? ""} busy={busy} onTopics={onTopics}
      startJury={<JuryEntry draftId={draftId} report={report} busy={busy}/>}/>
    <p className={styles.chatNextFoot}>想改定位？<Link href="/app/library">去资料库修改定位</Link>，会另存成新的一版，这一版保留。</p>
  </section>;
}
