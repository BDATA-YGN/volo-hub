import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  CREDENTIAL_SYNC_BATCH_SIZE,
  CREDENTIAL_SYNC_MAX_BATCHES,
  runInBatches,
  shouldRunHistoricalRepair,
  yangonDayKey,
} from './credential-sync.policy.ts';

const yangonFourAm = new Date('2026-11-07T21:30:00.000Z');
const yangonOnePm = new Date('2026-11-08T06:30:00.000Z');

test('historical session repairs run once during the 04:00 Yangon hour', () => {
  assert.equal(shouldRunHistoricalRepair(yangonFourAm, null), true);
  assert.equal(shouldRunHistoricalRepair(yangonFourAm, yangonDayKey(yangonFourAm)), false);
  assert.equal(shouldRunHistoricalRepair(yangonOnePm, null), false);
});

test('a tick updates at most 200 rows, 20 times', async () => {
  const counts = [200, 200, 50];
  let calls = 0;
  const total = await runInBatches(async () => counts[calls++] ?? 200);
  assert.equal(total, 450);
  assert.equal(calls, 3);
  assert.equal(CREDENTIAL_SYNC_BATCH_SIZE, 200);
  assert.equal(CREDENTIAL_SYNC_MAX_BATCHES, 20);
});

test('batching stops when no unlocked rows match', async () => {
  let calls = 0;
  const total = await runInBatches(async () => {
    calls += 1;
    return 0;
  });
  assert.equal(total, 0);
  assert.equal(calls, 1);
});

test('batching stops at the tick cap while rows remain', async () => {
  let calls = 0;
  const total = await runInBatches(async () => {
    calls += 1;
    return CREDENTIAL_SYNC_BATCH_SIZE;
  });
  assert.equal(calls, CREDENTIAL_SYNC_MAX_BATCHES);
  assert.equal(total, CREDENTIAL_SYNC_BATCH_SIZE * CREDENTIAL_SYNC_MAX_BATCHES);
});
