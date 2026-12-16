import test from 'node:test';
import assert from 'node:assert/strict';
import type { TimelineMarkerCategory, TimelineSnapshot } from './cortex-types';
import {
  DEFAULT_CAPTURE_INTERVAL_MS,
  DEFAULT_RETENTION_TIERS,
  captureDue,
  downsample,
  pruneByRetention,
} from './twin-retention';

function makeSnapshot(
  id: string,
  timestampMs: number,
  markers: TimelineMarkerCategory[] = [],
  incidentCode?: string,
): TimelineSnapshot {
  return {
    id,
    timestampIso: new Date(timestampMs).toISOString(),
    timeLabel: '12:00 PM',
    cpu: 40,
    ram: 65,
    ramUsedGb: 20.8,
    gpu: 20,
    diskPct: 72,
    networkMbps: 50,
    fps: 144,
    cpuTempC: 58,
    activeProcessCount: 8,
    topProcessName: 'Visual Studio Code',
    topProcessRamGb: 4.1,
    healthScore: 80,
    note: 'Test snapshot',
    cause: 'Test snapshot',
    impactDuration: '1m',
    affectedApps: ['Visual Studio Code'],
    markers,
    source: 'simulated',
    correlatedEvents: [],
    ...(incidentCode ? { incidentCode } : {}),
  };
}

test('captureDue handles null, below-interval, exact boundary, and overdue timestamps', () => {
  const now = 1_700_000_000_000;
  assert.equal(captureDue(null, now, DEFAULT_CAPTURE_INTERVAL_MS), true);
  assert.equal(captureDue(now - 29_999, now, DEFAULT_CAPTURE_INTERVAL_MS), false);
  assert.equal(captureDue(now - 30_000, now, DEFAULT_CAPTURE_INTERVAL_MS), true);
  assert.equal(captureDue(now - 45_000, now, DEFAULT_CAPTURE_INTERVAL_MS), true);
});

test('downsample handles empty/single arrays and picks most severe frame per bucket with latest tie-break', () => {
  assert.deepEqual(downsample([], 60_000), []);
  const single = makeSnapshot('only', 1_000_000);
  assert.deepEqual(downsample([single], 60_000), [single]);

  const bucketStart = 600_000; // cleanly divisible by 60_000
  const plainEarly = makeSnapshot('b0-plain-early', bucketStart + 5_000);
  const plainLate = makeSnapshot('b0-plain-late', bucketStart + 25_000);
  const launchMid = makeSnapshot('b0-launch', bucketStart + 15_000, ['app_launch']);
  const leakEarly = makeSnapshot('b0-leak', bucketStart + 10_000, ['memory_leak']);

  // In bucket 0, memory_leak wins over app_launch and plain frames
  const nextBucket = bucketStart + 60_000;
  const tieEarly = makeSnapshot('b1-tie-early', nextBucket + 5_000, ['cpu_spike']);
  const tieLate = makeSnapshot('b1-tie-late', nextBucket + 40_000, ['cpu_spike']);

  const downsampled = downsample(
    [plainLate, leakEarly, plainEarly, launchMid, tieLate, tieEarly],
    60_000,
  );

  assert.equal(downsampled.length, 2);
  assert.equal(downsampled[0].id, 'b0-leak');
  assert.equal(downsampled[0].timestampIso, leakEarly.timestampIso);
  assert.equal(downsampled[1].id, 'b1-tie-late');
  assert.equal(downsampled[1].timestampIso, tieLate.timestampIso);
});

test('pruneByRetention applies 24h raw, 30d 5m-bucket, and 365d 1h-bucket tiers and drops >365d', () => {
  const now = Date.UTC(2026, 11, 16, 18, 0, 0);
  const HOUR = 60 * 60 * 1000;
  const DAY = 24 * HOUR;

  // Tier 1 (<24h, 30s buckets): two points in distinct 30s buckets
  const recentA = makeSnapshot('recent-a', now - 10 * 60_000);
  const recentB = makeSnapshot('recent-b', now - 9 * 60_000);

  // Tier 2 (24h..30d, 5m buckets): two points within same 5m window (aligned)
  const tier2BucketBase = Math.floor((now - 5 * DAY) / (5 * 60_000)) * (5 * 60_000);
  const midWeak = makeSnapshot('mid-weak', tier2BucketBase + 30_000);
  const midSevere = makeSnapshot('mid-severe', tier2BucketBase + 90_000, ['memory_leak'], 'INCIDENT #193');

  // Tier 3 (30d..365d, 1h buckets): two points in same 1h window
  const tier3BucketBase = Math.floor((now - 90 * DAY) / HOUR) * HOUR;
  const oldEarly = makeSnapshot('old-early', tier3BucketBase + 5 * 60_000);
  const oldLate = makeSnapshot('old-late', tier3BucketBase + 45 * 60_000);

  // Beyond 365d: dropped
  const expired = makeSnapshot('expired', now - 366 * DAY);

  const retained = pruneByRetention(
    [expired, oldLate, midWeak, recentB, oldEarly, midSevere, recentA],
    now,
    DEFAULT_RETENTION_TIERS,
  );

  assert.deepEqual(
    retained.map((s) => s.id),
    ['old-late', 'mid-severe', 'recent-a', 'recent-b'],
  );
});
