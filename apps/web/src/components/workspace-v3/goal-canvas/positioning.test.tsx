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
