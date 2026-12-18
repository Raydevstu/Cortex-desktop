import { randomUUID } from 'node:crypto';
import { getCore } from '../bootstrap';
import { getAction } from '../exec/registry';
import { executeAction, undoAction } from '../exec/executor';
import { AgentStore } from './store';
import {
  AGENT_BUDGET_MS,
  AGENT_MAX_STEPS,
  AGENT_REPLAN_ALLOWANCE,
  type AgentStep,
  type AgentTask,
  type Planner,
  type PlannedStep,
} from './types';

/**
 * Durable agent runner (Sprint 5).
 *
 * Execution rules — the planner can request, the runner disposes:
 *  1. Budget: maxSteps and wall-clock budgetMs are enforced here.
 *  2. Approvals: a T2+ step parks the task in 'awaiting_approval' and
 *     returns. After the user consumes the approval (POST /api/actions),
 *     re-running the task replays the recorded outcome via the step's
 *     idempotency key and moves on.
 *  3. Validation: unknown action types or schema-invalid args fail the step
 *     before any side effect.
 *  4. Failure → one bounded replan (steps replaced by the planner's
 *     revision), then the task fails.
 *  5. Compensation: verified steps with registered undo run in REVERSE
 *     order when the task fails or is aborted.
 *  6. Checkpoints: every transition is appended to the durable store.
 */

export interface RunOutcome {
  task: AgentTask;
  note: string;
}

export class AgentRunner {
  private readonly store: AgentStore;
  private readonly planner: Planner;

  constructor(planner: Planner, options?: { dataDir?: string; store?: AgentStore }) {
    this.planner = planner;
    this.store = options?.store ?? new AgentStore(options?.dataDir);
  }

  async createTask(goal: string): Promise<AgentTask> {
    const taskId = `task-${randomUUID().slice(0, 8)}`;
    const task: AgentTask = {
      taskId,
      goal,
      createdAtIso: new Date().toISOString(),
      updatedAtIso: new Date().toISOString(),
      status: 'planning',
      steps: [],
      replansLeft: AGENT_REPLAN_ALLOWANCE,
      budgetMs: AGENT_BUDGET_MS,
      maxSteps: AGENT_MAX_STEPS,
    };
    this.store.append(task);
    return task;
  }

  getTask(taskId: string): AgentTask | null {
    return this.store.get(taskId);
  }

  listTasks(): AgentTask[] {
    return [...this.store.loadAll().values()].sort((a, b) =>
      a.createdAtIso.localeCompare(b.createdAtIso),
    );
  }

  private checkpoint(task: AgentTask): void {
    task.updatedAtIso = new Date().toISOString();
    this.store.append(task);
  }

  private stepsFromPlanned(task: AgentTask, planned: PlannedStep[], offset: number): AgentStep[] {
    const out: AgentStep[] = [];
    planned.forEach((step, index) => {
      if (offset + out.length >= task.maxSteps) return;
      const stepId = `s-${offset + index + 1}`;
      out.push({
        stepId,
        actionType: step.actionType,
        argsJson: JSON.stringify(step.args ?? null),
        idempotencyKey: `${task.taskId}:${stepId}`,
        rationale: step.rationale,
        status: 'pending',
      });
    });
    return out;
  }

