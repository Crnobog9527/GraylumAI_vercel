/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
import { expect, it, vi } from 'vitest';
import { canvasCommand, newWork } from '../../shared/growth/workCanvas';
import { changeCanvas, readCanvas, readTargetReceipt } from './store';

const id = (n: number) => `59000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const key = { businessId: id(1), workItemId: id(2) };
const write = { ...key, requestId: id(3), manifestRevision: 1 };
const target = { targetId: id(4), targetRevision: 2, selectedId: id(5) };
const actor = id(6);

it('allows only a reviewed submission to a pinned target, never an outcome', async () => {
  const cmd = { ...write, ...target, op: 'confirm', batch: 1, kind: 'submit', confirmed: true };
  for (const extra of [{ actor }, { event: 'published' }, { confirmed: false }, { selectedId: null }, { op: 'resolve' }, { kind: 'real' }]) {
    expect(canvasCommand.safeParse({ ...cmd, ...extra }).success).toBe(false);
  }
  const rpc = vi.fn().mockResolvedValue({ data: { publicationId: id(7) } });
  await changeCanvas({ rpc }, actor, canvasCommand.parse(cmd));
  expect(rpc).toHaveBeenCalledWith('growth_confirm_target', { a: actor, p: { ...write, ...target, batch: 1, kind: 'submit' } });
  await expect(readTargetReceipt({ rpc }, actor, { ...key, publicationId: id(7) })).rejects.toThrow('GROWTH_UNAVAILABLE');
  await expect(readCanvas({ rpc }, actor, key)).rejects.toThrow('GROWTH_UNAVAILABLE');
});

it('requires distinct targets and a complete, disjoint field decision and verifies all results', async () => {
  const row = { ...target, fields: ['title'], keep: ['body', 'description'] };
  const sync = { op: 'sync', ...write, bodyId: null, copyId: id(7), targets: [row] };
  for (const targets of [[], [row, row], [{ ...row, keep: [] }], [{ ...row, keep: ['body', 'title'] }]]) {
    expect(canvasCommand.safeParse({ ...sync, targets }).success).toBe(false);
  }
  const rpc = vi.fn().mockResolvedValue({ data: { versions: [{ targetId: id(8), revision: 3, versionId: id(9) }] } });
  await expect(changeCanvas({ rpc }, actor, canvasCommand.parse(sync))).rejects.toThrow('GROWTH_UNAVAILABLE');
});

it('requires the primary platform and a supported form, rejects untrusted media and forged script roots', () => {
  const start = { businessId: key.businessId, primary: 'x', title: '原题', forms: { x: 'article', youtube: 'video' } };
  expect(newWork.safeParse(start).success).toBe(true);
  for (const forms of [{}, { x: 'article', youtube: 'article' }, { x: 'video', linkedin: 'article' }]) {
    expect(newWork.safeParse({ ...start, forms }).success).toBe(false);
  }
  const save = { ...write, ...target, op: 'save', action: 'edit', fields: { body: '草稿' } };
  for (const extra of [{ turnId: 2 }, { sourceId: id(7) }, { assets: [{ url: 'video.mp4' }] }, { action: 'simulate' }]) {
    expect(canvasCommand.safeParse({ ...save, ...extra }).success).toBe(false);
  }
});
