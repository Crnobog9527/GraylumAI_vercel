/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
import { expect, it, vi } from 'vitest';
import * as books from '../publishMonitor/coach/handbooks';
import { handbookSchema } from '../publishMonitor/coach/funnel';
import { decideReview, readReviewResults, reviewCommand } from './reviewResults';
const id = '60000000-0000-4000-8000-000000000001';
const input = { businessId: id, publicationIds: [id], advice: true };
const publication = { id, platform: 'youtube', revision: 1, metrics: { views: 110 }, day7: 90, place: 1, samples: 6,
  attempt: null, manual: false, snapshot: 'a'.repeat(64), mature: true, next: null, direction: null, tried: [], current: null,
  dayFacts: [{ name: 'views', value: 90, median: 200, count: 5, source: 'computed' }], shot: null, history: [] };
const receipt = { tryId: id, lessonId: id, revision: 1, targetSlotId: id, targetWorkItemId: null };
const choice = { requestId: id, businessId: id, publicationId: id, expectedPublicationRevision: 1,
  decision: 'accepted' as const, target: { kind: 'slot' as const, id, expectedRevision: 1, contentVersionId: null, copyVersionId: null },
  adviceKey: 'title-0', digest: 'b'.repeat(64) };
const ok = (data: unknown) => ({ data, error: null });
it('checks receipts before recomputing, including when a concurrent call won while recalculating', async () => {
  const rpc = vi.fn().mockResolvedValueOnce(ok(receipt));
  expect(await decideReview({ rpc } as never, id, choice, true)).toEqual(receipt);
  expect(rpc).toHaveBeenCalledTimes(1);
  rpc.mockResolvedValueOnce(ok(null)).mockResolvedValueOnce(ok([publication])).mockResolvedValueOnce(ok(receipt));
  expect(await decideReview({ rpc } as never, id, choice, true)).toEqual(receipt);
  rpc.mockResolvedValueOnce(ok(null)).mockResolvedValueOnce(ok([publication])).mockResolvedValueOnce(ok(null));
  await expect(decideReview({ rpc } as never, id, choice, true)).rejects.toThrow('GROWTH_VERSION_CONFLICT');
});
it('sends only choices in the fingerprint and saves exactly the displayed evidence', async () => {
  const rpc = vi.fn().mockResolvedValueOnce(ok([publication])).mockResolvedValueOnce(ok(null))
    .mockResolvedValueOnce(ok([publication])).mockResolvedValueOnce(ok(receipt));
  const [row] = await readReviewResults({ rpc } as never, id, input, true);
  expect(row?.suggestion).toBe('title');
  const cmd = { ...choice, digest: row!.digest! };
  expect(reviewCommand.safeParse({ ...cmd, basis: { facts: [] } }).success).toBe(false);
  await decideReview({ rpc } as never, id, cmd, true);
  expect(rpc.mock.calls[3]?.[1]).toMatchObject({ p: cmd, p_server: { variable: 'title', basis: { advice: row!.advice![0]! } } });
  expect(rpc.mock.calls[3]?.[1].p).toEqual(cmd);
});
it('keeps the old contract when off or not requested, and overwrites invented facts from old pages when on', async () => {
  const { snapshot, mature, next, direction, tried, current, dayFacts, shot, history, ...legacy } = publication;
  const rpc = vi.fn().mockResolvedValueOnce(ok([legacy])).mockResolvedValueOnce(ok([legacy]));
  const db = { rpc } as never;
  expect((await readReviewResults(db, id, input, false))[0]).not.toHaveProperty('advice');
  expect((await readReviewResults(db, id, { businessId: id, publicationIds: [id] }, true))[0]).not.toHaveProperty('advice');
  expect(rpc.mock.calls[0]?.[1]).not.toHaveProperty('p_advice');
  await expect(decideReview(db, id, choice, false)).rejects.toThrow('GROWTH_OFF');
  const command = { businessId: id, requestId: id, publicationId: id, expectedPublicationRevision: 1, decision: 'accepted' as const,
    target: choice.target, variable: 'title' as const, metric: 'views', change: '标题直接写出观众能得到的结果', lessonId: null,
    basis: { watchedVideo: false as const, asOf: new Date().toISOString(), comparedPosts: 999, facts: [] } };
  rpc.mockResolvedValueOnce(ok(null)).mockResolvedValueOnce(ok([{ ...legacy, snapshot, mature, next, direction, tried, current, dayFacts, shot, history }]))
    .mockResolvedValueOnce(ok(receipt));
  await decideReview(db, id, command, true);
  expect(rpc.mock.calls.at(-1)?.[1].p_server.basis).toMatchObject({ comparedPosts: 5, advice: { facts: dayFacts } });
});
it('reuses the same server lesson through three continuations and checks a concurrent save again after a database conflict', async () => {
  const rpc = vi.fn();
  const db = { rpc } as never;
  for (let results = 0; results < 3; results++) {
    const view = { ...publication, current: { variable: 'opening', metric: 'views', change: '先展示结果', lessonId: id, results } };
    rpc.mockResolvedValueOnce(ok([view])).mockResolvedValueOnce(ok(null)).mockResolvedValueOnce(ok([view]))
      .mockResolvedValueOnce({ data: null, error: { message: 'GROWTH_VERSION_CONFLICT' } }).mockResolvedValueOnce(ok(receipt));
    const [row] = await readReviewResults(db, id, input, true);
    const cmd = { ...choice, digest: row!.digest!, adviceKey: row!.advice![0]!.key, requestId: crypto.randomUUID() };
    expect(await decideReview(db, id, cmd, true)).toEqual(receipt);
    expect(rpc.mock.calls.at(-2)?.[1].p_server).toMatchObject({ lessonId: id, change: view.current.change });
  }
});
it('uses per-metric screenshot counts, changes the suggestion, and does not expose raw diagnostic text', async () => {
  const shot = { id, postId: id, platform: 'youtube', source: 'screenshot', rates: { complete_rate: 0.2 },
    openingText: null, videoSeconds: null, dropSecond: null, capturedOn: '2026-12-25', reviewRunId: null };
  const history = Array.from({ length: 3 }, () => ({ ...shot, postId: crypto.randomUUID(), rates: { complete_rate: 0.5 } }));
  const rpc = vi.fn().mockResolvedValueOnce(ok([{ ...publication, history }])).mockResolvedValueOnce(ok([{ ...publication, history, shot }]));
  const db = { rpc } as never;
  const [before] = await readReviewResults(db, id, input, true);
  const [after] = await readReviewResults(db, id, input, true);
  expect(before?.advice?.[0]?.variable).toBe('title');
  expect(after?.advice?.[0]).toMatchObject({ variable: 'length', facts: [{ source: 'screenshot', count: 3, median: 0.5 }] });
  expect(after?.digest).not.toBe(before?.digest);
  expect(after).not.toHaveProperty('shot');
});
it('uses the first failed handbook layer and archives its reference without changing legacy evidence', async () => {
  const platform = 'tiktok';
  const book = handbookSchema.parse({ platform, version: 'fixture', calibration: 'owner_confirmed', labels: {},
    funnel: [
      { layer: 'finish', name: '完播', basics: true, keys: ['complete_rate'], pass: { complete_rate: { min: 0.5 } } },
      { layer: 'hook', name: '开头', basics: true, keys: ['retain_3s'], pass: { retain_3s: { min: 0.7 } } },
    ] });
  const loader = vi.spyOn(books, 'loadCoachHandbooks').mockResolvedValue(new Map([[platform, book]]));
  try {
    const shot = { id, postId: id, platform, source: 'screenshot', rates: { complete_rate: 0.2, retain_3s: 0.4 },
      openingText: null, videoSeconds: null, dropSecond: null, capturedOn: '2026-12-25', reviewRunId: null };
    const data = ok([{ ...publication, platform, shot }]);
    const rpc = vi.fn().mockResolvedValueOnce(data).mockResolvedValueOnce(ok(null))
      .mockResolvedValueOnce(data).mockResolvedValueOnce(ok(receipt));
    const db = { rpc } as never;
    const [row] = await readReviewResults(db, id, input, true);
    expect(row?.advice?.[0]?.key).toBe('length-0');
    await decideReview(db, id, { ...choice, adviceKey: 'length-0', digest: row!.digest! }, true);
    const { facts, advice } = rpc.mock.calls.at(-1)?.[1].p_server.basis;
    expect(facts).toEqual([{ name: 'complete_rate', value: 0.2, source: 'screenshot' }]);
    expect(advice.facts).toEqual([{ name: 'complete_rate', value: 0.2, source: 'handbook', median: 0.5, count: 0 }]);
  } finally { loader.mockRestore(); }
});
