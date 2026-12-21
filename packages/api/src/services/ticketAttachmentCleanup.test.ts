/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
import { describe, expect, it, vi } from 'vitest';
import type { SupabaseClient } from '@supabase/supabase-js';
import { runTicketAttachmentCleanup } from './ticketAttachmentCleanup';

const NOW = Date.parse('2026-12-20T12:00:00Z');
const OLD = new Date(NOW - 25 * 3_600_000).toISOString();
const NEW = new Date(NOW - 23 * 3_600_000).toISOString();

/** Stored attachments (name -> stored at), listed by name as R2 lists them; the database names the orphans. */
function setup(stored: Record<string, string>, orphans = (asked: string[]) => asked,
  removeResult = (names: string[]) => ({ data: names.map(name => ({ name })), error: null })) {
  const runs: Array<Record<string, unknown>> = [];
  const rpc = vi.fn(async (_name: string, args: { p_names: string[] }) => ({ data: orphans(args.p_names), error: null }));
  const remove = vi.fn(async (names: string[]) => removeResult(names));
  const listFrom = vi.fn(async (options: { startAfter: string; limit: number }) => {
    const after = Object.keys(stored).sort().filter(name => name > options.startAfter);
    return { data: { objects: after.slice(0, options.limit).map(name => ({ name, createdAt: stored[name], size: 1 })),
      truncated: after.length > options.limit }, error: null };
  });
  const lastSummary = () => [...runs].reverse().find(row => 'summary' in row)?.summary ?? {};
  const from = vi.fn(() => {
    const query = { select: () => query, eq: () => query, not: () => query, order: () => query, limit: () => query,
      maybeSingle: async () => ({ data: { summary: lastSummary() }, error: null }),
      insert: (row: Record<string, unknown>) => { runs.push(row); return { select: () => ({ single: async () => ({ data: { id: 'run' }, error: null }) }) }; },
      update: (row: Record<string, unknown>) => { runs.push(row); return { eq: async () => ({ error: null }) }; } };
    return query;
  });
  const client = { rpc, from, fileStorage: { from: vi.fn(() => ({ remove, listFrom })) } } as unknown as SupabaseClient;
  return { client, rpc, remove, listFrom, runs };
}
const names = (n: number, prefix = 'p') => Array.from({ length: n }, (_, i) => `${prefix}/${String(i).padStart(4, '0')}.png`);
const all = (list: string[], at: string) => Object.fromEntries(list.map(name => [name, at]));

describe('ticket attachment cleanup', () => {
  it('asks the database only about attachments older than a day, removes its orphans and records counts only', async () => {
    const f = setup({ ...all(names(2, 'a'), OLD), ...all(names(1, 'z'), NEW) });
    expect(await runTicketAttachmentCleanup(f.client, 40_000, NOW)).toEqual({ removed: 2, failed: 0, more: false });
    expect(f.rpc).toHaveBeenCalledExactlyOnceWith('ticket_attachments_orphaned_among', { p_names: names(2, 'a') });
    expect(f.remove).toHaveBeenCalledExactlyOnceWith(names(2, 'a'));
    expect(f.runs.at(-1)).toMatchObject({ status: 'success', summary: { removed: 2, failed: 0, more: false } });
    expect(f.runs.at(-1)!.summary).toMatchObject({ scanCursor: '' });
  });
  it('keeps what the database still needs (referenced, in flight, or of an account being erased)', async () => {
    const f = setup(all(names(3), OLD), asked => asked.slice(0, 1));
    expect(await runTicketAttachmentCleanup(f.client, 40_000, NOW)).toEqual({ removed: 1, failed: 0, more: false });
    expect(f.remove).toHaveBeenCalledExactlyOnceWith(names(1));
  });
  it('removes in batches of 100 and asks at most 1000 names at a time', async () => {
    const f = setup(all(names(1500), OLD));
    expect(await runTicketAttachmentCleanup(f.client, 40_000, NOW)).toEqual({ removed: 1500, failed: 0, more: false });
    expect(f.rpc.mock.calls.map(call => (call[1] as { p_names: string[] }).p_names.length)).toEqual([1000, 500]);
    expect(f.remove).toHaveBeenCalledTimes(15);
  });
  it('goes on from where the last run stopped, and only counts reach the HTTP answer', async () => {
    const f = setup(all(names(7000), OLD));
    const first = await runTicketAttachmentCleanup(f.client, 40_000, NOW);
    expect(first).toEqual({ removed: 5000, failed: 0, more: true });
    expect(f.runs.at(-1)!.summary).toMatchObject({ scanCursor: names(7000)[4999] });
    expect(await runTicketAttachmentCleanup(f.client, 40_000, NOW)).toEqual({ removed: 2000, failed: 0, more: false });
    expect(f.runs.at(-1)!.summary).toMatchObject({ scanCursor: '' });
  });
  it('a failed deletion is counted and fails the run', async () => {
    const f = setup(all(names(3), OLD), undefined, () => ({ data: null, error: { message: 'down' } } as never));
    expect(await runTicketAttachmentCleanup(f.client, 40_000, NOW)).toEqual({ removed: 0, failed: 3, more: false });
    expect(f.runs.at(-1)).toMatchObject({ status: 'error' });
  });
  it('records an error run when the files or the orphans cannot be listed', async () => {
    const f = setup(all(names(1), OLD)); f.rpc.mockResolvedValueOnce({ data: null, error: { message: 'x' } } as never);
    await expect(runTicketAttachmentCleanup(f.client, 40_000, NOW)).rejects.toThrow('TICKET_ATTACHMENTS_CLEANUP_FAILED');
    expect(f.runs.at(-1)).toMatchObject({ status: 'error', error: 'TICKET_ATTACHMENTS_CLEANUP_FAILED' });
    expect(f.remove).not.toHaveBeenCalled();
    const g = setup({}); g.listFrom.mockResolvedValueOnce({ data: null, error: new Error('down') } as never);
    await expect(runTicketAttachmentCleanup(g.client, 40_000, NOW)).rejects.toThrow('TICKET_ATTACHMENTS_CLEANUP_FAILED');
  });
});
