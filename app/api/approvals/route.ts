import { listPendingApprovals } from '@/core/exec/executor';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/**
 * Approval queue API (Sprint 2).
 *
 * GET  /api/approvals   → pending T2 approval offers (with the dry-run plan)
 *
 * Approval is GRANTED by passing the approvalId as approvalToken to
 * POST /api/actions — deliberately one-way: the token can only be consumed
 * by the execution the plan was shown for, and it expires in 5 minutes.
 * Denial is simply letting it expire (no server-side deny endpoint needed:
 * an unapproved action never ran).
 */

export async function GET(): Promise<Response> {
  const pending = listPendingApprovals();
  return Response.json(
    {
      pending: pending.map((p) => ({
        approvalId: p.approvalId,
        actionType: p.actionType,
        riskTier: p.riskTier,
        args: JSON.parse(p.argsJson),
        plan: p.plan,
        expiresAtIso: new Date(p.expiresAtMs).toISOString(),
      })),
    },
    { headers: { 'cache-control': 'no-store, max-age=0' } },
  );
}
