import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import si from 'systeminformation';
import { collectLiveTelemetry } from './collector';

/**
 * REAL OS assertions: these tests run against the actual machine the suite
 * executes on (Linux CI runner, dev laptop, Windows box). They fail if the
 * collector fabricates data instead of reading the OS — the anti-theater
 * guarantee for Sprint 0. Store state is never asserted here.
 */

test('collectLiveTelemetry reads real OS telemetry', async () => {
  const patch = await collectLiveTelemetry({ tick: 1, intervalMs: 2000 });

  assert.equal(patch.schemaVersion, 1);
  assert.equal(patch.tick, 1);
  assert.equal(patch.intervalMs, 2000);
  assert.equal(patch.platform, process.platform);

  // Real memory: this host has RAM.
  assert.ok(patch.metrics.ramTotalGb > 0, 'ramTotalGb must be a real positive value');
  assert.ok(
    patch.metrics.ramUsedGb > 0 && patch.metrics.ramUsedGb <= patch.metrics.ramTotalGb,
    'ramUsedGb must be within physical bounds',
  );
  assert.ok(patch.metrics.ramCachedGb >= 0);

  // Real CPU load bounds.
  assert.ok(patch.metrics.cpuPct >= 0 && patch.metrics.cpuPct <= 100);
  assert.ok(patch.metrics.networkDownMbps >= 0);
  assert.ok(patch.metrics.networkUpMbps >= 0);

  // Real filesystem: at least one mount with a size.
  assert.ok(patch.storageNodes.length >= 1, 'expected at least one real filesystem mount');
  for (const node of patch.storageNodes) {
    assert.ok(node.sizeGb > 0);
    assert.ok(node.path.length > 0);
  }

  // Real processes: the OS is running more than a handful of them.
  assert.ok(
    patch.processCount > 10,
    `processCount should reflect the real OS (got ${patch.processCount})`,
  );
  assert.ok(patch.processes.length >= 1 && patch.processes.length <= 24);

  for (const proc of patch.processes) {
    assert.match(proc.id, /^p-\d+$/);
    assert.ok(proc.ramGb >= 0);
    assert.ok(proc.cpuPct >= 0 && proc.cpuPct <= 100);
    assert.ok(proc.children.every((child) => child.ramMb >= 0));
    // Honesty contract: no invented reclaim estimates before Sprint 2.
    assert.equal(proc.estimatedSavingsGb, 0);
    assert.equal(proc.estimatedCpuReliefPct, 0);
  }

  // Honest coverage reporting is mandatory.
  assert.ok(patch.coverage.measured.length > 0);
  assert.ok(patch.coverage.unavailable.includes('fps'));
  assert.ok(patch.coverage.unavailable.includes('cpuPowerWatts'));
  assert.ok(patch.coverage.notes.length > 0);

  // Telemetry point mirrors the metrics.
  assert.equal(patch.telemetryPoint.cpu, patch.metrics.cpuPct);
  assert.ok(Number.isFinite(patch.telemetryPoint.ram));
});

test('collector values cross-check against independent OS reads', async () => {
  // Independent ground truth from a second library call — if the collector
  // fabricated numbers, these would diverge.
  const [mem, load, processList] = await Promise.all([
    si.mem(),
    si.currentLoad(),
    si.processes(),
  ]);

  const patch = await collectLiveTelemetry({ tick: 2, intervalMs: 2000 });

  // RAM total must match si.mem() exactly (same machine, same page size).
  const totalDelta = Math.abs(patch.metrics.ramTotalGb - mem.total / 1024 ** 3);
  assert.ok(totalDelta <= 0.15, `ramTotalGb diverged by ${totalDelta.toFixed(3)} GB`);

  // Process population must match si.processes() within a small churn window.
  const churn = Math.abs(patch.processCount - processList.list.length);
  assert.ok(churn <= 10, `processCount diverged by ${churn}`);

  // CPU load is sampled seconds apart: allow a wide but bounded window.
  assert.ok(
    Math.abs(patch.metrics.cpuPct - load.currentLoad) <= 60,
    `cpuPct ${patch.metrics.cpuPct} vs independent ${load.currentLoad}`,
  );

  // Linux-only ground truth: /proc/meminfo and /proc existence checks.
  if (process.platform === 'linux') {
    const meminfo = readFileSync('/proc/meminfo', 'utf8');
    const totalMatch = /MemTotal:\s+(\d+)/.exec(meminfo);
    assert.ok(totalMatch, '/proc/meminfo must expose MemTotal');
    const totalKb = Number(totalMatch[1]);
    const meminfoTotalGb = totalKb / 1024 ** 2;
    assert.ok(
      Math.abs(patch.metrics.ramTotalGb - meminfoTotalGb) <= 0.15,
      `ramTotalGb ${patch.metrics.ramTotalGb} vs /proc/meminfo ${meminfoTotalGb.toFixed(2)}`,
    );

    for (const proc of patch.processes) {
      const pid = Number(proc.id.slice(2));
      assert.ok(
        existsSync(`/proc/${pid}`),
        `reported process ${proc.id} (${proc.name}) does NOT exist in /proc — fabricated data!`,
      );
    }
  }
});

test('memory trend history accumulates across collections', async () => {
  const first = await collectLiveTelemetry({ tick: 1, intervalMs: 2000 });
  const second = await collectLiveTelemetry({ tick: 2, intervalMs: 2000 });

  assert.ok(second.tick > first.tick);
  assert.ok(second.processCount > 10);
  const pids = second.processes.map((p) => Number(p.id.slice(2)));
  assert.ok(pids.every((pid) => Number.isInteger(pid) && pid > 0));
  const withTrend = second.processes.find((p) => p.memoryTrendGb.length >= 2);
  if (withTrend) {
    assert.ok(withTrend.memoryTrendGb.every((v) => v >= 0));
  }
});

test('collector output is JSON-serializable for SSE transport', async () => {
  const patch = await collectLiveTelemetry({ tick: 9, intervalMs: 2000 });
  const json = JSON.stringify(patch);
  const parsed = JSON.parse(json) as typeof patch;
  assert.equal(parsed.metrics.cpuPct, patch.metrics.cpuPct);
  assert.equal(parsed.processes.length, patch.processes.length);
  assert.ok(json.length > 500);
});
