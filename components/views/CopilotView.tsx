'use client';

import { useState } from 'react';
import {
  AlertCircle,
  Bot,
  CheckCircle2,
  Loader2,
  Microscope,
  Send,
  Zap,
} from 'lucide-react';
import type {
  CopilotActionSuggestion,
  CopilotAnalysisResponse,
  CortexState,
} from '@/lib/cortex-types';
import {
  computeDiskPct,
  computeHealthBreakdown,
  computeRamForecast,
  computeRamPct,
} from '@/lib/cortex-engine';
import { claimExecutedActionId } from '@/lib/action-allowlist';

interface CopilotViewProps {
  state: CortexState;
  onExecuteSuggestion: (suggestion: CopilotActionSuggestion) => void;
  onInvestigate: () => void;
}

interface ChatTurn {
  id: string;
  question: string;
  analysis?: CopilotAnalysisResponse;
  error?: string;
  executedIds: string[];
}

const SUGGESTED_PROMPTS = [
  'Why is my PC slow?',
  'Free 5GB disk space',
  'Organize my desktop',
  'Check memory leaks and startup bloat',
];

export function CopilotView({
  state,
  onExecuteSuggestion,
  onInvestigate,
}: CopilotViewProps) {
  const [input, setInput] = useState('');
  const [loading, setLoading] = useState(false);
  const [turns, setTurns] = useState<ChatTurn[]>([]);

  const submitQuestion = async (questionText: string) => {
    const trimmed = questionText.trim();
    if (!trimmed || loading) return;

    const turnId = `turn-${Date.now()}`;
    setInput('');
    setLoading(true);

    const health = computeHealthBreakdown(state);
    const ramForecast = computeRamForecast(state);
    const snapshot = {
      activeGoal: state.activeGoal,
      ramForecast: ramForecast.forecastText,
      healthScore: health.score,
      metrics: {
        cpuPct: state.metrics.cpuPct,
        ramPct: computeRamPct(state.metrics),
        ramUsedGb: state.metrics.ramUsedGb,
        ramTotalGb: state.metrics.ramTotalGb,
        gpuPct: state.metrics.gpuPct,
        diskPct: computeDiskPct(state.metrics),
        diskUsedGb: state.metrics.diskUsedGb,
        diskTotalGb: state.metrics.diskTotalGb,
      },
      processes: state.processes.map((p) => ({
        id: p.id,
        name: p.name,
        ramGb: p.ramGb,
        cpuPct: p.cpuPct,
        impact: p.impact,
        isLeakSuspected: p.isLeakSuspected,
        aiCause: p.aiCause,
        optimized: p.optimized,
      })),
      startupApps: state.startupApps.map((s) => ({
        id: s.id,
        name: s.name,
        enabled: s.enabled,
        bootDelaySec: s.bootDelaySec,
        impact: s.impact,
      })),
      desktopOrganized: state.desktopOrganized,
      reclaimableStorageGb: state.cleanupCandidates
        .filter((c) => !c.cleaned)
        .reduce((sum, c) => sum + c.sizeGb, 0),
    };

    try {
      const res = await fetch('/api/copilot', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ question: trimmed, snapshot }),
      });

      const data = (await res.json()) as {
        analysis?: CopilotAnalysisResponse;
        error?: string | { code?: string; message?: string };
      };

      if (!res.ok || !data.analysis) {
        const errorMessage =
          typeof data.error === 'string'
            ? data.error
            : data.error?.message || 'Unable to reach Cortex Copilot API.';
        setTurns((prev) => [
          ...prev,
          {
            id: turnId,
            question: trimmed,
            error: errorMessage,
            executedIds: [],
          },
        ]);
      } else {
        setTurns((prev) => [
          ...prev,
          {
            id: turnId,
            question: trimmed,
            analysis: data.analysis,
            executedIds: [],
          },
        ]);
      }
    } catch (err) {
      setTurns((prev) => [
        ...prev,
        {
          id: turnId,
          question: trimmed,
          error:
            err instanceof Error
              ? err.message
              : 'Network error communicating with Cortex Copilot.',
          executedIds: [],
        },
      ]);
    } finally {
      setLoading(false);
    }
  };

  const handleActionClick = (turnId: string, suggestion: CopilotActionSuggestion) => {
    const targetTurn = turns.find((t) => t.id === turnId);
    if (!targetTurn) return;
    const claim = claimExecutedActionId(targetTurn.executedIds, suggestion.id);
    if (!claim.allowed) return;

    onExecuteSuggestion(suggestion);
    setTurns((prev) =>
      prev.map((t) =>
        t.id === turnId
          ? { ...t, executedIds: claim.nextExecutedIds }
          : t,
      ),
    );
  };

  return (
    <div className="space-y-6">
      <section className="rounded-2xl bg-[#121A2F]/80 border border-white/[0.08] p-5 sm:p-6">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 mb-4">
          <div className="flex items-center gap-3">
            <div className="w-10 h-10 rounded-xl bg-[#4F8CFF]/15 border border-[#4F8CFF]/30 flex items-center justify-center shrink-0">
              <Bot className="w-5 h-5 text-[#4F8CFF]" aria-hidden="true" />
            </div>
            <div>
              <h2 className="text-lg font-display font-semibold text-white">
                Cortex AI Copilot
              </h2>
              <p className="text-xs text-slate-400">
                Ask root-cause questions or issue natural-language desktop commands grounded in a
                simulated telemetry snapshot
              </p>
            </div>
          </div>

          <button
            type="button"
            onClick={onInvestigate}
            data-testid="investigate-pc-copilot-btn"
            className="inline-flex items-center gap-2 px-4 py-2 text-xs font-medium text-white bg-[#4F8CFF]/20 hover:bg-[#4F8CFF]/30 border border-[#4F8CFF]/40 rounded-lg transition-colors whitespace-nowrap shrink-0"
          >
            <Microscope className="w-3.5 h-3.5 text-[#4F8CFF]" aria-hidden="true" />
            Investigate My PC
          </button>
        </div>

        <form
          onSubmit={(e) => {
            e.preventDefault();
            submitQuestion(input);
          }}
          className="flex flex-col sm:flex-row gap-2.5"
        >
          <input
            type="text"
            value={input}
            onChange={(e) => setInput(e.target.value)}
            placeholder="Ask Cortex: Why is my PC slow?"
            aria-label="Ask Cortex AI Copilot"
            className="flex-1 px-4 py-2.5 text-sm bg-[#0B1020]/90 border border-white/10 rounded-xl text-white placeholder:text-slate-500 focus:outline-none focus:border-[#4F8CFF]"
          />
          <button
            type="submit"
            disabled={loading || !input.trim()}
            className="inline-flex items-center justify-center gap-2 px-5 py-2.5 text-sm font-medium text-white bg-[#4F8CFF] hover:bg-[#3B7BF6] disabled:opacity-50 rounded-xl transition-colors whitespace-nowrap shrink-0"
          >
            {loading ? (
              <Loader2 className="w-4 h-4 animate-spin" aria-hidden="true" />
            ) : (
              <Send className="w-4 h-4" aria-hidden="true" />
            )}
            Analyze
          </button>
        </form>

        <div className="mt-3 flex flex-wrap items-center gap-2">
          {SUGGESTED_PROMPTS.map((prompt) => (
            <button
              key={prompt}
              type="button"
              disabled={loading}
              onClick={() => submitQuestion(prompt)}
              className="px-3 py-1.5 text-xs text-slate-300 bg-white/[0.04] hover:bg-white/[0.09] border border-white/[0.07] rounded-lg transition-colors whitespace-nowrap"
            >
              {prompt}
            </button>
          ))}
        </div>
      </section>

      {/* Conversation / Analysis Feed */}
      {turns.length === 0 && !loading && (
        <section className="rounded-2xl bg-[#121A2F]/60 border border-white/[0.08] p-8 text-center space-y-2">
          <p className="text-sm font-medium text-white">
            Ready to inspect the simulated desktop state
          </p>
          <p className="text-xs text-slate-400 max-w-lg mx-auto">
            Cortex Copilot reads your current CPU, memory leaks, startup overhead, and disk
            footprint to produce structured root-cause analysis and one-click fixes.
          </p>
        </section>
      )}

      {loading && (
        <div
          role="status"
          aria-live="polite"
          className="rounded-2xl bg-[#121A2F]/75 border border-white/[0.08] p-6 flex items-center gap-3 text-sm text-slate-300"
        >
          <Loader2 className="w-4 h-4 text-[#4F8CFF] animate-spin" aria-hidden="true" />
          Building telemetry context and running root-cause inference...
        </div>
      )}

      <div className="space-y-4">
        {[...turns].reverse().map((turn) => (
          <article
            key={turn.id}
            className="rounded-2xl bg-[#121A2F]/80 border border-white/[0.08] p-5 sm:p-6 space-y-4"
          >
            <div className="pb-3 border-b border-white/[0.07]">
              <div className="text-xs text-slate-400">Operator Prompt</div>
              <h3 className="text-base font-display font-semibold text-white mt-0.5">
                {turn.question}
              </h3>
            </div>

            {turn.error && (
              <div
                role="alert"
                className="flex items-start gap-3 p-4 rounded-xl bg-[#FF5252]/10 border border-[#FF5252]/30 text-sm text-red-200"
              >
                <AlertCircle className="w-4 h-4 text-[#FF5252] mt-0.5 shrink-0" aria-hidden="true" />
                <div>
                  <div className="font-medium text-white">Copilot Request Error</div>
                  <p className="text-xs text-red-200/90 mt-1">{turn.error}</p>
                </div>
              </div>
            )}

            {turn.analysis && (
              <div className="space-y-5">
                <p className="text-sm text-slate-200 leading-relaxed">
                  {turn.analysis.summary}
                </p>

                <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4 py-3 border-y border-white/[0.07]">
                  <div>
                    <div className="text-xs text-slate-400">Primary Issue</div>
                    <div className="text-sm font-semibold text-white mt-0.5">
                      {turn.analysis.primaryCause}
                    </div>
                  </div>
                  <div>
                    <div className="text-xs text-slate-400">Secondary Issue</div>
                    <div className="text-sm font-medium text-slate-200 mt-0.5">
                      {turn.analysis.secondaryCause}
                    </div>
                  </div>
                  <div>
                    <div className="text-xs text-slate-400">Confidence</div>
                    <div className="font-mono tabular-nums text-sm font-semibold text-[#4F8CFF] mt-0.5">
                      {turn.analysis.confidencePct}%
                    </div>
                  </div>
                  <div>
                    <div className="text-xs text-slate-400">Potential Gain</div>
                    <div className="font-mono tabular-nums text-sm font-semibold text-[#00E676] mt-0.5">
                      {turn.analysis.potentialImprovement}
                    </div>
                  </div>
                </div>

                {turn.analysis.findings.length > 0 && (
                  <div className="space-y-2">
                    <div className="text-xs font-medium text-slate-400">
                      Telemetry Findings
                    </div>
                    <div className="divide-y divide-white/[0.06]">
                      {turn.analysis.findings.map((f, idx) => (
                        <div
                          key={`${f.component}-${idx}`}
                          className="py-2 flex flex-col sm:flex-row sm:items-center justify-between gap-2 text-xs"
                        >
                          <div className="font-medium text-white">{f.component}</div>
                          <div className="text-slate-400 flex-1 sm:text-center">{f.detail}</div>
                          <div className="font-mono tabular-nums text-slate-200 shrink-0">
                            {f.usage}
                          </div>
                        </div>
                      ))}
                    </div>
                  </div>
                )}

                {turn.analysis.suggestedActions.length > 0 && (
                  <div className="space-y-2.5 pt-2">
                    <div className="text-xs font-medium text-slate-400">
                      Executable Actions
                    </div>
                    <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                      {turn.analysis.suggestedActions.map((act) => {
                        const done = turn.executedIds.includes(act.id);
                        return (
                          <div
                            key={act.id}
                            className="p-3.5 rounded-xl bg-white/[0.03] border border-white/[0.08] flex items-center justify-between gap-3"
                          >
                            <div className="min-w-0">
                              <div className="text-sm font-medium text-white truncate">
                                {act.label}
                              </div>
                              <div className="text-xs text-slate-400 truncate">
                                {act.description}
                              </div>
                              <div className="text-[11px] font-mono text-[#00E676] mt-1">
                                {act.estimatedGain}
                              </div>
                            </div>
                            <button
                              type="button"
                              disabled={done}
                              onClick={() => handleActionClick(turn.id, act)}
                              className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-white bg-[#4F8CFF] hover:bg-[#3B7BF6] disabled:bg-[#00E676]/20 disabled:text-[#00E676] rounded-lg transition-colors whitespace-nowrap shrink-0"
                            >
                              {done ? (
                                <>
                                  <CheckCircle2 className="w-3.5 h-3.5" aria-hidden="true" />
                                  Executed
                                </>
                              ) : (
                                <>
                                  <Zap className="w-3.5 h-3.5" aria-hidden="true" />
                                  Execute
                                </>
                              )}
                            </button>
                          </div>
                        );
                      })}
                    </div>
                  </div>
                )}
              </div>
            )}
          </article>
        ))}
      </div>
    </div>
  );
}
