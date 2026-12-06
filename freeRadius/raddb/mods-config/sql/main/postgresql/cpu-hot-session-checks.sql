-- Read-only checks for volo_wifi_db while CPU is high.
-- Run as a role that can read pg_stat_activity, pg_stat_user_tables,
-- and pg_stat_statements. These statements do not lock rows and do not
-- change the schema.
--
-- Do not add an index or change fillfactor from this file. An index on
-- open sessions is justified only when check 4 shows the live-session
-- counts still sequentially scan. A fillfactor change is a table rewrite
-- and waits on a low HOT ratio in check 2.

-- 1. Lock waits vs CPU on the long wf_radius_session updates.
--    wait_event_type = 'Lock' (or wait_event transactionid / tuple) means
--    the multi-minute UPDATE is queued, not scanning.
--    A long query with wait_event_type NULL and a Seq Scan in its plan
--    means the join plan is wrong.
SELECT
  pid,
  usename,
  application_name,
  state,
  wait_event_type,
  wait_event,
  xact_start,
  query_start,
  now() - query_start AS query_age,
  LEFT(query, 300) AS query
FROM pg_stat_activity
WHERE datname = current_database()
  AND state <> 'idle'
  AND query ILIKE '%wf_radius_session%'
ORDER BY query_start;

-- 2. Dead tuples and HOT updates. A low n_tup_hot_upd / n_tup_upd ratio
--    plus a large n_dead_tup means autovacuum and index cleanup are the
--    CPU that query timings do not show.
SELECT
  relname,
  n_live_tup,
  n_dead_tup,
  n_tup_upd,
  n_tup_hot_upd,
  CASE
    WHEN n_tup_upd = 0 THEN NULL
    ELSE round(100.0 * n_tup_hot_upd / n_tup_upd, 1)
  END AS hot_upd_pct,
  last_autovacuum,
  last_autoanalyze,
  vacuum_count,
  autovacuum_count
FROM pg_stat_user_tables
WHERE relname IN ('wf_radius_session', 'wf_credential', 'wf_captive_portal_session')
ORDER BY relname;

-- 3. Statement time window. total_exec_time is milliseconds since
--    stats_reset. Divide by that window before comparing to the CPU graph.
SELECT stats_reset FROM pg_stat_statements_info;

SELECT
  round((total_exec_time + total_plan_time)::numeric, 1) AS total_ms,
  calls,
  round(mean_exec_time::numeric, 3) AS mean_exec_ms,
  round(mean_plan_time::numeric, 3) AS mean_plan_ms,
  LEFT(query, 180) AS query
FROM pg_stat_statements
WHERE query ILIKE '%wf_radius_session%'
   OR query ILIKE '%wf_captive_portal_session%'
   OR query ILIKE '%wf_credential%'
ORDER BY total_exec_time + total_plan_time DESC
LIMIT 30;

-- 4. Is autovacuum working this table right now?
SELECT
  pid,
  wait_event_type,
  wait_event,
  query
FROM pg_stat_activity
WHERE backend_type = 'autovacuum worker';
