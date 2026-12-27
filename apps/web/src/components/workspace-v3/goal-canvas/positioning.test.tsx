/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
import { renderToStaticMarkup as render } from 'react-dom/server';
import { expect, it, vi } from 'vitest';
import { CurrentReport } from './positioning';

const { read } = vi.hoisted(() => ({ read: vi.fn() }));
vi.mock('@/trpc/client', () => ({ trpc: { opc: { read: { useQuery: read } } } }));

function page(...ids: string[]) {
  return render(<CurrentReport drafts={ids.map(draftId => ({ draftId }))} version="current">
    {({ draftId }) => <strong>匹配到 {draftId}</strong>}
  </CurrentReport>);
}

it('matches the available published version despite stale, inaccessible, or unrelated drafts', () => {
  read.mockImplementation(({ draftId }) => ({
    isFetchedAfterMount: true, isError: draftId === 'failed',
    data: { draftId: draftId === 'other' ? 'unrelated' : draftId,
      snapshot: { state: draftId === 'editing' ? 'draft' : 'published' },
      report: { available: draftId !== 'restricted', id: draftId === 'old' ? 'stale' : 'current' } },
  }));
  expect(page('old', 'failed', 'other', 'editing', 'restricted', 'active', 'later')).toContain('匹配到 active');
  expect(read).toHaveBeenCalledTimes(6);
  expect(page('old', 'restricted', 'editing')).not.toContain('匹配到');
  expect(page('failed', 'old')).toContain('重试');
});

it('does not display an unverified cached version', () => {
  read.mockReturnValue({ isFetchedAfterMount: false, data: { draftId: 'cached',
    snapshot: { state: 'published' }, report: { available: true, id: 'current' } } });
  expect(page('cached')).toContain('正在读取定位');
});

it('stops retrying a missing report only after checking all drafts', () => {
  read.mockImplementation(({ draftId }) => draftId === 'old'
    ? { isFetchedAfterMount: true, data: { draftId, snapshot: { state: 'published' }, report: { available: true, id: 'old' } } }
    : { isFetchedAfterMount: true, isError: true, error: { data: { code: 'NOT_FOUND', httpStatus: 404 } } });
  for (const ids of [['gone'], ['gone', 'old'], ['old', 'gone'], ['gone', 'missing']]) {
    const html = page(...ids);
    expect(html).toContain('这份定位已不可用，可能已被收回');
    expect(html).not.toContain('重试');
    expect(html).not.toContain('暂时读不到');
  }
});

it('keeps a retry for a temporary failure even if another draft is missing', () => {
  read.mockImplementation(({ draftId }) => ({
    isFetchedAfterMount: true, isError: true, error: draftId === 'network' ? new Error('offline') :
      { data: { code: draftId === 'missing' ? 'NOT_FOUND' : 'INTERNAL_SERVER_ERROR' } },
  }));
  for (const ids of [['network'], ['server'], ['server', 'missing'], ['missing', 'network']]) {
    const html = page(...ids);
    expect(html).toContain('暂时读不到定位');
    expect(html).toContain('重试');
    expect(html).not.toContain('已不可用');
  }
});

it('opens a later current report instead of showing a missing or failed draft', () => {
  read.mockImplementation(({ draftId }) => ({
    isFetchedAfterMount: true, isError: draftId !== 'active',
    error: draftId === 'gone' ? { data: { code: 'NOT_FOUND' } } : undefined,
    data: { draftId, snapshot: { state: 'published' }, report: { available: true, id: 'current' } },
  }));
  const html = page('gone', 'network', 'active');
  expect(html).toContain('匹配到 active');
  expect(html).not.toContain('已不可用');
  expect(html).not.toContain('重试');
});
