import test from 'node:test';
import assert from 'node:assert/strict';
import {
  applyGoalMode,
  buildDvrChartSeries,
  captureTwinSnapshot,
  cleanSelectedStorage,
  compareTwinSnapshots,
  computeBootTimeSummary,
  computeCommandInsightSummary,
  computeDigitalTwinStatus,
  computeHealthBreakdown,
  computePredictedDiskDays,
  computeRamForecast,
  computeReclaimableStorageGb,
  computeRootCauseInsightReport,
  computeSystemDecisions,
  computeWhatChangedSummary,
  createInitialCortexState,
  deriveDvrIncidentWindows,
  evaluateProcessRisk,
  filterSnapshotsByMarker,
  LIVE_TWIN_RING_CAPACITY,
  SSR_SEED_ANCHOR_MS,
  optimizeAllBottlenecks,
  optimizeProcessById,
  organizeDesktopWorkspace,
  resolveDvrFrameIndex,
  tickLiveTelemetry,
  toggleStartupApp,
  triggerAutomationRule,
  updateProcessChildNode,
} from './cortex-engine';
import {
  deriveDvrMode,
  selectDvrFrameIndex,
  useCortexStore,
} from '../stores/cortexStore';
import { InMemoryTwinArchive } from './twin-archive';

test('initial state computes health score, reclaimable storage, and boot delay', () => {
  const state = createInitialCortexState();
  const health = computeHealthBreakdown(state);
  assert.ok(health.score >= 60 && health.score <= 95);
  assert.equal(health.factors.length, 5);

  const reclaimable = computeReclaimableStorageGb(state);
  assert.ok(reclaimable > 18);

  const boot = computeBootTimeSummary(state);
  assert.equal(boot.currentBootSec, 52);
  assert.equal(boot.potentialSavingsSec, 43);
});

test('process risk scoring engine classifies Critical vs Safe accurately', () => {
  const state = createInitialCortexState();
  const vscode = state.processes.find((p) => p.id === 'vscode')!;
  const beforeEval = evaluateProcessRisk(vscode);
  assert.equal(beforeEval.tier, 'Critical');
  assert.ok(beforeEval.score >= 70);

  const optimizedState = optimizeProcessById(state, 'vscode');
  const vscodeAfter = optimizedState.processes.find((p) => p.id === 'vscode')!;
  const afterEval = evaluateProcessRisk(vscodeAfter);
  assert.equal(afterEval.tier, 'Safe');
  assert.ok(afterEval.score < 40);
});

test('Digital Twin delta comparison quantifies CPU, RAM, and Health changes', () => {
  const state = createInitialCortexState();
  const delta = compareTwinSnapshots(
    state.timelineSnapshots[0],
    state.timelineSnapshots[1],
  );
  assert.equal(delta.cpuDelta, 63);
  assert.ok(delta.ramDeltaGb > 5);
  assert.ok(delta.healthDelta < 0);
});

test('RAM predictive forecast warns on active leak and stabilizes after optimization', () => {
  const state = createInitialCortexState();
  const beforeForecast = computeRamForecast(state);
  assert.ok(beforeForecast.minutesTo95Pct !== null && beforeForecast.minutesTo95Pct > 10);

  const clean = optimizeAllBottlenecks(state);
  const afterForecast = computeRamForecast(clean);
  assert.equal(afterForecast.minutesTo95Pct, null);
});

test('Goal-Based AI modes apply Gaming Mode & Maximize Battery adjustments', () => {
  const state = createInitialCortexState();
  const gaming = applyGoalMode(state, 'Gaming Mode');
  assert.equal(gaming.activeGoal, 'Gaming Mode');
  assert.ok(gaming.metrics.fps > state.metrics.fps);
  assert.equal(gaming.processes.find((p) => p.id === 'search')?.optimized, true);

  const battery = applyGoalMode(state, 'Maximize Battery');
  assert.equal(battery.activeGoal, 'Maximize Battery');
  assert.ok(battery.metrics.cpuPowerWatts < state.metrics.cpuPowerWatts);
});

