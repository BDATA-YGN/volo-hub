import { Prisma, PrismaClient } from '@/generated/prisma/client';
import dayjs from 'dayjs';
import utc from 'dayjs/plugin/utc';
import timezone from 'dayjs/plugin/timezone';
import { APP_TIMEZONE, endOfAppDay, startOfAppDay } from '@/utils/app-time';
import { STALLED_SESSION_MINUTES } from './constants';

dayjs.extend(utc);
dayjs.extend(timezone);

function appTz(date: Date = new Date()) {
  return dayjs(date).tz(process.env.TZ || APP_TIMEZONE);
}

export type LiveOpsSummary = {
  activeSessions: number;
  activeBytes: number;
  stalledSessions: number;
  sessionsStarted: number;
  sessionsStopped: number;
  ordersCount: number;
  revenue: number;
  paymentsCount: number;
  uniqueCredentials: number;
  todayOrders: number;
  todayRevenue: number;
  todaySessions: number;
  todayBytes: number;
};

export type LiveOpsHourlyPoint = {
  hour: string;
  sessionsStarted: number;
  ordersCount: number;
  revenue: number;
  totalBytes: number;
};

export type LiveOpsSiteRow = {
  stationId: string;
  code: string;
  name: string;
  status: string;
  radiusStart: number;
  radiusInterim: number;
  radiusStop: number;
  totalBytes: number;
  tokenStatus: Array<{ status: string; count: number }>;
};

export type LiveOpsAnalyticsPayload = {
  summary: LiveOpsSummary;
  hourlyTrend: LiveOpsHourlyPoint[];
  bySite: LiveOpsSiteRow[];
  generatedAt: string;
  windowFrom: string;
  windowTo: string;
  date: string;
};

type LiveOpsFilters = {
  stationId?: string;
  allowedStationIds?: string[];
  planId?: string;
};

function bigintToNumber(value: bigint | null | undefined): number {
  if (value == null) return 0;
  const n = Number(value);
  return Number.isSafeInteger(n) ? n : 0;
}

function decimalToNumber(value: Prisma.Decimal | null | undefined): number {
  return Number(value ?? 0);
}

function hourKey(date: Date): string {
  return appTz(date).startOf('hour').toISOString();
}

function resolveWindow(dayStart: Date): { windowFrom: Date; windowTo: Date; isToday: boolean } {
  const windowFrom = startOfAppDay(dayStart);
  const todayStart = startOfAppDay(new Date());
  const isToday = windowFrom.getTime() === todayStart.getTime();
  const windowTo = isToday ? new Date() : endOfAppDay(windowFrom);
  return { windowFrom, windowTo, isToday };
}

function stationScope(filters?: LiveOpsFilters): { stationId?: string | { in: string[] } } {
  if (filters?.stationId) return { stationId: filters.stationId };
  if (filters?.allowedStationIds) return { stationId: { in: filters.allowedStationIds } };
  return {};
}

function textToSafeNumber(value: string | bigint | number | null | undefined): number {
  if (value == null) return 0;
  try {
    const n = typeof value === 'bigint' ? value : BigInt(value);
    const asNumber = Number(n);
    return Number.isSafeInteger(asNumber) ? asNumber : 0;
  } catch {
    return 0;
  }
}

/** null means the allow-list matches nothing, same as Prisma `in: []`. */
function sessionStationSql(filters?: LiveOpsFilters): Prisma.Sql | null {
  if (filters?.stationId) return Prisma.sql`AND rs.station_id = ${filters.stationId}`;
  if (filters?.allowedStationIds) {
    if (filters.allowedStationIds.length === 0) return null;
    return Prisma.sql`AND rs.station_id IN (${Prisma.join(filters.allowedStationIds)})`;
  }
  return Prisma.empty;
}

function sessionPlanSql(filters?: LiveOpsFilters): Prisma.Sql {
  if (!filters?.planId) return Prisma.empty;
  return Prisma.sql`AND EXISTS (
    SELECT 1 FROM wf_credential plan_cred
    WHERE plan_cred.id = rs.credential_id
      AND plan_cred.plan_id = ${filters.planId}
  )`;
}

