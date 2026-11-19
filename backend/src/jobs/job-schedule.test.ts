import assert from 'node:assert/strict';
import { test } from 'node:test';
import { resolveJobCron, resolveJobNumber } from './job-schedule.ts';
import { createArchiveBudget } from './reporting/lib/archive-budget.ts';
import {
  acquireJobLock,
  isJobLockHeld,
  releaseJobLock,
  tryAcquireJobLock,
} from './job-lock.ts';

test('an empty or previous default cron uses the new schedule', () => {
  assert.equal(resolveJobCron(undefined, '40 * * * *', '15 * * * *'), '40 * * * *');
  assert.equal(resolveJobCron('  ', '40 * * * *', '15 * * * *'), '40 * * * *');
  assert.equal(resolveJobCron('15 * * * *', '40 * * * *', '15 * * * *'), '40 * * * *');
  assert.equal(resolveJobCron('5 * * * *', '40 * * * *', '15 * * * *'), '5 * * * *');
});

test('a custom lookback stays and the old default of 3 becomes 1', () => {
  assert.equal(resolveJobNumber(undefined, 1, 3), 1);
  assert.equal(resolveJobNumber('3', 1, 3), 1);
  assert.equal(resolveJobNumber('7', 1, 3), 7);
  assert.equal(resolveJobNumber('nope', 1, 3), 1);
});

test('an archive step stops after its batch cap and continues next run', () => {
  const budget = createArchiveBudget(2);
  assert.equal(budget.allow(), true);
  assert.equal(budget.hitCap(), false);
  assert.equal(budget.allow(), true);
  assert.equal(budget.allow(), false);
  assert.equal(budget.hitCap(), true);
});

test('one maintenance job holds the lock until it finishes', async () => {
  assert.equal(isJobLockHeld(), false);
  assert.equal(tryAcquireJobLock(), true);
  assert.equal(tryAcquireJobLock(), false);

  let entered = false;
  const waiting = acquireJobLock().then(() => {
    entered = true;
  });
  await Promise.resolve();
  assert.equal(entered, false);

  releaseJobLock();
  await waiting;
  assert.equal(entered, true);
  assert.equal(isJobLockHeld(), true);
  releaseJobLock();
  assert.equal(isJobLockHeld(), false);
});
