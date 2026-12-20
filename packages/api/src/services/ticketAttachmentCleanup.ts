/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
import type { SupabaseClient } from '@supabase/supabase-js';
import { scanFolder, storageFor } from '../lib/fileStore';
import { TICKET_ATTACHMENT_BUCKET } from '../lib/ticketAttachments';
import { finishScheduledJobRun, readScanCursor, startScheduledJobRun } from './scheduledJobRuns';

const BATCH = 100;
/** Attachments looked at per run; the scan goes on from where the last run stopped and wraps around. */
const SAMPLE = 5000;
const DAY_MS = 24 * 60 * 60_000;
const JOB = 'ticket_attachments_cleanup';

/**
 * Removes ticket attachments older than 24 hours that no ticket or reply refers to. STORAGE-R2: the files are listed in R2
 * (scanFolder, resumed from the last run) and the database names which of them are orphans (ticket_attachments_orphaned_among).
 * Deletion goes through the file store only. Only counts are returned; the run record keeps counts and the scan position.
 */
export async function runTicketAttachmentCleanup(client: SupabaseClient & { fileStorage?: unknown }, budgetMs = 40_000,
  now = Date.now()) {
  const started = Date.now();
  const runId = await startScheduledJobRun({ supabase: client, jobKey: JOB, triggerSource: 'cron' });
  let removed = 0;
  let failed = 0;
  let more = false;
  let after = '';
  try {
    after = await readScanCursor(client, JOB);
    const bucket = storageFor(client).from(TICKET_ATTACHMENT_BUCKET);
    const scan = await scanFolder(bucket, { after, max: SAMPLE });
    const sampled = scan.objects;
    const old = sampled.filter(object => now - Date.parse(object.createdAt) > DAY_MS).map(object => object.name);
    for (let at = 0; at < old.length && Date.now() - started < budgetMs; at += 1000) {
      const orphans = await client.rpc('ticket_attachments_orphaned_among', { p_names: old.slice(at, at + 1000) });
      if (orphans.error || !Array.isArray(orphans.data)) throw new Error('TICKET_ORPHANS_UNAVAILABLE');
      const names = orphans.data.filter((name): name is string => typeof name === 'string');
      for (let batch = 0; batch < names.length; batch += BATCH) {
        if (Date.now() - started >= budgetMs) { more = true; break; }
        const chunk = names.slice(batch, batch + BATCH);
        const result = await bucket.remove(chunk);
        const count = result.error || !Array.isArray(result.data) ? 0 : result.data.length;
        removed += count;
        failed += chunk.length - count;
      }
    }
    more ||= scan.next !== '';
    // Only the scan position is kept (an object name, no content); a run cut short by the budget looks at the same part again.
    const summary = { removed, failed, more };
    // The scan position stays in the run record (never in the HTTP answer); a run cut short by the budget starts there again.
    await finishScheduledJobRun({ supabase: client, runId, status: failed ? 'error' : 'success',
      summary: { ...summary, scanCursor: Date.now() - started < budgetMs ? scan.next : after } });
    return summary;
  } catch {
    await finishScheduledJobRun({ supabase: client, runId, status: 'error', summary: { removed, failed, scanCursor: after },
      error: 'TICKET_ATTACHMENTS_CLEANUP_FAILED' });
    throw new Error('TICKET_ATTACHMENTS_CLEANUP_FAILED');
  }
}