function credentialStationSql(filters?: LiveOpsFilters): Prisma.Sql | null {
  if (filters?.stationId) return Prisma.sql`AND station_id = ${filters.stationId}`;
  if (filters?.allowedStationIds) {
    if (filters.allowedStationIds.length === 0) return null;
    return Prisma.sql`AND station_id IN (${Prisma.join(filters.allowedStationIds)})`;
  }
  return Prisma.sql`AND station_id IS NOT NULL`;
}

function buildHourlySeries(
  dayStart: Date,
  sessionBuckets: Map<string, { count: number; bytes: number }>,
  orderBuckets: Map<string, { count: number; revenue: number }>
): LiveOpsHourlyPoint[] {
  const points: LiveOpsHourlyPoint[] = [];
  let cursor = appTz(dayStart).startOf('day');

  for (let i = 0; i < 24; i += 1) {
    const key = cursor.toISOString();
    const sessions = sessionBuckets.get(key) ?? { count: 0, bytes: 0 };
    const orders = orderBuckets.get(key) ?? { count: 0, revenue: 0 };
    points.push({
      hour: key,
      sessionsStarted: sessions.count,
      ordersCount: orders.count,
      revenue: orders.revenue,
      totalBytes: sessions.bytes,
    });
    cursor = cursor.add(1, 'hour');
  }

  return points;
}

function statScopeFilter(filters?: LiveOpsFilters): Prisma.DailySalesStatWhereInput {
  return {
    ...stationScope(filters),
    ...(filters?.planId ? { planId: filters.planId } : {}),
  };
}

async function loadTokenEventsByStation(
  prisma: PrismaClient,
  orgId: string,
  windowFrom: Date,
  windowTo: Date,
  filters?: LiveOpsFilters
): Promise<Map<string, Array<{ status: string; count: number }>>> {
  const TOKEN_STATUS_ORDER = ['SOLD', 'ACTIVATED', 'PAUSED', 'CONSUMED', 'EXPIRED', 'REVOKED'];
  const map = new Map<string, Array<{ status: string; count: number }>>();
  const stationSql = credentialStationSql(filters);
  if (stationSql === null) return map;

  const planSql = filters?.planId
    ? Prisma.sql`AND plan_id = ${filters.planId}`
    : Prisma.empty;

  const rows = await prisma.$queryRaw<
    Array<{
      station_id: string;
      sold: number;
      activated: number;
      paused: number;
      consumed: number;
      expired: number;
      revoked: number;
    }>
  >`
    SELECT
      station_id,
      COUNT(*) FILTER (
        WHERE sold_at >= ${windowFrom} AND sold_at <= ${windowTo}
      )::int AS sold,
      COUNT(*) FILTER (
        WHERE activated_at >= ${windowFrom} AND activated_at <= ${windowTo}
      )::int AS activated,
      COUNT(*) FILTER (
        WHERE status = 'PAUSED'::"CredentialStatus"
          AND updated_at >= ${windowFrom} AND updated_at <= ${windowTo}
      )::int AS paused,
      COUNT(*) FILTER (
        WHERE status = 'CONSUMED'::"CredentialStatus"
          AND updated_at >= ${windowFrom} AND updated_at <= ${windowTo}
      )::int AS consumed,
      COUNT(*) FILTER (
        WHERE expires_at >= ${windowFrom} AND expires_at <= ${windowTo}
      )::int AS expired,
      COUNT(*) FILTER (
        WHERE revoked_at >= ${windowFrom} AND revoked_at <= ${windowTo}
      )::int AS revoked
    FROM wf_credential
    WHERE org_id = ${orgId}
      AND deleted_at IS NULL
      ${stationSql}
      ${planSql}
      AND (
        (sold_at >= ${windowFrom} AND sold_at <= ${windowTo})
        OR (activated_at >= ${windowFrom} AND activated_at <= ${windowTo})
        OR (
          status = 'PAUSED'::"CredentialStatus"
          AND updated_at >= ${windowFrom} AND updated_at <= ${windowTo}
        )
        OR (
          status = 'CONSUMED'::"CredentialStatus"
          AND updated_at >= ${windowFrom} AND updated_at <= ${windowTo}
        )
        OR (expires_at >= ${windowFrom} AND expires_at <= ${windowTo})
        OR (revoked_at >= ${windowFrom} AND revoked_at <= ${windowTo})
      )
    GROUP BY station_id
  `;

  const add = (stationId: string, status: string, count: number) => {
    if (count <= 0) return;
    const list = map.get(stationId) ?? [];
    list.push({ status, count });
    map.set(stationId, list);
  };

  for (const row of rows) {
    add(row.station_id, 'SOLD', row.sold);
    add(row.station_id, 'ACTIVATED', row.activated);
    add(row.station_id, 'PAUSED', row.paused);
    add(row.station_id, 'CONSUMED', row.consumed);
    add(row.station_id, 'EXPIRED', row.expired);
    add(row.station_id, 'REVOKED', row.revoked);
  }

  for (const list of map.values()) {
    list.sort(
      (a, b) => TOKEN_STATUS_ORDER.indexOf(a.status) - TOKEN_STATUS_ORDER.indexOf(b.status)
    );
  }
  return map;
}

