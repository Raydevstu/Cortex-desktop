/**
 * Client-side execution bridge (Sprint 2).
 *
 * In live mode the UI's action buttons dispatch REAL OS actions through
 * POST /api/actions. Tier-2 actions return `approval_required` with the
 * exact dry-run plan; the user confirms it (window.confirm for now — the
 * plan text is the contract), and the approval token executes it.
 *
 * On any non-verified outcome the caller receives the honest reason; the UI
 * must surface it, never silently fake success.
 */

'use client';

export interface ExecClientResponse {
  status: string;
  reason?: string;
  approvalId?: string;
  result?: { summary: string; evidence: string[] };
}

interface ActionRequestBody {
  type: string;
  args?: unknown;
  idempotencyKey?: string;
  approvalToken?: string;
}

async function post(body: ActionRequestBody): Promise<ExecClientResponse> {
  try {
    const response = await fetch('/api/actions', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
      cache: 'no-store',
    });
    return (await response.json()) as ExecClientResponse;
  } catch (error) {
    return { status: 'error', reason: String(error) };
  }
}

/** Human text for the confirmation dialog — derived from the server's plan. */
async function fetchPlanText(type: string, args: unknown): Promise<string | null> {
  try {
    const response = await fetch('/api/approvals', { cache: 'no-store' });
    const payload = (await response.json()) as {
      pending: Array<{ actionType: string; args: unknown; plan: { steps: Array<{ description: string }> } }>;
    };
    const match = payload.pending.find(
      (p) => p.actionType === type && JSON.stringify(p.args) === JSON.stringify(args),
    );
    if (!match) return null;
    return match.plan.steps.map((s) => s.description).join('\n');
  } catch {
    return null;
  }
}

export async function executeRealAction(
  type: string,
  args: unknown,
  options?: { confirmInUi?: boolean },
): Promise<ExecClientResponse> {
  const first = await post({ type, args });
  if (first.status !== 'approval_required' || options?.confirmInUi === false) {
    return first;
  }

  // Tier-2: confirm the exact plan with the user before consuming the token.
  const planText = (await fetchPlanText(type, args)) ?? first.reason ?? 'Unknown plan';
  const confirmed = typeof window !== 'undefined' && window.confirm(
    `CortexOS wants to run a REAL action on this machine:\n\n${planText}\n\nApprove?`,
  );
  if (!confirmed) {
    return { status: 'refused', reason: 'User declined the approval dialog — nothing ran.' };
  }
  return post({ type, args, approvalToken: first.approvalId });
}
