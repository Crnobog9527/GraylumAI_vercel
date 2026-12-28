/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
"use client";
import { useRef, useState } from 'react';
import {
  addDays, assertWeeks, goalsAcceptInput, goalTotal, localDate, reviseWeeks, type GrowthPlatform, type GrowthSummary,
} from '@repo/api/src/shared/growth';
import { displayDate } from '../display-date';
import { PLATFORMS } from '../platforms';

type Context = {
  businessId: string;
  platform: GrowthPlatform;
  timeZone: string;
  positioningVersionId: string | null;
  currentVersionId: string | null;
  subscribed: boolean;
  summary: Pick<GrowthSummary, 'businessId' | 'stage' | 'goals' | 'asOf' | 'bindings'>;
};
type Command = ReturnType<typeof goalsAcceptInput.parse>;
type Props = Context & {
  accept: (command: Command) => Promise<void>;
  draft?: { value: string | undefined; change: (s: string) => void };
};

// Only the first platform, which is the primary platform. No historical numbers are inferred.
export function firstWeeks(platform: GrowthPlatform) {
  const share = { instagram: 40, tiktok: 60, youtube: 20, x: 12 }[platform];
  const weeks = [3000, 3450, 4050, 4500].map(value => Math.round(value * share / 1000) * 10);
  assertWeeks(weeks);
  return weeks;
}

export function firstGoal(context: Context, total: number, requestId: string) {
  const { businessId, platform, summary, timeZone, positioningVersionId } = context;
  if (!context.subscribed || !positioningVersionId || positioningVersionId !== context.currentVersionId ||
      businessId !== summary.businessId || summary.stage || summary.goals.length) return null;
  const bindingId = summary.bindings?.[platform];
  if (summary.bindings && !bindingId) return null;
  const template = firstWeeks(platform);
  if (!Number.isSafeInteger(total) || total < 10 || total > 1_000_000_000 || total % 10 !== 0) return null;
  return goalsAcceptInput.parse({
    businessId, requestId, stage: { number: 1, startsOn: localDate(summary.asOf, timeZone), timeZone, expectedRevision: 0 },
    goals: [{ platform, ...(bindingId ? { bindingId } : {}), expectedVersion: 0, positioningVersionId, weeks: reviseWeeks(template, total, 1),
      source: total === goalTotal(template) ? 'suggested' : 'user' }],
  });
}

export function FirstGoal(props: Props) {
  const { platform, positioningVersionId, timeZone } = props;
  const scope = [props.businessId, platform, positioningVersionId, props.summary.bindings?.[platform], timeZone, props.subscribed].join(':');
  return <GoalDraft key={scope} {...props} />;
}

// A new day invalidates the confirmation and request ID, not the user's target.
function GoalDraft(props: Props) {
  const initial = goalTotal(firstWeeks(props.platform));
  const [total, setTotal] = useState(String(initial));
  return <GoalForm key={localDate(props.summary.asOf, props.timeZone)} {...props}
    initial={initial} total={props.draft?.value ?? total} setTotal={props.draft?.change ?? setTotal} />;
}

function GoalForm(props: Props & { initial: number; total: string; setTotal: (s: string) => void }) {
  const { platform, summary, timeZone, initial, total, setTotal } = props;
  const [status, setStatus] = useState<'ready' | 'saving' | 'retry' | 'saved'>('ready');
  const pending = useRef<Command | null>(null);
  const busy = useRef(false);
  if (!props.subscribed) return <p>订阅后可确认带练目标。</p>;
  if (!props.positioningVersionId || props.positioningVersionId !== props.currentVersionId || props.businessId !== summary.businessId)
    return <p>请先确认当前账号的最新定位报告。</p>;
  if (summary.stage || summary.goals.length || status === 'saved') return <p role="status">已有目标，请查看当前计划。</p>;
  if (summary.bindings && !summary.bindings[platform]) return <p>请先在「平台分工与定位」确认这个平台的定位。</p>;
  const valid = /^\d{1,10}$/.test(total) && Number(total) >= 10 && Number(total) <= 1_000_000_000 && Number(total) % 10 === 0;
  const weeks = reviseWeeks(firstWeeks(platform), valid ? Number(total) : initial, 1);
  const start = localDate(summary.asOf, timeZone);
  const unit = PLATFORMS[platform].reach === 'views' ? '播放' : '展示';
  const confirm = async () => {
    if (busy.current || !valid) return;
    busy.current = true;
    setStatus('saving');
    try {
      const command = pending.current ?? firstGoal(props, Number(total), crypto.randomUUID());
      if (!command) return;
      pending.current = command;
      await props.accept(command);
      setStatus('saved');
    } catch {
      setStatus('retry');
    } finally { busy.current = false; }
  };
  return (
    <section className="mx-auto grid max-w-xl gap-5 py-4">
      <h3 className="text-xl font-semibold">{PLATFORMS[platform].name} · 第一个月</h3>
      <p>按新账号起步节奏，建议四周共 {initial.toLocaleString('zh-CN')} 次{unit}。这是建议值，实际效果要看发布后的数据。</p>
      <label>四周{unit}目标
        <input className="ml-2 max-w-full rounded-lg border p-2" inputMode="numeric" value={total} disabled={status !== 'ready'}
          onChange={e => setTotal(e.target.value)} />
      </label>
      {valid ? <ol className="divide-y">{weeks.map((value, index) =>
        <li key={index} className="flex flex-wrap items-center justify-between gap-2 py-3">
          <span>第 {index + 1} 周 · {displayDate(addDays(start, index * 7))} 至 {displayDate(addDays(start, index * 7 + 6))}</span>
          <strong className="tabular-nums">{value.toLocaleString('zh-CN')} 次{unit}</strong>
        </li>)}</ol> : <p role="alert">请输入 10 至 10 亿之间的整数，按 10 取整。</p>}
      <p className="text-sm text-neutral-600">按 {timeZone === 'Asia/Shanghai' ? '上海时间' : timeZone} 计算。确认后启用这个目标，计划另行确认。不会自动发布或扣积分。</p>
      {status === 'retry' && <p role="alert">结果暂未确认，请重试原请求。若定位或目标已有变化，请刷新核对。</p>}
      <button type="button" data-goal-confirm="" className="min-h-11 rounded-full bg-neutral-900 px-6 text-white disabled:opacity-50"
        disabled={!valid || status === 'saving'} onClick={() => void confirm()}>
        {status === 'saving' ? '确认中…' : status === 'retry' ? '重试原请求' : '确认目标，预览计划'}
      </button>
    </section>
  );
}
