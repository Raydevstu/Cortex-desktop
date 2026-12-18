import { execFile } from 'node:child_process';
import { existsSync, renameSync } from 'node:fs';
import { promisify } from 'node:util';
import { z } from 'zod';
import type { AnyRealAction, DryRunPlan, RealAction } from './contract';
import { resolveStartupItemById } from '@/core/twin/startup';

/**
 * Startup action family (Sprint 2).
 *
 * startup.disable — T2 (approval required), reversible where possible.
 *   xdg:       rename <file>.desktop → <file>.desktop.disabled (undo renames back)
 *   systemd:   `systemctl --user disable <unit>` (undo: enable)
 *   cron:      NOT supported in Sprint 2 — crontab editing needs a parser; refused.
 *   registry:  needs the elevated helper → refused until Sprint 3.
 *   launchagent: rename plist to .disabled suffix (undo renames back)
 *
 * verify() checks the REAL enablement state on disk (or via systemctl),
 * never the twin store.
 */

const execFileAsync = promisify(execFile);

const DisableArgs = z.object({
  startupItemId: z.string().min(1),
});

type DisableArgs = z.infer<typeof DisableArgs>;

function disabledCounterpart(source: string): string {
  return `${source}.disabled`;
}

async function systemdEnabled(unit: string): Promise<boolean | null> {
  try {
    const { stdout } = await execFileAsync(
      'systemctl',
      ['--user', 'is-enabled', unit],
      { timeout: 4_000 },
    );
    return stdout.trim() === 'enabled';
  } catch {
    return null;
  }
}

export const startupDisable: RealAction<DisableArgs> = {
  type: 'startup.disable',
  riskTier: 2,
  argsSchema: DisableArgs,
  async precondition(args) {
    const item = resolveStartupItemById(args.startupItemId);
    if (!item) {
      return {
        ok: false,
        reason: `unknown startup item id (live twin not collected yet or item no longer present): ${args.startupItemId}`,
      };
    }
    if (!item.enabled) {
      return { ok: false, reason: `startup item is already disabled: ${item.name}` };
    }
    if (item.kind === 'cron') {
      return { ok: false, reason: 'crontab entries are not editable in Sprint 2 (needs a crontab parser — refused rather than guessed)' };
    }
    if (item.kind === 'registry') {
      return { ok: false, reason: 'registry startup entries need the elevated helper (Sprint 3, T3) — refused' };
    }
    if (item.kind === 'xdg' || item.kind === 'launchagent') {
      if (!existsSync(item.source)) {
        return { ok: false, reason: `source file no longer exists: ${item.source}` };
      }
    }
    return { ok: true };
  },
  async dryRun(args): Promise<DryRunPlan> {
    const item = resolveStartupItemById(args.startupItemId);
    const source = item?.source ?? args.startupItemId;
    const how =
      item?.kind === 'systemd'
        ? `run 'systemctl --user disable ${source}'`
        : `rename ${source} → ${disabledCounterpart(source)}`;
    return {
      steps: [{
        description: `DISABLE autostart item "${item?.name ?? source}" by: ${how}. Undo re-enables it.`,
        target: source,
        reversible: true,
      }],
      violations: [],
    };
  },
  async execute(args) {
    const item = resolveStartupItemById(args.startupItemId);
    if (!item) {
      return { ok: false, summary: 'resolve failed', evidence: [], error: 'startup item unresolved' };
    }
    try {
      if (item.kind === 'systemd') {
        await execFileAsync('systemctl', ['--user', 'disable', item.source], { timeout: 5_000 });
        return {
          ok: true,
          summary: `Disabled systemd user unit ${item.source}.`,
          evidence: [`systemctl --user disable ${item.source}`],
          undoToken: item.id,
        };
      }
      // xdg / launchagent: rename to .disabled
      const disabledPath = disabledCounterpart(item.source);
      if (existsSync(disabledPath)) {
        return { ok: false, summary: 'target exists', evidence: [], error: `${disabledPath} already exists` };
      }
      renameSync(item.source, disabledPath);
      return {
        ok: true,
        summary: `Disabled ${item.name} by renaming to ${disabledPath}.`,
        evidence: [`disabled-file: ${disabledPath}`, `original-gone: ${!existsSync(item.source)}`],
        undoToken: item.id,
      };
    } catch (error) {
      return { ok: false, summary: 'disable failed', evidence: [], error: String(error) };
    }
  },
  async verify(args, result) {
    if (!result.ok) return { ok: false, reason: result.error ?? 'execute failed' };
    const item = resolveStartupItemById(args.startupItemId);
    if (!item) return { ok: false, reason: 'item unresolved at verify time' };
    if (item.kind === 'systemd') {
      const enabled = await systemdEnabled(item.source);
      return { ok: enabled === false, reason: enabled === false ? undefined : `systemd reports is-enabled=${enabled}` };
    }
    const disabledPath = disabledCounterpart(item.source);
    const disabledNow = existsSync(disabledPath) && !existsSync(item.source);
    return {
      ok: disabledNow,
      reason: disabledNow ? undefined : `expected ${disabledPath} to exist and ${item.source} to be gone`,
    };
  },
  async undo(args, _result) {
    void _result; // undo is driven by the resolved source, not prior state
    const item = resolveStartupItemById(args.startupItemId);
    if (!item) {
      return { ok: false, summary: 'resolve failed', evidence: [], error: 'startup item unresolved' };
    }
    try {
      if (item.kind === 'systemd') {
        await execFileAsync('systemctl', ['--user', 'enable', item.source], { timeout: 5_000 });
        return { ok: true, summary: `Re-enabled ${item.source}.`, evidence: [`systemctl --user enable ${item.source}`] };
      }
      const disabledPath = disabledCounterpart(item.source);
      renameSync(disabledPath, item.source);
      return {
        ok: true,
        summary: `Re-enabled ${item.name} (renamed back to ${item.source}).`,
        evidence: [`restored: ${item.source}`],
      };
    } catch (error) {
      return { ok: false, summary: 'undo failed', evidence: [], error: String(error) };
    }
  },
};

export const startupActions: AnyRealAction[] = [startupDisable];
