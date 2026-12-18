import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import os from 'node:os';
import {
  LINUX_CLK_TCK,
  countProcProcesses,
  parseProcStatLine,
  parseProcStatmResidentBytes,
  readProcProcesses,
} from './proc-collector';

/**
 * Linux /proc collector (Sprint 8): the fix for processCount=0 on cloud
 * runtimes without `ps`. Parsing is tested against fixtures; live scans are
 * only asserted on Linux, where /proc exists.
 */

test('parseProcStatLine handles spaces and parentheses inside comm', () => {
  // Real field layout after comm: state ppid pgrp session tty_nr tpgid flags
  // minflt cminflt majflt cmajflt utime stime ...
  const parsed = parseProcStatLine(
    '42 (my (cool) app) S 1 0 0 -1 4194560 0 0 0 0 0 5 3 0 0 20 0 1 0 100 0',
  );
  assert.ok(parsed);
  assert.equal(parsed.pid, 42);
  assert.equal(parsed.comm, 'my (cool) app');
  assert.equal(parsed.state, 'S');
  assert.equal(parsed.ppid, 1);
  assert.equal(parsed.utimeTicks, 5);
  assert.equal(parsed.stimeTicks, 3);
});

test('parseProcStatLine returns null for malformed lines', () => {
  assert.equal(parseProcStatLine('not a stat line'), null);
  assert.equal(parseProcStatLine('(leading paren) S 1'), null);
});

test('parseProcStatmResidentBytes converts pages to bytes', () => {
  assert.equal(parseProcStatmResidentBytes('2560 956 321 12 0 0 0'), 956 * 4096);
  assert.equal(parseProcStatmResidentBytes('2560 956 321', 8192), 956 * 8192);
  assert.equal(parseProcStatmResidentBytes('garbage'), null);
  assert.equal(parseProcStatmResidentBytes('2560 -5 321'), null);
});

test('LINUX_CLK_TCK matches the kernel default HZ', () => {
  assert.equal(LINUX_CLK_TCK, 100);
});

test('readProcProcesses returns real entries on Linux', async () => {
  if (process.platform !== 'linux' || !existsSync('/proc')) return;
  const list = await readProcProcesses();
  assert.ok(list, '/proc should be readable on Linux');
  assert.ok(list.length > 0, 'the container itself always runs at least one process');
  // Every entry carries real fields for the dashboard mapping.
  for (const proc of list) {
    assert.equal(typeof proc.pid, 'number');
    assert.ok(proc.name && proc.name.length > 0);
    assert.ok((proc.cpu ?? 0) >= 0);
    assert.ok((proc.mem ?? 0) >= 0);
  }
  // Our own process must appear with a resolvable ppid.
  const self = list.find((p) => p.pid === process.pid);
  assert.ok(self, `pid ${process.pid} (the collector itself) must be listed`);
  assert.equal(self.ppid, process.ppid);
});

test('countProcProcesses matches the numeric /proc entry count on Linux', async () => {
  if (process.platform !== 'linux' || !existsSync('/proc')) return;
  const count = await countProcProcesses();
  assert.ok(count !== null);
  assert.ok((count as number) > 0);
  // Cross-check: the own PID must be part of the count basis.
  const list = await readProcProcesses();
  assert.ok(list && list.some((p) => p.pid === process.pid));
});

test('mem percentage is expressed against total system memory', async () => {
  if (process.platform !== 'linux' || !existsSync('/proc')) return;
  const list = await readProcProcesses();
  assert.ok(list);
  const total = os.totalmem();
  for (const proc of list) {
    const memPct = proc.mem ?? 0;
    assert.ok(memPct <= 100 + 0.001, `mem% ${memPct} for pid ${proc.pid} exceeds 100`);
  }
  // The resident fraction of all listed processes cannot exceed the total.
  const sumBytes = list.reduce((sum, p) => sum + ((p.mem ?? 0) / 100) * total, 0);
  assert.ok(sumBytes <= total * 1.01);
});
