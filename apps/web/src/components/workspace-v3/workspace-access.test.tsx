/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
import { renderToStaticMarkup as render } from 'react-dom/server';
import { expect, it, vi } from 'vitest';
import { WorkspaceGate } from './workspace-gate';
import { WorkspaceData } from './workspace-data';
import { TryWorkspaceLink } from './try-workspace-link';

const { access, summary } = vi.hoisted(() => ({ access: vi.fn(), summary: vi.fn() }));
vi.mock('@/trpc/client', () => ({ trpc: { workspaceV3: { access: { useQuery: access }, summary: { useQuery: summary } } } }));
vi.mock('next/dynamic', () => ({ default: () => () => <p>workspace</p> }));
vi.mock('next/navigation', () => ({ notFound: () => { throw new Error('NOT_FOUND'); } }));
vi.mock('./account-reads', async importOriginal => ({
  ...await importOriginal<typeof import('./account-reads')>(),
  useAccountReads: () => ({ membership: {}, checked: true }),
}));
vi.mock('./workspace-loading', () => ({ WorkspaceLoading: () => <p>loading</p> }));
vi.mock('./workspace-history', () => ({ useWorkspaceHistory: () => ({ search: '' }) }));
vi.mock('./workspace-shell', () => ({ WorkspaceShell: () => <p>private brand</p> }));

it('does not reuse a cached grant while checking again or after a failed check', () => {
  const cached = { data: { enabled: true }, isFetchedAfterMount: false };
  summary.mockReturnValue({ isPending: true });
  access.mockReturnValue(cached);
  expect(render(<WorkspaceGate />)).toContain('loading');
  expect(render(<TryWorkspaceLink />)).toBe('');
  access.mockReturnValue({ ...cached, isFetchedAfterMount: true, isError: true, error: new Error('offline') });
  const offline = render(<WorkspaceGate />);
  expect(offline).not.toContain('workspace');
  expect(offline).toContain('重试');
  expect(render(<TryWorkspaceLink />)).toBe('');
  access.mockReturnValue({ ...cached, isFetchedAfterMount: true, isError: true, error: { data: { httpStatus: 403 } } });
  expect(() => render(<WorkspaceGate />)).toThrow('NOT_FOUND');
  expect(render(<TryWorkspaceLink />)).toBe('');
});

it('hides previous data on a new mount and after an unsuccessful refresh', () => {
  const cached = { data: { source: 'live' }, isFetchedAfterMount: false };
  summary.mockReturnValue(cached);
  expect(render(<WorkspaceData summary={summary()} sample={false} />)).toContain('loading');
  summary.mockReturnValue({ ...cached, isFetchedAfterMount: true, isError: true, error: { data: { httpStatus: 403 } } });
  expect(() => render(<WorkspaceData summary={summary()} sample={false} />)).toThrow('NOT_FOUND');
  summary.mockReturnValue({ ...cached, isFetchedAfterMount: true, isError: true, error: new Error('offline') });
  const failed = render(<WorkspaceData summary={summary()} sample={false} />);
  expect(failed).not.toContain('private brand');
  expect(failed).toContain('重试');
  expect(failed).toContain('href="/app"');
  expect(failed).not.toContain('/app/positioning');
});
