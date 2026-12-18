import { randomUUID } from 'node:crypto';
import { getCore } from '../bootstrap';
import { AuditEventLog, type ExecAuditEvent } from '../audit/event-log';
import { resolveDataDir } from '../paths';
import { APPROVAL_TTL_MS, decisionForTier } from '@/core/policy/matrix';
import { killSwitchState } from '@/core/policy/denylist';
import { isTierBlockedInCloud } from '@/core/policy/cloud-profile';
import { getAction } from './registry';
import type { ActionResult, Check, DryRunPlan, ExecCtx } from './contract';

/**
 * Action executor (Sprint 2) — the "real hands" of CortexOS.
 *
 * Pipeline for every request:
 *   1. Kill switch check — refused outright when tripped.
 *   2. Registry lookup — unknown action types never run.
 *   3. Zod args validation (the action's own schema).
 *   4. Idempotency check — same key returns the recorded result, no re-run.
 *   5. Approval matrix — T2+ requires a prior approval token.
 *   6. Precondition against LIVE telemetry.
 *   7. Dry-run plan — violations listed here block execution.
 *   8. Execute (real OS side effect).
 *   9. Verify (real OS postcondition) — a failed verify marks the run FAILED
 *      even if execute returned ok.
 *  10. Audit every transition in the hash-chained event log.
 *
 * Nothing in this file reads or writes store state: the only inputs are the
 * request and the real OS; the only outputs are results + audit events.
 */

export type ExecRequestStatus =
  | 'verified'
  | 'plan_only'
  | 'approval_required'
  | 'refused'
  | 'precondition_failed'
  | 'verify_failed'
  | 'executed_unverified'
  | 'idempotent_replay'
  | 'error';

export interface ExecRequest {
  type: string;
  args?: unknown;
  /** Caller-supplied dedupe key; a replay returns the recorded result. */
  idempotencyKey?: string;
  /** Set true to only produce the dry-run plan. */
  planOnly?: boolean;
  /** Approval token from /api/approvals — mandatory for T2+. */
  approvalToken?: string;
}

export interface ExecResponse {
  status: ExecRequestStatus;
  actionType: string;
  riskTier: number;
  plan?: DryRunPlan;
  result?: ActionResult;
  verify?: Check;
  approvalId?: string;
  reason?: string;
  auditSeq?: number;
}

export interface PendingApproval {
  approvalId: string;
  actionType: string;
  riskTier: number;
  argsJson: string;
  plan: DryRunPlan;
  createdAtMs: number;
  expiresAtMs: number;
}

interface RecordedOutcome {
  status: ExecRequestStatus;
  result?: ActionResult;
  verify?: Check;
  reason?: string;
  auditSeq: number;
}

interface ExecutorGlobal {
  __cortexExecutor__?: {
    audit: AuditEventLog;
    outcomes: Map<string, RecordedOutcome>;
    approvals: Map<string, PendingApproval>;
  };
}

const executorGlobal = globalThis as ExecutorGlobal;

function executorState() {
  executorGlobal.__cortexExecutor__ ??= {
    audit: new AuditEventLog(),
    outcomes: new Map<string, RecordedOutcome>(),
    approvals: new Map<string, PendingApproval>(),
  };
  return executorGlobal.__cortexExecutor__;
}

function pruneApprovals(nowMs: number): void {
  const { approvals } = executorState();
  for (const [id, approval] of approvals) {
    if (approval.expiresAtMs < nowMs) {
      approvals.delete(id);
      executorState().audit.append('approval_expired', approval.actionType, approval.argsJson, {
        idempotencyKey: id,
        summary: `approval ${id} expired unacted`,
        riskTier: approval.riskTier,
      });
    }
  }
}

export function listPendingApprovals(): PendingApproval[] {
  pruneApprovals(Date.now());
  return [...executorState().approvals.values()];
}

