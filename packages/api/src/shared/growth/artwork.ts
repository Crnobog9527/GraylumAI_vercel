/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
import { z } from 'zod';

const id = z.string().uuid();
const revision = z.int().positive();
const usage = z.enum(['cover', 'illustration', 'subject', 'scene', 'product']);
const direction = z.string().max(2000).refine(value => !value.includes('\0'));
export const artworkKey = z.strictObject({
  businessId:id, workItemId:id, targetId:id, accountId:id, bindingId:id, selectedId:id,
  manifestRevision:revision, targetRevision:revision,
});
const document = z.strictObject({
  id, version:revision, accessRevision:z.int().nonnegative(), claimRevision:z.int().nonnegative().nullable(),
});
const image = document.extend({ name:z.string() });
const selected = document.extend({ usage });
export const artworkHistory = artworkKey.extend({ before:revision.optional() });
export const artworkPicker = artworkKey.extend({ afterId:id.optional(), documentId:id.optional() });
export const artworkPreview = artworkKey.extend({ image:document });
export const artworkLookup = z.strictObject({ requestId:id });
const write = artworkKey.extend({ requestId:id, parentId:id.nullable(), confirmed:z.literal(true) });
export const artworkSave = z.discriminatedUnion('action', [
  write.extend({ action:z.literal('restore'), sourceId:id }),
  write.extend({
    action:z.literal('save'), direction, images:z.array(selected).max(24).refine(items => {
      const slots = items.filter(i => i.usage !== 'illustration').map(i => i.usage);
      return new Set(slots).size === slots.length && items.length - slots.length <= 20 &&
        new Set(items.map(i => i.id)).size === items.length;
    }),
  }),
]);

export const artworkReceipt = z.strictObject({ versionId:id, version:revision });
export const artworkChoices = z.strictObject({
  brand:z.string(), account:z.string(), items:z.array(image).max(24), more:z.boolean(),
});
const version = artworkReceipt.extend({
  parentId:id.nullable(), selectedId:id, direction, manuscript:revision,
  images:z.array(image.extend({ usage })).max(24), unavailable:z.int().nonnegative(),
});
export const artworkPage = z.strictObject({ versions:z.array(version).max(10), more:z.boolean() });
export type ArtworkKey = z.infer<typeof artworkKey>;
export type ArtworkSave = z.infer<typeof artworkSave>;
export type ArtworkPage = z.infer<typeof artworkPage>;
export type ArtworkChoices = z.infer<typeof artworkChoices>;
export type ArtworkImage = z.infer<typeof version>['images'][number];
