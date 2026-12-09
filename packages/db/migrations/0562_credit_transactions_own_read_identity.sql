-- Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved.
-- DB-PERF: resolve the authenticated identity once per statement for the owner SELECT policy.
-- Compatible with all callers. Repeatable ALTER POLICY; no row, role, grant or write policy changes.
-- Recovery: ALTER POLICY credit_transactions_select_own ON public.credit_transactions USING (auth.uid() = user_id);
BEGIN;
SET LOCAL lock_timeout = '2s';
ALTER POLICY credit_transactions_select_own ON public.credit_transactions
  USING ((SELECT auth.uid()) = user_id);
COMMIT;
