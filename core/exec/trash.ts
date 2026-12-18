import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { createHash, randomUUID } from 'node:crypto';

/**
 * Trash-first staging (Sprint 2).
 *
 * Nothing is ever hard-deleted at tier 1: files are MOVED into
 * <dataDir>/trash/<trashId>/ with a manifest recording the original path.
 * Entries older than TTL (default 7 days) are the ONLY things that get
 * actually deleted, and only via the explicit `fs.emptyTrash` action (T2).
 *
 * rename() is atomic on the same filesystem; the cross-device fallback
 * (EXDEV) copies then deletes — documented, non-atomic, and reported.
 */

export const TRASH_TTL_DAYS = 7;

export interface TrashManifest {
  trashId: string;
  originalPath: string;
  trashedAtIso: string;
  ttlDays: number;
}

export function trashRoot(dataDir: string): string {
  return path.join(dataDir, 'trash');
}

function trashEntryDir(dataDir: string, trashId: string): string {
  return path.join(trashRoot(dataDir), trashId);
}

export function stagePathForTrash(
  dataDir: string,
  originalPath: string,
  trashId = randomUUID(),
): { trashId: string; entryDir: string; stagedFile: string } {
  const entryDir = trashEntryDir(dataDir, trashId);
  const stagedFile = path.join(entryDir, path.basename(originalPath));
  return { trashId, entryDir, stagedFile };
}

export function moveToTrash(
  dataDir: string,
  originalPath: string,
): { trashId: string; stagedFile: string; crossDevice: boolean } {
  if (!existsSync(originalPath)) {
    throw new Error(`refusing to trash nonexistent path: ${originalPath}`);
  }
  if (statSync(originalPath).isDirectory()) {
    throw new Error(`fs.trash only stages files, not directories: ${originalPath}`);
  }
  const { trashId, entryDir, stagedFile } = stagePathForTrash(dataDir, originalPath);
  mkdirSync(entryDir, { recursive: true });

  let crossDevice = false;
  try {
    renameSync(originalPath, stagedFile);
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code === 'EXDEV') {
      // Cross-device: copy bytes then remove source. Not atomic.
      crossDevice = true;
      copyFileSync(originalPath, stagedFile);
      rmSync(originalPath);
    } else {
      throw error;
    }
  }

  const manifest: TrashManifest = {
    trashId,
    originalPath: path.resolve(originalPath),
    trashedAtIso: new Date().toISOString(),
    ttlDays: TRASH_TTL_DAYS,
  };
  writeFileSync(path.join(entryDir, 'manifest.json'), JSON.stringify(manifest, null, 2));
  return { trashId, stagedFile, crossDevice };
}

export function readManifest(
  dataDir: string,
  trashId: string,
): { manifest: TrashManifest; stagedFile: string } {
  const entryDir = trashEntryDir(dataDir, trashId);
  const manifestFile = path.join(entryDir, 'manifest.json');
  if (!existsSync(manifestFile)) {
    throw new Error(`no manifest for trashId ${trashId}`);
  }
  const manifest = JSON.parse(readFileSync(manifestFile, 'utf8')) as TrashManifest;
  const stagedFile = path.join(entryDir, path.basename(manifest.originalPath));
  return { manifest, stagedFile };
}

export function restoreFromTrash(dataDir: string, trashId: string): string {
  const { manifest, stagedFile } = readManifest(dataDir, trashId);
  if (!existsSync(stagedFile)) {
    throw new Error(`staged file missing for trashId ${trashId}: ${stagedFile}`);
  }
  renameSync(stagedFile, manifest.originalPath);
  rmSync(trashEntryDir(dataDir, trashId), { recursive: true, force: true });
  return manifest.originalPath;
}

export interface TrashEntryStatus {
  trashId: string;
  originalPath: string;
  trashedAtIso: string;
  ageDays: number;
  expired: boolean;
}

export function listTrash(dataDir: string): TrashEntryStatus[] {
  const root = trashRoot(dataDir);
  if (!existsSync(root)) return [];
  const out: TrashEntryStatus[] = [];
  for (const trashId of readdirSync(root)) {
    const manifestFile = path.join(root, trashId, 'manifest.json');
    if (!existsSync(manifestFile)) continue;
    try {
      const manifest = JSON.parse(readFileSync(manifestFile, 'utf8')) as TrashManifest;
      const ageDays = (Date.now() - new Date(manifest.trashedAtIso).getTime()) / 86_400_000;
      out.push({
        trashId,
        originalPath: manifest.originalPath,
        trashedAtIso: manifest.trashedAtIso,
        ageDays,
        expired: ageDays > manifest.ttlDays,
      });
    } catch {
      // Corrupt manifest: leave the entry alone; it will be listed as-is by
      // fs.emptyTrash only if it parses — conservative skip here.
    }
  }
  return out;
}

/**
 * Hard-deletes ONLY expired entries. Returns the ids actually removed.
 * This is the single place Cortex ever rm -rf's user data, and only data
 * it staged itself, past TTL, behind an explicit T2 approval.
 */
export function purgeExpired(dataDir: string): string[] {
  const removed: string[] = [];
  for (const entry of listTrash(dataDir)) {
    if (!entry.expired) continue;
    rmSync(trashEntryDir(dataDir, entry.trashId), { recursive: true, force: true });
    removed.push(entry.trashId);
  }
  return removed;
}

/** Deterministic byte-hash of a staged file — used for verify evidence. */
export function hashFile(filePath: string): string {
  return createHash('sha256').update(readFileSync(filePath)).digest('hex');
}
