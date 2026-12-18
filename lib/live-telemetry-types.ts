import type { ProcessEntry, StorageNode, SystemMetrics, TelemetryPoint } from './cortex-types';

/**
 * Live telemetry contract (Sprint 0).
 *
 * Honesty rules baked into the type:
 * - `coverage` MUST accompany every patch. Metrics the OS cannot provide on
 *   this platform are reported as 0 AND listed in `coverage.unavailable`.
 *   Live patches never fabricate values.
 * - Fields suffixed `estimated*` on processes are rule-based heuristics
 *   derived from measured CPU/RAM, not measurements.
 */

export interface LiveMetricCoverage {
  /** Metric fields populated from real OS sensors this collection. */
  measured: string[];
  /** Metric fields reported as 0 because no portable sensor exists. */
  unavailable: string[];
  /** Human-readable caveats about how values were derived. */
  notes: string[];
}

export interface LiveTelemetryPatch {
  schemaVersion: 1;
  /** Monotonic collection counter (server-side). */
  tick: number;
  collectedAtIso: string;
  /** Interval the collector samples at, in milliseconds. */
  intervalMs: number;
  /** OS platform the collector is running on ('linux' | 'win32' | 'darwin'). */
  platform: string;
  /** Total number of real OS processes observed this collection. */
  processCount: number;
  metrics: SystemMetrics;
  /** Top real processes by resident memory with real ppid children. */
  processes: ProcessEntry[];
  /** Real filesystem mounts (sizeGb = used bytes on the mount). */
  storageNodes: StorageNode[];
  telemetryPoint: TelemetryPoint;
  coverage: LiveMetricCoverage;
}

/**
 * Sprint 1 — Real Digital Twin contracts.
 *
 * Same honesty rules as telemetry: everything here is either read from the
 * real OS or explicitly listed in `coverage.unavailable`. No fabrication.
 */

/** One entry from a real OS event log (journalctl / syslog / dmesg / Event Log / log show). */
export interface OsLogEvent {
  id: string;
  /** Best-effort ISO timestamp; null when the source line carries no parseable time. */
  timestampIso: string | null;
  /** Where the line came from, e.g. "journalctl", "/var/log/syslog", "Get-WinEvent". */
  source: string;
  level: 'error' | 'warn' | 'info' | 'unknown';
  message: string;
}

/** A real delta between two consecutive telemetry patches. */
export interface RealMetricDelta {
  metric: string;
  from: number;
  to: number;
  delta: number;
}

export interface RealProcessChange {
  pid: number;
  name: string;
  fromGb: number;
  toGb: number;
}

/** Diff of two real patches — what ACTUALLY changed on the machine. */
export interface RealWhatChanged {
  sinceIso: string;
  untilIso: string;
  metricDeltas: RealMetricDelta[];
  newProcessNames: string[];
  exitedProcessNames: string[];
  topRamMovers: RealProcessChange[];
  notes: string[];
}

/** Daily archive file statistics as they exist on disk. */
export interface TwinArchiveDayStat {
  file: string;
  lines: number;
  bytes: number;
}

export interface TwinArchiveStatsPayload {
  dataDir: string;
  retentionDays: number;
  archivedPatches: number;
  days: TwinArchiveDayStat[];
  lastArchiveIso: string | null;
  lastError: string | null;
}

export interface LiveTwinSummary {
  schemaVersion: 1;
  collectedAtIso: string;
  platform: string;
  startup: {
    items: import('./cortex-types').StartupApp[];
    coverage: LiveMetricCoverage;
  };
  events: {
    items: OsLogEvent[];
    coverage: LiveMetricCoverage;
  };
  changedSincePrevious: RealWhatChanged | null;
  archive: TwinArchiveStatsPayload;
}
