'use client';

import type { ActivityProvenance } from '@/lib/cortex-types';

/**
 * Per-panel provenance badge (sibling of the global SimulationBadge):
 *
 * - MEASURED  (emerald) — value read from a real OS sensor.
 * - ESTIMATED (sky)     — heuristic/analysis computed on measured data.
 * - DEMO      (amber)   — produced by the simulated demo engine; not a
 *                         measurement of this machine.
 *
 * In live mode every panel must carry one so a visitor can tell at a
 * glance which numbers are real.
 */

export type ProvenanceKind = ActivityProvenance | 'measured';

const KIND_META: Record<
  ProvenanceKind,
  { label: string; palette: string; dot: string; title: string }
> = {
  measured: {
    label: 'MEASURED',
    palette: 'bg-emerald-400/10 border-emerald-400/40 text-emerald-300',
    dot: 'bg-emerald-400',
    title:
      'Value read directly from a real OS sensor (systeminformation / /proc). Read-only collection.',
  },
  estimated: {
    label: 'ESTIMATED',
    palette: 'bg-sky-400/10 border-sky-400/40 text-sky-300',
    dot: 'bg-sky-400',
    title:
      'Heuristic or model computed from measured telemetry — a derived estimate, not a sensor reading.',
  },
  demo: {
    label: 'DEMO',
    palette: 'bg-[#FFB74D]/10 border-[#FFB74D]/40 text-[#FFB74D]',
    dot: 'bg-[#FFB74D]',
    title:
      'Produced by the simulated demo engine, not by measuring this machine. Treat every number as fiction.',
  },
  real: {
    label: 'REAL ACTION',
    palette: 'bg-emerald-400/10 border-emerald-400/40 text-emerald-300',
    dot: 'bg-emerald-400',
    title:
      'Outcome of a real execution-bridge action, verified by an OS postcondition and hash-chained in the audit log.',
  },
};

export function ProvenanceBadge({
  kind,
  compact = false,
  testId,
}: {
  kind: ProvenanceKind;
  compact?: boolean;
  testId?: string;
}) {
  const meta = KIND_META[kind];
  return (
    <span
      data-testid={testId ?? 'provenance-badge'}
      data-provenance={kind}
      title={meta.title}
      className={`inline-flex items-center gap-1.5 rounded-full border font-mono font-semibold uppercase tracking-wider whitespace-nowrap shrink-0 cursor-help ${
        compact
          ? 'px-1.5 py-0.5 text-[9px]'
          : 'px-2 py-0.5 text-[10px]'
      } ${meta.palette}`}
    >
      <span className={`w-1 h-1 rounded-full ${meta.dot}`} aria-hidden="true" />
      {meta.label}
    </span>
  );
}
