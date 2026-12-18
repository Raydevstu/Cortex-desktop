import test from 'node:test';
import assert from 'node:assert/strict';
import { collectLiveTelemetry } from '../telemetry/collector';
import type { LiveTelemetryPatch } from '@/lib/live-telemetry-types';
import { diffPatches } from './whatchanged';

/**
 * Sprint 1 What-Changed — arithmetic assertions on synthetic patches, plus a
 * live integration test that diffs two REAL collections from the running OS.
 */

function syntheticPatch(
  tick: number,
  metrics: Partial<LiveTelemetryPatch['metrics']>,
  processes: Array<{ pid: number; name: string; ramGb: number }>,
): LiveTelemetryPatch {
  return {
    schemaVersion: 1,
    tick,
    collectedAtIso: new Date(Date.UTC(2026, 11, 18, 6, 0, 0) + tick * 2000).toISOString(),
    intervalMs: 2000,
    platform: 'linux',
    processCount: processes.length + 40,
    metrics: {
      cpuPct: 10, cpuTempC: 0, cpuFreqGhz: 0, cpuPowerWatts: 0,
      ramTotalGb: 16, ramUsedGb: 8, ramCachedGb: 2, gpuPct: 0,
      gpuVramUsedGb: 0, gpuVramTotalGb: 0, gpuTempC: 0, fps: 0,
      diskTotalGb: 500, diskUsedGb: 300, diskReadMbps: 0, diskWriteMbps: 0,
      ssdHealthPct: 100, networkDownMbps: 0, networkUpMbps: 0,
      ...metrics,
    },
    processes: processes.map((p) => ({
      id: `p-${p.pid}`,
      name: p.name,
      executable: p.name,
      ramGb: p.ramGb,
      cpuPct: 0,
      diskIoMbps: 0,
      networkMbps: 0,
      startupEffectSec: 0,
      energyImpact: 'Low',
      childrenCount: 0,
      children: [],
      aiCause: '',
      impact: 'Low',
      recommendation: '',
      estimatedSavingsGb: 0,
      estimatedCpuReliefPct: 0,
      isLeakSuspected: false,
      memoryTrendGb: [],
      optimized: false,
    })),
    storageNodes: [],
    telemetryPoint: { label: 'Now', cpu: 0, ram: 0, gpu: 0, disk: 0, networkMbps: 0 },
    coverage: { measured: [], unavailable: [], notes: [] },
  };
}

test('diffPatches computes metric deltas with correct signed arithmetic', () => {
  const prev = syntheticPatch(1, { cpuPct: 20.5, ramUsedGb: 8.2 }, [
    { pid: 100, name: 'alpha', ramGb: 1.5 },
    { pid: 101, name: 'beta', ramGb: 0.5 },
  ]);
  const cur = syntheticPatch(2, { cpuPct: 30.1, ramUsedGb: 7.9 }, [
    { pid: 100, name: 'alpha', ramGb: 2.0 },
    { pid: 102, name: 'gamma', ramGb: 0.4 },
  ]);
  const diff = diffPatches(prev, cur);

  const cpu = diff.metricDeltas.find((d) => d.metric === 'cpuPct')!;
  assert.equal(cpu.from, 20.5);
  assert.equal(cpu.to, 30.1);
  assert.ok(Math.abs(cpu.delta - 9.6) < 0.11, `cpu delta was ${cpu.delta}`);

  const ram = diff.metricDeltas.find((d) => d.metric === 'ramUsedGb')!;
  assert.ok(Math.abs(ram.delta - -0.3) < 0.11, `ram delta was ${ram.delta}`);
});

test('diffPatches new/exited process lists come from pid set algebra', () => {
  const prev = syntheticPatch(1, {}, [
    { pid: 100, name: 'alpha', ramGb: 1 },
    { pid: 101, name: 'beta', ramGb: 1 },
  ]);
  const cur = syntheticPatch(2, {}, [
    { pid: 100, name: 'alpha', ramGb: 1 },
    { pid: 102, name: 'gamma', ramGb: 1 },
  ]);
  const diff = diffPatches(prev, cur);
  assert.deepEqual(diff.newProcessNames, ['gamma (pid 102)']);
  assert.deepEqual(diff.exitedProcessNames, ['beta (pid 101)']);
});

test('diffPatches topRamMovers sorts by absolute delta and filters sub-threshold noise', () => {
  const prev = syntheticPatch(1, {}, [
    { pid: 1, name: 'big', ramGb: 2.0 },
    { pid: 2, name: 'small', ramGb: 0.5 },
    { pid: 3, name: 'stable', ramGb: 1.0 },
  ]);
  const cur = syntheticPatch(2, {}, [
    { pid: 1, name: 'big', ramGb: 3.5 },
    { pid: 2, name: 'small', ramGb: 0.55 },
    { pid: 3, name: 'stable', ramGb: 1.0 },
  ]);
  const diff = diffPatches(prev, cur);
  // big: +1.5 GB, small: +0.05 GB (exactly at threshold, included), stable: filtered.
  assert.deepEqual(diff.topRamMovers.map((m) => m.name), ['big', 'small']);
  const big = diff.topRamMovers.find((m) => m.name === 'big')!;
  assert.equal(big.fromGb, 2.0);
  assert.equal(big.toGb, 3.5);
  assert.equal(diff.topRamMovers.find((m) => m.name === 'stable'), undefined);
});

test('diffPatches on two REAL collections yields a diff consistent with the collected values', async () => {
  const prev = await collectLiveTelemetry({ tick: 1, intervalMs: 2000 });
  await new Promise((r) => setTimeout(r, 1100));
  const cur = await collectLiveTelemetry({ tick: 2, intervalMs: 2000 });

  const diff = diffPatches(prev, cur);
  assert.equal(diff.sinceIso, prev.collectedAtIso);
  assert.equal(diff.untilIso, cur.collectedAtIso);
  // Real process counts from the OS (ps-based), sanity-ranged.
  assert.ok(prev.processCount > 5, `real processCount expected, got ${prev.processCount}`);
  assert.ok(cur.processCount > 5);
  // Every delta matches the real collected values.
  for (const delta of diff.metricDeltas) {
    const key = delta.metric as keyof typeof prev.metrics;
    assert.equal(delta.from, prev.metrics[key]);
    assert.equal(delta.to, cur.metrics[key]);
  }
});
