/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
import { describe, expect, it, vi } from 'vitest';
import { countPublished } from '../../../../shared/growth/publications';
import type { TargetReceipt } from '../../../../shared/growth/workCanvas';
import type { FetchImpl } from '../http';
import { getAccount, type ClientDeps, type PostForMeAccount } from '../client';
import { createPost, findPostByExternalId, listPostResults } from '../posts';
import { deleteScheduledPost } from '../scheduledPosts';
import { handlePostForMeWebhook } from '../../webhook';
import { offlineBatch, type Binding, type Event } from './attempt';

const id = (n: number) => '00000000-0000-4000-8000-' + String(n).padStart(12, '0');
const scope = { actorId: id(1), businessId: id(2), zone: 'America/New_York' };
const start = Date.parse('2026-12-27T23:00:00Z');
const hour = 3600000;
const job = 'sim_job';
const account: PostForMeAccount = { id: 'sim_account', externalId: 'synthetic.owner', status: 'connected', platform: 'x', username: null };
const binding: Binding = { actorId: scope.actorId, businessId: scope.businessId, connectionId: id(3), accountId: id(4),
  providerAccountId: account.id, platform: 'x', role: 'own', feeds: true, posts: true, expiresAt: start + 72 * hour, externalId: account.externalId! };
const receipt: TargetReceipt = { platform: 'x', accountId: id(4), publicationId: id(5), targetId: id(6), versionId: id(7),
  snapshotId: id(8), bindingId: id(9), brandId: id(10), workItemId: id(11), simulated: true, kind: 'submit', state: 'pending',
  confirmedAt: new Date(start).toISOString(), batch: 1, revision: 1, cancelRequestedAt: null, resolvedAt: null,
  scheduledAt: null, zone: null, localTime: null, lockReason: 'pending', form: 'article', assets: [],
  title: 'Synthetic', description: '', body: 'Example', sharedBodyId: null, sharedCopyId: null };
const scheduled = { ...receipt, kind: 'schedule' as const, zone: scope.zone, scheduledAt: '2026-12-28T01:00:00Z', localTime: '2026-12-27T20:00:00' };
const create: Event = { kind: 'create', result: { kind: 'created', providerPostId: job, status: 'processed' } };
const accepted: Event = { kind: 'create', result: { kind: 'created', providerPostId: job, status: 'scheduled' } };
const success = { socialAccountId: account.id, success: true, url: null };
const failure = { ...success, success: false };
const callback: Event = { kind: 'callback', providerPostId: job, row: success };
const failed: Event = { kind: 'poll', providerPostId: job, complete: true, result: { kind: 'ok', value: [failure] } };
const url = 'https://x.example/post/42';
const post = { social_account_id: account.id, platform: 'x', platform_post_id: 'native', social_post_id: job,
  posted_at: '2026-12-28T00:15:00Z', metrics: { public_metrics: { impression_count: 460, like_count: 0 } } };
const refresh = (...posts: unknown[]): Event => ({ kind: 'refresh', connectionId: binding.connectionId, posts });
const attempt = () => offlineBatch(scope).confirm(receipt, binding, account);

// Every adapter call below must use this closed transport. Unexpected requests cannot leave the test.
function fixture(...responses: unknown[]) {
  const fetchImpl = vi.fn<FetchImpl>(async () => {
    const body = responses.shift();
    if (body === undefined) throw new Error('No fixture');
    if (body instanceof Error) throw body;
    return Response.json(body);
  });
  const client: ClientDeps = { apiKey: 'synthetic', limiter: { acquire: async () => ({ ok: true }) }, fetchImpl };
  return { client, fetchImpl };
}

