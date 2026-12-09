-- DB-PERF: both application_logs time indexes have the same nonunique btree definition.
-- Existing and new callers use the remaining idx_application_logs_created index.
-- Repeatable; no table data changes. Bound lock acquisition when run in the migration transaction.
-- Restore with CREATE INDEX IF NOT EXISTS idx_application_logs_created_at
--   ON public.application_logs USING btree (created_at DESC);
BEGIN;
SET LOCAL lock_timeout = '2s';
DROP INDEX IF EXISTS public.idx_application_logs_created_at;
COMMIT;
