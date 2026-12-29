/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
"use client";
import { useEffect, useRef, useState } from "react";
import { PlatformPosition } from "@/components/workspace-v3/platform-position";
import { trpc } from "@/trpc/client";
import { platformName } from "@/components/publish-monitor/labels";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { MessageMarkdown } from "@/components/chat/MessageMarkdown";
import { createPortal } from "react-dom";
import { ReportReader } from "@/components/chat-display/report-view/report-reader";
import { ChatNoticeList, type ChatNotice } from "@/components/chat/ChatInlineNotice";

import { ExpertConsultCard } from "@/components/expert-consult/ExpertConsultCard";
import { expertConsultPath } from "@/components/expert-consult/expertConsultCopy";
import {
  askedVersion, bodyFromEditor, canFinalize, canSave, editorChanged, editorText, hasDataFence, savedAs, finalizedNotice, REPORT_DOC_TEXT, REPORT_MAX_CHARACTERS,
  reportDocumentError, reportLength, requestFor,
  type PendingRequest, type ReportDocument, type PublishedReport, type ReportTarget,
} from "./report-document";

import { ReportAccountDialog } from "./report-account-dialog";

type Props = {
  actions?: HTMLElement | null;
  onEdit?: () => void;
  onWorkspaceSaved?: () => void;
  executionId: string;
  /** The generated text from `reportStatus`, shown until the document is read. */
  fallbackBody: string;
  /** `reportStatus` already said the generated report is complete (its own notices cover the other cases). */
  generatedComplete: boolean;
  busy: boolean;
  onFinalized?: (published?: PublishedReport) => void;
  /** Only the explicit topics action opens its confirmation. */
  onTopics: () => void;
  /** Unsaved text or a save in flight: closing the dialog would lose it, so the dialog asks first. */
  onUnsaved?: (unsaved: boolean) => void;
};

/** Codes after which the shown document is out of date: read it again, keep the user's text. */
const REREAD = new Set(["REPORT_ACCOUNT_CONFLICT", "PUBLISH_MONITOR_PLATFORM_HAS_ACCOUNT", "OPC_VERSION_CONFLICT",
  "REPORT_VERSION_CONFLICT", "REPORT_ALREADY_FINALIZED", "REPORT_SOURCE_CONFLICT", "REPORT_NOT_COMPLETE"]);

/**
 * The finished report (R5): read the current version, edit it as a manual version, and 定稿 it into the
 * official positioning version. Nothing here calls a model or charges; the server checks every step.
 */
