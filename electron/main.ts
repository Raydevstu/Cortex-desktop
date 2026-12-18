import { app, BrowserWindow, Menu, dialog, shell } from 'electron';
import { spawn, ChildProcess } from 'node:child_process';
import { existsSync } from 'node:fs';
import path from 'node:path';

/**
 * CortexOS desktop shell (Sprint 0).
 *
 * Responsibilities — deliberately minimal:
 *  1. Make sure the Next.js server is running (existing dev server, the
 *     production standalone build, or by spawning `bun run dev`).
 *  2. Open a hardened BrowserWindow pointed at it.
 *
 * Execution lives in the server core, not here. Later sprints move the core
 * into this main process and add the elevated helper — this file is the
 * seam where that happens.
 */

const PORT = Number.parseInt(process.env.CORTEX_PORT ?? '3000', 10) || 3000;
const APP_URL = `http://127.0.0.1:${PORT}`;
const HEALTH_URL = `${APP_URL}/api/live/status`;
const HEALTH_TIMEOUT_MS = 120_000;

const repoRoot = path.resolve(__dirname, '..');

const gotLock = app.requestSingleInstanceLock();
if (!gotLock) {
  app.quit();
} else {
  void main();
}

let childServer: ChildProcess | null = null;
let mainWindow: BrowserWindow | null = null;

async function main(): Promise<void> {
  app.on('second-instance', () => {
    if (mainWindow) {
      if (mainWindow.isMinimized()) mainWindow.restore();
      mainWindow.focus();
    }
  });

  app.on('window-all-closed', () => {
    // CortexOS is a utility shell: exiting when the window closes is the
    // least surprising behavior for tier 0 (no background tray yet).
    app.quit();
  });

  await app.whenReady();

  try {
    await ensureServerRunning();
  } catch (error) {
    await dialog.showMessageBox({
      type: 'error',
      title: 'CortexOS',
      message: 'Could not start the CortexOS server.',
      detail: String((error as Error)?.message ?? error),
      buttons: ['Quit'],
    });
    app.quit();
    return;
  }

  createWindow();

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });
}

app.on('before-quit', () => {
  if (childServer && !childServer.killed) {
    childServer.kill();
  }
});

function createWindow(): void {
  mainWindow = new BrowserWindow({
    width: 1440,
    height: 900,
    minWidth: 1024,
    minHeight: 640,
    backgroundColor: '#0B1020',
    title: 'CortexOS Mission Control',
    show: false,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      webSecurity: true,
    },
  });

  // External links open in the OS browser, never inside the shell.
  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    void shell.openExternal(url);
    return { action: 'deny' };
  });

  mainWindow.once('ready-to-show', () => {
    mainWindow?.show();
  });

  Menu.setApplicationMenu(
    Menu.buildFromTemplate([
      {
        label: 'CortexOS',
        submenu: [
          { role: 'reload', label: 'Reload UI' },
          { role: 'toggleDevTools' },
          { type: 'separator' },
          { role: 'quit' },
        ],
      },
    ]),
  );

  void mainWindow.loadURL(APP_URL);
}

async function ensureServerRunning(): Promise<void> {
  if (await serverHealthy()) {
    return; // Dev server or another instance already serving.
  }

  const standaloneEntry = path.join(repoRoot, '.next', 'standalone', 'server.js');
  if (existsSync(standaloneEntry)) {
    childServer = spawn(process.execPath, [standaloneEntry], {
      cwd: path.join(repoRoot, '.next', 'standalone'),
      env: {
        ...process.env,
        PORT: String(PORT),
        HOSTNAME: '127.0.0.1',
        NODE_ENV: 'production',
      },
      stdio: 'inherit',
    });
  } else {
    // No build yet: fall back to the dev server. Prefer Bun (README), fall
    // back to npm. On Windows npm needs a shell to resolve npm.cmd.
    const useBun = process.env.CORTEX_DEV_RUNNER !== 'npm';
    childServer = spawn(useBun ? 'bun' : 'npm', ['run', 'dev'], {
      cwd: repoRoot,
      env: { ...process.env },
      stdio: 'inherit',
      shell: process.platform === 'win32',
    });
  }

  childServer?.on('exit', (code) => {
    if (code != null && code !== 0) {
      console.error(`[CortexOS shell] server process exited with code ${code}`);
    }
  });

  await waitForHealthy();
}

async function serverHealthy(): Promise<boolean> {
  try {
    const response = await fetch(HEALTH_URL, { signal: AbortSignal.timeout(1500) });
    return response.ok;
  } catch {
    return false;
  }
}

async function waitForHealthy(): Promise<void> {
  const deadline = Date.now() + HEALTH_TIMEOUT_MS;
  while (Date.now() < deadline) {
    if (await serverHealthy()) return;
    await new Promise((resolve) => setTimeout(resolve, 500));
  }
  throw new Error(
    `Server did not become healthy within ${HEALTH_TIMEOUT_MS / 1000}s (${APP_URL}).`,
  );
}