export async function executeAction(request: ExecRequest): Promise<ExecResponse> {
  const state = executorState();
  const audit = state.audit;
  const action = getAction(request.type);

  if (!action) {
    const seq = audit.append('policy_refused', request.type, JSON.stringify(request.args ?? null), {
      summary: 'unknown action type',
    }).seq;
    return { status: 'refused', actionType: request.type, riskTier: -1, reason: `unknown action type: ${request.type}`, auditSeq: seq };
  }

  const kill = killSwitchState();
  if (kill.tripped) {
    const seq = audit.append('policy_refused', request.type, JSON.stringify(request.args ?? null), {
      summary: `kill switch tripped: ${kill.reason ?? 'manual'}`,
      riskTier: action.riskTier,
    }).seq;
    return { status: 'refused', actionType: action.type, riskTier: action.riskTier, reason: `kill switch is tripped (${kill.reason})`, auditSeq: seq };
  }

  // Parse args with the action's own schema.
  const parsed = action.argsSchema.safeParse(request.args ?? {});
  if (!parsed.success) {
    const seq = audit.append('policy_refused', request.type, JSON.stringify(request.args ?? null), {
      summary: `args validation failed: ${parsed.error.issues[0]?.message ?? 'schema mismatch'}`,
      riskTier: action.riskTier,
    }).seq;
    return {
      status: 'refused',
      actionType: action.type,
      riskTier: action.riskTier,
      reason: `invalid arguments: ${parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; ')}`,
      auditSeq: seq,
    };
  }
  const args = parsed.data;
  const argsJson = JSON.stringify(args ?? null);

  // Idempotency: same key → recorded outcome, no side effects re-run.
  const idemKey = request.idempotencyKey?.trim() || null;
  if (idemKey) {
    const prior = state.outcomes.get(idemKey);
    if (prior) {
      const seq = audit.append('idempotent_replay', action.type, argsJson, {
        idempotencyKey: idemKey,
        summary: `replayed recorded outcome (${prior.status})`,
        riskTier: action.riskTier,
      }).seq;
      return {
        status: 'idempotent_replay',
        actionType: action.type,
        riskTier: action.riskTier,
        result: prior.result,
        verify: prior.verify,
        reason: `idempotent replay of recorded outcome (${prior.status}) — no side effects re-run`,
        auditSeq: seq,
      };
    }
  }

  const core = await getCore();
  const ctx: ExecCtx = {
    live: core.latestPatch(),
    dataDir: resolveDataDir(),
  };

  // Dry-run plan (also computes policy violations shown to the user).
  const plan = await action.dryRun(args, ctx);
  if (plan.violations.length > 0) {
    const seq = audit.append('policy_refused', action.type, argsJson, {
      idempotencyKey: idemKey ?? undefined,
      summary: `plan violations: ${plan.violations.join('; ')}`,
      riskTier: action.riskTier,
    }).seq;
    return { status: 'refused', actionType: action.type, riskTier: action.riskTier, plan, reason: plan.violations.join('; '), auditSeq: seq };
  }

  const planSeq = audit.append('plan', action.type, argsJson, {
    idempotencyKey: idemKey ?? undefined,
    summary: plan.steps.map((s) => s.description).join(' | '),
    riskTier: action.riskTier,
  }).seq;

  if (request.planOnly) {
    return { status: 'plan_only', actionType: action.type, riskTier: action.riskTier, plan, auditSeq: planSeq };
  }

  // Cloud profile gate — hard-disables EXECUTION of tier >= 2 (T2/T3/T4)
  // no matter what approval token is presented. Dry-run plans above were
  // still produced, so the protocol stays demonstrable; only real side
  // effects are impossible. This can never be bypassed by a request field.
  if (isTierBlockedInCloud(action.riskTier)) {
    const seq = audit.append('policy_refused', action.type, argsJson, {
      idempotencyKey: idemKey ?? undefined,
      summary: `cloud profile: T${action.riskTier} execution hard-disabled (dry-run only)`,
      riskTier: action.riskTier,
    }).seq;
    return {
      status: 'refused',
      actionType: action.type,
      riskTier: action.riskTier,
      plan,
      reason: `cloud profile: risk tier ${action.riskTier} actions are hard-disabled in this deployment — dry-run (planOnly) only`,
      auditSeq: seq,
    };
  }

  // Approval matrix gate.
  const decision = decisionForTier(action.riskTier);
  if (decision.decision === 'approval_required' || decision.decision === 'elevation_required') {
    if (action.riskTier >= 3) {
      const seq = audit.append('policy_refused', action.type, argsJson, {
        idempotencyKey: idemKey ?? undefined,
        summary: 'T3 elevation not available until Sprint 3',
        riskTier: action.riskTier,
      }).seq;
      return { status: 'refused', actionType: action.type, riskTier: action.riskTier, plan, reason: 'tier-3 actions need the elevated helper (Sprint 3)', auditSeq: seq };
    }
    const token = request.approvalToken?.trim();
    if (!token || !state.approvals.has(token)) {
      const approvalId = randomUUID();
      const now = Date.now();
      state.approvals.set(approvalId, {
        approvalId,
        actionType: action.type,
        riskTier: action.riskTier,
        argsJson,
        plan,
        createdAtMs: now,
        expiresAtMs: now + APPROVAL_TTL_MS,
      });
      audit.append('approval_required', action.type, argsJson, {
        idempotencyKey: idemKey ?? undefined,
        summary: `approval ${approvalId} offered (T${action.riskTier})`,
        riskTier: action.riskTier,
      });
      return {
        status: 'approval_required',
        actionType: action.type,
        riskTier: action.riskTier,
        plan,
        approvalId,
        reason: decision.explanation,
      };
    }
    state.approvals.delete(token);
    audit.append('approval_granted', action.type, argsJson, {
      idempotencyKey: idemKey ?? undefined,
      summary: `approval ${token} granted`,
      riskTier: action.riskTier,
    });
  }

  // Precondition against LIVE state.
  const precondition = await action.precondition(args, ctx.live, ctx);
  if (!precondition.ok) {
    const seq = audit.append('precondition_failed', action.type, argsJson, {
      idempotencyKey: idemKey ?? undefined,
      summary: precondition.reason,
      riskTier: action.riskTier,
    }).seq;
    const response: ExecResponse = {
      status: 'precondition_failed',
      actionType: action.type,
      riskTier: action.riskTier,
      plan,
      reason: precondition.reason,
      auditSeq: seq,
    };
    if (idemKey) state.outcomes.set(idemKey, { status: response.status, reason: response.reason, auditSeq: seq });
    return response;
  }

  // Execute — the real side effect.
  const result = await action.execute(args, ctx);
  const execSeq = audit.append('executed', action.type, argsJson, {
    idempotencyKey: idemKey ?? undefined,
    summary: result.summary,
    riskTier: action.riskTier,
  }).seq;

  // Verify — the OS-level postcondition. Failing verify = failed run.
  const verify = await action.verify(args, result, ctx);
  if (!result.ok || !verify.ok) {
    const seq = audit.append(result.ok ? 'verify_failed' : 'verify_failed', action.type, argsJson, {
      idempotencyKey: idemKey ?? undefined,
      summary: `${result.ok ? 'execute ok but verify failed' : 'execute failed'}: ${verify.reason ?? result.error ?? ''}`,
      riskTier: action.riskTier,
    }).seq;
    const response: ExecResponse = {
      status: 'verify_failed',
      actionType: action.type,
      riskTier: action.riskTier,
      result,
      verify,
      reason: verify.reason ?? result.error ?? 'verification failed',
      auditSeq: seq,
    };
    if (idemKey) state.outcomes.set(idemKey, { status: response.status, result, verify, reason: response.reason, auditSeq: seq });
    return response;
  }

  audit.append('verified', action.type, argsJson, {
    idempotencyKey: idemKey ?? undefined,
    summary: `${result.summary} [verify: ${verify.ok}]`,
    riskTier: action.riskTier,
  });

  const response: ExecResponse = {
    status: 'verified',
    actionType: action.type,
    riskTier: action.riskTier,
    result,
    verify,
    auditSeq: execSeq,
  };
  if (idemKey) {
    state.outcomes.set(idemKey, { status: 'verified', result, verify, auditSeq: execSeq });
  }
  return response;
}

