/**
 * Jarvis multi-step task contracts (Sprint 5).
 *
 * A Task is a goal decomposed by a planner into Steps that are REAL actions
 * from the execution registry. The runner executes them durably:
 *  - every state transition is checkpointed to disk (agent/tasks.jsonl);
 *  - T2+ steps pause the task for human approval and resume through the
 *    executor's idempotency replay (the step's idempotency key returns the
 *    recorded outcome after the approval executes);
 *  - failures trigger one bounded replan, then compensation: registered
 *    undos run in reverse order for already-verified steps;
 *  - budgets (step count + wall clock) are enforced by the runner, not by
 *    the model — the planner can request, never force.
 */

export type StepStatus =
  | 'pending'
  | 'running'
  | 'verified'
  | 'failed'
  | 'skipped'
  | 'compensated';

export type TaskStatus =
  | 'planning'
  | 'awaiting_approval'
  | 'running'
  | 'succeeded'
  | 'failed'
  | 'aborted'
  | 'compensated';

export interface AgentStep {
  stepId: string;
  /** Action type from the registry — anything else is refused at run time. */
  actionType: string;
  argsJson: string;
  /** taskId:stepId — makes replays after approvals safe. */
  idempotencyKey: string;
  rationale: string;
  status: StepStatus;
  /** Set when a T2 step parked the task: the approval to consume. */
  approvalId?: string;
  resultSummary?: string;
  /** Full ActionResult JSON — needed to run undo (carries undoToken). */
  resultJson?: string;
  error?: string;
  startedAtIso?: string;
  finishedAtIso?: string;
}

export interface AgentTask {
  taskId: string;
  goal: string;
  createdAtIso: string;
  updatedAtIso: string;
  status: TaskStatus;
  steps: AgentStep[];
  replansLeft: number;
  budgetMs: number;
  maxSteps: number;
  failureReason?: string;
}

/** What a planner proposes — validated against the registry before running. */
export interface PlannedStep {
  actionType: string;
  args: unknown;
  rationale: string;
}

export interface PlannerContext {
  live: import('@/lib/live-telemetry-types').LiveTelemetryPatch | null;
  actions: Array<{ type: string; riskTier: number; hasUndo: boolean }>;
}

export interface Planner {
  plan(goal: string, context: PlannerContext): Promise<PlannedStep[]>;
  revise(
    goal: string,
    failure: { actionType: string; error: string },
    context: PlannerContext,
  ): Promise<PlannedStep[]>;
}

export const AGENT_MAX_STEPS = 25;
export const AGENT_REPLAN_ALLOWANCE = 1;
export const AGENT_BUDGET_MS = 5 * 60_000;