test('updating a child process node suspends or kills it and reclaims RAM', () => {
  const state = createInitialCortexState();
  const beforeRam = state.metrics.ramUsedGb;
  const next = updateProcessChildNode(state, 'chrome', 'c2', 'suspend');
  assert.ok(next.metrics.ramUsedGb < beforeRam);
  const chrome = next.processes.find((p) => p.id === 'chrome')!;
  assert.equal(chrome.children.find((c) => c.id === 'c2')?.status, 'suspended');
});

test('System Decision Engine and Command Insight Summary reflect live state', () => {
  const state = createInitialCortexState();
  const insight = computeCommandInsightSummary(state);
  assert.equal(insight.isDegraded, true);
  assert.ok(insight.potentialRecoveryGb > 3);

  const decisions = computeSystemDecisions(state);
  assert.equal(decisions.length, 3);
  assert.ok(decisions[0].confidencePct >= 90);
});

test('optimizing Chrome process reduces RAM used, resolves alert, and appends Digital Twin snapshot', () => {
  const state = createInitialCortexState();
  const beforeHealth = computeHealthBreakdown(state).score;
  const beforeSnaps = state.timelineSnapshots.length;

  const next = optimizeProcessById(state, 'chrome');
  assert.ok(next.metrics.ramUsedGb < state.metrics.ramUsedGb);
  assert.equal(next.alerts.find((a) => a.id === 'al-chrome')?.resolved, true);
  assert.ok(computeHealthBreakdown(next).score > beforeHealth);
  assert.equal(next.timelineSnapshots.length, beforeSnaps + 1);
});

test('cleaning storage reduces disk used, clears duplicates, and extends predicted disk runway', () => {
  const state = createInitialCortexState();
  const beforeDays = computePredictedDiskDays(state).daysUntilThreshold;
  const next = cleanSelectedStorage(state);
  assert.ok(next.metrics.diskUsedGb < state.metrics.diskUsedGb);
  assert.equal(computeReclaimableStorageGb(next), 0);
  assert.ok(computePredictedDiskDays(next).daysUntilThreshold > beforeDays);
});

test('organizing desktop, toggling startup, triggering rules, and live ticks behave deterministically', () => {
  const state = createInitialCortexState();
  assert.equal(organizeDesktopWorkspace(state).desktopOrganized, true);
  assert.equal(
    computeBootTimeSummary(state).currentBootSec -
      computeBootTimeSummary(toggleStartupApp(state, 'su-steam')).currentBootSec,
    18,
  );
  const afterRule = triggerAutomationRule(state, 'rule-leak');
  assert.equal(afterRule.processes.find((p) => p.id === 'vscode')?.optimized, true);
  const ticked = tickLiveTelemetry(state, 3);
  assert.equal(ticked.timeSeries['1m'].length, 8);
});

test('DVR production model derives incident windows, chart series, and marker filters', () => {
  const state = createInitialCortexState();
  assert.equal(state.timelineSnapshots.length, 8);

  const windows = deriveDvrIncidentWindows(state);
  assert.equal(windows.length, 3);
  assert.equal(windows[0].incidentCode, 'INCIDENT #192');
  assert.equal(windows[0].startTimeLabel, state.timelineSnapshots[1].timeLabel);
  assert.equal(windows[0].endTimeLabel, state.timelineSnapshots[2].timeLabel);

  const series = buildDvrChartSeries(state);
  assert.equal(series.length, 8);
  assert.equal(series[0].hasAppLaunch, true);
  assert.equal(series[1].hasCpuSpike, true);
  assert.equal(series[1].hasSystemUpdate, true);
  assert.equal(series[4].hasMemoryLeak, true);

  const leakIndices = filterSnapshotsByMarker(state.timelineSnapshots, 'memory_leak');
  assert.deepEqual(leakIndices, [4, 5, 6, 7]);
});

