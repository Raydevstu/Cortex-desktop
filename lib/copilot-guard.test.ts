import test from 'node:test';
import assert from 'node:assert/strict';
import { createInitialCortexState } from './cortex-engine';
import {
  MAX_QUESTION_LENGTH,
  MAX_SNAPSHOT_BYTES,
  createRateLimiter,
  sanitizeSuggestions,
  validateCopilotRequest,
} from './copilot-guard';

test('validateCopilotRequest rejects empty or whitespace-only questions', () => {
  const emptyRes = validateCopilotRequest({ question: '   ', snapshot: {} });
  assert.equal(emptyRes.ok, false);
  if (!emptyRes.ok) {
    assert.equal(emptyRes.code, 'INVALID_REQUEST');
    assert.equal(emptyRes.status, 400);
  }
});

test('validateCopilotRequest rejects questions exceeding 2000 characters', () => {
  const longQuestion = 'a'.repeat(MAX_QUESTION_LENGTH + 1);
  const res = validateCopilotRequest({ question: longQuestion, snapshot: {} });
  assert.equal(res.ok, false);
  if (!res.ok) {
    assert.equal(res.code, 'PAYLOAD_TOO_LARGE');
    assert.equal(res.status, 413);
  }
});

test('validateCopilotRequest rejects snapshots exceeding 32KB', () => {
  const oversizedSnapshot = {
    blob: 'x'.repeat(MAX_SNAPSHOT_BYTES + 1024),
  };
  const res = validateCopilotRequest({
    question: 'Why is my PC slow?',
    snapshot: oversizedSnapshot,
  });
  assert.equal(res.ok, false);
  if (!res.ok) {
    assert.equal(res.code, 'PAYLOAD_TOO_LARGE');
    assert.equal(res.status, 413);
  }
});

test('createRateLimiter enforces burst capacity and refills over injected clock time', () => {
  let nowMs = 1_000_000;
  const limiter = createRateLimiter(
    { capacity: 10, refillPerMinute: 10 },
    () => nowMs,
  );

  for (let i = 0; i < 10; i += 1) {
    const res = limiter.consume('192.0.2.10');
    assert.equal(res.allowed, true);
    assert.equal(res.remaining, 9 - i);
  }

  const blocked = limiter.consume('192.0.2.10');
  assert.equal(blocked.allowed, false);
  assert.ok(blocked.retryAfterSeconds >= 1);

  // Advance clock by 6 seconds (1 token refilled at 10/min)
  nowMs += 6_000;
  const refilled = limiter.consume('192.0.2.10');
  assert.equal(refilled.allowed, true);
});

test('sanitizeSuggestions drops unknown actionType and unknown targetId while keeping valid actions', () => {
  const state = createInitialCortexState();
  const rawResponse = {
    summary: 'Chrome and VS Code are driving memory pressure.',
    primaryCause: 'VS Code Extension Host leak',
    secondaryCause: '22 Chrome tabs active',
    confidencePct: 92,
    potentialImprovement: '3.5 GB RAM',
    findings: [
      { component: 'VS Code', usage: '4.1 GB', detail: 'Heap climbing' },
    ],
    suggestedActions: [
      {
        id: 'act-valid-1',
        label: 'Optimize Chrome',
        description: 'Suspend idle tabs',
        actionType: 'optimize_process',
        targetId: 'chrome',
        estimatedGain: '+1.4 GB RAM',
      },
      {
        id: 'act-bad-type',
        label: 'Format Disk',
        description: 'Dangerous unknown action',
        actionType: 'format_drive',
        estimatedGain: 'N/A',
      },
      {
        id: 'act-bad-target',
        label: 'Kill Unknown Process',
        description: 'Target does not exist in state',
        actionType: 'optimize_process',
        targetId: 'nonexistent-proc',
        estimatedGain: '0 GB',
      },
      {
        id: 'act-valid-2',
        label: 'Disable Steam Startup',
        description: 'Save boot time',
        actionType: 'disable_startup',
        targetId: 'su-steam',
        estimatedGain: '-18s boot',
      },
    ],
  };

  const sanitized = sanitizeSuggestions(rawResponse, state);
  assert.ok(sanitized);
  assert.equal(sanitized.suggestedActions.length, 2);
  assert.deepEqual(
    sanitized.suggestedActions.map((a) => a.id),
    ['act-valid-1', 'act-valid-2'],
  );
});
