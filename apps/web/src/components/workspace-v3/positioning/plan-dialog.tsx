/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
'use client';

import type { PlanTopic } from '@repo/api/src/shared/firstPlanDates';
import { useRef, useState, useLayoutEffect } from 'react';
import { Dialog, DialogContent, DialogDescription, DialogTitle, DialogTrigger } from '@/components/ui/dialog';
import { MonthGrid, directionColor, type PlanRow } from './month-grid';
import { calendar, describe, experiments, frequencies, schedule, type options, type Rate } from './cadence';
import s from './plan-dialog.module.css';

export type PlanModal = {
  rate: Rate;
  setRate: (rate: Rate) => void;
  open: boolean;
  setOpen: (open: boolean) => void;
  disabled: boolean;
  dateChanged: boolean;
};

type Props = {
  rates: ReturnType<typeof options>;
  directions: string[];
  today: string;
  base: PlanRow[];
  modal: PlanModal;
  startsOn: string;
  slots: PlanRow[];
  topics?: readonly PlanTopic[];
  saving: boolean;
  retry: boolean;
  confirm: () => Promise<void>;
};

export function PlanDialog({ rates, directions, today, base, modal, slots, topics, startsOn, saving, retry, confirm }: Props) {
  const title = useRef<HTMLHeadingElement>(null);
  const body = useRef<HTMLDivElement>(null);
  const adjust = useRef<HTMLButtonElement>(null);
  const [editing, edit] = useState(false);
  const [choice, choose] = useState<Rate>();
  const { current, choices, dates, notice } = rates;
  const single = directions.length === 1;
  const partial = calendar(startsOn, startsOn)[current].some(day => day <= today);
  const back = () => {
    edit(false);
    requestAnimationFrame(() => (adjust.current ?? title.current)?.focus());
  };
  useLayoutEffect(() => {
    if (body.current) body.current.scrollTop = 0;
    if (editing) title.current?.focus();
  }, [editing]);
  const locked = saving || retry || modal.disabled;
  return <Dialog open={modal.open} onOpenChange={open => { if (!saving) { edit(false); modal.setOpen(open); } }}>
    <p>首月目标已确认，计划还未采用。</p>
    <DialogTrigger className={s.primary} disabled={modal.disabled}>看第一个月怎么安排</DialogTrigger>
    <DialogContent tone="light" data-first-month="" aria-busy={saving} className={s.sheet}
      onOpenAutoFocus={event => { event.preventDefault(); title.current?.focus(); }}>
      {editing ? <>
        <header><DialogTitle tabIndex={-1} ref={title} className={s.title}>一周能做几条</DialogTitle></header>
        <div ref={body} className={s.body}>
          <DialogDescription className={s.now}>现在：{frequencies[current][1]}，一共 {slots.length} 条</DialogDescription>
          {choices.map(rate => {
            const rows = schedule(startsOn, dates[rate], rate, directions, base[0]!);
            return <label key={rate} className={s.option}>
              <input type="radio" name="frequency" checked={choice === rate} onChange={() => choose(rate)} />
              <span><small>{frequencies[rate][0]}{current === rate && ' · 当前'}</small>
                <strong>{frequencies[rate][1]}</strong>
                <span className={s.days}>{rows.map(row => {
                  const color = directionColor(row.direction, directions);
                  const month = Number(row.plannedOn.slice(5, 7));
                  const day = Number(row.plannedOn.slice(8));
                  const name = row.direction ? '方向：' + row.direction : single ? '等数据定选题' : '等数据定方向';
                  return <span key={row.plannedOn} role="img" aria-label={month + ' 月 ' + day + ' 日，' + name}
                    style={{ color: color.text, background: color.plan, borderColor: color.border }}>{month}/{day}</span>;
                })}</span>
                <small>{describe(rate, startsOn, rows, base, directions.length)}</small>
              </span>
            </label>;
          })}
        </div>
        <footer><div className={s.actions}>
          {!choice && <span>先选一个</span>}
          <button className={s.primary} disabled={!choice || locked} type="button" onClick={() => {
            if (choice) modal.setRate(choice);
            edit(false);
            requestAnimationFrame(() => title.current?.focus());
          }}>按这个改</button>
          <button type="button" className={s.secondary} onClick={back}>返回</button>
        </div></footer>
      </> : <>
      <header>
        <DialogTitle tabIndex={-1} ref={title} className={s.title}>第一个月测试计划</DialogTitle>
        <span>{slots.length} 条</span>
      </header>
      <div ref={body} className={s.body}>
        <DialogDescription className={s.intro}>
          {notice && <span className="block">{notice}</span>}
          {current !== 'three' && <span className="block">已改成{frequencies[current][1]}，还没保存。
            {describe(current, startsOn, slots, base, directions.length).replace(/。?$/, '。')}</span>}
          {partial ? '只安排明天起的剩余日期。' : '这个月是测试期。'}
          {experiments(startsOn, slots, single).intro()}每条只试一处，才知道是哪里起了作用。
        </DialogDescription>
        <MonthGrid startsOn={startsOn} slots={slots} directionCount={directions.length} topics={topics} compact />
      </div>
      <footer>
        <p className={s.notice}>
          <span className={s.first}>确认后新增 {slots.length} 个计划位，第一条是「<span title={slots[0]!.title ?? undefined}>{slots[0]!.title}</span>」。</span>
          <span>不会改目标、扣积分、排期或发布。</span>
        </p>
        {modal.dateChanged && <p role="status">日期已变化，请查看更新后的安排并再次确认。</p>}
        {retry && <p role="alert">目标已保留。计划结果未确认，重试只核对这次计划。版本变化时请刷新。</p>}
        <div className={s.actions}>
          <button type="button" data-goal-confirm="" className={s.primary} disabled={saving || modal.disabled}
            onClick={() => void confirm()}>{saving ? '保存中…' : retry ? '重试原计划' : '就按这个来'}</button>
           {!!choices.length && <button type="button" ref={adjust} className={s.secondary} disabled={locked}
            onClick={() => { choose(current === 'three' ? undefined : current); edit(true); }}>我一周做不了 3 条</button>}
        </div>
      </footer>
      </>}
    </DialogContent>
  </Dialog>;
}
