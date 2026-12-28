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

// Scoped to a single provider account. Compare all claims again on read so arrival order
// never gives a link-only match priority over the original post's task id.
export function accountClaims() {
  const direct = new Map<string, Set<string>>();
  const links = new Map<string, Set<string>>();
  const aliases = new Map<string, Set<string>>();
  function add(map: Map<string, Set<string>>, key: string, value: string) {
    const values = map.get(key) ?? new Set<string>();
    values.add(value);
    map.set(key, values);
  }
  function observe(post: NormalizedPost) {
    if (post.providerPublishId) add(direct, post.platformPostId, post.providerPublishId);
    if (post.url) add(aliases, post.platformPostId, post.url);
  }
  function claim(job: string, url: string) {
    add(links, url, job);
  }
  function match(job: string, native: string) {
    const ids = direct.get(native);
    if (ids) return ids.size === 1 && ids.has(job) ? 'direct' : 'conflict';
    for (const url of aliases.get(native) ?? []) {
      const owners = links.get(url);
      if (owners && (owners.size !== 1 || !owners.has(job))) return 'conflict';
    }
    return 'link';
  }
  return { jobs: new Set<string>(), observe, claim, match, shared: (url: string) => (links.get(url)?.size ?? 0) > 1 };
}

export function successLinks(account: string, page: Evidence) {
  const links = new Set<string>();
  for (const row of page.results) {
    if (row.socialAccountId !== account || !row.success) continue;
    const url = publicHttpsUrl(row.url);
    if (url) links.add(url);
  }
  return links;
}

/** Replay the entire history, including callbacks that arrived before the create response.
 * A job id is never a native post id. Keep conflicting evidence for review instead of picking a first link.
 */
export function reconcile(providerPostId: string, account: string, evidence: Evidence[],
  observations: Observation[], initial: PublicationState, zone: string, platform: GrowthPlatform, claims: ReturnType<typeof accountClaims>) {
  const links = new Set<string>();
  let state = initial;
  for (const page of evidence) {
    if (page.providerPostId !== providerPostId) continue;
    for (const url of successLinks(account, page)) links.add(url);
    for (const row of page.results) {
      if (row.socialAccountId !== account) continue;
      if (row.success) {
        state = mergePublicationState(state, 'published');
      } else if (page.finalPoll) {
        state = mergePublicationState(state, 'failed');
      }
    }
  }

  // The caller has checked owner, connection, platform and authorization for each observation.
  const receiptLinks = new Set(links);
  // A link must first match exactly. Subsequent captures may use a new username
  // while retaining the same native id. Do not match other posts by the new URL.
  const linked = new Set<string>();
  for (const { post } of observations) {
    if (post.url && receiptLinks.has(post.url)) linked.add(post.platformPostId);
  }
  const unmatched = new Set(receiptLinks);
  const matches = new Map<string, Observation>();
  let conflict = false;
  let direct = false;
  for (const observation of observations) {
    const { post, capturedAt } = observation;
    if (post.providerPublishId !== providerPostId) {
      if (!linked.has(post.platformPostId)) continue;
      if (post.providerPublishId) {
        conflict = true;
        continue;
      }
    }
    const match = claims.match(providerPostId, post.platformPostId);
    if (match === 'conflict') {
      conflict = true;
      continue;
    }
    direct ||= match === 'direct';
    const previous = matches.get(post.platformPostId);
    if (!previous || capturedAt > previous.capturedAt) matches.set(post.platformPostId, observation);
    if (post.url) {
      links.add(post.url);
      unmatched.delete(post.url);
    }
    state = mergePublicationState(state, 'published');
  }
  // A single native id cannot explain multiple success links until each has been observed on that post.
  const ambiguous = conflict || matches.size > 1 || (receiptLinks.size > 1 && unmatched.size > 0) ||
    (!direct && [...receiptLinks].some(claims.shared));
  const observation = ambiguous ? undefined : matches.values().next().value;
  const post = observation?.post;
  const uniqueUrl = links.size === 1 ? links.values().next().value : null;
  const missing = new Set(post?.missingFields);
  if (post) {
    for (const key of [PLATFORM_METRIC[platform], 'likes', 'comments', 'shares', 'saves']) {
      if (post.metrics[key] === undefined) missing.add(key);
    }
  }
  return {
    state, ambiguous, links: [...links].sort(), platformPostIds: [...matches.keys()].sort(),
    url: ambiguous ? null : post?.url ?? uniqueUrl ?? null,
    platformPostId: post?.platformPostId ?? null,
    capturedAt: observation?.capturedAt ?? null, postedAt: post?.postedAt ?? null,
    postedAtSource: post?.postedAtSource ?? null,
    postedOn: post?.postedAt ? localDate(post.postedAt, zone) : null,
    metrics: post ? { ...post.metrics } : null, missingFields: post ? [...missing].sort() : null,
    breakdowns: post ? structuredClone(post.breakdowns) : null,
  };
}
