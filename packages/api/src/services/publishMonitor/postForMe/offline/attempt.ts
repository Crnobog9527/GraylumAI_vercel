/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
import { isDeepStrictEqual } from 'node:util';
import { z } from 'zod';
import { localDate } from '../../../../shared/growth/calendar';
import { fullReceipt, type TargetReceipt } from '../../../../shared/growth/workCanvas';
import type { GrowthPlatform } from '../../../../shared/growth/platforms';
import type { PublicationState } from '../../../../shared/growth/publications';
import type { PostForMeAccount, Outcome } from '../client';
import type { CreateOutcome, FoundPost, PostResult } from '../posts';
import { normalizePost } from '../normalize';
import { accountClaims, reconcile, successLinks, type Evidence, type Observation } from './receipts';

// One already-confirmed synthetic target. These are fixture inputs, never credentials or a live job.
export type Binding = {
  actorId: string;
  businessId: string;
  accountId: string;
  connectionId: string;
  platform: GrowthPlatform;
  providerAccountId: string;
  externalId: string;
  role: 'own' | 'reference';
  feeds: boolean;
  posts: boolean;
  expiresAt: number;
};

export type Event =
  | { kind: 'create'; result: CreateOutcome }
  | { kind: 'lookup'; externalId: string; result: Outcome<FoundPost | null> }
  | { kind: 'callback'; providerPostId: string; row: PostResult }
  | { kind: 'poll'; providerPostId: string; result: Outcome<PostResult[]>; complete: boolean }
  | { kind: 'cancel'; providerPostId: string; result: Outcome<true> }
  | { kind: 'refresh'; connectionId: string; posts: unknown[] }
  | { kind: 'connection'; account: PostForMeAccount };

const instant = z.iso.datetime({ offset: true });
const minute = 60_000;
const providerId = /^[A-Za-z0-9_-]{1,128}$/;

function connected(binding: Binding, account: PostForMeAccount) {
  return binding.role === 'own' && binding.feeds && binding.posts &&
    providerId.test(binding.providerAccountId) && account.id === binding.providerAccountId &&
    account.status === 'connected' && account.platform === binding.platform &&
    !!binding.externalId && account.externalId === binding.externalId;
}

function scheduleTime(snapshot: TargetReceipt, confirmedAt: number, zone: string) {
  const { scheduledAt, localTime, kind } = snapshot;
  if (kind === 'submit') {
    if (scheduledAt || localTime || snapshot.zone) throw new Error('OFFLINE_TIME');
    return null;
  }
  if (!instant.safeParse(scheduledAt).success || !scheduledAt || snapshot.zone !== zone) throw new Error('OFFLINE_TIME');
  const at = Date.parse(scheduledAt);
  const clock = new Intl.DateTimeFormat('en-GB', { timeZone: zone, hour: '2-digit', minute: '2-digit' });
  const local = localDate(scheduledAt, zone) + 'T' + clock.format(at);
  if (at % minute || at - confirmedAt < 15 * minute || at - confirmedAt > 30 * 86400000 ||
    (localTime !== local && localTime !== local + ':00')) throw new Error('OFFLINE_TIME');
  return at;
}

/** In-memory replay only. No transport, database, timer, queue or billing dependencies.
 * The caller supplies the server-side scope of the simulated receipt and a synthetic authorization.
 */
