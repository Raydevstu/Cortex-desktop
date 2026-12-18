import type { RiskTier } from '@/core/exec/contract';

/**
 * Approval matrix (Sprint 2).
 *
 * T0 — read-only. Auto-run, audited.
 * T1 — reversible mutations (trash-first, mkdir). Auto-run, audited.
 * T2 — mutations without guaranteed reversibility or destructive intent
 *       (kill process, empty trash). Requires explicit user approval.
 * T3 — privileged operations (registry, services, protected files).
 *       Requires approval + elevated helper (Sprint 3).
 * T4 — irreversible high-blast-radius operations. Typed confirmation of the
 *       exact target string (deliberately not implemented yet: no T4 action
 *       is registered — the matrix documents the contract).
 */

export type ApprovalDecision = 'auto' | 'approval_required' | 'elevation_required' | 'typed_confirmation_required' | 'refused';

export interface ApprovalMatrixRow {
  tier: RiskTier;
  decision: ApprovalDecision;
  explanation: string;
}

export const APPROVAL_MATRIX: Record<RiskTier, ApprovalMatrixRow> = {
  0: {
    tier: 0,
    decision: 'auto',
    explanation: 'Read-only. Runs automatically, always audited.',
  },
  1: {
    tier: 1,
    decision: 'auto',
    explanation: 'Reversible mutation (trash-first staging, mkdir). Runs automatically, always audited, undo available.',
  },
  2: {
    tier: 2,
    decision: 'approval_required',
    explanation: 'Destructive or not guaranteed reversible. Requires explicit user approval before execute.',
  },
  3: {
    tier: 3,
    decision: 'elevation_required',
    explanation: 'Privileged operation. Requires approval AND the elevated helper (Sprint 3).',
  },
  4: {
    tier: 4,
    decision: 'typed_confirmation_required',
    explanation: 'Irreversible, high blast radius. Requires the user to type the exact target. No T4 action is registered yet.',
  },
};

/** How long an approval offer stays valid before it expires. */
export const APPROVAL_TTL_MS = 5 * 60_000;

export function decisionForTier(tier: RiskTier): ApprovalMatrixRow {
  return APPROVAL_MATRIX[tier];
}
