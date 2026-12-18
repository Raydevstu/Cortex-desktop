import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { collectStartupItems } from './startup';

/**
 * Sprint 1 startup collector — OS-level assertions only.
 *
 * The fixture directory is a REAL directory on disk with REAL .desktop
 * files; assertions cross-check the collector output against what the
 * filesystem actually contains (readdirSync), never against store state.
 */

const fixtureDir = path.join(os.tmpdir(), `cortex-test-autostart-${process.pid}`);
const previousEnv = process.env.CORTEX_AUTOSTART_DIR;

test.before(() => {
  rmSync(fixtureDir, { recursive: true, force: true });
  mkdirSync(fixtureDir, { recursive: true });
  writeFileSync(
    path.join(fixtureDir, 'com.example.enabled.desktop'),
    [
      '[Desktop Entry]',
      'Type=Application',
      'Name=Example Enabled App',
      'Exec=/usr/bin/example-enabled --flag',
      'X-GNOME-Autostart-enabled=true',
    ].join('\n'),
  );
  writeFileSync(
    path.join(fixtureDir, 'com.example.disabled.desktop'),
    [
      '[Desktop Entry]',
      'Type=Application',
      'Name=Example Disabled App',
      'Exec=/usr/bin/example-disabled',
      'X-GNOME-Autostart-enabled=false',
    ].join('\n'),
  );
  writeFileSync(
    path.join(fixtureDir, 'com.example.hidden.desktop'),
    [
      '[Desktop Entry]',
      'Type=Application',
      'Name=Example Hidden App',
      'Exec=/usr/bin/example-hidden',
      'Hidden=true',
    ].join('\n'),
  );
  process.env.CORTEX_AUTOSTART_DIR = fixtureDir;
});

test.after(() => {
  if (previousEnv === undefined) delete process.env.CORTEX_AUTOSTART_DIR;
  else process.env.CORTEX_AUTOSTART_DIR = previousEnv;
  rmSync(fixtureDir, { recursive: true, force: true });
});

test('startup collector returns exactly the non-hidden entries that exist in the fixture directory', async () => {
  const { items } = await collectStartupItems();
  const enabledFiles = readdirSync(fixtureDir).filter(
    (f) => f.endsWith('.desktop') && f !== 'com.example.hidden.desktop',
  );
  assert.equal(items.length, enabledFiles.length);
  assert.deepEqual(
    items.map((i) => i.name).sort(),
    ['Example Disabled App', 'Example Enabled App'],
  );
});

test('startup collector parses the Name= and enabled flag from the real file contents', async () => {
  const { items } = await collectStartupItems();
  const enabled = items.find((i) => i.name === 'Example Enabled App');
  assert.ok(enabled, 'expected the enabled fixture entry');
  assert.equal(enabled!.enabled, true);
  assert.equal(enabled!.impact, 'Moderate');
  assert.ok(enabled!.recommendation.includes(fixtureDir));
  assert.ok(enabled!.recommendation.includes('/usr/bin/example-enabled'));

  const disabled = items.find((i) => i.name === 'Example Disabled App');
  assert.ok(disabled, 'expected the disabled fixture entry');
  assert.equal(disabled!.enabled, false);
  assert.equal(disabled!.impact, 'Low');
});

test('startup ids are deterministic across separate collections (no randomness)', async () => {
  const first = await collectStartupItems();
  const second = await collectStartupItems();
  assert.deepEqual(
    first.items.map((i) => i.id),
    second.items.map((i) => i.id),
  );
});

test('startup honesty contract: unmeasured boot cost is declared, not fabricated', async () => {
  const { items, coverage } = await collectStartupItems();
  for (const item of items) {
    assert.equal(item.bootDelaySec, 0);
    assert.equal(item.decisionConfidencePct, 100);
  }
  assert.ok(coverage.unavailable.some((u) => u.includes('bootDelaySec')));
  assert.ok(coverage.notes.some((n) => n.includes('enablement status')));
});
