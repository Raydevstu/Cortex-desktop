import { startHelperServer } from './server';
import { HELPER_METHODS } from './protocol';

/**
 * Standalone elevated helper entry (Sprint 3).
 *
 * Bundled by `bun run build:helper` into electron/dist/elevated-helper.mjs
 * and launched by the main app via `Start-Process -Verb RunAs`:
 *
 *   node elevated-helper.mjs --secret <256-bit-hex> --pipe <name> [--data-dir <dir>]
 *
 * The secret arrives ONLY via argv; everything on the wire is HMAC-signed.
 * The helper self-terminates after 5 idle minutes, serves nothing outside
 * HELPER_METHODS, and writes every dispatch into the shared audit log.
 */

interface HelperArgv {
  secretHex: string;
  pipeName: string;
  dataDir?: string;
}

function parseArgv(argv: string[]): HelperArgv | null {
  const get = (flag: string): string | undefined => {
    const idx = argv.indexOf(flag);
    return idx !== -1 ? argv[idx + 1] : undefined;
  };
  const secretHex = get('--secret');
  const pipeName = get('--pipe');
  if (!secretHex || !pipeName) return null;
  return { secretHex, pipeName, dataDir: get('--data-dir') };
}

async function main(): Promise<void> {
  const parsed = parseArgv(process.argv.slice(2));
  if (!parsed) {
    console.error('usage: elevated-helper.mjs --secret <hex> --pipe <name> [--data-dir <dir>]');
    process.exit(2);
  }

  const server = await startHelperServer({
    secretHex: parsed.secretHex,
    pipeName: parsed.pipeName,
    dataDir: parsed.dataDir,
  });

  // Line-buffered readiness signal for the parent's stderr pipe.
  console.error(`[cortex-elevated-helper] serving ${server.transport} at ${server.address} (methods: ${HELPER_METHODS.join(', ')})`);

  process.on('SIGTERM', () => {
    void server.close().finally(() => process.exit(0));
  });
  process.on('SIGINT', () => {
    void server.close().finally(() => process.exit(0));
  });

  // Belt-and-braces: never outlive 30 minutes even if the idle timer fails.
  setTimeout(() => {
    void server.close().finally(() => process.exit(0));
  }, 30 * 60_000).unref?.();
}

void main().catch((error: unknown) => {
  console.error(`[cortex-elevated-helper] fatal: ${String(error)}`);
  process.exit(1);
});
