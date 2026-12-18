import os from 'node:os';
import { getCore } from '@/core/bootstrap';
import { collectOsEvents } from '@/core/twin/eventlog';
import { collectStartupItems } from '@/core/twin/startup';
import type { LiveTwinSummary } from '@/lib/live-telemetry-types';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/**
 * Real Digital Twin summary (Sprint 1, read-only).
 *
 * GET /api/live/twin
 *   → LiveTwinSummary: real startup items, real OS event tail, the real diff
 *     between the last two telemetry patches, and disk-archive stats.
 *
 * Startup/event collection spawns OS queries, so results are cached for
 * CACHE_TTL_MS per process. `?refresh=1` bypasses the cache.
 */

const CACHE_TTL_MS = 60_000;

interface TwinCache {
  atMs: number;
  startup: LiveTwinSummary['startup'];
  events: LiveTwinSummary['events'];
}

const cacheGlobal = globalThis as { __cortexTwinCache__?: TwinCache };

async function collectTwinParts(force: boolean): Promise<TwinCache> {
  const cached = cacheGlobal.__cortexTwinCache__;
  if (!force && cached && Date.now() - cached.atMs < CACHE_TTL_MS) {
    return cached;
  }
  const [startup, events] = await Promise.all([
    collectStartupItems(),
    collectOsEvents(),
  ]);
  const fresh: TwinCache = { atMs: Date.now(), startup, events };
  cacheGlobal.__cortexTwinCache__ = fresh;
  return fresh;
}

export async function GET(request: Request): Promise<Response> {
  const url = new URL(request.url);
  const force = url.searchParams.get('refresh') === '1';
  const core = await getCore();

  const parts = await collectTwinParts(force);

  const payload: LiveTwinSummary = {
    schemaVersion: 1,
    collectedAtIso: new Date().toISOString(),
    platform: os.platform(),
    startup: parts.startup,
    events: parts.events,
    changedSincePrevious: core.whatChanged(),
    archive: core.archiveStats(),
  };

  return Response.json(payload, {
    headers: { 'cache-control': 'no-store, max-age=0' },
  });
}