type Scope = { actorId: string; businessId: string; zone: string };
type Claims = ReturnType<typeof accountClaims>;
function offlineAttempt(scope: Scope, receipt: TargetReceipt, grant: Binding, account: PostForMeAccount,
  claims: Claims, prior: Array<() => boolean>) {
  const snapshot = fullReceipt.parse(receipt);
  const binding = { ...grant };
  const { actorId, businessId, zone } = scope;
  localDate(snapshot.confirmedAt, zone);
  const start = Date.parse(instant.parse(snapshot.confirmedAt));
  if (!connected(binding, account) || actorId !== binding.actorId || businessId !== binding.businessId ||
    snapshot.accountId !== binding.accountId || snapshot.platform !== binding.platform || !(start < binding.expiresAt)) {
    throw new Error('OFFLINE_CONNECTION');
  }
  if ('contentUnavailable' in snapshot || snapshot.state !== 'pending' || snapshot.cancelRequestedAt || snapshot.resolvedAt ||
    snapshot.lockReason !== 'pending') throw new Error('OFFLINE_UNAVAILABLE');
  const { assets, form, platform, accountId } = snapshot;
  if ((form === 'article' ? platform !== 'x' || assets.length > 0 : assets.length === 0) ||
    (form === 'video' && assets.length !== 1) || assets.some(asset => asset.platform !== platform ||
      asset.accountId !== accountId || asset.usage !== (form === 'video' ? 'finished_video' : 'slide'))) {
    throw new Error('OFFLINE_MEDIA');
  }
  const due = scheduleTime(snapshot, start, zone);
  const evidence: Evidence[] = [];
  const observations: Observation[] = [];
  let id: string | null = null;
  let creation: CreateOutcome['kind'] | null = null;
  let phase: 'unknown' | 'scheduled' | 'processing' | 'processed' = 'unknown';
  let cancelled = false;
  let cancelPendingSince: number | null = null;
  let revoked = false;
  let indexed = 0;
  let conflict = false;
  let last = start;

  function bind(post: FoundPost) {
    if (!providerId.test(post.id) || (id ? id !== post.id : claims.jobs.has(post.id))) {
      conflict = true;
      return;
    }
    // Even a draft or a job with no status contradicts a confirmed cancellation.
    if (creation === 'rejected' || cancelled) conflict = true;
    claims.jobs.add(post.id);
    id = post.id;
    if (post.status === 'processed') phase = 'processed';
    if (post.status === 'processing' && phase !== 'processed') phase = 'processing';
    if (post.status === 'scheduled' && due && phase === 'unknown') phase = 'scheduled';
  }

  function advance(at: number) {
    if (!Number.isFinite(at) || at < last) throw new Error('OFFLINE_CLOCK');
    last = at;
  }

  function record(event: Event, at: number) {
    advance(at);
    if (revoked || at >= binding.expiresAt) return;
    switch (event.kind) {
      case 'connection':
        revoked = !connected(binding, event.account);
        break;
      case 'create':
        if (creation) return;
        creation = event.result.kind;
        if (event.result.kind === 'created') bind({ id: event.result.providerPostId, status: event.result.status });
        break;
      case 'lookup':
        if (creation && event.externalId === snapshot.publicationId && event.result.kind === 'ok' && event.result.value) {
          bind(event.result.value);
        }
        break;
      case 'callback':
        if (event.row.socialAccountId === binding.providerAccountId) {
          evidence.push({ providerPostId: event.providerPostId, results: [{ ...event.row }] });
        }
        break;
      case 'poll':
        if (id && event.providerPostId === id && event.result.kind === 'ok') {
          evidence.push({ providerPostId: id, results: structuredClone(event.result.value),
            finalPoll: phase === 'processed' && event.complete && event.result.value.length < 50 });
        }
        break;
      case 'cancel':
        // The lock applies to a new request, never to a reply already in flight.
        if (!id || event.providerPostId !== id || !due) return;
        if (event.result.kind === 'ok' || (event.result.kind === 'rejected' && event.result.status === 404 && at < due)) {
          cancelled = true;
          cancelPendingSince = null;
        } else if (event.result.kind === 'rejected' && event.result.status === 400) {
          if (phase !== 'processed') phase = 'processing';
          cancelPendingSince = null;
        } else if (!cancelled && phase === 'scheduled') {
          cancelPendingSince ??= at;
        }
        break;
      case 'refresh':
        if (event.connectionId !== binding.connectionId) return;
        for (const raw of event.posts) {
          if (!raw || typeof raw !== 'object' || !('social_account_id' in raw) ||
            raw.social_account_id !== binding.providerAccountId || !('platform' in raw) || raw.platform !== platform) continue;
          const post = normalizePost(raw, platform);
          if (post && !/[\s\u0000-\u001f\u007f]/.test(post.platformPostId) &&
            (!('social_post_id' in raw) || raw.social_post_id == null || post.providerPublishId)) {
            claims.observe(post);
            observations.push({ post, capturedAt: at });
          }
        }
    }
    // Include early callbacks once lookup has bound the job.
    if (id) {
      while (indexed < evidence.length) {
        const page = evidence[indexed++]!;
        if (page.providerPostId !== id) continue;
        for (const url of successLinks(binding.providerAccountId, page)) claims.claim(id, url);
      }
    }
  }

  function status() {
    const sending = phase === 'processing' || phase === 'processed';
    const waiting = phase === 'scheduled' && due !== null && last < due && cancelPendingSince === null;
    const rejected = creation === 'rejected' && !id;
    const disputed = conflict || (cancelled && sending);
    const initial: PublicationState = disputed ? 'unknown' : rejected ? 'failed' : cancelled ? 'cancelled' :
      waiting || !creation ? 'pending' : 'unknown';
    const result = reconcile(id ?? '', binding.providerAccountId, id ? evidence : [], id ? observations : [],
      initial, zone, platform, claims);
    const uncertainSince = cancelPendingSince ?? (due && id ? due : start);
    const manual = disputed || result.ambiguous ||
      (result.state === 'unknown' && last >= uncertainSince + 86400000);
    const settled = !manual && (result.state === 'failed' || result.state === 'cancelled');
    return { result, manual, settled, waiting };
  }

  function read(at = last) {
    advance(at);
    const isolated = revoked || at >= binding.expiresAt;
    const { result, manual: needsReview, settled, waiting } = status();
    // If an earlier batch later succeeds, this batch may be a duplicate.
    const manual = needsReview || prior.some(isSettled => !isSettled());
    const scheduled = waiting && result.state === 'pending';
    return {
      simulated: true as const, workItemId: snapshot.workItemId, targetId: snapshot.targetId,
      versionId: snapshot.versionId, publicationId: snapshot.publicationId, platform,
      providerPostId: id, scheduledAt: snapshot.scheduledAt, zone, isolated, manual,
      scheduled, canRequestCancel: scheduled && !manual && !isolated && due !== null && last < due - 10 * minute,
      cancelling: cancelPendingSince !== null && result.state === 'unknown',
      canConfirmRetry: !manual && settled,
      ...result,
    };
  }
  // Checking a later confirmation must not move this attempt's clock if the new one is refused.
  function settled(at = last) {
    if (at < last) throw new Error('OFFLINE_CLOCK');
    return status().settled;
  }

  return { record, read, settled, revoked: () => revoked };
}

