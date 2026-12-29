/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
import { z } from 'zod';
import { canvasCommand } from './growth/workCanvas';

const id = z.string().uuid();
const count = z.int().nonnegative();
const version = z.int().positive();
const targets = z.record(id, z.string().min(1).max(32));
const item = z.strictObject({
  id, reference:z.boolean(), archived:z.boolean(), filename: z.string().nullable(), kind: z.enum(['image','video','document']),
  version, revision: count, accessRevision: count, businessId: id.nullable(),
  mode: z.enum(['private','targets','shared']), targets, drafts: count.nullable(), voices: count.nullable(),
});
export const grantList = z.union([
  z.strictObject({ afterId: id.optional() }),
  z.strictObject({ businessId:id, workItemId:id, targetId:id, afterId:id.optional() }),
]);
export const grantPage = z.strictObject({
  items: z.array(item).max(50), more: z.boolean(),
  brands: z.array(z.strictObject({ id, name:z.string(), accounts:z.array(z.strictObject({ id, name:z.string(), platform:z.string() })) })),
});
export const grantLookup = z.strictObject({ requestId:id });
const claim = z.strictObject({ id, revision:count, version });
export const scopeEdit = claim.extend({
  businessId:id, mode:z.enum(['targets','shared','private','detach','archive']), targets, requestId:id,
}).refine(p => (p.mode === 'targets') === (Object.keys(p.targets).length > 0));
export const mediaEdit = z.strictObject({
  command:canvasCommand, claims:z.array(claim).min(1).max(20), confirmed:z.literal(true),
}).refine(({command}) => command.op === 'save' && ['edit','fork'].includes(command.action) && !!command.assets?.length);
export type GrantPage = z.output<typeof grantPage>;
export type GrantItem = GrantPage['items'][number];
export type ScopeEdit = z.output<typeof scopeEdit>;
export type MediaEdit = z.output<typeof mediaEdit>;
