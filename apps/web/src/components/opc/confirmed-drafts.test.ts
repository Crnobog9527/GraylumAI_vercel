/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
import { expect, it } from 'vitest';
import { independentDrafts } from './confirmed-drafts';
it('offers an unlinked confirmed draft once, only within active owned profiles', () => {
  const drafts = ['free','free','linked','deleted','archived','other','draft'].map(draftId =>
    ({ draftId, state: draftId === 'draft' ? 'draft' : 'published', conversationDeleted: draftId === 'deleted' }));
  const profiles = [{ businessId: 'one', name: '门店', drafts: drafts.filter(d => !['archived','other'].includes(d.draftId)), isArchived: false },
    { businessId: 'two', drafts: [{ draftId: 'archived' }], isArchived: true }];
  expect(independentDrafts(drafts, profiles, ['linked'])).toEqual([{ draftId: 'free', name: '门店' }]);
  expect(independentDrafts(drafts, undefined, [])).toEqual([]);
});
