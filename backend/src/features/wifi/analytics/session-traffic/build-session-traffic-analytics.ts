import { Prisma, PrismaClient } from '@/generated/prisma/client';
import {
  appDayKey as utcDayKey,
  appHourKey,
  eachAppDay,
  eachAppHour,
  previousAppPeriod,
  resolvePeriodFromPresetDays,
} from '@/utils/app-time';

export type SessionTrafficSummary = {
  sessionsCount: number;
  uniqueCredentials: number;
  totalInputBytes: number;
  totalOutputBytes: number;
  totalBytes: number;
  totalSessionTimeSec: number;
  avgSessionTimeSec: number;
  avgBytesPerSession: number;
  activeSessionsNow: number;
  activeBytesNow: number;
};

export type SessionTrafficDailyPoint = {
  date: string;
  sessionsCount: number;
  totalInputBytes: number;
  totalOutputBytes: number;
  totalBytes: number;
  uniqueCredentials: number;
};

export type SessionTrafficSiteRow = {
  stationId: string;
  code: string;
  name: string;
  status: string;
  location: string | null;
  sessionsCount: number;
  uniqueCredentials: number;
  totalInputBytes: number;
  totalOutputBytes: number;
  totalBytes: number;
  totalSessionTimeSec: number;
};

export type SessionTrafficPlanRow = {
  planId: string;
  code: string;
  name: string;
  sessionsCount: number;
  uniqueCredentials: number;
  totalInputBytes: number;
  totalOutputBytes: number;
  totalBytes: number;
  totalSessionTimeSec: number;
};

export type SessionTrafficTerminateRow = {
  cause: string;
  count: number;
};

export type TrendGranularity = 'daily' | 'hourly';

export type SessionTrafficPayload = {
  summary: SessionTrafficSummary;
  previousSummary: SessionTrafficSummary;
  dailyTrend: SessionTrafficDailyPoint[];
  trendGranularity: TrendGranularity;
  bySite: SessionTrafficSiteRow[];
  byPlan: SessionTrafficPlanRow[];
  byTerminateCause: SessionTrafficTerminateRow[];
  dataSource: 'aggregated' | 'live';
};

type StationMeta = {
  id: string;
  code: string;
  name: string;
  status: string;
  location: string | null;
};

type PlanMeta = {
  id: string;
  code: string;
  name: string;
};

type TrafficFilters = {
  stationId?: string;
  stationIds?: string[];
  planId?: string;
};

function bigintToNumber(value: bigint | number | string | null | undefined): number {
  if (value == null || value === '') return 0;
  const n = typeof value === 'bigint' ? Number(value) : Number(value);
  return Number.isFinite(n) ? n : 0;
}

function emptySummary(): SessionTrafficSummary {
  return {
    sessionsCount: 0,
    uniqueCredentials: 0,
    totalInputBytes: 0,
    totalOutputBytes: 0,
    totalBytes: 0,
    totalSessionTimeSec: 0,
    avgSessionTimeSec: 0,
    avgBytesPerSession: 0,
    activeSessionsNow: 0,
    activeBytesNow: 0,
  };
}

function finalizeSummary(
  partial: Omit<
    SessionTrafficSummary,
    'avgSessionTimeSec' | 'avgBytesPerSession' | 'activeSessionsNow' | 'activeBytesNow'
  >,
  activeSessionsNow: number,
  activeBytesNow: number
): SessionTrafficSummary {
  return {
    ...partial,
    avgSessionTimeSec:
      partial.uniqueCredentials > 0
        ? Math.round(partial.totalSessionTimeSec / partial.uniqueCredentials)
        : 0,
    avgBytesPerSession:
      partial.sessionsCount > 0
        ? Math.round(partial.totalBytes / partial.sessionsCount)
        : 0,
    activeSessionsNow,
    activeBytesNow,
  };
}

function isSingleAppDay(periodFrom: Date, periodTo: Date): boolean {
  return utcDayKey(periodFrom) === utcDayKey(periodTo);
}

function bucketKey(date: Date, grain: TrendGranularity): string {
  return grain === 'hourly' ? appHourKey(date) : utcDayKey(date);
}

