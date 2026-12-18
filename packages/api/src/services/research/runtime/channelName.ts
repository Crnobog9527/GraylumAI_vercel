/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
export function channelName(value: unknown) {
  if (typeof value !== 'string') return undefined;
  return Array.from(value.replace(/[\p{Cc}\p{Cf}]/gu, ' ').replace(/\s+/g, ' ').trim()).slice(0, 40).join('').trim() || undefined;
}

/** Details must belong to the channel whose ID the host requested. */
export function verifiedAuthor(account: string, fields?: Record<string, unknown>) {
  const name = fields?.authorId === account ? channelName(fields.author) : undefined;
  return name === account ? undefined : name;
}
