import { timingSafeEqual } from 'node:crypto';
import { isCloudProfile } from '@/core/policy/cloud-profile';
import { createRateLimiter } from './copilot-guard';

/**
 * Server-side guard for every MUTATING (non-GET) /api route.
 *
 * Three defenses, checked in order:
 *
 * 0. Cloud-profile floor — when the cloud profile is active (a managed
 *    host like Vercel, or CORTEX_PROFILE=cloud on shared hosting) with NO
 *    CORTEX_API_TOKEN configured, mutations are refused with an honest 503:
 *    a public deployment must not present an open mutation surface, and no
 *    credential the caller supplies can fix a server-side configuration
 *    gap.
 *
 * 1. Bearer token (CORTEX_API_TOKEN) — required whenever the variable is
 *    set (desktop loopback launches and the cloud profile both set it).
 *    Comparison is constant-time. Missing/invalid token -> 401.
 *    GET telemetry/status routes stay public read-only by design.
 *
 * 2. Per-IP token bucket (reuses the copilot-guard limiter) so a single
 *    address cannot hammer the execution bridge even WITH a valid token.
 *    Over the limit -> 429 with Retry-After.
 *
 * Usage in a route handler:
 *
 *   const blocked = guardMutation(request);
 *   if (blocked) return blocked;
 */

const MUTATION_RATE_CAPACITY = 6;
const MUTATION_RATE_REFILL_PER_MIN = 6;

export interface MutationRateLimitConfig {
  capacity?: number;
  refillPerMinute?: number;
}

interface GuardGlobal {
  __cortexMutationLimiter__?: ReturnType<typeof createRateLimiter>;
  __cortexMutationLimiterConfig__?: MutationRateLimitConfig;
}

const guardGlobal = globalThis as GuardGlobal;

const DEFAULT_LIMITER_CONFIG = {
  capacity: MUTATION_RATE_CAPACITY,
  refillPerMinute: MUTATION_RATE_REFILL_PER_MIN,
};

function limiterFromConfig(config: MutationRateLimitConfig | undefined) {
  return createRateLimiter({
    capacity: config?.capacity ?? DEFAULT_LIMITER_CONFIG.capacity,
    refillPerMinute: config?.refillPerMinute ?? DEFAULT_LIMITER_CONFIG.refillPerMinute,
  });
}

function sharedLimiter(): ReturnType<typeof createRateLimiter> {
  guardGlobal.__cortexMutationLimiter__ ??= limiterFromConfig(
    guardGlobal.__cortexMutationLimiterConfig__,
  );
  return guardGlobal.__cortexMutationLimiter__!;
}

/** Test seam: swap the shared limiter (fresh bucket state, new settings). */
export function configureMutationRateLimit(
  config: MutationRateLimitConfig | undefined,
): void {
  guardGlobal.__cortexMutationLimiterConfig__ = config;
  guardGlobal.__cortexMutationLimiter__ = limiterFromConfig(config);
}

function constantTimeEquals(provided: string, expected: string): boolean {
  const a = Buffer.from(provided, 'utf8');
  const b = Buffer.from(expected, 'utf8');
  if (a.length !== b.length) {
    // Compare against self to keep timing uniform, then fail.
    timingSafeEqual(a, a);
    return false;
  }
  return timingSafeEqual(a, b);
}

export function bearerTokenFrom(request: Request): string {
  const header = request.headers.get('authorization') ?? '';
  const match = header.match(/^Bearer\s+(.+)$/i);
  if (match) return match[1].trim();
  // Loopback fallback (desktop shell) — kept for backwards compatibility.
  return new URL(request.url).searchParams.get('token')?.trim() ?? '';
}

export function isApiTokenValid(request: Request): boolean {
  const expected = process.env.CORTEX_API_TOKEN;
  if (!expected) return true; // Unset: guard is a no-op (dev mode).
  return constantTimeEquals(bearerTokenFrom(request), expected);
}

export function clientIpFrom(request: Request): string {
  const forwarded = request.headers.get('x-forwarded-for');
  if (forwarded) {
    const parts = forwarded.split(',').map((p) => p.trim()).filter(Boolean);
    if (parts.length > 0) {
      // The LAST segment is the one appended by the trusted proxy edge
      // (Cloudflare-style): earlier segments can be spoofed by the client.
      return parts[parts.length - 1];
    }
  }
  // x-real-ip is deliberately NOT trusted: on managed gateways it can hold
  // per-request internal values, which would make every request its own
  // rate-limit bucket and silently disable the limiter.
  return 'anonymous';
}

/**
 * Returns a 401/429 Response when the request must be blocked, or null
 * when the mutation may proceed.
 */
export function guardMutation(
  request: Request,
  options?: { rateLimit?: boolean },
): Response | null {
  if (!process.env.CORTEX_API_TOKEN && isCloudProfile()) {
    // Honest refusal (not 401): the caller cannot fix this with credentials.
    return Response.json(
      {
        error:
          'mutations are disabled: this deployment has no CORTEX_API_TOKEN configured',
      },
      { status: 503, headers: { 'cache-control': 'no-store, max-age=0' } },
    );
  }
  if (!isApiTokenValid(request)) {
    const key = clientIpFrom(request);
    return Response.json(
      { error: 'missing or invalid API token' },
      {
        status: 401,
        headers: {
          'cache-control': 'no-store, max-age=0',
          // Diagnostic: which per-IP key the limiter would bucket this
          // client under (also lets operators verify gateway forwarding).
          'x-rate-limit-key': key.slice(0, 64),
        },
      },
    );
  }

  if (options?.rateLimit === false) return null;

  const key = clientIpFrom(request);
  const result = sharedLimiter().consume(key);
  if (!result.allowed) {
    return Response.json(
      { error: 'rate limit exceeded for this client' },
      {
        status: 429,
        headers: {
          'cache-control': 'no-store, max-age=0',
          'retry-after': String(Math.max(1, result.retryAfterSeconds)),
          'x-rate-limit-key': key.slice(0, 64),
        },
      },
    );
  }
  return null;
}
