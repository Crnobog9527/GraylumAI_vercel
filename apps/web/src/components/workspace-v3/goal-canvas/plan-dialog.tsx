/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
'use client';

import { useEffect, useRef, useState } from 'react';
import { X } from 'lucide-react';
import { trpc } from '@/trpc/client';
import { PlanWorkspace } from './plan-review';
import month from '../positioning/month-grid.module.css';
import goals from './goals.module.css';

export function PlanDialog({ actorId, businessId, stageId }: {
  actorId: string; businessId: string; stageId: string;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const backdrop = useRef(false);
  const [open, setOpen] = useState(false);
  const utils = trpc.useUtils();
  const growth = utils.client.growth;
  function close() {
    const el = dialog.current;
    if (!el || el.querySelector('[aria-busy=true][data-editing=true]')) return;
    if (el.querySelector('[data-editing=true]') && !window.confirm('放弃未保存的调整并关闭四周计划？')) return;
    el.close();
  }
  useEffect(() => {
    if (!open) return;
    const escape = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || !dialog.current?.open) return;
      event.preventDefault();
      if (!event.repeat) close();
    };
    window.addEventListener('keydown', escape, true);
    return () => window.removeEventListener('keydown', escape, true);
  }, [open]);
  return <>
    <button className={goals.link} onClick={() => { setOpen(true); dialog.current?.showModal(); }}>看整个月</button>
    <dialog className={month.dialog} aria-label="四周计划" ref={dialog} onClose={() => setOpen(false)}
      onPointerDown={event => { backdrop.current = event.target === event.currentTarget; }}
      onClick={event => {
        const el = event.currentTarget;
        if (!backdrop.current || event.target !== el) return;
        const rect = el.getBoundingClientRect();
        if (event.clientX < rect.left || event.clientX > rect.right || event.clientY < rect.top || event.clientY > rect.bottom) close();
      }}
      onCancel={event => { event.preventDefault(); close(); }}>
      <header>全部平台 · 计划日只用于提醒，不会自动发布
        <button type="button" aria-label="关闭" onClick={close}><X size={17} /></button>
      </header>
      {open && <PlanWorkspace scope={{ actorId, businessId, stageId }} api={{
        read: () => growth.planCalendar.query({ businessId, stageId }),
        review: input => growth.planPreview.mutate(input),
        confirm: input => growth.planConfirm.mutate(input),
        receipt: requestId => growth.planReceipt.query({ businessId, requestId }),
        changed: () => { void utils.growth.summary.invalidate({ businessId }); },
      }} />}
    </dialog>
  </>;
}