type LiveSessionRollup = {
  activeSessions: number;
  activeBytes: number;
  stalledSessions: number;
  sessionsStarted: number;
  sessionsStopped: number;
  uniqueCredentials: number;
  sessionHourMap: Map<string, { count: number; bytes: number }>;
  siteSessionMap: Map<
    string,
    { radiusStart: number; radiusInterim: number; radiusStop: number; totalBytes: number }
  >;
};

function emptySessionRollup(): LiveSessionRollup {
  return {
    activeSessions: 0,
    activeBytes: 0,
    stalledSessions: 0,
    sessionsStarted: 0,
    sessionsStopped: 0,
    uniqueCredentials: 0,
    sessionHourMap: new Map(),
    siteSessionMap: new Map(),
  };
}

async function loadSessionRollup(
  prisma: PrismaClient,
  orgId: string,
  windowFrom: Date,
  windowTo: Date,
  isToday: boolean,
  now: Date,
  filters?: LiveOpsFilters
): Promise<LiveSessionRollup> {
  const stationSql = sessionStationSql(filters);
  if (stationSql === null) return emptySessionRollup();
  const planSql = sessionPlanSql(filters);
  const stalledBefore = new Date(now.getTime() - STALLED_SESSION_MINUTES * 60 * 1000);

  const [activeRows, summaryRows, hourRows, siteRows] = await Promise.all([
    isToday
      ? prisma.$queryRaw<
          Array<{ active_count: number; active_bytes: string; stalled_count: number }>
        >`
          SELECT
            COUNT(*)::int AS active_count,
            COALESCE(SUM(COALESCE(rs."totalBytes", 0)), 0)::text AS active_bytes,
            COUNT(*) FILTER (
              WHERE COALESCE(rs.last_interim_at, rs.started_at) < ${stalledBefore}
            )::int AS stalled_count
          FROM wf_radius_session rs
          WHERE rs.org_id = ${orgId}
            AND rs.status IN ('START'::"RadiusAcctStatus", 'INTERIM'::"RadiusAcctStatus")
            ${stationSql}
            ${planSql}
        `
      : Promise.resolve([]),
    prisma.$queryRaw<
      Array<{ started_count: number; stopped_count: number; unique_credentials: number }>
    >`
      SELECT
        COUNT(*)::int AS started_count,
        COUNT(*) FILTER (WHERE rs.status = 'STOP'::"RadiusAcctStatus")::int AS stopped_count,
        COUNT(DISTINCT rs.credential_id)::int AS unique_credentials
      FROM wf_radius_session rs
      WHERE rs.org_id = ${orgId}
        AND rs.started_at >= ${windowFrom}
        AND rs.started_at <= ${windowTo}
        ${stationSql}
        ${planSql}
    `,
    prisma.$queryRaw<Array<{ hour_start: Date; sessions_started: number; total_bytes: string }>>`
      SELECT
        (date_trunc('hour', rs.started_at AT TIME ZONE 'Asia/Yangon') AT TIME ZONE 'Asia/Yangon') AS hour_start,
        COUNT(*)::int AS sessions_started,
        COALESCE(SUM(COALESCE(rs."totalBytes", 0)), 0)::text AS total_bytes
      FROM wf_radius_session rs
      WHERE rs.org_id = ${orgId}
        AND rs.started_at >= ${windowFrom}
        AND rs.started_at <= ${windowTo}
        ${stationSql}
        ${planSql}
      GROUP BY 1
    `,
    prisma.$queryRaw<
      Array<{ station_id: string; status: string; sessions: number; total_bytes: string }>
    >`
      SELECT
        rs.station_id,
        rs.status::text AS status,
        COUNT(*)::int AS sessions,
        COALESCE(SUM(COALESCE(rs."totalBytes", 0)), 0)::text AS total_bytes
      FROM wf_radius_session rs
      WHERE rs.org_id = ${orgId}
        AND rs.started_at >= ${windowFrom}
        AND rs.started_at <= ${windowTo}
        AND rs.station_id IS NOT NULL
        ${stationSql}
        ${planSql}
      GROUP BY rs.station_id, rs.status
    `,
  ]);

  const active = activeRows[0];
  const summary = summaryRows[0];
  const sessionHourMap = new Map<string, { count: number; bytes: number }>();
  for (const row of hourRows) {
    sessionHourMap.set(hourKey(new Date(row.hour_start)), {
      count: row.sessions_started,
      bytes: textToSafeNumber(row.total_bytes),
    });
  }

  const siteSessionMap = new Map<
    string,
    { radiusStart: number; radiusInterim: number; radiusStop: number; totalBytes: number }
  >();
  for (const row of siteRows) {
    const site = siteSessionMap.get(row.station_id) ?? {
      radiusStart: 0,
      radiusInterim: 0,
      radiusStop: 0,
      totalBytes: 0,
    };
    if (row.status === 'START') site.radiusStart += row.sessions;
    else if (row.status === 'INTERIM') site.radiusInterim += row.sessions;
    else if (row.status === 'STOP') site.radiusStop += row.sessions;
    site.totalBytes += textToSafeNumber(row.total_bytes);
    siteSessionMap.set(row.station_id, site);
  }

  return {
    activeSessions: active?.active_count ?? 0,
    activeBytes: textToSafeNumber(active?.active_bytes),
    stalledSessions: active?.stalled_count ?? 0,
    sessionsStarted: summary?.started_count ?? 0,
    sessionsStopped: summary?.stopped_count ?? 0,
    uniqueCredentials: summary?.unique_credentials ?? 0,
    sessionHourMap,
    siteSessionMap,
  };
}

