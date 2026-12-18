import { z } from 'zod';
import { undoAction } from '@/core/exec/executor';
import { guardMutation } from '@/lib/mutation-guard';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/**
 * POST /api/actions/undo — run an action's registered inverse.
 * Body: { type, args, result } where `result` is the ActionResult previously
 * returned by a verified execute (it carries the undoToken for trash).
 *
 * Mutating route: requires the CORTEX_API_TOKEN bearer (401) and passes the
 * per-IP token bucket (429).
 */

const BodySchema = z.object({
  type: z.string().min(1),
  args: z.unknown().optional(),
  result: z.object({
    ok: z.boolean(),
    summary: z.string(),
    evidence: z.array(z.string()),
    error: z.string().optional(),
    undoToken: z.string().optional(),
  }),
});

export async function POST(request: Request): Promise<Response> {
  const blocked = guardMutation(request);
  if (blocked) return blocked;
  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return Response.json({ ok: false, error: 'body must be JSON' }, { status: 400 });
  }
  const parsed = BodySchema.safeParse(body);
  if (!parsed.success) {
    return Response.json({ ok: false, error: `invalid body: ${parsed.error.issues[0]?.message}` }, { status: 400 });
  }
  const response = await undoAction(parsed.data.type, parsed.data.args, parsed.data.result);
  return Response.json(response, {
    status: response.ok ? 200 : 409,
    headers: { 'cache-control': 'no-store, max-age=0' },
  });
}
