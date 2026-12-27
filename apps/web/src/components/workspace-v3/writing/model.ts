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

// Project names onto a view only. The original slot still controls report matching
// and the cached growth summary remains untouched.
export function withWorkNames(facts: GrowthSummary, library: Library | string | undefined): GrowthSummary {
  if (typeof library === 'string') {
    return { ...facts, slots: facts.slots.map(slot => slot.workItemId
      ? { ...slot, planTitle: slot.title, title: library, nameUnavailable: true } : slot) };
  }
  const brand = library?.businesses.find(b => b.businessId === facts.businessId);
  if (!brand) return facts;
  const names = new Map<string, string>();
  for (const account of brand.accounts) {
    for (const item of account.items) {
      if (!item.archived && !item.deleted && item.title?.trim()) names.set(item.workItemId, item.title);
    }
  }
  return { ...facts, slots: facts.slots.map(slot => {
    const title = slot.workItemId && names.get(slot.workItemId);
    return title && title !== slot.title ? { ...slot, planTitle: slot.title, title } : slot;
  }) };
}

export function planTitle(slot: Slot & { planTitle?: string | null }) {
  return (slot.planTitle === undefined ? slot.title : slot.planTitle)?.trim();
}

export function suggestions(facts: GrowthSummary, slot: Slot, scope: PlatformScope) {
  return facts.tries.filter(t => t.state === 'accepted' && slot.platforms.includes(t.platform) && (scope === 'all' || t.platform === scope)
    && (t.targetSlotId ? t.targetSlotId === slot.id && (!t.targetWorkItemId || t.targetWorkItemId === slot.workItemId)
      : !!slot.workItemId && t.targetWorkItemId === slot.workItemId));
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

export function startIssue(error: unknown) {
  switch (error instanceof Error ? error.message : '') {
    case 'GROWTH_MEMBERSHIP_REQUIRED': return '当前账号需要有效会员才能新建作品。';
    case 'GROWTH_PLATFORM_MISMATCH': return '没有找到唯一匹配的平台账号。请检查是否尚未添加账号，或同一平台有多个账号。';
    case 'GROWTH_POSITIONING_REQUIRED': return '当前计划的定位已变更或不可用。请到「目标 → 想清楚做什么号 → 第一个月」核对最新定稿，重新确认目标。';
    case 'GROWTH_VERSION_CONFLICT': return '计划已变化。请刷新后重新选择，已建成的作品可以直接打开。';
    case 'GROWTH_NOT_FOUND': return '找不到这项计划或作品暂不可用。请回到目标页查看当前安排。';
    default: return '还没确认创建结果。可以重试，或刷新查看计划是否已变化。';
  }
}
