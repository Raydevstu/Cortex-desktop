import type {
  ActivityEvent,
  CortexState,
  DetectionBookkeeping,
  ImpactLevel,
  IncidentReport,
  ProcessEntry,
  TimelineMarkerCategory,
} from './cortex-types';

export type ActivityEntry = ActivityEvent;

export interface DetectionConfig {
  cpuPct: number;
  ramPct: number;
  diskPct: number;
  sustainChecks: number;
  clearChecks: number;
  leakGrowthFactor: number;
  correlationWindowMs: number;
}

/**
 * Thresholds are calibrated to be reachable by the local telemetry simulation
 * (`tickLiveTelemetry` clamps CPU to <= 95% and RAM used to <= ramTotalGb - 1 GB).
 */
export const DEFAULT_DETECTION_CONFIG: DetectionConfig = {
  cpuPct: 85,
  ramPct: 90,
  diskPct: 90,
  sustainChecks: 3,
  clearChecks: 3,
  leakGrowthFactor: 1.6,
  correlationWindowMs: 120_000,
};

export interface DetectionResult {
  incidents: IncidentReport[];
  processes: ProcessEntry[];
  activity: ActivityEntry[];
  detection: Record<string, DetectionBookkeeping>;
  createdIds: string[];
  resolvedIds: string[];
}

interface CorrelationContext {
  hasCorrelation: boolean;
  markerSummary?: string;
  offenderSummary?: string;
}

interface CandidateCheck {
  key: string;
  type: 'cpu' | 'ram' | 'disk' | 'memory_leak';
  breached: boolean;
  severity: ImpactLevel;
  title: string;
  rootCause: string;
  impactSummary: string;
  affectedProcesses: string[];
  correlated: boolean;
  leakProcessId?: string;
}

const RELEVANT_MARKERS = new Set<TimelineMarkerCategory>([
  'cpu_spike',
  'system_update',
  'memory_leak',
  'app_launch',
]);

function computeRamPctLocal(state: CortexState): number {
  if (state.metrics.ramTotalGb <= 0) return 0;
  return Math.round((state.metrics.ramUsedGb / state.metrics.ramTotalGb) * 100);
}

function computeDiskPctLocal(state: CortexState): number {
  if (state.metrics.diskTotalGb <= 0) return 0;
  return Math.round((state.metrics.diskUsedGb / state.metrics.diskTotalGb) * 100);
}

function formatClock(now: number): string {
  return new Date(now).toLocaleTimeString([], {
    hour: 'numeric',
    minute: '2-digit',
  });
}

function formatActivityClock(now: number): string {
  return new Date(now).toLocaleTimeString([], { hour12: false });
}

function formatElapsedDuration(detectedIso: string, now: number): string {
  const startMs = Date.parse(detectedIso);
  if (!Number.isFinite(startMs) || now <= startMs) return 'Ongoing';
  const mins = Math.round((now - startMs) / 60_000);
  if (mins < 1) return '< 1 min';
  return `${mins}m`;
}

export function isProcessLeakTrending(
  proc: ProcessEntry,
  config: DetectionConfig = DEFAULT_DETECTION_CONFIG,
): boolean {
  if (proc.optimized) return false;
  const trend = proc.memoryTrendGb;
  if (trend.length < 2) return false;
  const first = trend[0];
  const prev = trend[trend.length - 2];
  const last = trend[trend.length - 1];
  if (last <= first || last < prev) return false;
  if (first > 0) {
    return last / first >= config.leakGrowthFactor;
  }
  return last - first >= config.leakGrowthFactor;
}

function hasTwinRamLeakGrowth(
  state: CortexState,
  now: number,
  config: DetectionConfig,
): boolean {
  const recent = state.timelineSnapshots.filter((snap) => {
    const ts = Date.parse(snap.timestampIso);
    return Number.isFinite(ts) && now - ts <= config.correlationWindowMs;
  });
  if (recent.length < 2) return false;
  const first = recent[0];
  const last = recent[recent.length - 1];
  if (first.ramUsedGb <= 0) return false;
  return last.ramUsedGb / first.ramUsedGb >= config.leakGrowthFactor;
}

