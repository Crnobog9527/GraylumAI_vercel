/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const state = vi.hoisted(() => ({ cacheHitRate: null as number | null }));
vi.mock('@/trpc/client', () => ({ trpc: { admin: { getPerformanceStats: { useQuery: () => ({
  isLoading: false, error: null, refetch: vi.fn(),
  data: {
    aiPerformance: {
      totalRequests: 3, rangeRequests: 3, avgResponseTime: 100, p95ResponseTime: 200,
      errorRate: 0.5, cacheHitRate: state.cacheHitRate, healthStatus: 'healthy',
    },
    conversations: { total: 2, today: 0, thisWeek: 0, thisMonth: 0, inRange: 2 },
  },
}) } } } }));
import AdminPerformancePage from './page';

beforeEach(() => { state.cacheHitRate = null; });

describe('admin performance page', () => {
  it('shows an unknown cache hit rate without claiming savings', () => {
    const html = renderToStaticMarkup(createElement(AdminPerformancePage));
    expect(html).toContain('>未知</p>');
    expect(html).not.toContain('节省成本');
    expect(html).not.toContain('>0%</p>');
  });

  it('shows a known cache hit rate with the savings hint', () => {
    state.cacheHitRate = 20;
    const html = renderToStaticMarkup(createElement(AdminPerformancePage));
    expect(html).toContain('>20%</p>');
    expect(html).toContain('节省成本');
  });

  it('keeps to the overview: cost, tokens and per-model usage are on the AI cost page, and health is stated as it is computed', () => {
    const html = renderToStaticMarkup(createElement(AdminPerformancePage));
    for (const gone of ['Token 统计', '成本统计', '模型使用', '成本明细', '预估月成本', '2000ms']) expect(html).not.toContain(gone);
    expect(html).toContain('状态只看所选时间范围内的模型调用错误率');
    expect(html).toContain('AI 回复数（累计）');
  });
});
