/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
'use client';

import { useRef } from 'react';
import { Dialog, DialogClose, DialogContent, DialogDescription, DialogTitle, DialogTrigger } from '@/components/ui/dialog';
import { MonthGrid, planIntro, type PlanRow } from './month-grid';
import s from './plan-dialog.module.css';

export type PlanModal = {
  open: boolean;
  setOpen: (open: boolean) => void;
  disabled: boolean;
  dateChanged: boolean;
};

type Props = {
  modal: PlanModal;
  startsOn: string;
  slots: PlanRow[];
  saving: boolean;
  retry: boolean;
  confirm: () => Promise<void>;
};

export function PlanDialog({ modal, slots, startsOn, saving, retry, confirm }: Props) {
  const cancel = useRef<HTMLButtonElement>(null);
  return <Dialog open={modal.open} onOpenChange={open => { if (!saving) modal.setOpen(open); }}>
    <p>首月目标已确认，计划还未采用。</p>
    <DialogTrigger className={s.primary} disabled={modal.disabled}>看第一个月怎么安排</DialogTrigger>
    <DialogContent tone="light" data-first-month="" aria-busy={saving} className={s.sheet}
      onOpenAutoFocus={event => { event.preventDefault(); cancel.current?.focus(); }}>
      <header>
        <DialogTitle className={s.title}>第一个月测试计划</DialogTitle>
        <span>{slots.length} 条</span>
      </header>
      <div className={s.body}>
        <DialogDescription className={s.intro}>
          {slots.length === 12 ? '这个月是测试期。' : '只安排明天起的剩余日期。'}
          {planIntro(slots)}每条只试一处，才知道是哪里起了作用。
        </DialogDescription>
        <MonthGrid startsOn={startsOn} slots={slots} compact />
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
          <DialogClose ref={cancel} className={s.secondary} disabled={saving}>再看看</DialogClose>
        </div>
      </footer>
    </DialogContent>
  </Dialog>;
}