describe('offline connection, submit and reconciliation', () => {
  it('uses adapter responses, queues no resend after a lost create reply, and reconciles an early webhook by the original id', async () => {
    const { client, fetchImpl } = fixture({ ...account, external_id: binding.externalId }, new Error('timeout'), { data: [] },
      { data: [{ external_id: receipt.publicationId, id: job, status: 'processed' }] });
    const connected = await getAccount(client, account.id);
    if (connected.kind !== 'ok') throw new Error('Missing fixture');
    const batch = offlineBatch(scope);
    const copy = structuredClone(receipt);
    const target = batch.confirm(copy, binding, connected.value);
    copy.versionId = id(20);
    const result = await createPost(client, { externalId: receipt.publicationId, socialAccountIds: [account.id], caption: receipt.body, media: [] });
    expect(result.kind).toBe('unknown');
    target.record({ kind: 'create', result }, start);
    expect(batch.confirm(receipt, binding, connected.value)).toBe(target);
    expect(() => batch.confirm(copy, binding, account)).toThrow('OFFLINE_CHANGED');
    const check = async () => target.record({ kind: 'lookup', externalId: receipt.publicationId,
      result: await findPostByExternalId(client, receipt.publicationId) }, start);
    await check();
    const secret = 'offline-webhook-test';
    const request = new Request('https://example.test/webhook', { method: 'POST', headers: { 'post-for-me-webhook-secret': secret },
      body: JSON.stringify({ event_type: 'social.post.result.created', data: { post_id: job, social_account_id: account.id, success: true } }) });
    const rpc = vi.fn((_name: string, data: { p_provider_post_id: string; p_provider_account_id: string; p_success: boolean; p_url: string | null }) => ({
      abortSignal: async () => {
        target.record({ kind: 'callback', providerPostId: data.p_provider_post_id, row: {
          socialAccountId: data.p_provider_account_id, success: data.p_success, url: data.p_url } }, start);
        return { error: null };
      },
    }));
    expect((await handlePostForMeWebhook(request, secret, () => ({ rpc }) as never)).status).toBe(200);
    expect(target.read()).toMatchObject({ state: 'unknown', providerPostId: null, canConfirmRetry: false });
    await check();
    expect(target.read()).toMatchObject({ simulated: true, state: 'published', versionId: receipt.versionId, url: null, platformPostId: null });
    expect(fetchImpl.mock.calls.map(([, init]) => init.method)).toEqual(['GET', 'POST', 'GET', 'GET']);
    expect(fetchImpl.mock.calls[3]![0]).toContain('external_id=' + receipt.publicationId);
  });

  it.each([false, true])('consumes every result regardless of order, with duplicates and unrelated accounts (reverse=%s)', async reverse => {
    const rows = [failure, success, { ...success, url }, { ...success, url }, { ...success, socialAccountId: 'another', url: 'https://else.test/' }];
    const { client } = fixture({ data: (reverse ? rows.reverse() : rows).map(row => ({ post_id: job,
      social_account_id: row.socialAccountId, success: row.success, platform_data: { url: row.url } })) });
    const target = attempt();
    target.record(create, start);
    target.record({ kind: 'poll', providerPostId: job, complete: true, result: await listPostResults(client, job) }, start);
    target.record(failed, start);
    expect(target.read()).toMatchObject({ state: 'published', url, links: [url], canConfirmRetry: false, manual: false });
    expect(countPublished([target.read()])).toEqual({ works: 0, publications: 0 });
  });

  it('keeps an unproven failure pending for checks and escalates after 24 h without enabling a retry', () => {
    const target = attempt();
    target.record(create, start);
    target.record({ ...callback, row: failure }, start);
    target.record({ ...callback, providerPostId: 'other' }, start);
    target.record({ ...failed, complete: false }, start);
    target.record({ ...failed, result: { kind: 'rate_limited', sent: true, retryAfterSeconds: 60 } }, start);
    expect(target.read()).toMatchObject({ state: 'unknown', manual: false, canConfirmRetry: false });
    expect(target.read(start + 24 * hour)).toMatchObject({ manual: true, canConfirmRetry: false });
    target.record(callback, start + 25 * hour);
    expect(target.read()).toMatchObject({ state: 'published', manual: false });
  });

  it('only permits newly confirmed failed targets, with an independent version and account per platform', () => {
    const batch = offlineBatch(scope);
    const first = batch.confirm(receipt, binding, account);
    const next = { ...receipt, publicationId: id(32), snapshotId: id(33), batch: 2, versionId: id(34) };
    first.record(create, start);
    expect(() => batch.confirm(next, binding, account)).toThrow('OFFLINE_LOCKED');
    const youtube = batch.confirm({ ...receipt, platform: 'youtube', accountId: id(70), targetId: id(71), publicationId: id(72),
      versionId: id(73), snapshotId: id(74), form: 'video', assets: [{ id: id(75), accountId: id(70), platform: 'youtube',
        accessRevision: 1, version: 1, order: 1, source: 'library', usage: 'finished_video' }] },
    { ...binding, platform: 'youtube', connectionId: id(76), accountId: id(70), providerAccountId: 'sim_y' },
    { ...account, platform: 'youtube', id: 'sim_y' });
    youtube.record({ kind: 'create', result: { kind: 'created', providerPostId: 'sim_video', status: 'processed' } }, start);
    youtube.record(callback, start);
    expect(youtube.read().state).toBe('unknown');
    youtube.record({ ...callback, providerPostId: 'sim_video', row: { ...success, socialAccountId: 'sim_y' } }, start);
    first.record(failed, start);
    expect(first.read().canConfirmRetry).toBe(true);
    expect(batch.confirm(next, binding, account).read()).toMatchObject({ state: 'pending', versionId: next.versionId });
    expect(youtube.read()).toMatchObject({ state: 'published', canConfirmRetry: false });
  });
});

