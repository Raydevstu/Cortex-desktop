import { getCore } from '@/core/bootstrap';
import type { LiveTelemetryPatch } from '@/lib/live-telemetry-types';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/**
 * Server-sent events stream of real OS telemetry patches (tier-0, read-only).
 *
 * Event contract:
 *   event: hello  → { pid, platform, intervalMs, tickCount }
 *   event: patch  → LiveTelemetryPatch (see lib/live-telemetry-types.ts)
 *   event: error  → { message } when a collection cycle failed
 */
export async function GET(request: Request): Promise<Response> {
  const core = await getCore();
  const encoder = new TextEncoder();

  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      let closed = false;

      const write = (event: string, data: unknown): void => {
        if (closed) return;
        try {
          controller.enqueue(
            encoder.encode(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`),
          );
        } catch {
          closed = true;
        }
      };

      const info = core.info();
      write('hello', {
        pid: info.pid,
        platform: info.platform,
        intervalMs: info.intervalMs,
        tickCount: info.tickCount,
      });

      const latest = core.latestPatch();
      if (latest) {
        write('patch', latest);
      }

      const onPatch = (patch: LiveTelemetryPatch): void => {
        write('patch', patch);
      };
      const onError = (error: Error): void => {
        write('error', { message: error.message });
      };

      core.bus.on('patch', onPatch);
      core.bus.on('telemetryError', onError);

      // Heartbeat comments keep intermediaries from buffering the stream.
      const heartbeat = setInterval(() => {
        if (closed) return;
        try {
          controller.enqueue(encoder.encode(`: ping ${Date.now()}\n\n`));
        } catch {
          closed = true;
        }
      }, 15_000);
      heartbeat.unref?.();

      const cleanup = (): void => {
        if (closed) return;
        closed = true;
        clearInterval(heartbeat);
        core.bus.off('patch', onPatch);
        core.bus.off('telemetryError', onError);
        try {
          controller.close();
        } catch {
          // Already closed by the transport.
        }
      };

      request.signal.addEventListener('abort', cleanup);
    },
  });

  return new Response(stream, {
    headers: {
      'content-type': 'text/event-stream; charset=utf-8',
      'cache-control': 'no-store, max-age=0, no-transform',
      connection: 'keep-alive',
      'x-accel-buffering': 'no',
    },
  });
}
