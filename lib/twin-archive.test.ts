import test from 'node:test';
import assert from 'node:assert/strict';
import type { TimelineMarkerCategory, TimelineSnapshot } from './cortex-types';
import { InMemoryTwinArchive, createTwinArchive } from './twin-archive';
import { DEFAULT_RETENTION_TIERS } from './twin-retention';

function makeSnapshot(
  id: string,
  timestampMs: number,
  markers: TimelineMarkerCategory[] = [],
  cpu = 40,
): TimelineSnapshot {
  return {
    id,
    timestampIso: new Date(timestampMs).toISOString(),
    timeLabel: '12:00 PM',
    cpu,
    ram: 64,
    ramUsedGb: 20.4,
    gpu: 22,
    diskPct: 72,
    networkMbps: 55,
    fps: 144,
    cpuTempC: 57,
    activeProcessCount: 8,
    topProcessName: 'Visual Studio Code',
    topProcessRamGb: 4.1,
    healthScore: 82,
    note: 'Archive test frame',
    cause: 'Archive test frame',
    impactDuration: '1m',
    affectedApps: ['Visual Studio Code'],
    markers,
    source: 'simulated',
    correlatedEvents: [],
  };
}

test('InMemoryTwinArchive supports idempotent append, appendMany, latestN, and ISO range queries', async () => {
  const archive = new InMemoryTwinArchive();
  const t0 = Date.UTC(2026, 11, 16, 10, 0, 0);

  const f1 = makeSnapshot('f1', t0, [], 30);
  const f2 = makeSnapshot('f2', t0 + 60_000, ['app_launch'], 45);
  const f3 = makeSnapshot('f3', t0 + 120_000, ['memory_leak'], 60);
  const f2Updated = makeSnapshot('f2', t0 + 60_000, ['cpu_spike'], 88);

  await archive.append(f1);
  await archive.appendMany([f3, f2]);
  await archive.append(f2Updated); // idempotent overwrite by id

  assert.equal(await archive.count(), 3);

  const latest2 = await archive.latestN(2);
  assert.deepEqual(
    latest2.map((s) => s.id),
    ['f2', 'f3'],
  );
  assert.equal(latest2[0].cpu, 88);

  const slice = await archive.range(
    new Date(t0 + 30_000).toISOString(),
    new Date(t0 + 120_000).toISOString(),
  );
  assert.deepEqual(
    slice.map((s) => s.id),
    ['f2', 'f3'],
  );
});

test('InMemoryTwinArchive enforces oldest-first capacity cap and prunes via retention tiers', async () => {
  const cappedArchive = new InMemoryTwinArchive(3);
  const t0 = Date.UTC(2026, 11, 16, 10, 0, 0);

  await cappedArchive.appendMany([
    makeSnapshot('a', t0),
    makeSnapshot('b', t0 + 30_000),
    makeSnapshot('c', t0 + 60_000),
    makeSnapshot('d', t0 + 90_000),
  ]);

  assert.equal(await cappedArchive.count(), 3);
  const remaining = await cappedArchive.latestN(10);
  assert.deepEqual(
    remaining.map((s) => s.id),
    ['b', 'c', 'd'],
  );

  // Retention prune test: 2 frames in same 5m tier-2 bucket + 1 expired frame (>365d) + 1 fresh frame
  const archive = new InMemoryTwinArchive();
  const now = Date.UTC(2026, 11, 16, 18, 0, 0);
  const DAY = 24 * 60 * 60 * 1000;
  const tier2Base = Math.floor((now - 3 * DAY) / (5 * 60_000)) * (5 * 60_000);

  await archive.appendMany([
    makeSnapshot('expired', now - 400 * DAY),
    makeSnapshot('t2-a', tier2Base + 10_000),
    makeSnapshot('t2-b', tier2Base + 40_000, ['memory_leak']),
    makeSnapshot('fresh', now - 60_000),
  ]);

  const removed = await archive.prune(now, DEFAULT_RETENTION_TIERS);
  assert.equal(removed, 2);
  assert.equal(await archive.count(), 2);
  const afterPrune = await archive.latestN(10);
  assert.deepEqual(
    afterPrune.map((s) => s.id),
    ['t2-b', 'fresh'],
  );
});

test('createTwinArchive returns a functional archive in non-browser runtime', async () => {
  const archive = createTwinArchive();
  assert.deepEqual(await archive.stats(), { count: 0 });

  const t1 = Date.UTC(2026, 11, 16, 12, 0, 0);
  const t2 = Date.UTC(2026, 11, 16, 12, 5, 0);
  await archive.append(makeSnapshot('bun-check-1', t1));
  await archive.append(makeSnapshot('bun-check-2', t2));

  assert.equal(await archive.count(), 2);
  assert.deepEqual(await archive.stats(), {
    count: 2,
    oldestIso: new Date(t1).toISOString(),
    newestIso: new Date(t2).toISOString(),
  });
});

