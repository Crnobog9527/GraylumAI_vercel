/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
import { createHash } from 'node:crypto';

/** Which file a job's image is, without its signature or query (those never reach the page or a log): a short fingerprint of
 * the address's host and path. Since 2026-11-29 a free work can be unlocked on Shotviva, after which jobs/{id} returns the
 * watermark-free original; a new file gives the card a new image address, so the browser does not keep showing the old one. */
export function imageVersion(imageUrl: string): string {
  let file: string;
  try { const url = new URL(imageUrl); file = url.host + url.pathname; } catch { file = ''; }
  return createHash('sha256').update(file).digest('hex').slice(0, 12);
}
