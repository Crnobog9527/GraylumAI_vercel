/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
"use client";
import { useRef, useState } from 'react';
import {
  addDays, assertWeeks, goalsAcceptInput, goalTotal, localDate, reviseWeeks, type GrowthPlatform, type GrowthSummary,
} from '@repo/api/src/shared/growth';
import { displayDate, monthDay } from '../display-date';
import { PLATFORMS } from '../platforms';

type Context = {
  businessId: string;
  platform: GrowthPlatform;
  platforms?: GrowthPlatform[];
  timeZone: string;
  positioningVersionId: string | null;
  currentVersionId: string | null;
  subscribed: boolean;
  summary: Pick<GrowthSummary, 'businessId' | 'stage' | 'goals' | 'asOf' | 'bindings'>;
};
type Command = ReturnType<typeof goalsAcceptInput.parse>;
type Amounts = Partial<Record<GrowthPlatform, string>>;
type Props = Context & {
  accept: (command: Command) => Promise<void>;
  draft?: { value: Amounts; change: (s: Amounts) => void };
};

// Suggested reach is calculated independently for each platform.
export function firstWeeks(platform: GrowthPlatform) {
  const share = { instagram: 40, tiktok: 60, youtube: 20, x: 12 }[platform];
  const weeks = [3000, 3450, 4050, 4500].map(value => Math.round(value * share / 1000) * 10);
  assertWeeks(weeks);
  return weeks;
}

export function firstGoal(context: Context, amounts: number | Amounts, requestId: string) {
  const { businessId, platform, summary, timeZone, positioningVersionId } = context;
  if (!context.subscribed || !positioningVersionId || positioningVersionId !== context.currentVersionId ||
      businessId !== summary.businessId || summary.stage || summary.goals.length) return null;
  const platforms = context.platforms ?? [platform];
  if (platforms[0] !== platform || new Set(platforms).size !== platforms.length) return null;
  const goals = [];
  for (const id of platforms) {
    const bindingId = summary.bindings?.[id];
    if (summary.bindings && !bindingId) return null;
    const template = firstWeeks(id);
    const raw = typeof amounts === 'number' ? (id === platform ? String(amounts) : '') : amounts[id];
    if (!raw || !validAmount(raw)) return null;
    const total = Number(raw);
    goals.push({ platform: id, ...(bindingId ? { bindingId } : {}), expectedVersion: 0, positioningVersionId,
      weeks: reviseWeeks(template, total, 1), source: total === goalTotal(template) ? 'suggested' : 'user' });
  }
  return goalsAcceptInput.parse({
    businessId, requestId, stage: { number: 1, startsOn: localDate(summary.asOf, timeZone), timeZone, expectedRevision: 0 }, goals,
  });
}

const validAmount = (value: string) => /^\d{1,10}$/.test(value) && Number(value) >= 10 &&
  Number(value) <= 1_000_000_000 && Number(value) % 10 === 0;

export function FirstGoal(props: Props) {
  const platforms = props.platforms ?? [props.platform];
  const scope = JSON.stringify([props.businessId, props.positioningVersionId, props.timeZone, props.subscribed,
    platforms.map(id => [id, props.summary.bindings?.[id]])]);
  return <GoalDraft key={scope} {...props} />;
}

// A new day invalidates the confirmation and request ID, not the user's targets.
function GoalDraft(props: Props) {
  const [amounts, setAmounts] = useState<Amounts>({});
  return <GoalForm key={localDate(props.summary.asOf, props.timeZone)} {...props}
    draft={props.draft ?? { value: amounts, change: setAmounts }} />;
}

