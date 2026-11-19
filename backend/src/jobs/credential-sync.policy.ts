/** Rows locked and updated in one credential-sync transaction. */
export const CREDENTIAL_SYNC_BATCH_SIZE = 200;

/** Caps one tick so a backlog cannot overlap the next 15-minute run. */
export const CREDENTIAL_SYNC_MAX_BATCHES = 20;

/** Asia/Yangon hour for the once-a-day closed-row repairs. */
export const HISTORICAL_REPAIR_HOUR = 4;

export function yangonDayKey(now: Date): string {
  return yangonParts(now).dayKey;
}

export function shouldRunHistoricalRepair(now: Date, lastDayKey: string | null): boolean {
  const { dayKey, hour } = yangonParts(now);
  return hour === HISTORICAL_REPAIR_HOUR && lastDayKey !== dayKey;
}

/**
 * Repeats `runBatch` until it updates nothing or the tick cap is reached.
 * A short batch means no further unlocked rows match.
 */
export async function runInBatches(runBatch: () => Promise<number>): Promise<number> {
  let total = 0;
  for (let batch = 0; batch < CREDENTIAL_SYNC_MAX_BATCHES; batch += 1) {
    const count = Number(await runBatch());
    if (!Number.isFinite(count) || count <= 0) break;
    total += count;
    if (count < CREDENTIAL_SYNC_BATCH_SIZE) break;
  }
  return total;
}

function yangonParts(now: Date): { dayKey: string; hour: number } {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: 'Asia/Yangon',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    hourCycle: 'h23',
  }).formatToParts(now);
  const value = (type: Intl.DateTimeFormatPartTypes) =>
    parts.find((part) => part.type === type)?.value ?? '';
  return {
    dayKey: `${value('year')}-${value('month')}-${value('day')}`,
    hour: Number(value('hour')),
  };
}
