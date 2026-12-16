import test from 'node:test';
import assert from 'node:assert/strict';
import { createInitialCortexState } from './cortex-engine';
import {
  STORAGE_SCHEMA_VERSION,
  parsePersistedState,
  serializePersistedEnvelope,
} from './persistence';

test('persistence envelope round-trips a valid CortexState cleanly', () => {
  const initial = createInitialCortexState();
  const serialized = serializePersistedEnvelope(initial, '2026-12-16T16:00:00.000Z');
  const parsed = parsePersistedState(serialized);

  assert.ok(parsed);
  assert.equal(parsed.schemaVersion, STORAGE_SCHEMA_VERSION);
  assert.equal(parsed.savedAtIso, '2026-12-16T16:00:00.000Z');
  assert.deepEqual(parsed.state, initial);
});

test('persistence migrates legacy v4 bare CortexState without snapshot source into envelope', () => {
  const initial = createInitialCortexState();
  const legacyV4 = {
    ...initial,
    timelineSnapshots: initial.timelineSnapshots.map((snap) => {
      const { source: _omitted, ...rest } = snap;
      void _omitted;
      return rest;
    }),
  };

  const parsed = parsePersistedState(JSON.stringify(legacyV4));
  assert.ok(parsed);
  assert.equal(parsed.schemaVersion, STORAGE_SCHEMA_VERSION);
  assert.equal(parsed.state.timelineSnapshots.length, initial.timelineSnapshots.length);
  for (const snap of parsed.state.timelineSnapshots) {
    assert.equal(snap.source, 'simulated');
  }
});

test('persistence returns null on corrupt JSON', () => {
  const originalWarn = console.warn;
  const warnings: unknown[] = [];
  console.warn = (...args: unknown[]) => warnings.push(args);
  try {
    const parsed = parsePersistedState('{bad json');
    assert.equal(parsed, null);
    assert.ok(warnings.length > 0);
  } finally {
    console.warn = originalWarn;
  }
});

test('persistence rejects plausible JSON missing timeSeries', () => {
  const originalWarn = console.warn;
  console.warn = () => {};
  try {
    const initial = createInitialCortexState();
    const { timeSeries: _missing, ...withoutTimeSeries } = initial;
    void _missing;

    const parsed = parsePersistedState(JSON.stringify(withoutTimeSeries));
    assert.equal(parsed, null);
  } finally {
    console.warn = originalWarn;
  }
});

test('persistence rejects unknown future schemaVersion', () => {
  const originalWarn = console.warn;
  console.warn = () => {};
  try {
    const initial = createInitialCortexState();
    const futureEnvelope = {
      schemaVersion: STORAGE_SCHEMA_VERSION + 99,
      savedAtIso: '2026-12-16T16:00:00.000Z',
      state: initial,
    };

    const parsed = parsePersistedState(JSON.stringify(futureEnvelope));
    assert.equal(parsed, null);
  } finally {
    console.warn = originalWarn;
  }
});

test('persistence migrates state missing lastCaptureTs by defaulting it to null', () => {
  const initial = createInitialCortexState();
  const { lastCaptureTs: _omitted, ...withoutLastCaptureTs } = initial;
  void _omitted;

  const parsed = parsePersistedState(
    JSON.stringify({
      schemaVersion: STORAGE_SCHEMA_VERSION,
      savedAtIso: '2026-12-16T16:00:00.000Z',
      state: withoutLastCaptureTs,
    }),
  );

  assert.ok(parsed);
  assert.equal(parsed.state.lastCaptureTs, null);
});

test('persistence migrates legacy incidents missing key/detectedIso/lastSeenIso and state missing detection', () => {
  const initial = createInitialCortexState();
  const { detection: _omittedDetection, ...withoutDetection } = initial;
  void _omittedDetection;

  const legacyState = {
    ...withoutDetection,
    incidents: initial.incidents.map((inc) => {
      const {
        key: _k,
        detectedIso: _d,
        lastSeenIso: _l,
        breachStreak: _b,
        clearStreak: _c,
        ...legacyInc
      } = inc;
      void _k;
      void _d;
      void _l;
      void _b;
      void _c;
      return legacyInc;
    }),
  };

  const parsed = parsePersistedState(JSON.stringify(legacyState));
  assert.ok(parsed);
  assert.deepEqual(parsed.state.detection, {});
  assert.equal(parsed.state.incidents.length, initial.incidents.length);
  for (const inc of parsed.state.incidents) {
    assert.ok(inc.key.length > 0);
    assert.ok(inc.detectedIso.length > 0);
    assert.ok(inc.lastSeenIso.length > 0);
  }
  const inc193 = parsed.state.incidents.find((i) => i.id === 'inc-193')!;
  assert.equal(inc193.key, 'memory_leak:Code.exe');
});


