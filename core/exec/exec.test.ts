import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { AuditEventLog } from '../audit/event-log';
import { resetKillSwitch, tripKillSwitch } from '../policy/denylist';
import { collectLiveTelemetry } from '../telemetry/collector';
import { resolveDataDir } from '../paths';
import { executeAction, resetExecutorForTests } from './executor';
import { processKill } from './actions-process';
import { getAction } from './registry';
import type { LiveTelemetryPatch } from '@/lib/live-telemetry-types';

/**
 * Sprint 2 execution bridge — the anti-theater suite.
 *
 * Every assertion checks the REAL filesystem or process table. A test that
 * passed while only mutating store state would fail here: the executor never
 * touches the store.
 */

const dataDir = path.join(os.tmpdir(), `cortex-exec-test-${process.pid}`);
const workDir = path.join(os.tmpdir(), `cortex-exec-work-${process.pid}`);

test.before(() => {
  rmSync(dataDir, { recursive: true, force: true });
  rmSync(workDir, { recursive: true, force: true });
  mkdirSync(workDir, { recursive: true });
  process.env.CORTEX_DATA_DIR = dataDir;
  resetExecutorForTests();
});

test.after(() => {
  delete process.env.CORTEX_DATA_DIR;
  rmSync(dataDir, { recursive: true, force: true });
  rmSync(workDir, { recursive: true, force: true });
});

test('registry exposes real actions with risk tiers and undo availability', () => {
  const fsTrash = getAction('fs.trash');
  assert.ok(fsTrash, 'fs.trash must be registered');
  assert.equal(fsTrash!.riskTier, 1);
  assert.equal(typeof fsTrash!.undo, 'function');

  const processKillAction = getAction('process.kill');
  assert.ok(processKillAction, 'process.kill must be registered');
  assert.equal(processKillAction!.riskTier, 2);
  assert.equal(typeof processKillAction!.undo, 'undefined'); // irreversible by design

  assert.equal(getAction('fs.hardDelete'), null, 'no unregistered hard delete may exist');
});

test('unknown action type is refused before anything runs', async () => {
  const response = await executeAction({ type: 'fs.hardDelete', args: { path: '/tmp/x' } });
  assert.equal(response.status, 'refused');
  assert.ok(response.reason?.includes('unknown action type'));
});

test('invalid arguments are refused by the action schema', async () => {
  const response = await executeAction({ type: 'fs.trash', args: { wrong: true } });
  assert.equal(response.status, 'refused');
  assert.ok(response.reason?.includes('invalid arguments'));
});

test('fs.mkdir creates a REAL directory and undo removes it', async () => {
  const dirPath = path.join(workDir, 'made-by-cortex');
  assert.equal(existsSync(dirPath), false, 'precondition on real fs');

  const response = await executeAction({ type: 'fs.mkdir', args: { dirPath } });
  assert.equal(response.status, 'verified');
  assert.equal(existsSync(dirPath), true, 'directory must really exist on disk');
  assert.ok(response.result?.evidence.some((e) => e.includes('created:')));

  const mkdirAction = getAction('fs.mkdir')!;
  const undo = await mkdirAction.undo!({ dirPath }, response.result!, { live: null, dataDir: resolveDataDir() });
  assert.equal(undo.ok, true);
  assert.equal(existsSync(dirPath), false, 'directory must really be gone after undo');
});

test('fs.trash moves a REAL file to staging, verifies, and undo restores the bytes', async () => {
  const original = path.join(workDir, 'precious.txt');
  const content = `sentinel-${Date.now()}\n`.repeat(10);
  writeFileSync(original, content, 'utf8');
  assert.equal(existsSync(original), true);

  const response = await executeAction({ type: 'fs.trash', args: { filePath: original } });
  assert.equal(response.status, 'verified');

  // OS-level assertions, not store assertions.
  assert.equal(existsSync(original), false, 'original path must be empty on the real fs');
  const trashRoot = path.join(dataDir, 'trash');
  const entries = readdirSync(trashRoot);
  assert.equal(entries.length, 1, 'exactly one staging entry');
  const stagedDir = path.join(trashRoot, entries[0]);
  assert.ok(existsSync(path.join(stagedDir, 'manifest.json')), 'manifest must exist');
  const manifest = JSON.parse(readFileSync(path.join(stagedDir, 'manifest.json'), 'utf8'));
  assert.equal(manifest.originalPath, original);
  const stagedFile = path.join(stagedDir, 'precious.txt');
  assert.equal(readFileSync(stagedFile, 'utf8'), content, 'staged bytes must match exactly');

  // Undo through the action contract.
  const trashAction = getAction('fs.trash')!;
  const undo = await trashAction.undo!({ filePath: original }, response.result!, {
    live: null,
    dataDir: resolveDataDir(),
  });
  assert.equal(undo.ok, true);
  assert.equal(existsSync(original), true, 'file restored to original path');
  assert.equal(readFileSync(original, 'utf8'), content, 'restored bytes must match');
  assert.equal(existsSync(stagedDir), false, 'staging entry removed after restore');
});

