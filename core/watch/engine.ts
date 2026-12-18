import { appendFileSync, existsSync, mkdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { resolveDataDir } from '../paths';
import type { LiveTelemetryPatch } from '@/lib/live-telemetry-types';

/**
 * Watch rules engine (Sprint 6).
 *
 * Evaluates threshold rules against every REAL telemetry patch. A rule only
 * fires when its condition holds SUSTAINED (N consecutive ticks) and its
 * cooldown has elapsed — no single-tick spikes, no spam.
 *
 * Deliberately observation-only: a fired rule RECORDS an alert and suggests
 * an action; it never executes one. Autonomy-on-watch is a later,
 * explicit opt-in (the approval matrix still applies even then).
 */

export type WatchMetric =
  | 'cpuPct'
  | 'ramUsedGb'
  | 'ramPct'
  | 'diskPct'
  | 'processCount';

export interface WatchRule {
  id: string;
  name: string;
  metric: WatchMetric;
  comparator: '>' | '<';
  threshold: number;
  /** Condition must hold this many CONSECUTIVE ticks before firing. */
  forTicks: number;
  enabled: boolean;
  /** Minimum seconds between firings of the same rule. */
  cooldownSec: number;
  /** Suggested action — recorded with the firing, never auto-executed. */
  suggestedActionType?: string;
}

export interface WatchFiring {
  ruleId: string;
  ruleName: string;
  metric: WatchMetric;
  value: number;
  threshold: number;
  firedAtIso: string;
  suggestedActionType?: string;
}

export interface RuleEvaluationState {
  consecutiveTicks: number;
  lastFiredAtMs: number;
}

const MAX_FIRINGS_KEPT = 200;

export function metricValue(patch: LiveTelemetryPatch, metric: WatchMetric): number {
  switch (metric) {
    case 'cpuPct':
      return patch.metrics.cpuPct;
    case 'ramUsedGb':
      return patch.metrics.ramUsedGb;
    case 'ramPct': {
      const total = patch.metrics.ramTotalGb;
      return total > 0 ? Math.round((patch.metrics.ramUsedGb / total) * 1000) / 10 : 0;
    }
    case 'diskPct': {
      const total = patch.metrics.diskTotalGb;
      return total > 0 ? Math.round((patch.metrics.diskUsedGb / total) * 1000) / 10 : 0;
    }
    case 'processCount':
      return patch.processCount;
  }
}

function conditionHolds(rule: WatchRule, value: number): boolean {
  return rule.comparator === '>' ? value > rule.threshold : value < rule.threshold;
}

export class WatchEngine {
  private readonly rules = new Map<string, WatchRule>();
  private readonly states = new Map<string, RuleEvaluationState>();
  private readonly firings: WatchFiring[] = [];
  private readonly firingsFile: string;

  constructor(options?: { dataDir?: string }) {
    const dataDir = resolveDataDir(options?.dataDir);
    this.firingsFile = path.join(dataDir, 'watch', 'firings.jsonl');
    this.loadFirings();
  }

  private loadFirings(): void {
    try {
      if (!existsSync(this.firingsFile)) return;
      const lines = readFileSync(this.firingsFile, 'utf8').split('\n');
      for (const line of lines) {
        if (!line.trim()) continue;
        try {
          this.firings.push(JSON.parse(line) as WatchFiring);
        } catch {
          // Torn tail line — skip.
        }
      }
      if (this.firings.length > MAX_FIRINGS_KEPT) {
        this.firings.splice(0, this.firings.length - MAX_FIRINGS_KEPT);
      }
    } catch {
      // Unreadable firings file — start fresh in memory.
    }
  }

  private persistFiring(firing: WatchFiring): void {
    try {
      mkdirSync(path.dirname(this.firingsFile), { recursive: true });
      appendFileSync(this.firingsFile, `${JSON.stringify(firing)}\n`, 'utf8');
    } catch {
      // Disk full/permissions: the in-memory list still works.
    }
  }

  upsertRule(rule: WatchRule): void {
    this.rules.set(rule.id, rule);
    if (!this.states.has(rule.id)) {
      this.states.set(rule.id, { consecutiveTicks: 0, lastFiredAtMs: 0 });
    }
  }

  removeRule(ruleId: string): void {
    this.rules.delete(ruleId);
    this.states.delete(ruleId);
  }

  listRules(): WatchRule[] {
    return [...this.rules.values()];
  }

  recentFirings(max = 50): WatchFiring[] {
    return this.firings.slice(-max);
  }

  /**
   * Evaluates all rules against one REAL patch. Returns the firings this
   * tick (empty when nothing crossed its sustained threshold).
   */
  evaluate(patch: LiveTelemetryPatch, nowMs = Date.now()): WatchFiring[] {
    const fired: WatchFiring[] = [];
    for (const rule of this.rules.values()) {
      const state = this.states.get(rule.id) ?? { consecutiveTicks: 0, lastFiredAtMs: 0 };
      if (!rule.enabled) {
        state.consecutiveTicks = 0;
        this.states.set(rule.id, state);
        continue;
      }
      const value = metricValue(patch, rule.metric);
      if (conditionHolds(rule, value)) {
        state.consecutiveTicks += 1;
      } else {
        state.consecutiveTicks = 0;
      }
      this.states.set(rule.id, state);

      const sustained = state.consecutiveTicks >= rule.forTicks;
      const cooled = nowMs - state.lastFiredAtMs >= rule.cooldownSec * 1000;
      if (sustained && cooled) {
        const firing: WatchFiring = {
          ruleId: rule.id,
          ruleName: rule.name,
          metric: rule.metric,
          value,
          threshold: rule.threshold,
          firedAtIso: new Date(nowMs).toISOString(),
          suggestedActionType: rule.suggestedActionType,
        };
        state.lastFiredAtMs = nowMs;
        state.consecutiveTicks = 0; // re-arm: another full sustained window needed
        this.states.set(rule.id, state);
        this.firings.push(firing);
        if (this.firings.length > MAX_FIRINGS_KEPT) this.firings.shift();
        this.persistFiring(firing);
        fired.push(firing);
      }
    }
    return fired;
  }
}
