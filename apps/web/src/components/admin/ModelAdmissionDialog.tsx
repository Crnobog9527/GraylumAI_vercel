/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
'use client';

import { useState } from 'react';
import { Loader2, ShieldCheck } from 'lucide-react';
import { trpc } from '@/trpc/client';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { getSafeErrorMessage } from '@/lib/safe-error-message';

/*
 * MODEL-ADMIT: the admin model page's "准入 / 重新测量" button. The dialog shows what a model is admitted for now, the last
 * measurement, and the highest possible cost of a new one; the measurement starts only after that exact cost is confirmed, and
 * runs in the background (the page polls its progress). Nothing here decides admission: the server checks everything again.
 */
export type AdmissionModelView = {
  modelId: string;
  profile: { endpointTag: string; purposes: string[]; source: 'run' | 'earlier'; borrowed: boolean } | null;
  usableForChat: boolean;
  last: { status: 'passed' | 'failed' | 'cancelled'; reason: string | null; spentUsd: string; unknownCostSamples: number;
    finishedAt: string } | null;
};
export type AdmissionActive = { runId: string; modelId: string; done: number; total: number; spentUsd: string; capUsd: string;
  cancelling: boolean; startedAt: string } | null;
export type AdmissionEstimate = { ok: true; model: string; endpointTag: string; upperUsd: string; capUsd: string | null;
  maxRunUsd: string | null; samples: number; callUpperUsd?: string; uFastUsd?: string | null; blocked: string | null }
  | { ok: false; reason: string };

const PURPOSE_LABELS: Record<string, string> = {
  ordinary: '日常对话', skill: 'Skill 对话', skill_matching: 'Skill 匹配', report: '报告', fusion_review: '评审团评审',
  fusion_summary: '评审团汇总', fusion_compare: '评审团对比', organize: '步骤成果整理',
};
const purposeText = (purposes: string[]) => purposes.map(p => PURPOSE_LABELS[p] ?? p).join('、');
const LAST_LABELS = { passed: '通过', failed: '没通过', cancelled: '已取消' } as const;

export function admissionLabel(view: AdmissionModelView | undefined, active: AdmissionActive) {
  if (active && view && active.modelId === view.modelId) return { text: '测量中', tone: 'text-sky-400' };
  if (view?.usableForChat) return { text: '已准入', tone: 'text-emerald-400' };
  if (view?.profile) return { text: '有档案，对话不可用', tone: 'text-amber-400' };
  return { text: '未准入', tone: 'text-[var(--text-tertiary)]' };
}

export function AdmissionDetails({ view, active, estimate }: {
  view: AdmissionModelView | undefined; active: AdmissionActive; estimate: AdmissionEstimate | undefined;
}) {
  const mine = active && view && active.modelId === view.modelId ? active : null;
  return (
    <div className="space-y-3 text-sm" data-testid="model-admission-details">
      {view?.profile ? (
        <p>当前档案：线路 <code>{view.profile.endpointTag}</code>，覆盖用途：{purposeText(view.profile.purposes)}
          {view.profile.source === 'earlier' ? '（早先手工测量）' : '（由准入测量写入）'}
          {view.profile.borrowed ? '，证据借用自另一个模型' : ''}。{view.usableForChat ? '' : '当前对话准入没通过（检查思考设置或计费开关）。'}</p>
      ) : <p>这个模型还没有计费档案，不能在对话里使用。</p>}
      {view?.last ? (
        <p data-testid="model-admission-last">上次测量：{LAST_LABELS[view.last.status]}，花费 ${view.last.spentUsd}
          {view.last.unknownCostSamples ? `（另有 ${view.last.unknownCostSamples} 条费用不明）` : ''}。{view.last.reason ?? ''}</p>
      ) : null}
      {mine ? (
        <p data-testid="model-admission-progress">正在测量：已完成 {mine.done} / {mine.total} 次，已花 ${mine.spentUsd}（上限 ${mine.capUsd}）
          {mine.cancelling ? '，正在取消' : ''}。</p>
      ) : null}
      {!mine && estimate && (estimate.ok ? (
        <div className="space-y-1" data-testid="model-admission-estimate">
          <p>将在线路 <code>{estimate.endpointTag}</code> 上对 <code>{estimate.model}</code> 做 {estimate.samples} 次实测调用
            （长文本比例、缓存、输出上限、工具调用）。</p>
          <p>最高可能花费 <strong>${estimate.upperUsd}</strong>（按每次调用的最高价相加，实际通常低得多）。
            {estimate.maxRunUsd ? `单次上限 $${estimate.maxRunUsd}，到上限即停止。` : ''}</p>
          {estimate.callUpperUsd ? <p data-testid="model-admission-freeze">单次调用最多冻结 ${estimate.callUpperUsd}，止损单笔上限 ${estimate.uFastUsd}，未超过。</p> : null}
          <p>通过后写入计费档案，模型立刻可选；没通过不写任何东西。测量在后台进行，可以关掉这个窗口。</p>
          {estimate.blocked ? <p className="text-amber-400" data-testid="model-admission-blocked">{estimate.blocked}</p> : null}
        </div>
      ) : <p className="text-amber-400" data-testid="model-admission-blocked">{estimate.reason}</p>)}
    </div>
  );
}