test('Zustand DVR store scrubs, plays, filters markers, and replays new snapshots', () => {
  useCortexStore.getState().resetBaseline();
  let store = useCortexStore.getState();
  assert.equal(store.dvrMode, 'LIVE');
  assert.equal(selectDvrFrameIndex(store), store.cortex.timelineSnapshots.length - 1);
  assert.equal(store.dvrPlaying, false);

  store.setDvrMarkerFilter('app_launch');
  store = useCortexStore.getState();
  assert.equal(store.dvrMode, 'PAUSED');
  assert.equal(selectDvrFrameIndex(store), 0);
  assert.equal(store.dvrFrameId, store.cortex.timelineSnapshots[0].id);

  store.jumpToNextMarker();
  store = useCortexStore.getState();
  assert.equal(store.dvrMode, 'PAUSED');
  assert.equal(selectDvrFrameIndex(store), 3);

  store.setDvrMarkerFilter('all');
  store.toggleDvrPlay();
  store.advancePlaybackFrame();
  store = useCortexStore.getState();
  assert.equal(store.dvrMode, 'REPLAY');
  assert.equal(store.dvrPlaying, true);
  assert.equal(selectDvrFrameIndex(store), 4);
  const replayedFrameId = store.dvrFrameId;

  // Appending a snapshot during REPLAY must NOT move the selected frame
  const beforeSnaps = store.cortex.timelineSnapshots.length;
  store.optimizeProcess('chrome');
  store = useCortexStore.getState();
  assert.equal(store.cortex.timelineSnapshots.length, beforeSnaps + 1);
  assert.equal(store.dvrMode, 'REPLAY');
  assert.equal(store.dvrFrameId, replayedFrameId);
  assert.equal(selectDvrFrameIndex(store), 4);

  // Returning to LIVE follows newly appended snapshots
  store.jumpToLive();
  store = useCortexStore.getState();
  assert.equal(store.dvrMode, 'LIVE');
  store.applyGoal('Gaming Mode');
  store = useCortexStore.getState();
  assert.equal(store.cortex.timelineSnapshots.length, beforeSnaps + 2);
  assert.equal(
    store.dvrFrameId,
    store.cortex.timelineSnapshots[store.cortex.timelineSnapshots.length - 1].id,
  );

  const ids = store.cortex.timelineSnapshots.map((s) => s.id);
  const labels = store.cortex.timelineSnapshots.map((s) => s.timeLabel);
  assert.equal(new Set(ids).size, ids.length);
  assert.equal(new Set(labels).size, labels.length);
});

test('observability selectors compute explainable health, what changed, root cause, twin status, and incident metadata', () => {
  const state = createInitialCortexState();

  const health = computeHealthBreakdown(state);
  assert.deepEqual(
    health.factors.map((f) => f.label),
    [
      'Memory pressure',
      'Startup overhead',
      'Storage health',
      'Driver health',
      'Application instability',
    ],
  );
  assert.equal(
    health.factors.reduce((sum, f) => sum + f.weightPct, 0),
    100,
  );

  const whatChanged = computeWhatChangedSummary(state);
  assert.ok(whatChanged.healthDeltaPts < 0);
  assert.equal(whatChanged.lastIncidentCode, 'INCIDENT #193');
  assert.equal(whatChanged.targetFrameIndex, 4);

  const rootCause = computeRootCauseInsightReport(state);
  assert.equal(rootCause.isDegraded, true);
  assert.ok(rootCause.confidencePct >= 90);
  assert.ok(rootCause.evidence.length >= 2);
  assert.ok(rootCause.similarIncidents.length >= 2);
  assert.ok(rootCause.recommendedActions.length >= 2);

  const twinStatus = computeDigitalTwinStatus(state, true);
  assert.equal(twinStatus.snapshotCount, 8);
  assert.equal(twinStatus.maxRingCapacity, LIVE_TWIN_RING_CAPACITY);
  assert.equal(twinStatus.activeIncidentCount, 2);
  assert.match(twinStatus.retentionPeriod, /span · 8 in ring$/);
  assert.match(twinStatus.dataFreshness, /Simulated/);

  const archivedStatus = computeDigitalTwinStatus(state, true, {
    count: 42,
    oldestIso: new Date(Date.parse(state.timelineSnapshots[0].timestampIso) - 24 * 60 * 60 * 1000).toISOString(),
    newestIso: state.timelineSnapshots[state.timelineSnapshots.length - 1].timestampIso,
  });
  assert.equal(archivedStatus.archiveCount, 42);
  assert.match(archivedStatus.retentionPeriod, /8 ring · 42 archived$/);

  for (const inc of state.incidents) {
    assert.ok(inc.startTime.length > 0);
    assert.ok(inc.affectedProcesses.length > 0);
  }
});

