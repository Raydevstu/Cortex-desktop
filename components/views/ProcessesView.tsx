'use client';

import { useState } from 'react';
import { AlertTriangle, CheckCircle2, Search, Zap } from 'lucide-react';
import type { CortexState } from '@/lib/cortex-types';
import { evaluateProcessRisk } from '@/lib/cortex-engine';
import { MiniSparkline } from '@/components/TelemetryChart';
import { ProcessDependencyGraph } from '@/components/ProcessDependencyGraph';

interface ProcessesViewProps {
  state: CortexState;
  onOptimizeProcess: (processId: string) => void;
  onChildNodeAction: (
    processId: string,
    childId: string,
    action: 'suspend' | 'kill' | 'optimize',
  ) => void;
}

type FilterMode = 'all' | 'critical' | 'leaks';

export function ProcessesView({
  state,
  onOptimizeProcess,
  onChildNodeAction,
}: ProcessesViewProps) {
  const [filter, setFilter] = useState<FilterMode>('all');
  const [query, setQuery] = useState('');
  const [selectedId, setSelectedId] = useState<string>(state.processes[0]?.id ?? 'chrome');

  const filtered = state.processes.filter((proc) => {
    const matchesQuery =
      !query.trim() ||
      proc.name.toLowerCase().includes(query.toLowerCase()) ||
      proc.executable.toLowerCase().includes(query.toLowerCase());
    if (!matchesQuery) return false;
    const risk = evaluateProcessRisk(proc);
    if (filter === 'critical') return risk.tier === 'Critical' || !proc.optimized;
    if (filter === 'leaks') return proc.isLeakSuspected;
    return true;
  });

  const inspected =
    state.processes.find((p) => p.id === selectedId) ?? filtered[0] ?? state.processes[0];
  const inspectedRisk = inspected ? evaluateProcessRisk(inspected) : null;

  return (
    <div className="space-y-6">
      {/* Header & Filter Controls */}
      <section className="rounded-2xl bg-[#121A2F]/80 border border-white/[0.08] p-5 flex flex-col md:flex-row md:items-center justify-between gap-4">
        <div>
          <h2 className="text-lg font-display font-semibold text-white">
            AI Process Risk Engine &amp; Dependency Graph
          </h2>
          <p className="text-xs text-slate-400 mt-0.5">
            Weighted risk scoring (RAM + CPU + Disk I/O + Network + Startup) and live
            child-process node control
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-3">
          <div className="relative">
            <Search
              className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2"
              aria-hidden="true"
            />
            <input
              type="text"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Filter process..."
              aria-label="Filter running processes"
              className="pl-8 pr-3 py-1.5 text-xs bg-[#0B1020]/80 border border-white/10 rounded-lg text-white placeholder:text-slate-500 focus:outline-none focus:border-[#4F8CFF]"
            />
          </div>

          <div className="flex items-center gap-1 p-1 bg-white/[0.04] rounded-lg border border-white/[0.06]">
            {(
              [
                { id: 'all', label: 'All' },
                { id: 'critical', label: 'Actionable' },
                { id: 'leaks', label: 'Leaks' },
              ] as const
            ).map((tab) => (
              <button
                key={tab.id}
                type="button"
                onClick={() => setFilter(tab.id)}
                className={`px-3 py-1 text-xs font-medium rounded-md transition-colors whitespace-nowrap ${
                  filter === tab.id
                    ? 'bg-[#4F8CFF] text-white'
                    : 'text-slate-400 hover:text-white'
                }`}
              >
                {tab.label}
              </button>
            ))}
          </div>
        </div>
      </section>

      <div className="grid grid-cols-1 xl:grid-cols-12 gap-6 items-start">
        {/* Process Risk Scoring List */}
        <section
          aria-label="Monitored Processes"
          className="xl:col-span-6 rounded-2xl bg-[#121A2F]/75 border border-white/[0.08] overflow-hidden"
        >
          {filtered.length === 0 ? (
            <div className="p-8 text-center text-sm text-slate-400">
              No processes match the current filter.
            </div>
          ) : (
            <div className="divide-y divide-white/[0.07]">
              {filtered.map((proc) => {
                const isSelected = inspected?.id === proc.id;
                const risk = evaluateProcessRisk(proc);
                return (
                  <div
                    key={proc.id}
                    className={`p-4 transition-colors ${
                      isSelected ? 'bg-[#4F8CFF]/[0.09]' : 'hover:bg-white/[0.03]'
                    }`}
                  >
                    <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                      <button
                        type="button"
                        onClick={() => setSelectedId(proc.id)}
                        className="text-left flex-1 min-w-0 focus:outline-none"
                      >
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="text-sm font-semibold text-white">
                            {proc.name}
                          </span>
                          <span className="font-mono text-xs text-slate-400">
                            {proc.executable}
                          </span>
                          <span
                            className={`font-mono text-[11px] font-medium ${
                              risk.tier === 'Critical'
                                ? 'text-[#FF5252]'
                                : risk.tier === 'Moderate'
                                  ? 'text-[#FFB74D]'
                                  : 'text-[#00E676]'
                            }`}
                          >
                            Risk {risk.score} · {risk.tier}
                          </span>
                          {proc.isLeakSuspected && !proc.optimized && (
                            <span className="inline-flex items-center gap-1 text-[11px] font-medium text-[#FF5252]">
                              <AlertTriangle className="w-3 h-3" aria-hidden="true" />
                              Leak
                            </span>
                          )}
                        </div>
                        <p className="text-xs text-slate-400 mt-1 truncate">
                          {proc.aiCause}
                        </p>
                      </button>

                      <div className="flex items-center gap-4 shrink-0">
                        <div className="text-right font-mono tabular-nums">
                          <div className="text-sm font-semibold text-white">
                            {proc.ramGb} GB
                          </div>
                          <div className="text-xs text-slate-400">
                            {proc.cpuPct}% CPU · {risk.energy} Energy
                          </div>
                        </div>

                        {proc.optimized ? (
                          <span className="inline-flex items-center gap-1 text-xs font-medium text-[#00E676] whitespace-nowrap">
                            <CheckCircle2 className="w-3.5 h-3.5" aria-hidden="true" />
                            Safe
                          </span>
                        ) : (
                          <button
                            type="button"
                            onClick={() => onOptimizeProcess(proc.id)}
                            aria-label={`Optimize ${proc.name}`}
                            className="px-3 py-1.5 text-xs font-medium text-white bg-[#4F8CFF] hover:bg-[#3B7BF6] rounded-lg transition-colors whitespace-nowrap"
                          >
                            Execute Fix
                          </button>
                        )}
                      </div>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </section>

        {/* Inspector: Risk Score Breakdown + Memory Trajectory */}
        {inspected && inspectedRisk && (
          <section
            aria-label="Process Root Cause Inspector"
            className="xl:col-span-6 rounded-2xl bg-[#121A2F]/75 border border-white/[0.08] p-5 sm:p-6 space-y-5"
          >
            <div className="flex items-start justify-between gap-3 pb-4 border-b border-white/[0.07]">
              <div>
                <h3 className="text-base font-display font-semibold text-white">
                  {inspected.name}
                </h3>
                <p className="text-xs font-mono text-slate-400 mt-0.5">
                  {inspected.executable} · Risk Score: {inspectedRisk.score}/100 (
                  {inspectedRisk.tier}) · Energy: {inspectedRisk.energy}
                </p>
              </div>
              <div className="text-right font-mono tabular-nums">
                <div className="text-lg font-semibold text-white">
                  {inspected.ramGb} GB
                </div>
                <div className="text-xs text-slate-400">{inspected.cpuPct}% CPU</div>
              </div>
            </div>

            <div className="space-y-2">
              <div className="text-xs font-medium text-slate-400">AI Root Cause</div>
              <p className="text-sm text-slate-200 leading-relaxed">{inspected.aiCause}</p>
            </div>

            {/* Weighted Risk Score Breakdown */}
            <div className="pt-3 border-t border-white/[0.07] grid grid-cols-5 gap-2 text-center font-mono tabular-nums">
              {[
                { label: 'RAM', pts: inspectedRisk.breakdown.ramPts },
                { label: 'CPU', pts: inspectedRisk.breakdown.cpuPts },
                { label: 'Disk I/O', pts: inspectedRisk.breakdown.diskPts },
                { label: 'Network', pts: inspectedRisk.breakdown.netPts },
                { label: 'Startup', pts: inspectedRisk.breakdown.startupPts },
              ].map((item) => (
                <div
                  key={item.label}
                  className="rounded-lg bg-[#0B1020]/60 border border-white/[0.06] py-2 px-1"
                >
                  <div className="text-[10px] text-slate-400">{item.label}</div>
                  <div className="text-xs font-semibold text-white mt-0.5">
                    +{item.pts}
                  </div>
                </div>
              ))}
            </div>

            {/* Memory Leak Trend */}
            <div className="pt-3 border-t border-white/[0.07] flex items-center justify-between gap-4">
              <div>
                <div className="text-xs font-medium text-slate-400">
                  90-Minute Memory Trajectory
                </div>
                <div className="font-mono tabular-nums text-xs text-slate-200 mt-1">
                  {inspected.memoryTrendGb.map((v) => `${v} GB`).join(' → ')}
                </div>
              </div>
              <MiniSparkline
                values={inspected.memoryTrendGb}
                color={inspected.isLeakSuspected ? '#FF5252' : '#4F8CFF'}
                max={Math.max(5, ...inspected.memoryTrendGb)}
              />
            </div>

            <div className="pt-4 border-t border-white/[0.07] flex items-center justify-between gap-4">
              <div>
                <div className="text-xs text-slate-400">Suggested Fix</div>
                <div className="text-sm font-medium text-white">
                  {inspected.recommendation}
                </div>
                <div className="text-xs font-mono tabular-nums text-[#00E676]">
                  Save ~{inspected.estimatedSavingsGb} GB RAM
                </div>
              </div>

              <button
                type="button"
                disabled={inspected.optimized}
                onClick={() => onOptimizeProcess(inspected.id)}
                className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-medium text-white bg-[#4F8CFF] hover:bg-[#3B7BF6] disabled:opacity-45 rounded-lg transition-colors whitespace-nowrap shrink-0"
              >
                <Zap className="w-3.5 h-3.5" aria-hidden="true" />
                {inspected.optimized ? 'Resolved' : 'Execute'}
              </button>
            </div>
          </section>
        )}
      </div>

      {/* Interactive React Flow Process Dependency Graph */}
      {inspected && (
        <section
          aria-label="Interactive Process Dependency Graph"
          className="rounded-2xl bg-[#121A2F]/75 border border-white/[0.08] p-5 sm:p-6"
        >
          <ProcessDependencyGraph
            key={inspected.id}
            process={inspected}
            onChildAction={onChildNodeAction}
          />
        </section>
      )}
    </div>
  );
}