describe('authority and disconnection', () => {
  it.each([{ actorId: id(51) }, { businessId: id(52) }, { accountId: id(53) }, { role: 'reference' as const },
    { providerAccountId: 'another' }, { externalId: 'another' }, { posts: false }, { feeds: false }, { expiresAt: start },
  ])('rejects an unbound target or missing consent %j', change => {
    expect(() => offlineBatch(scope).confirm(receipt, { ...binding, ...change }, account)).toThrow('OFFLINE_CONNECTION');
  });
  it.each([{ status: 'disconnected' as const }, { externalId: 'owner.replaced' }, { platform: 'tiktok_business' }])(
    'isolates late callbacks, polls and feeds after a binding change %j even after reconnect', change => {
      const target = attempt();
      target.record(create, start);
      target.record({ kind: 'connection', account: { ...account, ...change } }, start);
      target.record({ kind: 'connection', account }, start);
      target.record(callback, start);
      target.record(failed, start);
      target.record(refresh(post), start);
      expect(target.read()).toMatchObject({ isolated: true, state: 'unknown', platformPostId: null, canConfirmRetry: false });
    });
  it('does not admit late evidence after expiration or let a stale clock reopen a binding', () => {
    const target = attempt();
    target.record(create, start);
    target.record(callback, binding.expiresAt);
    expect(target.read()).toMatchObject({ state: 'unknown', isolated: true });
    expect(() => target.record(callback, start)).toThrow('OFFLINE_CLOCK');
  });
  it('requires simulated, locked, available content with the right media', () => {
    for (const change of [{ simulated: false }, { state: 'published' }, { form: 'video' }, { lockReason: 'cancelling' }]) {
      expect(() => offlineBatch(scope).confirm({ ...receipt, ...change } as TargetReceipt, binding, account)).toThrow();
    }
  });
});

