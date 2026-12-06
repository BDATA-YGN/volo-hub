import { Prisma } from '@/generated/prisma/client';

/**
 * Sessions for an org in a started_at window, limited to stations.
 * Branch 1 uses rs.org_id (indexable). Branch 2 is only rows whose session
 * org is not this org but whose credential org is. Same rows as
 * `rs.org_id = org OR c.org_id = org`, without scanning both sides as one OR.
 * `stationMatch` is `IN (...)` or `= $station`.
 */
export function scopedRadiusSessionsSql(
  orgId: string,
  periodFrom: Date,
  periodTo: Date,
  stationMatch: Prisma.Sql
): Prisma.Sql {
  return Prisma.sql`
    (
      SELECT
        COALESCE(rs.station_id, c.station_id) AS station_id,
        rs.credential_id,
        rs."totalBytes" AS total_bytes,
        COALESCE(rs."sessionTimeSec", 0) AS session_time_sec,
        rs.started_at
      FROM wf_radius_session rs
      LEFT JOIN wf_credential c ON c.id = rs.credential_id
      WHERE rs.org_id = ${orgId}
        AND rs.started_at >= ${periodFrom}
        AND rs.started_at <= ${periodTo}
        AND COALESCE(rs.station_id, c.station_id) ${stationMatch}
      UNION ALL
      SELECT
        COALESCE(rs.station_id, c.station_id),
        rs.credential_id,
        rs."totalBytes",
        COALESCE(rs."sessionTimeSec", 0),
        rs.started_at
      FROM wf_radius_session rs
      INNER JOIN wf_credential c
        ON c.id = rs.credential_id
        AND c.org_id = ${orgId}
      WHERE rs.org_id IS DISTINCT FROM ${orgId}
        AND rs.started_at >= ${periodFrom}
        AND rs.started_at <= ${periodTo}
        AND COALESCE(rs.station_id, c.station_id) ${stationMatch}
    )
  `;
}
