/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
import { z } from 'zod';

// Separate from the monthly summary. One immutable pair can be referenced by a publication.
const id = z.string().uuid();
const key = { businessId: id, workItemId: id };
const fields = { title: z.string().trim().max(160), description: z.string().trim().max(5000) };
export const workCopyInput = z.object({ ...key, version: z.number().int().positive().optional() }).strict();
export const saveCopyInput = z.object({
  ...key, requestId: id, expectedVersion: z.number().int().nonnegative(), ...fields,
}).strict().refine(value => value.title || value.description);
export const workCopyResult = z.object({
  copy: z.object({ id, version: z.number().int().positive(), ...fields }).strict().nullable(),
}).strict();
