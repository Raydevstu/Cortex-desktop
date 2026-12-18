import { randomUUID } from 'node:crypto';
import { GoogleGenAI } from '@google/genai';
import { NextRequest, NextResponse } from 'next/server';
import { createInitialCortexState } from '@/lib/cortex-engine';
import { guardMutation } from '@/lib/mutation-guard';
import {
  createRateLimiter,
  sanitizeSuggestions,
  validateCopilotRequest,
} from '@/lib/copilot-guard';

const UPSTREAM_TIMEOUT_MS = 20_000;

const copilotSchema = {
  type: 'object',
  properties: {
    summary: {
      type: 'string',
      description: 'Concise 1-2 sentence executive diagnosis of the user PC state.',
    },
    primaryCause: {
      type: 'string',
      description: 'Primary root cause identified from telemetry (e.g., Chrome Memory Pressure).',
    },
    secondaryCause: {
      type: 'string',
      description: 'Secondary contributing factor (e.g., 4 Enabled Startup Apps).',
    },
    confidencePct: {
      type: 'integer',
      description: 'Diagnostic confidence percentage between 70 and 99.',
    },
    potentialImprovement: {
      type: 'string',
      description: 'Expected measurable gain (e.g., 3.5 GB RAM + 18s boot).',
    },
    findings: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          component: { type: 'string' },
          usage: { type: 'string' },
          detail: { type: 'string' },
        },
        required: ['component', 'usage', 'detail'],
      },
    },
    suggestedActions: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          id: { type: 'string' },
          label: { type: 'string' },
          description: { type: 'string' },
          actionType: {
            type: 'string',
            description:
              'One of: optimize_all, optimize_process, clean_storage, organize_desktop, disable_startup',
          },
          targetId: {
            type: 'string',
            description:
              'Optional process id (chrome, vscode, teams, discord, search) or startup app id (su-steam, su-adobe, su-teams, su-discord).',
          },
          estimatedGain: { type: 'string' },
        },
        required: ['id', 'label', 'description', 'actionType', 'estimatedGain'],
      },
    },
  },
  required: [
    'summary',
    'primaryCause',
    'secondaryCause',
    'confidencePct',
    'potentialImprovement',
    'findings',
    'suggestedActions',
  ],
};

const rateLimiter = createRateLimiter({ capacity: 10, refillPerMinute: 10 });

function getClientIp(req: NextRequest): string {
  const forwarded = req.headers.get('x-forwarded-for');
  if (forwarded) {
    const first = forwarded.split(',')[0]?.trim();
    if (first) return first;
  }
  return req.headers.get('x-real-ip')?.trim() || 'anonymous';
}

function errorResponse(
  status: number,
  code: string,
  message: string,
  headers?: HeadersInit,
) {
  return NextResponse.json(
    { error: { code, message } },
    { status, headers },
  );
}

export async function POST(req: NextRequest) {
  const requestId = randomUUID();

  // Mutating route: bearer token first (401 on missing/invalid). The route
  // then applies its own per-IP token bucket below, so the shared mutation
  // limiter is skipped here to avoid double-counting one request.
  const blocked = guardMutation(req, { rateLimit: false });
  if (blocked) {
    return errorResponse(
      401,
      'UNAUTHORIZED',
      'Missing or invalid API token. Provide Authorization: Bearer <CORTEX_API_TOKEN>.',
    );
  }

  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey) {
    return errorResponse(
      503,
      'NOT_CONFIGURED',
      'GEMINI_API_KEY is not configured. Add it in Settings > Secrets to enable Gemini Copilot diagnostics.',
    );
  }

  const rateResult = rateLimiter.consume(getClientIp(req));
  if (!rateResult.allowed) {
    return errorResponse(
      429,
      'RATE_LIMITED',
      'Too many Copilot requests. Please wait before trying again.',
      { 'Retry-After': String(rateResult.retryAfterSeconds) },
    );
  }

  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return errorResponse(400, 'INVALID_REQUEST', 'Request body must be valid JSON.');
  }

  const validation = validateCopilotRequest(body);
  if (!validation.ok) {
    return errorResponse(validation.status, validation.code, validation.message);
  }

  const ai = new GoogleGenAI({
    apiKey,
    httpOptions: { headers: { 'User-Agent': 'aistudio-build' } },
  });

  const systemInstruction = `You are CortexOS Copilot, a Tier-1 AI Desktop Operating Layer ("Jarvis for Windows").
Analyze the provided simulated telemetry snapshot from a demo environment and answer the operator's question or natural-language command with crisp, accurate engineering precision.
Only cite numbers, process IDs, startup app IDs, and storage values present in the snapshot.
Valid actionType values for suggestedActions are strictly:
- "optimize_all" (optimizes all high-impact processes and memory leaks)
- "optimize_process" (with targetId from snapshot processes, e.g. "chrome", "vscode", "teams", "discord", "search")
- "clean_storage" (executes smart cleanup of temp/cache/duplicates)
- "organize_desktop" (sorts scattered desktop files into clean folders)
- "disable_startup" (with targetId from snapshot startup apps, e.g. "su-steam", "su-adobe", "su-teams", "su-discord")
Provide 1 to 3 high-leverage suggestedActions directly relevant to the user's request.`;

  const promptInput = `Operator Request: ${validation.question}

Simulated System Telemetry Snapshot (JSON):
${JSON.stringify(validation.snapshot ?? {}, null, 2)}`;

  const controller = new AbortController();
  const timeoutTimer = setTimeout(() => {
    controller.abort();
  }, UPSTREAM_TIMEOUT_MS);

  try {
    const interaction = await ai.interactions.create(
      {
        model: 'gemini-3.5-flash-lite',
        input: promptInput,
        system_instruction: systemInstruction,
        response_format: {
          type: 'text',
          mime_type: 'application/json',
          schema: copilotSchema,
        },
        store: false,
      },
      {
        signal: controller.signal,
        timeout_ms: UPSTREAM_TIMEOUT_MS,
      },
    );

    const rawText = interaction.output_text?.trim();
    if (!rawText) {
      console.error('[copilot]', { requestId, reason: 'empty_output_text' });
      return errorResponse(
        502,
        'UPSTREAM_ERROR',
        'Copilot returned an invalid response. Please retry.',
      );
    }

    const sanitized = sanitizeSuggestions(rawText, createInitialCortexState());
    if (!sanitized) {
      console.error('[copilot]', { requestId, reason: 'invalid_schema_response' });
      return errorResponse(
        502,
        'UPSTREAM_ERROR',
        'Copilot returned an invalid response format. Please retry.',
      );
    }

    return NextResponse.json({ analysis: sanitized });
  } catch (err) {
    const isTimeout =
      controller.signal.aborted ||
      (err instanceof Error &&
        (err.name === 'AbortError' || err.name === 'ContinuationInterruptedError'));

    console.error('[copilot]', { requestId, isTimeout, err });

    if (isTimeout) {
      return errorResponse(
        504,
        'UPSTREAM_TIMEOUT',
        'Copilot diagnosis timed out. Please retry.',
      );
    }

    return errorResponse(
      502,
      'UPSTREAM_ERROR',
      'Unable to complete Copilot diagnosis right now.',
    );
  } finally {
    clearTimeout(timeoutTimer);
  }
}
