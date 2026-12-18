import { existsSync, mkdirSync, readdirSync, renameSync, statSync } from 'node:fs';
import path from 'node:path';
import { z } from 'zod';
import { isProtectedPath } from '@/core/policy/denylist';
import type { AnyRealAction, Check, DryRunPlan, RealAction } from './contract';
import { hashFile, listTrash, moveToTrash, purgeExpired, readManifest, restoreFromTrash } from './trash';

/**
 * Filesystem action family (Sprint 2).
 *
 * T0 read-only: fs.listDir, fs.readFileHead
 * T1 reversible: fs.trash, fs.restore, fs.mkdir, fs.move
 * T2 destructive: fs.emptyTrash (purges expired staging past TTL)
 *
 * All mutations go through the policy gate; verify() always checks the real
 * filesystem. Nothing here ever calls Math.random for data.
 */

const READ_HEAD_MAX_BYTES = 4096;
const LIST_DIR_MAX_ENTRIES = 50;

function gate(target: string): Check {
  if (!path.isAbsolute(target)) {
    return { ok: false, reason: `path must be absolute: ${target}` };
  }
  if (isProtectedPath(target)) {
    return { ok: false, reason: `protected path (system root, secrets, or Cortex data dir): ${target}` };
  }
  return { ok: true };
}

// ---------------------------------------------------------------------------
// fs.listDir — T0
// ---------------------------------------------------------------------------

const ListDirArgs = z.object({
  dirPath: z.string().min(1),
});

type ListDirArgs = z.infer<typeof ListDirArgs>;

export const fsListDir: RealAction<ListDirArgs> = {
  type: 'fs.listDir',
  riskTier: 0,
  argsSchema: ListDirArgs,
  async precondition(args) {
    const g = gate(args.dirPath);
    if (!g.ok) return g;
    if (!existsSync(args.dirPath)) return { ok: false, reason: `directory does not exist: ${args.dirPath}` };
    if (!statSync(args.dirPath).isDirectory()) return { ok: false, reason: `not a directory: ${args.dirPath}` };
    return { ok: true };
  },
  async dryRun(args, _ctx): Promise<DryRunPlan> {
    void _ctx;
    return {
      steps: [{
        description: `Read up to ${LIST_DIR_MAX_ENTRIES} entries from the directory (read-only).`,
        target: args.dirPath,
        reversible: true,
      }],
      violations: [],
    };
  },
  async execute(args) {
    const entries = readdirSync(args.dirPath).slice(0, LIST_DIR_MAX_ENTRIES);
    return {
      ok: true,
      summary: `Read ${entries.length} entries from ${args.dirPath}.`,
      evidence: entries.map((e) => path.join(args.dirPath, e)),
    };
  },
  async verify(args, result) {
    if (!result.ok) return { ok: false, reason: result.error ?? 'execute failed' };
    const stillThere = existsSync(args.dirPath);
    return { ok: stillThere, reason: stillThere ? undefined : 'directory vanished during read' };
  },
};

// ---------------------------------------------------------------------------
// fs.readFileHead — T0
// ---------------------------------------------------------------------------

const ReadHeadArgs = z.object({
  filePath: z.string().min(1),
  maxBytes: z.number().int().positive().max(READ_HEAD_MAX_BYTES).default(1024),
});

type ReadHeadArgs = z.infer<typeof ReadHeadArgs>;

export const fsReadFileHead: RealAction<ReadHeadArgs> = {
  type: 'fs.readFileHead',
  riskTier: 0,
  argsSchema: ReadHeadArgs,
  async precondition(args) {
    const g = gate(args.filePath);
    if (!g.ok) return g;
    if (!existsSync(args.filePath)) return { ok: false, reason: `file does not exist: ${args.filePath}` };
    if (statSync(args.filePath).isDirectory()) return { ok: false, reason: `path is a directory: ${args.filePath}` };
    if (statSync(args.filePath).size > 50 * 1024 * 1024) return { ok: false, reason: 'file larger than 50 MB — head read refused' };
    return { ok: true };
  },
  async dryRun(args, _ctx): Promise<DryRunPlan> {
    void _ctx;
    const size = existsSync(args.filePath) ? statSync(args.filePath).size : 0;
    return {
      steps: [{
        description: `Read the first ${args.maxBytes} bytes (file is ${size} bytes, read-only).`,
        target: args.filePath,
        reversible: true,
      }],
      violations: [],
    };
  },
  async execute(args) {
    const { open } = await import('node:fs/promises');
    const handle = await open(args.filePath, 'r');
    try {
      const buffer = Buffer.alloc(Math.min(args.maxBytes, READ_HEAD_MAX_BYTES));
      const { bytesRead } = await handle.read(buffer, 0, buffer.length, 0);
      const text = buffer.subarray(0, bytesRead).toString('utf8');
      return {
        ok: true,
        summary: `Read ${bytesRead} bytes from ${args.filePath}.`,
        evidence: [`first-bytes: ${text.slice(0, 500)}`],
      };
    } finally {
      await handle.close();
    }
  },
  async verify(args, result) {
    if (!result.ok) return { ok: false, reason: result.error ?? 'execute failed' };
    return { ok: existsSync(args.filePath) };
  },
};

