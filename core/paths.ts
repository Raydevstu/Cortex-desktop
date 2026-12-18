import os from 'node:os';
import path from 'node:path';

/**
 * Canonical Cortex data-dir resolution (Sprint 2).
 *
 * CORTEX_DATA_DIR wins (tests, multi-instance), else ~/.cortexos. Everything
 * durable the core writes (twin archive, trash staging, audit log, task
 * store) lives under this single root.
 */
export function resolveDataDir(override?: string): string {
  return override ?? process.env.CORTEX_DATA_DIR ?? path.join(os.homedir(), '.cortexos');
}
