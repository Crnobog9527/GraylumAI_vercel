/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
import { expect, it, vi } from 'vitest';
import { confirmLegacyWork, previewLegacyWork, readPlatformHistory, readPreparation, requestCancellation, updateWorkBasis } from './store';
import { workBasisCommand } from '../../shared/growth/workBasis';

const id = (n: number) => `42000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const key = { businessId: id(1), workItemId: id(2) };
const common = { ...key, requestId: id(3), manifestRevision: 2, previewHash: 'a'.repeat(64), confirmed: true as const };
const actor = id(4);
const target = { ...common, targetId: id(5), targetRevision: 2, selectedId: id(6), fields: {} };
it('uses only the authenticated actor and fixed operations for basis changes and cancellation', async () => {
  const rpc = vi.fn().mockResolvedValueOnce({ data: { manifestRevision: 3, revision: 3, versionId: id(7) } })
    .mockResolvedValueOnce({ data: { manifestRevision: 3, sessionId: id(8) } })
    .mockResolvedValueOnce({ data: { publicationId: id(9), revision: 4 } });
  await updateWorkBasis({ rpc }, actor, { scope: 'target', ...target });
  expect(rpc).toHaveBeenCalledWith('growth_platform_save', { a: actor, p: { ...target, action: 'rebase' } });
  await updateWorkBasis({ rpc }, actor, { scope: 'shared', ...common });
  expect(rpc).toHaveBeenCalledWith('growth_shared_basis', { a: actor, p: common });
  const cancel = { ...key, requestId: id(10), publicationId: id(9), revision: 3 };
  await requestCancellation({ rpc }, actor, cancel);
  expect(rpc).toHaveBeenCalledWith('growth_request_cancel', { a: actor, p: cancel });
  for (const extra of [{ actor }, { action: 'simulate' }, { assets: [] }, { confirmed: false }, { fields: { title: 'x' } }]) {
    expect(workBasisCommand.safeParse({ ...target, scope: 'target', ...extra }).success).toBe(false);
  }
});
it('refuses unrelated or expanded responses', async () => {
  const view = { workItemId: key.workItemId, manifestRevision: 1, version: 1, targets: [], sharedReview: null };
  const rpc = vi.fn().mockResolvedValueOnce({ data: view }).mockResolvedValueOnce({ data: { ...view, workItemId: id(11) } })
    .mockResolvedValueOnce({ data: { ...view, messages: [] } });
  expect(await readPreparation({ rpc }, actor, key)).toEqual(view);
  await expect(readPreparation({ rpc }, actor, key)).rejects.toThrow('GROWTH_UNAVAILABLE');
  await expect(readPreparation({ rpc }, actor, key)).rejects.toThrow('GROWTH_UNAVAILABLE');
});

it('restricts history to the requested target and version and accepts unavailable text', async () => {
  const input = { ...key, targetId: id(8), version: 2 };
  const result = { workItemId: key.workItemId, targetId: input.targetId, version: 2, content: null };
  const rpc = vi.fn().mockResolvedValueOnce({ data: result });
  expect(await readPlatformHistory({ rpc }, actor, input)).toEqual(result);
  expect(rpc).toHaveBeenCalledWith('growth_platform_history', { a: actor, p: input });
  for (const patch of [{ version: 3 }, { targetId: actor }, { workItemId: actor }, { body: '不可见' }]) {
    rpc.mockResolvedValueOnce({ data: { ...result, ...patch } });
    await expect(readPlatformHistory({ rpc }, actor, input)).rejects.toThrow('GROWTH_UNAVAILABLE');
  }
});
it('keeps plan dates in the review and never forwards internal session identifiers', async () => {
  const preview = { ...key, previewHash: common.previewHash, plannedDate: '2027-01-12', originalTitle: '原题',
    platform: 'x', form: 'article', reason: null };
  const cmd = { ...key, confirmed: true as const, requestId: id(7), previewHash: common.previewHash };
  const rpc = vi.fn().mockResolvedValueOnce({ data: { ...preview, legacySession: id(8) } })
    .mockResolvedValueOnce({ data: { ...preview, reason: 'unknown' } })
    .mockResolvedValueOnce({ data: { workItemId: key.workItemId } });
  expect(await previewLegacyWork({ rpc }, actor, key)).toEqual(preview);
  await expect(previewLegacyWork({ rpc }, actor, key)).rejects.toThrow('GROWTH_UNAVAILABLE');
  await confirmLegacyWork({ rpc }, actor, cmd);
  expect(rpc).toHaveBeenLastCalledWith('growth_map_direct', { a: actor, p: cmd });
});
it('reopens a deleted conversation without submitting text or creating a platform version', async () => {
  const payload = { ...key, requestId: id(3), manifestRevision: 2, deletedSessionId: id(9) };
  const input = { ...payload, scope: 'reopen', confirmed: true };
  const rpc = vi.fn().mockResolvedValueOnce({ data: { sessionId: id(10), manifestRevision: 3 } });
  await updateWorkBasis({ rpc }, actor, workBasisCommand.parse(input));
  expect(rpc).toHaveBeenCalledWith('growth_reopen_session', { a: actor, p: payload });
  for (const patch of [{ confirmed: false }, { fields: { body: '重写' } }, { targetId: id(7) }, { previewHash: common.previewHash }]) {
    expect(workBasisCommand.safeParse({ ...input, ...patch }).success).toBe(false);
  }
});
it('recognizes another tab’s handoff only after verifying current work access', async () => {
  const conflict = { error: { message: 'GROWTH_VERSION_CONFLICT' } };
  const view = { version: 1, workItemId: key.workItemId, manifestRevision: 1, targets: [], sharedReview: null };
  const rpc = vi.fn().mockResolvedValueOnce(conflict).mockResolvedValueOnce({ data: view })
    .mockResolvedValueOnce(conflict).mockResolvedValueOnce({ data: { ...view, workItemId: id(9) } })
    .mockResolvedValueOnce(conflict).mockResolvedValueOnce({ error: { message: 'GROWTH_NOT_FOUND' } });
  expect(await previewLegacyWork({ rpc }, actor, key)).toEqual({ ...key, mapped: true });
  expect(rpc).toHaveBeenNthCalledWith(2, 'growth_target_preparation', { a: actor, b: key.businessId, w: key.workItemId });
  await expect(previewLegacyWork({ rpc }, actor, key)).rejects.toThrow('GROWTH_UNAVAILABLE');
  await expect(previewLegacyWork({ rpc }, actor, key)).rejects.toThrow('GROWTH_NOT_FOUND');
});