export interface UndoResponse {
  ok: boolean;
  summary?: string;
  error?: string;
}

/** Runs the action's undo with fresh context; audit-logged as undone/undo_failed. */
export async function undoAction(
  type: string,
  args: unknown,
  priorResult: ActionResult,
): Promise<UndoResponse> {
  const action = getAction(type);
  const state = executorState();
  if (!action || typeof action.undo !== 'function') {
    state.audit.append('undo_failed', type, JSON.stringify(args ?? null), {
      summary: 'action has no undo',
    });
    return { ok: false, error: `action ${type} has no undo` };
  }
  const parsed = action.argsSchema.safeParse(args ?? {});
  if (!parsed.success) {
    return { ok: false, error: 'invalid args for undo' };
  }
  const core = await getCore();
  const ctx: ExecCtx = { live: core.latestPatch(), dataDir: resolveDataDir() };
  const undoResult = await action.undo(parsed.data, priorResult, ctx);
  state.audit.append(undoResult.ok ? 'undone' : 'undo_failed', type, JSON.stringify(args ?? null), {
    summary: undoResult.summary,
    riskTier: action.riskTier,
  });
  return undoResult.ok ? { ok: true, summary: undoResult.summary } : { ok: false, error: undoResult.error };
}

export function auditTail(maxEvents = 100): ExecAuditEvent[] {
  return executorState().audit.tail(maxEvents);
}

export function auditChainStatus(): { ok: boolean; brokenAtSeq?: number; reason?: string } {
  const result = executorState().audit.verifyChain();
  return result.ok ? { ok: true } : { ok: false, brokenAtSeq: result.brokenAtSeq, reason: result.reason };
}

/** Test seam: fresh executor state per test (audit file still on disk). */
export function resetExecutorForTests(): void {
  executorGlobal.__cortexExecutor__ = undefined;
}
