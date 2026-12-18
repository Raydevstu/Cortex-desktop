import { execFile } from 'node:child_process';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import type { StartupApp } from '@/lib/cortex-types';
import type { LiveMetricCoverage } from '@/lib/live-telemetry-types';

/**
 * Real OS startup-item collector (Sprint 1, read-only).
 *
 * Sources, per platform:
 *  - Linux:   XDG autostart .desktop files (~/.config/autostart,
 *             /etc/xdg/autostart), enabled systemd user units, user crontab.
 *  - Windows: HKCU + HKLM Run / RunOnce registry values via reg.exe.
 *  - macOS:   ~/Library/LaunchAgents + /Library/LaunchAgents plists.
 *
 * CORTEX_AUTOSTART_DIR is a TEST SEAM: when set, it is the ONLY source
 * consulted (fixture mode) so tests stay deterministic on machines that
 * also have real systemd user units or a user crontab.
 *
 * Honesty contract:
 *  - `impact` reflects enablement status (enabled → Moderate, disabled → Low),
 *    NOT a measured boot cost — per-item boot cost needs boot instrumentation
 *    (not available portably) and is listed in coverage.notes.
 *  - `bootDelaySec` is always 0 and listed in coverage.unavailable.
 *  - Every returned item's source really exists (or came from a real query)
 *    at collection time.
 */

const execFileAsync = promisify(execFile);

const MAX_ITEMS = 40;

/** Deterministic djb2-style id seed — stable across restarts, no randomness. */
function stableId(prefix: string, seedText: string): string {
  let hash = 5381;
  for (let i = 0; i < seedText.length; i += 1) {
    hash = ((hash << 5) + hash + seedText.charCodeAt(i)) | 0;
  }
  return `${prefix}-${(hash >>> 0).toString(36)}`;
}

function truncate(value: string, max: number): string {
  return value.length <= max ? value : `${value.slice(0, max - 1)}…`;
}

function autostartDirs(): string[] {
  const override = process.env.CORTEX_AUTOSTART_DIR;
  if (override) return [override];
  return [
    path.join(os.homedir(), '.config', 'autostart'),
    '/etc/xdg/autostart',
  ];
}

interface DesktopEntry {
  name: string;
  exec: string;
  enabled: boolean;
  hidden: boolean;
  sourcePath: string;
}

function parseDesktopFile(filePath: string): DesktopEntry | null {
  try {
    const content = readFileSync(filePath, 'utf8');
    const get = (key: string): string | undefined => {
      const match = content.match(new RegExp(`^${key}\\s*=\\s*(.*)$`, 'mi'));
      return match?.[1]?.trim();
    };
    const exec = get('Exec');
    if (!exec) return null;
    const name = get('Name') ?? path.basename(filePath, '.desktop');
    const enabledRaw = get('X-GNOME-Autostart-enabled')?.toLowerCase();
    const hiddenRaw = get('Hidden')?.toLowerCase();
    return {
      name,
      exec,
      enabled: enabledRaw !== 'false' && hiddenRaw !== 'true',
      hidden: hiddenRaw === 'true',
      sourcePath: filePath,
    };
  } catch {
    return null;
  }
}

function collectLinuxAutostart(out: StartupApp[], resolved: ResolvedStartupItem[], coverage: LiveMetricCoverage): void {
  const foundAnyDir = autostartDirs().some((dir) => existsSync(dir));
  if (!foundAnyDir) {
    coverage.unavailable.push('startup: no XDG autostart directories exist');
    return;
  }
  for (const dir of autostartDirs()) {
    if (!existsSync(dir)) continue;
    let files: string[] = [];
    try {
      files = readdirSync(dir).filter((f) => f.endsWith('.desktop'));
    } catch {
      coverage.notes.push(`startup: could not read ${dir}`);
      continue;
    }
    for (const file of files) {
      const entry = parseDesktopFile(path.join(dir, file));
      if (!entry || entry.hidden) continue;
      out.push({
        id: stableId('su', entry.sourcePath),
        name: truncate(entry.name, 48),
        publisher: 'XDG autostart',
        impact: entry.enabled ? 'Moderate' : 'Low',
        bootDelaySec: 0,
        enabled: entry.enabled,
        recommendation: entry.enabled
          ? `Autostarts via ${entry.sourcePath} (Exec: ${truncate(entry.exec, 64)}). Boot cost is not measured; disable only if you do not need it at login.`
          : `Present but disabled: ${entry.sourcePath}.`,
        decisionConfidencePct: 100,
      });
      resolved.push({
        id: stableId('su', entry.sourcePath),
        name: entry.name,
        kind: 'xdg',
        source: entry.sourcePath,
        enabled: entry.enabled,
      });
      if (out.length >= MAX_ITEMS) return;
    }
  }
  coverage.measured.push('startup: XDG autostart entries (existence + enabled state)');
}

