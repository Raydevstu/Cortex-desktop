import { readdir, readFile } from 'node:fs/promises';
import os from 'node:os';

/**
 * Linux /proc process collector (Sprint 8 fix).
 *
 * systeminformation's processes() shells out to `ps`, which does not exist
 * on slim cloud runtimes (ZCode Sites: Debian 12, Node 24, no procps) — the
 * call fails and the dashboard reported processCount = 0. This module reads
 * the kernel's own /proc directory instead, so it works everywhere Linux
 * exposes /proc:
 *
 * - processCount = number of /proc/<pid> entries (always honest, even when
 *   an individual stat read fails).
 * - name/pid/ppid from /proc/<pid>/stat (comm + field 4).
 * - resident memory from /proc/<pid>/statm field 2 (pages).
 * - CPU% from utime+stime deltas between two scans (CLK_TCK = 100, the
 *   Linux userspace HZ; stat fields are expressed in these ticks).
 * - full command line from /proc/<pid>/cmdline.
 *
 * Read-only: this module never starts, stops or signals anything.
 */

export const LINUX_CLK_TCK = 100;
const PAGE_SIZE_FALLBACK = 4096;

export interface RawProcess {
  pid: number;
  ppid?: number;
  name?: string;
  cpu?: number;
  mem?: number;
  command?: string;
}

interface ProcCpuSample {
  ticks: number;
  atMs: number;
}

/** Per-pid CPU history (module-scoped, server-side only). */
const cpuHistory = new Map<number, ProcCpuSample>();

/**
 * Parses a /proc/<pid>/stat line. comm is space/paren-safe: everything
 * between the first '(' and the LAST ')' is the executable name.
 * Returns null for malformed input.
 */
export function parseProcStatLine(line: string): {
  pid: number;
  comm: string;
  state: string;
  ppid: number;
  utimeTicks: number;
  stimeTicks: number;
} | null {
  const open = line.indexOf('(');
  const close = line.lastIndexOf(')');
  if (open <= 0 || close <= open) return null;
  const pid = Number.parseInt(line.slice(0, open).trim(), 10);
  if (!Number.isFinite(pid)) return null;
  const comm = line.slice(open + 1, close);
  const rest = line.slice(close + 1).trim().split(/\s+/);
  // rest[0] = state, rest[1] = ppid, ..., rest[11] = utime, rest[12] = stime
  const state = rest[0] ?? '';
  const ppid = Number.parseInt(rest[1] ?? '', 10);
  const utime = Number.parseInt(rest[11] ?? '', 10);
  const stime = Number.parseInt(rest[12] ?? '', 10);
  return {
    pid,
    comm,
    state,
    ppid: Number.isFinite(ppid) ? ppid : 0,
    utimeTicks: Number.isFinite(utime) ? utime : 0,
    stimeTicks: Number.isFinite(stime) ? stime : 0,
  };
}

/** Parses a /proc/<pid>/statm line; returns resident bytes or null. */
export function parseProcStatmResidentBytes(
  line: string,
  pageSize = PAGE_SIZE_FALLBACK,
): number | null {
  const fields = line.trim().split(/\s+/);
  const residentPages = Number.parseInt(fields[1] ?? '', 10);
  if (!Number.isFinite(residentPages) || residentPages < 0) return null;
  return residentPages * pageSize;
}

function cpuPercentFor(
  pid: number,
  utimeTicks: number,
  stimeTicks: number,
  nowMs: number,
): number {
  const totalTicks = utimeTicks + stimeTicks;
  const prev = cpuHistory.get(pid);
  cpuHistory.set(pid, { ticks: totalTicks, atMs: nowMs });
  if (!prev) return 0; // First scan: no delta yet — honest 0.
  const elapsedSec = (nowMs - prev.atMs) / 1000;
  if (elapsedSec <= 0.25) return 0; // Too soon for a meaningful delta.
  const deltaTicks = totalTicks - prev.ticks;
  if (deltaTicks <= 0) return 0;
  // One CPU core fully busy = 100%; a multi-threaded burner can exceed it.
  const pct = (deltaTicks / LINUX_CLK_TCK / elapsedSec) * 100;
  return Math.max(0, Math.min(400, pct));
}

function pruneCpuHistory(alivePids: Set<number>): void {
  if (cpuHistory.size <= 1024 + alivePids.size) return;
  for (const pid of cpuHistory.keys()) {
    if (cpuHistory.size <= 512) break;
    if (!alivePids.has(pid)) cpuHistory.delete(pid);
  }
}

/**
 * Scans /proc directly. Returns null when /proc is not a directory (non
 * Linux) or entirely unreadable — callers then fall back to ps-based
 * collection. An EMPTY list is a valid measurement (a PID namespace can
 * legitimately hold only a handful of processes).
 */
export async function readProcProcesses(): Promise<RawProcess[] | null> {
  const procRoot = '/proc';
  let entries: string[];
  try {
    entries = await readdir(procRoot);
  } catch {
    return null;
  }
  const pidEntries = entries.filter((name) => /^[0-9]+$/.test(name));
  if (pidEntries.length === 0) return null;

  const nowMs = Date.now();
  const totalMemBytes = os.totalmem();
  const pageSize = PAGE_SIZE_FALLBACK;
  const results: RawProcess[] = [];
  const alivePids = new Set<number>();

  await Promise.all(
    pidEntries.map(async (pidEntry) => {
      const pid = Number.parseInt(pidEntry, 10);
      if (!Number.isFinite(pid)) return;
      alivePids.add(pid);
      try {
        const statLine = await readFile(`${procRoot}/${pidEntry}/stat`, 'utf8');
        const parsed = parseProcStatLine(statLine);
        if (!parsed) return;
        let residentBytes: number | null = null;
        try {
          const statmLine = await readFile(
            `${procRoot}/${pidEntry}/statm`,
            'utf8',
          );
          residentBytes = parseProcStatmResidentBytes(statmLine, pageSize);
        } catch {
          // Kernel threads and exotic entries have no statm values worth
          // reading; mem stays 0.
        }
        let command: string | undefined;
        try {
          const cmdline = await readFile(
            `${procRoot}/${pidEntry}/cmdline`,
            'utf8',
          );
          const joined = cmdline.replace(/\0/g, ' ').trim();
          if (joined) command = joined;
        } catch {
          // Kernel threads have an empty cmdline — name from stat is used.
        }
        results.push({
          pid,
          ppid: parsed.ppid > 0 ? parsed.ppid : undefined,
          name: parsed.comm || `PID ${pid}`,
          cpu: cpuPercentFor(pid, parsed.utimeTicks, parsed.stimeTicks, nowMs),
          mem:
            residentBytes !== null && totalMemBytes > 0
              ? (residentBytes / totalMemBytes) * 100
              : 0,
          command,
        });
      } catch {
        // Process vanished between readdir and read — skip it, but the
        // processCount still came from the directory listing.
      }
    }),
  );

  pruneCpuHistory(alivePids);
  // Keep the strongest processes visible; the caller also sorts, this just
  // bounds the array when PID namespaces are huge.
  if (results.length > 512) {
    results.sort((a, b) => (b.mem ?? 0) - (a.mem ?? 0));
    results.length = 512;
  }
  return results;
}

/**
 * processCount measured from the /proc directory listing alone — robust
 * even when individual stat files are unreadable (hidepid mounts etc.).
 * Returns null on non-Linux/unreadable /proc.
 */
export async function countProcProcesses(): Promise<number | null> {
  try {
    const entries = await readdir('/proc');
    return entries.filter((name) => /^[0-9]+$/.test(name)).length;
  } catch {
    return null;
  }
}
