import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { closeBrowser, resetBrowserForTests } from '../browser/manager';
import { executeAction, resetExecutorForTests } from './executor';

/**
 * Sprint 4 browser bridge — REAL browser side effects.
 *
 * A local fixture page is loaded in a real (cached) Chromium through the
 * standard executor pipeline. Assertions check the page's REAL DOM state:
 * typed text must be in the input, the clicked button must have flipped the
 * page's data attribute, and the snapshot must contain the rendered text.
 *
 * Environments without a Chromium build (CI runners that did not install
 * one) SKIP this suite honestly — test.skip stays visible in the run output
 * and is never reported as a pass. Install Chromium ('bunx playwright
 * install chromium') to execute the bridge for real.
 */

/** Sync detection of a usable Chromium build (the manager launches lazily). */
function chromiumExecutableHint(): string | null {
  const override = process.env.CORTEX_BROWSER_EXECUTABLE;
  if (override && existsSync(override)) return override;
  const home = process.env.HOME ?? process.env.USERPROFILE ?? '';
  if (!home) return null;
  const cacheDir = path.join(home, '.cache', 'ms-playwright');
  try {
    for (const build of readdirSync(cacheDir)) {
      if (!build.startsWith('chromium') || build.includes('headless_shell')) continue;
      for (const layout of ['chrome-linux64', 'chrome-linux', 'chrome-mac', 'chrome-win']) {
        const exe = path.join(
          cacheDir,
          build,
          layout,
          layout === 'chrome-win' ? 'chrome.exe' : 'chrome',
        );
        if (existsSync(exe)) return exe;
      }
    }
  } catch {
    return null;
  }
  return null;
}

const CHROMIUM_READY = chromiumExecutableHint() !== null;
const browserBridge = CHROMIUM_READY ? test : test.skip;
if (!CHROMIUM_READY) {
  console.warn(
    '[browser.test] no Chromium build found — skipping the browser bridge suite honestly. ' +
      "Run 'bunx playwright install chromium' to execute it for real.",
  );
}

const dataDir = path.join(os.tmpdir(), `cortex-browser-test-${process.pid}`);
const fixturePage = path.join(os.tmpdir(), `cortex-browser-fixture-${process.pid}.html`);

const FIXTURE_HTML = `<!doctype html>
<html><head><title>Cortex Fixture</title></head>
<body>
  <h1>CortexOS browser test page</h1>
  <input id="name-field" type="text" placeholder="type here">
  <button id="go-button" data-clicked="no"
    onclick="this.dataset.clicked='yes';document.title='CLICKED';">Continue</button>
</body></html>`;

test.before(() => {
  rmSync(dataDir, { recursive: true, force: true });
  writeFileSync(fixturePage, FIXTURE_HTML, 'utf8');
  process.env.CORTEX_DATA_DIR = dataDir;
  resetBrowserForTests();
  resetExecutorForTests();
});

test.after(async () => {
  await closeBrowser();
  delete process.env.CORTEX_DATA_DIR;
  rmSync(dataDir, { recursive: true, force: true });
  rmSync(fixturePage, { force: true });
});

browserBridge('browser.navigate (T1) loads the fixture page in a real Chromium', async () => {
  const response = await executeAction({
    type: 'browser.navigate',
    args: { url: `file://${fixturePage}` },
  });
  assert.equal(response.status, 'verified', response.reason);
  assert.equal(response.result?.summary.includes('Cortex Fixture'), true);
  assert.ok(response.result?.evidence.some((e) => e.startsWith('final-url: ')));
});

browserBridge('browser.snapshot (T0) reads the REAL rendered text', async () => {
  const response = await executeAction({ type: 'browser.snapshot', args: {} });
  assert.equal(response.status, 'verified', response.reason);
  const textEvidence = response.result?.evidence.find((e) => e.startsWith('text: '));
  assert.ok(textEvidence, 'snapshot must include the visible text');
  assert.ok(textEvidence!.includes('CortexOS browser test page'));
  assert.ok(textEvidence!.includes('Continue'));
});

browserBridge('browser.type (T2) fills the input and the REAL DOM holds the text', async () => {
  const first = await executeAction({
    type: 'browser.type',
    args: { selector: '#name-field', text: 'jarvis-was-here' },
  });
  assert.equal(first.status, 'approval_required', 'typing is tier 2 — approval first');
  assert.ok(first.approvalId);

  const approved = await executeAction({
    type: 'browser.type',
    args: { selector: '#name-field', text: 'jarvis-was-here' },
    approvalToken: first.approvalId,
  });
  assert.equal(approved.status, 'verified', approved.reason);

  // Cross-check against the real DOM, independent of the action's evidence.
  const { getActivePage } = await import('../browser/manager');
  const page = await getActivePage();
  const domValue = (await page.locator('#name-field').inputValue()) as string;
  assert.equal(domValue, 'jarvis-was-here', 'the real input element must hold the typed text');
});

browserBridge('browser.click (T2) by visible text flips the REAL page state', async () => {
  const first = await executeAction({
    type: 'browser.click',
    args: { text: 'Continue' },
  });
  assert.equal(first.status, 'approval_required', 'clicking is tier 2 — approval first');

  const approved = await executeAction({
    type: 'browser.click',
    args: { text: 'Continue' },
    approvalToken: first.approvalId,
  });
  assert.equal(approved.status, 'verified', approved.reason);

  // The fixture's onclick sets title + data attribute; assert both in the REAL DOM.
  const { getActivePage } = await import('../browser/manager');
  const page = await getActivePage();
  assert.equal(await page.title(), 'CLICKED', 'the click must have run the page onclick handler');
  const clicked = (await page.locator('#go-button').getAttribute('data-clicked')) ?? '';
  assert.equal(clicked, 'yes');
});

browserBridge('browser.navigate REFUSES non-http(s) schemes', async () => {
  const response = await executeAction({
    type: 'browser.navigate',
    args: { url: 'javascript:alert(1)' },
  });
  assert.equal(response.status, 'refused');
  assert.ok(response.reason?.includes('scheme not allowed'));
});
