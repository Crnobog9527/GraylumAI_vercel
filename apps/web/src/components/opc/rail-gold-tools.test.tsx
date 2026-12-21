/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('next/link', () => ({ default: ({ href, children, className }: { href: string; children: unknown; className?: string }) =>
  <a href={href} className={className}>{children as never}</a> }));
vi.mock('@/components/opc/hover-prefetch-link', () => ({ HoverPrefetchLink: ({ href, children }: { href: string; children: unknown }) =>
  <a href={href}>{children as never}</a> }));
vi.mock('@/trpc/client', () => ({ trpc: {} }));
vi.mock('@/components/paywall/ReportPaywallDialog', () => ({ ReportPaywallDialog: () => null }));
vi.mock('@/components/fusion-review/JuryChooser', async () => {
  const actual = await vi.importActual<typeof import('@/components/fusion-review/JuryChooser')>('@/components/fusion-review/JuryChooser');
  return { ...actual, JuryChooser: () => null };
});
vi.mock('@/components/opc/profile-archive/profile-archive-api', () => ({ useProfileBusinesses: () => ({}) }));

import { askCompare, COMPARE_ENTRY_HREF, COMPARE_NEEDS_QUESTION, registerCompareHost } from '@/components/fusion-compare/compare-entry';
import { JURY_REVISING_NOTE, juryChoices, juryEntryHref } from '@/components/fusion-review/JuryChooser';
import { goldToolEntries } from './rail-gold-tools';
import { RailView } from './rail-view';


// Owner 2026-12-20 (g-graylum#1208): 多模型对比 and 评审团 left the rail for the message box's "+" menu (composer-view.tsx).
describe('the rail', () => {
  it('no longer carries 多模型对比 or 评审团', () => {
    const html = renderToStaticMarkup(<RailView area="chat"><i /></RailView>);
    expect(html).not.toContain('多模型对比');
    expect(html).not.toContain('评审团');
  });
});

describe('what an entry does, by the server\'s answers', () => {
  it('compare: hidden while unknown or switched off site-wide; the tool for a plan with it; the paywall for any other plan', () => {
    expect(goldToolEntries(undefined, false, null).compare).toBe('hidden');
    expect(goldToolEntries({ enabled: false, reason: 'disabled' }, false, null).compare).toBe('hidden');
    expect(goldToolEntries({ enabled: true }, false, null).compare).toBe('tool');
    expect(goldToolEntries({ enabled: false, reason: 'plan' }, false, null).compare).toBe('paywall');
    expect(goldToolEntries({ enabled: false }, false, null).compare).toBe('paywall');
  });

  it('jury: hidden while switched off or while the plan is not known; then the tool or the paywall, never a guess', () => {
    expect(goldToolEntries(undefined, false, true).jury).toBe('hidden');
    expect(goldToolEntries(undefined, true, null).jury).toBe('hidden');
    expect(goldToolEntries(undefined, true, true).jury).toBe('tool');
    expect(goldToolEntries(undefined, true, false).jury).toBe('paywall');
  });
});

describe('the compare entry and the page with the message box', () => {
  afterEach(() => { registerCompareHost(() => undefined)(); });

  it('asks the page that registered; without one it says so, and the rail opens the new-conversation page', () => {
    expect(askCompare()).toBe(false);
    expect(COMPARE_ENTRY_HREF).toBe('/app/positioning?compare=1');
    const asked = vi.fn();
    const leave = registerCompareHost(asked);
    expect(askCompare()).toBe(true);
    expect(asked).toHaveBeenCalledTimes(1);
    leave();
    expect(askCompare()).toBe(false);
  });

  it('a page that left does not take the next page\'s registration away with it', () => {
    const first = vi.fn(), second = vi.fn();
    const leaveFirst = registerCompareHost(first);
    registerCompareHost(second);
    leaveFirst();
    expect(askCompare()).toBe(true);
    expect(second).toHaveBeenCalledTimes(1);
    expect(first).not.toHaveBeenCalled();
  });

  it('keeps the product\'s own words for an empty box', () => {
    expect(COMPARE_NEEDS_QUESTION).toBe('先写好问题再对比');
  });
});

describe('the jury entry\'s list of reports', () => {
  const businesses = [{ name: '美国报税', accounts: [
    { projectId: 'p1', platform: 'xiaohongshu', account: '报税笔记', strategyDraftId: 'd1' },
    { projectId: 'p2', platform: 'douyin', account: '报税短视频', strategyDraftId: 'd2' },
    { projectId: 'p3', platform: 'x', account: '还没定位', strategyDraftId: null },
    { projectId: 'p4', platform: 'xiaohongshu', account: '同一份定位的第二个账号', strategyDraftId: 'd1' }] }];
  const drafts = [{ draftId: 'd1', state: 'published', currentVersion: 2 }, { draftId: 'd2', state: 'draft', currentVersion: 0 }];

  it('lists each confirmed positioning once, by its account and platform name, and leaves out what is not confirmed', () => {
    const choices = juryChoices(businesses, drafts, []);
    expect(choices.map(choice => choice.draftId)).toEqual(['d1']);
    expect(choices[0]).toMatchObject({ name: '小红书 · 报税笔记', business: '美国报税' });
    expect(juryEntryHref('d1')).toBe('/app/positioning/d1?jury=1');
  });

  it('carries a positioning\'s newest review, and is empty while nothing is confirmed or read', () => {
    const reviews = [{ draftId: 'd1', reviewId: 'r2', state: 'running', awaitingChoice: false }, { draftId: 'd1', reviewId: 'r1', state: 'completed', awaitingChoice: false }];
    expect(juryChoices(businesses, drafts, reviews as never)[0]?.review?.reviewId).toBe('r2');
    expect(juryChoices(businesses, [{ draftId: 'd1', state: 'draft', currentVersion: 0 }], [])).toEqual([]);
    expect(juryChoices(undefined, undefined, undefined)).toEqual([]);
  });

  it('FUSION-REVIEW: a positioning under revision is listed with the reason it cannot be reviewed yet, not as a way in', () => {
    const revising = juryChoices(businesses, [{ draftId: 'd1', state: 'draft', currentVersion: 9 }], []);
    expect(revising).toEqual([expect.objectContaining({ draftId: 'd1', revising: true })]);
    expect(juryChoices(businesses, drafts, [])[0]).not.toHaveProperty('revising');
    expect(JURY_REVISING_NOTE).toBe('这份定位正在修订，修订完成后才能评审。');
  });
});

// Seven entries stand above the conversation list now. Measured locally on 2026-11-12: at a 650px-high window the list had 0px.
it('a short desktop window: the rail scrolls as a whole and the list keeps 120px, as the phone drawer does', () => {
  const css = readFileSync(fileURLToPath(new URL('./workspace-frame.module.css', import.meta.url)), 'utf8');
  expect(css).toContain('@media(min-width:640px) and (max-height:780px){.rail{overflow-y:auto;overscroll-behavior:contain;scrollbar-width:thin}.rail .history{min-height:120px}}');
});
