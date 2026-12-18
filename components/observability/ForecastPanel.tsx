'use client';

import { HardDrive, MemoryStick, TrendingUp } from 'lucide-react';
import { ProvenanceBadge, type ProvenanceKind } from '@/components/ProvenanceBadge';

interface ForecastPanelProps {
  ramPct: number;
  ramUsedGb: number;
  ramTotalGb: number;
  ramMinutesTo95: number | null;
  ramForecastText: string;
  /** Provenance of the forecast model output (demo engine by construction). */
  provenance?: ProvenanceKind;
  diskPct: number;
  diskUsedGb: number;
  diskTotalGb: number;
  diskPredictedPct21d: number;
  diskDaysTo95: number;
  onMitigateRam: () => void;
  onOpenStorage: () => void;
}

export function ForecastPanel({
  ramPct,
  ramUsedGb,
  ramTotalGb,
  ramMinutesTo95,
  ramForecastText,
  provenance,
  diskPct,
  diskUsedGb,
  diskTotalGb,
  diskPredictedPct21d,
  diskDaysTo95,
  onMitigateRam,
  onOpenStorage,
}: ForecastPanelProps) {
  const ramProjectedPct = ramMinutesTo95 ? 95 : Math.min(82, ramPct + 2);

  return (
    <section
      aria-label="Predictive Resource Forecast"
      data-testid="forecast-panel"
      className="rounded-2xl bg-[#121A2F]/75 border border-white/[0.08] p-5 sm:p-6 flex flex-col justify-between space-y-5"
    >
      <div className="space-y-4">
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <TrendingUp className="w-4 h-4 text-[#FFB74D]" aria-hidden="true" />
            <h3 className="text-base font-display font-semibold text-white">
              Forecast Panel
            </h3>
          </div>
          <div className="flex items-center gap-2">
            <span className="font-mono text-xs text-slate-400">Digital Twin Model</span>
            {provenance ? <ProvenanceBadge kind={provenance} testId="forecast-provenance" /> : null}
          </div>
        </div>

        <div className="divide-y divide-white/[0.07]">
          {/* RAM Trajectory */}
          <div className="pb-4 space-y-2.5">
            <div className="flex items-center justify-between gap-3">
              <div className="flex items-center gap-2 text-sm font-medium text-white">
                <MemoryStick className="w-4 h-4 text-[#FFB74D]" aria-hidden="true" />
                RAM
              </div>
              <span className="font-mono tabular-nums text-lg font-semibold text-white">
                {ramPct}%
              </span>
            </div>

            <div className="h-2 rounded-full bg-white/[0.07] overflow-hidden relative">
              <div
                className="h-full rounded-full transition-all duration-300"
                style={{
                  width: `${ramPct}%`,
                  backgroundColor: ramMinutesTo95 ? '#FFB74D' : '#00E676',
                }}
              />
            </div>

            <div className="flex items-center justify-between gap-3 text-xs font-mono tabular-nums">
              <span className="text-slate-400">
                {ramUsedGb} / {ramTotalGb} GB active
              </span>
              <span
                className={
                  ramMinutesTo95 ? 'text-[#FF5252] font-semibold' : 'text-[#00E676]'
                }
              >
                Forecast: {ramMinutesTo95 ? `${ramProjectedPct}% in ${ramMinutesTo95} min` : 'Stable (<75%)'}
              </span>
            </div>

            <div className="flex items-center justify-between gap-3 pt-1">
              <p className="text-xs text-slate-400">{ramForecastText}</p>
              {ramMinutesTo95 && (
                <button
                  type="button"
                  onClick={onMitigateRam}
                  className="px-2.5 py-1 text-xs font-medium text-white bg-[#4F8CFF]/20 hover:bg-[#4F8CFF]/35 border border-[#4F8CFF]/40 rounded-md transition-colors whitespace-nowrap shrink-0"
                >
                  Stabilize RAM
                </button>
              )}
            </div>
          </div>

          {/* Disk Trajectory */}
          <div className="pt-4 space-y-2.5">
            <div className="flex items-center justify-between gap-3">
              <div className="flex items-center gap-2 text-sm font-medium text-white">
                <HardDrive className="w-4 h-4 text-[#4F8CFF]" aria-hidden="true" />
                Disk C:
              </div>
              <span className="font-mono tabular-nums text-lg font-semibold text-white">
                {diskPct}%
              </span>
            </div>

            <div className="h-2 rounded-full bg-white/[0.07] overflow-hidden">
              <div
                className="h-full rounded-full transition-all duration-300"
                style={{
                  width: `${diskPct}%`,
                  backgroundColor: diskDaysTo95 <= 14 ? '#FFB74D' : '#4F8CFF',
                }}
              />
            </div>

            <div className="flex items-center justify-between gap-3 text-xs font-mono tabular-nums">
              <span className="text-slate-400">
                {diskUsedGb} / {diskTotalGb} GB allocated
              </span>
              <span className="text-[#FFB74D] font-semibold">
                Forecast: 95% in {diskDaysTo95} days
              </span>
            </div>

            <div className="flex items-center justify-between gap-3 pt-1">
              <p className="text-xs text-slate-400">
                Projected 21-day utilization: {diskPredictedPct21d}%
              </p>
              <button
                type="button"
                onClick={onOpenStorage}
                className="px-2.5 py-1 text-xs font-medium text-slate-200 bg-white/[0.05] hover:bg-white/[0.1] rounded-md transition-colors whitespace-nowrap shrink-0"
              >
                Storage Audit
              </button>
            </div>
          </div>
        </div>
      </div>
    </section>
  );
}
