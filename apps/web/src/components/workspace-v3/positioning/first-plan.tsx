/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
"use client";
import { useRef, useState } from 'react';
import { addDays, localDate, slotsSaveInput, type GrowthPlatform, type GrowthSummary } from '@repo/api/src/shared/growth';
import { firstPlanDates } from '@repo/api/src/shared/firstPlanDates';
import { PLATFORMS } from '../platforms';

type Summary = Pick<GrowthSummary, 'businessId' | 'stage' | 'goals' | 'slots' | 'asOf'>;
type Context = {
  summary: Summary;
  businessId: string;
  platform: GrowthPlatform;
  positioningVersionId: string;
  goalVersion: number;
  subscribed: boolean;
  directions: readonly string[];
  firstTitle: string;
};
type Command = ReturnType<typeof slotsSaveInput.parse>;
type Props = Context & { save: (input: Command) => Promise<void> };

// First month for a single primary platform. No assumed winners and no automatic publishing.
export function firstPlan(input: Context) {
  const { summary, businessId, platform, goalVersion, positioningVersionId, subscribed, firstTitle } = input;
  const { stage, goals, slots } = summary;
  const goal = goals[0];
  const directions = [...new Set(input.directions.map(value => value.trim()).filter(Boolean))];
  if (!subscribed || summary.businessId !== businessId || !stage || stage.number !== 1 || stage.planRevision !== 0 ||
      slots.length || goals.length !== 1 || !goal || goal.platform !== platform || !goal.weeks.some(n => n > 0) ||
      goal.version !== goalVersion || !positioningVersionId || goal.positioningVersionId !== positioningVersionId ||
      !directions.length || directions.some(d => d.length > 80) || !firstTitle.trim() || firstTitle.trim().length > 200) return null;
  const today = localDate(summary.asOf, stage.timeZone);
  const dates = firstPlanDates(stage.startsOn, today);
  if (!dates.length) return null;
  return dates.map((plannedOn, i) => ({
    plannedOn,
    platforms: [platform],
    title: i === 0 ? firstTitle.trim() : null,
    direction: i < 6 ? directions[i % directions.length]! : null,
  }));
}

export function planCommand(context: Context, uuid = () => crypto.randomUUID()) {
  const slots = firstPlan(context);
  const { stage } = context.summary;
  if (!slots || !stage) return null;
  return slotsSaveInput.parse({ businessId: context.businessId, requestId: uuid(), stageId: stage.id,
    expectedPlanRevision: stage.planRevision, changes: slots.map(slot => ({ op: 'add', slot, slotId: uuid() })) });
}

export function FirstPlan(props: Props) {
  const { summary, platform, positioningVersionId, goalVersion, firstTitle, directions } = props;
  const today = summary.stage && localDate(summary.asOf, summary.stage.timeZone);
  const key = JSON.stringify([summary.businessId, summary.stage, today, platform, positioningVersionId, goalVersion, firstTitle, directions]);
  return <PlanForm key={key} {...props} />;
}

function PlanForm(props: Props) {
  const [state, setState] = useState<'preview' | 'asking' | 'saving' | 'retry' | 'done'>('preview');
  const pending = useRef<Command | null>(null);
  const busy = useRef(false);
  const slots = firstPlan(props);
  if (!props.subscribed) return <p>订阅后可确认首月计划。</p>;
  const { stage, asOf, goals, businessId } = props.summary;
  const matches = stage && businessId === props.businessId && goals.length === 1 && goals[0]?.platform === props.platform &&
    goals[0].version === props.goalVersion && goals[0].positioningVersionId === props.positioningVersionId;
  if (matches && stage.planRevision > 0 && props.summary.slots.length)
    return <p role="status">首月计划已确认，请在当前计划中查看。</p>;
  if (matches && localDate(asOf, stage.timeZone) >= addDays(stage.startsOn, 27))
    return <p role="status">首月已没有可安排的日期，请到目标页查看下一阶段。</p>;
  if (props.firstTitle.trim().length > 200 || props.directions.some(d => d.trim().length > 80))
    return <p role="status">请将第一条标题缩短到 200 字以内、方向缩短到 80 字以内，再预览计划。</p>;
  if (!slots || !stage) return <p role="status">计划或定位已变化，请刷新后查看当前目标和计划。</p>;
  if (state === 'done') return <p role="status">首月计划已确认，第一条是「{slots[0]!.title}」。</p>;
  const confirm = async () => {
    if (busy.current || (state !== 'asking' && state !== 'retry')) return;
    busy.current = true;
    setState('saving');
    try {
      const command = pending.current ?? planCommand(props);
      if (!command) throw new Error('GROWTH_VERSION_CONFLICT');
      pending.current = command;
      await props.save(command);
      setState('done');
    } catch { setState('retry'); }
    finally { busy.current = false; }
  };
  return (
    <section className="mx-auto grid max-w-2xl gap-5 py-4 [overflow-wrap:anywhere]">
      <h3 className="text-xl font-semibold">{PLATFORMS[props.platform].name} · 首月计划</h3>
      <p>{slots.length === 12 ? '每周三条。' : '只安排明天起的剩余日期。'}前六条轮流试方向，之后等有了数据再决定。</p>
      {[0, 1, 2, 3].map(week => <section key={week}>
        <h4 className="font-semibold">第 {week + 1} 周</h4>
        <ol className="divide-y">{slots.filter(s =>
          s.plannedOn >= addDays(stage.startsOn, week * 7) && s.plannedOn < addDays(stage.startsOn, week * 7 + 7)).map(slot =>
          <li key={slot.plannedOn} className="flex flex-wrap gap-3 py-2">
            <time className="tabular-nums text-neutral-600">{slot.plannedOn}</time>
            <span>{slot.title || slot.direction || '待复盘后确定方向'}</span>
          </li>)}</ol>
      </section>)}
      {state === 'preview'
        ? <button onClick={() => setState('asking')} className="min-h-11 rounded-full border">采用这个安排</button>
        : <section className="grid gap-3 rounded-xl bg-neutral-100 p-4">
          <p>确认后新增 {slots.length} 个计划位，第一条是「{slots[0]!.title}」。不会改目标、扣积分、排期或发布。</p>
          {state === 'retry' && <p role="alert">目标已保留。计划结果未确认，重试只核对这次计划。版本变化时请刷新。</p>}
          <button type="button" data-goal-confirm="" className="min-h-11 rounded-full bg-neutral-900 text-white"
            onClick={() => void confirm()} disabled={state === 'saving'}>
            {state === 'saving' ? '保存中…' : state === 'retry' ? '重试原计划' : '确认计划和第一条'}
          </button>
          {state === 'asking' && <button className="min-h-11" onClick={() => setState('preview')}>先不采用</button>}
        </section>}
    </section>
  );
}