describe('scheduled acceptance is not delivery', () => {
  it('sends the fixture in UTC and leaves room for a success that races a cancellation', async () => {
    const target = offlineBatch(scope).confirm(scheduled, binding, account);
    const { client, fetchImpl } = fixture({ id: job, status: 'scheduled' }, { success: true });
    target.record({ kind: 'create', result: await createPost(client, { externalId: scheduled.publicationId,
      socialAccountIds: [account.id], media: [], caption: receipt.body, scheduledAt: '2026-12-27T20:00:00-05:00' }) }, start);
    expect(JSON.parse(String(fetchImpl.mock.calls[0]![1].body)).scheduled_at).toBe('2026-12-28T01:00:00.000Z');
    expect(target.read()).toMatchObject({ scheduled: true, state: 'pending', canConfirmRetry: false });
    target.record({ kind: 'cancel', providerPostId: job, result: { kind: 'unknown', reason: 'TIMEOUT' } }, start);
    expect(target.read()).toMatchObject({ cancelling: true, state: 'unknown', canConfirmRetry: false });
    target.record({ kind: 'cancel', providerPostId: job, result: await deleteScheduledPost(client, job) }, start);
    expect(target.read().state).toBe('cancelled');
    target.record(callback, start + hour);
    expect(target.read()).toMatchObject({ state: 'published', scheduled: false, cancelling: false, canConfirmRetry: false });
  });
  it('rejects impossible wall time, range violations and duplicate account slots', () => {
    const batch = offlineBatch(scope);
    for (const change of [{ localTime: '2026-12-28T01:00' }, { zone: 'UTC' }, { localTime: '2026-12-27T18:01', scheduledAt: '2026-12-27T23:01:00Z' },
      { localTime: '2027-02-27T20:00', scheduledAt: '2027-02-28T01:00:00Z' }]) {
      expect(() => batch.confirm({ ...scheduled, ...change }, binding, account)).toThrow('OFFLINE_TIME');
    }
    batch.confirm(scheduled, binding, account);
    expect(() => batch.confirm({ ...scheduled, workItemId: id(60), publicationId: id(61), snapshotId: id(62) }, binding, account)).toThrow('OFFLINE_CONFLICT');
  });
  it('locks cancellation ten minutes before dispatch and waits for evidence after the due time', () => {
    const target = offlineBatch(scope).confirm(scheduled, binding, account);
    target.record(accepted, start);
    expect(target.read(start + 109 * 60000).canRequestCancel).toBe(true);
    expect(target.read(start + 110 * 60000).canRequestCancel).toBe(false);
    expect(target.read().scheduled).toBe(true);
    expect(target.read(start + 2 * hour)).toMatchObject({ state: 'unknown', scheduled: false, canConfirmRetry: false });
  });
});

describe('native post and metric attribution', () => {
  it('keeps native id, job id, capture time, local publication day, missing and zero values separate', () => {
    const target = attempt();
    target.record(refresh(post), start + 2 * hour);
    target.record(create, start + 2 * hour);
    target.record(refresh(post, { ...post, social_account_id: 'someone', platform_post_id: 'other' }), start + 3 * hour);
    expect(target.read()).toMatchObject({ providerPostId: job, platformPostId: 'native', url: null, state: 'published',
      postedOn: '2026-12-27', capturedAt: start + 3 * hour, postedAtSource: 'provider', metrics: { impressions: 460, likes: 0 } });
    expect(target.read().metrics).not.toHaveProperty('views');
    expect(target.read().missingFields).toContain('shares');
  });
  it('accepts a unique exact link, never a similar caption, wrong task, connection, platform or unsafe link', () => {
    const target = attempt();
    target.record(create, start);
    target.record({ ...callback, row: { ...success, url } }, start);
    const byUrl = { ...post, social_post_id: null, platform_url: url };
    target.record({ kind: 'refresh', connectionId: id(99), posts: [byUrl] }, start);
    target.record(refresh({ ...byUrl, platform: 'youtube' }, { ...byUrl, social_post_id: 'invalid id' },
      { ...byUrl, platform_url: url + '0', caption: receipt.body }), start);
    expect(target.read().platformPostId).toBeNull();
    target.record(refresh(byUrl), start);
    expect(target.read().platformPostId).toBe('native');
    target.record(refresh({ ...byUrl, social_post_id: 'different' }), start);
    expect(target.read()).toMatchObject({ manual: true, platformPostId: null, metrics: null });
    const other = attempt();
    other.record(create, start);
    other.record({ ...callback, row: { ...success, url: 'http://localhost:3000' } }, start);
    expect(other.read().url).toBeNull();
  });
  it('keeps every conflicting original without assigning the first one or enabling retry', () => {
    const target = attempt();
    target.record(create, start);
    target.record(refresh({ ...post, platform_post_id: 'second', platform_url: url + '2' }, { ...post, platform_url: url }), start);
    expect(target.read()).toMatchObject({ state: 'published', platformPostIds: ['native', 'second'], links: [url, url + '2'],
      platformPostId: null, url: null, manual: true, metrics: null, canConfirmRetry: false });
  });
});

