/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
import { describe, expect, it } from 'vitest';
import { accountHasContent, deletedDraftIds, liveWorkReturn } from './live-positioning';

const read = (drafts: unknown) => ({ isPending: false, error: null, data: { drafts } });
const DRAFT = '2f8c4b1d-93ca-420a-9b75-2966c7091514', OTHER = 'cf4ef8bc-9971-4491-9f24-2586dea8ae51';

describe('what is left after a positioning was deleted (POSITIONING-FIX, Owner 2026-12-07)', () => {
  it('lists an account only while a positioning, a strategy in progress or work lives under it', () => {
    // The staging case: both accounts' source withdrawn, no strategy, no work.
    expect(accountHasContent({ sourceVersionId: null, strategyDraftId: null, items: [] })).toBe(false);
    expect(accountHasContent({ items: [{ deleted: true }] })).toBe(false);
    expect(accountHasContent({ sourceVersionId: 'v1', items: [] })).toBe(true);
    expect(accountHasContent({ strategyDraftId: 'd1', items: [] })).toBe(true);
    expect(accountHasContent({ pendingStrategyDraftId: 'd1', items: [] })).toBe(true);
    // Archived work still lives (the archive view lists it).
    expect(accountHasContent({ items: [{ deleted: false }] })).toBe(true);
    expect(accountHasContent({ items: [{}] })).toBe(true);
  });

  it('names the drafts whose conversation was deleted; nothing while the list is unknown', () => {
    expect(deletedDraftIds(read([{ draftId: DRAFT, conversationDeleted: true }, { draftId: OTHER }]))).toEqual(new Set([DRAFT]));
    expect(deletedDraftIds({ isPending: true, error: null })).toEqual(new Set());
  });

  it('never returns to a positioning that is deleted or read-only; other targets, and an unknown list, stand', () => {
    const target = `/app/positioning/${DRAFT}`;
    expect(liveWorkReturn(target, read([{ draftId: DRAFT }]))).toBe(target);
    expect(liveWorkReturn(`${target}/topics`, read([{ draftId: DRAFT }]))).toBe(`${target}/topics`);
    expect(liveWorkReturn(target, read([{ draftId: DRAFT, conversationDeleted: true }]))).toBeNull();
    expect(liveWorkReturn(target, read([{ draftId: OTHER }]))).toBeNull();
    expect(liveWorkReturn(target, { isPending: true, error: null })).toBe(target);
    expect(liveWorkReturn('/app/runtime?session=00000000-0000-4000-8000-000000000001', read([]))).toBe('/app/runtime?session=00000000-0000-4000-8000-000000000001');
  });
});
