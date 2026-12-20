/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
import type { SupabaseClient } from '@supabase/supabase-js';
import { sampleFolder, storageFor } from '../lib/fileStore';
import { TICKET_ATTACHMENT_BUCKET } from '../lib/ticketAttachments';
import { finishScheduledJobRun, startScheduledJobRun } from './scheduledJobRuns';

const BATCH = 100;
/** Attachments looked at per run (a random part of the folder; over the daily runs every one is seen). */
const SAMPLE = 5000;
const DAY_MS = 24 * 60 * 60_000;

/**
 * Removes ticket attachments older than 24 hours that no ticket or reply refers to. STORAGE-R2: the files are listed in R2
 * (a sample, sampleFolder) and the database names which of them are orphans (ticket_attachments_orphaned_among).
 * Deletion goes through the file store only. Object names are never persisted or returned, only counts.
 */
export async function runTicketAttachmentCleanup(client: SupabaseClient & { fileStorage?: unknown }, budgetMs = 40_000,
  now = Date.now()) {
  const started = Date.now();
  const runId = await startScheduledJobRun({ supabase: client, jobKey: 'ticket_attachments_cleanup', triggerSource: 'cron' });
  let removed = 0;
  let failed = 0;
  let more = false;
  try {
    const bucket = storageFor(client).from(TICKET_ATTACHMENT_BUCKET);
    const sampled = await sampleFolder(bucket, { max: SAMPLE });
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
    more ||= sampled.length >= SAMPLE;
    const summary = { removed, failed, more };
    await finishScheduledJobRun({ supabase: client, runId, status: failed ? 'error' : 'success', summary });
    return summary;
  } catch {
    await finishScheduledJobRun({ supabase: client, runId, status: 'error', summary: { removed, failed },
      error: 'TICKET_ATTACHMENTS_CLEANUP_FAILED' });
    throw new Error('TICKET_ATTACHMENTS_CLEANUP_FAILED');
  }
}
