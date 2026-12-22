import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { SupabaseClient, User } from '@supabase/supabase-js';

const limit = vi.hoisted(() => ({ check: vi.fn(), close: vi.fn() }));
vi.mock('./financialRecovery', () => ({ closeErasedAccountFinancials: limit.close }));
vi.mock('../redisRateLimiter', () => ({ checkRateLimitOrThrow: limit.check }));

import { confirmAccountErasure, loadAccountErasurePreview, renewalCancelHint } from './service';
import { openingGrantDigests } from './openingGrantIdentity';
import { REAUTH_MAX_AGE_SECONDS, REAUTH_REQUIRED_MESSAGE } from './reauth';

const USER = '00000000-0000-4000-8000-000000000001';
const REQUEST = '00000000-0000-4000-8000-0000000000aa';
const NOW_MS = Date.parse('2026-09-30T12:00:00.000Z');
const NOW_S = NOW_MS / 1000;

function authClient(claims: Record<string, unknown> | null, error: unknown = null) {
  return { auth: { getClaims: vi.fn().mockResolvedValue({ data: claims ? { claims } : null, error }) } };
}

function adminClient(options: {
  confirm?: { data?: unknown; error?: { message: string; code?: string } | null };
  banError?: { status?: number } | null;
  preview?: unknown;
} = {}) {
  const rpc = vi.fn(async (name: string) => {
    if (name === 'account_erasure_preview') return { data: options.preview ?? null, error: null };
    if (name === 'account_erasure_confirm_with_digests') {
      return {
        data: options.confirm?.data ?? {
          requestId: REQUEST, stage: 'closed', confirmedAt: '2026-09-30T12:00:00Z', created: true,
        },
        error: options.confirm?.error ?? null,
      };
    }
    return { data: null, error: null };
  });
  const updateUserById = vi.fn().mockResolvedValue({ error: options.banError ?? null });
  return { rpc, auth: { admin: { updateUserById, getUserById: vi.fn().mockResolvedValue({
    data: { user: { id: USER, email: 'fixture@example.test', identities: [] } }, error: null,
  }) } } };
}

function confirm(admin: ReturnType<typeof adminClient>, auth: unknown, headers = new Headers()) {
  return confirmAccountErasure({
    admin: admin as unknown as SupabaseClient, authClient: auth as SupabaseClient | null, headers, userId: USER, requestId: REQUEST, nowMs: NOW_MS,
  });
}

