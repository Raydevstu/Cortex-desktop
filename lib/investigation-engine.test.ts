import test from 'node:test';
import assert from 'node:assert/strict';
import {
  cleanSelectedStorage,
  createInitialCortexState,
  optimizeAllBottlenecks,
  optimizeProcessById,
  toggleStartupApp,
} from './cortex-engine';
import { investigateSystem } from './investigation-engine';
import { useInvestigationStore } from '../stores/InvestigationStore';

test('investigateSystem analyzes Digital Twin snapshots, incidents, timelines, and dependency graph', () => {
  const state = createInitialCortexState();
  const report = investigateSystem(state, { triggerSource: 'Top AI Banner' });

  assert.equal(report.triggerSource, 'Top AI Banner');
  assert.equal(report.scope.snapshotsAnalyzed, state.timelineSnapshots.length);
  assert.equal(report.scope.incidentsAnalyzed, state.incidents.length);
  assert.equal(report.scope.processesAnalyzed, state.processes.length);
  assert.ok(report.scope.dependencyNodesAnalyzed > 0);
  assert.ok(report.scope.timelineEventsCorrelated > 0);
  assert.ok(report.findings.length >= 3);

  const primary = report.findings[0];
  assert.equal(primary.rank, 1);
  assert.ok(primary.rootCause.includes('Visual Studio Code'));
  assert.ok(primary.confidencePct >= 80 && primary.confidencePct <= 99);
  assert.equal(primary.startedTime, state.timelineSnapshots[4].timeLabel);
  assert.ok(primary.impact.length > 0);
  assert.ok(primary.trigger.length > 0);
  assert.ok(primary.evidence.length >= 3);
  assert.ok(primary.affectedProcesses.length >= 1);
  assert.ok(primary.affectedProcesses[0].criticalChildren.length > 0);
  assert.ok(primary.potentialRecovery.ramGb > 0);
  assert.ok(primary.recommendedFix.length > 0);
  assert.equal(primary.oneClickAction.actionType, 'optimize_process');
  assert.equal(primary.oneClickAction.targetId, 'vscode');

  // Ensure ranks are strictly ordered 1..N and Chrome is Rank #2 linked to INCIDENT #191
  assert.ok(report.findings[1].rootCause.includes('Google Chrome'));
  assert.equal(report.findings[1].relatedIncidentCode, 'INCIDENT #191');
  report.findings.forEach((f, idx) => {
    assert.equal(f.rank, idx + 1);
    if (idx > 0) {
      assert.ok(report.findings[idx - 1].rankScore >= f.rankScore);
    }
  });
});

test('investigateSystem focuses requested incident when invoked from Incident Center', () => {
  const state = createInitialCortexState();
  const report = investigateSystem(state, {
    triggerSource: 'Incident Center',
    focusIncidentId: 'inc-191',
  });

  const focused = report.findings.find((f) => f.id === report.primaryFindingId);
  assert.ok(focused);
  assert.equal(focused?.relatedIncidentCode, 'INCIDENT #191');
  assert.ok(focused?.affectedProcesses.some((p) => p.executable === 'chrome.exe'));
});

test('investigateSystem reflects real Cortex state transitions after remediation', () => {
  let state = createInitialCortexState();
  state = optimizeAllBottlenecks(state);
  state = cleanSelectedStorage(state);
  for (const app of state.startupApps) {
    if (app.enabled && app.impact !== 'Low') {
      state = toggleStartupApp(state, app.id);
    }
  }
  state = {
    ...state,
    incidents: state.incidents.map((inc) => ({ ...inc, status: 'Resolved' as const })),
  };

  const report = investigateSystem(state);
  assert.equal(report.systemStatus, 'Nominal');
  assert.equal(report.scope.activeIncidentsCount, 0);
  assert.equal(report.findings[0].id, 'inv-nominal-verified');
  assert.equal(report.findings[0].potentialRecovery.ramGb, 0);
});

test('useInvestigationStore manages report lifecycle, selection, and refreshFromCortex', () => {
  useInvestigationStore.getState().clearInvestigation();
  const initialState = createInitialCortexState();

  const report = useInvestigationStore
    .getState()
    .runInvestigation(initialState, { triggerSource: 'AI Copilot' });
  assert.equal(report.triggerSource, 'AI Copilot');
  assert.equal(useInvestigationStore.getState().selectedFindingId, report.primaryFindingId);

  const second = report.findings[1];
  useInvestigationStore.getState().selectFinding(second.id);
  assert.equal(useInvestigationStore.getState().selectedFindingId, second.id);

  const afterVscodeFix = optimizeProcessById(initialState, 'vscode');
  const refreshed = useInvestigationStore.getState().refreshFromCortex(afterVscodeFix);
  assert.ok(refreshed);
  assert.ok(!refreshed?.findings.some((f) => f.id === 'inv-proc-vscode'));
});
