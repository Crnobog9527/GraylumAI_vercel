/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
"use client";
import { firstPlanDates, type PlanTopic } from '@repo/api/src/shared/firstPlanDates';
import { useRef, useState } from 'react';
import { addDays, localDate, slotsSaveInput, type GrowthPlatform, type GrowthSummary } from '@repo/api/src/shared/growth';
import { options, schedule } from './cadence';
import { PlanDialog, type PlanModal } from './plan-dialog';
import { MonthGrid, planIntro } from './month-grid';
import { PLATFORMS } from '../platforms';

type Summary = Pick<GrowthSummary, 'businessId' | 'stage' | 'goals' | 'slots' | 'asOf' | 'bindings'>;
type Context = {
  summary: Summary;
  businessId: string;
  platform: GrowthPlatform;
  platforms?: GrowthPlatform[];
  positioningVersionId: string;
  goalVersion: number;
  subscribed: boolean;
  directions: readonly string[];
  firstTitle: string;
  topics?: readonly PlanTopic[];
};
type Command = ReturnType<typeof slotsSaveInput.parse>;
type Props = Context & { modal?: PlanModal; save: (input: Command) => Promise<void> };

function planPlatforms({ summary, platforms, platform, positioningVersionId, goalVersion }: Context) {
  const selected = platforms ?? [platform];
  if (!positioningVersionId || selected[0] !== platform || new Set(selected).size !== selected.length ||
      (!platforms && summary.goals.length !== 1)) return null;
  const active = summary.goals.filter(goal => goal.positioningVersionId === positioningVersionId
    && (!summary.bindings || (!!goal.bindingId && goal.bindingId === summary.bindings[goal.platform]))
    && (goal.platform !== platform || goal.version === goalVersion) && goal.weeks.some(n => n > 0))
    .map(goal => goal.platform);
  if (new Set(active).size !== active.length || selected.some(id => !active.includes(id))) return null;
  // Keep the published order, then include goals added before the first plan was confirmed.
  return [...selected, ...active.filter(id => !selected.includes(id))];
}

// One shared slot per date, even when the report names multiple platforms.
export function firstPlan(input: Context) {
  const { summary, businessId, subscribed, firstTitle } = input;
  const platforms = planPlatforms(input);
  const { stage, slots } = summary;
  const directions = [...new Set(input.directions.map(value => value.trim()).filter(Boolean))];
  if (!subscribed || summary.businessId !== businessId || !stage || stage.number !== 1 || stage.planRevision !== 0 ||
      slots.length || !platforms ||
      !directions.length || directions.some(d => d.length > 80) || !firstTitle.trim() || firstTitle.trim().length > 160) return null;
  const today = localDate(summary.asOf, stage.timeZone);
  const dates = firstPlanDates(stage.startsOn, today);
  if (!dates.length) return null;
  return schedule(stage.startsOn, dates, 'three', directions, { platforms, title: firstTitle.trim() }, input.topics);
}

export function planCommand(context: Context, uuid = () => crypto.randomUUID(), slots = firstPlan(context)) {
  const { stage } = context.summary;
  if (!slots || !stage) return null;
  return slotsSaveInput.parse({ businessId: context.businessId, requestId: uuid(), stageId: stage.id,
    expectedPlanRevision: stage.planRevision, changes: slots.map(slot => ({ op: 'add', slot, slotId: uuid() })) });
}

export function FirstPlan(props: Props) {
  const { summary, platform, positioningVersionId, goalVersion, firstTitle, directions } = props;
  const today = summary.stage && localDate(summary.asOf, summary.stage.timeZone);
  const key = JSON.stringify([summary.businessId, summary.stage, today, platform, props.platforms, positioningVersionId, goalVersion,
    summary.goals.map(g => [g.platform, g.version]), firstTitle, directions, props.topics]);
  return <PlanForm key={key} {...props} />;
}

function PlanForm(props: Props) {
  const [state, setState] = useState<'preview' | 'asking' | 'saving' | 'retry' | 'done'>('preview');
  const pending = useRef<Command | null>(null);
  const busy = useRef(false);
  const base = firstPlan(props);
  if (!props.subscribed) return <p>订阅后可确认首月计划。</p>;
  const { stage, asOf, businessId } = props.summary;
  const matches = stage && businessId === props.businessId && planPlatforms(props);
  if (matches && stage.planRevision > 0 && props.summary.slots.length)
    return <p role="status">首月计划已确认，请在当前计划中查看。</p>;
  if (matches && localDate(asOf, stage.timeZone) >= addDays(stage.startsOn, 27))
    return <p role="status">首月已没有可安排的日期，请到目标页查看下一阶段。</p>;
  if (props.firstTitle.trim().length > 160 || props.directions.some(d => d.trim().length > 80))
    return <p role="status">请将第一条标题缩短到 160 字以内、方向缩短到 80 字以内，再预览计划。</p>;
  if (!base || !stage) return <p role="status">计划或定位已变化，请刷新后查看当前目标和计划。</p>;
  const today = localDate(asOf, stage.timeZone);
  const directions = [...new Set(props.directions.map(d => d.trim()).filter(Boolean))];
  const rates = options(stage.startsOn, today, props.modal?.rate ?? 'three');
  const slots = rates.current === 'three' ? base : schedule(stage.startsOn, rates.dates[rates.current], rates.current, directions, base[0]!, props.topics);
  if (state === 'done') return <p role="status">首月计划已确认，第一条是「{slots[0]!.title}」。</p>;
  const confirm = async () => {
    if (busy.current || props.modal?.disabled || (!props.modal && state !== 'asking' && state !== 'retry')) return;
    busy.current = true;
    setState('saving');
    try {
      const command = pending.current ?? planCommand(props, undefined, slots);
      if (!command) throw new Error('GROWTH_VERSION_CONFLICT');
      pending.current = command;
      await props.save(command);
      setState('done');
    } catch { setState('retry'); }
    finally { busy.current = false; }
  };
  if (props.modal) return <PlanDialog modal={props.modal} rates={rates} directions={directions} today={today}
    base={base} slots={slots} topics={props.topics} startsOn={stage.startsOn}
    saving={state === 'saving'} retry={state === 'retry'} confirm={confirm} />;
  return (
    <section data-first-month="" className="mx-auto grid min-w-0 max-w-6xl gap-5 py-4 [overflow-wrap:anywhere]">
      <h3 className="text-xl font-semibold">{slots[0]!.platforms.map(id => PLATFORMS[id].name).join('、')} · 首月计划</h3>
      <p>{slots.length === 12 ? '每周三条。' : '只安排明天起的剩余日期。'}{planIntro(slots)}</p>
      <MonthGrid startsOn={stage.startsOn} slots={slots} topics={props.topics} />
      {state === 'preview'
        ? <button onClick={() => setState('asking')} type="button" className="h-9 justify-self-start rounded-lg bg-neutral-900 px-4 text-white">采用这个安排</button>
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
