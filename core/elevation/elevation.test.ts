import test from 'node:test';
import assert from 'node:assert/strict';
import { rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { attachForTests, call, detachForTests, elevationStatus } from './client';
import { startHelperServer } from './server';
import {
  HELPER_METHODS,
  generateSharedSecret,
  signEnvelope,
  signResponse,
  verifyRequestMac,
  verifyResponseMac,
  type ElevRequest,
} from './protocol';

/**
 * Sprint 3 elevation protocol + helper — REAL socket tests.
 *
 * On Linux the helper runs over a Unix domain socket; the HMAC handshake,
 * sequence discipline, whitelist enforcement, and audit logging are all
 * exercised for real. Windows-only methods honestly refuse here; the UAC
 * launch path and registry/service effects need Windows verification
 * (documented in IMPLEMENTATION-STATUS.md).
 */

const dataDir = path.join(os.tmpdir(), `cortex-elev-test-${process.pid}`);

test.after(() => {
  detachForTests();
  rmSync(dataDir, { recursive: true, force: true });
});

test('protocol: request HMAC roundtrip detects tampering', () => {
  const secret = generateSharedSecret();
  const body = { v: 1 as const, seq: 1, nonce: 'aabb', method: 'elevation.ping', argsJson: '{}' };
  const request: ElevRequest = { ...body, mac: signEnvelope(body, secret) };

  assert.equal(verifyRequestMac(request, secret), true);

  const tampered: ElevRequest = { ...request, argsJson: '{"evil":true}' };
  assert.equal(verifyRequestMac(tampered, secret), false, 'body change must break the MAC');

  const wrongSecret = generateSharedSecret();
  assert.equal(verifyRequestMac(request, wrongSecret), false, 'foreign secret must fail');
});

test('protocol: response HMAC roundtrip', () => {
  const secret = generateSharedSecret();
  const body = { v: 1 as const, seq: 7, ok: true, resultJson: '{"pong":true}' };
  const mac = signResponse(body, secret);
  assert.equal(verifyResponseMac({ ...body, mac }, secret), true);
  assert.equal(verifyResponseMac({ ...body, mac, seq: 8 }, secret), false);
});

test('elevation status is honest per platform', () => {
  const status = elevationStatus();
  if (process.platform === 'win32') {
    assert.equal(status.available, true);
  } else {
    assert.equal(status.available, false);
    assert.ok(status.reason.includes('honest refusal'));
  }
});

test('helper: signed ping round-trips over a real socket; Windows methods refuse honestly', async () => {
  const secretHex = generateSharedSecret().toString('hex');
  const server = await startHelperServer({ secretHex, dataDir, pipeName: 'cortex-test-elev' });
  try {
    assert.equal(server.transport, 'unix', 'on Linux the helper must serve over a UDS');
    attachForTests(server.address, secretHex);

    const ping = await call('elevation.ping', {});
    assert.equal(ping.ok, true, ping.error);
    assert.deepEqual(ping.result, { pong: true, platform: process.platform, elevated: true });

    if (process.platform !== 'win32') {
      const registry = await call('startup.registryBackup', {
        hive: 'HKCU',
        valueName: 'SomeApp',
        command: 'C:\\SomeApp.exe',
      });
      assert.equal(registry.ok, false);
      assert.ok(registry.error?.includes('Windows-only'));
    }
  } finally {
    await server.close();
    detachForTests();
  }
});

test('helper: unwhitelisted methods are refused before dispatch', async () => {
  const secretHex = generateSharedSecret().toString('hex');
  const server = await startHelperServer({ secretHex, dataDir, pipeName: 'cortex-test-elev2' });
  try {
    attachForTests(server.address, secretHex);
    const response = await call('os.formatC', { quick: true });
    assert.equal(response.ok, false);
    assert.ok(response.error?.includes('unwhitelisted'));
    assert.equal(HELPER_METHODS.includes('os.formatC' as never), false);
  } finally {
    await server.close();
    detachForTests();
  }
});

test('helper: a foreign-secret request is refused by the server (bad MAC path)', async () => {
  const secretHex = generateSharedSecret().toString('hex');
  const attackerSecret = generateSharedSecret();
  const server = await startHelperServer({ secretHex, dataDir, pipeName: 'cortex-test-elev3' });
  try {
    // Hand-craft a request signed with the WRONG secret.
    const body = { v: 1 as const, seq: 1, nonce: 'x', method: 'elevation.ping', argsJson: '{}' };
    const request: ElevRequest = { ...body, mac: signEnvelope(body, attackerSecret) };
    const { connect } = await import('node:net');
    const socket = connect(server.address);
    await new Promise<void>((resolve) => socket.once('connect', resolve));
    socket.write(`${JSON.stringify(request)}\n`);
    const reply = await new Promise<string>((resolve) => {
      let buffer = '';
      socket.on('data', (chunk: Buffer) => {
        buffer += chunk.toString('utf8');
        const idx = buffer.indexOf('\n');
        if (idx !== -1) resolve(buffer.slice(0, idx));
      });
    });
    socket.destroy();
    assert.ok(reply.includes('bad mac'), `expected a bad-mac refusal, got: ${reply}`);
  } finally {
    await server.close();
    detachForTests();
  }
});

test('helper: audit events record helper dispatches on disk', async () => {
  const secretHex = generateSharedSecret().toString('hex');
  const server = await startHelperServer({ secretHex, dataDir, pipeName: 'cortex-test-elev4' });
  try {
    attachForTests(server.address, secretHex);
    await call('elevation.ping', {});
    const { AuditEventLog } = await import('../audit/event-log');
    const log = new AuditEventLog(dataDir);
    const events = log.tail(50);
    const helperEvents = events.filter((e) => e.actionType.startsWith('elevation:'));
    assert.ok(helperEvents.length >= 2, 'executed + verified events must be logged');
    assert.ok(helperEvents.some((e) => e.kind === 'executed'));
    assert.ok(helperEvents.some((e) => e.kind === 'verified'));
  } finally {
    await server.close();
    detachForTests();
  }
});