describe('account erasure confirm', () => {
  beforeEach(() => {
    process.env.OPENING_GRANT_HMAC_KEYS = JSON.stringify({ active: 'test-v1',
      keys: { 'test-v1': Buffer.from('test-only-opening-grant-key-00001').toString('base64') } });
    limit.check.mockReset().mockResolvedValue({ success: true });
    limit.close.mockReset().mockResolvedValue({ success: true, pending: 0, failed: 0 });
  });

  it('closes the account after a recent verified sign-in and bans the Auth user', async () => {
    const admin = adminClient();
    const auth = authClient({ sub: USER, amr: [{ method: 'password', timestamp: NOW_S - 60 }] });

    await expect(confirm(admin, auth)).resolves.toMatchObject({ requestId: REQUEST, created: true, authRevoked: true });
    expect(limit.check).toHaveBeenCalledWith(`account-erasure:${USER}`, 'auth');
    expect(admin.rpc).toHaveBeenCalledWith('account_erasure_confirm_with_digests', {
      p_profile_id: USER, p_request_id: REQUEST,
      p_digests: openingGrantDigests({ id: USER, email: 'fixture@example.test', identities: [] } as unknown as User),
    });
    expect(admin.auth.admin.updateUserById).toHaveBeenCalledWith(USER, { ban_duration: '876000h' });
    expect(limit.close).toHaveBeenCalledWith(admin, USER);
    expect(admin.rpc.mock.invocationCallOrder[0]).toBeLessThan(limit.close.mock.invocationCallOrder[0]!);
  });

  it('keeps erasure committed when its separate financial attempt fails', async () => {
    limit.close.mockRejectedValue(new Error('synthetic unavailable'));
    const admin = adminClient();
    const auth = authClient({ sub: USER, amr: [{ method: 'password', timestamp: NOW_S - 60 }] });
    await expect(confirm(admin, auth)).resolves.toMatchObject({ created: true, authRevoked: true });
    expect(limit.close).toHaveBeenCalledTimes(1);
    expect(admin.rpc.mock.calls.filter(([name]) => name === 'account_erasure_confirm_with_digests')).toHaveLength(1);
  });

  it('accepts an email-code sign-in and passes a Bearer token to claim verification', async () => {
    const admin = adminClient();
    const auth = authClient({ sub: USER, amr: [{ method: 'otp', timestamp: NOW_S - 5 }] });

    await confirm(admin, auth, new Headers({ Authorization: 'Bearer jwt-1' }));
    expect(auth.auth.getClaims).toHaveBeenCalledWith('jwt-1');
  });

  it.each([
    ['stale sign-in', { sub: USER, amr: [{ method: 'password', timestamp: NOW_S - REAUTH_MAX_AGE_SECONDS - 1 }] }],
    ['future timestamp', { sub: USER, amr: [{ method: 'otp', timestamp: NOW_S + 3600 }] }],
    ['no timestamps', { sub: USER, amr: ['password'] }],
    ['no amr', { sub: USER }],
    ['another subject', { sub: '00000000-0000-4000-8000-000000000002', amr: [{ method: 'otp', timestamp: NOW_S }] }],
  ])('rejects %s before touching the database', async (_name, claims) => {
    const admin = adminClient();
    await expect(confirm(admin, authClient(claims))).rejects.toMatchObject({
      code: 'FORBIDDEN', message: REAUTH_REQUIRED_MESSAGE,
    });
    expect(admin.rpc).not.toHaveBeenCalled();
  });

  it('rejects unverifiable claims and a missing auth client', async () => {
    const admin = adminClient();
    await expect(confirm(admin, authClient(null, { message: 'invalid JWT' }))).rejects.toMatchObject({
      message: REAUTH_REQUIRED_MESSAGE,
    });
    await expect(confirm(admin, null)).rejects.toMatchObject({ message: REAUTH_REQUIRED_MESSAGE });
    expect(admin.rpc).not.toHaveBeenCalled();
  });

  it('stops at the rate limit', async () => {
    limit.check.mockRejectedValueOnce(Object.assign(new Error('rate'), { code: 'TOO_MANY_REQUESTS' }));
    const admin = adminClient();
    await expect(confirm(admin, authClient({ sub: USER, amr: [{ method: 'otp', timestamp: NOW_S }] })))
      .rejects.toMatchObject({ code: 'TOO_MANY_REQUESTS' });
    expect(admin.rpc).not.toHaveBeenCalled();
  });

  it('fails closed before confirmation when the verified identity is unavailable', async () => {
    const admin = adminClient();
    admin.auth.admin.getUserById.mockResolvedValueOnce({ data: { user: null }, error: null });
    await expect(confirm(admin, authClient({ sub: USER, amr: [{ method: 'otp', timestamp: NOW_S }] })))
      .rejects.toMatchObject({ code: 'INTERNAL_SERVER_ERROR' });
    expect(admin.rpc).not.toHaveBeenCalled();
    expect(admin.auth.admin.updateUserById).not.toHaveBeenCalled();
  });

  it('refuses while a subscription still renews, as enforced by the database', async () => {
    const admin = adminClient({
      confirm: { data: null, error: { message: 'ACCOUNT_ERASURE_SUBSCRIPTION_RENEWING', code: 'P0001' } },
    });
    await expect(confirm(admin, authClient({ sub: USER, amr: [{ method: 'otp', timestamp: NOW_S }] })))
      .rejects.toMatchObject({ code: 'PRECONDITION_FAILED', message: expect.stringContaining('订阅管理') });
    expect(admin.auth.admin.updateUserById).not.toHaveBeenCalled();
  });

  it('refuses while a refund request is being handled (Owner 2026-11-11), as enforced by the database', async () => {
    const admin = adminClient({
      confirm: { data: null, error: { message: 'ACCOUNT_ERASURE_REFUND_PENDING', code: 'P0001' } },
    });
    await expect(confirm(admin, authClient({ sub: USER, amr: [{ method: 'otp', timestamp: NOW_S }] })))
      .rejects.toMatchObject({ code: 'PRECONDITION_FAILED',
        message: 'ACCOUNT_ERASURE_REFUND_PENDING: 你有一笔退款申请在处理中，处理完成后才能注销。' });
    expect(admin.auth.admin.updateUserById).not.toHaveBeenCalled();
    expect(limit.close).not.toHaveBeenCalled();
  });

  it('names the cancel entry of every renewing channel', async () => {
    const admin = adminClient({
      confirm: { data: null, error: { message: 'ACCOUNT_ERASURE_SUBSCRIPTION_RENEWING', code: 'P0001' } },
      preview: { credits: 0, subscriptionRenewing: true, renewalChannels: ['stripe_portal', 'waffo'],
        subscriptionActiveUntil: null, pendingPayments: 0, runsInFlight: 0, closed: false },
    });
    const error = await confirm(admin, authClient({ sub: USER, amr: [{ method: 'otp', timestamp: NOW_S }] }))
      .then(() => null, (e: Error) => e);
    expect(error).toMatchObject({ code: 'PRECONDITION_FAILED' });
    expect(error?.message).toMatch(/^ACCOUNT_ERASURE_SUBSCRIPTION_RENEWING: /);
    expect(error?.message).toContain('管理订阅 / 取消续费');
    expect(error?.message).toContain('联系客服停止续费');
    expect(renewalCancelHint(['waffo', 'stripe'])).toBe(
      'ACCOUNT_ERASURE_SUBSCRIPTION_RENEWING: 请先停止自动续费，再申请注销。在个人中心的会员订阅页取消 Waffo 自动续费，找不到入口请联系客服停止续费；银行卡自动续费目前请联系客服停止续费');
    expect(renewalCancelHint(['other'])).toContain('联系客服');
  });

  it('hides unknown database errors', async () => {
    const admin = adminClient({ confirm: { data: null, error: { message: 'PRIVATE DETAIL', code: 'XX000' } } });
    const promise = confirm(admin, authClient({ sub: USER, amr: [{ method: 'otp', timestamp: NOW_S }] }));
    await expect(promise).rejects.toMatchObject({ code: 'INTERNAL_SERVER_ERROR' });
    await expect(promise).rejects.not.toThrow(/PRIVATE/);
  });

  it('keeps the closure and records the failure when the Auth ban fails', async () => {
    const admin = adminClient({ banError: { status: 500 } });
    await expect(confirm(admin, authClient({ sub: USER, amr: [{ method: 'otp', timestamp: NOW_S }] })))
      .resolves.toMatchObject({ created: true, authRevoked: false });
    expect(admin.rpc).toHaveBeenCalledWith('account_erasure_note_error', { p_profile_id: USER, p_code: 'AUTH_BAN_FAILED' });
  });
});

