/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
/**
 * One publication = one work sent once to one platform. A deliberate repost is a new publication; a retry of the same attempt is
 * not. The state comes from the publish job's own receipts and only ever moves forward.
 */
export const PUBLICATION_STATES = ['pending', 'unknown', 'published', 'failed', 'cancelled'] as const;
export type PublicationState = (typeof PUBLICATION_STATES)[number];

export type PublishJobView = {
  state: 'claimed' | 'dispatching' | 'scheduled' | 'unknown' | 'completed' | 'failed' | 'released';
  results: Readonly<Record<string, { status: 'published' | 'failed'; url?: string }>>;
};

export function jobTargetState(job: PublishJobView, connectionId: string): PublicationState {
  const receipt = job.results[connectionId];
  if (receipt) return receipt.status;
  if (job.state === 'released') return 'cancelled';
  if (job.state === 'failed') return 'failed';
  // A completed job without this target's receipt proves nothing about the target.
  return job.state === 'unknown' || job.state === 'completed' ? 'unknown' : 'pending';
}

const RANK: Record<PublicationState, number> = { pending: 0, unknown: 1, cancelled: 2, failed: 2, published: 3 };
/** Late, repeated or out-of-order receipts: a success is never taken back, and a final state never reopens. */
export const mergePublicationState = (current: PublicationState, incoming: PublicationState): PublicationState =>
  RANK[incoming] > RANK[current] ? incoming : current;

/** One work on three platforms is one work and three publications; waiting, failed, cancelled and pretend ones are neither. */
export function countPublished(rows: readonly { workItemId: string; state: PublicationState; simulated: boolean }[]):
{ works: number; publications: number } {
  const published = rows.filter(row => row.state === 'published' && !row.simulated);
  return { works: new Set(published.map(row => row.workItemId)).size, publications: published.length };
}
