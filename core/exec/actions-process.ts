import { z } from 'zod';
import { isKillablePid } from '@/core/policy/denylist';
import type { AnyRealAction, DryRunPlan, RealAction } from './contract';

/**
 * Process action family (Sprint 2).
 *
 * process.kill — T2, approval required, IRREVERSIBLE.
 *   Escalation ladder: SIGTERM → 3s grace → SIGKILL. verify() proves the pid
 *   is gone from the REAL process table (signal-0 probe), never from store
 *   state. Only pids visible in live telemetry and not protected are
 *   killable.
 */

const KillArgs = z.object({
  pid: z.number().int().positive(),
});

type KillArgs = z.infer<typeof KillArgs>;

/** Signal-0 liveness probe: true when the pid exists. */
function pidAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'EPERM';
  }
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export const processKill: RealAction<KillArgs> = {
  type: 'process.kill',
  riskTier: 2,
  argsSchema: KillArgs,
  async precondition(args, live) {
    const check = isKillablePid(args.pid, live);
    if (!check.ok) return check;
    if (!pidAlive(args.pid)) {
      return { ok: false, reason: `pid ${args.pid} is not alive (already exited?)` };
    }
    return { ok: true };
  },
  async dryRun(args, ctx): Promise<DryRunPlan> {
    const name = ctx.live?.processes.find((p) => p.id === `p-${args.pid}`)?.name;
    return {
      steps: [{
        description: `TERMINATE pid ${args.pid}${name ? ` (${name})` : ''} — SIGTERM, 3s grace, then SIGKILL if still alive. NOT reversible.`,
        target: `pid ${args.pid}`,
        reversible: false,
      }],
      violations: [],
    };
  },
  async execute(args) {
    try {
      process.kill(args.pid, 'SIGTERM');
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      if (code === 'ESRCH') {
        return { ok: false, summary: 'process already exited', evidence: [], error: 'ESRCH before SIGTERM' };
      }
      return { ok: false, summary: 'SIGTERM failed', evidence: [], error: String(error) };
    }

    // Grace period: give the process up to 3s to exit on SIGTERM.
    for (let waited = 0; waited < 3_000; waited += 200) {
      if (!pidAlive(args.pid)) break;
      await sleep(200);
    }

    let escalated = false;
    if (pidAlive(args.pid)) {
      try {
        process.kill(args.pid, 'SIGKILL');
        escalated = true;
      } catch (error) {
        const code = (error as NodeJS.ErrnoException).code;
        if (code !== 'ESRCH') {
          return { ok: false, summary: 'SIGKILL failed', evidence: [], error: String(error) };
        }
      }
    }

    return {
      ok: true,
      summary: `Terminated pid ${args.pid}${escalated ? ' (escalated to SIGKILL after SIGTERM grace)' : ' (exited on SIGTERM)'}.`,
      evidence: [`pid ${args.pid} was sent ${escalated ? 'SIGKILL' : 'SIGTERM'}`],
    };
  },
  async verify(args, result, _ctx) {
    void _ctx;
    if (!result.ok) return { ok: false, reason: result.error ?? 'execute failed' };
    const dead = !pidAlive(args.pid);
    return {
      ok: dead,
      reason: dead
        ? undefined
        : `pid ${args.pid} still alive after SIGTERM+SIGKILL — OS refused (permissions or zombie)`,
    };
  },
  // No undo: killing a process is irreversible by nature.
};

export const processActions: AnyRealAction[] = [processKill];
