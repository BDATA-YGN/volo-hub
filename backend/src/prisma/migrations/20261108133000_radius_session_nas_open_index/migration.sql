-- Accounting-On/Off updates open wf_radius_session rows by nas_ip_address.
-- The unique key (acct_session_id, nas_ip_address) cannot serve that predicate.
-- Prisma cannot model a partial index, so a later migrate diff may want to
-- drop idx_wf_radius_session__nas_open. Keep it.
--
-- Build outside Prisma's transaction so writes are not blocked while the
-- index is created. Apply on the direct database port (25060), not PgBouncer.
--
-- Rollback, also on port 25060:
--   DROP INDEX CONCURRENTLY IF EXISTS idx_wf_radius_session__nas_open;
-- If CREATE INDEX CONCURRENTLY fails, drop the invalid index before retrying.
COMMIT;

CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_wf_radius_session__nas_open
  ON wf_radius_session (nas_ip_address, started_at)
  WHERE stopped_at IS NULL;

BEGIN;