test('fs.trash REFUSES protected paths (system roots and secrets)', async () => {
  const etcTarget = '/etc/hostname';
  assert.equal(existsSync(etcTarget), true, 'fixture: /etc/hostname exists on this host');
  const response = await executeAction({ type: 'fs.trash', args: { filePath: etcTarget } });
  assert.equal(response.status, 'refused');
  assert.ok(response.reason?.includes('protected path'));
  assert.equal(existsSync(etcTarget), true, '/etc/hostname must be untouched');

  const sshConfig = path.join(os.homedir(), '.ssh', 'config');
  if (existsSync(sshConfig)) {
    const sshResponse = await executeAction({ type: 'fs.trash', args: { filePath: sshConfig } });
    assert.equal(sshResponse.status, 'refused');
    assert.equal(existsSync(sshConfig), true);
  }
});

test('fs.trash REFUSES directories and nonexistent paths', async () => {
  const dirResponse = await executeAction({ type: 'fs.trash', args: { filePath: workDir } });
  assert.equal(dirResponse.status, 'precondition_failed');
  assert.ok(dirResponse.reason?.includes('files only'));

  const ghostResponse = await executeAction({
    type: 'fs.trash',
    args: { filePath: path.join(workDir, 'does-not-exist.txt') },
  });
  assert.equal(ghostResponse.status, 'precondition_failed');
});

test('T2 process.kill on an INVISIBLE pid: approval first, then precondition refuses', async () => {
  resetExecutorForTests();
  const first = await executeAction({ type: 'process.kill', args: { pid: 999999 } });
  assert.equal(first.status, 'approval_required', 'T2 offers approval before checking preconditions');
  assert.ok(first.approvalId);

  // Approving it still fails: pid 999999 is not in the real process table.
  const approved = await executeAction({
    type: 'process.kill',
    args: { pid: 999999 },
    approvalToken: first.approvalId,
  });
  assert.equal(approved.status, 'precondition_failed');
  assert.ok(
    approved.reason?.includes('not visible') || approved.reason?.includes('not alive'),
    `expected honesty about the invisible/dead pid, got: ${approved.reason}`,
  );
});

test('T2 approval flow: fs.emptyTrash requires an approval token, then runs', async () => {
  resetExecutorForTests();
  const first = await executeAction({ type: 'fs.emptyTrash', args: {} });
  assert.equal(first.status, 'approval_required');
  assert.ok(first.approvalId, 'an approvalId must be offered');
  assert.ok(first.plan, 'the dry-run plan must accompany the approval offer');

  // Consuming the token executes for real.
  const second = await executeAction({
    type: 'fs.emptyTrash',
    args: {},
    approvalToken: first.approvalId,
  });
  assert.equal(second.status, 'verified');
  assert.ok(second.result?.summary.includes('0 expired'), 'empty trash on an empty staging area deletes nothing');
});

test('a single-use approval token cannot be replayed', async () => {
  resetExecutorForTests();
  const first = await executeAction({ type: 'fs.emptyTrash', args: {} });
  assert.equal(first.status, 'approval_required');
  const used = await executeAction({ type: 'fs.emptyTrash', args: {}, approvalToken: first.approvalId });
  assert.equal(used.status, 'verified');
  const replay = await executeAction({ type: 'fs.emptyTrash', args: {}, approvalToken: first.approvalId });
  assert.equal(replay.status, 'approval_required', 'token must be consumed — a new approval is demanded');
});

test('process.kill REALLY terminates a spawned process (direct contract test with synthetic live patch)', async () => {
  const child = spawn('sleep', ['30'], { stdio: 'ignore' });
  const pid = child.pid!;
  await new Promise((resolve) => child.once('spawn', resolve));
  assert.equal(existsSync(`/proc/${pid}`), true, 'process must exist before the kill');

  // Attach the exit listener BEFORE killing: a missed 'exit' event hangs.
  const exitPromise = new Promise<number | null>((resolve) => {
    if (child.exitCode !== null) resolve(child.exitCode);
    else child.once('exit', (code) => resolve(code));
  });

  // Synthetic live patch: the ONLY fabrication allowed is the visibility
  // window; the pid and liveness are real. We assert the real OS after.
  const live = await collectLiveTelemetry({ tick: 1, intervalMs: 2000 });
  const syntheticLive: LiveTelemetryPatch = {
    ...live,
    processes: [
      ...live.processes,
      {
        id: `p-${pid}`,
        name: 'sleep',
        executable: 'sleep 30',
        ramGb: 0,
        cpuPct: 0,
        diskIoMbps: 0,
        networkMbps: 0,
        startupEffectSec: 0,
        energyImpact: 'Low',
        childrenCount: 0,
        children: [],
        aiCause: '',
        impact: 'Low',
        recommendation: '',
        estimatedSavingsGb: 0,
        estimatedCpuReliefPct: 0,
        isLeakSuspected: false,
        memoryTrendGb: [],
        optimized: false,
      },
    ],
  };

  const ctx = { live: syntheticLive, dataDir: resolveDataDir() };
  const precondition = await processKill.precondition({ pid }, syntheticLive, ctx);
  assert.equal(precondition.ok, true, `precondition should pass: ${precondition.reason}`);

  const result = await processKill.execute({ pid }, ctx);
  assert.equal(result.ok, true, result.error);
  const verify = await processKill.verify({ pid }, result, ctx);
  assert.equal(verify.ok, true, verify.reason);

  // The REAL OS-level assertion: /proc/<pid> must be gone.
  await new Promise((resolve) => setTimeout(resolve, 200));
  assert.equal(existsSync(`/proc/${pid}`), false, 'pid must be gone from the real process table');
  const exitCode = await exitPromise;
  assert.ok(exitCode !== 0, `sleep should have been killed, exited with ${exitCode}`);
});

