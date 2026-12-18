import type { LiveTelemetryPatch, RealWhatChanged } from '@/lib/live-telemetry-types';

/**
 * Real What-Changed engine (Sprint 1).
 *
 * Diffs two REAL telemetry patches — never store state. The output feeds the
 * "What changed?" question with measured deltas only.
 */

const METRIC_KEYS = [
  'cpuPct',
  'ramUsedGb',
  'ramCachedGb',
  'diskUsedGb',
  'networkDownMbps',
  'networkUpMbps',
] as const;

const TOP_MOVERS = 5;
/** Only report RAM movers above this delta (GB) to cut noise. */
const MOVER_MIN_DELTA_GB = 0.05;

interface ProcIndex {
  pid: number;
  name: string;
  ramGb: number;
}

function indexProcesses(patch: LiveTelemetryPatch): Map<number, ProcIndex> {
  const map = new Map<number, ProcIndex>();
  for (const proc of patch.processes) {
    const pid = Number(proc.id.slice(2)); // ids look like "p-1234"
    if (!Number.isFinite(pid)) continue;
    map.set(pid, { pid, name: proc.name, ramGb: proc.ramGb });
  }
  return map;
}

export function diffPatches(
  previous: LiveTelemetryPatch,
  current: LiveTelemetryPatch,
): RealWhatChanged {
  const metricDeltas = METRIC_KEYS.map((key) => {
    const from = previous.metrics[key];
    const to = current.metrics[key];
    return {
      metric: key,
      from,
      to,
      delta: Math.round((to - from) * 100) / 100,
    };
  });

  const prev = indexProcesses(previous);
  const cur = indexProcesses(current);

  const newProcessNames: string[] = [];
  for (const [pid, proc] of cur) {
    if (!prev.has(pid)) newProcessNames.push(`${proc.name} (pid ${pid})`);
  }
  const exitedProcessNames: string[] = [];
  for (const [pid, proc] of prev) {
    if (!cur.has(pid)) exitedProcessNames.push(`${proc.name} (pid ${pid})`);
  }

  const movers: RealWhatChanged['topRamMovers'] = [];
  for (const [pid, proc] of cur) {
    const before = prev.get(pid);
    if (!before) continue;
    const delta = proc.ramGb - before.ramGb;
    if (Math.abs(delta) < MOVER_MIN_DELTA_GB) continue;
    movers.push({
      pid,
      name: proc.name,
      fromGb: before.ramGb,
      toGb: proc.ramGb,
    });
  }
  movers.sort((a, b) => Math.abs(b.toGb - b.fromGb) - Math.abs(a.toGb - a.fromGb));

  const notes: string[] = [
    `Process diffs cover the top ${previous.processes.length}→${current.processes.length} memory-resident processes per patch; short-lived processes between ticks are not tracked.`,
    'newProcessNames/exitedProcessNames are computed from pid sets — a pid reuse across ticks would masquerade as "new".',
  ];
  if (previous.processCount !== current.processCount) {
    notes.push(`Total OS process count changed ${previous.processCount} → ${current.processCount}.`);
  }

  return {
    sinceIso: previous.collectedAtIso,
    untilIso: current.collectedAtIso,
    metricDeltas,
    newProcessNames: newProcessNames.slice(0, 12),
    exitedProcessNames: exitedProcessNames.slice(0, 12),
    topRamMovers: movers.slice(0, TOP_MOVERS),
    notes,
  };
}
