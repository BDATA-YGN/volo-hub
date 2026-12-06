const assert = require('node:assert/strict');
const { readFileSync, readdirSync } = require('node:fs');
const path = require('node:path');
const { test } = require('node:test');

const repoRoot = path.join(__dirname, '../../..');
const queriesPath = path.join(
  repoRoot,
  'freeRadius/raddb/mods-config/sql/main/postgresql/queries.conf',
);
const checksPath = path.join(
  repoRoot,
  'freeRadius/raddb/mods-config/sql/main/postgresql/cpu-hot-session-checks.sql',
);
const accessTokensPath = path.join(
  repoRoot,
  'backend/src/features/wifi/commerce/access-tokens/controller.ts',
);
const liveSessionsPath = path.join(
  repoRoot,
  'backend/src/features/wifi/network/radius/live-sessions/controller.ts',
);
const migrationsDir = path.join(repoRoot, 'backend/src/prisma/migrations');

const queries = readFileSync(queriesPath, 'utf8');
const accessTokens = readFileSync(accessTokensPath, 'utf8');
const liveSessions = readFileSync(liveSessionsPath, 'utf8');
const checks = readFileSync(checksPath, 'utf8');

function section(source, name) {
  const match = source.match(new RegExp(`\\n\\t*${name} \\{([\\s\\S]*?)\\n\\t*\\}`));
  assert.ok(match, `missing section ${name}`);
  return match[1];
}

test('production CPU checks are read-only and cover locks, HOT, time window, and autovacuum', () => {
  assert.match(checks, /pg_stat_activity/);
  assert.match(checks, /wait_event_type/);
  assert.match(checks, /n_tup_hot_upd/);
  assert.match(checks, /n_dead_tup/);
  assert.match(checks, /pg_stat_statements_info/);
  assert.match(checks, /stats_reset/);
  assert.match(checks, /autovacuum worker/);
  const executable = checks
    .split('\n')
    .filter((line) => !line.trim().startsWith('--'))
    .join('\n');
  assert.equal(executable.includes('CREATE INDEX'), false);
  assert.equal(executable.includes('UPDATE '), false);
  assert.equal(executable.includes('INSERT '), false);
  assert.equal(executable.includes('ALTER TABLE'), false);
});

test('interim and alive are one upsert and keep the accounting guards', () => {
  const interim = section(queries, 'interim-update');
  const alive = section(queries, 'alive');
  const apply = section(queries, 'interim-apply');

  assert.match(interim, /rebound-orphan\.query/);
  assert.match(interim, /interim-apply\.query/);
  assert.equal(interim.includes('INSERT INTO'), false);
  assert.match(alive, /rebound-orphan\.query/);
  assert.match(alive, /interim-apply\.query/);
  assert.equal(alive.includes('INSERT INTO'), false);

  assert.match(apply, /INSERT INTO wf_radius_session/);
  assert.match(apply, /ON CONFLICT \(acct_session_id, nas_ip_address\)/);
  assert.match(apply, /WHERE wf_radius_session\.stopped_at IS NULL/);
  assert.match(apply, /existing\.acct_session_id = '%\{Acct-Session-Id\}'/);
  assert.match(apply, /existing\.nas_ip_address = '%\{%\{NAS-IPv6-Address\}:-%\{NAS-IP-Address\}\}'/);
  assert.match(apply, /existing\.stopped_at IS NULL/);
  assert.match(apply, /existing\.credential_id IS NULL/);
  assert.match(apply, /token = '%\{SQL-User-Name\}' OR username = '%\{SQL-User-Name\}'/);
  assert.match(apply, /deleted_at IS NULL/);
  assert.match(apply, /e\.stopped_at IS NOT NULL/);
  assert.match(apply, /existing\.id IS NOT NULL/);
  assert.match(apply, /leftover_host_sec/);
  assert.match(apply, /86400/);
  assert.match(apply, /ghost_nas_min_sec/);
  assert.match(apply, /ghost_session_wall_sec/);
  assert.match(apply, /Acct-Input-Gigawords/);
  assert.match(apply, /Acct-Input-Octets/);
  assert.match(apply, /Acct-Output-Gigawords/);
  assert.match(apply, /Acct-Output-Octets/);
  assert.match(apply, /WHEN wf_radius_session\.credential_id IS NULL THEN EXCLUDED\.user_name/);
  assert.match(
    apply,
    /EXCLUDED\.credential_id = wf_radius_session\.credential_id/,
  );
  assert.match(apply, /COALESCE\(EXCLUDED\.last_interim_at, wf_radius_session\.last_interim_at\)/);
  assert.match(apply, /credential_id = COALESCE\(wf_radius_session\.credential_id, EXCLUDED\.credential_id\)/);
});

