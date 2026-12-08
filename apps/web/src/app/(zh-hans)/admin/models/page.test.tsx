/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
import { createElement, type ReactNode } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';

const { query, mutation, update, toast } = vi.hoisted(() => {
  const update: { options?: { onError: (error: unknown) => void } } = {};
  return {
    query: () => ({ data: undefined, isLoading: false, error: null, refetch: () => undefined }),
    mutation: () => ({ mutate: () => undefined, isPending: false }),
    update,
    toast: { error: vi.fn(), success: vi.fn(), warning: vi.fn() },
  };
});
vi.mock('@/components/ui/sonner', () => ({ toast }));
vi.mock('@/trpc/client', () => ({ trpc: {
  model: {
    getAdminModelsDashboard: { useQuery: () => ({ ...query(), data: { models: [], connectionStatus: [] } }) },
    createModel: { useMutation: mutation },
    updateModel: { useMutation: (options: typeof update.options) => { update.options = options; return mutation(); } },
    deleteModel: { useMutation: mutation }, testConnection: { useMutation: mutation },
  },
  useUtils: () => ({}),
  modelReasoning: { get: { useQuery: query }, refreshCatalog: { useMutation: mutation } },
  modelPricing: { getMultipliers: { useQuery: query } },
} }));
// The page's own panels have their own tests; render only the create/edit form here.
vi.mock('@/components/admin/ModelMultiplierPanel', () => ({ ModelMultiplierPanel: () => null }));
vi.mock('@/components/admin/ProviderPricesEditor', () => ({ ProviderPricesEditor: () => null }));
vi.mock('@/components/ui/dialog', () => {
  const Pass = ({ children }: { children?: ReactNode }) => createElement('div', null, children);
  return { Dialog: Pass, DialogContent: Pass, DialogDescription: Pass, DialogHeader: Pass, DialogTitle: Pass, DialogFooter: Pass };
});

import AdminModelsPage from './page';

describe('admin model form', () => {
  it('has no manual cost or capacity inputs and explains where capacity comes from', () => {
    const html = renderToStaticMarkup(createElement(AdminModelsPage));
    expect(html).toContain('添加模型');
    expect(html).not.toContain('Token 成本设置');
    expect(html).not.toContain('输入成本');
    expect(html).not.toContain('type="number"');
    expect(html).toContain('data-testid="model-capacity-panel"');
    expect(html).toContain('上下文限制 / 最大输出 Token（只读）');
    expect(html).toContain('新模型先使用默认值');
    expect(html).toContain('这个模型可以保存，但在读取价格并选定线路之前不能被调用。');
  });

  // #2122 round 7: enabling Qwen was refused by the server, but its reason names route providers, which the user-facing identity
  // guard hides, so the administrator saw nothing useful. The reason is the one the "对话可用" column shows, and is shown whole.
  it('shows why enabling a model was refused, in full, and still hides any other raw error', () => {
    renderToStaticMarkup(createElement(AdminModelsPage));
    const reason = '不能启用这个模型：这个模型在 OpenRouter 上只有 阿里云 线路，当前账号只能走 Google AI Studio、Anthropic、OpenAI 的线路。';
    update.options!.onError(Object.assign(new Error(reason), { data: { code: 'BAD_REQUEST' } }));
    expect(toast.error).toHaveBeenLastCalledWith(reason, { duration: 15000 });
    update.options!.onError(new Error('relation "ai_models" does not exist'));
    expect(toast.error).toHaveBeenLastCalledWith('更新模型失败，请稍后重试', { duration: undefined });
  });
});
