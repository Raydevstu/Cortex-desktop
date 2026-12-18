import { createServer as createNetServer, type Socket } from 'node:net';
import { execFile } from 'node:child_process';
import { mkdirSync, rmSync } from 'node:fs';
import path from 'node:path';
import { promisify } from 'node:util';
import { z } from 'zod';
import { resolveDataDir } from '../paths';
import { AuditEventLog } from '../audit/event-log';
import {
  HELPER_IDLE_TIMEOUT_MS,
  HELPER_METHODS,
  isHelperMethod,
  signResponse,
  verifyRequestMac,
  type ElevRequest,
  type ElevResponse,
} from './protocol';

/**
 * Elevated helper server (Sprint 3).
 *
 * Transport: named pipe on Windows (\\.\\pipe\\cortex-elev-<id>), Unix domain
 * socket elsewhere (<dataDir>/elevation/elev.sock) — the SAME dispatch logic
 * is verifiable on Linux via UDS even though the actual elevation (UAC)
 * only exists on Windows.
 *
 * Dispatch invariants (tested):
 *  - only whitelisted methods run, everything else is refused;
 *  - every request must carry a valid HMAC for THIS launch's secret;
 *  - sequence numbers must be strictly increasing;
 *  - every dispatched method is written to the audit event log;
 *  - Windows-specific methods refuse to run on non-Windows platforms
 *    (honest refusal, never a simulated success).
 */

const execFileAsync = promisify(execFile);

export interface HelperServerHandle {
  transport: 'pipe' | 'unix';
  address: string;
  close(): Promise<void>;
}

interface HelperState {
  secret: Buffer;
  lastSeq: number;
  audit: AuditEventLog;
}

function makeResponse(
  state: HelperState,
  seq: number,
  ok: boolean,
  result: unknown,
): ElevResponse {
  const body = {
    v: 1 as const,
    seq,
    ok,
    resultJson: JSON.stringify(result ?? null),
  };
  return { ...body, mac: signResponse(body, state.secret) };
}

async function runCommand(file: string, args: string[], timeoutMs: number): Promise<{ ok: boolean; output: string; error?: string }> {
  try {
    const { stdout, stderr } = await execFileAsync(file, args, { timeout: timeoutMs, windowsHide: true });
    return { ok: true, output: `${stdout}${stderr}`.trim() };
  } catch (error) {
    return { ok: false, output: '', error: String(error) };
  }
}

const RegistryBackupArgs = z.object({
  hive: z.enum(['HKCU', 'HKLM']),
  valueName: z.string().min(1).max(200),
  command: z.string().min(1).max(1000),
});

const ServiceSetArgs = z.object({
  name: z.string().min(1).max(200),
  start: z.enum(['disabled', 'auto', 'demand']),
});

const ScheduledTaskArgs = z.object({
  taskName: z.string().min(1).max(260),
  enabled: z.boolean(),
});

const KillProtectedArgs = z.object({
  pid: z.number().int().positive(),
});

const MoveProtectedArgs = z.object({
  fromPath: z.string().min(1),
  toPath: z.string().min(1),
});

const PowerPlanArgs = z.object({
  guid: z.string().regex(/^\{?[0-9a-fA-F-]{8,38}\}?$/),
});

