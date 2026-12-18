import { z } from 'zod';
import { executeAction } from '@/core/exec/executor';
import { listActions } from '@/core/exec/registry';
import { killSwitchState } from '@/core/policy/denylist';
import { cloudProfile } from '@/core/policy/cloud-profile';
import { guardMutation } from '@/lib/mutation-guard';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/**
 * Real action bridge API (Sprint 2).
 *
 * GET  /api/actions        → registry: every action type + risk tier + undo availability
 * POST /api/actions        → dry-run (planOnly) or execute a REAL action
 *
 * POST body: { type, args, idempotencyKey?, planOnly?, approvalToken? }
 * T2 actions without a token return 202 + approvalId (see /api/approvals).
 *
 * Mutations require the CORTEX_API_TOKEN bearer (401 otherwise) and pass
 * through a per-IP token bucket (429 when exceeded). The registry GET stays
 * public read-only.
 */

const BodySchema = z.object({
  type: z.string().min(1),
  args: z.unknown().optional(),
  idempotencyKey: z.string().min(1).max(200).optional(),
  planOnly: z.boolean().optional(),
  approvalToken: z.string().min(1).max(100).optional(),
});

export async function GET(): Promise<Response> {
  return Response.json(
    {
      actions: listActions(),
      killSwitch: killSwitchState(),
      cloudProfile: {
        enabled: cloudProfile().enabled,
        maxRiskTier: cloudProfile().maxRiskTier,
        note: cloudProfile().enabled
          ? 'Cloud profile: risk tier >= 2 execution is hard-disabled; planOnly dry-runs remain available.'
          : null,
      },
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
    return Response.json({ status: 'refused', reason: 'body must be JSON' }, { status: 400 });
  }

  const parsed = BodySchema.safeParse(body);
  if (!parsed.success) {
    return Response.json(
      { status: 'refused', reason: `invalid request body: ${parsed.error.issues[0]?.message}` },
      { status: 400 },
    );
  }

  const response = await executeAction(parsed.data);
  // approval_required is not an error — it is the protocol working.
  const httpStatus =
    response.status === 'approval_required' ? 202
    : response.status === 'refused' || response.status === 'error' ? 403
    : 200;
  return Response.json(response, { status: httpStatus, headers: { 'cache-control': 'no-store, max-age=0' } });
}