test('createInitialCortexState generates deterministic relative seed timestamps and incident links', () => {
  const fixedNow = Date.UTC(2026, 11, 16, 18, 0, 0);
  const a = createInitialCortexState(fixedNow);
  const b = createInitialCortexState(fixedNow);

  assert.equal(a.lastCaptureTs, null);
  assert.deepEqual(
    a.timelineSnapshots.map((s) => s.timestampIso),
    b.timelineSnapshots.map((s) => s.timestampIso),
  );
  assert.equal(
    a.timelineSnapshots[0].timestampIso,
    new Date(fixedNow - 4 * 60 * 60 * 1000).toISOString(),
  );
  for (let i = 1; i < a.timelineSnapshots.length; i += 1) {
    assert.ok(
      Date.parse(a.timelineSnapshots[i].timestampIso) >
        Date.parse(a.timelineSnapshots[i - 1].timestampIso),
    );
  }
  const inc193 = a.incidents.find((inc) => inc.id === 'inc-193')!;
  assert.equal(inc193.startTime, a.timelineSnapshots[4].timeLabel);
});

test('captureTwinSnapshot appends periodic frame, sets lastCaptureTs, and enforces 60-frame live ring', () => {
  const baseTime = Date.UTC(2026, 11, 16, 18, 0, 0);
  let state = createInitialCortexState(baseTime);

  for (let i = 1; i <= 65; i += 1) {
    state = captureTwinSnapshot(state, baseTime + i * 30_000);
  }

  assert.equal(state.timelineSnapshots.length, LIVE_TWIN_RING_CAPACITY);
  assert.equal(state.lastCaptureTs, baseTime + 65 * 30_000);
  const latest = state.timelineSnapshots[state.timelineSnapshots.length - 1];
  assert.equal(latest.source, 'simulated');
  assert.equal(latest.cause, 'Periodic telemetry capture');
  assert.equal(latest.timestampIso, new Date(baseTime + 65 * 30_000).toISOString());
});

test('SSR_SEED_ANCHOR_MS with pinned locale/timeZone produces deterministic output and hydrateFromStorage refreshes empty storage', () => {
  const ssrA = createInitialCortexState(SSR_SEED_ANCHOR_MS, {
    locale: 'en-US',
    timeZone: 'UTC',
  });
  const ssrB = createInitialCortexState(SSR_SEED_ANCHOR_MS, {
    locale: 'en-US',
    timeZone: 'UTC',
  });

  assert.deepEqual(ssrA, ssrB);
  assert.equal(ssrA.timelineSnapshots[0].timeLabel, '6:00 PM');

  useCortexStore.getState().hydrateFromStorage(null);
  const afterHydrate = useCortexStore.getState();
  assert.equal(afterHydrate.hydrated, true);
  assert.ok(
    Date.parse(afterHydrate.cortex.timelineSnapshots[0].timestampIso) >
      Date.parse('2026-01-01T00:00:00.000Z'),
  );
});

