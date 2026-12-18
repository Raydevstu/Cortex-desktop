import { EventEmitter } from 'node:events';
import { collectLiveTelemetry } from './telemetry/collector';
import { TwinDiskArchive } from './twin/archive';
import { diffPatches } from './twin/whatchanged';
import { WatchEngine, type WatchFiring, type WatchRule } from './watch/engine';
import type { LiveTelemetryPatch, RealWhatChanged, TwinArchiveStatsPayload } from '@/lib/live-telemetry-types';

/**
 * Process-level singleton for the live telemetry core (Sprint 0).
 *
 * Guarded on globalThis so Next.js dev hot reloads do not spawn duplicate
 * collectors. Sprint 0 runs it inside the server runtime; when the execution
 * bridge arrives (Sprint 2+) the same modules move into the Electron main
 * process and are reached over loopback RPC — the contracts stay identical.
 */

const DEFAULT_TICK_MS = 2_000;
const MIN_TICK_MS = 500;
const MAX_TICK_MS = 60_000;

export interface CoreInfo {
  pid: number;
  platform: string;
  intervalMs: number;
  startedAtMs: number;
  tickCount: number;
  lastError: string | null;
  lastPatchIso: string | null;
}

export interface LiveCore {
  bus: EventEmitter;
  info(): CoreInfo;
  latestPatch(): LiveTelemetryPatch | null;
  /** Last two real patches, oldest first — input for What-Changed. */
  lastTwoPatches(): LiveTelemetryPatch[];
  /** Real diff between the last two patches, or null before two exist. */
  whatChanged(): RealWhatChanged | null;
  archive(): TwinDiskArchive;
  archiveStats(): TwinArchiveStatsPayload;
  watch(): WatchEngine;
}

interface CoreGlobal {
  __cortexLiveCore__?: Promise<LiveCore>;
}

function resolveTickIntervalMs(): number {
  const raw = Number.parseInt(process.env.CORTEX_TICK_MS ?? '', 10);
  if (!Number.isFinite(raw)) return DEFAULT_TICK_MS;
  return Math.min(MAX_TICK_MS, Math.max(MIN_TICK_MS, raw));
}

async function createCore(): Promise<LiveCore> {
  const bus = new EventEmitter();
  bus.setMaxListeners(100);
  const info: CoreInfo = {
    pid: process.pid,
    platform: process.platform,
    intervalMs: resolveTickIntervalMs(),
    startedAtMs: Date.now(),
    tickCount: 0,
    lastError: null,
    lastPatchIso: null,
  };
  let latest: LiveTelemetryPatch | null = null;
  const recentRing: LiveTelemetryPatch[] = [];
  const diskArchive = new TwinDiskArchive();
  const watchEngine = new WatchEngine();
  let collecting = false;

  const tick = async (): Promise<void> => {
    if (collecting) {
      // A slow collector (e.g. first WMI query on Windows) must not stack.
      return;
    }
    collecting = true;
    const tickNumber = info.tickCount + 1;
    try {
      const patch = await collectLiveTelemetry({
        tick: tickNumber,
        intervalMs: info.intervalMs,
      });
      latest = patch;
      recentRing.push(patch);
      if (recentRing.length > 30) recentRing.shift();
      diskArchive.maybeArchive(patch);
      const firings: WatchFiring[] = watchEngine.evaluate(patch);
      if (firings.length > 0) bus.emit('watchFired', firings);
      info.tickCount = tickNumber;
      info.lastPatchIso = patch.collectedAtIso;
      info.lastError = null;
      bus.emit('patch', patch);
    } catch (error) {
      info.lastError = error instanceof Error ? error.message : String(error);
      bus.emit('telemetryError', error instanceof Error ? error : new Error(info.lastError));
    } finally {
      collecting = false;
    }
  };

  // Prime immediately so the first SSE subscriber gets data without waiting
  // for the first interval.
  await tick();
  diskArchive.init();
  const timer = setInterval(() => {
    void tick();
  }, info.intervalMs);
  timer.unref?.();

  return {
    bus,
    info: () => ({ ...info }),
    latestPatch: () => latest,
    lastTwoPatches: () => recentRing.slice(-2),
    whatChanged: () => {
      if (recentRing.length < 2) return null;
      const [prev, cur] = recentRing.slice(-2);
      return diffPatches(prev, cur);
    },
    archive: () => diskArchive,
    archiveStats: () => diskArchive.stats(),
    watch: () => watchEngine,
  };
}

export function getCore(): Promise<LiveCore> {
  const g = globalThis as CoreGlobal;
  g.__cortexLiveCore__ ??= createCore();
  return g.__cortexLiveCore__;
}
