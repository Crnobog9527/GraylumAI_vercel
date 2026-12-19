/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
"use client";
import type { ReactNode } from "react";
import { trpc } from "@/trpc/client";
import { ACTIVE, reviewHref } from "@/components/fusion-review/review-adapter";
import styles from "./report-account.module.css";

export type PublishedReport = { path: string; sourceVersionId: string; draftId: string; executionId: string };

/** `startJury`: on the positioning page itself the jury is started in place (JuryEntry, which also answers ?jury=1). */
export function ReportNext({ draftId, sourceVersionId, busy, onTopics, startJury }:
  { sourceVersionId: string; draftId: string; busy: boolean; onTopics: () => void; startJury?: ReactNode }) {
  const available = trpc.fusionReview.available.useQuery(undefined, { staleTime: 60_000 });
  const plan = trpc.user.getEntitlements.useQuery(undefined, { enabled: available.data?.enabled === true });
  const jury = available.data?.enabled === true && plan.data?.allowFusionReview === true;
  // Read whatever the plan is now: a review paid for before a downgrade stays reachable; only starting a new one needs the plan.
  const mine = trpc.fusionReview.mine.useQuery({ draftId, limit: 1 }, { enabled: available.data?.enabled === true });
  const paid = !jury && plan.data?.allowFusionReview === false ? mine.data?.[0] : undefined;
  const workspace = trpc.opc.topicWorkspace.useQuery({ draftId });
  const latest = mine.data?.[0]?.sourceVersionId === sourceVersionId ? mine.data[0] : undefined;
  const base = "/app/positioning/" + draftId;
  const opened = workspace.data?.bound;
  return <div className={styles.steps}>
    {paid && <section>
      <b>评审团</b>
      <p>你之前请评审团审阅过这份定位，结果一直留着。</p>
      <a href={reviewHref(draftId, paid.reviewId)}>{ACTIVE.has(paid.state) ? "看评审进度"
        : paid.awaitingChoice ? "评审完成，去逐章选择" : "看评审结果"}</a>
    </section>}
    {jury && <section>
      <b>先请评审团审阅报告<small>推荐 · Gold 专享</small></b>
      <p>几位评审各自挑毛病，再给你一份修订稿，用不用由你逐章决定。方向先把稳，再出选题。</p>
      {/* Only a running review hides the start: an ended one (also failed or incomplete) can be reviewed again here, and JuryEntry
          links its result beside the start. */}
      {latest && ACTIVE.has(latest.state) ? <a className={styles.primary} href={reviewHref(draftId, latest.reviewId)}>看评审进度</a>
        : mine.isError ? <button onClick={() => void mine.refetch()}>重新读取评审进度</button>
        : !mine.data ? <span>正在读取评审进度…</span> : startJury
        ?? (latest ? <a className={styles.primary} href={reviewHref(draftId, latest.reviewId)}>看评审结果</a>
          : <a className={styles.primary} href={base + "?jury=1"}>请评审团审阅报告</a>)}
    </section>}
    <section>
      <b>{opened ? "继续和教练聊选题" : jury ? "直接生成第一周选题" : "下一步：生成第一周选题"}</b>
      <p>{opened ? "继续查看和调整已有的选题。" : jury ? "觉得报告没问题，就直接开始。"
        : "AI 教练按这份定位，给你出第一周要发的选题。你挑喜欢的留下，不合适的让它换。"}</p>
      {opened ? <a className={jury ? undefined : styles.primary} href={base + "/topics"}>打开选题对话</a>
        : workspace.isError ? <button onClick={() => void workspace.refetch()}>重新读取选题进度</button>
        : <button className={jury ? undefined : styles.primary} disabled={busy || !workspace.data}
          onClick={onTopics}>{jury ? "生成选题" : "生成第一周选题"}</button>}
    </section>
  </div>;
}