test('deriveDvrMode derives all 4 modes accurately', () => {
  assert.equal(
    deriveDvrMode({ buffering: true, streaming: true, dvrPlaying: false, scrubbing: false }),
    'BUFFERING',
  );
  assert.equal(
    deriveDvrMode({ buffering: true, streaming: false, dvrPlaying: true, scrubbing: true }),
    'BUFFERING',
  );
  assert.equal(
    deriveDvrMode({ buffering: false, streaming: true, dvrPlaying: true, scrubbing: true }),
    'REPLAY',
  );
  assert.equal(
    deriveDvrMode({ buffering: false, streaming: true, dvrPlaying: false, scrubbing: true }),
    'PAUSED',
  );
  assert.equal(
    deriveDvrMode({ buffering: false, streaming: false, dvrPlaying: false, scrubbing: false }),
    'PAUSED',
  );
  assert.equal(
    deriveDvrMode({ buffering: false, streaming: true, dvrPlaying: false, scrubbing: false }),
    'LIVE',
  );
});

test('resolveDvrFrameIndex resolves by id and falls back to nearest timestamp when ring shifts', () => {
  const base = createInitialCortexState(Date.UTC(2026, 11, 16, 18, 0, 0));
  const full = base.timelineSnapshots;
  assert.equal(resolveDvrFrameIndex(full, 'tl-4', full[3].timestampIso), 3);

  // Simulate ring shift where tl-1 and tl-2 were evicted while playhead tracked tl-1's timestamp
  const shifted = full.slice(2);
  const fallbackToOldest = resolveDvrFrameIndex(
    shifted,
    'tl-1',
    full[0].timestampIso,
  );
  assert.equal(fallbackToOldest, 0);

  // Missing id whose timestamp sits right next to tl-6 (index 3 in shifted)
  const nearTl6Iso = new Date(Date.parse(full[5].timestampIso) + 60_000).toISOString();
  assert.equal(resolveDvrFrameIndex(shifted, 'evicted-mid', nearTl6Iso), 3);
});

test('hydrateTwinArchive transitions BUFFERING -> LIVE, reconstructs latest 60 frames, and pruneTwinArchive logs removed count', async () => {
  useCortexStore.getState().resetBaseline();
  const baseNow = Date.UTC(2026, 11, 16, 18, 0, 0);
  const archive = new InMemoryTwinArchive();
  const seed = createInitialCortexState(baseNow).timelineSnapshots[0];

  // Seed 75 historical frames + 1 expired (>365d) frame
  const DAY = 24 * 60 * 60 * 1000;
  const frames = [];
  for (let i = 0; i < 75; i += 1) {
    const ts = baseNow - (75 - i) * 30_000;
    frames.push({
      ...seed,
      id: `arch-${i}`,
      timestampIso: new Date(ts).toISOString(),
      timeLabel: `T+${i}`,
    });
  }
  frames.push({
    ...seed,
    id: 'arch-expired',
    timestampIso: new Date(baseNow - 400 * DAY).toISOString(),
    timeLabel: 'Expired',
  });
  await archive.appendMany(frames);

  const observedModes: string[] = [];
  const unsub = useCortexStore.subscribe((s) => {
    if (observedModes[observedModes.length - 1] !== s.dvrMode) {
      observedModes.push(s.dvrMode);
    }
  });

  try {
    await useCortexStore.getState().hydrateTwinArchive(archive);
  } finally {
    unsub();
  }

  assert.ok(observedModes.includes('BUFFERING'));
  assert.equal(observedModes[observedModes.length - 1], 'LIVE');

  let store = useCortexStore.getState();
  assert.equal(store.dvrMode, 'LIVE');
  assert.equal(store.cortex.timelineSnapshots.length, LIVE_TWIN_RING_CAPACITY);
  assert.equal(store.cortex.timelineSnapshots[0].id, 'arch-15');
  assert.equal(
    store.cortex.timelineSnapshots[LIVE_TWIN_RING_CAPACITY - 1].id,
    'arch-74',
  );
  assert.equal(store.dvrFrameId, 'arch-74');
  assert.equal(store.archiveStats.count, 76);

  const statusBeforePrune = computeDigitalTwinStatus(
    store.cortex,
    store.streaming,
    store.archiveStats,
  );
  assert.equal(statusBeforePrune.archiveCount, 76);
  assert.match(statusBeforePrune.retentionPeriod, /60 ring · 76 archived$/);

  const removed = await useCortexStore.getState().pruneTwinArchive(archive, baseNow);
  assert.equal(removed, 1);

  store = useCortexStore.getState();
  assert.equal(store.archiveStats.count, 75);
  assert.ok(store.cortex.activityLog[0].outcome.includes('Removed 1 frame'));
});

