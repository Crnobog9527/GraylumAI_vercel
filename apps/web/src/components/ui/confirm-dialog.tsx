'use client';
/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
import { useState, type ReactNode } from 'react';
import { Button } from '@/components/ui/button';
import {
  Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle,
} from '@/components/ui/dialog';

// The same look as the conversation delete dialog (components/opc/conversation-delete-dialog.tsx): a light panel,
// an outlined 取消 and a red confirm button.
const ghostStyle = { background: 'transparent', borderColor: 'var(--gl-border-control)', color: 'var(--gl-text-body)' };
const dangerStyle = { background: '#dc2626', color: '#fff' };

/**
 * One question before an action that cannot be undone (UI-POLISH U2). The caller owns the request: while it is
 * `pending` the dialog cannot be closed or confirmed twice; with an `error` it stays open and shows that sentence;
 * the caller closes it (`open` false) once the action has succeeded.
 */
export function ConfirmDialog({ open, title, description, confirmLabel, pending = false, error, onConfirm, onCancel }: {
  open: boolean;
  /** The action and the object's name, as a question. */
  title: ReactNode;
  /** One sentence: what really happens. */
  description: ReactNode;
  /** Named after the action (删除 / 移除 / 关闭工单), never 确定. */
  confirmLabel: string;
  pending?: boolean;
  /** A sentence a person can read; never an internal code or a raw error message. */
  error?: string | null;
  onConfirm: () => void;
  onCancel: () => void;
}) {
  // The buttons that open this dialog live outside it and are not Radix triggers, so closing it would drop the keyboard
  // focus on the page body. Remember what had the focus when the dialog opened and give it back when it closes.
  const [wasOpen, setWasOpen] = useState(open);
  const [opener, setOpener] = useState<HTMLElement | null>(null);
  if (open !== wasOpen) {
    setWasOpen(open);
    if (open) setOpener(typeof document !== 'undefined' && document.activeElement instanceof HTMLElement ? document.activeElement : null);
  }
  return <Dialog open={open} onOpenChange={(next) => { if (!next && !pending) onCancel(); }}>
    <DialogContent tone="light" className="sm:max-w-md"
      onCloseAutoFocus={(event) => { if (opener?.isConnected) { event.preventDefault(); opener.focus(); } }}>
      <DialogHeader>
        <DialogTitle className="leading-snug" style={{ color: 'var(--text-primary)' }}>{title}</DialogTitle>
        <DialogDescription style={{ color: 'var(--text-secondary)' }}>{description}</DialogDescription>
      </DialogHeader>
      {error ? <p role="alert" className="text-sm" style={{ color: '#dc2626' }}>{error}</p> : null}
      <DialogFooter className="gap-2">
        <Button variant="outline" style={ghostStyle} disabled={pending} onClick={onCancel}>取消</Button>
        <Button style={dangerStyle} disabled={pending} onClick={onConfirm}>{confirmLabel}</Button>
      </DialogFooter>
    </DialogContent>
  </Dialog>;
}
