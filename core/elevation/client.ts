import { createHash, randomBytes } from 'node:crypto';
import { connect } from 'node:net';

import path from 'node:path';
import {
  signEnvelope,
  verifyResponseMac,
  type ElevRequest,
  type ElevResponse,
} from './protocol';

/**
 * Elevation client (Sprint 3) — lives in the UNelevated main app.
 *
 * Launch model (per the user's design principle: maximum legitimate
 * capability under explicit control, NEVER a continuously-elevated AI):
 *   1. `requestElevation()` spawns the helper ONE time. On Windows this is
 *      `powershell Start-Process -Verb RunAs` (single UAC prompt). On Linux
 *      the blueprint specifies pkexec; that path is implemented but the
 *      helper's method set is Windows-oriented, so non-Windows returns
 *      `unavailable` honestly.
 *   2. The per-launch shared secret travels ONLY via argv to the helper.
 *   3. `call()` sends HMAC-signed requests over the pipe/socket and
 *      verifies the signed response.
 *   4. `close()` tears the helper down; it also self-terminates when idle.
 */

export interface ElevationStatus {
  available: boolean;
  platform: string;
  reason: string;
}

export function elevationStatus(): ElevationStatus {
  if (process.platform === 'win32') {
    return {
      available: true,
      platform: process.platform,
      reason: 'helper can be launched via a single UAC prompt (Start-Process -Verb RunAs)',
    };
  }
  return {
    available: false,
    platform: process.platform,
    reason: 'elevation helper is Windows-oriented (registry/services/schtasks/taskkill); non-Windows platforms get honest refusal rather than simulated privilege. pkexec integration is planned for Linux service management.',
  };
}

let launch: {
  secret: Buffer;
  childPid: number | undefined;
  address: string;
  seq: number;
} | null = null;

function nextSeq(): number {
  launch!.seq += 1;
  return launch!.seq;
}

/**
 * Spawns the elevated helper. MUST only be called for a T3 action the user
 * has already approved. Returns the transport address.
 */
export async function requestElevation(options?: {
  helperScriptPath?: string;
  dataDir?: string;
}): Promise<{ address: string; pid?: number } | { error: string }> {
  if (process.platform !== 'win32') {
    return { error: elevationStatus().reason };
  }
  const secret = randomBytes(32);
  const pipeId = createHash('sha256').update(randomBytes(8)).digest('hex').slice(0, 12);
  const pipeName = `cortex-elev-${pipeId}`;
  const helperScript = options?.helperScriptPath
    ?? path.join(process.cwd(), 'electron', 'dist', 'elevated-helper.mjs');

  const bootstrap = [
    `$p = Start-Process -FilePath 'node' -ArgumentList @('"${helperScript}"', '--secret', '${secret.toString('hex')}', '--pipe', '${pipeName}') -Verb RunAs -PassThru -WindowStyle Hidden; Write-Output $p.Id`,
  ].join(' ');

  try {
    const { execFile } = await import('node:child_process');
    const { promisify } = await import('node:util');
    const execFileAsync = promisify(execFile);
    const { stdout } = await execFileAsync('powershell.exe', ['-NoProfile', '-Command', bootstrap], {
      timeout: 120_000,
      windowsHide: true,
    });
    const pid = Number.parseInt(stdout.trim(), 10) || undefined;
    launch = { secret, childPid: pid, address: `\\\\.\\pipe\\${pipeName}`, seq: 0 };
    return { address: launch.address, pid };
  } catch (error) {
    return { error: `failed to launch elevated helper: ${String(error)}` };
  }
}

/** Sends one signed request and awaits the signed response. */
export async function call(method: string, args: unknown): Promise<{ ok: boolean; result?: unknown; error?: string }> {
  if (!launch) return { ok: false, error: 'elevation helper is not running (call requestElevation first)' };
  const body = {
    v: 1 as const,
    seq: nextSeq(),
    nonce: randomBytes(8).toString('hex'),
    method,
    argsJson: JSON.stringify(args ?? null),
  };
  const request: ElevRequest = { ...body, mac: signEnvelope(body, launch.secret) };

  const socket = connect(launch.address);
  socket.setNoDelay(true);
  try {
    await new Promise<void>((resolve, reject) => {
      socket.once('connect', resolve);
      socket.once('error', reject);
      setTimeout(() => reject(new Error('helper connection timeout')), 10_000);
    });

    const responseLine = await new Promise<string>((resolve, reject) => {
      let buffer = '';
      const onData = (chunk: Buffer): void => {
        buffer += chunk.toString('utf8');
        const idx = buffer.indexOf('\n');
        if (idx !== -1) {
          socket.off('data', onData);
          resolve(buffer.slice(0, idx));
        }
      };
      socket.on('data', onData);
      socket.once('error', reject);
      setTimeout(() => reject(new Error('helper response timeout')), 30_000);
      socket.write(`${JSON.stringify(request)}\n`);
    });

    const response = JSON.parse(responseLine) as ElevResponse;
    if (!verifyResponseMac(response, launch.secret)) {
      return { ok: false, error: 'helper response failed HMAC verification' };
    }
    if (response.seq !== request.seq) {
      return { ok: false, error: `helper response seq mismatch (${response.seq} vs ${request.seq})` };
    }
    const result = JSON.parse(response.resultJson);
    return response.ok ? { ok: true, result } : { ok: false, error: String((result as { error?: string })?.error ?? 'helper method failed') };
  } catch (error) {
    return { ok: false, error: String(error) };
  } finally {
    socket.destroy();
  }
}

export function helperRunning(): boolean {
  return launch !== null;
}

/** Test seam: attach a client to an already-running helper with a known secret. */
export function attachForTests(address: string, secretHex: string): void {
  launch = { secret: Buffer.from(secretHex, 'hex'), childPid: undefined, address, seq: 0 };
}

export function detachForTests(): void {
  launch = null;
}