function findRecentCorrelatedMarkers(
  state: CortexState,
  now: number,
  windowMs: number,
): string[] {
  const labels: string[] = [];
  for (const snap of state.timelineSnapshots) {
    const ts = Date.parse(snap.timestampIso);
    if (!Number.isFinite(ts)) continue;
    const delta = now - ts;
    if (delta < 0 || delta > windowMs) continue;

    for (const marker of snap.markers) {
      if (RELEVANT_MARKERS.has(marker)) {
        const matchEv = snap.correlatedEvents.find((ev) => ev.category === marker);
        labels.push(matchEv ? `${marker} (${matchEv.label})` : marker);
      }
    }
  }
  return Array.from(new Set(labels));
}

function evaluateCorrelation(
  state: CortexState,
  now: number,
  metricType: 'cpu' | 'ram' | 'disk' | 'memory_leak',
  offender: ProcessEntry | undefined,
  config: DetectionConfig,
): CorrelationContext {
  const markers = findRecentCorrelatedMarkers(state, now, config.correlationWindowMs);
  const markerSummary = markers.length > 0 ? markers.slice(0, 2).join(', ') : undefined;

  let offenderSummary: string | undefined;
  if (offender && !offender.optimized) {
    if (metricType === 'cpu' && offender.cpuPct > 0) {
      offenderSummary = `${offender.name} (${offender.executable} at ${offender.cpuPct}% CPU)`;
    } else if (
      (metricType === 'ram' || metricType === 'memory_leak') &&
      offender.ramGb > 0
    ) {
      offenderSummary = `${offender.name} (${offender.executable} holding ${offender.ramGb} GB RAM)`;
    } else if (metricType === 'disk' && offender.diskIoMbps >= 20) {
      offenderSummary = `${offender.name} (${offender.executable} at ${offender.diskIoMbps} MB/s I/O)`;
    }
  } else if (metricType === 'disk') {
    const activeCleanup = state.cleanupCandidates.some((c) => !c.cleaned && c.sizeGb > 0);
    if (activeCleanup) {
      offenderSummary = 'Uncleaned cache/temp accumulation on C:\\';
    }
  }

  return {
    hasCorrelation: Boolean(markerSummary || offenderSummary),
    markerSummary,
    offenderSummary,
  };
}

function allocateIncidentIdentity(
  existing: IncidentReport[],
  now: number,
  offset: number,
): { id: string; incidentCode: string } {
  const existingIds = new Set(existing.map((i) => i.id));
  const existingCodes = new Set(existing.map((i) => i.incidentCode));

  let maxNum = 193;
  for (const inc of existing) {
    const m = inc.incidentCode.match(/(\d+)/);
    if (m) {
      const parsed = Number.parseInt(m[1], 10);
      if (Number.isFinite(parsed) && parsed > maxNum) {
        maxNum = parsed;
      }
    }
  }

  let seq = maxNum + 1 + offset;
  let id = `inc-${now}-${seq}`;
  let incidentCode = `INC-${seq}`;
  while (existingIds.has(id) || existingCodes.has(incidentCode)) {
    seq += 1;
    id = `inc-${now}-${seq}`;
    incidentCode = `INC-${seq}`;
  }
  return { id, incidentCode };
}

function parseIncidentKeyType(key: string): string {
  const colonIdx = key.indexOf(':');
  return colonIdx >= 0 ? key.slice(0, colonIdx) : key;
}

export function isIncidentConditionCleared(
  incident: IncidentReport,
  state: CortexState,
  config: DetectionConfig = DEFAULT_DETECTION_CONFIG,
): boolean {
  const kind = parseIncidentKeyType(incident.key);
  const ramPct = computeRamPctLocal(state);
  const diskPct = computeDiskPctLocal(state);

  if (kind === 'cpu') {
    if (state.metrics.cpuPct < config.cpuPct) return true;
    const primaryExec = incident.affectedProcesses[0]?.toLowerCase();
    if (primaryExec) {
      const proc = state.processes.find((p) => p.executable.toLowerCase() === primaryExec);
      if (proc?.optimized) return true;
    }
    return false;
  }

  if (kind === 'ram') {
    return ramPct < config.ramPct;
  }

  if (kind === 'process_memory') {
    const primaryExec = incident.affectedProcesses[0]?.toLowerCase();
    if (!primaryExec) return ramPct < config.ramPct;
    const proc = state.processes.find((p) => p.executable.toLowerCase() === primaryExec);
    return !proc || proc.optimized || proc.ramGb < 2.0;
  }

  if (kind === 'disk') {
    return diskPct < config.diskPct;
  }

  if (kind === 'memory_leak') {
    const primaryExec = incident.affectedProcesses[0]?.toLowerCase();
    if (!primaryExec) {
      return state.processes.every((p) => !isProcessLeakTrending(p, config));
    }
    const proc = state.processes.find((p) => p.executable.toLowerCase() === primaryExec);
    if (!proc) return true;
    return proc.optimized || !isProcessLeakTrending(proc, config);
  }

  return false;
}

