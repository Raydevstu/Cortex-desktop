'use client';

import { Database } from 'lucide-react';
import type { DigitalTwinStatusSummary } from '@/lib/cortex-types';

interface DigitalTwinStatusWidgetProps {
  status: DigitalTwinStatusSummary;
}

export function DigitalTwinStatusWidget({ status }: DigitalTwinStatusWidgetProps) {
  const rows = [
    {
      label: 'Snapshot Count',
      value: `${status.snapshotCount} / ${status.maxRingCapacity} ring`,
      tone: 'text-white',
    },
    ...(status.archiveCount !== undefined
      ? [
          {
            label: 'Archived History',
            value: `${status.archiveCount} frames`,
            tone: 'text-slate-200',
          },
        ]
      : []),
    {
      label: 'Retention Period',
      value: status.retentionPeriod,
      tone: 'text-slate-200',
    },
    {
      label: 'Timeline Coverage',
      value: status.timelineCoverage,
      tone: 'text-[#4F8CFF]',
    },
    {
      label: 'Incident Count',
      value: `${status.activeIncidentCount} active · ${status.incidentCount} total`,
      tone: status.activeIncidentCount > 0 ? 'text-[#FFB74D]' : 'text-[#00E676]',
    },
    {
      label: 'Data Freshness',
      value: status.dataFreshness,
      tone: status.dataFreshness.startsWith('Simulated') ? 'text-[#00E676]' : 'text-slate-300',
    },
  ];

  return (
    <section
      aria-label="Digital Twin Status"
      data-testid="digital-twin-status-widget"
      className="rounded-2xl bg-[#121A2F]/80 border border-white/[0.08] p-5 space-y-3"
    >
      <div className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <Database className="w-4 h-4 text-[#00E676]" aria-hidden="true" />
          <h3 className="text-base font-display font-semibold text-white">
            Digital Twin Status
          </h3>
        </div>
        <span className="font-mono tabular-nums text-[11px] text-slate-400">
          {status.latestTimeLabel}
        </span>
      </div>

      <dl className="divide-y divide-white/[0.07] text-xs">
        {rows.map((row) => (
          <div
            key={row.label}
            className="py-2 first:pt-0 last:pb-0 flex items-center justify-between gap-3"
          >
            <dt className="text-slate-400 shrink-0">{row.label}</dt>
            <dd className={`font-mono tabular-nums font-medium text-right ${row.tone}`}>
              {row.value}
            </dd>
          </div>
        ))}
      </dl>
    </section>
  );
}
