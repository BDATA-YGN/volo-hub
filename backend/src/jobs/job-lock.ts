let held = false;
const waiters: Array<() => void> = [];

/** One maintenance job at a time inside this process. */
export function tryAcquireJobLock(): boolean {
  if (held) return false;
  held = true;
  return true;
}

export function acquireJobLock(): Promise<void> {
  if (!held) {
    held = true;
    return Promise.resolve();
  }
  return new Promise((resolve) => {
    waiters.push(() => resolve());
  });
}

export function releaseJobLock(): void {
  const next = waiters.shift();
  if (next) {
    next();
    return;
  }
  held = false;
}

export function isJobLockHeld(): boolean {
  return held;
}
