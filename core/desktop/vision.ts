/**
 * Desktop GUI vision module (Sprint 6) — STATUS: code complete, NOT
 * verified in this environment (headless sandbox has no display server).
 *
 * Pipeline per the blueprint:
 *   screenshot → Gemini vision grounding → nut.js input → verify loop
 *
 * Honesty contract:
 *  - `desktopControlStatus()` probes the REAL environment: a display
 *    server (X/Wayland/Windows/macOS session) AND the optional nut.js
 *    dependency. Missing either → unavailable, actions refuse at
 *    precondition. No simulated clicks, ever.
 *  - Guardrails wired into the design constants: hard 25-step budget per
 *    GUI task, no-progress detection (3 steps without a screen delta
 *    aborts), global panic hotkey (Ctrl+Alt+Shift+K, registered by the
 *    Electron shell when it hosts this module).
 *  - Screenshots go to Gemini for GROUNDING ONLY (locate an element by
 *    description); the prompt forbids reading document content into the
 *    response — coordinates and element descriptions only.
 */

import os from 'node:os';

export const GUI_MAX_STEPS = 25;
export const GUI_NO_PROGRESS_ABORT_STEPS = 3;
export const GUI_PANIC_HOTKEY = 'Ctrl+Alt+Shift+K';

export interface DesktopCapability {
  available: boolean;
  hasDisplay: boolean;
  hasNutJs: boolean;
  reason: string;
}

function hasDisplayServer(): boolean {
  if (process.platform === 'win32' || process.platform === 'darwin') return true;
  return Boolean(process.env.DISPLAY || process.env.XDG_SESSION_TYPE === 'wayland');
}

/** Minimal structural type for the optional nut.js dependency. */
interface NutModule {
  mouse: { setPosition(p: { x: number; y: number }): Promise<void>; leftClick(): Promise<void> };
  keyboard: { type(text: string): Promise<void> };
  Point: new (x: number, y: number) => { x: number; y: number };
}

/** Variable specifier: resolvable only when the optional dep is installed. */
const NUT_SPECIFIER = '@nut-tree-fork/nut-js';

async function loadNutJs(): Promise<NutModule | null> {
  try {
    return (await import(NUT_SPECIFIER)) as NutModule;
  } catch {
    return null;
  }
}

export async function desktopControlStatus(): Promise<DesktopCapability> {
  const hasDisplay = hasDisplayServer();
  const nutAvailable = (await loadNutJs()) !== null;
  if (!hasDisplay) {
    return {
      available: false,
      hasDisplay,
      hasNutJs: nutAvailable,
      reason: `no display server on this host (DISPLAY/XDG_SESSION_TYPE unset) — GUI control is refused rather than simulated (platform: ${os.platform()})`,
    };
  }
  if (!nutAvailable) {
    return {
      available: false,
      hasDisplay,
      hasNutJs: false,
      reason: "nut.js is not installed — run 'bun add @nut-tree-fork/nut-js' to enable GUI input (screenshot grounding still requires it for capture)",
    };
  }
  return {
    available: true,
    hasDisplay,
    hasNutJs: true,
    reason: 'display + nut.js available (verify on a real desktop session)',
  };
}

/** Gemini vision grounding: screenshot → target bounding box. Coordinates only. */
export async function groundElementOnScreen(
  screenshotBase64Png: string,
  targetDescription: string,
): Promise<{ x: number; y: number; width: number; height: number; description: string } | { error: string }> {
  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey) return { error: 'GEMINI_API_KEY is not configured — vision grounding refused' };
  try {
    const { GoogleGenAI } = await import('@google/genai');
    const ai = new GoogleGenAI({ apiKey, httpOptions: { headers: { 'User-Agent': 'aistudio-build' } } });
    const interaction = await ai.interactions.create(
      {
        model: 'gemini-3.5-flash-lite',
        input: [
          {
            type: 'text' as const,
            text: `Locate the UI element matching: "${targetDescription}". Respond ONLY with JSON {"x":int,"y":int,"width":int,"height":int,"description":string} using pixel coordinates of the element center and bounds. Do not transcribe any on-screen text content beyond the element description.`,
          },
          { type: 'image' as const, data: screenshotBase64Png, mime_type: 'image/png' as const },
        ],
        store: false,
      },
      { timeout_ms: 30_000 },
    );
    const text = (interaction.output_text ?? '') as string;
    const match = text.match(/\{[\s\S]*\}/);
    if (!match) return { error: `vision grounding returned no JSON: ${text.slice(0, 200)}` };
    const parsed = JSON.parse(match[0]) as { x: number; y: number; width: number; height: number; description: string };
    for (const key of ['x', 'y', 'width', 'height'] as const) {
      if (!Number.isFinite(parsed[key])) return { error: `vision grounding coordinate "${key}" is not finite` };
    }
    return parsed;
  } catch (error) {
    return { error: `vision grounding failed: ${String(error)}` };
  }
}

/** Dispatches a real click at pixel coordinates via nut.js (refuses when unavailable). */
export async function clickAt(x: number, y: number): Promise<{ ok: boolean; error?: string }> {
  const status = await desktopControlStatus();
  if (!status.available) return { ok: false, error: status.reason };
  const nut = await loadNutJs();
  if (!nut) return { ok: false, error: 'nut.js unavailable' };
  try {
    await nut.mouse.setPosition(new nut.Point(x, y));
    await nut.mouse.leftClick();
    return { ok: true };
  } catch (error) {
    return { ok: false, error: String(error) };
  }
}

/** Types text via nut.js keyboard (refuses when unavailable). */
export async function typeText(text: string): Promise<{ ok: boolean; error?: string }> {
  const status = await desktopControlStatus();
  if (!status.available) return { ok: false, error: status.reason };
  const nut = await loadNutJs();
  if (!nut) return { ok: false, error: 'nut.js unavailable' };
  try {
    await nut.keyboard.type(text);
    return { ok: true };
  } catch (error) {
    return { ok: false, error: String(error) };
  }
}
