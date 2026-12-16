import test from 'node:test';
import assert from 'node:assert/strict';
import { createInitialCortexState } from './cortex-engine';
import type { CortexState } from './cortex-types';
import {
  DEFAULT_DETECTION_CONFIG,
  detectIncidents,
  isIncidentConditionCleared,
  isProcessLeakTrending,
} from './incident-engine';

function buildCleanFixture(baseNow: number): CortexState {
  const base = createInitialCortexState(baseNow);
  const cleanProcesses = base.processes.map((proc) => ({
    ...proc,
    ramGb: 0.6,
    cpuPct: 3,
    diskIoMbps: 2,
    isLeakSuspected: false,
    optimized: false,
    memoryTrendGb: [0.6, 0.6, 0.6, 0.6],
  }));
  const latestSnap = {
    ...base.timelineSnapshots[base.timelineSnapshots.length - 1],
    id: 'tl-clean-latest',
    timestampIso: new Date(baseNow - 10_000).toISOString(),
    markers: ['app_launch' as const],
    ramUsedGb: 12.0,
    correlatedEvents: [
      {
        id: 'ev-clean',
        label: 'Baseline app launch',
        detail: 'Nominal workload',
        category: 'app_launch' as const,
        severity: 'Low' as const,
        timestampOffset: '10:00:00',
      },
    ],
  };

  return {
    ...base,
    metrics: {
      ...base.metrics,
      cpuPct: 32,
      ramUsedGb: 12.0,
      ramTotalGb: 32,
      diskUsedGb: 400,
      diskTotalGb: 1000,
    },
    processes: cleanProcesses,
    cleanupCandidates: base.cleanupCandidates.map((c) => ({ ...c, cleaned: true })),
    incidents: [],
    detection: {},
    timelineSnapshots: [latestSnap],
  };
}

function applyDetection(state: CortexState, res: ReturnType<typeof detectIncidents>): CortexState {
  return {
    ...state,
    incidents: res.incidents,
    processes: res.processes,
    detection: res.detection,
    activityLog:
      res.activity.length > 0
        ? [...res.activity, ...state.activityLog].slice(0, 12)
        : state.activityLog,
  };
}

test('single-tick threshold breach creates no incident', () => {
  const baseNow = Date.UTC(2026, 11, 16, 18, 0, 0);
  let state = buildCleanFixture(baseNow);
  state = {
    ...state,
    metrics: { ...state.metrics, cpuPct: 91 },
    processes: state.processes.map((p, idx) =>
      idx === 0 ? { ...p, cpuPct: 48 } : p,
    ),
  };

  const res = detectIncidents(state, baseNow);
  assert.equal(res.createdIds.length, 0);
  assert.equal(res.incidents.length, 0);
  assert.equal(
    res.detection[`cpu:${state.processes[0].executable}`]?.breachStreak,
    1,
  );
});

test('sustained breach without correlation creates no incident', () => {
  const baseNow = Date.UTC(2026, 11, 16, 18, 0, 0);
  const staleIso = new Date(baseNow - 10 * 60_000).toISOString();
  let state = buildCleanFixture(baseNow);
  state = {
    ...state,
    metrics: { ...state.metrics, cpuPct: 92 },
    processes: [],
    timelineSnapshots: [
      {
        ...state.timelineSnapshots[0],
        timestampIso: staleIso,
        markers: [],
        correlatedEvents: [],
      },
    ],
  };

  for (let i = 0; i < DEFAULT_DETECTION_CONFIG.sustainChecks + 1; i += 1) {
    const res = detectIncidents(state, baseNow + i * 2000);
    assert.equal(res.createdIds.length, 0);
    assert.equal(res.incidents.length, 0);
    state = applyDetection(state, res);
  }
  assert.equal(state.detection['cpu:system']?.breachStreak, 4);
});

