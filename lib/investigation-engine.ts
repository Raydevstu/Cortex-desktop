import type {
  CortexState,
  IncidentReport,
  InvestigationAffectedProcess,
  InvestigationCorrelatedEventSummary,
  InvestigationEvidenceItem,
  InvestigationFinding,
  InvestigationReport,
  ProcessEntry,
  TimelineSnapshot,
} from './cortex-types';
import {
  computeDiskPct,
  computeHealthBreakdown,
  computePredictedDiskDays,
  computeRamForecast,
  computeRamPct,
  computeReclaimableStorageGb,
  evaluateProcessRisk,
  findIncidentFrameIndex,
} from './cortex-engine';

export interface InvestigationOptions {
  triggerSource?: string;
  focusIncidentId?: string;
  focusProcessId?: string;
  timestampIso?: string;
}

function round1(value: number): number {
  return Math.round(value * 10) / 10;
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

function buildAffectedProcessSummary(proc: ProcessEntry): InvestigationAffectedProcess {
  const riskEval = evaluateProcessRisk(proc);
  const runningChildren = proc.children.filter((c) => c.status === 'running');
  const sortedChildren = [...proc.children].sort((a, b) => b.ramMb - a.ramMb);

  return {
    processId: proc.id,
    name: proc.name,
    executable: proc.executable,
    ramGb: proc.ramGb,
    cpuPct: proc.cpuPct,
    riskScore: riskEval.score,
    riskTier: riskEval.tier,
    activeChildren: runningChildren.length,
    criticalChildren: sortedChildren.slice(0, 4).map((c) => ({
      id: c.id,
      name: c.name,
      ramMb: c.ramMb,
      cpuPct: c.cpuPct,
      role: c.role,
      risk: c.risk,
      status: c.status,
    })),
  };
}

function matchProcessesByExecutablesOrIds(
  state: CortexState,
  identifiers: string[],
): ProcessEntry[] {
  const lowered = identifiers.map((s) => s.toLowerCase());
  const matched: ProcessEntry[] = [];
  for (const proc of state.processes) {
    const exec = proc.executable.toLowerCase();
    const id = proc.id.toLowerCase();
    const name = proc.name.toLowerCase();
    if (
      lowered.some(
        (token) =>
          exec === token ||
          id === token ||
          name.includes(token) ||
          token.includes(id),
      )
    ) {
      matched.push(proc);
    }
  }
  return matched;
}

function findProcessEvents(
  snapshots: TimelineSnapshot[],
  proc: ProcessEntry,
): Array<{ frameIndex: number; snapshot: TimelineSnapshot; eventLabel: string; eventDetail: string; offset: string }> {
  const execLower = proc.executable.toLowerCase();
  const nameLower = proc.name.toLowerCase();
  const idLower = proc.id.toLowerCase();
  const results: Array<{
    frameIndex: number;
    snapshot: TimelineSnapshot;
    eventLabel: string;
    eventDetail: string;
    offset: string;
  }> = [];

  snapshots.forEach((snap, frameIndex) => {
    for (const ev of snap.correlatedEvents) {
      const procField = (ev.processName ?? '').toLowerCase();
      const labelLower = ev.label.toLowerCase();
      const detailLower = ev.detail.toLowerCase();
      const matches =
        (procField &&
          (procField === execLower ||
            procField.includes(idLower) ||
            nameLower.includes(procField.replace('.exe', '')))) ||
        labelLower.includes(idLower) ||
        detailLower.includes(idLower) ||
        snap.affectedApps.some((a) => a.toLowerCase().includes(idLower));

      if (matches) {
        results.push({
          frameIndex,
          snapshot: snap,
          eventLabel: ev.label,
          eventDetail: ev.detail,
          offset: ev.timestampOffset,
        });
      }
    }
  });

  return results;
}

function collectCorrelatedTimeline(
  snapshots: TimelineSnapshot[],
): InvestigationCorrelatedEventSummary[] {
  const items: InvestigationCorrelatedEventSummary[] = [];
  snapshots.forEach((snap, frameIndex) => {
    for (const ev of snap.correlatedEvents) {
      items.push({
        id: `${snap.id}-${ev.id}`,
        frameIndex,
        timeLabel: snap.timeLabel,
        category: ev.category,
        label: ev.label,
        detail: ev.detail,
        processName: ev.processName,
        severity: ev.severity,
        incidentCode: snap.incidentCode,
      });
    }
  });
  return items;
}

function findEarliestAnomalyFrame(
  snapshots: TimelineSnapshot[],
  proc: ProcessEntry,
  linkedIncident?: IncidentReport,
): { frameIndex: number; snapshot: TimelineSnapshot | undefined } {
  if (linkedIncident) {
    const idx = findIncidentFrameIndex(
      { timelineSnapshots: snapshots } as CortexState,
      linkedIncident.incidentCode,
    );
    if (snapshots[idx]) {
      return { frameIndex: idx, snapshot: snapshots[idx] };
    }
  }

  const matches = findProcessEvents(snapshots, proc);
  if (matches.length > 0) {
    return { frameIndex: matches[0].frameIndex, snapshot: matches[0].snapshot };
  }

  const leakIdx = snapshots.findIndex(
    (s) => s.markers.includes('memory_leak') || s.markers.includes('cpu_spike'),
  );
  if (leakIdx >= 0) {
    return { frameIndex: leakIdx, snapshot: snapshots[leakIdx] };
  }

  const lastIdx = Math.max(0, snapshots.length - 1);
  return { frameIndex: lastIdx, snapshot: snapshots[lastIdx] };
}

function buildProcessRootCauseFinding(
  state: CortexState,
  proc: ProcessEntry,
  allIncidents: IncidentReport[],
): Omit<InvestigationFinding, 'rank'> {
  const snapshots = state.timelineSnapshots;
  const baselineSnap = snapshots[0];
  const latestSnap = snapshots[snapshots.length - 1];
  const risk = evaluateProcessRisk(proc);
  const ramPct = computeRamPct(state.metrics);
  const ramForecast = computeRamForecast(state);

  const procExe = proc.executable.toLowerCase();
  const linkedIncident =
    allIncidents.find(
      (inc) =>
        inc.status === 'Monitoring' &&
        inc.affectedProcesses[0]?.toLowerCase() === procExe,
    ) ??
    allIncidents.find(
      (inc) =>
        inc.status === 'Monitoring' &&
        inc.affectedProcesses.some((exe) => exe.toLowerCase() === procExe),
    ) ??
    allIncidents.find((inc) =>
      inc.affectedProcesses.some((exe) => exe.toLowerCase() === procExe),
    );

  const earliest = findEarliestAnomalyFrame(snapshots, proc, linkedIncident);
  const processEvents = findProcessEvents(snapshots, proc);
  const runningChildren = proc.children.filter((c) => c.status === 'running');
  const criticalChildren = runningChildren.filter((c) => c.risk === 'Critical');
  const trendStart = proc.memoryTrendGb[0] ?? proc.ramGb;
  const trendEnd = proc.memoryTrendGb[proc.memoryTrendGb.length - 1] ?? proc.ramGb;
  const trendDeltaGb = round1(Math.max(0, trendEnd - trendStart));

  const evidence: InvestigationEvidenceItem[] = [];

  if (earliest.snapshot) {
    evidence.push({
      id: `ev-twin-${proc.id}`,
      source: 'Digital Twin',
      title: `Snapshot ${earliest.snapshot.timeLabel} · ${earliest.snapshot.cause}`,
      detail: earliest.snapshot.note,
      metric: `Health ${earliest.snapshot.healthScore}/100 · RAM ${earliest.snapshot.ram}%`,
      frameIndex: earliest.frameIndex,
      timeLabel: earliest.snapshot.timeLabel,
    });
  }

  if (processEvents.length > 0) {
    const primaryEv = processEvents[0];
    evidence.push({
      id: `ev-timeline-${proc.id}`,
      source: 'Timeline',
      title: `Correlated event: ${primaryEv.eventLabel}`,
      detail: primaryEv.eventDetail,
      metric: `${primaryEv.snapshot.timeLabel} (${primaryEv.offset})`,
      frameIndex: primaryEv.frameIndex,
      timeLabel: primaryEv.snapshot.timeLabel,
    });
  }

  if (linkedIncident) {
    evidence.push({
      id: `ev-incident-${linkedIncident.id}`,
      source: 'Incident',
      title: `${linkedIncident.incidentCode} · ${linkedIncident.title}`,
      detail: linkedIncident.rootCause,
      metric: `${linkedIncident.severity} · ${linkedIncident.status}`,
      frameIndex: earliest.frameIndex,
      timeLabel: linkedIncident.startTime,
    });
  }

  const topChild = [...runningChildren].sort((a, b) => b.ramMb - a.ramMb)[0];
  evidence.push({
    id: `ev-graph-${proc.id}`,
    source: 'Process Graph',
    title: `${proc.executable} dependency tree (${runningChildren.length}/${proc.children.length} active nodes)`,
    detail: topChild
      ? `Primary node "${topChild.name}" (${topChild.role}) consumes ${topChild.ramMb} MB RAM at ${topChild.cpuPct}% CPU`
      : proc.aiCause,
    metric: `Risk ${risk.score}/100 (${risk.tier})`,
  });

  if (baselineSnap && latestSnap && trendDeltaGb > 0) {
    evidence.push({
      id: `ev-slope-${proc.id}`,
      source: 'Digital Twin',
      title: `Sustained heap growth from ${trendStart} GB to ${trendEnd} GB`,
      detail: `System RAM moved from ${baselineSnap.ram}% (${baselineSnap.timeLabel}) to ${ramPct}% now`,
      metric: `+${trendDeltaGb} GB slope`,
      frameIndex: snapshots.length - 1,
      timeLabel: latestSnap.timeLabel,
    });
  }

  const signalCount =
    (proc.isLeakSuspected ? 2 : 1) +
    (linkedIncident?.status === 'Monitoring' ? 2 : linkedIncident ? 1 : 0) +
    (criticalChildren.length > 0 ? 1 : 0) +
    (processEvents.length > 0 ? 1 : 0);

  const confidencePct = clamp(
    Math.round(74 + signalCount * 4 + (risk.score >= 70 ? 4 : 0)),
    72,
    98,
  );

  const rankScore = Math.round(
    risk.score * 0.65 +
      (proc.isLeakSuspected ? 28 : 12) +
      (linkedIncident?.status === 'Monitoring' ? 14 : 0) +
      proc.estimatedSavingsGb * 9 +
      criticalChildren.length * 6,
  );

  const healthGainPts = Math.max(
    3,
    Math.round(proc.estimatedSavingsGb * 3.5 + (proc.isLeakSuspected ? 5 : 2)),
  );

  const trigger =
    processEvents[0]
      ? `${processEvents[0].eventLabel} (${processEvents[0].snapshot.timeLabel})`
      : linkedIncident
        ? `${linkedIncident.incidentCode} trigger at ${linkedIncident.startTime}`
        : `Sustained ${proc.executable} resource climb`;

  const startedTime = linkedIncident?.startTime ?? earliest.snapshot?.timeLabel ?? 'Now';

  const impact = proc.isLeakSuspected
    ? `RAM at ${ramPct}% (${state.metrics.ramUsedGb}/${state.metrics.ramTotalGb} GB) · ${ramForecast.forecastText}`
    : `${proc.ramGb} GB RAM & ${proc.cpuPct}% CPU load across ${runningChildren.length} active child nodes (${risk.tier} risk)`;

  const actionLabel =
    proc.id === 'vscode'
      ? 'Restart VS Code Extension Host'
      : proc.id === 'chrome'
        ? 'Suspend Idle Chrome Renderers'
        : `Optimize ${proc.name}`;

  const coAffected = linkedIncident
    ? matchProcessesByExecutablesOrIds(state, linkedIncident.affectedProcesses)
    : [proc];
  const uniqueProcesses = [
    proc,
    ...coAffected.filter((p) => p.id !== proc.id),
  ].map(buildAffectedProcessSummary);

  return {
    id: `inv-proc-${proc.id}`,
    rankScore,
    severity: proc.isLeakSuspected || risk.tier === 'Critical' ? 'High' : proc.impact,
    rootCause: `${proc.name}: ${proc.aiCause}`,
    confidencePct,
    startedTime,
    impact,
    trigger,
    evidence,
    affectedProcesses: uniqueProcesses,
    potentialRecovery: {
      ramGb: proc.estimatedSavingsGb,
      cpuPct: proc.estimatedCpuReliefPct,
      storageGb: 0,
      bootSec: 0,
      healthGainPts,
      summaryLabel: `${proc.estimatedSavingsGb} GB RAM · -${proc.estimatedCpuReliefPct}% CPU`,
    },
    recommendedFix: proc.recommendation,
    oneClickAction: {
      id: `act-proc-${proc.id}`,
      label: `${actionLabel} (-${proc.estimatedSavingsGb} GB RAM)`,
      description: `Targets ${proc.executable} child dependency nodes without closing primary work`,
      actionType: 'optimize_process',
      targetId: proc.id,
      incidentId: linkedIncident?.id,
    },
    relatedFrameIndex: earliest.frameIndex,
    relatedTimeLabel: earliest.snapshot?.timeLabel ?? startedTime,
    relatedIncidentId: linkedIncident?.id,
    relatedIncidentCode: linkedIncident?.incidentCode,
    dependencyProcessId: proc.id,
  };
}

function buildMonitoringIncidentFinding(
  state: CortexState,
  inc: IncidentReport,
): Omit<InvestigationFinding, 'rank'> {
  const snapshots = state.timelineSnapshots;
  const frameIndex = findIncidentFrameIndex(state, inc.incidentCode);
  const snap = snapshots[frameIndex];
  const matchedProcs = matchProcessesByExecutablesOrIds(state, inc.affectedProcesses);
  const unoptimizedProcs = matchedProcs.filter((p) => !p.optimized);
  const recoverableRamGb = round1(
    unoptimizedProcs.reduce((sum, p) => sum + p.estimatedSavingsGb, 0),
  );
  const recoverableCpuPct = unoptimizedProcs.reduce(
    (sum, p) => sum + p.estimatedCpuReliefPct,
    0,
  );

  const evidence: InvestigationEvidenceItem[] = [
    {
      id: `ev-inc-record-${inc.id}`,
      source: 'Incident',
      title: `${inc.incidentCode} · ${inc.title}`,
      detail: inc.rootCause,
      metric: `Severity: ${inc.severity} · ${inc.duration}`,
      frameIndex,
      timeLabel: inc.startTime,
    },
  ];

  if (snap) {
    evidence.push({
      id: `ev-inc-twin-${inc.id}`,
      source: 'Digital Twin',
      title: `Digital Twin frame at ${snap.timeLabel}`,
      detail: snap.note,
      metric: `CPU ${snap.cpu}% · RAM ${snap.ram}% · Health ${snap.healthScore}/100`,
      frameIndex,
      timeLabel: snap.timeLabel,
    });
    for (const ev of snap.correlatedEvents.slice(0, 2)) {
      evidence.push({
        id: `ev-inc-corr-${ev.id}`,
        source: 'Timeline',
        title: ev.label,
        detail: ev.detail,
        metric: `${ev.timestampOffset}${ev.processName ? ` · ${ev.processName}` : ''}`,
        frameIndex,
        timeLabel: snap.timeLabel,
      });
    }
  }

  return {
    id: `inv-inc-${inc.id}`,
    rankScore: inc.severity === 'High' ? 88 : 74,
    severity: inc.severity,
    rootCause: `${inc.incidentCode}: ${inc.rootCause}`,
    confidencePct: matchedProcs.length > 0 ? 92 : 85,
    startedTime: inc.startTime,
    impact: `${inc.impactSummary} (${inc.duration} active window)`,
    trigger: snap?.correlatedEvents[0]?.label ?? inc.title,
    evidence,
    affectedProcesses: matchedProcs.map(buildAffectedProcessSummary),
    potentialRecovery: {
      ramGb: recoverableRamGb,
      cpuPct: recoverableCpuPct,
      storageGb: 0,
      bootSec: 0,
      healthGainPts: Math.max(4, Math.round(recoverableRamGb * 3)),
      summaryLabel:
        recoverableRamGb > 0
          ? `${recoverableRamGb} GB RAM · -${recoverableCpuPct}% CPU`
          : 'Clear active incident flag',
    },
    recommendedFix: `Resolve ${inc.incidentCode} by mitigating ${inc.affectedProcesses.join(', ')}`,
    oneClickAction: {
      id: `act-inc-${inc.id}`,
      label: `Resolve ${inc.incidentCode}`,
      description: `Mitigates root cause and marks ${inc.incidentCode} resolved in Incident Engine`,
      actionType: 'resolve_incident',
      incidentId: inc.id,
    },
    relatedFrameIndex: frameIndex,
    relatedTimeLabel: snap?.timeLabel ?? inc.startTime,
    relatedIncidentId: inc.id,
    relatedIncidentCode: inc.incidentCode,
    dependencyProcessId: matchedProcs[0]?.id,
  };
}

function buildStorageOrStartupFindings(
  state: CortexState,
): Array<Omit<InvestigationFinding, 'rank'>> {
  const findings: Array<Omit<InvestigationFinding, 'rank'>> = [];
  const reclaimableGb = computeReclaimableStorageGb(state);
  const diskPct = computeDiskPct(state.metrics);
  const diskForecast = computePredictedDiskDays(state);
  const uncleaned = state.cleanupCandidates.filter((c) => !c.cleaned);
  const unresolvedDupes = state.duplicates.filter((d) => !d.resolved);
  const lastFrameIdx = Math.max(0, state.timelineSnapshots.length - 1);
  const lastTimeLabel = state.timelineSnapshots[lastFrameIdx]?.timeLabel ?? 'Now';

  if (reclaimableGb >= 4 || (reclaimableGb > 0 && diskPct >= 70)) {
    const largest = [...uncleaned].sort((a, b) => b.sizeGb - a.sizeGb)[0];
    findings.push({
      id: 'inv-storage-bloat',
      rankScore: Math.round(diskPct * 0.55 + reclaimableGb * 1.1),
      severity: diskPct >= 85 ? 'High' : 'Moderate',
      rootCause: `Storage Cache & Duplicate Accumulation (${reclaimableGb} GB reclaimable on C:)`,
      confidencePct: 91,
      startedTime: state.timelineSnapshots[0]?.timeLabel ?? '2:00 PM',
      impact: `Disk C: at ${diskPct}% (${state.metrics.diskUsedGb}/${state.metrics.diskTotalGb} GB) · Forecast: 95% in ${diskForecast.daysUntilThreshold} days`,
      trigger: largest
        ? `${largest.label} (${largest.sizeGb} GB) & ${unresolvedDupes.length} duplicate artifacts`
        : 'Accumulated system temp and shader caches',
      evidence: [
        ...uncleaned.slice(0, 3).map((cand) => ({
          id: `ev-storage-${cand.id}`,
          source: 'Storage' as const,
          title: `${cand.label} (${cand.path})`,
          detail: cand.detail,
          metric: `${cand.sizeGb} GB · ${cand.decisionConfidencePct}% confidence`,
        })),
      ],
      affectedProcesses: [],
      potentialRecovery: {
        ramGb: 0,
        cpuPct: 0,
        storageGb: reclaimableGb,
        bootSec: 0,
        healthGainPts: Math.max(2, Math.round(reclaimableGb * 0.25)),
        summaryLabel: `${reclaimableGb} GB Disk C: space`,
      },
      recommendedFix:
        'Clean selected shader caches, Windows Temp files, and deduplicated screenshots',
      oneClickAction: {
        id: 'act-clean-storage',
        label: `Clean ${reclaimableGb} GB Storage Bloat`,
        description: 'Safely purges temporary build artifacts, shader caches, and duplicates',
        actionType: 'clean_storage',
      },
      relatedFrameIndex: lastFrameIdx,
      relatedTimeLabel: lastTimeLabel,
    });
  }

  const heavyStartup = state.startupApps
    .filter((app) => app.enabled && app.impact !== 'Low')
    .sort((a, b) => b.bootDelaySec - a.bootDelaySec);

  if (heavyStartup.length > 0) {
    const topApp = heavyStartup[0];
    const totalBootDelay = heavyStartup.reduce((s, a) => s + a.bootDelaySec, 0);
    findings.push({
      id: `inv-startup-${topApp.id}`,
      rankScore: Math.round(30 + topApp.bootDelaySec * 1.1),
      severity: topApp.impact,
      rootCause: `Startup Boot Overhead from ${topApp.name} (+${topApp.bootDelaySec}s delay)`,
      confidencePct: topApp.decisionConfidencePct,
      startedTime: state.timelineSnapshots[0]?.timeLabel ?? 'Boot',
      impact: `${heavyStartup.length} enabled startup items add ${totalBootDelay}s to boot initialization`,
      trigger: `${topApp.name} (${topApp.publisher}) auto-launch registered at login`,
      evidence: heavyStartup.slice(0, 3).map((app) => ({
        id: `ev-startup-${app.id}`,
        source: 'Startup' as const,
        title: `${app.name} (${app.publisher})`,
        detail: app.recommendation,
        metric: `+${app.bootDelaySec}s boot · ${app.impact} impact`,
      })),
      affectedProcesses: [],
      potentialRecovery: {
        ramGb: 0,
        cpuPct: 2,
        storageGb: 0,
        bootSec: topApp.bootDelaySec,
        healthGainPts: 3,
        summaryLabel: `-${topApp.bootDelaySec}s boot latency`,
      },
      recommendedFix: `Disable ${topApp.name} auto-start (${topApp.recommendation})`,
      oneClickAction: {
        id: `act-startup-${topApp.id}`,
        label: `Disable ${topApp.name} Auto-Start (-${topApp.bootDelaySec}s)`,
        description: `Removes ${topApp.name} from critical boot path while keeping manual launch`,
        actionType: 'disable_startup',
        targetId: topApp.id,
      },
      relatedFrameIndex: 0,
      relatedTimeLabel: state.timelineSnapshots[0]?.timeLabel ?? '2:00 PM',
    });
  }

  return findings;
}

export function investigateSystem(
  state: CortexState,
  options: InvestigationOptions = {},
): InvestigationReport {
  const snapshots = state.timelineSnapshots;
  const health = computeHealthBreakdown(state);
  const baselineSnap = snapshots[0];
  const latestSnap = snapshots[snapshots.length - 1];
  const correlatedTimeline = collectCorrelatedTimeline(snapshots);
  const dependencyNodesAnalyzed = state.processes.reduce(
    (sum, p) => sum + p.children.length,
    0,
  );

  const candidates: Array<Omit<InvestigationFinding, 'rank'>> = [];

  // 1. Analyze processes + dependency graphs + Digital Twin events
  const actionableProcs = state.processes.filter(
    (p) => !p.optimized && (p.isLeakSuspected || p.impact === 'High'),
  );
  for (const proc of actionableProcs) {
    candidates.push(buildProcessRootCauseFinding(state, proc, state.incidents));
  }

  // 2. Analyze any Monitoring incidents not already captured directly by a process finding
  const coveredIncidentIds = new Set(
    candidates.map((c) => c.relatedIncidentId).filter((v): v is string => Boolean(v)),
  );
  for (const inc of state.incidents) {
    if (inc.status === 'Monitoring' && !coveredIncidentIds.has(inc.id)) {
      candidates.push(buildMonitoringIncidentFinding(state, inc));
    }
  }

  // 3. Analyze storage caches & startup boot overhead
  candidates.push(...buildStorageOrStartupFindings(state));

  // 4. Fallback Nominal Verification if everything is clean
  if (candidates.length === 0) {
    const lastIdx = Math.max(0, snapshots.length - 1);
    const ramPct = computeRamPct(state.metrics);
    const diskPct = computeDiskPct(state.metrics);
    candidates.push({
      id: 'inv-nominal-verified',
      rankScore: 100,
      severity: 'Low',
      rootCause: 'All Monitored Subsystems Operating Within Nominal Baseline',
      confidencePct: 98,
      startedTime: latestSnap?.timeLabel ?? 'Now',
      impact: `Health ${health.score}/100 · RAM ${ramPct}% · CPU ${state.metrics.cpuPct}% · Disk ${diskPct}%`,
      trigger: 'Full Digital Twin, Process Dependency Graph & Incident verification scan',
      evidence: [
        {
          id: 'ev-nominal-twin',
          source: 'Digital Twin',
          title: `${snapshots.length} Digital Twin snapshots verified`,
          detail: 'No active memory leaks, CPU saturation events, or unresolved bottlenecks detected.',
          metric: `Health ${health.score}/100`,
          frameIndex: lastIdx,
          timeLabel: latestSnap?.timeLabel,
        },
        {
          id: 'ev-nominal-procs',
          source: 'Process Graph',
          title: `${state.processes.length} parent processes & ${dependencyNodesAnalyzed} child nodes balanced`,
          detail: 'All heavy renderer and extension host workers are suspended or within target envelopes.',
          metric: `${state.metrics.ramUsedGb}/${state.metrics.ramTotalGb} GB RAM`,
        },
      ],
      affectedProcesses: state.processes.slice(0, 2).map(buildAffectedProcessSummary),
      potentialRecovery: {
        ramGb: 0,
        cpuPct: 0,
        storageGb: 0,
        bootSec: 0,
        healthGainPts: 0,
        summaryLabel: 'System Optimized',
      },
      recommendedFix: 'Continue passive Digital Twin monitoring and scheduled rule automation.',
      oneClickAction: {
        id: 'act-nominal-recheck',
        label: 'Apply Balanced Guardrails',
        description: 'Keeps active goal profile and telemetry rules locked in',
        actionType: 'optimize_all',
      },
      relatedFrameIndex: lastIdx,
      relatedTimeLabel: latestSnap?.timeLabel ?? 'Now',
    });
  }

  // Rank candidates by rankScore descending
  candidates.sort((a, b) => b.rankScore - a.rankScore);
  const findings: InvestigationFinding[] = candidates.map((item, idx) => ({
    ...item,
    rank: idx + 1,
  }));

  // Resolve primary selection (respect focusIncidentId or focusProcessId if requested)
  let primary = findings[0];
  if (options.focusIncidentId) {
    const matched = findings.find((f) => f.relatedIncidentId === options.focusIncidentId);
    if (matched) primary = matched;
  } else if (options.focusProcessId) {
    const matched = findings.find(
      (f) =>
        f.dependencyProcessId === options.focusProcessId ||
        f.affectedProcesses.some((p) => p.processId === options.focusProcessId),
    );
    if (matched) primary = matched;
  }

  const activeIncidentsCount = state.incidents.filter(
    (i) => i.status === 'Monitoring',
  ).length;

  const systemStatus: InvestigationReport['systemStatus'] =
    health.score >= 85 && activeIncidentsCount === 0
      ? 'Nominal'
      : health.score >= 70
        ? 'Attention'
        : 'Degraded';

  const totalRecoverableRam = round1(
    actionableProcs.reduce((sum, p) => sum + p.estimatedSavingsGb, 0),
  );

  const executiveSummary =
    systemStatus === 'Nominal'
      ? `Correlated ${snapshots.length} Digital Twin snapshots, ${state.incidents.length} incidents, and ${dependencyNodesAnalyzed} process dependency nodes. System is healthy at ${health.score}/100.`
      : `Analyzed ${snapshots.length} Digital Twin frames, ${correlatedTimeline.length} timeline events, and ${dependencyNodesAnalyzed} process nodes. Primary root cause: ${primary.rootCause} (${primary.confidencePct}% confidence, ${totalRecoverableRam} GB RAM recoverable).`;

  return {
    id: `inv-report-${snapshots.length}-${state.metrics.ramUsedGb}-${activeIncidentsCount}`,
    generatedAt: options.timestampIso ?? new Date().toISOString(),
    triggerSource: options.triggerSource ?? 'Command Center',
    systemStatus,
    executiveSummary,
    scope: {
      snapshotsAnalyzed: snapshots.length,
      incidentsAnalyzed: state.incidents.length,
      activeIncidentsCount,
      timelineEventsCorrelated: correlatedTimeline.length,
      processesAnalyzed: state.processes.length,
      dependencyNodesAnalyzed,
      timelineRange:
        baselineSnap && latestSnap
          ? `${baselineSnap.timeLabel} → ${latestSnap.timeLabel}`
          : 'Live',
      currentHealthScore: health.score,
      baselineHealthScore: baselineSnap?.healthScore ?? health.score,
    },
    findings,
    primaryFindingId: primary.id,
    correlatedTimeline,
  };
}
