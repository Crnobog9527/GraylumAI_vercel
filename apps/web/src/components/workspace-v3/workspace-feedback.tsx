'use client';
/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */

import { useState } from 'react';
import Link from 'next/link';
import { MessageSquareText } from 'lucide-react';
import { Dialog, DialogContent, DialogDescription, DialogTitle, DialogTrigger } from '@/components/ui/dialog';
import { categoryOptions } from '@/components/profile/ticketsShared';
import { trpc } from '@/trpc/client';
import styles from '@/components/opc/workspace-frame.module.css';

const empty = { title: '', description: '', category: 'technical_support' };

export function WorkspaceFeedback() {
  const [draft, setDraft] = useState(empty);
  const [sending, setSending] = useState(false);
  const [open, setOpen] = useState(false);
  return <Dialog open={open} onOpenChange={next => { if (!sending) setOpen(next); }}>
    <DialogTrigger aria-label="在线反馈" title="在线反馈"><MessageSquareText size={16} aria-hidden="true" /></DialogTrigger>
    <DialogContent tone="light" className="max-h-[90dvh] max-w-[480px] gap-0 overflow-auto p-0">
      <DialogTitle className="border-b px-6 py-4 text-xl">在线反馈</DialogTitle>
      <DialogDescription className="sr-only">提交问题或建议，后续可在我的工单查看。</DialogDescription>
      <FeedbackForm draft={draft} update={setDraft} sending={setSending} />
    </DialogContent>
  </Dialog>;
}

function FeedbackForm({ draft, update, sending }: {
  draft: typeof empty;
  update: (change: typeof empty) => void;
  sending: (pending: boolean) => void;
}) {
  const ticket = trpc.ticket.createTicket.useMutation();
  async function submit() {
    if (ticket.isPending) return;
    sending(true);
    try {
      await ticket.mutateAsync({ ...draft, title: draft.title.trim(), description: draft.description.trim(), attachments: [] });
      update(empty);
    } catch {
      // The mutation error below directs the user to check their tickets before resubmitting.
    } finally {
      sending(false);
    }
  }
  return <div className={styles.feedbackBody}>
    {ticket.isSuccess ? <>
      <p role="status">反馈已提交。你可以在我的工单查看后续进度。</p>
      <Link href="/app/profile?tab=tickets">查看我的工单 →</Link>
    </> : <>
      <p>提交问题或建议，后续可在我的工单查看。</p>
      <fieldset disabled={ticket.isPending}>
        <label>问题类型<select value={draft.category} onChange={e => update({ ...draft, category: e.target.value })}>
          {categoryOptions.filter(option => option.value !== 'billing')
            .map(({ value, label }) => <option key={value} value={value}>{label}</option>)}
        </select></label>
        <label>工单标题<input maxLength={80} value={draft.title} onChange={e => update({ ...draft, title: e.target.value })} /></label>
        <label>问题描述<textarea maxLength={2000} value={draft.description} onChange={e => update({ ...draft, description: e.target.value })} /></label>
      </fieldset>
      {ticket.isError && <p role="alert" className={styles.feedbackError}>提交结果未确认，请在“我的工单”核对后再尝试，避免重复提交。</p>}
      <footer><Link href="/app/profile?tab=tickets">我的工单</Link>
        <button type="button" disabled={ticket.isPending || !draft.title.trim() || !draft.description.trim()} onClick={submit}>
          {ticket.isPending ? '提交中…' : '提交反馈'}</button>
      </footer>
    </>}
  </div>;
}
