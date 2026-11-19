const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const path = require('node:path');
const { test } = require('node:test');

const migrationSql = readFileSync(
  path.join(
    __dirname,
    'migrations/20261108133000_radius_session_nas_open_index/migration.sql',
  ),
  'utf8',
);

function executableSql(sql) {
  return sql
    .split('\n')
    .filter((line) => !line.trim().startsWith('--'))
    .join('\n');
}

test('NAS open-session index is concurrent, partial, and does not rewrite rows', () => {
  const sql = executableSql(migrationSql);
  assert.match(sql, /^COMMIT;/m);
  assert.match(sql, /^BEGIN;/m);
  assert.match(
    sql,
    /CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_wf_radius_session__nas_open\s+ON wf_radius_session \(nas_ip_address, started_at\)\s+WHERE stopped_at IS NULL;/s,
  );
  assert.equal(sql.includes('DROP '), false);
  assert.equal(sql.includes('UPDATE '), false);
  assert.equal(sql.includes('ALTER TABLE'), false);
  assert.match(migrationSql, /DROP INDEX CONCURRENTLY IF EXISTS idx_wf_radius_session__nas_open/);
});
