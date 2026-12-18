import { isApiTokenValid } from './mutation-guard';

/**
 * Loopback API token guard (Sprint 7) — LEGACY helper.
 *
 * Kept for call sites that only need the token check. New code (and every
 * mutating route) should use `guardMutation` from lib/mutation-guard.ts,
 * which adds the per-IP token bucket on top of this token check.
 *
 * When CORTEX_API_TOKEN is unset (dev mode), the guard is a no-op.
 */
export function requireApiToken(request: Request): Response | null {
  if (isApiTokenValid(request)) return null;
  return Response.json(
    { error: 'missing or invalid API token' },
    { status: 401, headers: { 'cache-control': 'no-store, max-age=0' } },
  );
}