function mergeTrend(
  usageByBucket: Map<
    string,
    {
      sessionsCount: number;
      totalInputBytes: number;
      totalOutputBytes: number;
      totalBytes: number;
      uniqueCredentials: number;
    }
  >,
  periodFrom: Date,
  periodTo: Date,
  grain: TrendGranularity
): SessionTrafficDailyPoint[] {
  const buckets =
    grain === 'hourly' ? eachAppHour(periodFrom, periodTo) : eachAppDay(periodFrom, periodTo);
  return buckets.map((cursor) => {
    const key = bucketKey(cursor, grain);
    const point = usageByBucket.get(key) ?? {
      sessionsCount: 0,
      totalInputBytes: 0,
      totalOutputBytes: 0,
      totalBytes: 0,
      uniqueCredentials: 0,
    };
    return { date: key, ...point };
  });
}

export function resolvePeriodFromPreset(
  preset: string,
  periodTo: Date = new Date()
): { periodFrom: Date; periodTo: Date } {
  const days = preset === 'today' ? 1 : preset === '7d' ? 7 : preset === '90d' ? 90 : 30;
  return resolvePeriodFromPresetDays(days, periodTo);
}

export function previousPeriod(periodFrom: Date, periodTo: Date): { from: Date; to: Date } {
  return previousAppPeriod(periodFrom, periodTo);
}

async function loadStationMeta(
  prisma: PrismaClient,
  orgId: string,
  stationId?: string,
  stationIds?: string[]
): Promise<StationMeta[]> {
  const stations = await prisma.wifiStation.findMany({
    where: {
      orgId,
      deletedAt: null,
      ...(stationId ? { id: stationId } : stationIds ? { id: { in: stationIds } } : {}),
    },
    select: {
      id: true,
      code: true,
      name: true,
      status: true,
      location: true,
    },
    orderBy: { name: 'asc' },
  });

  return stations;
}

async function loadPlanMeta(
  prisma: PrismaClient,
  orgId: string,
  planId?: string
): Promise<PlanMeta[]> {
  const plans = await prisma.plan.findMany({
    where: {
      orgId,
      deletedAt: null,
      ...(planId ? { id: planId } : {}),
    },
    select: { id: true, code: true, name: true },
    orderBy: { name: 'asc' },
  });

  return plans;
}

function trafficStationSql(filters?: TrafficFilters): Prisma.Sql {
  return filters?.stationId
    ? Prisma.sql`AND rs.station_id = ${filters.stationId}`
    : Prisma.empty;
}

function trafficPlanSql(filters?: TrafficFilters): Prisma.Sql {
  return filters?.planId ? Prisma.sql`AND c.plan_id = ${filters.planId}` : Prisma.empty;
}

const trafficUserKeySql = Prisma.sql`
  CASE
    WHEN rs.credential_id IS NOT NULL THEN 'c:' || rs.credential_id::text
    WHEN NULLIF(btrim(rs.user_name), '') IS NOT NULL THEN 'u:' || lower(btrim(rs.user_name))
    ELSE NULL
  END
`;

const trafficBilledBytesSql = Prisma.sql`
  CASE
    WHEN COALESCE(rs."totalBytes", 0) <> 0 THEN COALESCE(rs."totalBytes", 0)
    ELSE COALESCE(rs."inputBytes", 0) + COALESCE(rs."outputBytes", 0)
  END
`;

async function loadActiveSessions(
  prisma: PrismaClient,
  orgId: string,
  filters?: TrafficFilters
): Promise<{ count: number; totalBytes: number }> {
  const rows = await prisma.$queryRaw<Array<{ n: number; bytes: string }>>`
    SELECT
      COUNT(*)::int AS n,
      COALESCE(SUM(COALESCE(rs."totalBytes", 0)), 0)::text AS bytes
    FROM wf_radius_session rs
    LEFT JOIN wf_credential c ON c.id = rs.credential_id
    WHERE rs.org_id = ${orgId}
      AND rs.status IN ('START'::"RadiusAcctStatus", 'INTERIM'::"RadiusAcctStatus")
      ${trafficStationSql(filters)}
      ${trafficPlanSql(filters)}
  `;
  return {
    count: rows[0]?.n ?? 0,
    totalBytes: bigintToNumber(rows[0]?.bytes),
  };
}

