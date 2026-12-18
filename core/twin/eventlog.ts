import { execFile } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import os from 'node:os';
import { promisify } from 'node:util';
import type { LiveMetricCoverage, OsLogEvent } from '@/lib/live-telemetry-types';

/**
 * Real OS event-log tail (Sprint 1, read-only).
 *
 * Linux   : journalctl (user) → /var/log/syslog → /var/log/messages → dmesg.
 * Windows : Get-WinEvent over the System log (last 24h, newest 60).
 * macOS   : `log show --last 30m --style compact` (time-boxed, it is slow).
 *
 * Honesty: every line returned is a real line from the claimed source. When
 * no source is readable (common in minimal containers) the result is an
 * empty list plus a coverage note — never a fabricated event.
 */

const execFileAsync = promisify(execFile);

const MAX_EVENTS = 60;
const MAX_MESSAGE_CHARS = 300;

let eventSeq = 0;

function truncate(value: string, max: number): string {
  const compact = value.replace(/\s+/g, ' ').trim();
  return compact.length <= max ? compact : `${compact.slice(0, max - 1)}…`;
}

function classifyLevel(line: string): OsLogEvent['level'] {
  if (/\b(err|error|crit|fatal|fail(ed)?|fail)\b/i.test(line)) return 'error';
  if (/\b(warn|warning|alert)\b/i.test(line)) return 'warn';
  if (/\b(info|notice|debug)\b/i.test(line)) return 'info';
  return 'unknown';
}

/** journalctl/dmesg short format: "Mon YYYY-MM-DD HH:MM:SS TZ host proc[pid]: msg". */
function parseJournalTimestamp(line: string): string | null {
  const match = line.match(/^([A-Z][a-z]{2}\s+\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2})/);
  if (match) {
    const parsed = new Date(`${match[1]}Z`);
    return Number.isNaN(parsed.getTime()) ? null : parsed.toISOString();
  }
  return null;
}

/** syslog line: "Mon DD HH:MM:SS host proc[pid]: msg" (no year — best effort). */
function parseSyslogTimestamp(line: string): string | null {
  const match = line.match(/^([A-Z][a-z]{2}\s+\d{1,2} \d{2}:\d{2}:\d{2})/);
  if (!match) return null;
  const now = new Date();
  const parsed = new Date(`${now.getFullYear()} ${match[1]} Z`);
  // If the parsed date is in the far future or past, syslog year-guessing failed.
  if (Number.isNaN(parsed.getTime())) return null;
  const driftDays = Math.abs(now.getTime() - parsed.getTime()) / 86_400_000;
  return driftDays > 30 ? null : parsed.toISOString();
}

function fromLines(
  lines: string[],
  source: string,
  timestampParser: ((line: string) => string | null) | null,
  out: OsLogEvent[],
): void {
  for (const line of lines) {
    if (!line.trim()) continue;
    out.push({
      id: `ev-${process.pid}-${eventSeq++}`,
      timestampIso: timestampParser ? timestampParser(line) : null,
      source,
      level: classifyLevel(line),
      message: truncate(line, MAX_MESSAGE_CHARS),
    });
    if (out.length >= MAX_EVENTS) return;
  }
}

async function tryExec(
  file: string,
  args: string[],
  timeoutMs: number,
): Promise<string | null> {
  try {
    const { stdout } = await execFileAsync(file, args, {
      timeout: timeoutMs,
      maxBuffer: 512 * 1024,
    });
    return stdout;
  } catch {
    return null;
  }
}

async function collectLinux(out: OsLogEvent[], coverage: LiveMetricCoverage): Promise<void> {
  const journal = await tryExec(
    'journalctl',
    ['--user', '-n', '60', '--no-pager', '-o', 'short'],
    4_000,
  );
  if (journal && journal.trim()) {
    fromLines(journal.split('\n'), 'journalctl', parseJournalTimestamp, out);
    coverage.measured.push('events: journalctl (user journal tail)');
    return;
  }

  for (const file of ['/var/log/syslog', '/var/log/messages']) {
    if (!existsSync(file)) continue;
    try {
      const content = readFileSync(file, 'utf8');
      const lines = content.split('\n').slice(-MAX_EVENTS);
      fromLines(lines, file, parseSyslogTimestamp, out);
      coverage.measured.push(`events: ${file} tail`);
      return;
    } catch {
      // Permission denied — try next source.
    }
  }

  const dmesg = await tryExec('dmesg', ['--ctime', '-n', MAX_EVENTS.toString()], 4_000);
  if (dmesg && dmesg.trim()) {
    fromLines(dmesg.split('\n'), 'dmesg', parseJournalTimestamp, out);
    coverage.measured.push('events: dmesg kernel ring buffer');
    return;
  }

  coverage.notes.push(
    'events: no readable OS log source (journalctl/syslog/messages/dmesg all unavailable) — common in minimal containers',
  );
}