test('start refresh does not reference rs inside the credential lookup', () => {
  const start = section(queries, 'start');
  const refreshAt = start.indexOf('UPDATE wf_radius_session AS rs');
  assert.ok(refreshAt > 0);
  const refresh = start.slice(refreshAt, start.indexOf('INSERT INTO wf_radius_session', refreshAt));
  const lookupAt = refresh.indexOf('FROM wf_credential');
  const lookup = refresh.slice(lookupAt, refresh.indexOf(') AS c ON true', lookupAt));
  assert.equal(lookup.includes('rs.credential_id'), false);
  assert.match(refresh, /credential_id = COALESCE\(rs\.credential_id, c\.credential_id\)/);
  assert.match(start, /rs\.stopped_at IS NULL/);
  assert.match(start, /e\.stopped_at IS NOT NULL/);
  assert.match(start, /WHERE wf_radius_session\.stopped_at IS NULL/);
  const insertAt = start.indexOf('INSERT INTO wf_radius_session');
  assert.ok(insertAt > 0);
  const startInsert = start.slice(insertAt, start.indexOf('ON CONFLICT', insertAt));
  assert.equal(startInsert.includes('inputBytes'), false);
  assert.equal(startInsert.includes('outputBytes'), false);
  assert.equal(startInsert.includes('totalBytes'), false);
});

test('rebound, superseded-start, accounting-on, and stop filters stay', () => {
  const rebound = section(queries, 'rebound-orphan');
  assert.match(rebound, /user_name IS NOT NULL/);
  assert.match(rebound, /user_name <> '%\{SQL-User-Name\}'/);
  assert.match(rebound, /acct_session_id = '%\{Acct-Session-Id\}'/);

  const on = section(queries, 'accounting-on');
  assert.match(on, /stopped_at IS NULL/);
  assert.match(on, /nas_ip_address = '%\{%\{NAS-IPv6-Address\}:-%\{NAS-IP-Address\}\}'/);
  assert.match(on, /started_at <= \$\{/);

  assert.match(queries, /terminate_cause = 'Superseded-Start'/);
  assert.match(queries, /acct_session_id <> '%\{Acct-Session-Id\}'/);
  assert.ok(
    queries.includes(
      'UPPER(REPLACE(REPLACE(' + String.fromCharCode(92) + '"callingStationId',
    ),
  );

  const stop = section(queries, 'stop');
  assert.match(stop, /stopped_at = COALESCE\(last_interim_at, \$\{/);
  assert.match(stop, /AND stopped_at IS NULL/);
  assert.match(stop, /e\.stopped_at IS NOT NULL/);
  assert.match(stop, /leftover_host_sec/);
});

test('voucher list filters stay and the portal count is page-scoped', () => {
  assert.match(accessTokens, /deletedAt: null/);
  assert.match(accessTokens, /type: 'VOUCHER_TOKEN'/);
  assert.match(
    accessTokens,
    /allowedStationIds && !allowedStationIds\.includes\(stationId\)\s*\?\s*\{ in: \[\] \}/,
  );
  assert.equal(accessTokens.includes('captivePortalSessions: true'), false);
  assert.match(accessTokens, /where: \{ credentialId: \{ in: credentialIds \} \}/);
  const countFn = accessTokens.slice(
    accessTokens.indexOf('async function loadCaptiveSessionCounts'),
    accessTokens.indexOf('function isRetryableSaleConflict'),
  );
  assert.equal(countFn.includes('orgId'), false);
  assert.equal(countFn.includes('deletedAt'), false);
  assert.match(accessTokens, /crypto\.randomBytes\(4\)/);
  assert.match(accessTokens, /return `SO-\$\{date\}-\$\{rand\}`;/);
  assert.match(accessTokens, /order_no\|orderNo\|\\btoken\\b/);
  assert.match(accessTokens, /attempt < 2 && isRetryableSaleConflict\(err\)/);
});

test('live-session summary copies the five count predicates and adds no index', () => {
  assert.match(liveSessions, /where\.status = \{ in: \['START', 'INTERIM'\] \}/);
  assert.match(liveSessions, /where\.stoppedAt = null/);
  assert.match(liveSessions, /where\.status = 'STOP'/);
  assert.match(liveSessions, /stoppedAt = \{ gte: since \}/);
  assert.match(liveSessions, /COUNT\(\*\) FILTER/);
  assert.match(liveSessions, /status IN \('START'::"RadiusAcctStatus", 'INTERIM'::"RadiusAcctStatus"\)/);
  assert.match(liveSessions, /stopped_at IS NULL/);
  assert.match(liveSessions, /status = 'INTERIM'::"RadiusAcctStatus"/);
  assert.match(liveSessions, /status = 'STOP'::"RadiusAcctStatus"/);
  assert.match(liveSessions, /stopped_at >= \$\{todayStart\}/);
  assert.match(liveSessions, /LEAST\(\$\{todayStart\}::timestamptz, \$\{recentSince\}::timestamptz\)/);
  assert.match(liveSessions, /allowedStationIds && !allowedStationIds\.includes\(stationId\)\) return null/);
  assert.match(liveSessions, /if \(allowedStationIds\.length === 0\) return null/);
  assert.match(liveSessions, /this\.prisma\.radiusSession\.count\(\{ where \}\)/);

  const names = readdirSync(migrationsDir);
  const openOrgIndex = names.filter((name) => /org_open|open_session/.test(name));
  assert.deepEqual(openOrgIndex, []);
});