describe('ambiguous and incomplete responses', () => {
  it('keeps the original job and holds a conflicting lookup for review', () => {
    const target = attempt();
    target.record(create, start);
    target.record({ kind: 'lookup', externalId: receipt.publicationId, result: { kind: 'ok', value: { id: 'other', status: 'processed' } } }, start);
    target.record(failed, start);
    expect(target.read()).toMatchObject({ manual: true, providerPostId: job, canConfirmRetry: false });
  });
  it('does not infer failure from a full result page or a still-processing job', () => {
    const target = attempt();
    target.record({ kind: 'create', result: { kind: 'created', providerPostId: job, status: 'processing' } }, start);
    target.record(failed, start);
    expect(target.read().state).toBe('unknown');
    target.record({ kind: 'lookup', externalId: receipt.publicationId, result: { kind: 'ok', value: { id: job, status: 'processed' } } }, start);
    target.record({ ...failed, result: { kind: 'ok', value: Array(50).fill(failure) } }, start);
    expect(target.read().state).toBe('unknown');
  });
  it('allows confirmation after an explicit rejection, never on a replay of the same request', () => {
    const target = attempt();
    target.record({ kind: 'create', result: { kind: 'rejected', status: 403 } }, start);
    target.record(create, start);
    expect(target.read()).toMatchObject({ state: 'failed', canConfirmRetry: true, providerPostId: null });
  });
});

it('does not reuse a provider job or a native post for a different work on the same account', () => {
  const batch = offlineBatch(scope);
  const first = batch.confirm(receipt, binding, account);
  first.record(create, start);
  first.record(refresh(post), start);
  const another = (n: number) => batch.confirm({ ...receipt, workItemId: id(n), snapshotId: id(n+1), publicationId: id(n+2),
    targetId: id(n+3) }, binding, account);
  const second = another(80);
  second.record(create, start);
  second.record(callback, start);
  expect(second.read()).toMatchObject({ manual: true, providerPostId: null, state: 'unknown', canConfirmRetry: false });
  const third = another(90);
  third.record({ kind: 'create', result: { kind: 'created', providerPostId: 'sim_other', status: 'processed' } }, start);
  third.record(refresh({ ...post, social_post_id: 'sim_other' }), start);
  expect(third.read()).toMatchObject({ manual: true, platformPostId: null, metrics: null, canConfirmRetry: false });
  expect(first.read()).toMatchObject({ manual: true, platformPostId: null, metrics: null });
});

const cancelOk: Event = { kind: 'cancel', providerPostId: job, result: { kind: 'ok', value: true } };
const timeout: Event = { ...cancelOk, result: { kind: 'unknown', reason: 'TIMEOUT' } };
const cancelled404: Event = { ...cancelOk, result: { kind: 'rejected', status: 404 } };
const started400: Event = { ...cancelOk, result: { kind: 'rejected', status: 400 } };
const processed: Event = { kind: 'lookup', externalId: receipt.publicationId, result: { kind: 'ok', value: { id: job, status: 'processed' } } };
const later = (at: number) => ({ ...receipt, publicationId: id(32), snapshotId: id(33), batch: 2, confirmedAt: new Date(at).toISOString() });
const due = Date.parse(scheduled.scheduledAt);
const minute = 60_000;
function schedule() {
  const batch = offlineBatch(scope);
  const target = batch.confirm(scheduled, binding, account);
  target.record(accepted, start);
  return { batch, target };
}