function buildUsageWhere(
  orgId: string,
  periodFrom: Date,
  periodTo: Date,
  stationIds: string[],
  filters?: TrafficFilters
): Prisma.DailyRadiusUsageStatWhereInput {
  const stationFilter =
    filters?.stationId
      ? { stationId: filters.stationId }
      : stationIds.length > 0
        ? { stationId: { in: stationIds } }
        : { stationId: { in: [] as string[] } };

  return {
    orgId,
    deletedAt: null,
    date: { gte: periodFrom, lte: periodTo },
    ...stationFilter,
    ...(filters?.planId ? { planId: filters.planId } : {}),
  };
}

async function aggregateFromDailyStats(
  prisma: PrismaClient,
  orgId: string,
  stationIds: string[],
  stations: StationMeta[],
  plans: PlanMeta[],
  periodFrom: Date,
  periodTo: Date,
  filters?: TrafficFilters
): Promise<SessionTrafficPayload | null> {
  const stationIdSet = new Set(stationIds);
  const usageRows = await prisma.dailyRadiusUsageStat.findMany({
    where: buildUsageWhere(orgId, periodFrom, periodTo, stationIds, filters),
    select: {
      date: true,
      stationId: true,
      planId: true,
      sessionsCount: true,
      uniqueCredentials: true,
      totalInputBytes: true,
      totalOutputBytes: true,
      totalBytes: true,
      totalSessionTimeSec: true,
    },
  });

  if (usageRows.length === 0) return null;

  const siteMap = new Map<string, Omit<SessionTrafficSiteRow, 'code' | 'name' | 'status' | 'location'>>();
  const planMap = new Map<string, Omit<SessionTrafficPlanRow, 'code' | 'name'>>();
  const usageByDay = new Map<
    string,
    {
      sessionsCount: number;
      totalInputBytes: number;
      totalOutputBytes: number;
      totalBytes: number;
      uniqueCredentials: number;
    }
  >();

  const summary = emptySummary();

  for (const row of usageRows) {
    if (row.stationId && !stationIdSet.has(row.stationId)) continue;

    summary.sessionsCount += row.sessionsCount;
    summary.uniqueCredentials += row.uniqueCredentials;
    summary.totalInputBytes += bigintToNumber(row.totalInputBytes);
    summary.totalOutputBytes += bigintToNumber(row.totalOutputBytes);
    summary.totalBytes += bigintToNumber(row.totalBytes);
    summary.totalSessionTimeSec += row.totalSessionTimeSec;

    if (row.stationId) {
      const site = siteMap.get(row.stationId) ?? {
        stationId: row.stationId,
        sessionsCount: 0,
        uniqueCredentials: 0,
        totalInputBytes: 0,
        totalOutputBytes: 0,
        totalBytes: 0,
        totalSessionTimeSec: 0,
      };
      site.sessionsCount += row.sessionsCount;
      site.uniqueCredentials += row.uniqueCredentials;
      site.totalInputBytes += bigintToNumber(row.totalInputBytes);
      site.totalOutputBytes += bigintToNumber(row.totalOutputBytes);
      site.totalBytes += bigintToNumber(row.totalBytes);
      site.totalSessionTimeSec += row.totalSessionTimeSec;
      siteMap.set(row.stationId, site);
    }

    if (row.planId) {
      const plan = planMap.get(row.planId) ?? {
        planId: row.planId,
        sessionsCount: 0,
        uniqueCredentials: 0,
        totalInputBytes: 0,
        totalOutputBytes: 0,
        totalBytes: 0,
        totalSessionTimeSec: 0,
      };
      plan.sessionsCount += row.sessionsCount;
      plan.uniqueCredentials += row.uniqueCredentials;
      plan.totalInputBytes += bigintToNumber(row.totalInputBytes);
      plan.totalOutputBytes += bigintToNumber(row.totalOutputBytes);
      plan.totalBytes += bigintToNumber(row.totalBytes);
      plan.totalSessionTimeSec += row.totalSessionTimeSec;
      planMap.set(row.planId, plan);
    }

    const dayKey = utcDayKey(row.date);
    const day = usageByDay.get(dayKey) ?? {
      sessionsCount: 0,
      totalInputBytes: 0,
      totalOutputBytes: 0,
      totalBytes: 0,
      uniqueCredentials: 0,
    };
    day.sessionsCount += row.sessionsCount;
    day.totalInputBytes += bigintToNumber(row.totalInputBytes);
    day.totalOutputBytes += bigintToNumber(row.totalOutputBytes);
    day.totalBytes += bigintToNumber(row.totalBytes);
    day.uniqueCredentials += row.uniqueCredentials;
    usageByDay.set(dayKey, day);
  }

  const stationById = new Map(stations.map((s) => [s.id, s]));
  const planById = new Map(plans.map((p) => [p.id, p]));

  const bySite = [...siteMap.values()]
    .map((row) => {
      const station = stationById.get(row.stationId);
      return {
        ...row,
        code: station?.code ?? '—',
        name: station?.name ?? 'Unknown site',
        status: station?.status ?? 'UNKNOWN',
        location: station?.location ?? null,
      };
    })
    .sort((a, b) => b.totalBytes - a.totalBytes || b.sessionsCount - a.sessionsCount);

  const byPlan = [...planMap.values()]
    .map((row) => {
      const plan = planById.get(row.planId);
      return {
        ...row,
        code: plan?.code ?? '—',
        name: plan?.name ?? 'Unknown plan',
      };
    })
    .sort((a, b) => b.totalBytes - a.totalBytes || b.sessionsCount - a.sessionsCount);

  const active = await loadActiveSessions(prisma, orgId, filters);

  return {
    summary: finalizeSummary(summary, active.count, active.totalBytes),
    previousSummary: emptySummary(),
    dailyTrend: mergeTrend(usageByDay, periodFrom, periodTo, 'daily'),
    trendGranularity: 'daily',
    bySite,
    byPlan,
    byTerminateCause: [],
    dataSource: 'aggregated',
  };
}

