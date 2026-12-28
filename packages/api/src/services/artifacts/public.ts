/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
import { z } from "zod";
import { reportBodyText, type ReportData } from "../../shared/reportData";
import { reportDataLines, reportProse } from "../../shared/reportDataText";
const uuid = z.string().uuid();
export const publicWorkflowSchema = z.object({
  id: z.string(),
  version: z.number(),
  kind: z.enum(["social", "document"]),
  /**
   * Read-only flag: the flow writes a full report that is finalized into the official version (REPORT-GEN, R5).
   * Only whether it is configured; the manifest itself (sections, resources, limits) is never exposed.
   * Accepts the stored manifest or an already projected flag, so projecting twice keeps the answer.
   */
  reportGeneration: z.unknown().optional().transform(value => value === true || (typeof value === "object" && value !== null)),
  steps: z.array(
    z.object({
      id: z.string(),
      title: z.string(),
      dependsOn: z.array(z.string()),
      minLength: z.number(),
      maxLength: z.number(),
      requiresEvidence: z.boolean(),
    }),
  ),
  report: z.object({
    id: z.string(),
    version: z.number(),
    title: z.string(),
    sections: z.array(z.object({ title: z.string(), stepId: z.string() })),
  }),
});
export type PublicWorkflow = z.infer<typeof publicWorkflowSchema>;
export const generationStatusSchema = z.object({
  requestId: uuid, stepId: z.string(), state: z.enum(['prepared', 'dispatched', 'responded', 'succeeded', 'refunded', 'unknown']),
  reservedCredits: z.number().int().nonnegative(), chargedCredits: z.number().int().nonnegative().nullable(),
  candidateId: uuid.nullable(), createdAt: z.string(),
  failureCode: z.literal('provider_rate_limited').nullish(),
});
export const snapshotSchema = z.object({
  generations: generationStatusSchema.array().optional(),
  projectId: uuid,
  roundId: uuid,
  skillId: uuid,
  state: z.enum(["draft", "published", "abandoned"]),
  currentVersion: z.number(),
  revisionId: uuid,
  packageHash: z.string(),
  workflowHash: z.string(),
  templateHash: z.string(),
  workflow: publicWorkflowSchema,
  steps: z.record(
    z.string(),
    z.object({
      body: z.string().nullable(),
      version: z.number(),
      reviewVersion: z.number(),
      evidenceIds: z.array(uuid),
      provenanceIds: z.array(uuid),
      confirmationId: uuid.nullable(),
      valid: z.boolean(),
      available: z.boolean().optional(),
    }),
  ),
  evidence: z.array(
    z.object({
      id: uuid,
      kind: z.string(),
      supersedes: uuid.nullable(),
      hash: z.string().nullable(),
      createdAt: z.string(),
      available: z.boolean(),
      payload: z.json(),
    }),
  ),
  candidates: z.array(
    z.object({
      id: uuid,
      stepId: z.string(),
      body: z.string().nullable(),
      evidenceIds: z.array(uuid),
      directEvidenceIds: z.array(uuid).max(64).nullable(),
    }),
  ),
  confirmations: z.array(
    z.object({
      id: uuid,
      stepId: z.string(),
      version: z.number(),
      reviewVersion: z.number(),
      body: z.string().nullable(),
      evidenceIds: z.array(uuid),
    }),
  ),
});
export type ArtifactSnapshot = z.infer<typeof snapshotSchema>;
export const projectSchema = z.object({
  linkedAccount: z.string().nullable().optional(),
  workKind: z.enum(["legacy", "script"]).optional(),
  sourceProjectId: uuid.nullable().optional(),
  title: z.string(),
  projectId: uuid,
  moduleId: uuid,
  skillId: uuid,
  account: z.string().nullable(),
  currentVersion: z.number(),
  createdAt: z.string(),
});
export const roundSchema = z.object({
  roundId: uuid,
  state: z.enum(["draft", "published", "abandoned"]),
  revisionId: uuid,
  packageHash: z.string(),
  workflowHash: z.string(),
  templateHash: z.string(),
  version: z.number().nullable(),
  createdAt: z.string(),
});
export type ArtifactProject = z.infer<typeof projectSchema>;
export type ArtifactRound = z.infer<typeof roundSchema>;
export const reportSchema = z.object({
  sourceAvailable: z.boolean().optional(),
  available: z.boolean(),
  reason: z.string().optional(),
  version: z.number().optional(),
  id: uuid.optional(),
  hash: z.string().optional(),
  report: z
    .object({
      title: z.string(),
      generatedReport: z.union([
        z.object({
          executionId: uuid, evidenceId: uuid, revision: z.number().int().nonnegative(),
          body: z.string(), bodyHash: z.string(), manuallyEdited: z.boolean(),
          /** REPORT-VISUAL (0300): the checked strategy data stored at 定稿. */
          data: z.unknown().optional(),
        }),
        z.object({
          source: z.enum(['restore', 'adapt']), sourceVersionId: uuid, derivationId: uuid,
          body: z.string(), bodyHash: z.string(), manuallyEdited: z.boolean(), data: z.unknown().optional(),
        }),
        // R14: an adopted review revision whose field changes the user confirmed.
        z.object({
          source: z.literal('review_revision'), revisionId: uuid, sourceVersionId: uuid,
          body: z.string(), bodyHash: z.string(), manuallyEdited: z.literal(false), fieldsSynced: z.literal(true),
          /** 0300: the revised version keeps the strategy data of the version it revises (text-only revision). */
          data: z.unknown().optional(), dataFrom: z.literal('source_version').optional(),
        }),
      ]).optional(),
      sections: z.array(
        z.object({
          title: z.string(),
          stepId: z.string(),
          body: z.string(),
          confirmationId: uuid,
          evidenceIds: z.array(uuid),
        }),
      ),
      sources: z.array(z.object({ id: uuid }).passthrough()),
      limitations: z.string(),
    })
    .passthrough()
    .optional(),
});
export type ArtifactReport = z.infer<typeof reportSchema>;
// Render untrusted text as literal Markdown, including raw HTML, images and links.
export function literalMarkdown(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/([\\`*_{}\[\]()#+.!|~\-])/g, "\\$1");
}
/**
 * REPORT-VISUAL §6.3: the stored strategy data as "策略要点", every field by the shared definitions (the same
 * columns as the page), escaped like the body. Never the raw JSON; nothing for a report without data.
 */
function strategyMarkdown(report: { data?: unknown }): string[] {
  const stored = storedData.safeParse(report.data);
  if (!stored.success) return [];
  return ['## 策略要点', ...reportDataLines(stored.data.data as ReportData, stored.data.textEdited, literalMarkdown)];
}
const storedData = z.object({ data: z.record(z.string(), z.unknown()), textEdited: z.array(z.string()).default([]) }).passthrough();

export function reportMarkdown(value: ArtifactReport): string {
  if (!value.available || !value.report)
    throw new Error("ARTIFACT_EVIDENCE_UNAVAILABLE");
  const r = value.report;
  return (
    [
      `# ${literalMarkdown(r.title)}`,
      `版本：${value.version}`,
      ...(r.generatedReport
        ? [literalMarkdown(reportProse(reportBodyText(r.generatedReport.body))),
          'source' in r.generatedReport
            ? { review_revision: '评审修订稿（字段已同步）', restore: '历史恢复稿', adapt: '平台适配稿' }[r.generatedReport.source]
          : r.generatedReport.manuallyEdited ? '报告已手动修改' : '模型报告定稿', ...strategyMarkdown(r.generatedReport)]
        : r.sections.map(
        (s) =>
          `## ${literalMarkdown(s.title)}\n\n${literalMarkdown(s.body)}\n\n来源：${s.evidenceIds.join(", ") || "未提供"}`,
      )),
      "## 来源记录",
      ...r.sources.map((s) => literalMarkdown(JSON.stringify(s))),
      "## 局限",
      literalMarkdown(
        typeof r.limitations === "string"
          ? r.limitations
          : JSON.stringify(r.limitations),
      ),
      `报告校验：${value.hash}`,
    ].join("\n\n") + "\n"
  );
}

export const saveVersionConflictMessage = "保存版本已变化；本地输入已保留，请加载服务端版本并比较。";
export const candidateInvalidatedMessage = "成果依据已变化，本次保存未提交。请重新生成，或放弃本地修改。";

export const saveRoundClosedMessage = "本轮已结束，本次保存未提交。已载入保存的成果。";