// ---------------------------------------------------------------------------
// fs.trash — T1 (reversible via staging)
// ---------------------------------------------------------------------------

const TrashArgs = z.object({
  filePath: z.string().min(1),
});

type TrashArgs = z.infer<typeof TrashArgs>;

export const fsTrash: RealAction<TrashArgs> = {
  type: 'fs.trash',
  riskTier: 1,
  argsSchema: TrashArgs,
  async precondition(args) {
    const g = gate(args.filePath);
    if (!g.ok) return g;
    if (!existsSync(args.filePath)) return { ok: false, reason: `file does not exist: ${args.filePath}` };
    if (statSync(args.filePath).isDirectory()) return { ok: false, reason: `fs.trash stages files only, not directories: ${args.filePath}` };
    return { ok: true };
  },
  async dryRun(args, _ctx): Promise<DryRunPlan> {
    void _ctx;
    const violations: string[] = [];
    const g = gate(args.filePath);
    if (!g.ok) violations.push(g.reason!);
    return {
      steps: [{
        description: 'MOVE the file into Cortex trash staging (<dataDir>/trash/<id>/) with a manifest recording the original path. The file is NOT deleted — restorable for 7 days.',
        target: args.filePath,
        reversible: true,
      }],
      violations,
    };
  },
  async execute(args, ctx) {
    try {
      const { trashId, stagedFile, crossDevice } = moveToTrash(ctx.dataDir, args.filePath);
      return {
        ok: true,
        summary: `Moved ${args.filePath} to trash staging (id ${trashId}${crossDevice ? ', cross-device copy' : ''}).`,
        evidence: [
          `original-gone: ${!existsSync(args.filePath)}`,
          `staged: ${stagedFile}`,
          `sha256: ${hashFile(stagedFile)}`,
        ],
        undoToken: trashId,
      };
    } catch (error) {
      return { ok: false, summary: 'trash failed', evidence: [], error: String(error) };
    }
  },
  async verify(args, result, ctx) {
    void ctx;
    if (!result.ok) return { ok: false, reason: result.error ?? 'execute failed' };
    const stagedPath = result.evidence.find((e) => e.startsWith('staged: '))?.slice(8);
    const originalGone = !existsSync(args.filePath);
    if (!originalGone) return { ok: false, reason: `original file still exists at ${args.filePath}` };
    if (!stagedPath || !result.undoToken) return { ok: false, reason: 'staging evidence missing' };
    return { ok: existsSync(stagedPath), reason: existsSync(stagedPath) ? undefined : 'staged file missing' };
  },
  async undo(args, result, ctx) {
    if (!result.undoToken) {
      return { ok: false, summary: 'no undo token', evidence: [], error: 'missing trashId' };
    }
    try {
      const restored = restoreFromTrash(ctx.dataDir, result.undoToken);
      return {
        ok: existsSync(restored),
        summary: `Restored ${restored}.`,
        evidence: [`restored: ${restored}`, `sha256: ${hashFile(restored)}`],
      };
    } catch (error) {
      return { ok: false, summary: 'restore failed', evidence: [], error: String(error) };
    }
  },
};

// ---------------------------------------------------------------------------
// fs.restore — T1
// ---------------------------------------------------------------------------

const RestoreArgs = z.object({
  trashId: z.string().min(1),
});

type RestoreArgs = z.infer<typeof RestoreArgs>;

