/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
import type { ReactNode, Ref } from "react";
import { Info, ListChecks, PanelRightOpen } from "lucide-react";
import resultStyles from "@/components/opc/positioning-result.module.css";
import { DisplayHeading } from './display-heading';

/**
 * Display-only pieces of the positioning workspace: page header, step strip and the right-hand
 * checklist column. They take data and callbacks only (no queries, no sign-in), so the product
 * page and the landing page render the same markup.
 */

/** Title row of the positioning page: title, platform and state, work info, and reopening the right column. */
export function PositioningHeader({ title, status, onWorkInfo, showExpand, onExpand, headingLevel = 'h1' }: {
  title: string;
  /** The title's heading level: the page's own title (h1) by default; a page showing it inside its own content, h2. */
  headingLevel?: 'h1' | 'h2';
  /** For example "整体规划 · 进行中". */
  status: string;
  onWorkInfo?: () => void;
  /** True while the right column is closed. */
  showExpand?: boolean;
  onExpand?: () => void;
}) {
  return (
    <header className={resultStyles.positionTop}>
      <DisplayHeading as={headingLevel}>{title}</DisplayHeading>
      <div className={resultStyles.positionActions}>
        <span>{status}</span>
        <button type="button" onClick={onWorkInfo}>工作信息</button>
        {showExpand && <button type="button" aria-label="展开右边栏" onClick={onExpand}><PanelRightOpen size={18}/></button>}
      </div>
    </header>
  );
}

export type PositioningStepChip = { id: string; title: string; valid: boolean; disabled?: boolean };

/**
 * One tab per positioning step; the selected one is marked with a dark top line, a confirmed one carries a check. Plain buttons styled by
 * `stepTabs` / `stepTab` (no ui/Button to override). Every tab is drawn on a wide screen; on a phone CSS keeps only the selected step and
 * its neighbours (`data-near`), so titles are never cut to a few characters.
 */
export function PositioningStepStrip({ steps, selectedId, onSelect, thin = false }: {
  steps: PositioningStepChip[];
  selectedId: string;
  onSelect?: (stepId: string) => void;
  /** The thin strip at the top of the right "定位清单" (POSITIONING-LAYOUT): every step shows, also on a phone's sheet. */
  thin?: boolean;
}) {
  const selected = steps.findIndex(step => step.id === selectedId);
  return (
    <nav aria-label="定位步骤" className={thin ? `${resultStyles.stepTabs} ${resultStyles.thinSteps}` : resultStyles.stepTabs}>
      {steps.map((step, index) => (
        <button
          key={step.id}
          type="button"
          className={resultStyles.stepTab}
          data-near={Math.abs(index - selected) <= 1 ? "true" : undefined}
          aria-current={selectedId === step.id ? "step" : undefined}
          disabled={step.disabled}
          onClick={() => onSelect?.(step.id)}
        >
          {step.valid ? "✓ " : `${index + 1} `}{step.title}
        </button>
      ))}
    </nav>
  );
}

/**
 * The right column frame ("定位清单"); the checklist itself is `CaptureChecklist`. With `head` (POSITIONING-LAYOUT, Owner
 * 2026-12-08) the page's title, state and steps sit above it and "定位清单" becomes a small line; `actions` sit at its foot.
 */
export function PositioningResultPanel({ subtitle, bodyRef, children, head, actions }: {
  subtitle: string;
  bodyRef?: Ref<HTMLDivElement>;
  children: ReactNode;
  head?: ReactNode;
  actions?: ReactNode;
}) {
  return (
    <div className={head ? `${resultStyles.panel} ${resultStyles.panelWithHead}` : resultStyles.panel}>{head}
      <header><DisplayHeading as="h2">定位清单</DisplayHeading><p>{subtitle}</p></header>
      <div className={resultStyles.body} ref={bodyRef}>{children}</div>
      {actions && <div className={resultStyles.panelActions}>{actions}</div>}</div>
  );
}

/** The top of the right column: the work's title, its plan and step ("整体规划 · 第 1 步进行中 · 已记 2/6"), 工作信息, the steps. */
export function PositioningPanelHead({ title, status, onWorkInfo, steps }: {
  title: string; status: string; onWorkInfo?: () => void; steps: ReactNode;
}) {
  return (
    <div className={resultStyles.panelHead}>
      <div className={resultStyles.panelTitle}>
        <DisplayHeading as="h1">{title}</DisplayHeading>
        <button type="button" onClick={onWorkInfo}><Info size={13} aria-hidden="true"/>工作信息</button>
      </div>
      <p>{status}</p>
      {steps}
    </div>
  );
}

/** A phone's one row above the conversation: the title, the step under it, and the 清单 button that opens the sheet. */
export function PositioningPhoneBar({ title, step, count, onChecklist }: {
  title: string; step: string; count?: string; onChecklist: () => void;
}) {
  return (
    <>
      <span className={resultStyles.phoneTitle}><strong>{title}</strong><small>{step}</small></span>
      <button type="button" className={resultStyles.phoneChecklist} onClick={onChecklist}>
        <ListChecks size={16} aria-hidden="true"/>清单{count && <small>{count}</small>}</button>
    </>
  );
}

/** Reopens the right column on a wide screen once it was closed; the only control left above the conversation. */
export function PositioningPanelExpand({ onExpand }: { onExpand: () => void }) {
  return <button type="button" className={resultStyles.panelExpand} aria-label="展开右边栏" onClick={onExpand}><PanelRightOpen size={18}/></button>;
}

/** "已记 2/6": how many of the shown step's fields hold something, counting the user's unsaved edits (v5). */
export function recordedCount(info: { schema: Array<{ id: string }>; values?: Record<string, { value?: string }> } | undefined,
  edits: Record<string, { value?: string }> | undefined) {
  if (!info?.schema.length) return "";
  const filled = info.schema.filter(field => (edits?.[field.id] ?? info.values?.[field.id])?.value?.trim()).length;
  return `${filled}/${info.schema.length}`;
}