describe('cancel receipts and later confirmations', () => {
  it.each([cancelOk, cancelled404])('honours confirmation inside the lock window %j', event => {
    const { batch, target } = schedule();
    target.record(timeout, due - 11 * minute);
    target.record(event, due - 9 * minute);
    expect(target.read()).toMatchObject({ state: 'cancelled', scheduled: false, canConfirmRetry: true });
    expect(batch.confirm(later(due), binding, account).read().state).toBe('pending');
  });
  it('distinguishes wrong job, dispatch started and not found after deadline', () => {
    const { target } = schedule();
    target.record({ ...cancelOk, providerPostId: 'other' }, start);
    expect(target.read().scheduled).toBe(true);
    target.record(started400, due - 9 * minute);
    expect(target.read()).toMatchObject({ state: 'unknown', scheduled: false, canConfirmRetry: false });
    const late = schedule().target;
    late.record(cancelled404, due);
    expect(late.read()).toMatchObject({ state: 'unknown', canConfirmRetry: false });
  });
  it('permits a fresh confirmation after timed-out cancellation followed by proven failure', () => {
    const { batch, target } = schedule();
    target.record(timeout, start);
    target.record(processed, due);
    target.record(failed, due);
    expect(target.read()).toMatchObject({ state: 'failed', cancelling: false, canConfirmRetry: true });
    const next = batch.confirm(later(due), binding, account);
    target.record(callback, due + hour);
    expect(next.read()).toMatchObject({ manual: true, canConfirmRetry: false });
  });
  it('does not unlock on contradictory cancellation and processing evidence in either order', () => {
    for (const events of [[cancelOk, processed], [processed, cancelOk]]) {
      const { batch, target } = schedule();
      for (const event of events) target.record(event, start);
      expect(target.read()).toMatchObject({ manual: true, canConfirmRetry: false });
      expect(() => batch.confirm(later(due), binding, account)).toThrow('OFFLINE_LOCKED');
    }
  });
  it.each(['expired', 'disconnected'])('checks the new grant after a failure (prior grant %s)', mode => {
    const batch = offlineBatch(scope);
    const first = batch.confirm(receipt, binding, account);
    first.record({ kind: 'create', result: { kind: 'rejected', status: 403 } }, start);
    if (mode === 'disconnected') first.record({ kind: 'connection', account: { ...account, status: 'disconnected' } }, start);
    const at = mode === 'expired' ? binding.expiresAt : start;
    expect(first.read(at).isolated).toBe(true);
    const valid = { ...binding, expiresAt: at + hour, connectionId: mode === 'expired' ? binding.connectionId : id(47) };
    expect(() => batch.confirm(later(at), binding, account)).toThrow('OFFLINE_CONNECTION');
    expect(batch.confirm(later(at), valid, account).read().state).toBe('pending');
  });
  it('counts 24 hours from the first uncertain cancellation', () => {
    const far = { ...scheduled, scheduledAt: '2027-01-07T01:00:00Z', localTime: '2027-01-06T20:00' };
    const target = offlineBatch(scope).confirm(far, { ...binding, expiresAt: start + 300 * hour }, account);
    target.record(accepted, start);
    target.record(timeout, start + 120 * hour);
    target.record(timeout, start + 143 * hour);
    expect(target.read().manual).toBe(false);
    expect(target.read(start + 144 * hour).manual).toBe(true);
  });
  it('checks grant, original request and batch, and does not advance time on a rejected confirmation', () => {
    const batch = offlineBatch(scope);
    const first = batch.confirm(receipt, binding, account);
    expect(() => batch.confirm(receipt, { ...binding, connectionId: id(77) }, account)).toThrow('OFFLINE_CHANGED');
    expect(() => batch.confirm(later(start + 100 * hour), binding, account)).toThrow();
    expect(() => batch.confirm(later(start + 10 * hour), binding, account)).toThrow('OFFLINE_LOCKED');
    first.record({ kind: 'create', result: { kind: 'rejected', status: 403 } }, start);
    expect(() => batch.confirm({ ...later(start), batch: 1 }, binding, account)).toThrow('OFFLINE_LOCKED');
    first.record({ ...processed, externalId: id(72) }, start);
    expect(first.read().canConfirmRetry).toBe(true);
    first.record(processed, start);
    expect(first.read()).toMatchObject({ manual: true, canConfirmRetry: false });
  });
});

