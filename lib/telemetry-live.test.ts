import test from 'node:test';
import assert from 'node:assert/strict';
import { createInitialCortexState } from './cortex-engine';
import {
  LiveTelemetrySource,
  getActiveTelemetrySource,
  setActiveTelemetrySource,
} from './telemetry-source';
import type { LiveTelemetryPatch } from './live-telemetry-types';
import type { CortexState } from './cortex-types';

function fixturePatch(): LiveTelemetryPatch {
  const base = createInitialCortexState(Date.UTC(2026, 11, 16));
  return {
    schemaVersion: 1,
    tick: 3,
    collectedAtIso: new Date(0).toISOString(),
    intervalMs: 2000,
    platform: 'test',
    processCount: 5,
    metrics: { ...base.metrics, cpuPct: 51.7 },
    processes: [{ ...base.processes[0], id: 'p-999', ramGb: 2.5, cpuPct: 51.7 }],
    storageNodes: [],
    telemetryPoint: { label: 'Now', cpu: 51.7, ram: 40, gpu: 0, disk: 50, networkMbps: 12 },
    coverage: { measured: ['cpuPct'], unavailable: [], notes: [] },
  };
}

test('LiveTelemetrySource.tick returns state untouched before any patch arrives', () => {
  const state: CortexState = createInitialCortexState(Date.UTC(2026, 11, 16));
  const source = new LiveTelemetrySource();

  const result = source.tick(state, 1);
  assert.equal(result, state, 'no patch yet — must not fabricate data');
  assert.equal(source.lastPatch(), null);
});

test('LiveTelemetrySource.tick projects the freshest patch', () => {
  const state: CortexState = createInitialCortexState(Date.UTC(2026, 11, 16));
  const source = new LiveTelemetrySource();
  const patch = fixturePatch();

  source.applyPatch(patch);
  const result = source.tick(state, 1);

  assert.notEqual(result, state);
  assert.equal(result.metrics.cpuPct, 51.7);
  assert.equal(result.processes[0].id, 'p-999');
  assert.equal(source.lastPatch()?.tick, 3);
  assert.equal(source.lastPatchAgeMs() !== null, true);

  // Non-telemetry slices are preserved for the downstream pipeline.
  assert.deepEqual(result.incidents, state.incidents);
  assert.deepEqual(result.automationRules, state.automationRules);
  assert.equal(result.timeSeries['1m'].length, state.timeSeries['1m'].length);
  assert.equal(result.timeSeries['1m'][result.timeSeries['1m'].length - 1].label, 'Now');
});

test('repeated ticks with the same patch are idempotent (no duplicate points)', () => {
  const state: CortexState = createInitialCortexState(Date.UTC(2026, 11, 16));
  const source = new LiveTelemetrySource();
  source.applyPatch(fixturePatch());

  const first = source.tick(state, 1);
  const seriesLength = first.timeSeries['1m'].length;
  const second = source.tick(first, 2);

  assert.equal(second, first, 'same patch tick must return state unchanged');
  assert.equal(second.timeSeries['1m'].length, seriesLength);
});

test('a new patch drives a new projection and appends exactly one point', () => {
  const state: CortexState = createInitialCortexState(Date.UTC(2026, 11, 16));
  const source = new LiveTelemetrySource();

  source.applyPatch(fixturePatch());
  const afterFirst = source.tick(state, 1);
  const len1 = afterFirst.timeSeries['1m'].length;
  const firstPoint = afterFirst.timeSeries['1m'][len1 - 1];

  source.applyPatch({
    ...fixturePatch(),
    tick: 4,
    metrics: { ...fixturePatch().metrics, cpuPct: 77.7 },
    telemetryPoint: { ...fixturePatch().telemetryPoint, cpu: 77.7 },
  });
  const afterSecond = source.tick(afterFirst, 2);
  const len2 = afterSecond.timeSeries['1m'].length;

  assert.equal(len2, len1, 'series length must stay stable');
  assert.notEqual(
    afterSecond.timeSeries['1m'][len2 - 1].cpu,
    firstPoint.cpu,
    'new patch must append a new point',
  );
  assert.equal(afterSecond.timeSeries['1m'][0].label, `-${(len2 - 1) * 5}s`);
});

test('optimized markers carry across patches by process id', () => {
  const state: CortexState = createInitialCortexState(Date.UTC(2026, 11, 16));
  const source = new LiveTelemetrySource();
  const patch = fixturePatch();

  source.applyPatch(patch);
  const first = source.tick(state, 1);
  const marked: CortexState = {
    ...first,
    processes: first.processes.map((p) => ({ ...p, optimized: true })),
  };

  source.applyPatch({ ...patch, tick: 4 });
  const next = source.tick(marked, 2);
  assert.equal(next.processes[0].optimized, true, 'marker must survive re-listing');
});

test('setActiveTelemetrySource swaps the active seam; default stays simulated', () => {
  // Default must stay simulated (demo safety + backwards compatibility).
  assert.equal(getActiveTelemetrySource().kind, 'simulated');

  setActiveTelemetrySource('live');
  assert.equal(getActiveTelemetrySource().kind, 'live');

  setActiveTelemetrySource('simulated');
  assert.equal(getActiveTelemetrySource().kind, 'simulated');
});
