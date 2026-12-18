import type { CortexState } from './cortex-types';
import type { TelemetryPoint } from './cortex-types';
import type { LiveTelemetryPatch } from './live-telemetry-types';
import { tickLiveTelemetry } from './cortex-engine';

export interface TelemetrySource {
  readonly kind: 'simulated' | 'live';
  readonly label: string;
  tick(state: CortexState, step: number): CortexState;
}

export class SimulatedTelemetrySource implements TelemetrySource {
  readonly kind = 'simulated' as const;
  readonly label = 'Simulated demo telemetry';

  tick(state: CortexState, step: number): CortexState {
    return tickLiveTelemetry(state, step);
  }
}

/**
 * Live source: the Cortex core (server side) pushes real OS telemetry over
 * SSE and this source projects the freshest patch into state. It never
 * fabricates values — before the first patch arrives, tick() returns the
 * state untouched rather than inventing numbers.
 */
export class LiveTelemetrySource implements TelemetrySource {
  readonly kind = 'live' as const;
  readonly label = 'Live OS telemetry (read-only)';

  private latest: { patch: LiveTelemetryPatch; receivedAt: number } | null = null;
  private lastAppliedTick = -1;

  applyPatch(patch: LiveTelemetryPatch): void {
    this.latest = { patch, receivedAt: Date.now() };
  }

  lastPatch(): LiveTelemetryPatch | null {
    return this.latest?.patch ?? null;
  }

  lastPatchAgeMs(): number | null {
    return this.latest ? Date.now() - this.latest.receivedAt : null;
  }

  tick(state: CortexState, step: number): CortexState {
    void step; // Cadence is server-driven for live mode; kept for interface parity.
    if (!this.latest) return state;
    if (this.latest.patch.tick === this.lastAppliedTick) {
      // No new data since the last projection — return state untouched
      // instead of appending duplicate points to the time series.
      return state;
    }
    this.lastAppliedTick = this.latest.patch.tick;
    return applyLivePatch(state, this.latest.patch);
  }
}

/**
 * Pure, client-safe projection of a live telemetry patch into CortexState.
 * The server owns the telemetry slices (metrics, processes, storage
 * mounts); everything else (incidents, activity log, automation rules, DVR
 * ring) is preserved so the existing downstream pipeline (twin capture,
 * incident detection, archive mirroring) keeps running — now on real
 * numbers instead of simulated ones.
 */
function applyLivePatch(state: CortexState, patch: LiveTelemetryPatch): CortexState {
  const point: TelemetryPoint = { ...patch.telemetryPoint, label: 'Now' };

  // Same sliding-window contract as the simulated engine tick: append the
  // fresh point, keep the series length stable, label relative offsets.
  const updated1m = [...state.timeSeries['1m'].slice(1), point].map((pt, idx, arr) => ({
    ...pt,
    label: idx === arr.length - 1 ? 'Now' : `-${(arr.length - 1 - idx) * 5}s`,
  }));

  // Carry renderer-side markers (e.g. "optimized" from a demo action) across
  // patches by process id so real processes do not flicker when re-listed.
  const prevById = new Map(state.processes.map((p) => [p.id, p]));
  const processes = patch.processes.map((p) => ({
    ...p,
    optimized: prevById.get(p.id)?.optimized ?? false,
  }));

  return {
    ...state,
    metrics: patch.metrics,
    processes,
    // Only replace storage mounts when the collector actually saw one;
    // never blank the treemap on a partial collection.
    storageNodes: patch.storageNodes.length > 0 ? patch.storageNodes : state.storageNodes,
    timeSeries: {
      ...state.timeSeries,
      '1m': updated1m,
    },
  };
}

export const simulatedTelemetrySource = new SimulatedTelemetrySource();
export const liveTelemetrySource = new LiveTelemetrySource();

/** Default source remains simulated (demo safety). Kept for backwards compatibility. */
export const activeTelemetrySource: TelemetrySource = simulatedTelemetrySource;

let active: TelemetrySource = simulatedTelemetrySource;

export function getActiveTelemetrySource(): TelemetrySource {
  return active;
}

export function setActiveTelemetrySource(kind: 'simulated' | 'live'): void {
  active = kind === 'live' ? liveTelemetrySource : simulatedTelemetrySource;
}