async function aggregateFromLiveSessions(
  prisma: PrismaClient,
  orgId: string,
  stations: StationMeta[],
  plans: PlanMeta[],
  periodFrom: Date,
  periodTo: Date,
  filters?: TrafficFilters,
  grain: TrendGranularity = 'daily'
): Promise<SessionTrafficPayload> {
  const stationSql = trafficStationSql(filters);
  const planSql = trafficPlanSql(filters);
  const bucketSql =
    grain === 'hourly'
      ? Prisma.sql`to_char(timezone('Asia/Yangon', rs.started_at), 'YYYY-MM-DD"T"HH24":00:00')`
      : Prisma.sql`to_char(timezone('Asia/Yangon', rs.started_at), 'YYYY-MM-DD')`;
  const periodSql = Prisma.sql`
    rs.org_id = ${orgId}
    AND rs.started_at >= ${periodFrom}
    AND rs.started_at <= ${periodTo}
    ${stationSql}
    ${planSql}
  `;

  const [summaryRows, bucketRows, siteRows, planRows, causeRows, active] = await Promise.all([
    prisma.$queryRaw<
      Array<{
        sessions_count: number;
        unique_credentials: number;
        total_input_bytes: string;
        total_output_bytes: string;
        total_bytes: string;
        total_session_time_sec: number;
      }>
    >`
      SELECT
        COUNT(*)::int AS sessions_count,
        COUNT(DISTINCT ${trafficUserKeySql})::int AS unique_credentials,
        COALESCE(SUM(COALESCE(rs."inputBytes", 0)), 0)::text AS total_input_bytes,
        COALESCE(SUM(COALESCE(rs."outputBytes", 0)), 0)::text AS total_output_bytes,
        COALESCE(SUM(${trafficBilledBytesSql}), 0)::text AS total_bytes,
        COALESCE(SUM(COALESCE(rs."sessionTimeSec", 0)), 0)::int AS total_session_time_sec
      FROM wf_radius_session rs
      LEFT JOIN wf_credential c ON c.id = rs.credential_id
      WHERE ${periodSql}
    `,
    prisma.$queryRaw<
      Array<{
        bucket: string;
        sessions_count: number;
        unique_credentials: number;
        total_input_bytes: string;
        total_output_bytes: string;
        total_bytes: string;
      }>
    >`
      SELECT
        ${bucketSql} AS bucket,
        COUNT(*)::int AS sessions_count,
        COUNT(DISTINCT ${trafficUserKeySql})::int AS unique_credentials,
        COALESCE(SUM(COALESCE(rs."inputBytes", 0)), 0)::text AS total_input_bytes,
        COALESCE(SUM(COALESCE(rs."outputBytes", 0)), 0)::text AS total_output_bytes,
        COALESCE(SUM(${trafficBilledBytesSql}), 0)::text AS total_bytes
      FROM wf_radius_session rs
      LEFT JOIN wf_credential c ON c.id = rs.credential_id
      WHERE ${periodSql}
      GROUP BY 1
    `,
    prisma.$queryRaw<
      Array<{
        station_id: string;
        sessions_count: number;
        unique_credentials: number;
        total_input_bytes: string;
        total_output_bytes: string;
        total_bytes: string;
        total_session_time_sec: number;
      }>
    >`
      SELECT
        COALESCE(rs.station_id, c.station_id) AS station_id,
        COUNT(*)::int AS sessions_count,
        COUNT(DISTINCT ${trafficUserKeySql})::int AS unique_credentials,
        COALESCE(SUM(COALESCE(rs."inputBytes", 0)), 0)::text AS total_input_bytes,
        COALESCE(SUM(COALESCE(rs."outputBytes", 0)), 0)::text AS total_output_bytes,
        COALESCE(SUM(${trafficBilledBytesSql}), 0)::text AS total_bytes,
        COALESCE(SUM(COALESCE(rs."sessionTimeSec", 0)), 0)::int AS total_session_time_sec
      FROM wf_radius_session rs
      LEFT JOIN wf_credential c ON c.id = rs.credential_id
      WHERE ${periodSql}
        AND COALESCE(rs.station_id, c.station_id) IS NOT NULL
      GROUP BY 1
    `,
    prisma.$queryRaw<
      Array<{
        plan_id: string;
        sessions_count: number;
        unique_credentials: number;
        total_input_bytes: string;
        total_output_bytes: string;
        total_bytes: string;
        total_session_time_sec: number;
      }>
    >`
      SELECT
        c.plan_id,
        COUNT(*)::int AS sessions_count,
        COUNT(DISTINCT ${trafficUserKeySql})::int AS unique_credentials,
        COALESCE(SUM(COALESCE(rs."inputBytes", 0)), 0)::text AS total_input_bytes,
        COALESCE(SUM(COALESCE(rs."outputBytes", 0)), 0)::text AS total_output_bytes,
        COALESCE(SUM(${trafficBilledBytesSql}), 0)::text AS total_bytes,
        COALESCE(SUM(COALESCE(rs."sessionTimeSec", 0)), 0)::int AS total_session_time_sec
      FROM wf_radius_session rs
      LEFT JOIN wf_credential c ON c.id = rs.credential_id
      WHERE ${periodSql}
        AND c.plan_id IS NOT NULL
      GROUP BY c.plan_id
    `,
    prisma.$queryRaw<Array<{ cause: string; count: number }>>`
      SELECT
        CASE
          WHEN btrim(rs.terminate_cause) = '' THEN 'Unknown'
          ELSE btrim(rs.terminate_cause)
        END AS cause,
        COUNT(*)::int AS count
      FROM wf_radius_session rs
      LEFT JOIN wf_credential c ON c.id = rs.credential_id
      WHERE ${periodSql}
        AND rs.terminate_cause IS NOT NULL
        AND rs.terminate_cause <> ''
      GROUP BY 1
    `,
    loadActiveSessions(prisma, orgId, filters),
  ]);

  const summaryRow = summaryRows[0];
  const stationById = new Map(stations.map((s) => [s.id, s]));
  const planById = new Map(plans.map((p) => [p.id, p]));
  const siteMap = new Map<string, SessionTrafficSiteRow>();
  for (const row of siteRows) {
    const station = stationById.get(row.station_id);
    siteMap.set(row.station_id, {
      stationId: row.station_id,
      code: station?.code ?? '—',
      name: station?.name ?? 'Unknown site',
      status: station?.status ?? 'UNKNOWN',
      location: station?.location ?? null,
      sessionsCount: row.sessions_count,
      uniqueCredentials: row.unique_credentials,
      totalInputBytes: bigintToNumber(row.total_input_bytes),
      totalOutputBytes: bigintToNumber(row.total_output_bytes),
      totalBytes: bigintToNumber(row.total_bytes),
      totalSessionTimeSec: row.total_session_time_sec,
    });
  }
  const planMap = new Map<string, SessionTrafficPlanRow>();
  for (const row of planRows) {
    const planMeta = planById.get(row.plan_id);
    planMap.set(row.plan_id, {
      planId: row.plan_id,
      code: planMeta?.code ?? '—',
      name: planMeta?.name ?? 'Unknown plan',
      sessionsCount: row.sessions_count,
      uniqueCredentials: row.unique_credentials,
      totalInputBytes: bigintToNumber(row.total_input_bytes),
      totalOutputBytes: bigintToNumber(row.total_output_bytes),
      totalBytes: bigintToNumber(row.total_bytes),
      totalSessionTimeSec: row.total_session_time_sec,
    });
  }
  const usageByDay = new Map(
    bucketRows.map((row) => [
      row.bucket,
      {
        sessionsCount: row.sessions_count,
        totalInputBytes: bigintToNumber(row.total_input_bytes),
        totalOutputBytes: bigintToNumber(row.total_output_bytes),
        totalBytes: bigintToNumber(row.total_bytes),
        uniqueCredentials: row.unique_credentials,
      },
    ])
  );

  const dailyTrend = mergeTrend(usageByDay, periodFrom, periodTo, grain);

  const byTerminateCause = causeRows
    .map((row) => ({ cause: row.cause, count: row.count }))
    .sort((a, b) => b.count - a.count);

  return {
    summary: finalizeSummary(
      {
        sessionsCount: summaryRow?.sessions_count ?? 0,
        uniqueCredentials: summaryRow?.unique_credentials ?? 0,
        totalInputBytes: bigintToNumber(summaryRow?.total_input_bytes),
        totalOutputBytes: bigintToNumber(summaryRow?.total_output_bytes),
        totalBytes: bigintToNumber(summaryRow?.total_bytes),
        totalSessionTimeSec: summaryRow?.total_session_time_sec ?? 0,
      },
      active.count,
      active.totalBytes
    ),
    previousSummary: emptySummary(),
    dailyTrend,
    trendGranularity: grain,
    bySite: [...siteMap.values()].sort(
      (a, b) => b.totalBytes - a.totalBytes || b.sessionsCount - a.sessionsCount
    ),
    byPlan: [...planMap.values()].sort(
      (a, b) => b.totalBytes - a.totalBytes || b.sessionsCount - a.sessionsCount
    ),
    byTerminateCause,
    dataSource: 'live',
  };
}

