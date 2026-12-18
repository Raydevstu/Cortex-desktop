import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { AgentStore } from './store';
import { AgentRunner } from './runner';
import { executeAction, resetExecutorForTests } from '../exec/executor';
import type { Planner, PlannedStep } from './types';

/**
 * Sprint 5 agent — REAL side effects through the standard executor.
 *
 * The planner is faked (deterministic, no network) but every step still runs
 * against the REAL OS through the registry, and every assertion checks the
 * real filesystem or the durable store on disk.
 */

const dataDir = path.join(os.tmpdir(), `cortex-agent-test-${process.pid}`);
const workDir = path.join(os.tmpdir(), `cortex-agent-work-${process.pid}`);

class FakePlanner implements Planner {
  planCalls = 0;
  reviseCalls = 0;
  constructor(
    private readonly planSteps: PlannedStep[],
    private readonly reviseSteps: PlannedStep[] = [],
  ) {}

  async plan(): Promise<PlannedStep[]> {
    this.planCalls += 1;
    return this.planSteps;
  }

  async revise(): Promise<PlannedStep[]> {
    this.reviseCalls += 1;
    return this.reviseSteps;
  }
}

test.before(() => {
  rmSync(dataDir, { recursive: true, force: true });
  rmSync(workDir, { recursive: true, force: true });
  mkdirSync(workDir, { recursive: true });
  process.env.CORTEX_DATA_DIR = dataDir;
  resetExecutorForTests();
});

test.after(() => {
  delete process.env.CORTEX_DATA_DIR;
  rmSync(dataDir, { recursive: true, force: true });
  rmSync(workDir, { recursive: true, force: true });
});

test('a planned task REALLY executes its steps and succeeds', async () => {
  resetExecutorForTests();
  const dirA = path.join(workDir, 'task-a');
  const runner = new AgentRunner(
    new FakePlanner([
      { actionType: 'fs.mkdir', args: { dirPath: dirA }, rationale: 'create the workspace dir' },
    ]),
    { dataDir },
  );

  const task = await runner.createTask('create a workspace directory');
  const outcome = await runner.runTask(task.taskId);
  assert.equal(outcome.task.status, 'succeeded', outcome.task.failureReason);
  assert.equal(outcome.task.steps[0].status, 'verified');
  // REAL OS assertion:
  assert.equal(existsSync(dirA), true, 'the planned directory must exist on disk');
});

test('a failing step with an empty revision compensates verified steps in reverse', async () => {
  resetExecutorForTests();
  const dirB = path.join(workDir, 'task-b');
  const runner = new AgentRunner(
    new FakePlanner([
      { actionType: 'fs.mkdir', args: { dirPath: dirB }, rationale: 'step 1 — will succeed' },
      { actionType: 'fs.trash', args: { filePath: path.join(workDir, 'missing.txt') }, rationale: 'step 2 — will fail (nonexistent)' },
    ]),
    { dataDir },
  );

  const task = await runner.createTask('doomed task');
  const outcome = await runner.runTask(task.taskId);
  assert.equal(outcome.task.status, 'compensated');
  assert.equal(outcome.task.replansLeft, 0);
  // REAL OS assertion: the mkdir was rolled back by compensation.
  assert.equal(existsSync(dirB), false, 'the verified step must be undone on failure');
  assert.ok(outcome.task.failureReason?.includes('rolled back'));
});

