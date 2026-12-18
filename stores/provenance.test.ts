import test from 'node:test';
import assert from 'node:assert/strict';
import { useCortexStore } from './cortexStore';

/**
 * Provenance contract (Sprint 8):
 * - simulated mode: demo-engine entries are tagged 'demo';
 * - live mode: demo-only actions are REFUSED (honest rejection entry,
 *   provenance 'real') instead of fabricating "action executed" entries;
 * - real bridge outcomes are logged with provenance 'real'.
 */

function freshStore(): ReturnType<typeof useCortexStore.getState> {
  useCortexStore.getState().resetBaseline();
  return useCortexStore.getState();
}

test('simulated mode: optimizeAll writes demo-provenance activity entries', () => {
  const store = freshStore();
  useCortexStore.getState().setTelemetryKind('simulated');
  const before = useCortexStore.getState().cortex.activityLog.length;
  store.optimizeAll();
  const log = useCortexStore.getState().cortex.activityLog;
  assert.ok(log.length > before, 'entries were appended');
  const appended = log.slice(0, log.length - before);
  assert.ok(appended.length > 0);
  for (const entry of appended) {
    assert.equal(entry.provenance, 'demo');
  }
});

test('live mode: optimizeAll is refused, never fabricated as executed', () => {
  freshStore();
  useCortexStore.getState().setTelemetryKind('live');
  const before = useCortexStore.getState().cortex.activityLog.length;
  useCortexStore.getState().optimizeAll();
  const log = useCortexStore.getState().cortex.activityLog;
  assert.equal(log.length, before + 1);
  // The NEW entry is an honest, real rejection — not a fabricated success.
  const entry = log[0];
  assert.equal(entry.provenance, 'real');
  assert.match(entry.summary, /Rejected/i);
  assert.match(entry.outcome, /demo-only/i);
  // Seed/sim entries stay tagged 'demo' so the live view hides them.
  const seedEntries = log.slice(1);
  assert.ok(
    seedEntries.every((e) => e.provenance === 'demo'),
    'pre-existing sim entries must carry the demo tag',
  );
});

test('live mode: cleanStorage, organizeDesktop and triggerRule all refuse honestly', () => {
  freshStore();
  useCortexStore.getState().setTelemetryKind('live');
  useCortexStore.getState().cleanStorage();
  useCortexStore.getState().organizeDesktop();
  useCortexStore.getState().triggerRule('rule-1');
  const log = useCortexStore.getState().cortex.activityLog;
  assert.ok(log.length >= 3);
  for (const entry of log.slice(0, 3)) {
    assert.equal(entry.provenance, 'real');
    assert.match(entry.outcome, /demo-only/i);
  }
});

test('live mode: sim process ids cannot be "optimized"', () => {
  freshStore();
  useCortexStore.getState().setTelemetryKind('live');
  useCortexStore.getState().optimizeProcess('chrome');
  const entry = useCortexStore.getState().cortex.activityLog[0];
  assert.equal(entry.provenance, 'real');
  assert.match(entry.outcome, /demo-only process id/i);
});

test('recordBridgeOutcome logs verified executions as real Execution Bridge events', () => {
  freshStore();
  useCortexStore.getState().recordBridgeOutcome('process.kill', 'pid 4242', {
    status: 'verified',
  });
  const entry = useCortexStore.getState().cortex.activityLog[0];
  assert.equal(entry.actor, 'Execution Bridge');
  assert.equal(entry.provenance, 'real');
  assert.match(entry.summary, /Executed process\.kill/);
  assert.match(entry.outcome, /verified/);
});

test('recordBridgeOutcome logs failures without claiming execution', () => {
  freshStore();
  useCortexStore.getState().recordBridgeOutcome('process.kill', 'pid 4242', {
    status: 'refused',
    reason: 'cloud profile: risk tier 2 actions are hard-disabled',
  });
  const entry = useCortexStore.getState().cortex.activityLog[0];
  assert.equal(entry.provenance, 'real');
  assert.match(entry.summary, /did not execute/i);
  assert.match(entry.outcome, /cloud profile/);
});

test('live mode stores when the session switched to live telemetry', () => {
  freshStore();
  useCortexStore.getState().setTelemetryKind('live');
  const { liveSinceMs, telemetryKind } = useCortexStore.getState();
  assert.equal(telemetryKind, 'live');
  assert.ok(liveSinceMs !== null);
  assert.ok(Math.abs(Date.now() - (liveSinceMs as number)) < 5_000);
  useCortexStore.getState().setTelemetryKind('simulated');
  assert.equal(useCortexStore.getState().telemetryKind, 'simulated');
});
