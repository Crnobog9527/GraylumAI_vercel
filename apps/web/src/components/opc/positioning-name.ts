'use client';
/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
import { useEffect, useRef } from 'react';
import { trpc } from '@/trpc/client';

/*
 * Owner 2026-12-20 (g-graylum#1193, "定位分析对话的名字怎么自动起？：按已确认内容取"): a positioning is named from its confirmed
 * 赛道与内容, by code (no model). Until then the rail shows "新的定位分析 · <日期>" instead of the stored 未命名业务.
 */
export const UNNAMED_BUSINESS = '未命名业务';

type Field = { id: string; title?: string };
type Info = Record<string, { schema?: Field[]; values?: Record<string, { value?: string; status?: string }> }>;

const TRACK = (field: Field) => field.id === 'track' || /赛道|内容方向/.test(field.title ?? '');

/** A short name from the confirmed 赛道与内容: its first clause, at most 24 characters; null until it is confirmed. */
export function trackName(information: Info | undefined): string | null {
  for (const step of Object.values(information ?? {})) for (const field of step.schema ?? []) {
    const value = step.values?.[field.id];
    if (!TRACK(field) || value?.status !== 'confirmed') continue;
    const clause = (value.value ?? '').split(/[，。,；;：:！!？?\n]/).map(part => part.trim()).find(Boolean);
    if (!clause) continue;
    const chars = Array.from(clause);
    return chars.length > 24 ? chars.slice(0, 23).join('') + '…' : clause;
  }
  return null;
}

/** What the rail shows for a positioning: its own name, else "新的定位分析 · M/D". */
export function shownBusinessName(name: string | undefined, createdAt?: string) {
  if (name && name !== UNNAMED_BUSINESS) return name;
  const day = createdAt ? new Date(createdAt) : null;
  return '新的定位分析' + (day && !Number.isNaN(day.getTime()) ? ` · ${day.getMonth() + 1}/${day.getDate()}` : '');
}

/** Names the draft's business once its 赛道与内容 is confirmed, while it still has no name of its own: once per mount, until saved. */
export function useAutoPositioningName(draftId: string, information: Info | undefined) {
  const drafts = trpc.opc.list.useQuery(), library = trpc.opc.library.useQuery({ search: '', from: null, to: null });
  const edit = trpc.opc.editLibrary.useMutation(), utils = trpc.useUtils(), tried = useRef(false);
  const name = trackName(information);
  const draft = (drafts.data?.drafts as { draftId: string; businessId?: string; businessName?: string }[] | undefined)
    ?.find(entry => entry.draftId === draftId);
  const business = (library.data?.businesses as { businessId: string; name?: string; revision?: number }[] | undefined)
    ?.find(entry => entry.businessId === draft?.businessId);
  useEffect(() => {
    if (!name || !draft?.businessId || draft.businessName !== UNNAMED_BUSINESS || tried.current) return;
    // Only use the revision if its own snapshot still says unnamed. The list may be stale after a manual rename.
    if (!business?.revision || business.name !== UNNAMED_BUSINESS) return;
    const key = 'opc-auto-name:' + draftId, remember = () => { try { sessionStorage.setItem(key, '1'); } catch { /* Mount only. */ } };
    try { if (sessionStorage.getItem(key)) return; } catch { /* At most once per mount still holds. */ }
    tried.current = true;
    // Remembered only once it is saved: a failed try (a network error) is tried again on the next visit (review of #2197).
    void edit.mutateAsync({ requestId: crypto.randomUUID(), target: 'business', targetId: draft.businessId,
      expectedRevision: business.revision, patch: { name } })
      .then(() => { remember(); return Promise.all([utils.opc.list.invalidate(), utils.opc.library.invalidate()]); }, () => undefined);
  }, [name, draft?.businessId, draft?.businessName, business?.name, business?.revision, draftId, edit, utils]);
}
