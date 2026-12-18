import type { ZodType } from 'zod';
import type { LiveTelemetryPatch } from '@/lib/live-telemetry-types';

/**
 * RealAction contract (Sprint 2) — THE central seam of CortexOS.
 *
 * An action is a REAL OS side effect or it does not exist. Every
 * implementation must satisfy all five phases:
 *
 *   precondition  — re-validate against LIVE OS state right before running.
 *   dryRun        — state exactly what will happen (commands, paths, pids).
 *                   No side effects. Shown to the user for approval.
 *   execute       — perform the real side effect.
 *   verify        — prove the postcondition against the real OS
 *                   (file gone, pid dead, dir created). An action whose
 *                   verify fails is NOT reported as success — ever.
 *   undo          — optional inverse for compensation.
 *
 * Anti-theater rule enforced by tests: a Sprint 2 action that only mutates
 * in-memory state and passes `verify` against anything other than the real
 * OS is a bug.
 */

/** Risk tiers — see the approval matrix in core/policy/matrix.ts. */
export type RiskTier = 0 | 1 | 2 | 3 | 4;

export interface Check {
  ok: boolean;
  /** Human-readable reason when not ok. */
  reason?: string;
}

export interface PlanStep {
  /** What will happen, e.g. "rename /home/u/notes.txt → trash staging dir". */
  description: string;
  /** The concrete OS object touched: absolute path, pid, unit name... */
  target: string;
  /** Reversibility statement, shown in the approval UI. */
  reversible: boolean;
}

export interface DryRunPlan {
  steps: PlanStep[];
  /** Denylist/policy violations, if any — a plan with violations never runs. */
  violations: string[];
}

/** Anything the executor may need: live patch, data dir, helpers. */
export interface ExecCtx {
  /** Freshest REAL telemetry patch (null only before first collection). */
  live: LiveTelemetryPatch | null;
  /** Cortex data dir (~/.cortexos by default). */
  dataDir: string;
}

export interface ActionResult {
  ok: boolean;
  /** What the executor should say happened — factual, no spin. */
  summary: string;
  /** OS-level evidence that verify checked (paths, pids). */
  evidence: string[];
  /** Present when ok is false. */
  error?: string;
  /** Payload for undo (e.g. trash id). */
  undoToken?: string;
}

export interface RealAction<A = unknown> {
  type: string;
  riskTier: RiskTier;
  argsSchema: ZodType<A>;
  precondition(args: A, live: LiveTelemetryPatch | null, ctx: ExecCtx): Promise<Check>;
  dryRun(args: A, ctx: ExecCtx): Promise<DryRunPlan>;
  execute(args: A, ctx: ExecCtx): Promise<ActionResult>;
  verify(args: A, result: ActionResult, ctx: ExecCtx): Promise<Check>;
  undo?(args: A, result: ActionResult, ctx: ExecCtx): Promise<ActionResult>;
}

/**
 * Erased action type for the registry. The registry validates raw payloads
 * with each action's own `argsSchema` before invoking it, so the generic
 * parameter is intentionally erased at this seam.
 */
/* eslint-disable @typescript-eslint/no-explicit-any */
export type AnyRealAction = RealAction<any>;
