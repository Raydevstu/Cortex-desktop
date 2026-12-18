import { getCore } from '@/core/bootstrap';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/**
 * Health/status probe for the live telemetry core. Returns the process
 * identity and the latest collection summary. Tier-0 read-only; also used
 * by the Electron shell to wait for server readiness.
 */
export async function GET(): Promise<Response> {
  const core = await getCore();
  const info = core.info();
  const latest = core.latestPatch();

  return Response.json(
    {
      source: 'live',
      pid: info.pid,
      platform: info.platform,
      intervalMs: info.intervalMs,
      startedAtMs: info.startedAtMs,
      tickCount: info.tickCount,
      lastError: info.lastError,
      lastPatch: latest
        ? {
            tick: latest.tick,
            collectedAtIso: latest.collectedAtIso,
            processCount: latest.processCount,
            cpuPct: latest.metrics.cpuPct,
            ramUsedGb: latest.metrics.ramUsedGb,
            coverage: latest.coverage,
          }
        : null,
    },
    { headers: { 'cache-control': 'no-store, max-age=0' } },
  );
}
