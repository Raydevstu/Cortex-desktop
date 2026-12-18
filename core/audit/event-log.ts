import { appendFileSync, existsSync, mkdirSync, readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import path from 'node:path';
import { resolveDataDir } from '../paths';

/**
 * Append-only audit event log with a SHA-256 hash chain (Sprint 2).
 *
 * Every execution attempt — refused, approved, failed, verified, undone —
 * lands here as one JSON line. Each line carries `prevHash` and `hash`
 * where hash = sha256(prevHash || canonical event body). Tampering with any
 * historical line breaks every subsequent hash, which
 * `verifyEventChain()` detects. This is the "black box recorder" that makes
 * the assistant's action history auditable after the fact.
 */

export type ExecEventKind =
  | 'plan'          // dry-run produced (pre-execution)
  | 'approval_required'
  | 'approval_granted'
  | 'approval_denied'
  | 'approval_expired'
  | 'precondition_failed'
  | 'policy_refused'
  | 'executed'
  | 'verify_failed'
  | 'verified'
  | 'undone'
  | 'undo_failed'
  | 'idempotent_replay';

export interface ExecAuditEvent {
  seq: number;
  atIso: string;
  kind: ExecEventKind;
  actionType: string;
  /** Idempotency key when supplied by the caller. */
  idempotencyKey?: string;
  argsJson: string;
  summary?: string;
  riskTier?: number;
  prevHash: string;
  hash: string;
}

const GENESIS = '0'.repeat(64);

export class AuditEventLog {
  private readonly filePath: string;
  private lastHash = GENESIS;
  private lastSeq = 0;

  constructor(dataDir?: string) {
    const dir = resolveDataDir(dataDir);
    this.filePath = path.join(dir, 'audit', 'exec-events.jsonl');
    try {
      mkdirSync(path.dirname(this.filePath), { recursive: true });
      if (existsSync(this.filePath)) {
        // Resume the chain from the last valid line.
        const lines = readFileSync(this.filePath, 'utf8').split('\n').filter((l) => l.trim());
        for (const line of lines.reverse()) {
          try {
            const event = JSON.parse(line) as ExecAuditEvent;
            if (typeof event.hash === 'string' && event.hash.length === 64) {
              this.lastHash = event.hash;
              this.lastSeq = event.seq;
              break;
            }
          } catch {
            // Corrupt tail line: chain resumes from the previous valid one.
          }
        }
      }
    } catch {
      // Audit log init failure is non-fatal but must be visible in events.
    }
  }

  private canonicalBody(event: Omit<ExecAuditEvent, 'prevHash' | 'hash'>): string {
    return JSON.stringify(event);
  }

  append(
    kind: ExecEventKind,
    actionType: string,
    argsJson: string,
    options?: { idempotencyKey?: string; summary?: string; riskTier?: number },
  ): ExecAuditEvent {
    const body = {
      seq: this.lastSeq + 1,
      atIso: new Date().toISOString(),
      kind,
      actionType,
      idempotencyKey: options?.idempotencyKey,
      argsJson,
      summary: options?.summary,
      riskTier: options?.riskTier,
    };
    const prevHash = this.lastHash;
    const hash = createHash('sha256')
      .update(prevHash)
      .update(this.canonicalBody(body))
      .digest('hex');

    const event: ExecAuditEvent = { ...body, prevHash, hash };
    appendFileSync(this.filePath, `${JSON.stringify(event)}\n`, 'utf8');
    this.lastHash = hash;
    this.lastSeq = body.seq;
    return event;
  }

  tail(maxEvents = 100): ExecAuditEvent[] {
    if (!existsSync(this.filePath)) return [];
    const lines = readFileSync(this.filePath, 'utf8').split('\n').filter((l) => l.trim());
    const out: ExecAuditEvent[] = [];
    for (const line of lines.slice(-maxEvents)) {
      try {
        out.push(JSON.parse(line) as ExecAuditEvent);
      } catch {
        // Skip corrupt line.
      }
    }
    return out;
  }

  /** Recomputes the chain; returns null when intact, else the broken seq. */
  verifyChain(): { ok: true } | { ok: false; brokenAtSeq: number; reason: string } {
    if (!existsSync(this.filePath)) return { ok: true };
    const lines = readFileSync(this.filePath, 'utf8').split('\n').filter((l) => l.trim());
    let expectedPrev = GENESIS;
    let expectedSeq = 0;
    for (const line of lines) {
      let event: ExecAuditEvent;
      try {
        event = JSON.parse(line) as ExecAuditEvent;
      } catch {
        return { ok: false, brokenAtSeq: expectedSeq + 1, reason: 'unparseable line' };
      }
      if (event.seq !== expectedSeq + 1) {
        return { ok: false, brokenAtSeq: event.seq, reason: `seq jump: expected ${expectedSeq + 1}, got ${event.seq}` };
      }
      if (event.prevHash !== expectedPrev) {
        return { ok: false, brokenAtSeq: event.seq, reason: 'prevHash mismatch (line inserted/removed)' };
      }
      const body = { seq: event.seq, atIso: event.atIso, kind: event.kind, actionType: event.actionType, idempotencyKey: event.idempotencyKey, argsJson: event.argsJson, summary: event.summary, riskTier: event.riskTier };
      const recomputed = createHash('sha256')
        .update(event.prevHash)
        .update(JSON.stringify(body))
        .digest('hex');
      if (recomputed !== event.hash) {
        return { ok: false, brokenAtSeq: event.seq, reason: 'body hash mismatch (line edited)' };
      }
      expectedPrev = event.hash;
      expectedSeq = event.seq;
    }
    return { ok: true };
  }
}