/** Replaying an identical confirmation returns its original handle, even if the create reply was lost.
 * No dispatch operation exists. A new batch after confirmed failure or cancellation needs its own confirmed snapshot.
 */
export function offlineBatch(scope: Scope) {
  const owner = { ...scope };
  const accounts = new Map<string, Claims>();
  const entries: { receipt: TargetReceipt; binding: Binding; attempt: ReturnType<typeof offlineAttempt> }[] = [];
  function confirm(receipt: TargetReceipt, grant: Binding, account: PostForMeAccount) {
    const old = entries.find(entry => entry.receipt.publicationId === receipt.publicationId);
    if (old) {
      if (!connected(grant, account)) throw new Error('OFFLINE_CONNECTION');
      if (!isDeepStrictEqual(old.receipt, receipt) || !isDeepStrictEqual(old.binding, grant)) {
        throw new Error('OFFLINE_CHANGED');
      }
      return old.attempt;
    }
    const claims = accounts.get(grant.providerAccountId) ?? accountClaims();
    const earlier: Array<() => boolean> = [];
    const attempt = offlineAttempt(owner, receipt, grant, account, claims, earlier);
    const time = Date.parse(receipt.confirmedAt);
    for (const entry of entries) {
      const prior = entry.receipt;
      if (entry.binding.connectionId === grant.connectionId && grant.externalId === entry.binding.externalId &&
        entry.attempt.revoked()) throw new Error('OFFLINE_CONNECTION');
      if (prior.snapshotId === receipt.snapshotId || (entry.binding.providerAccountId === grant.providerAccountId &&
        (entry.binding.platform !== grant.platform || entry.binding.accountId !== grant.accountId))) throw new Error('OFFLINE_CONFLICT');
      if (prior.workItemId === receipt.workItemId && prior.platform === receipt.platform) {
        if (prior.batch >= receipt.batch || !entry.attempt.settled(time)) throw new Error('OFFLINE_LOCKED');
        earlier.push(entry.attempt.settled);
      }
      if (receipt.scheduledAt && prior.scheduledAt && entry.binding.providerAccountId === grant.providerAccountId &&
        Date.parse(receipt.scheduledAt) === Date.parse(prior.scheduledAt) &&
        !entry.attempt.settled(time)) throw new Error('OFFLINE_CONFLICT');
    }
    accounts.set(grant.providerAccountId, claims);
    entries.push({ receipt: structuredClone(receipt), binding: { ...grant }, attempt });
    return attempt;
  }
  return { confirm };
}