export const fsRestore: RealAction<RestoreArgs> = {
  type: 'fs.restore',
  riskTier: 1,
  argsSchema: RestoreArgs,
  async precondition(args, _live, ctx) {
    try {
      readManifest(ctx.dataDir, args.trashId);
      return { ok: true };
    } catch (error) {
      return { ok: false, reason: String(error) };
    }
  },
  async dryRun(args, ctx): Promise<DryRunPlan> {
    let originalPath = 'unknown';
    try {
      originalPath = readManifest(ctx.dataDir, args.trashId).manifest.originalPath;
    } catch {
      // Precondition will have reported the details; plan stays honest.
    }
    return {
      steps: [{
        description: `MOVE the staged file back to ${originalPath} and remove the staging entry.`,
        target: args.trashId,
        reversible: true,
      }],
      violations: [],
    };
  },
  async execute(args, ctx) {
    try {
      const restored = restoreFromTrash(ctx.dataDir, args.trashId);
      return {
        ok: true,
        summary: `Restored ${restored} from trash staging.`,
        evidence: [`restored: ${restored}`, `sha256: ${hashFile(restored)}`],
      };
    } catch (error) {
      return { ok: false, summary: 'restore failed', evidence: [], error: String(error) };
    }
  },
  async verify(_args, result, _ctx) {
    void _ctx; void _args;
    if (!result.ok) return { ok: false, reason: result.error ?? 'execute failed' };
    const restored = result.evidence.find((e) => e.startsWith('restored: '))?.slice(10);
    if (!restored) return { ok: false, reason: 'restore evidence missing' };
    return { ok: existsSync(restored) };
  },
};

// ---------------------------------------------------------------------------
// fs.mkdir — T1
// ---------------------------------------------------------------------------

const MkdirArgs = z.object({
  dirPath: z.string().min(1),
});

type MkdirArgs = z.infer<typeof MkdirArgs>;

export const fsMkdir: RealAction<MkdirArgs> = {
  type: 'fs.mkdir',
  riskTier: 1,
  argsSchema: MkdirArgs,
  async precondition(args) {
    const g = gate(args.dirPath);
    if (!g.ok) return g;
    if (existsSync(args.dirPath)) return { ok: false, reason: `path already exists: ${args.dirPath}` };
    const parent = path.dirname(args.dirPath);
    if (!existsSync(parent)) return { ok: false, reason: `parent directory does not exist: ${parent} (fs.mkdir is non-recursive by policy)` };
    return { ok: true };
  },
  async dryRun(args, _ctx): Promise<DryRunPlan> {
    void _ctx;
    const violations: string[] = [];
    const g = gate(args.dirPath);
    if (!g.ok) violations.push(g.reason!);
    return {
      steps: [{
        description: 'CREATE the directory (non-recursive, mode 0o755).',
        target: args.dirPath,
        reversible: true,
      }],
      violations,
    };
  },
  async execute(args) {
    try {
      mkdirSync(args.dirPath, { recursive: false });
      return {
        ok: true,
        summary: `Created directory ${args.dirPath}.`,
        evidence: [`created: ${args.dirPath}`],
      };
    } catch (error) {
      return { ok: false, summary: 'mkdir failed', evidence: [], error: String(error) };
    }
  },
  async verify(args, result, _ctx) {
    void _ctx;
    if (!result.ok) return { ok: false, reason: result.error ?? 'execute failed' };
    const exists = existsSync(args.dirPath);
    const isDir = exists && statSync(args.dirPath).isDirectory();
    return { ok: exists && isDir, reason: exists ? undefined : 'directory not found after create' };
  },
  async undo(args) {
    try {
      const { rmdirSync } = await import('node:fs');
      rmdirSync(args.dirPath); // only succeeds when empty — deliberately safe
      return { ok: true, summary: `Removed (empty) directory ${args.dirPath}.`, evidence: [`removed: ${args.dirPath}`] };
    } catch (error) {
      return { ok: false, summary: 'undo failed', evidence: [], error: String(error) };
    }
  },
};

// ---------------------------------------------------------------------------
// fs.move — T1
// ---------------------------------------------------------------------------

const MoveArgs = z.object({
  fromPath: z.string().min(1),
  toPath: z.string().min(1),
});

type MoveArgs = z.infer<typeof MoveArgs>;

