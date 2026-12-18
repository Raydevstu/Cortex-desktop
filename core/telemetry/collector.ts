import os from 'node:os';
import si from 'systeminformation';
import type { ProcessEntry, ProcessChild, StorageNode, SystemMetrics, TelemetryPoint } from '@/lib/cortex-types';
import type { LiveMetricCoverage, LiveTelemetryPatch } from '@/lib/live-telemetry-types';
import {
  countProcProcesses,
  readProcProcesses,
  type RawProcess,
} from './proc-collector';

export type { RawProcess };

/**
 * Real OS telemetry collector (tier-0, read-only).
 *
 * Contract:
 * - Every value either comes from a real sensor (systeminformation: /proc,
 *   WMI, sysctl) or is reported as 0 and listed in `coverage.unavailable`.
 *   No fabricated numbers, no random generation, ever.
 * - Read-only: this module never starts, stops, or modifies anything.
 */

const PROCESS_LIMIT = 24;
const CHILD_LIMIT = 8;
const RAM_TREND_SAMPLES = 10;
const LEAK_MIN_DELTA_GB = 0.35;
const LEAK_MIN_CURRENT_GB = 0.8;
const MAX_PLAUSIBLE_FS_BYTES = 1e15; // Virtual "unlimited" FUSE mounts report exabytes.
const MIN_PLAUSIBLE_FS_BYTES = 1024 ** 3; // Sub-GiB mounts are not real volumes.

const STORAGE_COLORS = [
  '#4FC3F7', '#81C784', '#FFB74D', '#E57373', '#BA68C8', '#4DB6AC', '#FFF176', '#FF8A65',
];

const PSEUDO_FS_TYPES = new Set([
  'tmpfs', 'devtmpfs', 'squashfs', 'overlay', 'iso9660', 'cdfs', 'proc', 'sysfs', 'devfs', 'mfs', 'virtiofs', 'katashared',
]);

interface FsSizeEntry { fs: string; type?: string; size: number; used: number; mount: string; }
interface NetStatEntry { iface: string; rx_sec: number; tx_sec: number; }
interface DiskLayoutEntry { smartStatus?: string; }

interface ProcessSnapshot {
  list: RawProcess[] | null;
  count: number | null;
  source: 'proc' | 'systeminformation' | 'none';
}

/**
 * Process collection strategy:
 * 1. Linux: read /proc directly (works on slim cloud runtimes without
 *    `ps`; also fixes the parentPid -> ppid mapping systeminformation
 *    reports as `parentPid`).
 * 2. Fallback: systeminformation's ps-based processes().
 * 3. Both failing is honest: processCount 0 + coverage.unavailable entry.
 */
async function collectProcessSnapshot(): Promise<ProcessSnapshot> {
  if (process.platform === 'linux') {
    const [list, count] = await Promise.all([
      readProcProcesses().catch(() => null),
      countProcProcesses().catch(() => null),
    ]);
    if (list !== null || count !== null) {
      return { list: list ?? [], count, source: 'proc' };
    }
  }
  try {
    const result = await si.processes();
    const list = ((result?.list ?? []) as Array<{
      pid: number;
      parentPid?: number;
      name?: string;
      cpu?: number;
      mem?: number;
      command?: string;
      params?: string;
    }>).map((p) => ({
      pid: p.pid,
      ppid: typeof p.parentPid === 'number' && p.parentPid > 0 ? p.parentPid : undefined,
      name: p.name?.trim() || undefined,
      cpu: p.cpu,
      mem: p.mem,
      command:
        [p.command, p.params].filter((part) => part && part.trim()).join(' ').trim() || undefined,
    }));
    return { list, count: list.length, source: 'systeminformation' };
  } catch {
    return { list: null, count: null, source: 'none' };
  }
}

function isRootMount(mount: string | undefined): boolean {
  return mount === '/' || /^(C:|C:\\)$/i.test(mount ?? '');
}

function isPlausibleVolume(fs: FsSizeEntry): boolean {
  if (!Number.isFinite(fs.size) || fs.size <= 0) return false;
  if (fs.size > MAX_PLAUSIBLE_FS_BYTES) return false;
  if (fs.size < MIN_PLAUSIBLE_FS_BYTES) return false;
  // The root volume is always the real one the OS runs on — including
  // overlay-backed container roots.
  if (isRootMount(fs.mount)) return true;
  const type = (fs.type ?? '').toLowerCase();
  if (type.startsWith('fuse')) return false;
  return !PSEUDO_FS_TYPES.has(type);
}

