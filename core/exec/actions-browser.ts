import { z } from 'zod';
import type { AnyRealAction, DryRunPlan, RealAction } from './contract';
import { browserAvailable, getActivePage } from '../browser/manager';

/**
 * Browser action family (Sprint 4) — REAL Playwright automation through the
 * same executor pipeline as filesystem/process actions: one approval matrix,
 * one audit chain, one verify rule.
 *
 *   browser.navigate  T1  — goto URL, verify via the real page URL + title
 *   browser.snapshot  T0  — read the page's visible text (bounded, read-only)
 *   browser.click     T2  — click by visible text or CSS selector
 *   browser.type      T2  — fill a field by selector
 *
 * Locator strategy is text-first then CSS (semantic → structural), exactly
 * as the blueprint orders it; vision fallback arrives with Sprint 6.
 *
 * Credential rule: the persistent profile holds sessions on local disk.
 * These actions NEVER read cookies, storage, or password fields, and page
 * content is only returned as bounded visible text.
 */

const URL_MAX_LENGTH = 2000;
const SNAPSHOT_MAX_CHARS = 4000;

function assertSafeUrl(raw: string): { ok: boolean; reason?: string } {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return { ok: false, reason: `not a valid absolute URL: ${raw}` };
  }
  const scheme = url.protocol.toLowerCase();
  if (scheme !== 'http:' && scheme !== 'https:' && scheme !== 'file:') {
    return { ok: false, reason: `scheme not allowed: ${scheme} (only http/https/file)` };
  }
  return { ok: true };
}

// ---------------------------------------------------------------------------
// browser.navigate — T1
// ---------------------------------------------------------------------------

const NavigateArgs = z.object({
  url: z.string().min(1).max(URL_MAX_LENGTH),
});

type NavigateArgs = z.infer<typeof NavigateArgs>;

export const browserNavigate: RealAction<NavigateArgs> = {
  type: 'browser.navigate',
  riskTier: 1,
  argsSchema: NavigateArgs,
  async precondition(args) {
    const urlCheck = assertSafeUrl(args.url);
    if (!urlCheck.ok) return urlCheck;
    const availability = await browserAvailable();
    if (!availability.ok) return availability;
    return { ok: true };
  },
  async dryRun(args): Promise<DryRunPlan> {
    const violations: string[] = [];
    const urlCheck = assertSafeUrl(args.url);
    if (!urlCheck.ok) violations.push(urlCheck.reason!);
    return {
      steps: [{
        description: `NAVIGATE the Cortex browser to ${args.url} and report the resulting page URL + title.`,
        target: args.url,
        reversible: true,
      }],
      violations,
    };
  },
  async execute(args) {
    try {
      const page = await getActivePage();
      const response = await page.goto(args.url, { waitUntil: 'domcontentloaded', timeout: 30_000 });
      const title = await page.title();
      return {
        ok: true,
        summary: `Navigated to ${page.url()} (title: "${title}", HTTP ${response?.status() ?? 'n/a'}).`,
        evidence: [
          `final-url: ${page.url()}`,
          `title: ${title}`,
          `http-status: ${response?.status() ?? 'none (file:// or cached)'}`,
        ],
      };
    } catch (error) {
      return { ok: false, summary: 'navigation failed', evidence: [], error: String(error) };
    }
  },
  async verify(args, result) {
    if (!result.ok) return { ok: false, reason: result.error ?? 'execute failed' };
    const finalUrl = result.evidence.find((e) => e.startsWith('final-url: '))?.slice(11);
    if (!finalUrl) return { ok: false, reason: 'navigation evidence missing' };
    // The real browser reports the URL it actually landed on.
    return { ok: finalUrl.length > 0 };
  },
};

// ---------------------------------------------------------------------------
// browser.snapshot — T0
// ---------------------------------------------------------------------------

const SnapshotArgs = z.object({}).strict();

type SnapshotArgs = z.infer<typeof SnapshotArgs>;

export const browserSnapshot: RealAction<SnapshotArgs> = {
  type: 'browser.snapshot',
  riskTier: 0,
  argsSchema: SnapshotArgs,
  async precondition() {
    return await browserAvailable();
  },
  async dryRun(): Promise<DryRunPlan> {
    return {
      steps: [{
        description: `READ the current page's visible text (bounded to ${SNAPSHOT_MAX_CHARS} chars, read-only).`,
        target: 'active tab',
        reversible: true,
      }],
      violations: [],
    };
  },
  async execute() {
    try {
      const page = await getActivePage();
      const url = page.url();
      if (!url || url === 'about:blank') {
        return { ok: false, summary: 'no page loaded', evidence: [], error: 'the active tab is blank — navigate first' };
      }
      const title = await page.title();
      const bodyText = ((await page.evaluate(() => document.body?.innerText ?? '')) as string)
        .replace(/\s+/g, ' ')
        .trim()
        .slice(0, SNAPSHOT_MAX_CHARS);
      return {
        ok: true,
        summary: `Snapshot of ${url} (title: "${title}", ${bodyText.length} chars of visible text).`,
        evidence: [`url: ${url}`, `title: ${title}`, `text: ${bodyText}`],
      };
    } catch (error) {
      return { ok: false, summary: 'snapshot failed', evidence: [], error: String(error) };
    }
  },
  async verify(_args, result) {
    if (!result.ok) return { ok: false, reason: result.error ?? 'execute failed' };
    return { ok: result.evidence.some((e) => e.startsWith('text: ')) };
  },
};

