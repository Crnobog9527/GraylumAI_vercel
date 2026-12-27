/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
import type { GrowthSummary } from '@repo/api/src/shared/growth';
import type { PlatformScope } from '../workspace-types';
import type { Slot } from '../delivery/plan';

export type Copy = { title: string; description: string; version: number };
export type Body = { id: string; version: number; status: string; body: string; title: string };
export type Work = {
  workItemId: string;
  title: string;
  contentType: string;
  sourceAvailable: boolean;
  deleted?: boolean;
  archived?: boolean;
  publication?: { status: string };
  content: (Body & { kind: string; contentAvailable: boolean })[];
};
type Library = { businesses: { businessId: string; accounts: { items: Work[] }[] }[] };

export function findWork(library: Library | undefined, businessId: string, workItemId: string) {
  return library?.businesses.find(b => b.businessId === businessId)?.accounts
    .flatMap(a => a.items).find(i => i.workItemId === workItemId && !i.deleted && !i.archived);
}

export function suggestions(facts: GrowthSummary, slot: Slot, scope: PlatformScope) {
  return facts.tries.filter(t => t.state === 'accepted' && (scope === 'all' || t.platform === scope)
    && (t.targetSlotId === slot.id || (slot.workItemId !== null && t.targetWorkItemId === slot.workItemId)));
}

// The paid model stays off. These are editable writing prompts using only the actual topic.
export function titleIdeas(topic: string) {
  const characters = Array.from(topic.trim());
  let base = '';
  for (const ch of characters) {
    if (base.length + ch.length > 135) break;
    base += ch;
  }
  if (base.length < topic.trim().length) base += '…';
  return [
    base, `第一次尝试「${base}」，从哪一步开始？`, `${base}，最容易忽略什么？`,
    `换个角度看「${base}」`, `关于「${base}」，先想清楚这件事`,
    `把「${base}」讲给刚入门的朋友听`, `${base}，可以更简单吗？`,
    `做「${base}」之前，我会先问这个问题`, `用一个例子说清「${base}」`, `${base}，怎样知道自己做对了？`,
  ];
}

export function copyPatch(saved: Copy, title: string, description: string) {
  const t = title.trim();
  const d = description.trim();
  if ((!t && !d) || t.length > 160 || d.length > 5000) return null;
  if (t === saved.title && d === saved.description) return null;
  return { ...(t !== saved.title && { title: t }), ...(d !== saved.description && { description: d }) };
}
