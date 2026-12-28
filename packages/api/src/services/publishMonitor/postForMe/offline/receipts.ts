/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
import { PLATFORM_METRIC, type GrowthPlatform } from '../../../../shared/growth/platforms';
import { localDate } from '../../../../shared/growth/calendar';
import { mergePublicationState, type PublicationState } from '../../../../shared/growth/publications';
import { publicHttpsUrl } from '../http';
import type { PostResult } from '../posts';
import type { NormalizedPost } from '../normalize';

export type Observation = { post: NormalizedPost; capturedAt: number };
export type Evidence = {
  providerPostId: string;
  results: PostResult[];
  // Only a completed, fully read poll can prove failure. A webhook is a hint.
  finalPoll?: boolean;
};

/** Replay the entire history, including callbacks that arrived before the create response.
 * A job id is never a native post id. Keep conflicting evidence for review instead of picking a first link.
 */
export function reconcile(providerPostId: string, account: string, evidence: Evidence[],
  observations: Observation[], initial: PublicationState, zone: string, platform: GrowthPlatform, taken: (post: string) => boolean) {
  const links = new Set<string>();
  let state = initial;
  for (const page of evidence) {
    if (page.providerPostId !== providerPostId) continue;
    for (const row of page.results) {
      if (row.socialAccountId !== account) continue;
      if (row.success) {
        state = mergePublicationState(state, 'published');
        const url = publicHttpsUrl(row.url);
        if (url) links.add(url);
      } else if (page.finalPoll) {
        state = mergePublicationState(state, 'failed');
      }
    }
  }

  // The caller has checked owner, connection, platform and authorization for each observation.
  const receiptLinks = new Set(links);
  const matches = new Map<string, Observation>();
  let conflict = false;
  for (const observation of observations) {
    const { post, capturedAt } = observation;
    if (post.providerPublishId !== providerPostId) {
      if (!post.url || !receiptLinks.has(post.url)) continue;
      if (post.providerPublishId) {
        conflict = true;
        continue;
      }
    }
    if (taken(post.platformPostId)) {
      conflict = true;
      continue;
    }
    const previous = matches.get(post.platformPostId);
    if (!previous || capturedAt > previous.capturedAt) matches.set(post.platformPostId, observation);
    if (post.url) links.add(post.url);
    state = mergePublicationState(state, 'published');
  }
  const ambiguous = conflict || links.size > 1 || matches.size > 1;
  const observation = ambiguous ? undefined : matches.values().next().value;
  const post = observation?.post;
  const missing = new Set(post?.missingFields);
  if (post) {
    for (const key of [PLATFORM_METRIC[platform], 'likes', 'comments', 'shares', 'saves']) {
      if (post.metrics[key] === undefined) missing.add(key);
    }
  }
  return {
    state, ambiguous, links: [...links].sort(), platformPostIds: [...matches.keys()].sort(),
    url: ambiguous ? null : links.values().next().value ?? null,
    platformPostId: post?.platformPostId ?? null,
    capturedAt: observation?.capturedAt ?? null, postedAt: post?.postedAt ?? null,
    postedAtSource: post?.postedAtSource ?? null,
    postedOn: post?.postedAt ? localDate(post.postedAt, zone) : null,
    metrics: post ? { ...post.metrics } : null, missingFields: post ? [...missing].sort() : null,
    breakdowns: post ? structuredClone(post.breakdowns) : null,
  };
}