export async function buildSessionTrafficAnalytics(
  prisma: PrismaClient,
  orgId: string,
  periodFrom: Date,
  periodTo: Date,
  filters?: TrafficFilters
): Promise<SessionTrafficPayload> {
  const [stations, plans] = await Promise.all([
    loadStationMeta(prisma, orgId, filters?.stationId, filters?.stationIds),
    loadPlanMeta(prisma, orgId, filters?.planId),
  ]);
  const stationIds = stations.map((s) => s.id);
  const grain: TrendGranularity = isSingleAppDay(periodFrom, periodTo) ? 'hourly' : 'daily';

  if (stations.length === 0 && filters?.stationId) {
    const active = await loadActiveSessions(prisma, orgId, filters);
    return {
      summary: finalizeSummary(emptySummary(), active.count, active.totalBytes),
      previousSummary: emptySummary(),
      dailyTrend: mergeTrend(new Map(), periodFrom, periodTo, grain),
      trendGranularity: grain,
      bySite: [],
      byPlan: [],
      byTerminateCause: [],
      dataSource: 'aggregated',
    };
  }

  const aggregated =
    grain === 'hourly'
      ? null
      : await aggregateFromDailyStats(
          prisma,
          orgId,
          stationIds,
          stations,
          plans,
          periodFrom,
          periodTo,
          filters
        );

  const current =
    aggregated ??
    (await aggregateFromLiveSessions(
      prisma,
      orgId,
      stations,
      plans,
      periodFrom,
      periodTo,
      filters,
      grain
    ));

  const prev = previousPeriod(periodFrom, periodTo);
  const prevAggregated = await aggregateFromDailyStats(
    prisma,
    orgId,
    stationIds,
    stations,
    plans,
    prev.from,
    prev.to,
    filters
  );
  const previous =
    prevAggregated ??
    (await aggregateFromLiveSessions(prisma, orgId, stations, plans, prev.from, prev.to, filters));

  return {
    ...current,
    previousSummary: previous.summary,
  };
}
