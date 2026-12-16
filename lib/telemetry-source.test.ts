import test from 'node:test';
import assert from 'node:assert/strict';
import { createInitialCortexState, tickLiveTelemetry } from './cortex-engine';
import {
  SimulatedTelemetrySource,
  activeTelemetrySource,
} from './telemetry-source';

test('activeTelemetrySource exposes simulated kind and honest label', () => {
  assert.equal(activeTelemetrySource.kind, 'simulated');
  assert.equal(activeTelemetrySource.label, 'Simulated demo telemetry');
  assert.ok(activeTelemetrySource instanceof SimulatedTelemetrySource);
});

test('SimulatedTelemetrySource.tick output matches tickLiveTelemetry for the same seed', () => {
  const state = createInitialCortexState();
  const viaSource = activeTelemetrySource.tick(state, 7);
  const direct = tickLiveTelemetry(state, 7);

  assert.deepEqual(viaSource, direct);
});
