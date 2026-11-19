/** Each archive/purge step stops after this many batches and continues next run. */
export const OPS_ARCHIVE_MAX_BATCHES = 20;

export function createArchiveBudget(maxBatches = OPS_ARCHIVE_MAX_BATCHES): {
  allow: () => boolean;
  hitCap: () => boolean;
} {
  let used = 0;
  let capped = false;
  return {
    allow() {
      if (used >= maxBatches) {
        capped = true;
        return false;
      }
      used += 1;
      return true;
    },
    hitCap() {
      return capped;
    },
  };
}