  /**
   * Plans and runs the task. Re-entrant: calling again on an
   * awaiting_approval task resumes after the approval was consumed.
   */
  async runTask(taskId: string): Promise<RunOutcome> {
    let task = this.store.get(taskId);
    if (!task) return { task: this.reject(`unknown task ${taskId}`), note: 'not found' };
    if (['succeeded', 'failed', 'aborted', 'compensated'].includes(task.status)) {
      return { task, note: `task already ${task.status}` };
    }

    const deadline = Date.now() + task.budgetMs;

    // Fresh start: plan.
    if (task.steps.length === 0 && task.status === 'planning') {
      const planned = await this.planner.plan(task.goal, await this.plannerContext());
      task.steps = this.stepsFromPlanned(task, planned, 0);
      if (task.steps.length === 0) {
        task.status = 'failed';
        task.failureReason = 'planner produced no runnable steps';
        this.checkpoint(task);
        return { task, note: task.failureReason };
      }
      task.status = 'running';
      this.checkpoint(task);
    } else if (task.status === 'awaiting_approval') {
      task.status = 'running';
      this.checkpoint(task);
    }

    while (true) {
      task = this.store.get(taskId)!;
      const nextIndex = task.steps.findIndex((s) => s.status === 'pending' || s.status === 'running');
      if (nextIndex === -1) {
        const failed = task.steps.find((s) => s.status === 'failed');
        if (failed) {
          const outcome = await this.handleFailureOrCompensate(taskId, failed);
          return outcome;
        }
        task.status = 'succeeded';
        this.checkpoint(task);
        return { task, note: 'all steps verified' };
      }

      if (Date.now() >= deadline) {
        task.failureReason = `wall-clock budget of ${task.budgetMs}ms exceeded`;
        this.checkpoint(task);
        return await this.handleFailureOrCompensate(taskId, task.steps[nextIndex]);
      }

      const step = task.steps[nextIndex];
      const action = getAction(step.actionType);
      if (!action) {
        step.status = 'failed';
        step.error = `unknown action type ${step.actionType} — registry refused`;
        this.checkpoint(task);
        continue;
      }

      step.status = 'running';
      step.startedAtIso = new Date().toISOString();
      this.checkpoint(task);

      const response = await executeAction({
        type: step.actionType,
        args: JSON.parse(step.argsJson),
        idempotencyKey: step.idempotencyKey,
      });

      if (response.status === 'approval_required') {
        // Park for human approval; resume by re-running the task after
        // consuming the approval (the idempotency key replays the outcome).
        step.status = 'pending';
        step.approvalId = response.approvalId;
        step.error = undefined;
        task.status = 'awaiting_approval';
        this.checkpoint(task);
        return { task, note: `step ${step.stepId} (${step.actionType}, T${action.riskTier}) awaits human approval: ${response.reason}` };
      }

      step.finishedAtIso = new Date().toISOString();
      if (response.status === 'verified' || response.status === 'idempotent_replay') {
        step.status = 'verified';
        step.resultSummary = response.result?.summary;
        step.resultJson = response.result ? JSON.stringify(response.result) : undefined;
        step.approvalId = undefined;
      } else {
        step.status = 'failed';
        step.error = response.reason ?? `status ${response.status}`;
      }
      this.checkpoint(task);
    }
  }

  /** One bounded replan, then fail + compensate. */
  private async handleFailureOrCompensate(taskId: string, failedStep: AgentStep): Promise<RunOutcome> {
    const task = this.store.get(taskId)!;

    if (task.replansLeft > 0) {
      task.replansLeft -= 1;
      try {
        const revision = await this.planner.revise(
          task.goal,
          { actionType: failedStep.actionType, error: failedStep.error ?? 'unknown error' },
          await this.plannerContext(),
        );
        if (revision.length > 0) {
          const failedIndex = task.steps.findIndex((s) => s.stepId === failedStep.stepId);
          const kept = task.steps.slice(0, failedIndex);
          const replaced = this.stepsFromPlanned(task, revision, failedIndex);
          task.steps = [...kept, ...replaced];
          task.status = 'running';
          task.failureReason = undefined;
          this.checkpoint(task);
          return await this.runTask(taskId);
        }
        // Empty revision = the planner gives up; fall through to compensation.
        task.failureReason ??= `planner could not revise the plan after step ${failedStep.stepId} failed`;
      } catch (error) {
        // Planner unavailable → fall through to compensation.
        task.failureReason = `replanning failed: ${String(error)}`;
      }
    }

    // Compensate: undos in REVERSE order for verified steps.
    const verified = task.steps.filter((s) => s.status === 'verified');
    let compensated = 0;
    for (const step of [...verified].reverse()) {
      const action = getAction(step.actionType);
      if (!action || typeof action.undo !== 'function') continue;
      const priorResult = (() => {
        try {
          return step.resultJson ? JSON.parse(step.resultJson) : { ok: true, summary: '', evidence: [] };
        } catch {
          return { ok: true, summary: '', evidence: [] };
        }
      })();
      const undo = await undoAction(step.actionType, JSON.parse(step.argsJson), priorResult);
      if (undo.ok) {
        step.status = 'compensated';
        compensated += 1;
        this.checkpoint(task);
      }
    }

    task.status = compensated > 0 ? 'compensated' : 'failed';
    if (!task.failureReason) {
      task.failureReason = `step ${failedStep.stepId} (${failedStep.actionType}) failed: ${failedStep.error}`;
    }
    if (compensated > 0) {
      task.failureReason += `; ${compensated} completed step(s) were rolled back via undo`;
    }
    this.checkpoint(task);
    return { task, note: task.failureReason };
  }

  private async plannerContext() {
    const core = await getCore();
    const { listActions } = await import('../exec/registry');
    return {
      live: core.latestPatch(),
      actions: listActions(),
    };
  }

  private reject(reason: string): AgentTask {
    return {
      taskId: 'invalid',
      goal: '',
      createdAtIso: new Date().toISOString(),
      updatedAtIso: new Date().toISOString(),
      status: 'failed',
      steps: [],
      replansLeft: 0,
      budgetMs: 0,
      maxSteps: 0,
      failureReason: reason,
    };
  }
}

/** Creates a runner with an injected planner (tests use a fake, no network). */
export function createRunner(planner: Planner, options?: { dataDir?: string }): AgentRunner {
  return new AgentRunner(planner, options);
}
