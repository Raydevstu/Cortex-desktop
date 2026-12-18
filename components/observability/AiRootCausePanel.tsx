'use client';

import { CheckCircle2, History, Sparkles, Zap } from 'lucide-react';
import type { RootCauseInsightReport, RootCauseRecommendedAction } from '@/lib/cortex-types';
import { ProvenanceBadge, type ProvenanceKind } from '@/components/ProvenanceBadge';

interface AiRootCausePanelProps {
  report: RootCauseInsightReport;
  /** Where the analysis inputs come from (per-panel provenance). */
  provenance?: ProvenanceKind;
  onExecuteAction: (action: RootCauseRecommendedAction) => void;
  onJumpToFrame: (frameIndex: number) => void;
  onInvestigateProcesses: () => void;
}

export function AiRootCausePanel({
  report,
  provenance,
  onExecuteAction,
  onJumpToFrame,
  onInvestigateProcesses,
}: AiRootCausePanelProps) {
  return (
    <section
      aria-label="AI Optimization Insights"
      data-testid="ai-root-cause-panel"
      className="rounded-2xl bg-[#121A2F]/75 border border-white/[0.08] p-5 sm:p-6 flex flex-col justify-between space-y-5"
    >
      <div className="space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2">
            <Sparkles
              className={`w-4 h-4 ${report.isDegraded ? 'text-[#FFB74D]' : 'text-[#00E676]'}`}
              aria-hidden="true"
            />
            <h3 className="text-base font-display font-semibold text-white">
              AI Root Cause Insight
            </h3>
            {provenance ? <ProvenanceBadge kind={provenance} testId="root-cause-provenance" /> : null}
          </div>

          <div className="flex items-center gap-2 font-mono tabular-nums text-xs">
            <span
              data-testid="root-cause-confidence"
              className="font-semibold text-[#4F8CFF]"
            >
              {report.confidencePct}% confidence
            </span>
            <span className="text-slate-600" aria-hidden="true">·</span>
            <span className={report.isDegraded ? 'text-[#FFB74D]' : 'text-[#00E676]'}>
              {report.isDegraded ? 'Action Ready' : 'Nominal'}
            </span>
          </div>
        </div>

        <div>
          <div className="text-sm font-semibold text-white">{report.headline}</div>
          <p className="text-xs text-slate-300 mt-1 leading-relaxed">
            {report.summary}
          </p>
        </div>

        {/* Evidence Breakdown */}
        <div className="pt-3 border-t border-white/[0.07] space-y-2">
          <div className="text-xs font-medium text-slate-400">Evidence Breakdown</div>
          <div className="divide-y divide-white/[0.06]">
            {report.evidence.map((ev) => (
              <div
                key={ev.id}
                className="py-2 first:pt-0 last:pb-0 flex flex-col sm:flex-row sm:items-center justify-between gap-2 text-xs"
              >
                <div className="min-w-0">
                  <span className="font-medium text-white">{ev.component}</span>
                  <span className="text-slate-600 mx-1.5" aria-hidden="true">·</span>
                  <span className="text-slate-400">{ev.observation}</span>
                </div>
                <span className="font-mono tabular-nums text-[#FFB74D] whitespace-nowrap shrink-0">
                  {ev.impactNote}
                </span>
              </div>
            ))}
          </div>
        </div>

        {/* Similar Historical Incidents */}
        <div className="pt-3 border-t border-white/[0.07] space-y-2">
          <div className="text-xs font-medium text-slate-400">
            Similar Historical Incidents
          </div>
          <div className="space-y-1.5">
            {report.similarIncidents.map((inc) => (
              <div
                key={inc.id}
                className="flex items-center justify-between gap-3 text-xs"
              >
                <div className="min-w-0 flex items-center gap-2 truncate">
                  <span className="font-mono text-[#4F8CFF] shrink-0">
                    {inc.incidentCode}
                  </span>
                  <span className="text-slate-300 truncate">{inc.title}</span>
                </div>
                <button
                  type="button"
                  onClick={() => onJumpToFrame(inc.frameIndex)}
                  className="inline-flex items-center gap-1 font-mono text-[11px] text-slate-300 hover:text-white whitespace-nowrap shrink-0"
                >
                  <History className="w-3 h-3" aria-hidden="true" />
                  {inc.timestamp}
                </button>
              </div>
            ))}
          </div>
        </div>
      </div>

      {/* Recommended Actions */}
      <div className="pt-3 border-t border-white/[0.07] space-y-2.5">
        <div className="flex items-center justify-between text-xs">
          <span className="font-medium text-slate-400">Recommended Actions</span>
          {report.potentialRecoveryGb > 0 ? (
            <span className="font-mono tabular-nums text-[#00E676] font-medium">
              Est. Recovery: {report.potentialRecoveryGb} GB RAM
            </span>
          ) : (
            <span className="inline-flex items-center gap-1 text-[#00E676] font-mono">
              <CheckCircle2 className="w-3.5 h-3.5" aria-hidden="true" />
              Balanced
            </span>
          )}
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {report.recommendedActions.map((act, idx) => (
            <button
              key={act.id}
              type="button"
              onClick={() => onExecuteAction(act)}
              className={`inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-lg transition-colors whitespace-nowrap shrink-0 ${
                idx === 0
                  ? 'bg-[#4F8CFF] hover:bg-[#3B7BF6] text-white'
                  : 'bg-white/[0.06] hover:bg-white/[0.11] text-slate-200 border border-white/10'
              }`}
            >
              <Zap className="w-3.5 h-3.5" aria-hidden="true" />
              {act.label} ({act.estimatedGain})
            </button>
          ))}
          <button
            type="button"
            onClick={onInvestigateProcesses}
            className="px-3 py-1.5 text-xs font-medium text-slate-300 hover:text-white bg-white/[0.04] hover:bg-white/[0.08] rounded-lg transition-colors whitespace-nowrap shrink-0"
          >
            Process Graph
          </button>
        </div>
      </div>
    </section>
  );
}