test('sustained correlated breach creates incident, deduplicates on tick 4, and auto-resolves after clearChecks', () => {
  const baseNow = Date.UTC(2026, 11, 16, 18, 0, 0);
  let state = buildCleanFixture(baseNow);
  const topProc = state.processes[0];

  state = {
    ...state,
    metrics: { ...state.metrics, cpuPct: 90 },
    processes: state.processes.map((p) =>
      p.id === topProc.id ? { ...p, cpuPct: 52 } : p,
    ),
  };

  // Ticks 1..2: below sustainChecks
  for (let i = 0; i < 2; i += 1) {
    const res = detectIncidents(state, baseNow + i * 2000);
    assert.equal(res.createdIds.length, 0);
    state = applyDetection(state, res);
  }

  // Tick 3: crosses sustainChecks -> creates incident
  const tick3Now = baseNow + 4000;
  const res3 = detectIncidents(state, tick3Now);
  assert.equal(res3.createdIds.length, 1);
  assert.equal(res3.incidents.length, 1);
  const created = res3.incidents[0];
  assert.equal(created.key, `cpu:${topProc.executable}`);
  assert.match(created.id, /^inc-/);
  assert.match(created.incidentCode, /^INC-\d+$/);
  assert.equal(created.status, 'Monitoring');
  assert.equal(created.frameId, 'tl-clean-latest');
  assert.ok(created.rootCause.includes(topProc.executable));
  assert.ok(created.impactSummary.includes('90%'));
  assert.equal(res3.activity[0]?.actor, 'Cortex AI');
  state = applyDetection(state, res3);

  // Tick 4: continued breach deduplicates by key & updates lastSeenIso/duration
  const tick4Now = baseNow + 65_000;
  const res4 = detectIncidents(state, tick4Now);
  assert.equal(res4.createdIds.length, 0);
  assert.equal(res4.incidents.length, 1);
  assert.equal(res4.incidents[0].id, created.id);
  assert.equal(res4.incidents[0].lastSeenIso, new Date(tick4Now).toISOString());
  assert.equal(res4.incidents[0].duration, '1m');
  assert.equal(res4.incidents[0].breachStreak, 4);
  state = applyDetection(state, res4);

  // Clear condition: ticks 5..6 stay Monitoring (< clearChecks), tick 7 auto-resolves
  state = {
    ...state,
    metrics: { ...state.metrics, cpuPct: 40 },
    processes: state.processes.map((p) =>
      p.id === topProc.id ? { ...p, cpuPct: 6 } : p,
    ),
  };

  for (let i = 0; i < 2; i += 1) {
    const clearRes = detectIncidents(state, tick4Now + (i + 1) * 2000);
    assert.equal(clearRes.resolvedIds.length, 0);
    assert.equal(clearRes.incidents[0].status, 'Monitoring');
    state = applyDetection(state, clearRes);
  }

  const resolvedRes = detectIncidents(state, tick4Now + 6000);
  assert.deepEqual(resolvedRes.resolvedIds, [created.id]);
  assert.equal(resolvedRes.incidents[0].status, 'Resolved');
  assert.equal(resolvedRes.incidents[0].autoResolved, true);
  assert.equal(resolvedRes.activity[0]?.actor, 'Cortex AI');
  assert.match(resolvedRes.activity[0]?.summary ?? '', /Auto-resolved/);
});

test('dynamic leak-trend detection flags isLeakSuspected and resolves when slope clears', () => {
  const baseNow = Date.UTC(2026, 11, 16, 18, 0, 0);
  let state = buildCleanFixture(baseNow);
  const leakTarget = state.processes[1];

  // Process initially has isLeakSuspected: false, but memoryTrendGb grows >= 1.6x
  const leakingProc = {
    ...leakTarget,
    ramGb: 3.6,
    isLeakSuspected: false,
    memoryTrendGb: [1.5, 2.0, 2.8, 3.6],
  };
  assert.equal(isProcessLeakTrending(leakingProc), true);

  state = {
    ...state,
    processes: state.processes.map((p) =>
      p.id === leakTarget.id ? leakingProc : p,
    ),
  };

  let lastRes = detectIncidents(state, baseNow);
  assert.equal(lastRes.createdIds.length, 0);
  assert.equal(
    lastRes.processes.find((p) => p.id === leakTarget.id)?.isLeakSuspected,
    true,
  );
  state = applyDetection(state, lastRes);

  lastRes = detectIncidents(state, baseNow + 2000);
  assert.equal(lastRes.createdIds.length, 0);
  state = applyDetection(state, lastRes);

  lastRes = detectIncidents(state, baseNow + 4000);
  assert.equal(lastRes.createdIds.length, 1);
  const leakInc = lastRes.incidents[0];
  assert.equal(leakInc.key, `memory_leak:${leakTarget.executable}`);
  assert.deepEqual(leakInc.affectedProcesses, [leakTarget.executable]);
  assert.equal(isIncidentConditionCleared(leakInc, state), false);
  state = applyDetection(state, lastRes);

  // Stop the leak trend and confirm auto-resolve clears isLeakSuspected
  state = {
    ...state,
    processes: state.processes.map((p) =>
      p.id === leakTarget.id
        ? { ...p, ramGb: 1.4, memoryTrendGb: [1.5, 1.5, 1.4, 1.4] }
        : p,
    ),
  };
  assert.equal(isIncidentConditionCleared(leakInc, state), true);

  for (let i = 1; i <= 3; i += 1) {
    const res = detectIncidents(state, baseNow + 4000 + i * 2000);
    state = applyDetection(state, res);
  }

  assert.equal(state.incidents[0].status, 'Resolved');
  assert.equal(state.incidents[0].autoResolved, true);
  assert.equal(
    state.processes.find((p) => p.id === leakTarget.id)?.isLeakSuspected,
    false,
  );
});