async function collectLinuxSystemd(out: StartupApp[], resolved: ResolvedStartupItem[], coverage: LiveMetricCoverage): Promise<void> {
  try {
    const { stdout } = await execFileAsync(
      'systemctl',
      ['--user', 'list-unit-files', '--type=service', '--state=enabled', '--no-pager', '--no-legend'],
      { timeout: 4_000 },
    );
    const lines = stdout.split('\n').map((l) => l.trim()).filter(Boolean);
    for (const line of lines) {
      const unitName = line.split(/\s+/)[0];
      if (!unitName.endsWith('.service')) continue;
      out.push({
        id: stableId('su', `systemd-user:${unitName}`),
        name: truncate(unitName, 48),
        publisher: 'systemd user unit',
        impact: 'Moderate',
        bootDelaySec: 0,
        enabled: true,
        recommendation: `Enabled systemd user service (${unitName}). Managed via 'systemctl --user disable'.`,
        decisionConfidencePct: 100,
      });
      resolved.push({
        id: stableId('su', `systemd-user:${unitName}`),
        name: unitName,
        kind: 'systemd',
        source: unitName,
        enabled: true,
      });
      if (out.length >= MAX_ITEMS) return;
    }
    if (lines.length > 0) coverage.measured.push('startup: enabled systemd user units');
  } catch {
    coverage.notes.push('startup: systemctl --user unavailable (no systemd user session)');
  }
}

async function collectLinuxCron(out: StartupApp[], resolved: ResolvedStartupItem[], coverage: LiveMetricCoverage): Promise<void> {
  try {
    const { stdout } = await execFileAsync('crontab', ['-l'], { timeout: 4_000 });
    const lines = stdout.split('\n').filter((l) => l.trim() && !l.startsWith('#'));
    if (lines.length === 0) {
      coverage.notes.push('startup: user crontab is empty');
      return;
    }
    out.push({
      id: stableId('su', 'crontab:user'),
      name: 'User crontab',
      publisher: 'cron',
      impact: 'Moderate',
      bootDelaySec: 0,
      enabled: true,
      recommendation: `User crontab has ${lines.length} scheduled lines; review with 'crontab -l'.`,
      decisionConfidencePct: 100,
    });
    resolved.push({
      id: stableId('su', 'crontab:user'),
      name: 'User crontab',
      kind: 'cron',
      source: 'crontab',
      enabled: true,
    });
    coverage.measured.push('startup: user crontab line count');
  } catch {
    coverage.notes.push('startup: user crontab unavailable or empty');
  }
}

async function collectWindowsRegistry(out: StartupApp[], resolved: ResolvedStartupItem[], coverage: LiveMetricCoverage): Promise<void> {
  const hives: Array<{ hive: string; label: string }> = [
    { hive: 'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Run', label: 'HKCU Run' },
    { hive: 'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\RunOnce', label: 'HKCU RunOnce' },
    { hive: 'HKLM\\Software\\Microsoft\\Windows\\CurrentVersion\\Run', label: 'HKLM Run' },
  ];
  let anyQueried = false;
  for (const { hive, label } of hives) {
    try {
      const { stdout } = await execFileAsync('reg', ['query', hive], { timeout: 5_000 });
      anyQueried = true;
      for (const line of stdout.split('\n')) {
        const match = line.match(/^\s+(\S+)\s+REG_(?:SZ|EXPAND_SZ)\s+(.*)$/i);
        if (!match) continue;
        const [, valueName, command] = match;
        out.push({
          id: stableId('su', `${hive}:${valueName}`),
          name: truncate(valueName, 48),
          publisher: label,
          impact: 'Moderate',
          bootDelaySec: 0,
          enabled: true,
          recommendation: `Runs at login via registry ${hive}: ${truncate(command, 96)}.`,
          decisionConfidencePct: 100,
        });
        resolved.push({
          id: stableId('su', `${hive}:${valueName}`),
          name: valueName,
          kind: 'registry',
          source: `${hive}:${valueName}`,
          enabled: true,
        });
        if (out.length >= MAX_ITEMS) return;
      }
    } catch {
      // A missing hive (e.g. RunOnce) is normal on a healthy Windows box.
    }
  }
  if (anyQueried) coverage.measured.push('startup: Windows registry Run/RunOnce values');
  else coverage.notes.push('startup: reg.exe query failed for all hives');
}

