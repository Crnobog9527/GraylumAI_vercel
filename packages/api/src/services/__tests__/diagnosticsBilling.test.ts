import { beforeEach, describe, expect, it, vi } from 'vitest';
import { testBillingReconcile } from '../diagnosticsBilling';
import type { DiagnosticContext } from '../diagnostics';
const state = vi.hoisted(() => ({ reconcile: vi.fn() }));
vi.mock('../billingReconciliation', () => ({ runDailyBillingReconciliation: state.reconcile }));

function context(error: unknown = null) {
  const limit = vi.fn().mockResolvedValue({ data: [], error });
  const select = vi.fn(() => ({ limit }));
  const from = vi.fn(() => ({ select }));
  const rpc = vi.fn(() => { throw new Error('Mutating RPC forbidden'); });
  return { ctx: { supabase: { from, rpc }, supabaseAdmin: { from, rpc }, userId: 'real-admin-id' } as any,
    from, select, limit, rpc };
}

describe('read-only billing diagnostics', () => {
  beforeEach(() => vi.clearAllMocks());
  it.each([
    ['SUCCESS', true, [], 'passed'],
    ['FAILED', false, ['ledger mismatch'], 'failed'],
    ['BLOCKED', false, ['baseline missing'], 'failed'],
    ['SUCCESS', true, ['contradictory mismatch'], 'failed'],
  ])('reflects reconciliation %s honestly', async (status, success, mismatches, expected) => {
    const fixture = context();
    state.reconcile.mockResolvedValue({ status, success, mismatches });
    const result = await testBillingReconcile(fixture.ctx);
    expect(result.status).toBe(expected);
    expect(result.details).toMatchObject({ mode: 'read_only', mismatches });
    expect(state.reconcile).toHaveBeenCalledWith(fixture.ctx.supabaseAdmin);
    expect(fixture.rpc).not.toHaveBeenCalled();
  });
  it('reads reconciliation through the service-role client, never the user-scoped one', async () => {
    const userScoped = { from: vi.fn(), rpc: vi.fn() };
    const admin = { from: vi.fn(), rpc: vi.fn() };
    state.reconcile.mockResolvedValue({ status: 'SUCCESS', success: true, mismatches: [] });
    await testBillingReconcile({ supabase: userScoped, supabaseAdmin: admin } as unknown as DiagnosticContext);
    expect(state.reconcile).toHaveBeenCalledTimes(1);
    expect(state.reconcile.mock.calls[0][0]).toBe(admin);
    expect(state.reconcile.mock.calls[0][0]).not.toBe(userScoped);
  });
  it('reports unavailable reconciliation as failure', async () => {
    state.reconcile.mockRejectedValue(new Error('private detail'));
    const result = await testBillingReconcile(context().ctx);
    expect(result.status).toBe('failed');
    expect(result.message).toContain('无法完整读取');
  });
});
