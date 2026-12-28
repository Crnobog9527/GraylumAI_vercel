/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
import { z } from 'zod';
import { GROWTH_PLATFORMS } from '../../shared/growth/platforms';

const uuid = z.string().uuid();
export const legacyWorkScope = z.strictObject({
  kind: z.literal('work_item'), projectId: uuid, workItemId: uuid,
});

// projectId always identifies the owner of the work, even for another account's draft.
// Only a controlled handoff may create the two scoped variants.
export const workSessionScope = z.union([
  legacyWorkScope,
  legacyWorkScope.extend({ audience: z.literal('shared') }),
  legacyWorkScope.extend({
    audience: z.literal('target'), accountProjectId: uuid, platform: z.enum(GROWTH_PLATFORMS),
  }),
]);