function parsePlist(content: string): { label: string | null; runAtLoad: boolean } {
  const labelMatch = content.match(/<key>Label<\/key>\s*<string>([^<]+)<\/string>/i);
  const runMatch = content.match(/<key>RunAtLoad<\/key>\s*<(true|false)\/>/i);
  return {
    label: labelMatch?.[1] ?? null,
    runAtLoad: runMatch ? runMatch[1].toLowerCase() === 'true' : true, // RunAtLoad defaults to true
  };
}

function collectMacLaunchAgents(out: StartupApp[], resolved: ResolvedStartupItem[], coverage: LiveMetricCoverage): void {
  const dirs = [
    path.join(os.homedir(), 'Library', 'LaunchAgents'),
    '/Library/LaunchAgents',
  ];
  const existing = dirs.filter((d) => existsSync(d));
  if (existing.length === 0) {
    coverage.unavailable.push('startup: no LaunchAgents directories');
    return;
  }
  for (const dir of existing) {
    let files: string[] = [];
    try {
      files = readdirSync(dir).filter((f) => f.endsWith('.plist'));
    } catch {
      continue;
    }
    for (const file of files) {
      const filePath = path.join(dir, file);
      let content = '';
      try {
        content = readFileSync(filePath, 'utf8');
      } catch {
        continue;
      }
      const { label, runAtLoad } = parsePlist(content);
      out.push({
        id: stableId('su', filePath),
        name: truncate(label ?? file, 48),
        publisher: 'LaunchAgent',
        impact: runAtLoad ? 'Moderate' : 'Low',
        bootDelaySec: 0,
        enabled: runAtLoad,
        recommendation: `LaunchAgent at ${filePath}${runAtLoad ? ' (RunAtLoad)' : ' (loaded on demand)'}.`,
        decisionConfidencePct: 100,
      });
      resolved.push({
        id: stableId('su', filePath),
        name: label ?? file,
        kind: 'launchagent',
        source: filePath,
        enabled: runAtLoad,
      });
      if (out.length >= MAX_ITEMS) return;
    }
  }
  coverage.measured.push('startup: LaunchAgent plists (Label + RunAtLoad)');
}

export async function collectStartupItems(): Promise<{
  items: StartupApp[];
  coverage: LiveMetricCoverage;
}> {
  const coverage: LiveMetricCoverage = { measured: [], unavailable: [], notes: [] };
  const items: StartupApp[] = [];
  const resolved: ResolvedStartupItem[] = [];

  const fixtureMode = Boolean(process.env.CORTEX_AUTOSTART_DIR);
  if (fixtureMode || os.platform() === 'linux') {
    collectLinuxAutostart(items, resolved, coverage);
    if (!fixtureMode) {
      await collectLinuxSystemd(items, resolved, coverage);
      await collectLinuxCron(items, resolved, coverage);
    }
  } else if (os.platform() === 'win32') {
    await collectWindowsRegistry(items, resolved, coverage);
  } else if (os.platform() === 'darwin') {
    collectMacLaunchAgents(items, resolved, coverage);
  } else {
    coverage.unavailable.push(`startup: unsupported platform ${os.platform()}`);
  }

  coverage.unavailable.push('startup: bootDelaySec (needs boot-phase instrumentation, unmeasured)');
  coverage.notes.push(
    'startup: impact field reflects enablement status, not a measured boot cost.',
  );

  refreshResolver(resolved);
  return { items, coverage };
}

// ---------------------------------------------------------------------------
// Sprint 2: id → source resolver for the startup.disable action.
// ---------------------------------------------------------------------------

export type StartupItemKind = 'xdg' | 'systemd' | 'cron' | 'registry' | 'launchagent';

export interface ResolvedStartupItem {
  id: string;
  name: string;
  kind: StartupItemKind;
  /** XDG: the .desktop file path. systemd: the unit name. Others: label. */
  source: string;
  enabled: boolean;
}

const resolverGlobal = globalThis as { __cortexStartupIndex__?: Map<string, ResolvedStartupItem> };

function refreshResolver(resolved: ResolvedStartupItem[]): void {
  resolverGlobal.__cortexStartupIndex__ = new Map(resolved.map((r) => [r.id, r]));
}

/** Resolve a startup item id to its real source, as last collected. */
export function resolveStartupItemById(id: string): ResolvedStartupItem | null {
  return resolverGlobal.__cortexStartupIndex__?.get(id) ?? null;
}
