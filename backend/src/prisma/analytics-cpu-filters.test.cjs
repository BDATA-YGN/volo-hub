const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const path = require('node:path');
const { test } = require('node:test');

const root = path.join(__dirname, '../../..');

function read(rel) {
  return readFileSync(path.join(root, rel), 'utf8');
}

const liveOps = read('backend/src/features/wifi/analytics/live-ops/build-live-ops-analytics.ts');
const liveOpsUi = read('frontend/src/features/wifi/analytics/live-ops/constant.ts');
const overview = read('backend/src/features/wifi/overview/build-overview-dashboard.ts');
const scoped = read('backend/src/features/wifi/analytics/sites/scoped-radius-sessions.ts');
const sites = read('backend/src/features/wifi/analytics/sites/build-site-analytics.ts');
const siteDetail = read('backend/src/features/wifi/analytics/sites/build-site-detail.ts');
const traffic = read('backend/src/features/wifi/analytics/session-traffic/build-session-traffic-analytics.ts');
const daily = read('backend/src/jobs/reporting/lib/aggregate-daily-radius.ts');
const credentials = read('backend/src/features/wifi/analytics/access-tokens/build-credential-analytics.ts');

test('live ops aggregates keep org, status, and the day window', () => {
  assert.match(liveOps, /rs\.org_id = \$\{orgId\}/);
  assert.match(liveOps, /rs\.status IN \('START'::"RadiusAcctStatus", 'INTERIM'::"RadiusAcctStatus"\)/);
  assert.match(liveOps, /rs\.started_at >= \$\{windowFrom\}/);
  assert.match(liveOps, /rs\.started_at <= \$\{windowTo\}/);
  assert.match(liveOps, /COALESCE\(rs\.last_interim_at, rs\.started_at\) < \$\{stalledBefore\}/);
  assert.match(liveOps, /COUNT\(DISTINCT rs\.credential_id\)/);
  assert.match(liveOps, /deleted_at IS NULL/);
  assert.match(liveOps, /status = 'PAUSED'::"CredentialStatus"/);
  assert.match(liveOps, /status = 'CONSUMED'::"CredentialStatus"/);
  assert.equal(liveOps.includes('radiusSession.findMany'), false);
  assert.match(liveOpsUi, /DEFAULT_REFRESH_MS = 60_000/);
  const activeSql = liveOps.slice(
    liveOps.indexOf('active_count'),
    liveOps.indexOf('started_count'),
  );
  assert.equal(activeSql.includes('stopped_at IS NULL'), false);
});

test('overview open sessions stay org-scoped and status-filtered', () => {
  assert.match(overview, /rs\.org_id = \$\{orgId\}/);
  assert.match(overview, /rs\.status IN \('START'::"RadiusAcctStatus", 'INTERIM'::"RadiusAcctStatus"\)/);
  assert.match(overview, /COALESCE\(rs\.last_interim_at, rs\.started_at\) < \$\{stalledBefore\}/);
  assert.match(overview, /allowedStationIds\.length === 0/);
  assert.equal(overview.includes('radiusSession.findMany'), false);
});

test('site radius scans split the org match and keep the station window', () => {
  assert.match(scoped, /rs\.org_id = \$\{orgId\}/);
  assert.match(scoped, /rs\.org_id IS DISTINCT FROM \$\{orgId\}/);
  assert.match(scoped, /c\.org_id = \$\{orgId\}/);
  assert.match(scoped, /rs\.started_at >= \$\{periodFrom\}/);
  assert.match(scoped, /rs\.started_at <= \$\{periodTo\}/);
  assert.match(scoped, /COALESCE\(rs\.station_id, c\.station_id\)/);
  assert.match(sites, /scopedRadiusSessionsSql/);
  assert.match(siteDetail, /scopedRadiusSessionsSql/);
  assert.equal(sites.includes('rs.org_id = ${orgId} OR c.org_id'), false);
  assert.equal(siteDetail.includes('rs.org_id = ${orgId} OR c.org_id'), false);
});

test('session traffic groups in SQL with the same open-session status', () => {
  assert.match(traffic, /rs\.org_id = \$\{orgId\}/);
  assert.match(traffic, /rs\.started_at >= \$\{periodFrom\}/);
  assert.match(traffic, /rs\.station_id = \$\{filters\.stationId\}/);
  assert.match(traffic, /c\.plan_id = \$\{filters\.planId\}/);
  assert.match(traffic, /rs\.status IN \('START'::"RadiusAcctStatus", 'INTERIM'::"RadiusAcctStatus"\)/);
  assert.match(traffic, /COUNT\(DISTINCT \$\{trafficUserKeySql\}\)/);
  assert.equal(traffic.includes('radiusSession.findMany'), false);
  assert.match(traffic, /aggregateFromDailyStats/);
});

test('daily radius rebuild keeps the bucket key and the started_at day', () => {
  assert.match(daily, /COALESCE\(rs\.org_id, c\.org_id\)/);
  assert.match(daily, /COALESCE\(rs\.station_id, c\.station_id\)/);
  assert.match(daily, /c\.reseller_id/);
  assert.match(daily, /c\.plan_id/);
  assert.match(daily, /rs\.started_at >= \$\{dayStart\}/);
  assert.match(daily, /rs\.started_at <= \$\{dayEnd\}/);
  assert.match(daily, /AND rs\.org_id = \$\{orgIdFilter\}/);
  assert.match(daily, /COUNT\(DISTINCT rs\.credential_id\)/);
  assert.equal(daily.includes('radiusSession.findMany'), false);
});

test('access-token counts keep org, soft-delete, and optional filters', () => {
  assert.match(credentials, /org_id = \$\{orgId\}/);
  assert.match(credentials, /deleted_at IS NULL/);
  assert.match(credentials, /planFilterSql\(filters\)/);
  assert.match(credentials, /typeFilterSql\(filters\)/);
  assert.match(credentials, /stationFilterSql\(filters\)/);
  assert.match(credentials, /COUNT\(\*\) FILTER/);
  assert.match(credentials, /status::text = 'CONSUMED'/);
  assert.match(credentials, /countStationPlanBreakdown/);
});
