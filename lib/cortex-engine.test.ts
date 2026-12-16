import test from 'node:test';
import assert from 'node:assert/strict';
import {
  applyGoalMode,
  buildDvrChartSeries,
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
  optimizeAllBottlenecks,
  optimizeProcessById,
  organizeDesktopWorkspace,
  tickLiveTelemetry,
  toggleStartupApp,
  triggerAutomationRule,
  updateProcessChildNode,
} from './cortex-engine';
import { useCortexStore } from '../stores/cortexStore';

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
  assert.equal(windows[0].startTimeLabel, '3:15 PM');
  assert.equal(windows[0].endTimeLabel, '3:22 PM');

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
  assert.equal(store.dvrFrameIndex, 1);
  assert.equal(store.dvrPlaying, false);

  store.setDvrMarkerFilter('app_launch');
  store = useCortexStore.getState();
  assert.equal(store.dvrFrameIndex, 0);

  store.jumpToNextMarker();
  store = useCortexStore.getState();
  assert.equal(store.dvrFrameIndex, 3);

  store.setDvrMarkerFilter('all');
  store.toggleDvrPlay();
  store.advancePlaybackFrame();
  store = useCortexStore.getState();
  assert.equal(store.dvrPlaying, true);
  assert.equal(store.dvrFrameIndex, 4);

  const beforeSnaps = store.cortex.timelineSnapshots.length;
  store.optimizeProcess('chrome');
  store = useCortexStore.getState();
  assert.equal(store.cortex.timelineSnapshots.length, beforeSnaps + 1);
  assert.equal(store.dvrFrameIndex, beforeSnaps);

  store.applyGoal('Gaming Mode');
  store = useCortexStore.getState();
  assert.equal(store.cortex.timelineSnapshots.length, beforeSnaps + 2);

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
  assert.equal(twinStatus.activeIncidentCount, 2);
  assert.equal(twinStatus.retentionPeriod, 'Session ring · max 14 frames · browser storage');
  assert.match(twinStatus.dataFreshness, /Simulated/);

  for (const inc of state.incidents) {
    assert.ok(inc.startTime.length > 0);
    assert.ok(inc.affectedProcesses.length > 0);
  }
});