async function collectWindows(out: OsLogEvent[], coverage: LiveMetricCoverage): Promise<void> {
  const psScript =
    "Get-WinEvent -FilterHashtable @{LogName='System'; StartTime=(Get-Date).AddHours(-24)} -MaxEvents 60 | ForEach-Object { \"{0}|{1}|{2}\" -f $_.TimeCreated.ToString('o'), $_.LevelDisplayName, ($_.Message -replace \"`r`n\", ' ') }";
  const stdout = await tryExec('powershell.exe', ['-NoProfile', '-Command', psScript], 15_000);
  if (!stdout || !stdout.trim()) {
    coverage.notes.push('events: Get-WinEvent returned nothing (needs Windows to verify)');
    return;
  }
  for (const line of stdout.split('\n')) {
    const parts = line.split('|');
    if (parts.length < 3) continue;
    const [iso, levelText, message] = parts;
    const parsed = new Date(iso);
    const level: OsLogEvent['level'] =
      /error|critical/i.test(levelText) ? 'error'
      : /warning/i.test(levelText) ? 'warn'
      : 'info';
    out.push({
      id: `ev-${process.pid}-${eventSeq++}`,
      timestampIso: Number.isNaN(parsed.getTime()) ? null : parsed.toISOString(),
      source: 'Get-WinEvent(System)',
      level,
      message: truncate(message, MAX_MESSAGE_CHARS),
    });
    if (out.length >= MAX_EVENTS) return;
  }
  coverage.measured.push('events: Windows System event log (last 24h)');
}

async function collectMac(out: OsLogEvent[], coverage: LiveMetricCoverage): Promise<void> {
  const stdout = await tryExec(
    'log',
    ['show', '--last', '30m', '--style', 'compact'],
    20_000,
  );
  if (!stdout || !stdout.trim()) {
    coverage.notes.push('events: `log show` returned nothing (needs macOS to verify)');
    return;
  }
  const lines = stdout.split('\n').slice(-MAX_EVENTS);
  for (const line of lines) {
    if (!line.trim()) continue;
    const match = line.match(/^(\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2})/);
    const parsed = match ? new Date(`${match[1]}Z`) : null;
    out.push({
      id: `ev-${process.pid}-${eventSeq++}`,
      timestampIso: parsed && !Number.isNaN(parsed.getTime()) ? parsed.toISOString() : null,
      source: 'log show',
      level: classifyLevel(line),
      message: truncate(line, MAX_MESSAGE_CHARS),
    });
    if (out.length >= MAX_EVENTS) return;
  }
  coverage.measured.push('events: unified log (log show, last 30m)');
}

export async function collectOsEvents(): Promise<{
  items: OsLogEvent[];
  coverage: LiveMetricCoverage;
}> {
  const coverage: LiveMetricCoverage = { measured: [], unavailable: [], notes: [] };
  const items: OsLogEvent[] = [];
  const platform = os.platform();

  if (process.env.CORTEX_EVENTLOG_FILE) {
    // Test seam: explicit file source.
    if (existsSync(process.env.CORTEX_EVENTLOG_FILE)) {
      const content = readFileSync(process.env.CORTEX_EVENTLOG_FILE, 'utf8');
      fromLines(content.split('\n'), process.env.CORTEX_EVENTLOG_FILE, parseSyslogTimestamp, items);
      coverage.measured.push(`events: ${process.env.CORTEX_EVENTLOG_FILE} (explicit)`);
    } else {
      coverage.notes.push(`events: CORTEX_EVENTLOG_FILE not found: ${process.env.CORTEX_EVENTLOG_FILE}`);
    }
  } else if (platform === 'linux') {
    await collectLinux(items, coverage);
  } else if (platform === 'win32') {
    await collectWindows(items, coverage);
  } else if (platform === 'darwin') {
    await collectMac(items, coverage);
  } else {
    coverage.unavailable.push(`events: unsupported platform ${platform}`);
  }

  return { items, coverage };
}
