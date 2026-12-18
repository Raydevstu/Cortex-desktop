import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { executeAction, resetExecutorForTests } from '../exec/executor';
import {
  CLOUD_MAX_RISK_TIER,
  cloudProfile,
  isCloudProfile,
  isManagedCloud,
  isTierBlockedInCloud,
} from './cloud-profile';

/**
 * Cloud profile (Sprint 8): T2/T3/T4 execution must be impossible no matter
 * what the request carries — while dry-run plans stay available.
 */

const dataDir = mkdtempSync(path.join(os.tmpdir(), 'cortex-cloud-test-'));
const workDir = mkdtempSync(path.join(os.tmpdir(), 'cortex-cloud-work-'));

test.before(() => {
  process.env.CORTEX_DATA_DIR = dataDir;
  process.env.CORTEX_PROFILE = 'cloud';
  resetExecutorForTests();
});

test.after(() => {
  delete process.env.CORTEX_PROFILE;
  delete process.env.CORTEX_CLOUD;
  delete process.env.CORTEX_DATA_DIR;
  rmSync(dataDir, { recursive: true, force: true });
  rmSync(workDir, { recursive: true, force: true });
});

test('cloud profile is enabled by CORTEX_PROFILE=cloud or CORTEX_CLOUD=1', () => {
  assert.equal(isCloudProfile(), true);
  assert.deepEqual(cloudProfile(), { enabled: true, maxRiskTier: CLOUD_MAX_RISK_TIER });
  assert.equal(CLOUD_MAX_RISK_TIER, 1);

  const previousProfile = process.env.CORTEX_PROFILE;
  delete process.env.CORTEX_PROFILE;
  process.env.CORTEX_CLOUD = '1';
  assert.equal(isCloudProfile(), true);
  process.env.CORTEX_CLOUD = 'true';
  assert.equal(isCloudProfile(), true);
  process.env.CORTEX_CLOUD = '0';
  assert.equal(isCloudProfile(), false);
  process.env.CORTEX_PROFILE = 'desktop';
  assert.equal(isCloudProfile(), false);
  process.env.CORTEX_PROFILE = previousProfile;
  delete process.env.CORTEX_CLOUD;
});

test('isTierBlockedInCloud blocks tiers above 1 only when the profile is on', () => {
  assert.equal(isTierBlockedInCloud(0), false);
  assert.equal(isTierBlockedInCloud(1), false);
  assert.equal(isTierBlockedInCloud(2), true);
  assert.equal(isTierBlockedInCloud(3), true);
  assert.equal(isTierBlockedInCloud(4), true);
});

test('T2 execution is REFUSED in the cloud profile even with an approval token', async () => {
  // fs.emptyTrash is T2 (hard delete): in the cloud it must never run.
  const response = await executeAction({
    type: 'fs.emptyTrash',
    approvalToken: 'anything-the-caller-forwards',
  });
  assert.equal(response.status, 'refused');
  assert.match(response.reason ?? '', /cloud profile/i);
  assert.equal(response.riskTier, 2);
  // The plan is still attached: the protocol stays demonstrable.
  assert.ok(response.plan);
});

test('planOnly dry-runs still work in the cloud profile', async () => {
  const response = await executeAction({
    type: 'fs.emptyTrash',
    planOnly: true,
  });
  assert.equal(response.status, 'plan_only');
  assert.ok(response.plan);
});

test('T1 actions remain executable in the cloud profile', async () => {
  const response = await executeAction({
    type: 'fs.mkdir',
    args: { dirPath: path.join(workDir, 'cloud-ok') },
  });
  assert.equal(response.status, 'verified');
  assert.equal(response.riskTier, 1);
});

test('T2 refusal is recorded in the hash-chained audit log', async () => {
  const { auditTail } = await import('../exec/executor');
  const tail = auditTail(10);
  const refusal = tail.find(
    (event) => event.kind === 'policy_refused' && /cloud profile/.test(event.summary ?? ''),
  );
  assert.ok(refusal, 'expected a policy_refused audit event mentioning the cloud profile');
});

test('managed cloud hosts (VERCEL) enable the cloud profile automatically', () => {
  const previousProfile = process.env.CORTEX_PROFILE;
  const previousCloud = process.env.CORTEX_CLOUD;
  const previousVercel = process.env.VERCEL;
  const previousVercelEnv = process.env.VERCEL_ENV;
  try {
    delete process.env.CORTEX_PROFILE;
    delete process.env.CORTEX_CLOUD;
    delete process.env.VERCEL;
    delete process.env.VERCEL_ENV;
    assert.equal(isManagedCloud(), false);
    assert.equal(isCloudProfile(), false);

    process.env.VERCEL = '1';
    assert.equal(isManagedCloud(), true);
    assert.equal(isCloudProfile(), true);
    delete process.env.VERCEL;

    process.env.VERCEL_ENV = 'production';
    assert.equal(isCloudProfile(), true);
    process.env.VERCEL_ENV = 'preview';
    assert.equal(isCloudProfile(), true);
    delete process.env.VERCEL_ENV;

    // An explicit "desktop" profile cannot opt a managed host out: the
    // shared-container floor applies no matter what the env requests.
    process.env.VERCEL = '1';
    process.env.CORTEX_PROFILE = 'desktop';
    assert.equal(isCloudProfile(), true);
  } finally {
    if (previousProfile !== undefined) process.env.CORTEX_PROFILE = previousProfile;
    else delete process.env.CORTEX_PROFILE;
    if (previousCloud !== undefined) process.env.CORTEX_CLOUD = previousCloud;
    else delete process.env.CORTEX_CLOUD;
    if (previousVercel !== undefined) process.env.VERCEL = previousVercel;
    else delete process.env.VERCEL;
    if (previousVercelEnv !== undefined) process.env.VERCEL_ENV = previousVercelEnv;
    else delete process.env.VERCEL_ENV;
  }
});
