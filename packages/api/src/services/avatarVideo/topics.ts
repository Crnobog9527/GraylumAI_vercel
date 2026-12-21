/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
import { z } from 'zod';

const version = z.object({
  id: z.string().uuid(), kind: z.literal('script'), status: z.literal('final'), version: z.number().int().positive(),
  body: z.string().trim().min(1), title: z.string().nullable(), contentAvailable: z.literal(true),
  sourceAvailable: z.literal(true), createdAt: z.string(),
});
const item = z.object({
  workItemId: z.string().uuid(), title: z.string(), contentType: z.literal('video'), sourceAvailable: z.literal(true),
  deleted: z.literal(false), archived: z.literal(false), content: z.array(z.unknown()),
});
const library = z.object({
  businesses: z.array(z.object({
    name: z.string(), accounts: z.array(z.object({
      platform: z.string(), displayName: z.string(), sourceVersionId: z.string().uuid().nullable(),
      items: z.array(z.unknown()),
    })),
  })),
});

// The same actor-scoped opc_library snapshot as the editor. Read-only fallback text after erasure is not a generation source.
export function finalTopics(data: unknown) {
  const topics = [];
  for (const business of library.parse(data).businesses) {
    for (const account of business.accounts) {
      if (!account.sourceVersionId) continue;
      for (const raw of account.items) {
        const parsed = item.safeParse(raw);
        if (!parsed.success) continue;
        const topic = parsed.data;
        const script = topic.content.flatMap(value => {
          const result = version.safeParse(value);
          return result.success ? [result.data] : [];
        }).sort((a, b) => b.version - a.version)[0];
        if (!script) continue;
        topics.push({
          workItemId: topic.workItemId, versionId: script.id, version: script.version, createdAt: script.createdAt,
          business: business.name, platform: account.platform, account: account.displayName, topic: topic.title,
          title: script.title?.trim() || topic.title, script: script.body,
        });
      }
    }
  }
  return topics.sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt));
}

export const selection = z.object({
  workItemId: z.string().uuid(), versionId: z.string().uuid(), quality: z.enum(['standard', 'turbo']),
  ratio: z.enum(['9:16', '16:9', '1:1']), kind: z.enum(['photo', 'digital_twin']),
}).strict();

export function resolveTopic(library: unknown, input: z.infer<typeof selection>) {
  return finalTopics(library).find(t => t.workItemId === input.workItemId && t.versionId === input.versionId);
}
