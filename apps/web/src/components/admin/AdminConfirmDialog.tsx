/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
'use client';

import { useState } from 'react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';

export interface AdminConfirmChange {
  label: string;
  from: string;
  to: string;
}

/**
 * The one confirmation the admin pages use before a change that takes effect at once: it names who is changed,
 * what changes from which value to which, and asks for the reason that goes into the operation log.
 * A failure stays in the dialog, so the Owner sees it next to what was attempted.
 */
export function AdminConfirmDialog({
  open, title, subject, changes, warning, confirmLabel = '确认修改', danger = false, reason: reasonMode = 'required', pending, error,
  onConfirm, onCancel,
}: {
  open: boolean;
  title: string;
  /** Who or what the change applies to, e.g. "阿甲（a@example.com）". */
  subject: string;
  changes: AdminConfirmChange[];
  warning?: string;
  confirmLabel?: string;
  danger?: boolean;
  /** 'none' when the change has no operation log to carry a reason: the dialog then does not ask for one. */
  reason?: 'required' | 'none';
  pending: boolean;
  error?: string | null;
  onConfirm: (reason: string) => void;
  onCancel: () => void;
}) {
  const [reason, setReason] = useState('');
  const trimmed = reason.trim();
  const close = () => { setReason(''); onCancel(); };

  return (
    <Dialog open={open} onOpenChange={(next) => { if (!next && !pending) close(); }}>
      <DialogContent
        data-testid="admin-confirm-dialog"
        className="max-w-md"
        style={{ background: 'var(--bg-secondary)', border: '1px solid var(--border-primary)' }}
      >
        <DialogHeader>
          <DialogTitle style={{ color: 'var(--text-primary)' }}>{title}</DialogTitle>
          <DialogDescription style={{ color: 'var(--text-secondary)' }}>对象：{subject}</DialogDescription>
        </DialogHeader>

        <div className="space-y-4">
          <dl className="space-y-2 rounded-lg p-3 text-sm" style={{ background: 'var(--bg-tertiary)' }}>
            {changes.map((change) => (
              <div key={change.label} className="flex flex-wrap items-center gap-x-2">
                <dt style={{ color: 'var(--text-tertiary)' }}>{change.label}</dt>
                <dd style={{ color: 'var(--text-primary)' }}>
                  {change.from} <span aria-hidden="true">→</span><span className="sr-only">改为</span>{' '}
                  <span className="font-semibold">{change.to}</span>
                </dd>
              </div>
            ))}
          </dl>
          {warning && <p className="text-sm text-amber-400">{warning}</p>}
          {reasonMode === 'required' && (
            <div className="space-y-2">
              <Label htmlFor="admin-confirm-reason" style={{ color: 'var(--text-secondary)' }}>原因（必填，会写进操作记录）</Label>
              <Input
                id="admin-confirm-reason"
                value={reason}
                maxLength={200}
                onChange={(event) => setReason(event.target.value)}
                placeholder="例如：用户申请、违规处理、测试"
                style={{ background: 'var(--bg-tertiary)', borderColor: 'var(--border-primary)' }}
              />
            </div>
          )}
          {error && <p role="alert" className="text-sm text-rose-400">没有保存：{error}</p>}
        </div>

        <DialogFooter>
          <Button
            variant="outline"
            onClick={close}
            disabled={pending}
            className="border-[var(--border-primary)] text-[var(--text-secondary)] hover:bg-[var(--bg-tertiary)]"
          >
            取消
          </Button>
          <Button
            onClick={() => onConfirm(trimmed)}
            disabled={(reasonMode === 'required' && !trimmed) || pending}
            className={danger
              ? 'bg-rose-600 text-white hover:bg-rose-600/90'
              : 'bg-[var(--color-primary)] text-black hover:bg-[var(--color-primary)]/90'}
          >
            {pending ? '保存中...' : confirmLabel}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
