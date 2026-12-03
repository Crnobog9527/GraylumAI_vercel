/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
'use client';

import { AdminConfirmDialog } from '@/components/admin/AdminConfirmDialog';
import { describeUserChange, userChangeSubject } from './userChange';
import type { UsersAdmin } from './useUsersAdmin';

// The confirmation for a status, membership or role change picked in the users table.
export function UserChangeConfirm({ admin }: { admin: UsersAdmin }) {
  const { pendingChange, changeError, changePending, confirmPendingChange, cancelPendingChange } = admin;
  if (!pendingChange) return null;
  const text = describeUserChange(pendingChange);
  return (
    <AdminConfirmDialog
      open
      title={text.title}
      subject={userChangeSubject(pendingChange.user)}
      changes={text.changes}
      warning={text.warning}
      danger={text.danger}
      confirmLabel={text.confirmLabel}
      pending={changePending}
      error={changeError}
      onConfirm={confirmPendingChange}
      onCancel={cancelPendingChange}
    />
  );
}
