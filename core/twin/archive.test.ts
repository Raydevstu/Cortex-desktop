import test from 'node:test';
import assert from 'node:assert/strict';
import { appendFileSync, existsSync, mkdirSync, readFileSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { LiveTelemetryPatch } from '@/lib/live-telemetry-types';
import { TwinDiskArchive } from './archive';

/**
 * Sprint 1 disk archive — assertions are against the real filesystem.
 * "Archived" means: the JSONL file exists, has N lines, each line parses,
 * and readRange() returns the exact patches that were written.
 */

const baseDir = path.join(os.tmpdir(), `cortex-test-archive-${process.pid}`);

function makePatch(tick: number, iso: string): LiveTelemetryPatch {
  return {
    schemaVersion: 1,
    tick,
    collectedAtIso: iso,
    intervalMs: 2000,
    platform: 'linux',
    processCount: 10,
    metrics: {
      cpuPct: 1, cpuTempC: 0, cpuFreqGhz: 0, cpuPowerWatts: 0,
      ramTotalGb: 4, ramUsedGb: 1, ramCachedGb: 0, gpuPct: 0,
      gpuVramUsedGb: 0, gpuVramTotalGb: 0, gpuTempC: 0, fps: 0,
      diskTotalGb: 10, diskUsedGb: 5, diskReadMbps: 0, diskWriteMbps: 0,
      ssdHealthPct: 100, networkDownMbps: 0, networkUpMbps: 0,
    },
    processes: [],
    storageNodes: [],
    telemetryPoint: { label: 'Now', cpu: 1, ram: 25, gpu: 0, disk: 50, networkMbps: 0 },
    coverage: { measured: [], unavailable: [], notes: [] },
  };
}

test.after(() => {
  rmSync(baseDir, { recursive: true, force: true });
});

test('forceArchive writes one valid JSON line per patch to the day file on disk', () => {
  const dir = path.join(baseDir, 'a');
  const archive = new TwinDiskArchive({ dataDir: dir });
  archive.init();

  const p1 = makePatch(1, '2026-12-18T06:00:00.000Z');
  const p2 = makePatch(2, '2026-12-18T06:00:02.000Z');
  assert.equal(archive.forceArchive(p1), true);
  assert.equal(archive.forceArchive(p2), true);

  const dayFile = path.join(dir, 'twin', 'patches-2026-12-18.jsonl');
  assert.ok(existsSync(dayFile), 'day file must exist on disk');

  const lines = readFileSync(dayFile, 'utf8').split('\n').filter((l) => l.trim());
  assert.equal(lines.length, 2);
  assert.equal(JSON.parse(lines[0]).tick, 1);
  assert.equal(JSON.parse(lines[1]).tick, 2);

  const stats = archive.stats();
  assert.equal(stats.archivedPatches, 2);
  assert.equal(stats.days[0].lines, 2);
  assert.equal(stats.days[0].file, 'patches-2026-12-18.jsonl');
});

test('maybeArchive throttles to one write per 10s window on disk', () => {
  const dir = path.join(baseDir, 'b');
  const archive = new TwinDiskArchive({ dataDir: dir });
  archive.init();

  const t0 = 1_000_000;
  assert.equal(archive.maybeArchive(makePatch(1, '2026-12-18T06:00:00.000Z'), t0), true);
  // Within the throttle window: must be rejected.
  assert.equal(archive.maybeArchive(makePatch(2, '2026-12-18T06:00:02.000Z'), t0 + 5_000), false);
  const dayFile = path.join(dir, 'twin', 'patches-2026-12-18.jsonl');
  assert.equal(readFileSync(dayFile, 'utf8').split('\n').filter((l) => l.trim()).length, 1);
  // After the window: allowed again.
  assert.equal(archive.maybeArchive(makePatch(3, '2026-12-18T06:00:12.000Z'), t0 + 10_500), true);
  assert.equal(readFileSync(dayFile, 'utf8').split('\n').filter((l) => l.trim()).length, 2);
});

test('readRange round-trips exactly the patches in range and skips corrupt lines', () => {
  const dir = path.join(baseDir, 'c');
  const archive = new TwinDiskArchive({ dataDir: dir });
  archive.init();
  archive.forceArchive(makePatch(1, '2026-12-18T06:00:00.000Z'));
  archive.forceArchive(makePatch(2, '2026-12-18T06:00:10.000Z'));
  archive.forceArchive(makePatch(3, '2026-12-18T06:00:20.000Z'));

  // Inject a corrupt line the way a partial write would leave it.
  const dayFile = path.join(dir, 'twin', 'patches-2026-12-18.jsonl');
  appendFileSync(dayFile, '{"broken json');

  const since = new Date('2026-12-18T06:00:05.000Z').getTime();
  const until = new Date('2026-12-18T06:00:25.000Z').getTime();
  const patches = archive.readRange(since, until);
  assert.deepEqual(patches.map((p) => p.tick), [2, 3]);
});

test('retention pruning deletes expired day files from disk', () => {
  const dir = path.join(baseDir, 'd');
  const twinDir = path.join(dir, 'twin');
  mkdirSync(twinDir, { recursive: true });
  const oldFile = path.join(twinDir, 'patches-2026-12-01.jsonl');
  const freshFile = path.join(twinDir, 'patches-2026-12-18.jsonl');
  writeFileSync(oldFile, `${JSON.stringify(makePatch(1, '2026-12-01T06:00:00.000Z'))}\n`);
  writeFileSync(freshFile, `${JSON.stringify(makePatch(2, '2026-12-18T06:00:00.000Z'))}\n`);

  // Backdate the old file's mtime beyond the 7-day retention.
  const stale = new Date(Date.now() - 9 * 86_400_000);
  utimesSync(oldFile, stale, stale);

  const archive = new TwinDiskArchive({ dataDir: dir });
  archive.init();

  assert.equal(existsSync(oldFile), false);
  assert.equal(existsSync(freshFile), true);
});
