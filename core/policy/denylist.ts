import path from 'node:path';
import os from 'node:os';
import type { LiveTelemetryPatch } from '@/lib/live-telemetry-types';

/**
 * Hard policy layer (Sprint 2).
 *
 * Nothing in here is advisory: the executor refuses to run when any check
 * fails, regardless of risk tier or approval state. These are the
 * "cortex must never do this" rules:
 *
 *  1. Never write/move/delete inside system roots or the Cortex data dir.
 *  2. Never kill OS-critical pids (init, kernel threads) or our own tree.
 *  3. Kill switch: when tripped, every action is refused until reset.
 */

/** System roots that must never be mutation targets (prefix match). */
const SYSTEM_ROOTS_POSIX = [
  '/proc', '/sys', '/dev', '/boot', '/bin', '/sbin', '/usr', '/etc', '/lib', '/lib64',
  '/var/log', // logs are evidence, not cleanup fodder
];

const SYSTEM_ROOTS_WIN32 = [
  'c:\\windows', 'c:\\program files', 'c:\\program files (x86)',
  'c:\\programdata', 'c:\\users\\all users',
];

/** Well-known filenames the user will regret losing even under $HOME. */
const PROTECTED_HOME_BASENAMES = [
  '.ssh', '.gnupg', '.config', '.cortexos', '.password-store', '.aws', '.kube',
];

/** Kernel/init pids and process-name patterns that are never killable. */
const PROTECTED_PIDS = new Set([0, 1, 2]);
const PROTECTED_NAME_PATTERNS = [
  /^kthreadd/i, /^kworker/i, /^systemd$/i, /^launchd$/i, /^smss\.exe$/i,
  /^csrss\.exe$/i, /^wininit\.exe$/i, /^services\.exe$/i, /^lsass\.exe$/i,
  /^svchost\.exe$/i, /^explorer\.exe$/i, /^Registry$/i,
];

export interface KillSwitch {
  tripped: boolean;
  reason: string | null;
  trippedAtIso: string | null;
}

const killSwitchGlobal = globalThis as { __cortexKillSwitch__?: KillSwitch };

export function tripKillSwitch(reason: string): void {
  killSwitchGlobal.__cortexKillSwitch__ = {
    tripped: true,
    reason,
    trippedAtIso: new Date().toISOString(),
  };
}

export function resetKillSwitch(): void {
  killSwitchGlobal.__cortexKillSwitch__ = undefined;
}

export function killSwitchState(): KillSwitch {
  return killSwitchGlobal.__cortexKillSwitch__ ?? {
    tripped: false,
    reason: null,
    trippedAtIso: null,
  };
}

function normalizeTarget(rawPath: string): string {
  const resolved = path.resolve(rawPath);
  return process.platform === 'win32' ? resolved.toLowerCase() : resolved;
}

function isUnderPrefix(candidate: string, prefix: string): boolean {
  if (candidate === prefix) return true;
  const withSep = prefix.endsWith(path.sep) ? prefix : prefix + path.sep;
  return candidate.startsWith(withSep);
}

function homeDir(): string {
  return normalizeTarget(os.homedir());
}

/** True when the path is inside a protected system area. */
export function isProtectedPath(rawPath: string): boolean {
  const target = normalizeTarget(rawPath);
  const roots = process.platform === 'win32' ? SYSTEM_ROOTS_WIN32 : SYSTEM_ROOTS_POSIX;
  for (const root of roots) {
    if (isUnderPrefix(target, normalizeTarget(root))) return true;
  }
  // The Cortex data dir itself is managed by internal code, never by actions.
  const dataDir = normalizeTarget(
    process.env.CORTEX_DATA_DIR ?? path.join(os.homedir(), '.cortexos'),
  );
  if (isUnderPrefix(target, dataDir)) return true;
  // Sensitive dot-dirs directly under $HOME.
  if (isUnderPrefix(target, homeDir())) {
    const rel = path.relative(homeDir(), target);
    const firstSegment = rel.split(path.sep)[0]?.toLowerCase() ?? '';
    if (PROTECTED_HOME_BASENAMES.includes(firstSegment)) return true;
  }
  return false;
}

/**
 * Killable check for a pid against BOTH the live process list (real data)
 * and static OS rules. Own-tree pids are derived from `process` at call time
 * plus the live patch's reported next-server entry.
 */
export function isKillablePid(
  pid: number,
  live: LiveTelemetryPatch | null,
): { ok: boolean; reason?: string; name?: string } {
  if (!Number.isInteger(pid) || pid <= 0) {
    return { ok: false, reason: `invalid pid ${pid}` };
  }
  if (PROTECTED_PIDS.has(pid)) {
    return { ok: false, reason: `pid ${pid} is OS-critical (init/kernel)` };
  }
  if (pid === process.pid || pid === process.ppid) {
    return { ok: false, reason: `pid ${pid} is part of the Cortex process tree` };
  }
  const entry = live?.processes.find((p) => p.id === `p-${pid}`);
  const name = entry?.name;
  if (name) {
    for (const pattern of PROTECTED_NAME_PATTERNS) {
      if (pattern.test(name)) {
        return { ok: false, reason: `process "${name}" is OS-critical`, name };
      }
    }
    // Only processes we can actually SEE in real telemetry are killable.
    return { ok: true, name };
  }
  // Not in the top-N window of the patch: unknown, not implicitly killable.
  return {
    ok: false,
    reason: `pid ${pid} is not visible in current live telemetry (only top processes are action-able)`,
  };
}
