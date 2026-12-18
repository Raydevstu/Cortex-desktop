import { GoogleGenAI } from '@google/genai';
import { getCore } from '../bootstrap';
import { listActions } from '../exec/registry';
import type { Planner, PlannerContext, PlannedStep } from './types';

/**
 * Gemini planner (Sprint 5).
 *
 * The planner PROPOSES; the runner and the registry DISPOSE. Every proposed
 * step is re-validated: unknown action types are dropped before execution,
 * arguments are zod-validated by the executor, risk tiers and approvals are
 * enforced by the policy layer — a hallucinated plan can never run.
 *
 * The planner receives the registry listing (types + risk tiers) and a
 * compact live snapshot; it never receives credentials, cookies, or the
 * browser profile.
 */

export class GeminiPlanner implements Planner {
  private readonly model: string;

  constructor(model = 'gemini-3.5-flash-lite') {
    this.model = model;
  }

  private async context(): Promise<PlannerContext> {
    const core = await getCore();
    return { live: core.latestPatch(), actions: listActions() };
  }

  private systemInstruction(context: PlannerContext): string {
    return `You are the CortexOS task planner. Decompose the operator's goal into a SHORT sequence of real OS actions.

Available actions (type, riskTier 0-4, hasUndo):
${context.actions.map((a) => `- ${a.type} (T${a.riskTier}${a.hasUndo ? ', undoable' : ', NOT undoable'})`).join('\n')}

Rules:
- Prefer tier 0/1 actions. Tier 2 actions require human approval and will pause the task.
- Never invent action types outside the list; the executor refuses them.
- Prefer few steps (1-5). Each step must carry exact args for its action type.
- Respond with a JSON array of steps: [{"actionType": "...", "args": {...}, "rationale": "..."}]. No prose.`;
  }

  private async ask(prompt: string): Promise<PlannedStep[]> {
    const apiKey = process.env.GEMINI_API_KEY;
    if (!apiKey) {
      throw new Error('GEMINI_API_KEY is not configured — the planner cannot run (honest refusal, no fallback guessing)');
    }
    const ai = new GoogleGenAI({ apiKey, httpOptions: { headers: { 'User-Agent': 'aistudio-build' } } });
    const context = await this.context();
    const interaction = await ai.interactions.create(
      {
        model: this.model,
        input: prompt,
        system_instruction: this.systemInstruction(context),
        store: false,
      },
      { timeout_ms: 30_000 },
    );
    const text = (interaction.output_text ?? '') as string;
    const match = text.match(/\[[\s\S]*\]/);
    if (!match) throw new Error(`planner returned no plan array: ${text.slice(0, 200)}`);
    const parsed: unknown = JSON.parse(match[0]);
    if (!Array.isArray(parsed)) throw new Error('planner plan is not an array');
    const known = new Set(context.actions.map((a) => a.type));
    return parsed.filter(
      (s): s is PlannedStep =>
        !!s && typeof s === 'object' &&
        known.has((s as PlannedStep).actionType),
    );
  }

  async plan(goal: string): Promise<PlannedStep[]> {
    const context = await this.context();
    return this.ask(`Goal: ${goal}\n\nLive machine snapshot (top processes, memory, storage):\n${this.snapshotText(context)}`);
  }

  async revise(
    goal: string,
    failure: { actionType: string; error: string },
  ): Promise<PlannedStep[]> {
    const context = await this.context();
    return this.ask(
      `Goal: ${goal}\n\nA previous attempt failed:\n- ${failure.actionType}: ${failure.error}\n\nPlan the REMAINING work differently. Avoid repeating the failed approach.\n\nLive machine snapshot:\n${this.snapshotText(context)}`,
    );
  }

  private snapshotText(context: PlannerContext): string {
    const live = context.live;
    if (!live) return '(no live telemetry yet)';
    return JSON.stringify(
      {
        cpuPct: live.metrics.cpuPct,
        ramUsedGb: live.metrics.ramUsedGb,
        ramTotalGb: live.metrics.ramTotalGb,
        diskUsedGb: live.metrics.diskUsedGb,
        diskTotalGb: live.metrics.diskTotalGb,
        processCount: live.processCount,
        topProcesses: live.processes.slice(0, 10).map((p) => ({
          pid: p.id.slice(2), name: p.name, ramGb: p.ramGb, cpuPct: p.cpuPct,
        })),
      },
      null,
      2,
    );
  }
}
