'use client';

import { ArrowDownRight, ArrowUpRight, GitCompareArrows, History } from 'lucide-react';
import type { WhatChangedSummary } from '@/lib/cortex-types';

interface WhatChangedPanelProps {
  summary: WhatChangedSummary;
  onJumpToTimeline: (frameIndex: number) => void;
  onOpenFullDvr: () => void;
}

export function WhatChangedPanel({
  summary,
  onJumpToTimeline,
  onOpenFullDvr,
}: WhatChangedPanelProps) {
  const isPositive = summary.healthDeltaPts >= 0;

  return (
    <section
      aria-label="What Changed Observability Summary"
      data-testid="what-changed-panel"
      className="rounded-2xl bg-[#121A2F]/80 border border-white/[0.08] p-5 space-y-4"
    >
      <div className="flex items-center justify-between gap-3">
        <div className="flex items-center gap-2">
          <GitCompareArrows className="w-4 h-4 text-[#4F8CFF]" aria-hidden="true" />
          <h3 className="text-base font-display font-semibold text-white">
            What Changed?
          </h3>
        </div>
        <span className="font-mono tabular-nums text-xs text-slate-400">
          vs. {summary.baselineLabel}
        </span>
      </div>

      <div className="divide-y divide-white/[0.07]">
        <div className="pb-3 flex items-baseline justify-between gap-3">
          <span className="text-xs text-slate-400">Health Score Delta</span>
          <div className="flex items-center gap-2 font-mono tabular-nums">
            <span
              data-testid="what-changed-health-delta"
              className={`inline-flex items-center gap-1 text-sm font-semibold ${
                isPositive ? 'text-[#00E676]' : 'text-[#FF5252]'
              }`}
            >
              {isPositive ? (
                <ArrowUpRight className="w-3.5 h-3.5" aria-hidden="true" />
              ) : (
                <ArrowDownRight className="w-3.5 h-3.5" aria-hidden="true" />
              )}
              {isPositive ? `+${summary.healthDeltaPts}` : summary.healthDeltaPts} pts
            </span>
            <span className="text-xs text-slate-400">
              ({summary.baselineScore} → {summary.currentScore})
            </span>
          </div>
        </div>

        <div className="py-3 space-y-1">
          <div className="flex items-center justify-between gap-2 text-xs">
            <span className="text-slate-400">Last Significant Incident</span>
            <span
              className={`font-mono font-medium ${
                summary.lastIncidentStatus === 'Resolved'
                  ? 'text-[#00E676]'
                  : 'text-[#FFB74D]'
              }`}
            >
              {summary.lastIncidentCode} · {summary.lastIncidentTime}
            </span>
          </div>
          <p className="text-sm font-medium text-white">
            {summary.lastIncidentTitle}
          </p>
        </div>

        <div className="py-3 space-y-1">
          <span className="text-xs text-slate-400">Root Cause Summary</span>
          <p className="text-xs text-slate-200 leading-relaxed">
            {summary.rootCauseSummary}
          </p>
        </div>
      </div>

      <div className="pt-1 flex flex-wrap items-center justify-between gap-2">
        <button
          type="button"
          onClick={() => onJumpToTimeline(summary.targetFrameIndex)}
          className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-white bg-[#4F8CFF] hover:bg-[#3B7BF6] rounded-lg transition-colors whitespace-nowrap shrink-0"
        >
          <History className="w-3.5 h-3.5" aria-hidden="true" />
          Jump to {summary.targetTimeLabel}
        </button>

        <button
          type="button"
          onClick={onOpenFullDvr}
          className="text-xs font-medium text-[#4F8CFF] hover:text-blue-300 transition-colors whitespace-nowrap shrink-0"
        >
          Open Full DVR
        </button>
      </div>
    </section>
  );
}
