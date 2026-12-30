/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
import { z } from 'zod';

export const IMAGE_LIMIT = 32_000_000;
export const PART_BYTES = 8_000_000;
export const imageRequest = z.strictObject({
  requestId: z.uuid(), businessId: z.uuid(), filename: z.string().min(1).max(255),
  contentType: z.enum(['image/jpeg','image/png','image/webp']),
  bytes: z.int().min(1).max(IMAGE_LIMIT), digest: z.string().regex(/^[a-f0-9]{64}$/),
});
export type ImageRequest = z.infer<typeof imageRequest>;