function useAdmissionStatus() {
  return trpc.modelAdmission.status.useQuery(undefined, {
    refetchInterval: query => (query.state.data?.active ? 5_000 : false),
  });
}

export function ModelAdmissionButton({ modelId, name }: { modelId: string; name: string }) {
  const [open, setOpen] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const status = useAdmissionStatus();
  const view = status.data?.models.find(m => m.modelId === modelId);
  const active = status.data?.active ?? null;
  const mine = active?.modelId === modelId;
  const estimate = trpc.modelAdmission.estimate.useQuery({ modelId }, { enabled: open && !mine, staleTime: 0 });
  const start = trpc.modelAdmission.start.useMutation({
    onSuccess: result => { setMessage(result.ok ? '已开始测量，进度会自动刷新。' : result.reason); void status.refetch(); },
    onError: error => setMessage(getSafeErrorMessage(error, '无法开始测量，请稍后重试')),
  });
  const cancel = trpc.modelAdmission.cancel.useMutation({ onSettled: () => { void status.refetch(); } });
  const label = admissionLabel(view, active);
  const ready = estimate.data?.ok && !estimate.data.blocked ? estimate.data : null;
  return (
    <>
      <Button variant="ghost" size="sm" data-testid={`admin-model-admission-${modelId}`} title="准入 / 重新测量"
        onClick={() => { setMessage(null); setOpen(true); }} className={`h-8 px-2 ${label.tone} hover:bg-[var(--bg-tertiary)]`}>
        {mine ? <Loader2 className="h-4 w-4 mr-1 animate-spin" /> : <ShieldCheck className="h-4 w-4 mr-1" />}{label.text}
      </Button>
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{name}：准入 / 重新测量</DialogTitle>
            <DialogDescription>用真实调用测量这个模型的计费是否可靠，通过后才能在对话里使用。</DialogDescription>
          </DialogHeader>
          {estimate.isLoading && open && !mine ? <p className="text-sm">正在计算预计花费…</p> : null}
          <AdmissionDetails view={view} active={active} estimate={estimate.data} />
          {estimate.error ? <p className="text-sm text-rose-400">{getSafeErrorMessage(estimate.error, '暂时算不出预计花费')}</p> : null}
          {message ? <p className="text-sm" data-testid="model-admission-message">{message}</p> : null}
          <DialogFooter>
            {mine && active ? (
              <Button variant="outline" disabled={active.cancelling || cancel.isPending}
                onClick={() => cancel.mutate({ runId: active.runId })}>取消测量</Button>
            ) : (
              <Button disabled={!ready || start.isPending || Boolean(active)} data-testid="model-admission-confirm"
                onClick={() => ready && start.mutate({ modelId, confirmUsd: ready.upperUsd })}>
                {active ? '另一个模型正在测量' : ready ? `确认开始（最高 $${ready.upperUsd}）` : '不能开始'}
              </Button>
            )}
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}