test('optimizeProcessById resolves dynamic Monitoring incident via affectedProcesses and keeps unrelated leak open', () => {
  const base = createInitialCortexState(Date.UTC(2026, 11, 16, 18, 0, 0));

  // Optimizing Chrome resolves inc-191 (process_memory:chrome.exe) without resolving inc-193 (memory_leak:Code.exe)
  const afterChrome = optimizeProcessById(base, 'chrome');
  assert.equal(afterChrome.incidents.find((i) => i.id === 'inc-191')?.status, 'Resolved');
  assert.equal(afterChrome.incidents.find((i) => i.id === 'inc-193')?.status, 'Monitoring');

  // Dynamic non-hardcoded incident targeting SearchIndexer.exe resolves when SearchIndexer is optimized
  const dynInc = {
    id: 'inc-dynamic-999',
    key: 'cpu:SearchIndexer.exe',
    incidentCode: 'INC-999',
    title: 'Sustained CPU saturation (89%)',
    rootCause: 'Primary contributor: Windows Search Indexer (SearchIndexer.exe at 32% CPU)',
    impactSummary: 'CPU at 89%',
    severity: 'High' as const,
    duration: '2m',
    timestamp: '6:00 PM',
    startTime: '6:00 PM',
    detectedIso: '2026-12-16T18:00:00.000Z',
    lastSeenIso: '2026-12-16T18:02:00.000Z',
    affectedProcesses: ['SearchIndexer.exe'],
    autoResolved: false,
    status: 'Monitoring' as const,
  };
  const withDynamic = {
    ...base,
    metrics: { ...base.metrics, cpuPct: 89 },
    incidents: [dynInc, ...base.incidents],
  };
  const afterSearch = optimizeProcessById(withDynamic, 'search');
  assert.equal(
    afterSearch.incidents.find((i) => i.id === 'inc-dynamic-999')?.status,
    'Resolved',
  );
});

test('store resolveIncident dynamically optimizes matching affectedProcesses executable without hardcoded IDs', () => {
  useCortexStore.getState().resetBaseline();
  const initial = useCortexStore.getState().cortex;
  const dynIncident = {
    id: 'inc-dyn-resolve',
    key: 'cpu:ms-teams.exe',
    incidentCode: 'INC-501',
    title: 'Sustained CPU saturation (88%)',
    rootCause: 'Microsoft Teams background WebView2 loop',
    impactSummary: 'CPU at 88%',
    severity: 'Moderate' as const,
    duration: '1m',
    timestamp: '6:05 PM',
    startTime: '6:05 PM',
    detectedIso: '2026-12-16T18:05:00.000Z',
    lastSeenIso: '2026-12-16T18:06:00.000Z',
    affectedProcesses: ['ms-teams.exe'],
    autoResolved: false,
    status: 'Monitoring' as const,
  };

  useCortexStore.setState({
    cortex: {
      ...initial,
      metrics: { ...initial.metrics, cpuPct: 88 },
      incidents: [dynIncident, ...initial.incidents],
    },
  });

  useCortexStore.getState().resolveIncident('inc-dyn-resolve');
  const after = useCortexStore.getState().cortex;
  assert.equal(after.processes.find((p) => p.id === 'teams')?.optimized, true);
  assert.equal(
    after.incidents.find((i) => i.id === 'inc-dyn-resolve')?.status,
    'Resolved',
  );
});





