/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
import { renderToStaticMarkup as render } from 'react-dom/server';
import { expect, it, vi } from 'vitest';
import { WorkspaceGate } from './workspace-gate';
import { WorkspaceData } from './workspace-data';
import { TryWorkspaceLink } from './try-workspace-link';

const { access, summary, member, balance } = vi.hoisted(() => ({
  access: vi.fn(), summary: vi.fn(), member: vi.fn(() => ({})), balance: vi.fn(),
}));
vi.mock('@/trpc/client', () => {
  const pending = { useQuery: () => ({ isPending: true }) };
  return { trpc: {
    workspaceV3: { access: { useQuery: access }, summary: { useQuery: summary } },
    user: { getEntitlements: { useQuery: member }, getUserProfile: pending },
    opc: { businesses: pending }, firstLoop: { access: pending },
  } };
});
vi.mock('@/hooks/use-credits', () => ({ useCreditsBalance: balance }));
vi.mock('next/navigation', () => ({ notFound: () => { throw new Error('NOT_FOUND'); } }));
vi.mock('./workspace-history', () => ({ useWorkspaceHistory: () => ({ search: '' }) }));
vi.mock('./workspace-shell', () => ({ WorkspaceShell: () => <p>private brand</p> }));

it('does not reuse a cached grant while checking again or after a failed check', () => {
  const cached = { data: { enabled: true }, isFetchedAfterMount: false };
  summary.mockReturnValue({ isPending: true });
  access.mockReturnValue(cached);
  expect(render(<WorkspaceGate />)).toContain('signed-in-shell');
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
  expect(render(<WorkspaceData summary={summary()} sample={false} />)).toContain('signed-in-shell');
  summary.mockReturnValue({ ...cached, isFetchedAfterMount: true, isError: true, error: { data: { httpStatus: 403 } } });
  expect(() => render(<WorkspaceData summary={summary()} sample={false} />)).toThrow('NOT_FOUND');
  summary.mockReturnValue({ ...cached, isFetchedAfterMount: true, isError: true, error: new Error('offline') });
  const failed = render(<WorkspaceData summary={summary()} sample={false} />);
  expect(failed).not.toContain('private brand');
  expect(failed).toContain('重试');
  expect(failed).toContain('href="/app"');
  expect(failed).not.toContain('/app/positioning');
});

it('keeps cached grants and account data hidden while the provider recovers a login', () => {
  const expired = { isFetchedAfterMount: true, isError: true, error: { data: { httpStatus: 401 } } };
  access.mockReturnValue({ ...expired, data: { enabled: true } });
  summary.mockReturnValue({ ...expired, data: { source: 'live', brands: [] } });
  expect(render(<WorkspaceGate />)).toContain('signed-in-shell');
  expect(render(<WorkspaceData summary={summary()} sample={false} />)).toContain('signed-in-shell');
  access.mockReturnValue({ data: { enabled: true }, isFetchedAfterMount: true });
  member.mockReturnValue(expired);
  expect(render(<WorkspaceGate />)).toContain('signed-in-shell');
});

it.each(['access', 'summary', 'membership', 'none'])('requires fresh credits and withholds warnings when waiting for %s', waiting => {
  access.mockReturnValue({ data: { enabled: true }, isFetchedAfterMount: waiting !== 'access' });
  summary.mockReturnValue({ data: { source: 'live', brands: [] }, isFetchedAfterMount: waiting !== 'summary' });
  member.mockReturnValue({ data: { level: 'gold' }, isFetchedAfterMount: waiting !== 'membership' });
  render(<WorkspaceGate />);
  expect(balance).toHaveBeenLastCalledWith({ requireFresh: true, warn: waiting === 'none' });
});
