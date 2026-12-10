import type { DiagnosticContext, DiagnosticTestResult } from './diagnostics';
import { runDailyBillingReconciliation } from './billingReconciliation';

export async function testBillingReconcile(ctx: DiagnosticContext): Promise<DiagnosticTestResult> {
  const started = Date.now();
  const base = { testId: 'billing_reconcile', testName: '余额对账测试', category: 'billing' as const };
  try {
    // Reconciliation reads ledgers across all users and the research summary RPC,
    // which 0071 grants to service_role only. Every caller is admin-gated
    // (adminProcedure or the cron secret); runDailyBillingReconciliation only reads.
    const result = await runDailyBillingReconciliation(ctx.supabaseAdmin);
    const valid = result.success && result.status === 'SUCCESS' && result.mismatches.length === 0;
    return {
      ...base, status: valid ? 'passed' : 'failed', latencyMs: Date.now() - started,
      message: valid ? '只读对账通过（仅覆盖所列期间和现有对账规则）。'
        : result.status === 'BLOCKED' ? '只读对账未通过：对账基线缺失或无效。'
          : `只读对账失败：发现 ${result.mismatches.length} 条异常。`,
      details: { mode: 'read_only', ...result },
    };
  } catch {
    return {
      ...base, status: 'failed', latencyMs: Date.now() - started,
      message: '只读对账失败：无法完整读取对账所需数据。',
      details: { mode: 'read_only' },
    };
  }
}