describe('job id takes precedence over links', () => {
  it('keeps a native post matched across username changes', () => {
    const target = attempt();
    target.record(create, start);
    target.record({ ...callback, row: { ...success, url } }, start);
    target.record(refresh({ ...post, platform_url: url }), start);
    const renamed = 'https://x.example/new/42';
    target.record(refresh({ ...post, platform_url: renamed }), start + hour);
    expect(target.read()).toMatchObject({ url: renamed, manual: false, platformPostId: 'native', metrics: { impressions: 460 } });
  });

  it.each([true, false])('holds competing links and prefers a task in either arrival order (first=%s)', first => {
    const batch = offlineBatch(scope);
    const a = batch.confirm(receipt, binding, account);
    const b = batch.confirm({ ...receipt, workItemId: id(80), snapshotId: id(81), publicationId: id(82), targetId: id(83) }, binding, account);
    a.record(create, start);
    b.record({ kind: 'create', result: { kind: 'created', providerPostId: 'job_b', status: 'processed' } }, start);
    const byLink = refresh({ ...post, platform_url: url, social_post_id: null });
    for (const target of first ? [a, b] : [b, a]) {
      target.record({ ...callback, providerPostId: target === a ? job : 'job_b', row: { ...success, url } }, start);
    }
    for (const target of [a, b]) expect(target.read().manual).toBe(true);
    for (const target of first ? [a, b] : [b, a]) target.record(byLink, start);
    for (const target of [a, b]) expect(target.read()).toMatchObject({ manual: true, platformPostId: null, metrics: null });
    b.record(refresh({ ...post, platform_url: url, social_post_id: 'job_b' }), start + hour);
    expect(a.read()).toMatchObject({ manual: true, platformPostId: null });
    expect(b.read()).toMatchObject({ manual: false, platformPostId: 'native', metrics: { impressions: 460 } });
  });
});

it('rejects an already dated confirmation from before the previous outcome', () => {
  const batch = offlineBatch(scope);
  const target = batch.confirm(receipt, binding, account);
  target.record(create, start);
  target.record(failed, start + hour);
  expect(() => batch.confirm(later(start), binding, account)).toThrow('OFFLINE_CLOCK');
  expect(batch.confirm(later(start + hour), binding, account).read().state).toBe('pending');
});

describe('contradictions after a cancellation', () => {
  it.each(['scheduled', 'draft', null] as const)('blocks a new confirmation when lookup finds the original job as %s', status => {
    for (const outcome of [cancelOk, cancelled404]) {
      const { batch, target } = schedule();
      target.record(outcome, start);
      target.record({ ...processed, result: { kind: 'ok', value: { id: job, status } } }, start + minute);
      expect(target.read()).toMatchObject({ state: 'unknown', manual: true, scheduled: false, canConfirmRetry: false });
      expect(() => batch.confirm(later(due), binding, account)).toThrow('OFFLINE_LOCKED');
    }
  });

  it('alerts an already confirmed batch if the cancelled job is found again', () => {
    const { batch, target } = schedule();
    target.record(cancelOk, start);
    target.record({ ...processed, result: { kind: 'ok', value: null } }, start);
    const next = batch.confirm(later(start + minute), binding, account);
    expect(next.read().manual).toBe(false);
    target.record({ ...processed, result: { kind: 'ok', value: { id: job, status: 'scheduled' } } }, start + 2 * minute);
    expect(next.read()).toMatchObject({ manual: true, canConfirmRetry: false });
  });
});

describe('multiple links and updated original posts', () => {
  it.each([false, true])('keeps unmatched success links under review until all point to one post (feed first=%s)', feedFirst => {
    const target = attempt();
    const other = url + '3';
    target.record(create, start);
    const page: Event = { ...failed, result: { kind: 'ok', value: [{ ...success, url }, { ...success, url: other }] } };
    const feed = refresh({ ...post, platform_url: url });
    for (const event of feedFirst ? [feed, page] : [page, feed]) target.record(event, start);
    expect(target.read()).toMatchObject({ state: 'published', links: [url, other], manual: true, metrics: null, platformPostId: null });
    target.record(refresh({ ...post, platform_url: other }), start + hour);
    expect(target.read()).toMatchObject({ manual: false, platformPostId: 'native', url: other, metrics: { impressions: 460 } });
  });

  it('uses the latest observation of a uniquely link-matched original across a rename', () => {
    const target = attempt();
    target.record(create, start);
    target.record({ ...callback, row: { ...success, url } }, start);
    const linked = { ...post, social_post_id: null, platform_url: url };
    target.record(refresh(linked), start);
    const renamed = 'https://x.example/new/42';
    target.record(refresh({ ...linked, platform_url: renamed, metrics: { public_metrics: { impression_count: 999 } } }), start + hour);
    expect(target.read()).toMatchObject({ manual: false, platformPostId: 'native', url: renamed, capturedAt: start + hour,
      metrics: { impressions: 999 } });
  });
});