export function ReportDocumentPanel({ actions, onWorkspaceSaved, executionId, fallbackBody, generatedComplete, busy, onTopics, onFinalized,
  onEdit, onUnsaved }: Props) {
  const utils = trpc.useUtils();
  const read = trpc.runtime.reportDocument.useQuery({ executionId }, { retry: 1 });
  const save = trpc.runtime.reportSave.useMutation();
  const finalize = trpc.runtime.reportFinalize.useMutation(), nameAccount = trpc.opc.accountUiChange.useMutation();
  /**
   * The text being edited and the revision it is based on, frozen when editing starts: a background re-read
   * must never turn a stale edit into a save over another tab's version. Null while reading; kept on failure.
   */
  const [draft, setDraft] = useState<{ text: string; revision: number; rebased?: true } | null>(null);
  /** The exact version the user is asked to 定稿, frozen when the question opens. */
  const [asking, setAsking] = useState<{ revision: number; bodyHash: string } | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const pending = useRef<PendingRequest | null>(null);
  const doc = read.data as ReportDocument | undefined;
  const working = save.isPending || finalize.isPending;
  const unsaved = working || (draft !== null && (!doc || editorChanged(doc, draft.text)));
  useEffect(() => { onUnsaved?.(unsaved); }, [unsaved, onUnsaved]);
  useEffect(() => () => onUnsaved?.(false), [onUnsaved]);

  if (!doc) return <>
    <ReportReader className="mt-4" body={fallbackBody} />
    {read.isError && <ChatNoticeList className="mt-4" notices={[{ id: "report-doc-load", tone: "warning", text: REPORT_DOC_TEXT.loadFailed }]} />}
  </>;

  const settle = (next: ReportDocument) => {
    pending.current = null;
    setProblem(null);
    utils.runtime.reportDocument.setData({ executionId }, next as never);
  };
  const fail = async (cause: unknown) => {
    const error = reportDocumentError(cause);
    // The server answered: this request is over, the next click is a new one. Unknown: retry the same request.
    if (error.known) pending.current = null;
    setProblem(error.text);
    if (!REREAD.has(error.code)) return;
    const latest = (await read.refetch()).data as ReportDocument | undefined;
    // A conflict was explained and the latest version is shown beside the editor: the next 保存 is the user's choice.
    if (latest && error.code === "REPORT_VERSION_CONFLICT")
      setDraft(old => old && { ...old, revision: latest.revision, rebased: true });
  };
  const submitSave = async () => {
    if (draft === null || !canSave(doc, draft.text) || working) return;
    const { revision } = draft;
    const text = bodyFromEditor(doc, draft.text);
    const request = pending.current = requestFor(pending.current, [executionId, "save", revision, text], () => crypto.randomUUID());
    try {
      const saved = await save.mutateAsync({ executionId, requestId: request.requestId, expectedRevision: revision, body: text }) as ReportDocument;
      settle(saved);
      // A replayed save answers with the current version; if that is not this text, another tab saved since: keep it.
      if (savedAs(saved, text)) setDraft(null);
      else { setProblem(reportDocumentError(new Error("REPORT_VERSION_CONFLICT")).text);
        setDraft(old => old && { ...old, revision: saved.revision, rebased: true }); }
    } catch (cause) { await fail(cause); }
  };
  // The question is for the version on screen when it opened; a newer version closes it.
  const askingNow = askedVersion(asking, doc);
  const submitFinalize = async (target: ReportTarget, path: string, displayName?: string | null) => {
    if (!askingNow || !canFinalize(doc, draft !== null) || working) return;
    const { revision, bodyHash } = askingNow;
    const request = pending.current = requestFor(pending.current, [executionId, "finalize", revision, bodyHash, target], () => crypto.randomUUID());
    try {
      const next = await finalize.mutateAsync({ executionId, requestId: request.requestId, expectedRevision: revision,
        expectedBodyHash: bodyHash, target }) as ReportDocument;
      settle(next);
      setAsking(null);
      // An account made at 定稿 without a handle shows "我的 <平台> 账号" (auto-account.ts); a failure leaves its key, renamable.
      if (next.finalized && displayName && target.kind === "new" && next.destinationId)
        await nameAccount.mutateAsync({ accountProjectId: next.destinationId, requestId: crypto.randomUUID(), expectedRevision: 1,
          name: displayName }).then(() => utils.opc.library.invalidate(), () => undefined);
      if (next.finalized) onFinalized?.(next.next && next.destinationId
        ? { path, draftId: next.next.draftId, sourceVersionId: next.next.sourceVersionId, executionId } : undefined);
    } catch (cause) { setAsking(null); await fail(cause); }
  };

  const notices: ChatNotice[] = [];
  if (doc.finalized) notices.push({ id: "report-finalized", tone: "success", text: finalizedNotice(doc.version),
    ...(doc.next && !onWorkspaceSaved ? { actions: [{ label: REPORT_DOC_TEXT.topics, onClick: onTopics, disabled: busy }] } : {}) });
  if (doc.manuallyEdited) notices.push({ id: "report-edited", tone: "status", text: `${REPORT_DOC_TEXT.edited}。${REPORT_DOC_TEXT.editedScope}` });
  // The generated report was complete; only the edited text can make it not finalizable.
  if (!doc.finalized && !doc.candidate && generatedComplete && draft === null)
    notices.push({ id: "report-not-final", tone: "warning", text: REPORT_DOC_TEXT.notFinalizable });
  if (problem && !(onWorkspaceSaved && actions)) notices.push({ id: "report-doc-problem", tone: "warning", text: problem });
  const platform = doc.choices?.accounts.find(a => a.projectId === doc.choices?.bound)?.platform;
  const controls = <>
      {problem && onWorkspaceSaved && actions && <p role="alert">{problem}</p>}
      {draft !== null ? <>
        <Button disabled={busy || working || !canSave(doc, draft.text)} onClick={() => void submitSave()}>{REPORT_DOC_TEXT.save}</Button>
        <Button variant="outline" disabled={working} onClick={() => { setDraft(null); setProblem(null); }}>{REPORT_DOC_TEXT.cancel}</Button>
      </> : <>
        {doc.choices?.positionBusinessId ? <p>这份报告将成为新的品牌定位，请先核对各平台的变化。</p> :
        <p><strong>看着没问题，就定稿</strong>报告会存进资料库里{platform ? `你的 ${platformName(platform)} 账号` : "你选的账号"}。</p>}
        <Button variant="outline" disabled={busy || working}
          onClick={() => { setProblem(null); onEdit?.(); setDraft({ text: editorText(doc.body), revision: doc.revision }); }}>
          {REPORT_DOC_TEXT.edit}</Button>
        {doc.choices?.positionBusinessId ? <PlatformPosition key={doc.bodyHash} businessId={doc.choices.positionBusinessId}
          report={{action: 'publish', executionId, bodyHash: doc.bodyHash, revision: doc.revision, include: []}}
          onSaved={onWorkspaceSaved} disabled={busy || working || !doc.candidate} /> :
        <Button disabled={busy || working || !canFinalize(doc, false)}
          onClick={() => { setProblem(null); setAsking({ revision: doc.revision, bodyHash: doc.bodyHash }); }}>
          {REPORT_DOC_TEXT.finalize}</Button>}
      </>}
  </>;
  const length = draft === null ? 0 : reportLength(draft.text);
  return <>
    {draft === null ? <ReportReader className="mt-4" body={doc.body} data={doc.strategy?.data} editedFields={doc.strategy?.textEdited} />
      : <div className="mt-4 space-y-1">
        <Textarea autoFocus={!!onEdit} aria-label="报告正文" rows={18} value={draft.text} disabled={working} className="bg-white text-[#262626]"
          onChange={event => { const text = event.target.value; setDraft(old => old && { ...old, text }); }} />
        <p className="text-xs text-[var(--text-secondary)]" aria-live="polite">
          {length} / {REPORT_MAX_CHARACTERS} 字{length > REPORT_MAX_CHARACTERS ? "，超出上限，删减后才能保存" : ""}</p>
        {hasDataFence(draft.text) && <p className="text-xs" role="alert">{REPORT_DOC_TEXT.dataFence}</p>}
        {doc.revision !== draft.revision && <p className="text-xs">{REPORT_DOC_TEXT.newerElsewhere}</p>}
        {draft.rebased && doc.revision === draft.revision && <details>
          <summary className="text-xs">{REPORT_DOC_TEXT.showLatest}</summary><MessageMarkdown className="mt-2" text={editorText(doc.body)} /></details>}
      </div>}
    {askingNow && <ReportAccountDialog choices={doc.choices} key={JSON.stringify(doc.choices)} busy={busy || working}
      onCancel={() => setAsking(null)} onRetry={() => void read.refetch()} onConfirm={submitFinalize}
      data={doc.strategy?.data?.data} seed={executionId}/>}
    <ChatNoticeList className="mt-4" notices={notices} />
    {doc.finalized && !onWorkspaceSaved && <ExpertConsultCard className="mt-4" href={expertConsultPath("report")} />}
    {!doc.finalized && (actions ? createPortal(controls, actions) : controls)}
  </>;
}