describe('account erasure preview', () => {
  it('returns the database facts and rejects a malformed shape', async () => {
    const facts = {
      credits: 40, subscriptionRenewing: true, subscriptionActiveUntil: '2026-10-30T00:00:00Z',
      pendingPayments: 0, runsInFlight: 1, closed: false,
    };
    const admin = { rpc: vi.fn().mockResolvedValue({ data: facts, error: null }) };
    // A database before 0224 sends no renewalChannels, one before 0512 no refundRequestOpen: they parse as none.
    await expect(loadAccountErasurePreview(admin as unknown as SupabaseClient, USER))
      .resolves.toEqual({ ...facts, renewalChannels: [], refundRequestOpen: false });
    admin.rpc.mockResolvedValueOnce({ data: { ...facts, refundRequestOpen: true }, error: null });
    await expect(loadAccountErasurePreview(admin as unknown as SupabaseClient, USER))
      .resolves.toMatchObject({ refundRequestOpen: true });
    admin.rpc.mockResolvedValueOnce({ data: { ...facts, renewalChannels: ['waffo'] }, error: null });
    await expect(loadAccountErasurePreview(admin as unknown as SupabaseClient, USER))
      .resolves.toMatchObject({ renewalChannels: ['waffo'] });
    expect(admin.rpc).toHaveBeenCalledWith('account_erasure_preview', { p_profile_id: USER });

    admin.rpc.mockResolvedValueOnce({ data: { credits: '40' }, error: null });
    await expect(loadAccountErasurePreview(admin as unknown as SupabaseClient, USER)).rejects.toMatchObject({ code: 'INTERNAL_SERVER_ERROR' });
  });
});
