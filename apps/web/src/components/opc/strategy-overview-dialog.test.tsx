/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it, vi } from 'vitest';
import { StrategyOverviewDialog } from './strategy-overview-dialog';

const { read } = vi.hoisted(() => ({ read: vi.fn() }));
vi.mock('@/trpc/client', () => ({ trpc: { opc: {
  read: { useQuery: read }, accountStrategySchema: { useQuery: () => ({}) },
  accountStrategyHistory: { useQuery: () => ({}) }, accountStrategySave: { useMutation: () => ({}) },
} } }));
vi.mock('./use-account-discussion', () => ({ useAccountDiscussion: () => ({}) }));
vi.mock('@/components/fusion-review/VersionMark', () => ({ useVersionMarks: () => ({}), VersionMark: () => null }));

it('marks only the seven-field simulation in the library positioning details', () => {
  const account = { projectId: 'p', platform: 'youtube', account: '手工艺人', strategyDraftId: 'draft', sourceVersionId: 'v', currentVersion: 2 };
  const render = (id: string) => {
    read.mockReturnValue({ data: { draftId: account.strategyDraftId, snapshot: { workflow: { id } } } });
    return renderToStaticMarkup(<StrategyOverviewDialog account={account} onSaved={vi.fn()} onClose={vi.fn()} />);
  };
  const simulation = render('sim-blank-seven');
  expect(simulation).toContain('模拟报告，内容不是真实分析');
  expect(simulation).toContain('当前模拟版本 v2');
  expect(render('generic-test')).not.toContain('模拟报告');
  expect(render('positioning')).toContain('当前正式版本 v2');
});