export async function buildLiveOpsAnalytics(
  prisma: PrismaClient,
  orgId: string,
  dayStart: Date,
  filters?: LiveOpsFilters
): Promise<LiveOpsAnalyticsPayload> {
  const { windowFrom, windowTo, isToday } = resolveWindow(dayStart);
  const now = new Date();
  const scope = stationScope(filters);

  const orderWhere: Prisma.SaleOrderWhereInput = {
    orgId,
    status: 'PAID',
    OR: [
      { soldAt: { gte: windowFrom, lte: windowTo } },
      { soldAt: null, createdAt: { gte: windowFrom, lte: windowTo } },
    ],
    ...scope,
    ...(filters?.planId ? { items: { some: { planId: filters.planId } } } : {}),
  };

  const [
    sessionRollup,
    windowOrders,
    paymentsCount,
    salesTodayAgg,
    usageTodayAgg,
    stations,
    tokenStatusMap,
  ] = await Promise.all([
    loadSessionRollup(prisma, orgId, windowFrom, windowTo, isToday, now, filters),
    prisma.saleOrder.findMany({
      where: orderWhere,
      select: {
        id: true,
        total: true,
        soldAt: true,
        createdAt: true,
      },
    }),
    prisma.payment.count({
      where: {
        orgId,
        paidAt: { gte: windowFrom, lte: windowTo },
        ...(filters?.stationId || filters?.allowedStationIds || filters?.planId
          ? {
              order: {
                ...scope,
                ...(filters.planId ? { items: { some: { planId: filters.planId } } } : {}),
              },
            }
          : {}),
      },
    }),
    prisma.dailySalesStat.aggregate({
      where: {
        orgId,
        deletedAt: null,
        date: windowFrom,
        ...statScopeFilter(filters),
      },
      _sum: { ordersCount: true, revenue: true },
    }),
    prisma.dailyRadiusUsageStat.aggregate({
      where: {
        orgId,
        deletedAt: null,
        date: windowFrom,
        ...statScopeFilter(filters),
      },
      _sum: { sessionsCount: true, totalBytes: true },
    }),
    prisma.wifiStation.findMany({
      where: {
        orgId,
        deletedAt: null,
        ...(filters?.stationId
          ? { id: filters.stationId }
          : filters?.allowedStationIds
            ? { id: { in: filters.allowedStationIds } }
            : {}),
      },
      select: { id: true, code: true, name: true, status: true },
      orderBy: { name: 'asc' },
    }),
    loadTokenEventsByStation(prisma, orgId, windowFrom, windowTo, filters),
  ]);

  const orderHourMap = new Map<string, { count: number; revenue: number }>();
  let revenue = 0;

  for (const order of windowOrders) {
    const amount = decimalToNumber(order.total);
    revenue += amount;
    const at = order.soldAt ?? order.createdAt;
    const key = hourKey(at);
    const hour = orderHourMap.get(key) ?? { count: 0, revenue: 0 };
    hour.count += 1;
    hour.revenue += amount;
    orderHourMap.set(key, hour);
  }

  const bySite: LiveOpsSiteRow[] = stations.map((station) => {
    const sessions = sessionRollup.siteSessionMap.get(station.id) ?? {
      radiusStart: 0,
      radiusInterim: 0,
      radiusStop: 0,
      totalBytes: 0,
    };
    return {
      stationId: station.id,
      code: station.code,
      name: station.name,
      status: station.status,
      radiusStart: sessions.radiusStart,
      radiusInterim: sessions.radiusInterim,
      radiusStop: sessions.radiusStop,
      totalBytes: sessions.totalBytes,
      tokenStatus: tokenStatusMap.get(station.id) ?? [],
    };
  });

  return {
    summary: {
      activeSessions: sessionRollup.activeSessions,
      activeBytes: sessionRollup.activeBytes,
      stalledSessions: sessionRollup.stalledSessions,
      sessionsStarted: sessionRollup.sessionsStarted,
      sessionsStopped: sessionRollup.sessionsStopped,
      ordersCount: windowOrders.length,
      revenue: Math.round(revenue * 100) / 100,
      paymentsCount,
      uniqueCredentials: sessionRollup.uniqueCredentials,
      todayOrders: salesTodayAgg._sum.ordersCount ?? 0,
      todayRevenue: decimalToNumber(salesTodayAgg._sum.revenue),
      todaySessions: usageTodayAgg._sum.sessionsCount ?? 0,
      todayBytes: bigintToNumber(usageTodayAgg._sum.totalBytes),
    },
    hourlyTrend: buildHourlySeries(windowFrom, sessionRollup.sessionHourMap, orderHourMap),
    bySite: bySite.sort(
      (a, b) =>
        b.radiusStart + b.radiusInterim - (a.radiusStart + a.radiusInterim) ||
        b.totalBytes - a.totalBytes
    ),
    generatedAt: now.toISOString(),
    windowFrom: windowFrom.toISOString(),
    windowTo: windowTo.toISOString(),
    date: appTz(windowFrom).format('YYYY-MM-DD'),
  };
}