export function detectIncidents(
  state: CortexState,
  now: number,
  config: DetectionConfig = DEFAULT_DETECTION_CONFIG,
): DetectionResult {
  const nowIso = new Date(now).toISOString();
  const ramPct = computeRamPctLocal(state);
  const diskPct = computeDiskPctLocal(state);

  const activeProcs = state.processes.filter((p) => !p.optimized);
  const cpuCandidates = (activeProcs.length > 0 ? activeProcs : state.processes)
    .slice()
    .sort((a, b) => b.cpuPct - a.cpuPct);
  const ramCandidates = (activeProcs.length > 0 ? activeProcs : state.processes)
    .slice()
    .sort((a, b) => b.ramGb - a.ramGb);
  const diskCandidates = (activeProcs.length > 0 ? activeProcs : state.processes)
    .slice()
    .sort((a, b) => b.diskIoMbps - a.diskIoMbps);

  const topCpu = cpuCandidates[0];
  const topRam = ramCandidates[0];
  const topDisk = diskCandidates[0];

  const candidateChecks: CandidateCheck[] = [];

  // 1. CPU sustained breach
  const cpuTargetExec = topCpu?.executable ?? 'system';
  const cpuCorrelation = evaluateCorrelation(state, now, 'cpu', topCpu, config);
  candidateChecks.push({
    key: `cpu:${cpuTargetExec}`,
    type: 'cpu',
    breached: state.metrics.cpuPct >= config.cpuPct,
    severity: state.metrics.cpuPct >= 92 ? 'High' : 'Moderate',
    title: `Sustained CPU saturation (${state.metrics.cpuPct}%)`,
    rootCause: [
      cpuCorrelation.offenderSummary
        ? `Primary contributor: ${cpuCorrelation.offenderSummary}`
        : `CPU exceeded ${config.cpuPct}% threshold`,
      cpuCorrelation.markerSummary
        ? `Correlated markers: ${cpuCorrelation.markerSummary}`
        : undefined,
    ]
      .filter(Boolean)
      .join(' · '),
    impactSummary: `CPU at ${state.metrics.cpuPct}% · ${state.metrics.cpuTempC}°C · ${state.metrics.fps} FPS`,
    affectedProcesses: topCpu ? [topCpu.executable] : ['system'],
    correlated: cpuCorrelation.hasCorrelation,
  });

  // 2. RAM sustained breach
  const ramTargetExec = topRam?.executable ?? 'system';
  const ramCorrelation = evaluateCorrelation(state, now, 'ram', topRam, config);
  candidateChecks.push({
    key: `ram:${ramTargetExec}`,
    type: 'ram',
    breached: ramPct >= config.ramPct,
    severity: ramPct >= 94 ? 'High' : 'Moderate',
    title: `Sustained memory pressure (${ramPct}% RAM)`,
    rootCause: [
      ramCorrelation.offenderSummary
        ? `Top consumer: ${ramCorrelation.offenderSummary}`
        : `RAM utilization exceeded ${config.ramPct}%`,
      ramCorrelation.markerSummary
        ? `Correlated markers: ${ramCorrelation.markerSummary}`
        : undefined,
    ]
      .filter(Boolean)
      .join(' · '),
    impactSummary: `${state.metrics.ramUsedGb} / ${state.metrics.ramTotalGb} GB (${ramPct}%)`,
    affectedProcesses: topRam ? [topRam.executable] : ['system'],
    correlated: ramCorrelation.hasCorrelation,
  });

  // 3. Disk sustained breach
  const diskCorrelation = evaluateCorrelation(state, now, 'disk', topDisk, config);
  candidateChecks.push({
    key: 'disk:system',
    type: 'disk',
    breached: diskPct >= config.diskPct,
    severity: diskPct >= 95 ? 'High' : 'Moderate',
    title: `High disk utilization (${diskPct}% on C:\\)`,
    rootCause: [
      diskCorrelation.offenderSummary ?? `Disk utilization exceeded ${config.diskPct}%`,
      diskCorrelation.markerSummary
        ? `Correlated markers: ${diskCorrelation.markerSummary}`
        : undefined,
    ]
      .filter(Boolean)
      .join(' · '),
    impactSummary: `${state.metrics.diskUsedGb} / ${state.metrics.diskTotalGb} GB used`,
    affectedProcesses: topDisk && topDisk.diskIoMbps >= 20 ? [topDisk.executable] : ['system'],
    correlated: diskCorrelation.hasCorrelation,
  });

  // 4. Memory leak trend per process (dynamic slope +/or twin RAM growth)
  const twinRamGrowing = hasTwinRamLeakGrowth(state, now, config);
  const nextProcesses = state.processes.map((proc) => {
    const trendLeak = isProcessLeakTrending(proc, config);
    const dynamicLeak =
      trendLeak || (twinRamGrowing && !proc.optimized && topRam?.id === proc.id);
    if (dynamicLeak) {
      const leakCorrelation = evaluateCorrelation(
        state,
        now,
        'memory_leak',
        proc,
        config,
      );
      const firstGb = proc.memoryTrendGb[0] ?? proc.ramGb;
      const lastGb = proc.memoryTrendGb[proc.memoryTrendGb.length - 1] ?? proc.ramGb;
      candidateChecks.push({
        key: `memory_leak:${proc.executable}`,
        type: 'memory_leak',
        breached: true,
        severity: 'High',
        title: `Sustained memory leak in ${proc.name}`,
        rootCause: [
          `Heap climbed from ${firstGb} GB to ${lastGb} GB (${proc.executable})`,
          leakCorrelation.markerSummary
            ? `Correlated markers: ${leakCorrelation.markerSummary}`
            : undefined,
        ]
          .filter(Boolean)
          .join(' · '),
        impactSummary: `${proc.name} holding ${proc.ramGb} GB RAM · leak slope >= ${config.leakGrowthFactor}x`,
        affectedProcesses: [proc.executable],
        correlated: leakCorrelation.hasCorrelation,
        leakProcessId: proc.id,
      });
      return proc.isLeakSuspected ? proc : { ...proc, isLeakSuspected: true };
    }
    return proc;
  });

  const nextDetection: Record<string, DetectionBookkeeping> = {
    ...state.detection,
  };
  let nextIncidents: IncidentReport[] = [...state.incidents];
  const activity: ActivityEntry[] = [];
  const createdIds: string[] = [];
  const resolvedIds: string[] = [];
  const latestFrameId =
    state.timelineSnapshots[state.timelineSnapshots.length - 1]?.id;

  const handledKeys = new Set<string>();

  for (const check of candidateChecks) {
    handledKeys.add(check.key);
    const prevRecord = nextDetection[check.key];
    const existingIdx = nextIncidents.findIndex(
      (inc) => inc.key === check.key && inc.status === 'Monitoring',
    );

    if (check.breached) {
      const nextBreachStreak = (prevRecord?.breachStreak ?? 0) + 1;
      nextDetection[check.key] = {
        breachStreak: nextBreachStreak,
        clearStreak: 0,
        lastSeenIso: nowIso,
      };

      if (existingIdx >= 0) {
        const existing = nextIncidents[existingIdx];
        nextIncidents[existingIdx] = {
          ...existing,
          lastSeenIso: nowIso,
          duration: formatElapsedDuration(existing.detectedIso, now),
          breachStreak: nextBreachStreak,
          clearStreak: 0,
        };
      } else if (nextBreachStreak >= config.sustainChecks && check.correlated) {
        const { id, incidentCode } = allocateIncidentIdentity(
          nextIncidents,
          now,
          createdIds.length,
        );
        const newIncident: IncidentReport = {
          id,
          key: check.key,
          incidentCode,
          title: check.title,
          rootCause: check.rootCause,
          impactSummary: check.impactSummary,
          severity: check.severity,
          duration: 'Ongoing',
          timestamp: formatClock(now),
          startTime: formatClock(now),
          detectedIso: nowIso,
          lastSeenIso: nowIso,
          breachStreak: nextBreachStreak,
          clearStreak: 0,
          affectedProcesses: check.affectedProcesses,
          ...(latestFrameId ? { frameId: latestFrameId } : {}),
          autoResolved: false,
          status: 'Monitoring',
        };
        nextIncidents = [newIncident, ...nextIncidents];
        createdIds.push(newIncident.id);
        activity.push({
          id: `act-detect-${newIncident.id}`,
          timestamp: formatActivityClock(now),
          actor: 'Cortex AI',
          summary: `Detected ${newIncident.incidentCode}: ${newIncident.title}`,
          outcome: newIncident.rootCause,
          provenance: 'estimated',
        });
      }
    } else {
      const nextClearStreak = (prevRecord?.clearStreak ?? 0) + 1;
      nextDetection[check.key] = {
        breachStreak: 0,
        clearStreak: nextClearStreak,
        lastSeenIso: prevRecord?.lastSeenIso ?? nowIso,
      };

      if (existingIdx >= 0) {
        const existing = nextIncidents[existingIdx];
        if (nextClearStreak >= config.clearChecks) {
          nextIncidents[existingIdx] = {
            ...existing,
            status: 'Resolved',
            autoResolved: true,
            lastSeenIso: nowIso,
            clearStreak: nextClearStreak,
            breachStreak: 0,
          };
          resolvedIds.push(existing.id);
          activity.push({
            id: `act-autoresolve-${existing.id}-${now}`,
            timestamp: formatActivityClock(now),
            actor: 'Cortex AI',
            summary: `Auto-resolved ${existing.incidentCode}`,
            outcome: `Condition cleared for ${nextClearStreak} checks`,
            provenance: 'estimated',
          });
        } else {
          nextIncidents[existingIdx] = {
            ...existing,
            clearStreak: nextClearStreak,
            breachStreak: 0,
          };
        }
      }
    }
  }

  // Track auto-resolve for Monitoring incidents whose key was not in candidateChecks
  // (e.g., an active cpu:other.exe or memory_leak:other.exe whose process is no longer top or stopped leaking)
  nextIncidents = nextIncidents.map((inc) => {
    if (inc.status !== 'Monitoring' || handledKeys.has(inc.key)) {
      return inc;
    }

    const cleared = isIncidentConditionCleared(
      inc,
      { ...state, processes: nextProcesses },
      config,
    );
    const prevRecord = nextDetection[inc.key];

    if (!cleared) {
      const nextBreach = (prevRecord?.breachStreak ?? inc.breachStreak ?? 0) + 1;
      nextDetection[inc.key] = {
        breachStreak: nextBreach,
        clearStreak: 0,
        lastSeenIso: nowIso,
      };
      return {
        ...inc,
        lastSeenIso: nowIso,
        duration: formatElapsedDuration(inc.detectedIso, now),
        breachStreak: nextBreach,
        clearStreak: 0,
      };
    }

    const nextClear = (prevRecord?.clearStreak ?? inc.clearStreak ?? 0) + 1;
    nextDetection[inc.key] = {
      breachStreak: 0,
      clearStreak: nextClear,
      lastSeenIso: prevRecord?.lastSeenIso ?? nowIso,
    };

    if (nextClear >= config.clearChecks) {
      resolvedIds.push(inc.id);
      activity.push({
        id: `act-autoresolve-${inc.id}-${now}`,
        timestamp: formatActivityClock(now),
        actor: 'Cortex AI',
        summary: `Auto-resolved ${inc.incidentCode}`,
        outcome: `Condition cleared for ${nextClear} checks`,
        provenance: 'estimated',
      });
      return {
        ...inc,
        status: 'Resolved',
        autoResolved: true,
        lastSeenIso: nowIso,
        clearStreak: nextClear,
        breachStreak: 0,
      };
    }

    return {
      ...inc,
      clearStreak: nextClear,
      breachStreak: 0,
    };
  });

  // Sync isLeakSuspected flag down if any memory_leak incident just auto-resolved
  const resolvedLeakExecs = new Set(
    resolvedIds
      .map((id) => nextIncidents.find((inc) => inc.id === id))
      .filter((inc): inc is IncidentReport => Boolean(inc && parseIncidentKeyType(inc.key) === 'memory_leak'))
      .flatMap((inc) => inc.affectedProcesses.map((e) => e.toLowerCase())),
  );

  const syncedProcesses =
    resolvedLeakExecs.size > 0
      ? nextProcesses.map((proc) =>
          resolvedLeakExecs.has(proc.executable.toLowerCase()) &&
          !isProcessLeakTrending(proc, config)
            ? { ...proc, isLeakSuspected: false }
            : proc,
        )
      : nextProcesses;

  return {
    incidents: nextIncidents,
    processes: syncedProcesses,
    activity,
    detection: nextDetection,
    createdIds,
    resolvedIds,
  };
}
