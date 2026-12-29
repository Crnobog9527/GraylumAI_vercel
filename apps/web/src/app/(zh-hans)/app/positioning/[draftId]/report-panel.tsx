/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
"use client";
import { useEffect, useRef, useState } from "react";
import { Check, Library, X } from "lucide-react";
import { trpc } from "@/trpc/client";
import { Button } from "@/components/ui/button";
import {
  AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription,
  AlertDialogFooter, AlertDialogHeader, AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { ChatNoticeList, type ChatNotice } from "@/components/chat/ChatInlineNotice";
import { profileTabHref } from "@/lib/profile-tabs";
import { ReportPaywallDialog } from "@/components/paywall/ReportPaywallDialog";
import * as Dialog from "@radix-ui/react-dialog";
import { lightPortalClass } from "@/components/design/light-portal";
import { ReportNext, type PublishedReport } from "./report-next";
import dialog from "./report-account.module.css";
import account from "@/components/opc/positioning-report/report-account.module.css";
import { ReportProgress } from "./report-progress";
import layout from "./report-dialog.module.css";
import {
  REPORT_ACTION, REPORT_ENTRY_RUNNING, REPORT_INTRO, REPORT_TITLE,
  reportActionLabel, reportReadyAfter, reportFeeText, reportUnfinished, reportView,
} from "./report-gen";
import { ReportExport } from "./report-export-button";
import { ReportChargeAction } from "./report-charge-confirm";
import { useReportGen } from "./use-report-gen";
import { useDialogFocusReturn } from "./dialog-focus-return";
import { useReportPaywallMemory } from "./report-paywall-memory";
export { PublishFootnote, PublishNext, reportPublishes } from "./report-publish";
import { ReportDocumentPanel } from "./report-document-panel";
import { REPORT_DOC_TEXT } from "./report-document";
import { JuryEntry } from "@/components/fusion-review/JuryEntry";
import { SavedReportEditor } from "./saved-report-editor";
import { useVersionMarks, VersionMark } from "@/components/fusion-review/VersionMark";
import { ReportWithOutline } from "@/components/chat-display/report-outline";
import { useReportOutline } from "@/components/chat-display/use-report-outline";
import { ReportReader } from "@/components/chat-display/report-view/report-reader";
import { REPORT_VIEW_TEXT } from "@/components/chat-display/report-view/report-text";
import { savedFormalEditable, savedFormalReport, savedFormalStrategy, type FormalReport } from "./saved-report";
import { ReportDiagnosis } from "./report-diagnosis";
import { ReportBenchmarkGate } from "./report-benchmark-gate";

type Props = {
  draftId: string; sessionId: string; projectId: string; roundId: string; moduleId?: string | null; confirmed: boolean; busy: boolean;
  /** The formal version's report (opc.read): the jury entry next to this one, and its saved text (savedFormalReport). */
  report?: FormalReport;
  /** This round is published (a formal version), not a revision in progress. */
  published?: boolean;
  /** After 定稿: refresh the page and ask, explicitly, whether to start the first-week topics. */
  onTopics: () => void;
  /** After 定稿 in this dialog, once the dialog closes: the page folds the checklist away (T-247 #28, design 2026-12-17). Not
   * earlier: the checklist hosts this entry, and folding it while the "定稿了" window is open would unmount that window. */
  onFinalized?: () => void;
  /** A published footer: its one "查看完整报告" button opens the report; the jury is offered by the next-step card instead. */
  compact?: boolean;
};

/**
 * The report entry of the positioning footer. A saved report of this round stays readable whatever
 * the switch or membership is now; a new paid start needs the switch on and every step confirmed.
 * With the switch off and no saved report, nothing renders, so the page is unchanged.
 */
export function ReportEntry(props: Props) {
  // A new round (修订) is a new report: remount so no state of the old round's report survives.
  return <RoundReportEntry key={props.projectId + ":" + props.roundId} {...props} />;
}

function RoundReportEntry(props: Props) {
  const available = trpc.runtime.reportAvailable.useQuery(undefined, { enabled: props.confirmed, staleTime: 60_000 });
  // A published round with a saved formal report (e.g. adopted from the jury) shows it; it never offers a new paid one.
  const saved = savedFormalReport(Boolean(props.published), props.report);
  // A new paid start needs the price on the button: without a readable price nothing is offered (and none would be accepted).
  // A published round never starts a new paid report, so it never asks for more benchmarks either (T-247 #28: its footer is only
  // 下一步 and two small links); a revision is a new, unpublished round.
  const enabled = props.confirmed && available.data?.enabled === true && typeof available.data.priceCredits === 'number' && !saved
    && !props.published;
  const locate = { sessionId: props.sessionId, projectId: props.projectId, roundId: props.roundId };
  const preflight = trpc.runtime.reportPreflight.useQuery(locate, { enabled, staleTime: 0, retry: 1 });
  const quote = available.data as { pricingV2?: boolean; dailyRemaining?: number | null; reservedReportCredits?: number } | undefined;
  const full = quote?.pricingV2 && quote.dailyRemaining === 0;
  const canGenerate = enabled && !full && !preflight.isFetching && !preflight.isError && preflight.data?.canGenerate === true;
  const choose = trpc.research.chooseShortfall.useMutation();
  const utils = trpc.useUtils();
  const report = useReportGen({ ...props, canGenerate: canGenerate, price: available.data?.priceCredits });
  const [open, setOpen] = useState(false);
  // A first start refused for membership opens the paywall (design v25 scene 1), also after leaving
  // and coming back in this tab. A saved report of this round keeps its own dialog.
  const paywall = useReportPaywallMemory({ draftId: props.draftId, roundId: props.roundId,
    refusedForMembership: Boolean(report.refusal?.membership), hasReport: Boolean(report.executionId || saved) });
  const observed = useRef<string | null>(null);
  const [ready, setReady] = useState(false);
  const opener = useRef<HTMLButtonElement>(null);
  const finalized = useRef(false);
  const closeDialog = () => { setOpen(false); if (finalized.current) { finalized.current = false; props.onFinalized?.(); } };
  useEffect(() => {
    const next = reportReadyAfter(observed.current, report.live?.executionId, report.status);
    observed.current = next.observed;
    if (open || next.observed || !report.status?.candidate) setReady(false);
    else if (next.ready) setReady(true);
  }, [report.status, report.live?.executionId, open]);
  // The jury (FUSION-REVIEW) sits next to it: it reviews the report of the formal version, whatever this entry shows.
  const jury = props.compact ? null : <JuryEntry draftId={props.draftId} report={props.report} busy={props.busy} />;
  const benchmarkGate = <ReportBenchmarkGate value={preflight.isError || preflight.isFetching ? undefined : preflight.data}
      failed={preflight.isError && !preflight.isFetching}
      busy={props.busy || choose.isPending} onRetry={() => void preflight.refetch()} onChoose={async choice => {
        const card = preflight.data?.card;
        if (!card) return;
        await choose.mutateAsync({ cardId: card.cardId, choice });
        await utils.research.shortfall.invalidate({ sessionId: props.sessionId });
        await preflight.refetch();
      }} />;
  // The daily cap is shared by all free accounts and says nothing about this round's benchmarks.
  const fullNotice = <p role="status">今天的免费报告名额已满，请明天再来。没有扣积分。</p>;
  if (!report.executionId && !saved && enabled && full) return fullNotice;
  if (!report.executionId && !saved && enabled && !canGenerate && !report.refusal?.hideEntry) return <>{jury}{benchmarkGate}</>;
  if (!report.executionId && !saved && (!canGenerate || report.refusal?.hideEntry)) return jury;
  return (
    <>
      {ready && !props.compact && <p role="status">
        {report.status?.restricted ? "定位诊断写好了，打开查看理由和选题样例。" : "你的完整报告写好了。先用 30 秒看懂重点，没问题就定稿。"}</p>}
      <Button ref={opener} variant={props.compact ? "default" : "outline"} disabled={props.busy} onClick={() => setOpen(true)}>
        {report.status?.restricted && report.status.diagnosis ? "查看定位诊断"
          : props.compact ? "查看完整报告" : ready ? "打开报告" : report.live || reportUnfinished(report.status) ? REPORT_ENTRY_RUNNING
          : report.executionId || saved ? REPORT_TITLE : reportActionLabel(REPORT_ACTION.start, available.data?.priceCredits)}
      </Button>
      {!report.status?.restricted && jury}
      {!report.executionId && !saved && enabled && quote?.pricingV2 && quote.dailyRemaining != null && (
        <p>报告专用积分 {(quote.reservedReportCredits ?? 0).toLocaleString("zh-CN")}，
          生成后可看诊断、理由和一条只读选题。订阅后解锁执行方案。</p>
      )}
      {enabled && !canGenerate && report.status && !reportUnfinished(report.status)
        && (!full ? benchmarkGate : report.status.candidate ? null : fullNotice)}
      {open && (paywall ? <ReportPaywallDialog onClose={() => setOpen(false)} />
        : <Dialog.Root open>
          <Dialog.Portal>
            <Dialog.Overlay className="fixed inset-0 z-50 bg-black/40"/>
            <Dialog.Content asChild aria-describedby={undefined} onEscapeKeyDown={event => event.preventDefault()}
              onCloseAutoFocus={event => { event.preventDefault(); opener.current?.focus(); }}>
              <div className={lightPortalClass} aria-label={REPORT_TITLE} onKeyDown={event => {
                if (event.key === "Escape" && event.target === event.currentTarget)
                  event.currentTarget.querySelector<HTMLButtonElement>("header button")?.click();
              }}>
                <Dialog.Title className="sr-only">{REPORT_TITLE}</Dialog.Title>
                <ReportDialog report={report} onFinalized={() => {
                  void utils.opc.read.invalidate({ draftId: props.draftId });
                  void utils.opc.library.invalidate();
                  finalized.current = true;
                }} savedBody={report.executionId ? null : saved}
          savedStrategy={report.executionId ? null : savedFormalStrategy(props.report)} busy={props.busy}
          markOf={props.published && props.report?.available && props.report.id ? { draftId: props.draftId, versionId: props.report.id } : undefined}
          edit={saved && !report.executionId && savedFormalEditable(props.report) && props.report?.id
            ? { draftId: props.draftId, projectId: props.projectId, versionId: props.report.id } : undefined}
          limited={quote?.pricingV2 && quote.dailyRemaining != null} price={available.data?.priceCredits} onClose={closeDialog}
          onTopics={() => { closeDialog(); props.onTopics(); }} />
              </div>
            </Dialog.Content>
          </Dialog.Portal>
        </Dialog.Root>)}
    </>
  );
}

export function ReportDialog({ limited, report, savedBody, savedStrategy, edit, markOf, busy, price, onClose, onTopics, onFinalized }:
  { limited?: boolean; report: ReturnType<typeof useReportGen>; savedBody?: string | null; savedStrategy?: ReturnType<typeof savedFormalStrategy>;
    /** A saved formal version with no generation behind it (a jury adoption): it can be edited and 定稿 again (R14). */
    edit?: { draftId: string; projectId: string; versionId: string };
    /** The published formal version the dialog shows, for its 已评审 / 衍生 mark next to the title (Owner 2026-10-20). */
    markOf?: { draftId: string; versionId: string };
    busy: boolean; price?: number | null; onClose: () => void; onTopics: () => void; onFinalized?: () => void }) {
  // Unsaved report edits live in the panel: closing asks first instead of dropping them silently.
  const [published, setPublished] = useState<PublishedReport>();
  const unsaved = useRef(false);
  const [trackUnsaved] = useState(() => (value: boolean) => { unsaved.current = value; });
  // The card scrolls; the chapter list beside the text follows it (Owner 2026-10-17: show the chapters on the left).
  const card = useRef<HTMLDivElement>(null);
  const [actions, setActions] = useState<HTMLDivElement | null>(null);
  const outline = useReportOutline(card, !published);
  // Closing with unsaved edits asks in the same light dialog as 停止 (DESIGN.md Dialog), never the browser's confirm box.
  const [confirmClose, setConfirmClose] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  // Cancelling (继续编辑 or Esc) returns focus to the control that had it, so the next Esc or Tab is still in the report.
  const closeFocus = useDialogFocusReturn(() => root.current);
  const close = () => { if (!unsaved.current) onClose(); else { closeFocus.remember(); setConfirmClose(true); } };
  const marks = useVersionMarks([markOf?.draftId]);
  const status = report.status;
  const view = status ? reportView(status) : null;
  const working = report.streaming;
  const body = report.live?.text || (view && (view.kind === "report" || view.kind === "progress") ? view.body : null) || savedBody;
  const notices: ChatNotice[] = [];
  const diagnosing = limited || status?.restricted;
  const writing = Boolean(report.live || view?.kind === "progress" && status?.state !== "cost_pending");
  if (!report.live && view?.kind === "progress" && !writing)
    notices.push({ id: "report-progress", tone: "status", busy: true, text: view.notice });
  else if (view?.kind === "report") view.notices.forEach((text, index) => notices.push({ id: "report-note-" + index, tone: "warning", text }));
  else if (view?.kind === "empty") notices.push({ id: "report-empty", tone: "warning", text: view.notice });
  const charge = !report.live && !working ? reportFeeText(status?.fee) : null;
  if (status?.fee?.state === "held" && !working && !report.live && (view?.kind === "empty" || view?.kind === "report" && !view.candidate))
    notices.push({ id: "report-return", tone: "status", text: `正在退回 ${status.fee.credits} 积分` });
  if (charge) notices.push({ id: "report-fee", tone: "status", text: charge });
  // An existing report still being written already says so; the "opened" line would only repeat it.
  const repeats = report.refusal?.opened && (view?.kind === "progress" || Boolean(report.live));
  if (report.refusal && !repeats) notices.push({ id: "report-refusal", tone: "warning", text: report.refusal.text,
    ...(report.refusal.membership ? { actions: [{ label: REPORT_ACTION.membership,
      onClick: () => void window.open(profileTabHref("subscription"), "_blank", "noopener") }] } : {}) });
  const first = !report.executionId && !savedBody;
  if (published) return (
    <div className={layout.dialog + " " + dialog.success} onKeyDown={event => { if (event.key === "Escape") onClose(); }}>
      <div className={layout.scroll}>
        <button autoFocus className={account.close} aria-label={"关闭" + REPORT_TITLE} onClick={onClose}><X size={18}/></button>
        <div className={account.done}>
          <Check size={52} aria-hidden="true"/>
          <h2 role="status">定稿了</h2>
          <p>报告已存进资料库</p>
          <span><Library size={15} aria-hidden className="inline"/> 资料库 › {published.path}</span>
          <ReportNext draftId={published.draftId} sourceVersionId={published.sourceVersionId} busy={busy} onTopics={onTopics}/>
          <div className={account.secondary}>
            <button onClick={() => setPublished(undefined)}>查看报告</button>
            <a href="/app/library">去资料库看看</a>
            <ReportExport executionId={published.executionId} notes={view?.kind === "report" ? view.notices : []}/>
          </div>
        </div>
      </div>
    </div>
  );
  return (
    <div ref={root} tabIndex={-1} className={layout.dialog} data-writing={writing}
      onKeyDown={event => { if (event.key === "Escape" && !confirmClose) close(); }}>
      <header>
        <h2>{writing ? diagnosing ? "正在生成定位诊断" : "正在写你的完整报告" : status?.restricted ? "定位诊断" : REPORT_TITLE}
          <VersionMark mark={markOf ? marks[markOf.versionId] : null} /></h2>
        <Button variant="ghost" aria-label={"关闭" + REPORT_TITLE} onClick={close}><X size={18} aria-hidden="true" /></Button>
      </header>
      <div ref={card} className={layout.scroll}>
        {first && !working && <p>{limited
          ? "本次生成可查看诊断、理由和一条只读选题样例。执行方案需订阅后查看。" : REPORT_INTRO}</p>}
        <ReportWithOutline bodyRef={outline.bodyRef} chapters={outline.chapters} activeId={outline.activeId} onSelect={outline.select}>
          {/* A finished report (R5): its current version, editing and 定稿. While writing: the live text. */}
          {writing && diagnosing ? <p role="status">正在整理诊断和对标资料，可以先关闭，稍后回来查看。</p>
            : writing ? <ReportProgress text={body ?? ""} onClose={close}/>
            : status?.restricted
            ? <ReportDiagnosis key={report.executionId} value={status.diagnosis} refresh={report.refreshReport} />
            : view?.kind === "report" && report.executionId
            ? <ReportDocumentPanel actions={actions} key={report.executionId} executionId={report.executionId} fallbackBody={view.body}
              generatedComplete={view.candidate} busy={busy || working} onTopics={onTopics}
              onFinalized={value => { setPublished(value); onFinalized?.(); }} onUnsaved={trackUnsaved} />
            : body && (() => {
              const shown = <ReportReader className="mt-4" body={body} streaming={Boolean(report.live && !report.live.stopped)}
                {...(body === savedBody && savedStrategy ? { data: savedStrategy.data, editedFields: savedStrategy.textEdited,
                  notice: savedStrategy.fromSource ? REPORT_VIEW_TEXT.revisionKeepsData : undefined } : {})} />;
              return edit && savedBody && body === savedBody
                ? <SavedReportEditor key={edit.versionId} {...edit} body={savedBody} view={shown} busy={busy || working} onUnsaved={trackUnsaved} />
                : shown;
            })()}
          <ChatNoticeList className="mt-4" notices={notices} />
          {/* 导出报告: a finished report (complete or not, its notes say which) or a saved formal version. */}
          {!status?.restricted && !working && !report.live && (view?.kind === "report" && report.executionId
            ? <ReportExport key={"export:" + report.executionId} executionId={report.executionId} notes={view.notices} />
            : !report.executionId && savedBody
              ? <ReportExport saved={{ body: savedBody, strategy: savedStrategy }} /> : null)}
          {report.offer && !savedBody && !report.refusal?.hideEntry && (
            <ReportChargeAction key={report.offer + ":" + price} retry={report.offer !== "start"} price={price} busy={busy}
              onStart={report.offer === "start" ? report.start : report.restart} />
          )}
        </ReportWithOutline>
      </div>
      <div ref={setActions} className={layout.actions}/>
      <AlertDialog open={confirmClose} onOpenChange={setConfirmClose}>
        <AlertDialogContent tone="light" onKeyDown={event => event.stopPropagation()} onCloseAutoFocus={closeFocus.onCloseAutoFocus}>
          <AlertDialogHeader>
            <AlertDialogTitle>关闭报告？</AlertDialogTitle>
            <AlertDialogDescription>{REPORT_DOC_TEXT.closeUnsaved}</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>继续编辑</AlertDialogCancel>
            <AlertDialogAction onClick={() => { setConfirmClose(false); onClose(); }}>关闭，放弃修改</AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}