function GoalForm(props: Props & Required<Pick<Props, 'draft'>>) {
  const { summary, timeZone, draft } = props;
  const platforms = props.platforms ?? [props.platform];
  const [status, setStatus] = useState<'ready' | 'saving' | 'retry' | 'saved'>('ready');
  const pending = useRef<Command | null>(null);
  const busy = useRef(false);
  if (!props.subscribed) return <p>订阅后可确认带练目标。</p>;
  if (!props.positioningVersionId || props.positioningVersionId !== props.currentVersionId || props.businessId !== summary.businessId)
    return <p>请先确认当前账号的最新定位报告。</p>;
  if (summary.stage || summary.goals.length || status === 'saved') return <p role="status">已有目标，请查看当前计划。</p>;
  if (summary.bindings && platforms.some(id => !summary.bindings?.[id]))
    return <p>请先在「平台分工与定位」确认所选平台的定位。</p>;
  const amounts: Amounts = {};
  for (const id of platforms) amounts[id] = draft.value[id] ?? String(goalTotal(firstWeeks(id)));
  const valid = platforms.every(id => validAmount(amounts[id]!));
  const start = localDate(summary.asOf, timeZone);
  const multiple = platforms.length > 1;
  const targets = platforms.map(id => {
    const template = firstWeeks(id);
    const total = amounts[id]!;
    return { id, total, unit: PLATFORMS[id].reach === 'views' ? '播放' : '展示', initial: goalTotal(template),
      weeks: validAmount(total) ? reviseWeeks(template, Number(total), 1) : null };
  });
  const confirm = async () => {
    if (busy.current || !valid) return;
    busy.current = true;
    setStatus('saving');
    try {
      const command = pending.current ?? firstGoal(props, amounts, crypto.randomUUID());
      if (!command) throw new Error('GROWTH_VERSION_CONFLICT');
      pending.current = command;
      await props.accept(command);
      setStatus('saved');
    } catch {
      setStatus('retry');
    } finally { busy.current = false; }
  };
  return (
    <section className="mx-auto grid max-w-3xl gap-5 py-4">
      <div className={multiple ? 'grid grid-cols-2 gap-5' : ''}>
        {targets.map(({ id, total, unit, initial, weeks }) =>
          <div key={id} className="grid min-w-0 content-start gap-2">
            <h3 className="font-semibold">{PLATFORMS[id].name} · 第一个月</h3>
            <p>建议四周共 {initial.toLocaleString('zh-CN')} 次{unit}</p>
            <label className="flex items-center gap-2 whitespace-nowrap">四周{unit}目标
              <input className="min-w-0 w-28 rounded-lg border p-2" inputMode="numeric" value={total} disabled={status !== 'ready'}
                aria-label={multiple ? PLATFORMS[id].name + ' 四周' + unit + '目标' : undefined}
                onChange={e => draft.change({ ...draft.value, [id]: e.target.value })} />
            </label>
            {!weeks && <p role="alert">请输入 10 到 10 亿之间的数，必须是 10 的倍数。</p>}
          </div>)}
      </div>
      <table className="w-full table-fixed text-right tabular-nums">
        <thead><tr>
          <th scope="col" className={multiple ? 'w-28 text-left' : 'w-2/3 text-left'}>每周目标</th>
          {targets.map(({ id, unit }) => <th key={id} scope="col">{PLATFORMS[id].name}<br/>{unit}</th>)}
        </tr></thead>
        <tbody>{[0, 1, 2, 3].map(index =>
          <tr key={index} className="border-t">
            <th scope="row" className="py-2 text-left font-normal">
              {multiple ? <>第 {index + 1} 周
                <span className="block text-xs text-neutral-600">{monthDay(addDays(start, index * 7))} – {monthDay(addDays(start, index * 7 + 6))}</span>
              </> : <>第 {index + 1} 周 · {displayDate(addDays(start, index * 7))} 至 {displayDate(addDays(start, index * 7 + 6))}</>}
            </th>
            {targets.map(({ id, weeks }) => <td key={id} className="font-semibold">{weeks?.[index].toLocaleString('zh-CN') ?? '—'}</td>)}
          </tr>)}</tbody>
      </table>
      <p>按新账号起步节奏估算，实际效果要看发布后的数据。</p>
      <p className="text-sm text-neutral-600">按 {timeZone === 'Asia/Shanghai' ? '上海时间' : timeZone} 计算。确认后启用目标，计划另行确认。不会自动发布或扣积分。</p>
      {status === 'retry' && <p role="alert">结果暂未确认，请重试原请求。若定位或目标已有变化，请刷新核对。</p>}
      <button type="button" data-goal-confirm="" className="min-h-11 rounded-full bg-neutral-900 px-6 text-white disabled:opacity-50"
        disabled={!valid || status === 'saving'} onClick={() => void confirm()}>
        {status === 'saving' ? '确认中…' : status === 'retry' ? '重试原请求' : '确认目标，预览计划'}
      </button>
    </section>
  );
}
