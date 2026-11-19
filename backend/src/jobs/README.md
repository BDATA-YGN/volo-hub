# Cron jobs

Scheduled background tasks that run inside the API process.

Bootstrapped from `server.ts` after the database, services, and HTTP listeners
are ready (`initializeCronJobs()` → `startAllJobs()`).

## Current jobs

| Job | Default schedule | Purpose |
|-----|------------------|---------|
| `log-cleanup` | `20 3 * * *` daily | Purges expired audit and login logs, one table at a time |
| `credential-sync` | `*/15 * * * *` every 15 min | Closes stale RADIUS sessions (1h idle); marks tokens `CONSUMED` / `EXPIRED`; refreshes `timeRemainingSec` |
| `reporting-aggregate` | `40 * * * *` hourly | Rebuilds today's `rpt_daily_*` stats |
| `reporting-aggregate` | `50 5 * * *` daily | Catches up older days that still need a rebuild |
| `reporting-aggregate` | `10 2 1 * *` monthly | Rolls daily → monthly → yearly sales stats |
| `ops-archive` | `10 5 * * *` daily | Archives/purges operational tables (see below) |

A stored cron that an admin set to something other than the previous default is kept. Each maintenance job takes a process-wide turn, and each archive or purge step stops after 20 batches and continues the next night. The boot credential-sync runs 90 seconds after startup.

All schedules and retention values are configurable via **App Settings** (`ops` category).

## Operational vs reporting tables

| Layer | Tables | Strategy |
|-------|--------|----------|
| **Operational (hot)** | `wf_credential`, `wf_captive_portal_session`, `wf_radius_session`, `wf_sale_order`, `wf_sale_item`, `wf_payment` | Archive or purge by entity policy |
| **Reporting (aggregated)** | `rpt_daily_sales_stat`, `rpt_daily_radius_usage_stat`, `rpt_monthly_sales_stat`, `rpt_yearly_sales_stat` | Rebuilt by aggregate job; daily rows purged after ~3 years (no archive) |

## Operational retention policy (defaults)

| Entity | Hot retention | Archive | Notes |
|--------|---------------|---------|-------|
| **Credential** | Until terminal + **7 days** | `wf_credential_archive` ~7 yr | Only `EXPIRED`, `CONSUMED`, `REVOKED`; skips if RADIUS session still active |
| **CaptivePortalSession** | **14 days** | None (purge) | Short-lived NAS redirect state |
| **RadiusSession** | **30 days** (stopped) | `wf_radius_session_archive` ~2 yr | Largest growth table |
| **SaleOrder** (closed) | **180 days** | `wf_sale_order_archive` ~7 yr | Items + payments embedded in JSON payload |
| **SaleOrder** (DRAFT) | **30 days** | None (purge) | Abandoned drafts |
| **Daily stats** | **1095 days** | None (purge) | Monthly/yearly rollups kept longer |

## Archive execution order

Each `ops-archive` tick runs in dependency order:

1. Archive stopped RADIUS sessions
2. Purge captive portal sessions
3. Archive terminal credentials
4. Archive closed sale orders; purge old drafts
5. Purge old daily stat rows (reporting layer)
6. Purge expired rows from archive tables

## Manual run (development)

```ts
import {
  runReportingAggregateTick,
  runReportingRollupTick,
  runOpsArchiveTick,
  runCredentialSyncTick,
} from '@/jobs';

await runCredentialSyncTick();
await runReportingAggregateTick();
await runReportingRollupTick();
await runOpsArchiveTick();
```

After schema changes, run `yarn prisma:migrate` to apply archive tables.
