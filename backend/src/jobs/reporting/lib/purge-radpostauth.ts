import type { PrismaClient } from '@/generated/prisma/client';
import { logger } from '@/logging/logger';
import { createArchiveBudget } from './archive-budget';

/** Hard-deletes FreeRADIUS post-auth rows older than retention. No archive table. */
export async function purgeRadpostauth(
  prisma: PrismaClient,
  retentionDays: number,
  batchSize: number
): Promise<number> {
  if (retentionDays <= 0) return 0;

  const cutoff = new Date(Date.now() - retentionDays * 86_400_000);
  let removed = 0;
  const budget = createArchiveBudget();

  while (budget.allow()) {
    const deleted = await prisma.$executeRaw`
      DELETE FROM radpostauth
      WHERE id IN (
        SELECT id
        FROM radpostauth
        WHERE authdate < ${cutoff}
        ORDER BY authdate
        LIMIT ${batchSize}
      )
    `;
    removed += deleted;
    if (deleted === 0) break;
  }

  if (budget.hitCap()) {
    logger.info('[ops-archive] radpostauth purge paused at batch cap; continues next run');
  }
  logger.info(`[ops-archive] radpostauth purged: ${removed}`);
  return removed;
}
