import { z } from 'zod';
import { getCore } from '@/core/bootstrap';
import type { WatchRule } from '@/core/watch/engine';
import { guardMutation } from '@/lib/mutation-guard';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/**
 * Watch rules API (Sprint 6).
 *
 * GET  /api/watch           → rules + recent firings (real telemetry driven)
 * POST /api/watch           → upsert a rule (observation only — firings
 *                             record alerts, they NEVER auto-execute actions)
 *
 * The evaluation runs on every real telemetry tick inside the core; this
 * route only reads and configures.
 *
 * POST is a mutating route: bearer token required (401) + per-IP rate
 * limit (429). GET stays public read-only.
 */

const RuleSchema = z.object({
  id: z.string().min(1).max(100),
  name: z.string().min(1).max(120),
  metric: z.enum(['cpuPct', 'ramUsedGb', 'ramPct', 'diskPct', 'processCount']),
  comparator: z.enum(['>', '<']),
  threshold: z.number().finite(),
  forTicks: z.number().int().min(1).max(600),
  enabled: z.boolean(),
  cooldownSec: z.number().int().min(5).max(86_400),
  suggestedActionType: z.string().min(1).max(100).optional(),
});

export async function GET(): Promise<Response> {
  const core = await getCore();
  const watch = core.watch();
  return Response.json(
    {
      rules: watch.listRules(),
      firings: watch.recentFirings(50),
    },
    { headers: { 'cache-control': 'no-store, max-age=0' } },
  );
}

export async function POST(request: Request): Promise<Response> {
  const blocked = guardMutation(request);
  if (blocked) return blocked;
  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return Response.json({ error: 'body must be JSON' }, { status: 400 });
  }
  const parsed = RuleSchema.safeParse(body);
  if (!parsed.success) {
    return Response.json({ error: `invalid rule: ${parsed.error.issues[0]?.message}` }, { status: 400 });
  }
  // Suggested actions must reference registry types — validate against it.
  if (parsed.data.suggestedActionType) {
    const { getAction } = await import('@/core/exec/registry');
    if (!getAction(parsed.data.suggestedActionType)) {
      return Response.json(
        { error: `suggestedActionType is not a registered action: ${parsed.data.suggestedActionType}` },
        { status: 400 },
      );
    }
  }
  const core = await getCore();
  core.watch().upsertRule(parsed.data as WatchRule);
  return Response.json({ ok: true, rules: core.watch().listRules() });
}
