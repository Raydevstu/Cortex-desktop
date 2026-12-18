import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { collectOsEvents } from './eventlog';

/**
 * Sprint 1 event-log collector — OS-level assertions only.
 *
 * Every returned message must be a real substring of the real file on disk
 * that the event claims to come from.
 */

const fixtureFile = path.join(os.tmpdir(), `cortex-test-syslog-${process.pid}.log`);
const previousEnv = process.env.CORTEX_EVENTLOG_FILE;

const FIXTURE_LINES = [
  'Dec 18 06:01:01 host-a systemd[1]: Starting Daily apt upgrade...',
  'Dec 18 06:01:05 host-a kernel: ata1.00: failed command: READ FPDMA QUEUED',
  'Dec 18 06:02:00 host-a NetworkManager[812]: <warn> device eth0 disappeared',
  'not a syslog line at all',
];

test.before(() => {
  rmSync(fixtureFile, { force: true });
  writeFileSync(fixtureFile, `${FIXTURE_LINES.join('\n')}\n`);
  process.env.CORTEX_EVENTLOG_FILE = fixtureFile;
});

test.after(() => {
  if (previousEnv === undefined) delete process.env.CORTEX_EVENTLOG_FILE;
  else process.env.CORTEX_EVENTLOG_FILE = previousEnv;
  rmSync(fixtureFile, { force: true });
});

test('event log returns events whose messages are real substrings of the source file', async () => {
  const { items, coverage } = await collectOsEvents();
  assert.ok(items.length >= 3, `expected at least 3 events, got ${items.length}`);
  const diskContent = readFileSync(fixtureFile, 'utf8');
  for (const item of items) {
    // The message is whitespace-compacted, so compare on a stable prefix.
    const rawPrefix = item.message.split(' ').slice(0, 4).join(' ');
    assert.ok(diskContent.includes(rawPrefix), `message must exist on disk: ${item.message}`);
    assert.equal(item.source, fixtureFile);
  }
  assert.ok(coverage.measured.some((m) => m.includes(fixtureFile)));
});

test('event log classifies levels from the real line content', async () => {
  const { items } = await collectOsEvents();
  const failed = items.find((i) => i.message.includes('failed command'));
  assert.ok(failed, 'expected the kernel failure line');
  assert.equal(failed!.level, 'error');
  const warn = items.find((i) => i.message.includes('NetworkManager'));
  assert.ok(warn, 'expected the NetworkManager warn line');
  assert.equal(warn!.level, 'warn');
});

test('event log syslog timestamps parse to ISO or are honestly null', async () => {
  const { items } = await collectOsEvents();
  for (const item of items) {
    if (item.timestampIso === null) continue;
    const t = new Date(item.timestampIso).getTime();
    assert.ok(!Number.isNaN(t), `timestamp must parse: ${item.timestampIso}`);
  }
  // The non-syslog line should produce at least one null timestamp.
  assert.ok(items.some((i) => i.timestampIso === null));
});

test('event log ids are unique within a collection', async () => {
  const { items } = await collectOsEvents();
  const ids = new Set(items.map((i) => i.id));
  assert.equal(ids.size, items.length);
});
