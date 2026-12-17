import os from 'node:os';
import { CortexBus } from './bus';
import { collectLiveTelemetry } from './telemetry/collect';
import type { LiveTelemetryPatch } from '@/lib/cortex-types';

/**
 * Cortex core bootstrap (Sprint 0: telemetry only).
 *
 * The core is a process-level singleton (guarded on globalThis so Next dev
 * hot reloads do not spawn duplicate collectors). Sprint 0 runs it inside the
 * server runtime; when the execution bridge arrives (Sprint 2+) the same
 * modules move into the Electron main process and are reached over loopback
 * RPC — the bus/collector contracts stay identical.
 */

const DEFAULT_TICK_MS = 2_000;
const MIN_TICK_MS = 500;
const MAX_TICK_MS = 60_000;

export interface CortexCoreInfo {
  pid: number;
  platform: string;
  release: string;
  hostname: string;
  intervalMs: number;
  startedAtMs: number;
  tickCount: number;
  lastError: string | null;
  lastPatchIso: string | null;
}

export interface CortexCore {
  bus: CortexBus;
  info(): CortexCoreInfo;
  latestPatch(): LiveTelemetryPatch | null;
}

interface CoreGlobal {
  __cortexCore__?: Promise<CortexCore>;
}

function resolveTickIntervalMs(): number {
  const raw = Number.parseInt(process.env.CORTEX_TICK_MS ?? '', 10);
  if (!Number.isFinite(raw)) return DEFAULT_TICK_MS;
  return Math.min(MAX_TICK_MS, Math.max(MIN_TICK_MS, raw));
}

async function createCore(): Promise<CortexCore> {
  const bus = new CortexBus();
  const info: CortexCoreInfo = {
    pid: process.pid,
    platform: os.platform(),
    release: os.release(),
    hostname: os.hostname(),
    intervalMs: resolveTickIntervalMs(),
    startedAtMs: Date.now(),
    tickCount: 0,
    lastError: null,
    lastPatchIso: null,
  };
  let latest: LiveTelemetryPatch | null = null;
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
      info.tickCount = tickNumber;
      info.lastPatchIso = patch.collectedAtIso;
      info.lastError = null;
      bus.emitPatch(patch);
    } catch (error) {
      info.lastError = error instanceof Error ? error.message : String(error);
      bus.emitTelemetryError(error instanceof Error ? error : new Error(info.lastError));
    } finally {
      collecting = false;
    }
  };

  // Prime immediately so the first SSE subscriber gets data without waiting
  // for the first interval.
  await tick();
  setInterval(() => {
    void tick();
  }, info.intervalMs);

  return {
    bus,
    info: () => ({ ...info }),
    latestPatch: () => latest,
  };
}

export function getCore(): Promise<CortexCore> {
  const g = globalThis as CoreGlobal;
  g.__cortexCore__ ??= createCore();
  return g.__cortexCore__;
}
