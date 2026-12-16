import { z } from 'zod';
import type {
  CopilotActionSuggestion,
  CopilotAnalysisResponse,
  CortexState,
} from './cortex-types';
import { isAllowedActionType, validateAction } from './action-allowlist';

export const MAX_QUESTION_LENGTH = 2000;
export const MAX_SNAPSHOT_BYTES = 32768;

export type CopilotRejectionCode = 'INVALID_REQUEST' | 'PAYLOAD_TOO_LARGE';

export type CopilotValidationResult =
  | {
      ok: true;
      question: string;
      snapshot: unknown;
    }
  | {
      ok: false;
      code: CopilotRejectionCode;
      status: 400 | 413;
      message: string;
    };

const textEncoder = new TextEncoder();

export function validateCopilotRequest(body: unknown): CopilotValidationResult {
  if (typeof body !== 'object' || body === null || Array.isArray(body)) {
    return {
      ok: false,
      code: 'INVALID_REQUEST',
      status: 400,
      message: 'Request body must be a JSON object.',
    };
  }

  const rawBody = body as { question?: unknown; snapshot?: unknown };
  if (typeof rawBody.question !== 'string') {
    return {
      ok: false,
      code: 'INVALID_REQUEST',
      status: 400,
      message: 'Please enter a diagnostic question or command for Cortex Copilot.',
    };
  }

  const question = rawBody.question.trim();
  if (!question) {
    return {
      ok: false,
      code: 'INVALID_REQUEST',
      status: 400,
      message: 'Please enter a diagnostic question or command for Cortex Copilot.',
    };
  }

  if (question.length > MAX_QUESTION_LENGTH) {
    return {
      ok: false,
      code: 'PAYLOAD_TOO_LARGE',
      status: 413,
      message: `Question exceeds maximum length of ${MAX_QUESTION_LENGTH} characters.`,
    };
  }

  const snapshot = rawBody.snapshot === undefined ? {} : rawBody.snapshot;
  let serializedSnapshot: string;
  try {
    serializedSnapshot = JSON.stringify(snapshot);
  } catch {
    return {
      ok: false,
      code: 'INVALID_REQUEST',
      status: 400,
      message: 'Telemetry snapshot could not be serialized as JSON.',
    };
  }

  if (typeof serializedSnapshot !== 'string') {
    return {
      ok: false,
      code: 'INVALID_REQUEST',
      status: 400,
      message: 'Telemetry snapshot must be JSON-serializable.',
    };
  }

  const byteLength = textEncoder.encode(serializedSnapshot).length;
  if (byteLength > MAX_SNAPSHOT_BYTES) {
    return {
      ok: false,
      code: 'PAYLOAD_TOO_LARGE',
      status: 413,
      message: `Telemetry snapshot exceeds ${MAX_SNAPSHOT_BYTES} bytes.`,
    };
  }

  return {
    ok: true,
    question,
    snapshot,
  };
}

export interface RateLimiterConfig {
  capacity: number;
  refillPerMinute: number;
  staleAfterMs?: number;
}

export interface RateLimitResult {
  allowed: boolean;
  remaining: number;
  retryAfterSeconds: number;
}

export interface TokenBucketRateLimiter {
  consume(key: string): RateLimitResult;
  size(): number;
}

export function createRateLimiter(
  config: RateLimiterConfig = { capacity: 10, refillPerMinute: 10 },
  nowFn: () => number = () => Date.now(),
): TokenBucketRateLimiter {
  const capacity = Math.max(1, config.capacity);
  const refillPerMinute = Math.max(0.1, config.refillPerMinute);
  const refillRatePerMs = refillPerMinute / 60_000;
  const staleAfterMs =
    config.staleAfterMs ??
    Math.max(120_000, Math.ceil((capacity / refillRatePerMs) * 2));

  const buckets = new Map<string, { tokens: number; lastRefillMs: number }>();
  let ops = 0;

  const sweepStale = (now: number) => {
    for (const [entryKey, bucket] of buckets.entries()) {
      if (now - bucket.lastRefillMs >= staleAfterMs) {
        buckets.delete(entryKey);
      }
    }
  };

  return {
    consume(key: string): RateLimitResult {
      const now = nowFn();
      ops += 1;
      if (ops % 32 === 0 || buckets.size > 256) {
        sweepStale(now);
      }

      const normalizedKey = key.trim() || 'unknown';
      const existing = buckets.get(normalizedKey);
      const currentTokens = existing
        ? Math.min(
            capacity,
            existing.tokens + Math.max(0, now - existing.lastRefillMs) * refillRatePerMs,
          )
        : capacity;

      if (currentTokens >= 1) {
        const nextTokens = currentTokens - 1;
        buckets.set(normalizedKey, { tokens: nextTokens, lastRefillMs: now });
        return {
          allowed: true,
          remaining: Math.floor(nextTokens),
          retryAfterSeconds: 0,
        };
      }

      buckets.set(normalizedKey, { tokens: currentTokens, lastRefillMs: now });
      const deficit = 1 - currentTokens;
      const retryAfterSeconds = Math.max(
        1,
        Math.ceil(deficit / refillRatePerMs / 1000),
      );
      return {
        allowed: false,
        remaining: 0,
        retryAfterSeconds,
      };
    },
    size(): number {
      return buckets.size;
    },
  };
}

const FindingSchema = z.object({
  component: z.string(),
  usage: z.string(),
  detail: z.string(),
});

const RawSuggestionSchema = z.object({
  id: z.string().min(1),
  label: z.string().min(1),
  description: z.string(),
  actionType: z.string(),
  targetId: z.string().optional(),
  estimatedGain: z.string(),
});

const RawCopilotResponseSchema = z.object({
  summary: z.string(),
  primaryCause: z.string(),
  secondaryCause: z.string(),
  confidencePct: z.number().finite(),
  potentialImprovement: z.string(),
  findings: z.array(FindingSchema),
  suggestedActions: z.array(z.unknown()),
});

export function sanitizeSuggestions(
  raw: unknown,
  state: CortexState,
): CopilotAnalysisResponse | null {
  let candidate: unknown = raw;
  if (typeof raw === 'string') {
    try {
      candidate = JSON.parse(raw);
    } catch {
      return null;
    }
  }

  const parsed = RawCopilotResponseSchema.safeParse(candidate);
  if (!parsed.success) {
    return null;
  }

  const sanitizedActions: CopilotActionSuggestion[] = [];
  for (const item of parsed.data.suggestedActions) {
    const itemResult = RawSuggestionSchema.safeParse(item);
    if (!itemResult.success) {
      continue;
    }
    const { actionType, targetId, id, label, description, estimatedGain } =
      itemResult.data;

    if (!isAllowedActionType(actionType)) {
      continue;
    }

    const validation = validateAction(actionType, targetId, state);
    if (!validation.ok) {
      continue;
    }

    sanitizedActions.push({
      id,
      label,
      description,
      actionType,
      ...(targetId !== undefined ? { targetId } : {}),
      estimatedGain,
    });
  }

  return {
    summary: parsed.data.summary,
    primaryCause: parsed.data.primaryCause,
    secondaryCause: parsed.data.secondaryCause,
    confidencePct: Math.min(100, Math.max(0, Math.round(parsed.data.confidencePct))),
    potentialImprovement: parsed.data.potentialImprovement,
    findings: parsed.data.findings,
    suggestedActions: sanitizedActions,
  };
}
