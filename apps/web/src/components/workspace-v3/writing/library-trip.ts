/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
import { z } from 'zod';
import { workCanvas, type CanvasData } from '@repo/api/src/shared/growth';
import type { Asset, TextFields } from './platform-data';

export type Draft = { basis: string; name: string; changes: Partial<TextFields>; assets?: Asset[] };
const asset = workCanvas.shape.details.element.shape.media.element.shape.asset.extend({
  label: z.string().optional(),
  grant: z.strictObject({ id:z.string().uuid(), version:z.int(), revision:z.int(), name:z.string(), destination:z.string() }).optional(),
});
const trip = z.strictObject({
  id:z.string(), active:z.int().min(1).max(7), all:z.boolean(), collapsed:z.array(z.int()).max(7),
  field:z.enum(['标题','简介','正文','脚本']).optional(),
  drafts:z.record(z.string(), z.strictObject({
    basis:z.string(), name:z.string(), assets:z.array(asset).max(20).optional(),
    changes:z.strictObject({ title:z.string().max(160), description:z.string().max(5000), body:z.string().max(20000) }).partial(),
  })),
});
type Trip = z.infer<typeof trip>;
export const tripKey = (actor: string | undefined, data: CanvasData) => actor &&
  JSON.stringify(['library-trip', actor, data.businessId, data.workItemId, new URLSearchParams(location.search).get('platform')]);

// Only hand off local edits. The returning page reads locks, permissions and versions afresh.
export function rememberTrip(key: string | undefined, value: Trip) {
  try {
    if (!key) return false;
    sessionStorage.setItem(key, JSON.stringify(trip.parse(value)));
    return true;
  } catch { return false; }
}

export function readTrip(key: string | undefined, data: CanvasData) {
  if (!key) return;
  try {
    const raw = sessionStorage.getItem(key);
    if (!raw) return;
    const saved = trip.parse(JSON.parse(raw));
    const targets = data.view.targets;
    for (const [id, draft] of Object.entries(saved.drafts)) {
      const target = targets.find(t => t.targetId === id);
      if ((!target && id !== 'shared') || draft.assets?.some(a =>
        a.platform !== target?.platform || a.accountId !== target.accountId)) {
        delete draft.assets;
        if (!Object.keys(draft.changes).length) delete saved.drafts[id];
        else draft.basis = 'recover-only';
      }
    }
    if (saved.id !== 'shared' && !targets.some(t => t.targetId === saved.id)) saved.id = 'shared';
    return saved;
  } catch { return; }
}

export function consumeTrip(key?: string) {
  try { if (key) sessionStorage.removeItem(key); }
  catch { /* Storage can be disabled. In that case the normal leave guard stays in place. */ }
}