async function dispatch(method: string, argsJson: string): Promise<{ ok: boolean; result: unknown }> {
  if (method === 'elevation.ping') {
    return { ok: true, result: { pong: true, platform: process.platform, elevated: true } };
  }

  if (process.platform !== 'win32') {
    return {
      ok: false,
      result: {
        error: `method "${method}" is Windows-only and this helper is running on ${process.platform} — honest refusal, never a simulated success`,
      },
    };
  }

  switch (method) {
    case 'startup.registryBackup': {
      const parsed = RegistryBackupArgs.safeParse(JSON.parse(argsJson));
      if (!parsed.success) return { ok: false, result: { error: 'invalid args' } };
      // Reversible disable: move the Run value into a backup key instead of deleting.
      const { hive, valueName, command } = parsed.data;
      const runKey = `${hive}\\Software\\Microsoft\\Windows\\CurrentVersion\\Run`;
      const backupKey = `${hive}\\Software\\Microsoft\\Windows\\CurrentVersion\\CortexStartupBackup`;
      const add = await runCommand('reg', ['add', backupKey, '/v', valueName, '/t', 'REG_SZ', '/d', command, '/f'], 10_000);
      if (!add.ok) return { ok: false, result: { error: add.error } };
      const del = await runCommand('reg', ['delete', runKey, '/v', valueName, '/f'], 10_000);
      return del.ok
        ? { ok: true, result: { moved: `${runKey}:${valueName} → ${backupKey}:${valueName}` } }
        : { ok: false, result: { error: del.error } };
    }

    case 'startup.registryRestore': {
      const parsed = RegistryBackupArgs.safeParse(JSON.parse(argsJson));
      if (!parsed.success) return { ok: false, result: { error: 'invalid args' } };
      const { hive, valueName, command } = parsed.data;
      const runKey = `${hive}\\Software\\Microsoft\\Windows\\CurrentVersion\\Run`;
      const backupKey = `${hive}\\Software\\Microsoft\\Windows\\CurrentVersion\\CortexStartupBackup`;
      const add = await runCommand('reg', ['add', runKey, '/v', valueName, '/t', 'REG_SZ', '/d', command, '/f'], 10_000);
      if (!add.ok) return { ok: false, result: { error: add.error } };
      const del = await runCommand('reg', ['delete', backupKey, '/v', valueName, '/f'], 10_000);
      return del.ok
        ? { ok: true, result: { restored: `${backupKey}:${valueName} → ${runKey}:${valueName}` } }
        : { ok: false, result: { error: del.error } };
    }

    case 'service.setStart': {
      const parsed = ServiceSetArgs.safeParse(JSON.parse(argsJson));
      if (!parsed.success) return { ok: false, result: { error: 'invalid args' } };
      const { name, start } = parsed.data;
      const result = await runCommand('sc', ['config', name, 'start=', start], 15_000);
      return result.ok ? { ok: true, result: { set: `${name} → ${start}` } } : { ok: false, result: { error: result.error } };
    }

    case 'scheduledTask.setEnabled': {
      const parsed = ScheduledTaskArgs.safeParse(JSON.parse(argsJson));
      if (!parsed.success) return { ok: false, result: { error: 'invalid args' } };
      const { taskName, enabled } = parsed.data;
      const result = await runCommand('schtasks', ['/Change', '/TN', taskName, enabled ? '/ENABLE' : '/DISABLE'], 15_000);
      return result.ok ? { ok: true, result: { task: taskName, enabled } } : { ok: false, result: { error: result.error } };
    }

    case 'process.killProtected': {
      const parsed = KillProtectedArgs.safeParse(JSON.parse(argsJson));
      if (!parsed.success) return { ok: false, result: { error: 'invalid args' } };
      const result = await runCommand('taskkill', ['/PID', String(parsed.data.pid), '/T', '/F'], 15_000);
      return result.ok ? { ok: true, result: { killed: parsed.data.pid } } : { ok: false, result: { error: result.error } };
    }

    case 'fs.moveProtected': {
      const parsed = MoveProtectedArgs.safeParse(JSON.parse(argsJson));
      if (!parsed.success) return { ok: false, result: { error: 'invalid args' } };
      const { fromPath, toPath } = parsed.data;
      // PowerShell Move-Item runs with the helper's elevated token.
      const ps = `Move-Item -LiteralPath '${fromPath.replace(/'/g, "''")}' -Destination '${toPath.replace(/'/g, "''")}' -Force`;
      const result = await runCommand('powershell.exe', ['-NoProfile', '-Command', ps], 20_000);
      return result.ok ? { ok: true, result: { moved: `${fromPath} → ${toPath}` } } : { ok: false, result: { error: result.error } };
    }

    case 'power.plan': {
      const parsed = PowerPlanArgs.safeParse(JSON.parse(argsJson));
      if (!parsed.success) return { ok: false, result: { error: 'invalid args' } };
      const result = await runCommand('powercfg', ['/setactive', parsed.data.guid], 10_000);
      return result.ok ? { ok: true, result: { active: parsed.data.guid } } : { ok: false, result: { error: result.error } };
    }

    default:
      return { ok: false, result: { error: `unwhitelisted method: ${method}` } };
  }
}

/**
 * Starts the helper server on the platform-appropriate transport.
 * `secretHex` comes from argv; the main app generated it for this launch.
 */
