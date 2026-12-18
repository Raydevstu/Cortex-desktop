import { z } from 'zod';
import { GeminiPlanner } from '@/core/agent/planner';
import { AgentRunner } from '@/core/agent/runner';
import { guardMutation } from '@/lib/mutation-guard';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/**
 * Jarvis agent API (Sprint 5).
 *
 * POST /api/agent  { goal }            → plan + run (T2 steps pause; resume by re-POSTing)
 * POST /api/agent  { taskId }          → resume an awaiting_approval task
 * GET  /api/agent                       → durable task list
 *
 * The Gemini planner is refused honestly when GEMINI_API_KEY is absent —
 * the agent never guesses a plan without its model.
 *
 * POST is a mutating route: bearer token required (401) + per-IP rate
 * limit (429). GET (task list) stays public read-only.
 */

const BodySchema = z.object({
  goal: z.string().min(4).max(500).optional(),
  taskId: z.string().min(3).max(100).optional(),
}).refine((b) => Boolean(b.goal ?? b.taskId), { message: 'provide goal or taskId' });

const runnerGlobal = globalThis as { __cortexAgentRunner__?: AgentRunner };

function getRunner(): AgentRunner {
  runnerGlobal.__cortexAgentRunner__ ??= new AgentRunner(new GeminiPlanner());
  return runnerGlobal.__cortexAgentRunner__;
}

export async function GET(): Promise<Response> {
  return Response.json(
    { tasks: getRunner().listTasks() },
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
    return Response.json({ error: 'body must be JSON' }, { status: 400 });
  }
  const parsed = BodySchema.safeParse(body);
  if (!parsed.success) {
    return Response.json({ error: `invalid body: ${parsed.error.issues[0]?.message}` }, { status: 400 });
  }

  const runner = getRunner();
  try {
    if (parsed.data.taskId) {
      const outcome = await runner.runTask(parsed.data.taskId);
      return Response.json(outcome, { headers: { 'cache-control': 'no-store, max-age=0' } });
    }
    const task = await runner.createTask(parsed.data.goal!);
    const outcome = await runner.runTask(task.taskId);
    return Response.json(outcome, { headers: { 'cache-control': 'no-store, max-age=0' } });
  } catch (error) {
    return Response.json({ error: String(error) }, { status: 503 });
  }
}
