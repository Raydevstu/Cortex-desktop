import { existsSync, mkdirSync } from 'node:fs';
import path from 'node:path';
import { resolveDataDir } from '../paths';

/**
 * Browser automation manager (Sprint 4).
 *
 * Model per the blueprint:
 *  - ONE persistent Chromium profile at <dataDir>/browser-profile — cookies
 *    and sessions survive across sessions so the user logs in ONCE.
 *    Credentials live ONLY on the local disk in that profile; they are
 *    never extracted and never sent to Gemini.
 *  - Lazy launch: the browser only starts when a browser action actually
 *    runs, and it stays alive for reuse.
 *  - Headless by default; CORTEX_BROWSER_HEADLESS=0 gives the visible
 *    browser (the "Take Over" preview uses this later with screencast).
 *  - Executable resolution: CORTEX_BROWSER_EXECUTABLE override, then the
 *    playwright default, then known ms-playwright cache locations — so a
 *    pre-cached chromium works without a download.
 *
 * verify()-able behavior: navigate/click/type return Playwright's own
 * confirmations (URL, title, inner text), which come from the REAL browser.
 */

export interface BrowserHandle {
  pageUrl: string;
  title: string;
}

type PlaywrightModule = typeof import('playwright');
type BrowserContext = import('playwright').BrowserContext;
type Page = import('playwright').Page;

const browserGlobal = globalThis as {
  __cortexBrowser__?: {
    contextPromise: Promise<BrowserContext> | null;
    lastError: string | null;
  };
};

function state() {
  browserGlobal.__cortexBrowser__ ??= { contextPromise: null, lastError: null };
  return browserGlobal.__cortexBrowser__;
}

/** Candidate chromium executables, most specific first. */
function candidateExecutables(): string[] {
  const candidates: string[] = [];
  if (process.env.CORTEX_BROWSER_EXECUTABLE) {
    candidates.push(process.env.CORTEX_BROWSER_EXECUTABLE);
  }
  const home = process.env.HOME ?? process.env.USERPROFILE ?? '';
  if (home) {
    const cacheDir = path.join(home, '.cache', 'ms-playwright');
    for (const build of ['chromium-1259', 'chromium-1200']) {
      candidates.push(path.join(cacheDir, build, 'chrome-linux64', 'chrome'));
      candidates.push(path.join(cacheDir, build, 'chrome-linux', 'chrome'));
    }
  }
  return candidates.filter((p) => existsSync(p));
}

export function browserProfileDir(): string {
  return path.join(resolveDataDir(), 'browser-profile');
}

async function loadPlaywright(): Promise<PlaywrightModule> {
  return (await import('playwright')) as PlaywrightModule;
}

/** True when a usable chromium is available (precondition for browser actions). */
export async function browserAvailable(): Promise<{ ok: boolean; reason?: string }> {
  try {
    const pw = await loadPlaywright();
    const defaultPath = pw.chromium.executablePath();
    if (existsSync(defaultPath)) return { ok: true };
    if (candidateExecutables().length > 0) return { ok: true };
    return {
      ok: false,
      reason: `no chromium found at ${defaultPath} — run 'npx playwright install chromium' or set CORTEX_BROWSER_EXECUTABLE`,
    };
  } catch (error) {
    return { ok: false, reason: `playwright module unavailable: ${String(error)}` };
  }
}

async function launchExecutable(): Promise<BrowserContext> {
  const pw = await loadPlaywright();
  let executablePath: string | undefined;
  try {
    const defaultPath = pw.chromium.executablePath();
    executablePath = existsSync(defaultPath) ? defaultPath : undefined;
  } catch {
    executablePath = undefined;
  }
  if (!executablePath) {
    const cached = candidateExecutables();
    if (cached.length === 0) throw new Error('no chromium executable available');
    executablePath = cached[0];
  }

  const headless = process.env.CORTEX_BROWSER_HEADLESS !== '0';
  const profileDir = browserProfileDir();
  mkdirSync(path.dirname(profileDir), { recursive: true });

  const context = await pw.chromium.launchPersistentContext(profileDir, {
    headless,
    executablePath,
    viewport: { width: 1280, height: 800 },
    args: ['--no-first-run', '--disable-background-networking', '--disable-sync'],
  });
  context.on('close', () => {
    // Next launch creates a fresh context.
    state().contextPromise = null;
  });
  return context;
}

/** The single active page (new tab reuse). Lazily starts the browser. */
export async function getActivePage(): Promise<Page> {
  const s = state();
  if (!s.contextPromise) {
    s.contextPromise = launchExecutable().catch((error: Error) => {
      s.contextPromise = null;
      s.lastError = error.message;
      throw error;
    });
  }
  const context = await s.contextPromise;
  const existing = context.pages();
  const page = existing[existing.length - 1] ?? (await context.newPage());
  return page;
}

export function browserLastError(): string | null {
  return state().lastError;
}

export async function closeBrowser(): Promise<void> {
  const s = state();
  if (s.contextPromise) {
    const context = await s.contextPromise.catch(() => null);
    await context?.close();
    s.contextPromise = null;
  }
}

/** Test seam: force a fresh context on next use. */
export function resetBrowserForTests(): void {
  state().contextPromise = null;
  state().lastError = null;
}
