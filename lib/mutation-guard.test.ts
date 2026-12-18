import test from 'node:test';
import assert from 'node:assert/strict';
import {
  bearerTokenFrom,
  clientIpFrom,
  configureMutationRateLimit,
  guardMutation,
  isApiTokenValid,
} from './mutation-guard';

function makeRequest(
  url: string,
  init: { headers?: Record<string, string> } = {},
): Request {
  return new Request(url, {
    method: 'POST',
    headers: init.headers,
  });
}

test('guardMutation is a no-op when CORTEX_API_TOKEN is unset (dev mode)', () => {
  const previous = process.env.CORTEX_API_TOKEN;
  delete process.env.CORTEX_API_TOKEN;
  configureMutationRateLimit({ capacity: 100, refillPerMinute: 100 });
  try {
    assert.equal(guardMutation(makeRequest('http://x/api/actions')), null);
    assert.equal(isApiTokenValid(makeRequest('http://x/api/actions')), true);
  } finally {
    if (previous !== undefined) process.env.CORTEX_API_TOKEN = previous;
  }
});

test('missing or invalid bearer token returns 401', () => {
  const previous = process.env.CORTEX_API_TOKEN;
  process.env.CORTEX_API_TOKEN = 'secret-token';
  try {
    const noHeader = guardMutation(makeRequest('http://x/api/actions'));
    assert.ok(noHeader);
    assert.equal(noHeader.status, 401);

    const wrongHeader = guardMutation(
      makeRequest('http://x/api/actions', {
        headers: { authorization: 'Bearer wrong' },
      }),
    );
    assert.ok(wrongHeader);
    assert.equal(wrongHeader.status, 401);

    assert.equal(
      isApiTokenValid(
        makeRequest('http://x/api/actions', {
          headers: { authorization: 'Bearer secret-token' },
        }),
      ),
      true,
    );
  } finally {
    if (previous !== undefined) process.env.CORTEX_API_TOKEN = previous;
    else delete process.env.CORTEX_API_TOKEN;
  }
});

test('bearerTokenFrom accepts the Authorization header and the loopback query param', () => {
  assert.equal(
    bearerTokenFrom(
      makeRequest('http://x/api/actions', {
        headers: { authorization: 'Bearer abc' },
      }),
    ),
    'abc',
  );
  assert.equal(
    bearerTokenFrom(new Request('http://x/api/actions?token=abc', { method: 'POST' })),
    'abc',
  );
  assert.equal(
    bearerTokenFrom(
      makeRequest('http://x/api/actions', {
        headers: { authorization: 'Basic dXNlcjpwdw==' },
      }),
    ),
    '',
  );
});

test('clientIpFrom uses the LAST x-forwarded-for segment (trusted proxy edge), never x-real-ip', () => {
  assert.equal(
    clientIpFrom(
      makeRequest('http://x/api/actions', {
        headers: { 'x-forwarded-for': '203.0.113.9, 10.0.0.1' },
      }),
    ),
    '10.0.0.1',
  );
  assert.equal(
    clientIpFrom(
      makeRequest('http://x/api/actions', { headers: { 'x-forwarded-for': '198.51.100.7' } }),
    ),
    '198.51.100.7',
  );
  // Spoofed client-supplied XFF with no trusted append collapses to the
  // single (untrusted) segment — still a stable per-client key.
  assert.equal(
    clientIpFrom(
      makeRequest('http://x/api/actions', {
        headers: { 'x-forwarded-for': 'spoofed-a, spoofed-b' },
      }),
    ),
    'spoofed-b',
  );
  // x-real-ip alone is NOT a bucket key: managed gateways may put
  // per-request internal values there, silently disabling rate limiting.
  assert.equal(
    clientIpFrom(
      makeRequest('http://x/api/actions', { headers: { 'x-real-ip': '10.1.2.3' } }),
    ),
    'anonymous',
  );
  assert.equal(clientIpFrom(makeRequest('http://x/api/actions')), 'anonymous');
});

test('per-IP token bucket returns 429 with Retry-After once the burst is spent', () => {
  const previous = process.env.CORTEX_API_TOKEN;
  process.env.CORTEX_API_TOKEN = 'secret-token';
  // Fresh tiny limiter for a deterministic test: 2 tokens, 2/min refill.
  configureMutationRateLimit({ capacity: 2, refillPerMinute: 2 });
  try {
    const headers = {
      authorization: 'Bearer secret-token',
      'x-forwarded-for': '192.0.2.10',
    };
    assert.equal(guardMutation(makeRequest('http://x/api/actions', { headers })), null);
    assert.equal(guardMutation(makeRequest('http://x/api/actions', { headers })), null);
    const limited = guardMutation(makeRequest('http://x/api/actions', { headers }));
    assert.ok(limited);
    assert.equal(limited.status, 429);
    assert.ok(Number(limited.headers.get('retry-after')) >= 1);

    // A different IP is NOT affected — the limit is per client address.
    const otherIp = {
      authorization: 'Bearer secret-token',
      'x-forwarded-for': '192.0.2.11',
    };
    assert.equal(guardMutation(makeRequest('http://x/api/actions', { headers: otherIp })), null);
  } finally {
    if (previous !== undefined) process.env.CORTEX_API_TOKEN = previous;
    else delete process.env.CORTEX_API_TOKEN;
    // Restore the production limiter for any later test in this process.
    configureMutationRateLimit({ capacity: 6, refillPerMinute: 6 });
  }
});

test('cloud profile without a configured token refuses mutations honestly (503)', () => {
  const previousToken = process.env.CORTEX_API_TOKEN;
  const previousVercel = process.env.VERCEL;
  const previousProfile = process.env.CORTEX_PROFILE;
  try {
    delete process.env.CORTEX_API_TOKEN;
    delete process.env.VERCEL;
    configureMutationRateLimit({ capacity: 100, refillPerMinute: 100 });

    // Explicit cloud profile (shared hosting, e.g. ZCode Sites): 503.
    process.env.CORTEX_PROFILE = 'cloud';
    const viaProfile = guardMutation(makeRequest('http://x/api/actions'));
    assert.ok(viaProfile);
    assert.equal(viaProfile.status, 503);

    // Managed host auto-detection (Vercel): 503 without any profile env.
    delete process.env.CORTEX_PROFILE;
    process.env.VERCEL = '1';
    const viaVercel = guardMutation(makeRequest('http://x/api/actions'));
    assert.ok(viaVercel);
    assert.equal(viaVercel.status, 503);

    // With a token configured, the normal 401 path applies.
    process.env.CORTEX_API_TOKEN = 'secret-token';
    const unauthorized = guardMutation(makeRequest('http://x/api/actions'));
    assert.ok(unauthorized);
    assert.equal(unauthorized.status, 401);
  } finally {
    if (previousToken !== undefined) process.env.CORTEX_API_TOKEN = previousToken;
    else delete process.env.CORTEX_API_TOKEN;
    if (previousVercel !== undefined) process.env.VERCEL = previousVercel;
    else delete process.env.VERCEL;
    if (previousProfile !== undefined) process.env.CORTEX_PROFILE = previousProfile;
    else delete process.env.CORTEX_PROFILE;
    configureMutationRateLimit({ capacity: 6, refillPerMinute: 6 });
  }
});
