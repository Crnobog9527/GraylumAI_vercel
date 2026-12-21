'use client';
/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
import { useState } from 'react';
import { trpc } from '@/trpc/client';

type Business = { businessId: string; revision?: number };

/**
 * Owner 2026-12-20 (g-graylum#1182): a positioning under "待归类" can be renamed. Its name is its business's name (the row reads
 * "<name> · 定位分析"), changed through the library's existing business edit; no new table or function.
 */
export function useDraftRename(businesses: readonly Business[], refetch: () => Promise<unknown>) {
  const edit = trpc.opc.editLibrary.useMutation();
  const [editing, setEditing] = useState(''), [value, setValue] = useState(''), [error, setError] = useState('');
  async function save(businessId: string) {
    const name = value.trim(), business = businesses.find(entry => entry.businessId === businessId);
    if (!name || name.length > 120) { setError('名字不能为空，最多 120 个字。'); return; }
    if (!business?.revision) { setError('名字没有保存，请刷新后再试。'); return; }
    setError('');
    try {
      await edit.mutateAsync({ requestId: crypto.randomUUID(), target: 'business', targetId: businessId,
        expectedRevision: business.revision, patch: { name } });
      setEditing('');
    } catch { setError('名字没有保存（可能在别处改过）。列表已刷新，请再试一次。'); }
    await refetch();
  }
  return { editing, value, setValue, error, busy: edit.isPending,
    start: (draftId: string, name: string) => { setEditing(draftId); setValue(name); setError(''); },
    cancel: () => setEditing(''), save };
}
