import { Prisma, type PrismaClient } from '@/generated/prisma/client';
import { logger } from '@/logging/logger';
import { endOfUtcDay, startOfUtcDay, utcDayBucket } from './dates';

/**
 * Rebuilds `rpt_daily_radius_usage_stat` for one app-timezone day from
 * `wf_radius_session` rows whose `startedAt` falls in that day.
 *
 * Bucket key matches the previous in-memory loop: org from the session or
 * the credential, station from the session or the credential, reseller and
 * plan from the credential. Sessions with no org on either side are skipped.
 */
export async function aggregateDailyRadiusForDate(
  prisma: PrismaClient,
  bucketDate: Date,
  orgIdFilter?: string
): Promise<number> {
  const dayStart = startOfUtcDay(bucketDate);
  const dayEnd = endOfUtcDay(bucketDate);
  const bucket = utcDayBucket(bucketDate);
  const orgSql = orgIdFilter
    ? Prisma.sql`AND rs.org_id = ${orgIdFilter}`
    : Prisma.empty;

  const buckets = await prisma.$transaction(async (tx) => {
    await tx.dailyRadiusUsageStat.deleteMany({
      where: {
        ...(orgIdFilter ? { orgId: orgIdFilter } : {}),
        date: { gte: dayStart, lte: dayEnd },
      },
    });

    return tx.$executeRaw`
      INSERT INTO rpt_daily_radius_usage_stat (
        id,
        org_id,
        date,
        station_id,
        reseller_id,
        plan_id,
        sessions_count,
        unique_credentials,
        total_input_bytes,
        total_output_bytes,
        total_bytes,
        total_session_time_sec,
        created_at,
        updated_at
      )
      SELECT
        gen_random_uuid(),
        COALESCE(rs.org_id, c.org_id),
        ${bucket},
        COALESCE(rs.station_id, c.station_id),
        c.reseller_id,
        c.plan_id,
        COUNT(*)::int,
        COUNT(DISTINCT rs.credential_id)::int,
        COALESCE(SUM(COALESCE(rs."inputBytes", 0)), 0),
        COALESCE(SUM(COALESCE(rs."outputBytes", 0)), 0),
        COALESCE(SUM(COALESCE(rs."totalBytes", 0)), 0),
        COALESCE(SUM(COALESCE(rs."sessionTimeSec", 0)), 0)::int,
        CURRENT_TIMESTAMP,
        CURRENT_TIMESTAMP
      FROM wf_radius_session rs
      LEFT JOIN wf_credential c ON c.id = rs.credential_id
      WHERE rs.started_at >= ${dayStart}
        AND rs.started_at <= ${dayEnd}
        AND COALESCE(rs.org_id, c.org_id) IS NOT NULL
        ${orgSql}
      GROUP BY 2, 4, 5, 6
    `;
  });

  logger.info(
    `[reporting] daily radius ${bucket.toISOString()}: ${Number(buckets)} buckets`
  );
  return Number(buckets);
}
