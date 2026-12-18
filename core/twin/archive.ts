import { appendFileSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync } from 'node:fs';
import path from 'node:path';
import { resolveDataDir } from '../paths';
import type { LiveTelemetryPatch, TwinArchiveDayStat, TwinArchiveStatsPayload } from '@/lib/live-telemetry-types';

/**
 * Disk-backed twin archive (Sprint 1).
 *
 * Every archived patch is a REAL telemetry patch appended as one JSON line to
 * `twin/patches-YYYY-MM-DD.jsonl` under the Cortex data dir. Daily rotation,
 * retention pruning, and a read-back API for time travel. Writes are
 * synchronous-append (line granularity) — a crash can lose the current line,
 * never corrupt earlier ones. JSONL lines are self-describing and validated
 * on read.
 *
 * Data dir resolution: CORTEX_DATA_DIR override, else ~/.cortexos (see core/paths.ts).
 */

const ARCHIVE_THROTTLE_MS = 10_000;
const DEFAULT_RETENTION_DAYS = 7;
const MAX_DAYS_LISTED = 30;

function dayFileFor(iso: string): string {
  const day = iso.slice(0, 10);
  return `patches-${day}.jsonl`;
}

function isPatchLineValid(parsed: unknown): parsed is LiveTelemetryPatch {
  if (!parsed || typeof parsed !== 'object') return false;
  const candidate = parsed as Partial<LiveTelemetryPatch>;
  return (
    typeof candidate.tick === 'number' &&
    typeof candidate.collectedAtIso === 'string' &&
    !!candidate.metrics &&
    Array.isArray(candidate.processes)
  );
}

export class TwinDiskArchive {
  private readonly dataDir: string;
  private readonly twinDir: string;
  private readonly retentionDays: number;
  private lastArchiveAtMs = 0;
  private archivedCount = 0;
  private lastArchiveIso: string | null = null;
  private lastError: string | null = null;

  constructor(options?: { dataDir?: string; retentionDays?: number }) {
    this.dataDir = resolveDataDir(options?.dataDir);
    this.twinDir = path.join(this.dataDir, 'twin');
    const envDays = Number.parseInt(process.env.CORTEX_TWIN_RETENTION_DAYS ?? '', 10);
    this.retentionDays =
      options?.retentionDays ??
      (Number.isFinite(envDays) && envDays > 0 ? envDays : DEFAULT_RETENTION_DAYS);
  }

  /** Idempotent init: create dirs + prune expired days. Safe to call repeatedly. */
  init(): void {
    try {
      mkdirSync(this.twinDir, { recursive: true });
      this.pruneExpiredDays();
      this.lastError = null;
    } catch (error) {
      this.lastError = error instanceof Error ? error.message : String(error);
    }
  }

  private pruneExpiredDays(): number {
    if (!existsSync(this.twinDir)) return 0;
    const cutoff = Date.now() - this.retentionDays * 86_400_000;
    let removed = 0;
    for (const file of readdirSync(this.twinDir)) {
      if (!/^patches-\d{4}-\d{2}-\d{2}\.jsonl$/.test(file)) continue;
      const filePath = path.join(this.twinDir, file);
      try {
        if (statSync(filePath).mtimeMs < cutoff) {
          rmSync(filePath);
          removed += 1;
        }
      } catch {
        // Unreadable file: leave it alone.
      }
    }
    return removed;
  }

  /**
   * Throttled archive of a real patch. Returns true when a line was written.
   * The caller decides what a "tick" is; we only persist real patches.
   */
  maybeArchive(patch: LiveTelemetryPatch, nowMs = Date.now()): boolean {
    if (nowMs - this.lastArchiveAtMs < ARCHIVE_THROTTLE_MS) return false;
    this.lastArchiveAtMs = nowMs;
    return this.forceArchive(patch);
  }

  forceArchive(patch: LiveTelemetryPatch): boolean {
    try {
      if (!existsSync(this.twinDir)) mkdirSync(this.twinDir, { recursive: true });
      const filePath = path.join(this.twinDir, dayFileFor(patch.collectedAtIso));
      appendFileSync(filePath, `${JSON.stringify(patch)}\n`, 'utf8');
      this.archivedCount += 1;
      this.lastArchiveIso = patch.collectedAtIso;
      this.lastError = null;
      return true;
    } catch (error) {
      this.lastError = error instanceof Error ? error.message : String(error);
      return false;
    }
  }

  /** Reads back validated real patches within [sinceMs, untilMs]. */
  readRange(sinceMs: number, untilMs: number, maxPatches = 500): LiveTelemetryPatch[] {
    const out: LiveTelemetryPatch[] = [];
    if (!existsSync(this.twinDir)) return out;
    for (const file of readdirSync(this.twinDir).sort().slice(-MAX_DAYS_LISTED)) {
      if (!/^patches-\d{4}-\d{2}-\d{2}\.jsonl$/.test(file)) continue;
      const dayMs = new Date(`${file.match(/\d{4}-\d{2}-\d{2}/)![0]}T00:00:00Z`).getTime();
      if (Number.isNaN(dayMs)) continue;
      if (dayMs + 86_400_000 < sinceMs || dayMs > untilMs) continue;
      let content: string;
      try {
        content = readFileSync(path.join(this.twinDir, file), 'utf8');
      } catch {
        continue;
      }
      for (const line of content.split('\n')) {
        if (!line.trim()) continue;
        try {
          const parsed: unknown = JSON.parse(line);
          if (!isPatchLineValid(parsed)) continue;
          const t = new Date(parsed.collectedAtIso).getTime();
          if (t >= sinceMs && t <= untilMs) out.push(parsed);
          if (out.length >= maxPatches) return out;
        } catch {
          // Skip corrupt line — the archive is append-only, damage is bounded.
        }
      }
    }
    return out;
  }

  stats(): TwinArchiveStatsPayload {
    const days: TwinArchiveDayStat[] = [];
    if (existsSync(this.twinDir)) {
      for (const file of readdirSync(this.twinDir).sort().slice(-MAX_DAYS_LISTED)) {
        if (!/^patches-\d{4}-\d{2}-\d{2}\.jsonl$/.test(file)) continue;
        const filePath = path.join(this.twinDir, file);
        try {
          const content = readFileSync(filePath, 'utf8');
          days.push({
            file,
            lines: content.split('\n').filter((l) => l.trim()).length,
            bytes: statSync(filePath).size,
          });
        } catch {
          // Unreadable day file — skip.
        }
      }
    }
    return {
      dataDir: this.dataDir,
      retentionDays: this.retentionDays,
      archivedPatches: this.archivedCount,
      days,
      lastArchiveIso: this.lastArchiveIso,
      lastError: this.lastError,
    };
  }
}
