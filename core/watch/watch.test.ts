import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { LiveTelemetryPatch } from '@/lib/live-telemetry-types';
import { WatchEngine, metricValue, type WatchRule } from './engine';

/**
 * Sprint 6 watch engine — deterministic evaluation tests, plus a disk
 * persistence check. Rules fire on SUSTAINED conditions only and never
 * execute anything.
 */

const dataDir = path.join(os.tmpdir(), `cortex-watch-test-${process.pid}`);

function patchFor(cpu: number, ramUsedGb = 2, processCount = 100): LiveTelemetryPatch {
  return {
    schemaVersion: 1,
    tick: 1,
    collectedAtIso: new Date().toISOString(),
    intervalMs: 2000,
    platform: 'linux',
    processCount,
    metrics: {
      cpuPct: cpu, cpuTempC: 0, cpuFreqGhz: 0, cpuPowerWatts: 0,
      ramTotalGb: 8, ramUsedGb, ramCachedGb: 0, gpuPct: 0,
      gpuVramUsedGb: 0, gpuVramTotalGb: 0, gpuTempC: 0, fps: 0,
      diskTotalGb: 100, diskUsedGb: 50, diskReadMbps: 0, diskWriteMbps: 0,
      ssdHealthPct: 100, networkDownMbps: 0, networkUpMbps: 0,
    },
    processes: [],
    storageNodes: [],
    telemetryPoint: { label: 'Now', cpu, ram: 25, gpu: 0, disk: 50, networkMbps: 0 },
    coverage: { measured: [], unavailable: [], notes: [] },
  };
}

const cpuRule: WatchRule = {
  id: 'cpu-high',
  name: 'CPU sustained above 90%',
  metric: 'cpuPct',
  comparator: '>',
  threshold: 90,
  forTicks: 3,
  enabled: true,
  cooldownSec: 60,
};

test.after(() => {
  for (const suffix of ['', '-cooldown', '-disabled']) {
    rmSync(`${dataDir}${suffix}`, { recursive: true, force: true });
  }
});

test('a rule fires only after the sustained window, not on single spikes', () => {
  const engine = new WatchEngine({ dataDir });
  engine.upsertRule(cpuRule);
  const now = 1_000_000;

  // Spike then normal: must NOT fire.
  assert.equal(engine.evaluate(patchFor(95), now).length, 0);
  assert.equal(engine.evaluate(patchFor(95), now + 2000).length, 0);
  assert.equal(engine.evaluate(patchFor(20), now + 4000).length, 0);
  assert.equal(engine.recentFirings().length, 0);

  // Sustained 3 ticks: fires exactly once at the third.
  assert.equal(engine.evaluate(patchFor(95), now + 6000).length, 0);
  assert.equal(engine.evaluate(patchFor(95), now + 8000).length, 0);
  const fired = engine.evaluate(patchFor(95), now + 10_000);
  assert.equal(fired.length, 1);
  assert.equal(fired[0].ruleId, 'cpu-high');
  assert.equal(fired[0].value, 95);
  assert.ok(fired[0].firedAtIso);
});

test('cooldown suppresses re-firing; the sustained window re-arms', () => {
  const engine = new WatchEngine({ dataDir: `${dataDir}-cooldown` });
  engine.upsertRule({ ...cpuRule, cooldownSec: 10 });
  const now = 5_000_000;

  // Two ticks, then the third completes the sustained window and fires.
  for (let i = 0; i < 2; i += 1) engine.evaluate(patchFor(95), now + i * 2000);
  assert.equal(engine.evaluate(patchFor(95), now + 4000).length, 1);

  // Still within cooldown (10s since firing): fresh sustained window, no re-fire.
  for (let i = 0; i < 3; i += 1) engine.evaluate(patchFor(95), now + 6000 + i * 2000);
  assert.equal(engine.evaluate(patchFor(95), now + 12_000).length, 0);

  // Past cooldown with the condition held continuously: fires on the
  // first tick whose cooldown check passes (the window never dropped).
  const late = now + 20_000;
  assert.equal(engine.evaluate(patchFor(95), late).length, 1);
});

test('disabled rules evaluate to nothing', () => {
  const engine = new WatchEngine({ dataDir: `${dataDir}-disabled` });
  engine.upsertRule({ ...cpuRule, enabled: false });
  const now = 9_000_000;
  for (let i = 0; i < 6; i += 1) engine.evaluate(patchFor(99), now + i * 2000);
  assert.equal(engine.recentFirings().length, 0);
});

test('firings persist to the real disk file', () => {
  const engine = new WatchEngine({ dataDir });
  engine.upsertRule({ ...cpuRule, id: 'persist-check', forTicks: 1, cooldownSec: 0 });
  const fired = engine.evaluate(patchFor(95), 1_000);
  assert.equal(fired.length, 1);

  const file = path.join(dataDir, 'watch', 'firings.jsonl');
  assert.ok(existsSync(file), 'firings file must exist on disk');
  const lines = readFileSync(file, 'utf8').split('\n').filter((l) => l.trim());
  assert.ok(lines.length >= 1);
  assert.equal(JSON.parse(lines[lines.length - 1]).ruleId, 'persist-check');

  // A fresh engine reloads history from disk.
  const reloaded = new WatchEngine({ dataDir });
  assert.ok(reloaded.recentFirings().some((f) => f.ruleId === 'persist-check'));
});

test('ramPct derives from real total/used metrics', () => {
  assert.equal(metricValue(patchFor(0, 4), 'ramPct'), 50);
  assert.equal(metricValue(patchFor(0, 4, 120), 'processCount'), 120);
  assert.equal(metricValue(patchFor(0, 4), 'ramUsedGb'), 4);
});
