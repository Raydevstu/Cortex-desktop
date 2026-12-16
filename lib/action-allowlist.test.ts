import test from 'node:test';
import assert from 'node:assert/strict';
import { createInitialCortexState, disableStartupApp } from './cortex-engine';
import { claimExecutedActionId, validateAction } from './action-allowlist';

test('validateAction rejects unknown actionType', () => {
  const state = createInitialCortexState();
  const res = validateAction('reboot_system', undefined, state);
  assert.equal(res.ok, false);
});

test('validateAction rejects valid actionType with bogus targetId', () => {
  const state = createInitialCortexState();
  const procRes = validateAction('optimize_process', 'bogus-proc', state);
  assert.equal(procRes.ok, false);

  const startupRes = validateAction('disable_startup', 'bogus-startup', state);
  assert.equal(startupRes.ok, false);

  const storageRes = validateAction('clean_storage', 'bogus-candidate', state);
  assert.equal(storageRes.ok, false);

  const validRes = validateAction('optimize_process', 'chrome', state);
  assert.equal(validRes.ok, true);
});

test('disableStartupApp is idempotent and returns identical state reference on second call', () => {
  const initial = createInitialCortexState();
  const disabledOnce = disableStartupApp(initial, 'su-steam');
  assert.notEqual(disabledOnce, initial);
  assert.equal(
    disabledOnce.startupApps.find((a) => a.id === 'su-steam')?.enabled,
    false,
  );

  const disabledTwice = disableStartupApp(disabledOnce, 'su-steam');
  assert.equal(disabledTwice, disabledOnce);
});

test('claimExecutedActionId prevents duplicate execution of an already-executed action id', () => {
  const first = claimExecutedActionId([], 'act-1');
  assert.equal(first.allowed, true);
  assert.deepEqual(first.nextExecutedIds, ['act-1']);

  const duplicate = claimExecutedActionId(first.nextExecutedIds, 'act-1');
  assert.equal(duplicate.allowed, false);
  assert.deepEqual(duplicate.nextExecutedIds, ['act-1']);
});
