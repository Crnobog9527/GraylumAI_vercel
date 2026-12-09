-- DB-PERF: retention reads across job keys in ascending time order.
-- Additive, compatible with existing callers, repeatable, no row changes.
-- Bounded lock wait and build time in the migration transaction; retry later on timeout.
-- Recovery: DROP INDEX IF EXISTS public.scheduled_job_runs_started_at_idx;
BEGIN;
SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '10s';
CREATE INDEX IF NOT EXISTS scheduled_job_runs_started_at_idx
  ON public.scheduled_job_runs USING btree (started_at);
COMMIT;