test('a T2 step parks the task for human approval, then resumes via idempotent replay', async () => {
  resetExecutorForTests();
  const dirX = path.join(workDir, 'task-x');
  const sentinel = path.join(workDir, 't2-sentinel.txt');
  writeFileSync(sentinel, 'pause-flow', 'utf8');
  rmSync(path.join(dataDir, 'trash'), { recursive: true, force: true });

  const runner = new AgentRunner(
    new FakePlanner([
      { actionType: 'fs.mkdir', args: { dirPath: dirX }, rationale: 'setup' },
      { actionType: 'fs.trash', args: { filePath: sentinel }, rationale: 'tier-1 but the trash path proves the pause/resume seam' },
    ]),
    { dataDir },
  );

  const task = await runner.createTask('approval pause flow');

  // Trash is tier 1 — use emptyTrash (tier 2) instead to force the pause.
  const runner2 = new AgentRunner(
    new FakePlanner([
      { actionType: 'fs.mkdir', args: { dirPath: dirX }, rationale: 'setup' },
      { actionType: 'fs.emptyTrash', args: {}, rationale: 'tier-2 cleanup — must pause' },
    ]),
    { dataDir },
  );
  const task2 = await runner2.createTask('approval pause flow (t2)');
  const firstOutcome = await runner2.runTask(task2.taskId);
  assert.equal(firstOutcome.task.status, 'awaiting_approval');
  const parked = firstOutcome.task.steps.find((s) => s.actionType === 'fs.emptyTrash')!;
  assert.ok(parked.approvalId, 'the parked step must carry the approval id');
  assert.equal(existsSync(dirX), true, 'step 1 ran for real before the pause');

  // The user approves: consume the token through the standard executor.
  const consumed = await executeAction({
    type: 'fs.emptyTrash',
    args: {},
    approvalToken: parked.approvalId,
    idempotencyKey: parked.idempotencyKey,
  });
  assert.equal(consumed.status, 'verified');

  // Resume: the step replays the recorded outcome and the task finishes.
  const resumed = await runner2.runTask(task2.taskId);
  assert.equal(resumed.task.status, 'succeeded', resumed.task.failureReason);
  assert.equal(resumed.task.steps.find((s) => s.actionType === 'fs.emptyTrash')!.status, 'verified');
});

test('the wall-clock budget stops runaway tasks', async () => {
  resetExecutorForTests();
  const runner = new AgentRunner(
    new FakePlanner([
      { actionType: 'fs.mkdir', args: { dirPath: path.join(workDir, 'budget') }, rationale: 'never reached' },
    ]),
    { dataDir },
  );
  const task = await runner.createTask('budget test');
  task.budgetMs = 0; // already expired at first step
  const store = new AgentStore(dataDir);
  store.append(task);

  const outcome = await runner.runTask(task.taskId);
  assert.ok(['failed', 'compensated'].includes(outcome.task.status));
  assert.ok(outcome.task.failureReason?.includes('budget'));
  assert.equal(existsSync(path.join(workDir, 'budget')), false);
});

test('unknown action types from the planner are refused before side effects', async () => {
  resetExecutorForTests();
  const runner = new AgentRunner(
    new FakePlanner([
      { actionType: 'fs.hardDeleteEverything', args: {}, rationale: 'hallucinated action' },
    ]),
    { dataDir },
  );
  const task = await runner.createTask('hallucination guard');
  const outcome = await runner.runTask(task.taskId);
  assert.equal(outcome.task.status, 'failed');
  assert.ok(outcome.task.steps[0].error?.includes('unknown action type'));
});

test('the durable store replays snapshots and tolerates a torn tail line', async () => {
  const store = new AgentStore(dataDir);
  const task = {
    taskId: 'task-store',
    goal: 'persistence',
    createdAtIso: new Date().toISOString(),
    updatedAtIso: new Date().toISOString(),
    status: 'running' as const,
    steps: [],
    replansLeft: 1,
    budgetMs: 1000,
    maxSteps: 25,
  };
  store.append(task);
  const updated = { ...task, status: 'succeeded' as const };
  store.append(updated);

  const { appendFileSync } = await import('node:fs');
  const file = path.join(dataDir, 'agent', 'tasks.jsonl');
  appendFileSync(file, '{"torn json'); // simulated crash mid-write

  const loaded = new AgentStore(dataDir).loadAll();
  assert.equal(loaded.get('task-store')?.status, 'succeeded', 'last VALID snapshot wins');
});
