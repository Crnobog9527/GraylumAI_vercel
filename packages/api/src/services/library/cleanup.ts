/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
import type { SupabaseClient } from '@supabase/supabase-js';
import { libraryRpc } from './rpc';
import { canonicalPath, imageParts } from './content';
import { libraryStorage, type LibraryStorage } from './storage';
import { startScheduledJobRun, finishScheduledJobRun } from '../scheduledJobRuns';
import { scheduleErasureManifestSync } from '../accountErasure/offdbManifest';

type Reservation = {
  image_parts?: number | null; actor_id: string; document_id: string; original_path: string; text_path: string | null;
  cleanup: boolean; closed: boolean; status: string; original_guard_until: string; text_guard_until: string | null;
};
type SweepOptions = { actorId?: string; documentId?: string; limit?: number; storage?: LibraryStorage; budgetMs?: number };

/**
 * One pass over the deletions waiting for cleanup: the work itself, without the backlog count. Upload and delete requests
 * sweep a few rows on the way and never look at the count, so they call this and save the count's round trip.
 */
export async function sweepLibrary(client: SupabaseClient, options: SweepOptions = {}) {
  const storage = options.storage ?? libraryStorage(client);
  const started = Date.now();
  const rows = await libraryRpc<Reservation[]>(client, 'library_cleanup_candidates', {
    a: options.actorId ?? null, n: options.limit ?? 50, did: options.documentId ?? null,
  });
  let checked = 0; let released = 0; let failed = 0;
  for (const row of rows) {
    if (Date.now() - started > (options.budgetMs ?? 35_000)) break;
    checked++;
    try {
      await libraryRpc(client, 'library_cleanup_touch', { a: row.actor_id, did: row.document_id });
      const expired = Date.now() > Math.max(Date.parse(row.original_guard_until),
        row.text_guard_until ? Date.parse(row.text_guard_until) : 0);
      if (row.closed || row.status === 'uploading' && expired) {
        const deletion = await libraryRpc<{ status: string }>(client, 'library_delete', {
          a: row.actor_id, did: row.document_id, closed: true, unfinished_only: !row.closed, expiry_only: !row.closed,
        });
        // A stale uploading candidate may already have published. The locked RPC decides;
        // never touch Storage unless that transaction actually marked it for deletion.
        row.cleanup = deletion.status === 'deleting';
        // Open-account expiry deletions are recorded for the off-database manifest (0227).
        if (row.cleanup && !row.closed) scheduleErasureManifestSync(client);
      }
      let absent = false;
      if (row.cleanup) {
        absent = true;
        const parts = row.image_parts == null ? [] : imageParts(row.original_path, row.image_parts);
        for (const path of [...parts, row.original_path, row.text_path].filter((p): p is string => p !== null)) {
          // Read before retrying a durable deletion; after an uncertain outcome the next sweep does the same.
          if (!await storage.absent(path)) await storage.remove(path);
          absent = await storage.absent(path) && absent;
        }
      }
      if (await libraryRpc<boolean>(client, 'library_cleanup_observe', {
        a: row.actor_id, did: row.document_id, absent,
      })) released++;
    } catch { failed++; }
  }
  return { checked, released, failed, budgetExhausted: checked < rows.length };
}

/** The same pass followed by the backlog count, for the callers that report or act on it (the cron, account erasure). */
export async function cleanupLibrary(client: SupabaseClient, options: SweepOptions = {}) {
  const { checked, released, failed, budgetExhausted } = await sweepLibrary(client, options);
  const backlog = await libraryRpc<{ pending: number; overdue: number; oldestDeletedAt: string | null }>(
    client, 'library_cleanup_backlog', { a: options.actorId ?? null },
  );
  return { checked, released, failed, ...backlog, budgetExhausted };
}

/** Batch ownership lookup means retained/claimed objects never consume one network round trip each.
 * On a partial page, every processed orphan is removed, so rescanning makes forward progress. */
export async function cleanupOrphanPage(client: SupabaseClient, storage: LibraryStorage,
  page: { paths: string[]; cursor: string | null }, started: number) {
  const paths = page.paths.filter(canonicalPath);
  const claimed = new Set(await libraryRpc<string[]>(client, 'library_paths_claimed', { paths }));
  let orphans = 0;
  let complete = true;
  for (const path of paths) {
    if (claimed.has(path)) continue;
    if (Date.now() - started > 45_000) { complete = false; break; }
    if (!await storage.absent(path)) await storage.remove(path);
    if (!await storage.absent(path)) throw new Error('LIBRARY_STORAGE_UNAVAILABLE');
    orphans++;
  }
  return { orphans, unknownPaths: page.paths.length - paths.length, complete };
}

// REL-1 core 7 (6) drill (#1420): the batch, not the 35 s budget, bounds throughput. Staging took about 9 s per 50 rows,
// so 100 (the most library_cleanup_candidates allows) keeps the budget's margin and doubles what clears within 24 hours.
export const LIBRARY_CRON_BATCH = 100;
const R2_CURSOR = 'r2:';
export async function runLibraryCleanup(client: SupabaseClient) {
  const started = Date.now();
  const runId = await startScheduledJobRun({ supabase: client, jobKey: 'library_cleanup', triggerSource: 'cron' });
  try {
    const result = await cleanupLibrary(client, { limit: LIBRARY_CRON_BATCH });
    // Persist only the storage continuation, never signed URLs, names or content.
    const previous = await client.from('scheduled_job_runs').select('summary').eq('job_key', 'library_cleanup')
      .neq('id', runId).not('finished_at', 'is', null).order('started_at', { ascending: false }).limit(1).maybeSingle();
    if (previous.error) throw new Error('LIBRARY_UNAVAILABLE');
    // STORAGE-R2: R2 continuation tokens are stored as `r2:<token>`; an older Supabase cursor is not R2's and starts over.
    const saved = previous.data?.summary?.scanCursor;
    const cursor = typeof saved === 'string' && saved.startsWith(R2_CURSOR) ? saved.slice(R2_CURSOR.length) : undefined;
    const storage = libraryStorage(client);
    const page = await storage.scan('', cursor);
    const orphanResult = await cleanupOrphanPage(client, storage, page, started);
    const { orphans, unknownPaths, complete } = orphanResult;
    // STORAGE-R2: files are no longer rows of Supabase's storage.objects, so its write guard (0376) sees nothing. The same
    // protection now comes from the upload URL itself: it can create the path once (If-None-Match, never overwrite a checked
    // file) and expires after two hours, inside the reservation's guard window that cleanup and erasure wait out.
    const next = complete ? page.cursor : (cursor ?? null);
    const summary = { ...result, orphans, unknownPaths, scanCursor: next === null ? null : R2_CURSOR + next };
    const bad = result.failed || unknownPaths;
    await finishScheduledJobRun({ supabase: client, runId, status: bad ? 'error' : 'success', summary });
    return summary;
  } catch {
    await finishScheduledJobRun({ supabase: client, runId, status: 'error', error: 'LIBRARY_CLEANUP_FAILED' });
    throw new Error('LIBRARY_CLEANUP_FAILED');
  }
}
