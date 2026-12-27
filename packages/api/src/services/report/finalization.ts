/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
import { TRPCError } from '@trpc/server';
import type { SupabaseClient } from '@supabase/supabase-js';
import { z } from 'zod';
import { isEmailVerified } from '../../lib/auth';
import { reportBodyText } from '../../shared/reportData';
import { reportStrategy, storedReportData, type ReportStrategy } from './strategy';

import { addAccountInput } from '../publishMonitor/accounts';
import { platformComingSoon } from '../../shared/platformAvailability';

const uuid = z.string().uuid();
export const reportDocumentInput = z.object({ executionId: uuid }).strict();
export const reportEditInput = reportDocumentInput.extend({
  requestId: uuid,
  expectedRevision: z.number().int().nonnegative(),
  // The limit counts the report text only; the unchanged data block rides along (Owner's choice B, REPORT-VISUAL).
  body: z.string().min(1).max(120000).refine(body => [...reportBodyText(body)].length <= 12000),
}).strict();
const revision = z.number().int().nonnegative().safe();
const existing = z.object({ projectId: uuid, revision, uiRevision: revision });
const choicesSchema = z.object({
  accounts: z.array(existing.extend({ platform: z.string(), name: z.string() })),
  bound: uuid.nullable(), positionBusinessId: uuid.optional(), taken: z.array(z.string()),
});
export type ReportAccounts = z.infer<typeof choicesSchema>;
export type ReportTarget = z.infer<typeof reportFinalizeInput>['target'];
export const reportFinalizeInput = reportDocumentInput.extend({
  requestId: uuid,
  expectedRevision: z.number().int().nonnegative(),
  target: z.discriminatedUnion('kind', [
    existing.extend({ kind: z.literal('existing') }).strict(),
    addAccountInput.omit({ businessId: true }).extend({ kind: z.literal('new'),
      platform: addAccountInput.shape.platform.refine(p => !platformComingSoon(p)) }).strict(),
  ]),
  expectedBodyHash: z.string().regex(/^[a-f0-9]{64}$/),
}).strict();

const errors: Record<string, 'FORBIDDEN' | 'CONFLICT' | 'BAD_REQUEST'> = {
  REPORT_ACCOUNT_REQUIRED: 'BAD_REQUEST',
  REPORT_ACCOUNT_CONFLICT: 'CONFLICT',
  OPC_VERSION_CONFLICT: 'CONFLICT',
  PUBLISH_MONITOR_PLATFORM_HAS_ACCOUNT: 'CONFLICT',
  PUBLISH_MONITOR_ACCOUNT_EXISTS_ELSEWHERE: 'CONFLICT',
  OPC_BUSINESS_ARCHIVED: 'FORBIDDEN',
  REPORT_SOURCE_CONFLICT: 'CONFLICT',
  REPORT_CONFIRMATION_REQUIRED: 'CONFLICT',
  REPORT_EXECUTION_REQUIRED: 'BAD_REQUEST',
  REPORT_NOT_COMPLETE: 'BAD_REQUEST',
  REPORT_BODY_INVALID: 'BAD_REQUEST',
  REPORT_EVIDENCE_CAPACITY: 'BAD_REQUEST',
  REPORT_VERSION_CONFLICT: 'CONFLICT',
  REPORT_REQUEST_CONFLICT: 'CONFLICT',
  REPORT_ALREADY_FINALIZED: 'CONFLICT',
  REPORT_DATA_INVALID: 'CONFLICT',
  REPORT_AUTH_REQUIRED: 'FORBIDDEN',
  CONTENT_ERASED: 'FORBIDDEN',
};

/** No model admission or billing: the database owns source, version and publish checks. */
export function reportFinalizationService(user: SupabaseClient, admin: SupabaseClient | null) {
  async function call(action: 'read' | 'save' | 'finalize', input: {
    executionId: string; requestId?: string; expectedRevision?: number;
    body?: string; expectedBodyHash?: string; target?: ReportTarget;
  }) {
    try {
      if (!admin) throw new Error('REPORT_UNAVAILABLE');
      const auth = await user.auth.getUser();
      if (auth.error || !auth.data.user || !isEmailVerified(auth.data.user)) throw new Error('REPORT_AUTH_REQUIRED');
      const actorId = auth.data.user.id;
      const rpc = async (name: 'read' | 'save' | 'finalize', reportData: unknown = null) => {
        const { data, error } = await admin.rpc(name === 'finalize' ? 'report_account_finalize' : 'report_document', {
          p_actor_id: actorId,
          p_execution_id: input.executionId,
          p_request_id: input.requestId ?? null,
          p_expected_revision: input.expectedRevision ?? null,
          p_expected_body_hash: input.expectedBodyHash ?? null,
          ...(name === 'finalize' ? { p_target: input.target, p_report_data: reportData } : { p_action: name, p_body: input.body ?? null }),
        }).abortSignal(AbortSignal.timeout(10000));
        if (error) throw error;
        return data as DocumentRow;
      };
      let reportData: unknown = null;
      if (action === 'finalize') {
        // The data is checked from the very body being finalized; the database refuses it for any other body.
        const current = await rpc('read');
        if (!current.finalized && current.bodyHash === input.expectedBodyHash)
          reportData = storedReportData(await reportStrategy(admin, actorId, input.executionId, current), current.bodyHash);
      }
      const doc = await rpc(action, reportData);
      const result = answer(doc, await reportStrategy(admin, actorId, input.executionId, doc));
      if (doc.draftId && doc.candidate && !doc.finalized) {
        // Keep reading/editing available if the account list can't load. Confirmation stays disabled.
        try {
          const accounts = await admin.rpc('report_account_choices', { p_actor_id: actorId, p_draft_id: doc.draftId })
            .abortSignal(AbortSignal.timeout(5000));
          if (!accounts.error) result.choices = choicesSchema.safeParse(accounts.data).data;
        } catch { /* The confirmation dialog offers a retry. */ }
      }
      return result;
    } catch (error) {
      const message = error && typeof error === 'object' && 'message' in error ? String(error.message) : '';
      throw new TRPCError({ code: errors[message] ?? 'SERVICE_UNAVAILABLE',
        message: errors[message] ? message : 'REPORT_UNAVAILABLE', cause: error });
    }
  }
  return {
    read: (value: unknown) => call('read', reportDocumentInput.parse(value)),
    save: (value: unknown) => call('save', reportEditInput.parse(value)),
    finalize: (value: unknown) => call('finalize', reportFinalizeInput.parse(value)),
  };
}

type DocumentRow = Omit<ReportDocument, 'strategy'> & { draftId?: string };

/** Only the documented fields reach the page. */
function answer(doc: DocumentRow, strategy: ReportStrategy): ReportDocument {
  return { executionId: doc.executionId, revision: doc.revision, body: doc.body, bodyHash: doc.bodyHash,
    manuallyEdited: doc.manuallyEdited, completeness: doc.completeness, candidate: doc.candidate, finalized: doc.finalized,
    destinationId: doc.destinationId, versionId: doc.versionId, version: doc.version, next: doc.next, strategy };
}

export type ReportDocument = {
  choices?: ReportAccounts;
  destinationId?: string;
  executionId: string;
  revision: number;
  body: string;
  bodyHash: string;
  manuallyEdited: boolean;
  completeness: string | null;
  candidate: boolean;
  finalized: boolean;
  versionId: string | null;
  version: number | null;
  next: { kind: 'first_week_topics'; draftId: string; sourceVersionId: string } | null;
  /** REPORT-VISUAL: the checked strategy data (null without a data block). */
  strategy: ReportStrategy;
};