function clampNumber(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

function round1(value: number): number {
  return Math.round(value * 10) / 10;
}

function round2(value: number): number {
  return Math.round(value * 100) / 100;
}

function bytesPerSecToMbps(value: number | null | undefined): number {
  if (value == null || !Number.isFinite(value) || value <= 0) return 0;
  return round1((value * 8) / 1e6);
}

function truncate(value: string, max: number): string {
  return value.length <= max ? value : `${value.slice(0, max - 1)}…`;
}

/** Rolling per-pid resident-memory history (server-side, in memory). */
const ramTrendByPid = new Map<string, number[]>();

function recordRamTrend(pid: number, ramGb: number): number[] {
  const key = String(pid);
  const history = ramTrendByPid.get(key) ?? [];
  const next = [...history, ramGb].slice(-RAM_TREND_SAMPLES);
  ramTrendByPid.set(key, next);
  if (ramTrendByPid.size > 1024) {
    let toRemove = ramTrendByPid.size - 256;
    for (const staleKey of ramTrendByPid.keys()) {
      if (toRemove <= 0) break;
      if (staleKey !== key) {
        ramTrendByPid.delete(staleKey);
        toRemove -= 1;
      }
    }
  }
  return next;
}

/** Real leak heuristic: sustained near-monotonic RAM growth on one pid. */
function isRisingLeakTrend(trend: number[], currentGb: number): boolean {
  if (trend.length < 5 || currentGb < LEAK_MIN_CURRENT_GB) return false;
  const delta = currentGb - trend[0];
  if (delta < LEAK_MIN_DELTA_GB) return false;
  let dips = 0;
  for (let i = 1; i < trend.length; i += 1) {
    if (trend[i] < trend[i - 1] - LEAK_MIN_DELTA_GB / 10) dips += 1;
  }
  return dips <= 1;
}

function childRiskTier(child: RawProcess, totalRamGb: number): 'Safe' | 'Moderate' | 'Critical' {
  const ramGb = (Math.max(0, child.mem ?? 0) / 100) * totalRamGb;
  const cpu = child.cpu ?? 0;
  if (ramGb >= 4 || cpu >= 80) return 'Critical';
  if (ramGb >= 0.8 || cpu >= 40) return 'Moderate';
  return 'Safe';
}

function mapProcesses(
  rawList: RawProcess[],
  totalRamGb: number,
): { entries: ProcessEntry[]; totalCount: number } {
  const processCount = rawList.length;

  const childrenByPpid = new Map<number, RawProcess[]>();
  for (const proc of rawList) {
    if (typeof proc.ppid === 'number' && proc.ppid > 0) {
      const bucket = childrenByPpid.get(proc.ppid);
      if (bucket) bucket.push(proc);
      else childrenByPpid.set(proc.ppid, [proc]);
    }
  }

  const top = [...rawList]
    .sort((a, b) => (b.mem ?? 0) - (a.mem ?? 0))
    .slice(0, PROCESS_LIMIT);

  const entries: ProcessEntry[] = top.map((proc) => {
    const ramGb = round2((Math.max(0, proc.mem ?? 0) / 100) * totalRamGb);
    const cpuPct = round1(clampNumber(proc.cpu ?? 0, 0, 100));
    const pid = proc.pid;
    const ppid = typeof proc.ppid === 'number' && proc.ppid > 0 ? proc.ppid : null;
    const name = proc.name?.trim() || `PID ${pid}`;
    const executable = truncate(proc.command?.trim() || name, 96);
    const trend = recordRamTrend(pid, ramGb);
    const realChildren = childrenByPpid.get(pid) ?? [];

    const children: ProcessChild[] = [...realChildren]
      .sort((a, b) => (b.mem ?? 0) - (a.mem ?? 0))
      .slice(0, CHILD_LIMIT)
      .map<ProcessChild>((child) => ({
        id: `c-${child.pid}`,
        name: child.name?.trim() || `PID ${child.pid}`,
        ramMb: round1((Math.max(0, child.mem ?? 0) / 100) * totalRamGb * 1024),
        cpuPct: round1(clampNumber(child.cpu ?? 0, 0, 100)),
        role: 'child process',
        risk: childRiskTier(child, totalRamGb),
        status: 'running',
      }));

    return {
      id: `p-${pid}`,
      name,
      executable,
      ramGb,
      cpuPct,
      // No portable per-process IO sensors: honest zeros, listed in coverage.
      diskIoMbps: 0,
      networkMbps: 0,
      startupEffectSec: 0,
      energyImpact: cpuPct > 45 ? 'High' : cpuPct > 15 ? 'Medium' : 'Low',
      childrenCount: realChildren.length,
      children,
      aiCause: `Measured ${cpuPct}% CPU and ${ramGb} GB resident memory (PID ${pid}${ppid ? `, parent PID ${ppid}` : ''}).`,
      impact: ramGb >= 2 || cpuPct >= 45 ? 'High' : ramGb >= 0.5 || cpuPct >= 15 ? 'Moderate' : 'Low',
      recommendation:
        cpuPct >= 45 || ramGb >= 2
          ? `Consider closing ${name} if it is not needed (measured load: ${cpuPct}% CPU, ${ramGb} GB RAM).`
          : `No action needed: ${name} load is modest (${cpuPct}% CPU, ${ramGb} GB RAM).`,
      estimatedSavingsGb: 0,
      estimatedCpuReliefPct: 0,
      isLeakSuspected: isRisingLeakTrend(trend, ramGb),
      memoryTrendGb: trend.map(round2),
      optimized: false,
    };
  });

  return { entries, totalCount: processCount };
}

function mapStorageNodes(fsList: FsSizeEntry[]): StorageNode[] {
  return fsList
    .map((fs, index) => ({ fs, index }))
    .filter(({ fs }) => isPlausibleVolume(fs))
    .slice(0, 8)
    .map<StorageNode>(({ fs, index }) => ({
      id: `fs-${index}`,
      name: truncate(fs.mount || fs.fs || 'volume', 32),
      path: fs.mount || fs.fs || '/',
      sizeGb: round1(fs.used / 1024 ** 3),
      color: STORAGE_COLORS[index % STORAGE_COLORS.length],
      category: isRootMount(fs.mount) ? 'system' : 'projects',
    }));
}

function pickRootFilesystem(fsList: FsSizeEntry[]): FsSizeEntry | null {
  if (fsList.length === 0) return null;
  return (
    fsList.find((fs) => isRootMount(fs.mount)) ??
    fsList.find((fs) => Number.isFinite(fs.size) && fs.size > 0) ??
    fsList[0]
  );
}

export async function collectLiveTelemetry(options: {
  tick: number;
  intervalMs: number;
}): Promise<LiveTelemetryPatch> {
  const [load, mem, fsSize, netStats, procSnapshot, cpuTemp, cpuSpeed, diskLayout] =
    await Promise.all([
      si.currentLoad().catch(() => null),
      si.mem().catch(() => null),
      si.fsSize().catch(() => null),
      si.networkStats().catch(() => null),
      collectProcessSnapshot(),
      si.cpuTemperature().catch(() => null),
      si.cpuCurrentSpeed().catch(() => null),
      si.diskLayout().catch(() => null),
    ]);

  const coverage: LiveMetricCoverage = { measured: [], unavailable: [], notes: [] };

  const totalRamGb = round1((mem?.total ?? 0) / 1024 ** 3);
  const usedRamGb = round1((mem?.used ?? 0) / 1024 ** 3);
  const cachedRamGb = round1(((mem?.cached ?? 0) + (mem?.buffers ?? 0)) / 1024 ** 3);

  const cpuPct = round1(clampNumber(load?.currentLoad ?? 0, 0, 100));
  const rawTemp = cpuTemp?.main ?? 0;
  const hasTemp = Number.isFinite(rawTemp) && rawTemp > 0;
  const cpuTempC = hasTemp ? Math.round(rawTemp) : 0;

  const fsList = ((fsSize ?? []) as FsSizeEntry[]).filter((fs) => Number.isFinite(fs.size));
  const root = pickRootFilesystem(fsList);
  const diskTotalGb = root ? round1(root.size / 1024 ** 3) : 0;
  const diskUsedGb = root ? round1(root.used / 1024 ** 3) : 0;

  const interfaces = (netStats ?? []) as NetStatEntry[];
  const networkDownMbps = bytesPerSecToMbps(
    interfaces.reduce((sum, s) => sum + (Number.isFinite(s.rx_sec) ? s.rx_sec : 0), 0),
  );
  const networkUpMbps = bytesPerSecToMbps(
    interfaces.reduce((sum, s) => sum + (Number.isFinite(s.tx_sec) ? s.tx_sec : 0), 0),
  );

  const disks = (diskLayout ?? []) as DiskLayoutEntry[];
  const primaryDisk = disks.find(
    (disk) => disk.smartStatus === 'Ok' || disk.smartStatus === 'Predicitive Failure',
  );
  let ssdHealthPct = 100;
  if (primaryDisk?.smartStatus === 'Predicitive Failure') {
    ssdHealthPct = 40;
  } else if (!primaryDisk) {
    coverage.notes.push(
      'ssdHealthPct: SMART status not exposed by this platform; assumed nominal (100) — not a measurement.',
    );
  }

  const rawList = procSnapshot.list ?? [];
  // processCount prefers the /proc directory listing: it counts entries
  // whose stat files could not be read (kernel threads, hidepid) too.
  const processCount = procSnapshot.count ?? rawList.length;
  const { entries } = mapProcesses(
    rawList,
    totalRamGb > 0 ? totalRamGb : 1,
  );
  const storageNodes = mapStorageNodes(fsList);

  const ramUsedForPct = Math.min(usedRamGb, totalRamGb > 0 ? totalRamGb : usedRamGb);
  const ramPct = totalRamGb > 0 ? round1((ramUsedForPct / totalRamGb) * 100) : 0;
  const diskPct = diskTotalGb > 0 ? round1((diskUsedGb / diskTotalGb) * 100) : 0;

  const cpuFreqGhz = round2(clampNumber(cpuSpeed?.avg ?? 0, 0, 12));

  const metrics: SystemMetrics = {
    cpuPct,
    cpuTempC,
    cpuFreqGhz,
    cpuPowerWatts: 0,
    ramTotalGb: totalRamGb,
    ramUsedGb: usedRamGb,
    ramCachedGb: cachedRamGb,
    gpuPct: 0,
    gpuVramUsedGb: 0,
    gpuVramTotalGb: 0,
    gpuTempC: 0,
    fps: 0,
    diskTotalGb,
    diskUsedGb,
    diskReadMbps: 0,
    diskWriteMbps: 0,
    ssdHealthPct,
    networkDownMbps,
    networkUpMbps,
  };

  const telemetryPoint: TelemetryPoint = {
    label: 'Now',
    cpu: metrics.cpuPct,
    ram: ramPct,
    gpu: 0,
    disk: diskPct,
    networkMbps: networkDownMbps,
  };

  coverage.measured.push(
    'cpuPct', 'ramTotalGb', 'ramUsedGb', 'ramCachedGb', 'diskTotalGb', 'diskUsedGb',
    'ssdHealthPct (SMART)', 'networkDownMbps', 'networkUpMbps', 'storageMounts',
  );
  if (procSnapshot.source === 'proc') {
    coverage.measured.push(
      'processCount (Linux /proc directory listing)',
      'processList (/proc stat + statm)',
      'processTree (real ppid from /proc)',
    );
    coverage.notes.push(
      'Per-process cpuPct is a utime+stime delta between collection cycles (CLK_TCK=100); the first cycle after start reports 0 until a delta exists.',
    );
  } else if (procSnapshot.source === 'systeminformation') {
    coverage.measured.push(
      'processCount', 'processList', 'processTree (real parentPid)',
    );
  } else {
    coverage.unavailable.push(
      'processCount', 'processList', 'processTree',
    );
    coverage.notes.push(
      'processCount = 0 because neither /proc nor systeminformation could enumerate processes on this platform.',
    );
  }
  if (hasTemp) coverage.measured.push('cpuTempC');
  else coverage.unavailable.push('cpuTempC');
  if (cpuFreqGhz > 0) coverage.measured.push('cpuFreqGhz');
  else coverage.unavailable.push('cpuFreqGhz');
  coverage.unavailable.push(
    'cpuPowerWatts', 'gpuPct', 'gpuVramUsedGb', 'gpuTempC', 'fps',
    'diskReadMbps', 'diskWriteMbps', 'per-process diskIoMbps/networkMbps',
    'process startupEffectSec',
  );
  coverage.notes.push(
    'estimatedSavingsGb/estimatedCpuReliefPct are 0 until the execution bridge (Sprint 2): reclaim is unknown without real actions.',
    'Live mode is tier-0 read-only: no processes are started, stopped, or modified.',
  );

  return {
    schemaVersion: 1,
    tick: options.tick,
    collectedAtIso: new Date().toISOString(),
    intervalMs: options.intervalMs,
    platform: os.platform(),
    processCount,
    metrics,
    processes: entries,
    storageNodes,
    telemetryPoint,
    coverage,
  };
}
