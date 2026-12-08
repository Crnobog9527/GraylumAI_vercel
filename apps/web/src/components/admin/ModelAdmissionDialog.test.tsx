/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
import { createElement, type ReactNode } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';

const state = vi.hoisted(() => ({ status: undefined as unknown, estimate: undefined as unknown }));
vi.mock('@/trpc/client', () => ({ trpc: { modelAdmission: {
  status: { useQuery: () => ({ data: state.status, refetch: vi.fn() }) },
  estimate: { useQuery: () => ({ data: state.estimate, isLoading: false, error: null }) },
  start: { useMutation: () => ({ mutate: vi.fn(), isPending: false }) },
  cancel: { useMutation: () => ({ mutate: vi.fn(), isPending: false }) },
} } }));
vi.mock('@/components/ui/dialog', () => {
  const Pass = ({ children }: { children?: ReactNode }) => createElement('div', null, children);
  return { Dialog: Pass, DialogContent: Pass, DialogDescription: Pass, DialogHeader: Pass, DialogTitle: Pass, DialogFooter: Pass };
});
import { AdmissionDetails, ModelAdmissionButton, admissionLabel, type AdmissionModelView } from './ModelAdmissionDialog';

const M = 'model-1';
const admitted: AdmissionModelView = { modelId: M, usableForChat: true, last: null,
  profile: { endpointTag: 'vendor/fp8', purposes: ['ordinary', 'skill', 'fusion_review'], source: 'run', borrowed: false } };
const estimate = { ok: true as const, model: 'vendor/m', endpointTag: 'vendor/fp8', upperUsd: '12.5', capUsd: '12.5',
  maxRunUsd: '20', samples: 74, callUpperUsd: '0.44', uFastUsd: '3.000000000000', blocked: null };
const details = (props: Parameters<typeof AdmissionDetails>[0]) => renderToStaticMarkup(createElement(AdmissionDetails, props));

describe('model admission', () => {
  it('labels each model by what a chat would do now, and a running measurement first', () => {
    expect(admissionLabel(admitted, null).text).toBe('已准入');
    expect(admissionLabel({ ...admitted, usableForChat: false }, null).text).toBe('有档案，对话不可用');
    expect(admissionLabel({ ...admitted, profile: null, usableForChat: false }, null).text).toBe('未准入');
    expect(admissionLabel(admitted, { runId: 'r', modelId: M, done: 3, total: 74, spentUsd: '0.4', capUsd: '12.5',
      cancelling: false, startedAt: 'x' }).text).toBe('测量中');
  });

  it('shows the covered purposes in Chinese, the highest possible cost and the cap before any start', () => {
    const html = details({ view: admitted, active: null, estimate });
    expect(html).toContain('日常对话、Skill 对话、评审团评审');
    expect(html).toContain('由准入测量写入');
    expect(html).toContain('做 74 次实测调用');
    expect(html).toContain('$12.5');
    expect(html).toContain('单次上限 $20');
    expect(html).toContain('没通过不写任何东西');
    expect(html).toContain('单次调用最多冻结 $0.44');
    expect(html).not.toContain('model-admission-blocked');
  });

  it('shows a refusal or the last failure as its plain reason, and progress while measuring', () => {
    expect(details({ view: undefined, active: null, estimate: { ok: false, reason: '这个模型还没选供应商线路' } }))
      .toContain('这个模型还没选供应商线路');
    const failed = details({ view: { ...admitted, profile: null, usableForChat: false, last: { status: 'failed',
      reason: '有样本的实际费用超过了预先算好的上限', spentUsd: '3.2', unknownCostSamples: 1, finishedAt: 'x' } }, active: null,
      estimate: { ...estimate, blocked: '这次测量的最高可能花费超过了单次上限' } });
    expect(failed).toContain('上次测量：没通过，花费 $3.2（另有 1 条费用不明）');
    expect(failed).toContain('实际费用超过了预先算好的上限');
    expect(failed).toContain('model-admission-blocked');
    const running = details({ view: admitted, active: { runId: 'r', modelId: M, done: 3, total: 74, spentUsd: '0.4', capUsd: '12.5',
      cancelling: false, startedAt: 'x' }, estimate });
    expect(running).toContain('已完成 3 / 74 次，已花 $0.4（上限 $12.5）');
    expect(running).not.toContain('model-admission-estimate');
  });

  it('only offers to start at the confirmed estimate, and never while it is blocked or another model runs', () => {
    state.status = { models: [admitted], active: null };
    state.estimate = estimate;
    expect(renderToStaticMarkup(createElement(ModelAdmissionButton, { modelId: M, name: 'M' })))
      .toMatch(/data-testid="model-admission-confirm"[^>]*>确认开始（最高 \$12\.5）/);
    state.estimate = { ...estimate, blocked: '准入测量还没开启' };
    expect(renderToStaticMarkup(createElement(ModelAdmissionButton, { modelId: M, name: 'M' })))
      .toMatch(/disabled=""[^>]*data-testid="model-admission-confirm"|data-testid="model-admission-confirm"[^>]*disabled=""/);
    state.estimate = estimate;
    state.status = { models: [admitted], active: { runId: 'r', modelId: 'other', done: 1, total: 74, spentUsd: '0', capUsd: '1',
      cancelling: false, startedAt: 'x' } };
    expect(renderToStaticMarkup(createElement(ModelAdmissionButton, { modelId: M, name: 'M' }))).toContain('另一个模型正在测量');
  });
});
