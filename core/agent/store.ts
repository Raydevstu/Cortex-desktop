import { appendFileSync, existsSync, mkdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { resolveDataDir } from '../paths';
import type { AgentTask } from './types';

/**
 * Durable task store (Sprint 5).
 *
 * Append-only snapshots: every task state transition appends the FULL task
 * object as one JSON line to <dataDir>/agent/tasks.jsonl. Recovery replays
 * the file and keeps the LAST valid snapshot per taskId — a torn final line
 * falls back to the previous one (bounded damage, like the twin archive).
 */

function isTaskShape(parsed: unknown): parsed is AgentTask {
  if (!parsed || typeof parsed !== 'object') return false;
  const t = parsed as Partial<AgentTask>;
  return (
    typeof t.taskId === 'string' &&
    typeof t.goal === 'string' &&
    typeof t.status === 'string' &&
    Array.isArray(t.steps)
  );
}

export class AgentStore {
  private readonly filePath: string;

  constructor(dataDir?: string) {
    const dir = resolveDataDir(dataDir);
    this.filePath = path.join(dir, 'agent', 'tasks.jsonl');
  }

  private ensureDir(): void {
    mkdirSync(path.dirname(this.filePath), { recursive: true });
  }

  append(task: AgentTask): void {
    this.ensureDir();
    appendFileSync(this.filePath, `${JSON.stringify(task)}\n`, 'utf8');
  }

  /** Replays the log; the last valid snapshot per task wins. */
  loadAll(): Map<string, AgentTask> {
    const tasks = new Map<string, AgentTask>();
    if (!existsSync(this.filePath)) return tasks;
    const lines = readFileSync(this.filePath, 'utf8').split('\n');
    for (const line of lines) {
      if (!line.trim()) continue;
      try {
        const parsed: unknown = JSON.parse(line);
        if (isTaskShape(parsed)) tasks.set(parsed.taskId, parsed);
      } catch {
        // Torn tail line — the previous snapshot for that task stays.
      }
    }
    return tasks;
  }

  get(taskId: string): AgentTask | null {
    return this.loadAll().get(taskId) ?? null;
  }

  count(): number {
    return this.loadAll().size;
  }
}