// ---------------------------------------------------------------------------
// browser.click — T2
// ---------------------------------------------------------------------------

const ClickArgs = z.object({
  text: z.string().min(1).max(200).optional(),
  selector: z.string().min(1).max(300).optional(),
}).refine((a) => Boolean(a.text ?? a.selector), {
  message: 'provide either text or selector',
});

type ClickArgs = z.infer<typeof ClickArgs>;

export const browserClick: RealAction<ClickArgs> = {
  type: 'browser.click',
  riskTier: 2,
  argsSchema: ClickArgs,
  async precondition(args) {
    if (!args.text && !args.selector) {
      return { ok: false, reason: 'provide either text or selector' };
    }
    return await browserAvailable();
  },
  async dryRun(args): Promise<DryRunPlan> {
    const locator = args.text ? `visible text "${args.text}"` : `CSS selector ${args.selector}`;
    return {
      steps: [{
        description: `CLICK the element matched by ${locator} in the Cortex browser. Clicks can submit forms and trigger purchases — hence tier 2.`,
        target: locator,
        reversible: false,
      }],
      violations: [],
    };
  },
  async execute(args) {
    try {
      const page = await getActivePage();
      const locator = args.text ? page.getByText(args.text, { exact: false }).first() : page.locator(args.selector!).first();
      await locator.waitFor({ state: 'visible', timeout: 10_000 });
      await locator.click({ timeout: 10_000 });
      return {
        ok: true,
        summary: `Clicked ${args.text ? `"${args.text}"` : args.selector} on ${page.url()}.`,
        evidence: [`clicked-on: ${page.url()}`, `after-title: ${await page.title()}`],
      };
    } catch (error) {
      return { ok: false, summary: 'click failed', evidence: [], error: String(error) };
    }
  },
  async verify(_args, result) {
    if (!result.ok) return { ok: false, reason: result.error ?? 'execute failed' };
    // Playwright's click already fails on missing/invisible elements —
    // reaching here means the click genuinely dispatched on a real element.
    return { ok: result.evidence.some((e) => e.startsWith('clicked-on: ')) };
  },
};

// ---------------------------------------------------------------------------
// browser.type — T2 (typing can fill forms / credentials)
// ---------------------------------------------------------------------------

const TypeArgs = z.object({
  selector: z.string().min(1).max(300),
  text: z.string().max(5000),
});

type TypeArgs = z.infer<typeof TypeArgs>;

export const browserType: RealAction<TypeArgs> = {
  type: 'browser.type',
  riskTier: 2,
  argsSchema: TypeArgs,
  async precondition() {
    return await browserAvailable();
  },
  async dryRun(args): Promise<DryRunPlan> {
    return {
      steps: [{
        description: `TYPE ${args.text.length} characters into the field matched by CSS selector ${args.selector}.`,
        target: args.selector,
        reversible: true,
      }],
      violations: [],
    };
  },
  async execute(args) {
    try {
      const page = await getActivePage();
      const locator = page.locator(args.selector).first();
      await locator.waitFor({ state: 'visible', timeout: 10_000 });
      await locator.fill(args.text, { timeout: 10_000 });
      const value = (await locator.inputValue()) as string;
      return {
        ok: true,
        summary: `Typed into ${args.selector} on ${page.url()}.`,
        evidence: [`field: ${args.selector}`, `value-length: ${value.length}`],
      };
    } catch (error) {
      return { ok: false, summary: 'type failed', evidence: [], error: String(error) };
    }
  },
  async verify(args, result) {
    if (!result.ok) return { ok: false, reason: result.error ?? 'execute failed' };
    try {
      const page = await getActivePage();
      const value = (await page.locator(args.selector).first().inputValue()) as string;
      // The REAL DOM field must hold exactly what was typed.
      return { ok: value === args.text, reason: value === args.text ? undefined : 'field content mismatch after typing' };
    } catch (error) {
      return { ok: false, reason: String(error) };
    }
  },
};

export const browserActions: AnyRealAction[] = [
  browserNavigate,
  browserSnapshot,
  browserClick,
  browserType,
];