export async function startHelperServer(options: {
  secretHex: string;
  pipeName?: string;
  dataDir?: string;
}): Promise<HelperServerHandle> {
  const secret = Buffer.from(options.secretHex, 'hex');
  if (secret.length !== 32) {
    throw new Error('helper requires a 256-bit launch secret');
  }
  const state: HelperState = { secret, lastSeq: 0, audit: new AuditEventLog(options.dataDir) };

  const isWindows = process.platform === 'win32';
  const transport: 'pipe' | 'unix' = isWindows ? 'pipe' : 'unix';
  const dataDir = resolveDataDir(options.dataDir);
  const socketDir = path.join(dataDir, 'elevation');
  const socketPath = path.join(socketDir, options.pipeName ? `${options.pipeName}.sock` : 'elev.sock');
  const pipeAddress = `\\\\.\\pipe\\${options.pipeName ?? 'cortex-elev'}`;

  if (!isWindows) {
    mkdirSync(socketDir, { recursive: true });
    rmSync(socketPath, { force: true });
  }

  const server = createNetServer((socket: Socket) => {
    let idleTimer: NodeJS.Timeout | null = null;
    const resetIdle = (): void => {
      if (idleTimer) clearTimeout(idleTimer);
      idleTimer = setTimeout(() => socket.destroy(), HELPER_IDLE_TIMEOUT_MS);
      idleTimer.unref?.();
    };
    resetIdle();

    let buffer = '';
    socket.on('data', (chunk: Buffer) => {
      resetIdle();
      buffer += chunk.toString('utf8');
      let newlineIndex = buffer.indexOf('\n');
      while (newlineIndex !== -1) {
        const line = buffer.slice(0, newlineIndex);
        buffer = buffer.slice(newlineIndex + 1);
        newlineIndex = buffer.indexOf('\n');
        handleLine(socket, line);
      }
    });
    socket.on('error', () => socket.destroy());
  });

  async function handleLine(socket: Socket, line: string): Promise<void> {
    if (!line.trim()) return;
    let request: ElevRequest;
    try {
      request = JSON.parse(line) as ElevRequest;
    } catch {
      socket.write(`${JSON.stringify({ error: 'unparseable request' })}\n`);
      return;
    }

    // Security gates — order matters: signature, then replay, then whitelist.
    if (!verifyRequestMac(request, state.secret)) {
      state.audit.append('policy_refused', `elevation:${request.method}`, request.argsJson, {
        summary: 'helper refused a request with a bad HMAC',
      });
      socket.write(`${JSON.stringify({ error: 'bad mac' })}\n`);
      return;
    }
    if (request.v !== 1 || typeof request.seq !== 'number' || request.seq <= state.lastSeq) {
      socket.write(`${JSON.stringify({ error: 'bad sequence' })}\n`);
      return;
    }
    state.lastSeq = request.seq;
    if (!isHelperMethod(request.method)) {
      state.audit.append('policy_refused', `elevation:${request.method}`, request.argsJson, {
        summary: 'helper refused an unwhitelisted method',
      });
      const response = makeResponse(state, request.seq, false, { error: `unwhitelisted method: ${request.method}` });
      socket.write(`${JSON.stringify(response)}\n`);
      return;
    }

    state.audit.append('executed', `elevation:${request.method}`, request.argsJson, {
      summary: `helper dispatched ${request.method}`,
      riskTier: 3,
    });
    const { ok, result } = await dispatch(request.method, request.argsJson);
    if (!ok) {
      state.audit.append('verify_failed', `elevation:${request.method}`, request.argsJson, {
        summary: `helper method failed: ${JSON.stringify(result).slice(0, 200)}`,
        riskTier: 3,
      });
    } else {
      state.audit.append('verified', `elevation:${request.method}`, request.argsJson, {
        summary: `helper method ok: ${JSON.stringify(result).slice(0, 200)}`,
        riskTier: 3,
      });
    }
    const response = makeResponse(state, request.seq, ok, result);
    socket.write(`${JSON.stringify(response)}\n`);
  }

  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    if (isWindows) {
      // Node maps a pipe path string directly onto the named pipe.
      server.listen(pipeAddress, () => resolve());
    } else {
      server.listen(socketPath, () => resolve());
    }
  });

  return {
    transport,
    address: isWindows ? pipeAddress : socketPath,
    close: async () => {
      await new Promise<void>((resolve) => server.close(() => resolve()));
      if (!isWindows) rmSync(socketPath, { force: true });
    },
  };
}

export { HELPER_METHODS };
