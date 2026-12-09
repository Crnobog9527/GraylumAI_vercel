-- DB-PERF: use the existing captured_on index for each bounded retention batch.
-- Compatible with existing callers. The UTC cutoff is fixed when the batch starts.
-- CREATE OR REPLACE is repeatable and preserves the signature, grants and data.
-- Restore the previous whole definition from migration 0272 to reverse this plan change.
CREATE OR REPLACE FUNCTION public.publish_monitor_snapshot_prune(p_limit integer)
 RETURNS integer
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
 n integer;
 cutoff_day date := (clock_timestamp() AT TIME ZONE 'UTC')::date - 100;
BEGIN
 IF p_limit IS NULL OR p_limit NOT BETWEEN 1 AND 50000 THEN
  RAISE EXCEPTION 'PUBLISH_MONITOR_INPUT_INVALID' USING ERRCODE='22023'; END IF;
 DELETE FROM social_metric_snapshots WHERE id IN (SELECT id FROM social_metric_snapshots
  WHERE captured_on < cutoff_day ORDER BY captured_on LIMIT p_limit);
 GET DIAGNOSTICS n=ROW_COUNT;
 RETURN n;
END $function$;