export const fsMove: RealAction<MoveArgs> = {
  type: 'fs.move',
  riskTier: 1,
  argsSchema: MoveArgs,
  async precondition(args) {
    for (const target of [args.fromPath, args.toPath]) {
      const g = gate(target);
      if (!g.ok) return g;
    }
    if (!existsSync(args.fromPath)) return { ok: false, reason: `source does not exist: ${args.fromPath}` };
    if (existsSync(args.toPath)) return { ok: false, reason: `destination already exists: ${args.toPath}` };
    const destParent = path.dirname(args.toPath);
    if (!existsSync(destParent)) return { ok: false, reason: `destination parent does not exist: ${destParent}` };
    return { ok: true };
  },
  async dryRun(args, _ctx): Promise<DryRunPlan> {
    void _ctx;
    const violations: string[] = [];
    for (const target of [args.fromPath, args.toPath]) {
      const g = gate(target);
      if (!g.ok) violations.push(g.reason!);
    }
    return {
      steps: [{
        description: 'RENAME the file from source to destination (same-filesystem atomic rename; refused across devices in Sprint 2).',
        target: `${args.fromPath} → ${args.toPath}`,
        reversible: true,
      }],
      violations,
    };
  },
  async execute(args) {
    try {
      renameSync(args.fromPath, args.toPath);
      return {
        ok: true,
        summary: `Moved ${args.fromPath} → ${args.toPath}.`,
        evidence: [`dest: ${args.toPath}`, `source-gone: ${!existsSync(args.fromPath)}`],
      };
    } catch (error) {
      return { ok: false, summary: 'move failed', evidence: [], error: String(error) };
    }
  },
  async verify(args, result, _ctx) {
    void _ctx;
    if (!result.ok) return { ok: false, reason: result.error ?? 'execute failed' };
    const destExists = existsSync(args.toPath);
    const sourceGone = !existsSync(args.fromPath);
    return {
      ok: destExists && sourceGone,
      reason: destExists && sourceGone ? undefined : 'move postcondition failed on real fs',
    };
  },
  async undo(args) {
    try {
      renameSync(args.toPath, args.fromPath);
      return { ok: true, summary: `Moved back ${args.toPath} → ${args.fromPath}.`, evidence: [`restored: ${args.fromPath}`] };
    } catch (error) {
      return { ok: false, summary: 'undo failed', evidence: [], error: String(error) };
    }
  },
};

// ---------------------------------------------------------------------------
// fs.emptyTrash — T2 (the ONLY hard delete in the system)
// ---------------------------------------------------------------------------

const EmptyTrashArgs = z.object({}).strict();

type EmptyTrashArgs = z.infer<typeof EmptyTrashArgs>;

export const fsEmptyTrash: RealAction<EmptyTrashArgs> = {
  type: 'fs.emptyTrash',
  riskTier: 2,
  argsSchema: EmptyTrashArgs,
  async precondition() {
    return { ok: true };
  },
  async dryRun(_args, ctx) {
    const entries = listTrash(ctx.dataDir);
    const expired = entries.filter((e) => e.expired);
    return {
      steps: expired.length === 0
        ? [{
            description: 'No staging entries are past TTL — nothing will be deleted.',
            target: '<dataDir>/trash',
            reversible: true,
          }]
        : expired.map((e) => ({
            description: `HARD-DELETE expired staging entry (trashed ${e.ageDays.toFixed(1)} days ago, past TTL) — original path was ${e.originalPath}.`,
            target: e.trashId,
            reversible: false,
          })),
      violations: [],
    };
  },
  async execute(_args, ctx) {
    const removed = purgeExpired(ctx.dataDir);
    return {
      ok: true,
      summary: `Hard-deleted ${removed.length} expired trash entr${removed.length === 1 ? 'y' : 'ies'} (past 7-day TTL).`,
      evidence: removed.map((id) => `purged: ${id}`),
    };
  },
  async verify(_args, result, ctx) {
    if (!result.ok) return { ok: false, reason: result.error ?? 'execute failed' };
    const stillExpired = listTrash(ctx.dataDir).filter((e) => e.expired).length;
    return {
      ok: stillExpired === 0,
      reason: stillExpired === 0 ? undefined : `${stillExpired} expired entries remain`,
    };
  },
};

export const fsActions: AnyRealAction[] = [
  fsListDir,
  fsReadFileHead,
  fsTrash,
  fsRestore,
  fsMkdir,
  fsMove,
  fsEmptyTrash,
];
