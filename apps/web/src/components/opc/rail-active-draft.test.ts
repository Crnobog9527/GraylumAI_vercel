/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
import { describe, expect, it } from 'vitest';
import { activeDraftOf, activeTopicsOf, groupsHolding } from './rail-active-draft';

describe('the positioning on screen, in the rail (POSITIONING-FIX, Owner 2026-12-07)', () => {
  it('is the draft of a positioning page or its topics, and nothing elsewhere', () => {
    expect(activeDraftOf('/app/positioning/220be4d3-0e66-4b8f-be33-b8587f889987')).toBe('220be4d3-0e66-4b8f-be33-b8587f889987');
    expect(activeDraftOf('/app/positioning/d1/topics')).toBe('d1');
    expect(activeDraftOf('/app/positioning')).toBeNull();
    expect(activeDraftOf('/app/runtime')).toBeNull();
    expect(activeDraftOf(null)).toBeNull();
  });
  it('opens 待归类 for an unassigned draft, the platform and account for an account\'s strategy, nothing for an unknown one', () => {
    const platforms = new Map([['x', [{ projectId: 'p1', strategyDraftId: 'd2' }]], ['youtube', [{ projectId: 'p2', strategyDraftId: null }]]]);
    expect(groupsHolding('d1', [{ draftId: 'd1' }], platforms)).toEqual(['unassigned']);
    expect(groupsHolding('d2', [{ draftId: 'd1' }], platforms)).toEqual(['platform:x', 'account:p1']);
    expect(groupsHolding('d9', [{ draftId: 'd1' }], platforms)).toEqual([]);
  });
});

// g-graylum#1182: the topics page is the 第一周选题 conversation's own row.
describe('activeTopicsOf', () => {
  it('names the positioning only on its topics page', () => {
    expect(activeTopicsOf('/app/positioning/d1/topics')).toBe('d1');
    expect(activeTopicsOf('/app/positioning/d1/topics?x=1')).toBe('d1');
    expect(activeTopicsOf('/app/positioning/d1')).toBeNull();
    expect(activeTopicsOf('/app/runtime')).toBeNull();
  });
});