test('process.kill REFUSES pid 1 (OS-critical) regardless of visibility', async () => {
  const check = processKill.precondition ? await processKill.precondition({ pid: 1 }, null, { live: null, dataDir: resolveDataDir() }) : { ok: false };
  assert.equal(check.ok, false);
  assert.ok(check.reason?.includes('OS-critical'));
});

test('idempotency: same key replays the recorded outcome without re-running side effects', async () => {
  resetExecutorForTests();
  const original = path.join(workDir, 'idempotent.txt');
  writeFileSync(original, 'once', 'utf8');

  const key = `test-key-${Date.now()}`;
  const first = await executeAction({ type: 'fs.trash', args: { filePath: original }, idempotencyKey: key });
  assert.equal(first.status, 'verified');

  // A second file at the SAME path — a replay must NOT trash it again.
  writeFileSync(original, 'twice', 'utf8');
  const second = await executeAction({ type: 'fs.trash', args: { filePath: original }, idempotencyKey: key });
  assert.equal(second.status, 'idempotent_replay');
  assert.equal(existsSync(original), true, 'replay must not touch the filesystem again');
  assert.equal(readFileSync(original, 'utf8'), 'twice');
  rmSync(original, { force: true });
});

test('kill switch refuses every action until reset', async () => {
  resetExecutorForTests();
  tripKillSwitch('test trip');
  const response = await executeAction({ type: 'fs.emptyTrash', args: {} });
  assert.equal(response.status, 'refused');
  assert.ok(response.reason?.includes('kill switch'));

  resetKillSwitch();
  const after = await executeAction({ type: 'fs.emptyTrash', args: {} });
  assert.notEqual(after.status, 'refused');
});

test('audit log chain detects tampering with history', async () => {
  const tamperDir = path.join(os.tmpdir(), `cortex-audit-tamper-${process.pid}`);
  rmSync(tamperDir, { recursive: true, force: true });
  const log = new AuditEventLog(tamperDir);
  log.append('plan', 'fs.mkdir', '{"dirPath":"/tmp/a"}', { summary: 'plan A' });
  log.append('executed', 'fs.mkdir', '{"dirPath":"/tmp/a"}', { summary: 'exec A' });
  log.append('verified', 'fs.mkdir', '{"dirPath":"/tmp/a"}', { summary: 'verified A' });
  assert.deepEqual(log.verifyChain(), { ok: true });

  // Tamper: rewrite the middle event's summary.
  const file = path.join(tamperDir, 'audit', 'exec-events.jsonl');
  const lines = readFileSync(file, 'utf8').split('\n').filter((l) => l.trim());
  const middle = JSON.parse(lines[1]);
  middle.summary = 'innocent edit';
  lines[1] = JSON.stringify(middle);
  writeFileSync(file, `${lines.join('\n')}\n`);

  const fresh = new AuditEventLog(tamperDir); // fresh reader re-verifies from disk
  const verdict = fresh.verifyChain();
  assert.equal(verdict.ok, false);
  assert.equal((verdict as { brokenAtSeq: number }).brokenAtSeq, middle.seq);
  assert.ok((verdict as { reason: string }).reason.includes('body hash mismatch'));

  rmSync(tamperDir, { recursive: true, force: true });
});

test('execution events land in the real audit file on disk', async () => {
  resetExecutorForTests();
  await executeAction({ type: 'fs.mkdir', args: { dirPath: path.join(workDir, 'audited') } });
  const auditFile = path.join(dataDir, 'audit', 'exec-events.jsonl');
  assert.ok(existsSync(auditFile), 'audit file must exist on disk');
  const events = readFileSync(auditFile, 'utf8').split('\n').filter((l) => l.trim());
  assert.ok(events.length >= 3, 'plan + executed + verified must be recorded');
  const kinds = events.map((l) => JSON.parse(l).kind);
  assert.ok(kinds.includes('plan'));
  assert.ok(kinds.includes('executed'));
  assert.ok(kinds.includes('verified'));
  rmSync(path.join(workDir, 'audited'), { recursive: true, force: true });
});
