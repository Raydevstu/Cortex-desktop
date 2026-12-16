'use client';

import {
  Activity,
  ArrowUpRight,
  CheckCircle2,
  Clock,
  Cpu,
  History,
  Layers,
  Microscope,
  RefreshCw,
  ShieldAlert,
  Sparkles,
  Wrench,
  Zap,
} from 'lucide-react';
import type {
  CortexState,
  InvestigationOneClickAction,
  NavSection,
} from '@/lib/cortex-types';
import { useInvestigationStore } from '@/stores/InvestigationStore';
import { ProcessDependencyGraph } from '@/components/ProcessDependencyGraph';

interface InvestigationViewProps {
  state: CortexState;
  onRunInvestigation: (triggerSource?: string) => void;
  onExecuteOneClickAction: (action: InvestigationOneClickAction) => void;
  onChildNodeAction: (
    processId: string,
    childId: string,
    action: 'suspend' | 'kill' | 'optimize',
  ) => void;
  onJumpToDvrFrame: (frameIndex: number) => void;
  onNavigate: (section: NavSection) => void;
}

export function InvestigationView({
  state,
  onRunInvestigation,
  onExecuteOneClickAction,
  onChildNodeAction,
  onJumpToDvrFrame,
  onNavigate,
}: InvestigationViewProps) {
  const report = useInvestigationStore((s) => s.report);
  const selectedFindingId = useInvestigationStore((s) => s.selectedFindingId);
  const selectFinding = useInvestigationStore((s) => s.selectFinding);
  const executedActionIds = useInvestigationStore((s) => s.executedActionIds);

  if (!report) {
    return (
      <section
        aria-label="PC Investigation Workspace"
        data-testid="investigation-empty-state"
        className="rounded-2xl bg-[#121A2F]/80 border border-white/[0.08] backdrop-blur-md p-8 sm:p-10 text-center space-y-4"
      >
        <div className="w-12 h-12 mx-auto rounded-xl bg-[#4F8CFF]/15 border border-[#4F8CFF]/30 flex items-center justify-center">
          <Microscope className="w-6 h-6 text-[#4F8CFF]" aria-hidden="true" />
        </div>
        <div className="space-y-1.5 max-w-xl mx-auto">
          <h2 className="text-xl font-display font-semibold text-white">
            Investigate My PC
          </h2>
          <p className="text-sm text-slate-300 leading-relaxed">
            Correlate Digital Twin snapshots, active incidents, timeline events, and the
            live process dependency graph to isolate root causes and generate one-click
            remediation actions.
          </p>
        </div>
        <button
          type="button"
          onClick={() => onRunInvestigation('Investigation View')}
          className="inline-flex items-center gap-2 px-5 py-2.5 text-sm font-medium text-white bg-[#4F8CFF] hover:bg-[#3B7BF6] rounded-xl transition-colors whitespace-nowrap"
        >
          <Microscope className="w-4 h-4" aria-hidden="true" />
          Investigate My PC
        </button>
      </section>
    );
  }

  const activeFinding =
    report.findings.find((f) => f.id === selectedFindingId) ?? report.findings[0];

  const dependencyProcess = activeFinding?.dependencyProcessId
    ? state.processes.find((p) => p.id === activeFinding.dependencyProcessId)
    : undefined;

  const isActionExecuted = activeFinding
    ? executedActionIds.includes(activeFinding.oneClickAction.id)
    : false;

  const statusTone =
    report.systemStatus === 'Nominal'
      ? 'text-[#00E676]'
      : report.systemStatus === 'Attention'
        ? 'text-[#FFB74D]'
        : 'text-[#FF5252]';

  return (
    <div data-testid="investigation-view" className="space-y-6">
      {/* Top Investigation Header & Scope Telemetry */}
      <section
        aria-label="Investigation Summary"
        className="rounded-2xl bg-[#121A2F]/85 border border-white/[0.09] backdrop-blur-md p-5 sm:p-6 space-y-5"
      >
        <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4">
          <div className="flex items-start gap-3.5 min-w-0">
            <div className="w-11 h-11 rounded-xl bg-[#4F8CFF]/15 border border-[#4F8CFF]/30 flex items-center justify-center shrink-0 mt-0.5">
              <Microscope className="w-5 h-5 text-[#4F8CFF]" aria-hidden="true" />
            </div>
            <div className="min-w-0 space-y-1">
              <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1">
                <h2 className="text-lg font-display font-semibold text-white">
                  Cortex Root-Cause Investigation
                </h2>
                <span className={`font-mono text-xs font-semibold ${statusTone}`}>
                  {report.systemStatus}
                </span>
                <span className="text-slate-600" aria-hidden="true">·</span>
                <span className="font-mono text-xs text-slate-400">
                  Source: {report.triggerSource}
                </span>
              </div>
              <p className="text-sm text-slate-300 leading-relaxed">
                {report.executiveSummary}
              </p>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2.5 shrink-0">
            <button
              type="button"
              onClick={() => onNavigate('command-center')}
              className="px-3.5 py-2 text-xs font-medium text-slate-300 hover:text-white bg-white/[0.04] hover:bg-white/[0.09] border border-white/10 rounded-lg transition-colors whitespace-nowrap shrink-0"
            >
              Command Center
            </button>
            <button
              type="button"
              onClick={() => onRunInvestigation('Investigation Re-scan')}
              data-testid="rerun-investigation-btn"
              className="inline-flex items-center gap-2 px-4 py-2 text-xs font-medium text-white bg-[#4F8CFF] hover:bg-[#3B7BF6] rounded-lg transition-colors whitespace-nowrap shrink-0"
            >
              <RefreshCw className="w-3.5 h-3.5" aria-hidden="true" />
              Investigate My PC
            </button>
          </div>
        </div>

        {/* Analyzed Engine Scope Metrics */}
        <div className="pt-4 border-t border-white/[0.07] grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-4 text-xs">
          <div>
            <div className="text-slate-400">Digital Twin Frames</div>
            <div className="font-mono tabular-nums text-sm font-semibold text-white mt-0.5">
              {report.scope.snapshotsAnalyzed} frames
            </div>
          </div>
          <div>
            <div className="text-slate-400">Timeline Coverage</div>
            <div className="font-mono tabular-nums text-sm font-semibold text-slate-200 mt-0.5">
              {report.scope.timelineRange}
            </div>
          </div>
          <div>
            <div className="text-slate-400">Incidents Correlated</div>
            <div className="font-mono tabular-nums text-sm font-semibold text-[#FFB74D] mt-0.5">
              {report.scope.activeIncidentsCount} active · {report.scope.incidentsAnalyzed} total
            </div>
          </div>
          <div>
            <div className="text-slate-400">Events Analyzed</div>
            <div className="font-mono tabular-nums text-sm font-semibold text-[#4F8CFF] mt-0.5">
              {report.scope.timelineEventsCorrelated} markers
            </div>
          </div>
          <div>
            <div className="text-slate-400">Process Graph Nodes</div>
            <div className="font-mono tabular-nums text-sm font-semibold text-white mt-0.5">
              {report.scope.processesAnalyzed} proc · {report.scope.dependencyNodesAnalyzed} nodes
            </div>
          </div>
          <div>
            <div className="text-slate-400">Health vs Baseline</div>
            <div className="font-mono tabular-nums text-sm font-semibold text-white mt-0.5">
              {report.scope.currentHealthScore}/100{' '}
              <span className="text-slate-400 font-normal">
                (from {report.scope.baselineHealthScore})
              </span>
            </div>
          </div>
        </div>
      </section>

      {/* Main Investigation Split: Ranked Root Causes + Detailed Investigation Report */}
      <div className="grid grid-cols-1 xl:grid-cols-12 gap-6 items-start">
        {/* Ranked Root Causes Selector */}
        <aside
          aria-label="Ranked Root Causes"
          data-testid="ranked-root-causes"
          className="xl:col-span-4 rounded-2xl bg-[#121A2F]/75 border border-white/[0.08] p-5 space-y-3"
        >
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <Layers className="w-4 h-4 text-[#4F8CFF]" aria-hidden="true" />
              <h3 className="text-sm font-display font-semibold text-white">
                Ranked Root Causes
              </h3>
            </div>
            <span className="font-mono tabular-nums text-xs text-slate-400">
              {report.findings.length} ranked
            </span>
          </div>

          <div className="space-y-2.5">
            {report.findings.map((finding) => {
              const selected = activeFinding?.id === finding.id;
              const sevColor =
                finding.severity === 'High'
                  ? 'text-[#FF5252]'
                  : finding.severity === 'Moderate'
                    ? 'text-[#FFB74D]'
                    : 'text-[#00E676]';
              return (
                <button
                  key={finding.id}
                  type="button"
                  onClick={() => selectFinding(finding.id)}
                  aria-pressed={selected}
                  className={`w-full text-left rounded-xl border p-3.5 transition-colors space-y-1.5 ${
                    selected
                      ? 'bg-[#4F8CFF]/15 border-[#4F8CFF]'
                      : 'bg-[#0B1020]/55 border-white/[0.07] hover:bg-white/[0.04]'
                  }`}
                >
                  <div className="flex items-center justify-between gap-2 text-xs font-mono tabular-nums">
                    <span className="text-[#4F8CFF] font-semibold">
                      Rank #{finding.rank}
                    </span>
                    <span className={sevColor}>
                      {finding.confidencePct}% conf · {finding.severity}
                    </span>
                  </div>
                  <div className="text-sm font-medium text-white leading-snug">
                    {finding.rootCause}
                  </div>
                  <div className="flex items-center justify-between gap-2 text-[11px] font-mono tabular-nums text-slate-400 pt-0.5">
                    <span>Started {finding.startedTime}</span>
                    <span className="text-[#00E676]">
                      {finding.potentialRecovery.summaryLabel}
                    </span>
                  </div>
                </button>
              );
            })}
          </div>
        </aside>

        {/* Primary Investigation Report Card */}
        {activeFinding && (
          <section
            aria-label="Investigation Report"
            data-testid="investigation-report-card"
            className="xl:col-span-8 rounded-2xl bg-[#121A2F]/80 border border-white/[0.08] p-5 sm:p-6 space-y-5"
          >
            {/* Report Header: Root Cause + Confidence + One Click Action */}
            <div className="flex flex-col md:flex-row md:items-start justify-between gap-4 pb-4 border-b border-white/[0.07]">
              <div className="space-y-1.5 min-w-0">
                <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1 text-xs font-mono tabular-nums">
                  <span className="text-[#4F8CFF] font-semibold">
                    Root Cause #{activeFinding.rank}
                  </span>
                  <span className="text-slate-600" aria-hidden="true">·</span>
                  <span data-testid="investigation-confidence" className="text-[#00E676] font-semibold">
                    Confidence: {activeFinding.confidencePct}%
                  </span>
                  {activeFinding.relatedIncidentCode && (
                    <>
                      <span className="text-slate-600" aria-hidden="true">·</span>
                      <span className="text-[#FFB74D]">
                        {activeFinding.relatedIncidentCode}
                      </span>
                    </>
                  )}
                </div>

                <h3
                  data-testid="investigation-root-cause"
                  className="text-lg font-display font-semibold text-white"
                >
                  {activeFinding.rootCause}
                </h3>
              </div>

              <button
                type="button"
                onClick={() => onExecuteOneClickAction(activeFinding.oneClickAction)}
                data-testid="investigation-one-click-action"
                className="inline-flex items-center gap-2 px-4 py-2.5 text-xs font-medium text-white bg-[#4F8CFF] hover:bg-[#3B7BF6] rounded-xl transition-colors whitespace-nowrap shrink-0"
              >
                {isActionExecuted ? (
                  <CheckCircle2 className="w-4 h-4 text-[#00E676]" aria-hidden="true" />
                ) : (
                  <Zap className="w-4 h-4" aria-hidden="true" />
                )}
                {activeFinding.oneClickAction.label}
              </button>
            </div>

            {/* Structured Investigation Telemetry Grid (Started Time, Impact, Trigger, Potential Recovery, Recommended Fix) */}
            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              <div className="rounded-xl bg-[#0B1020]/65 border border-white/[0.07] p-4 space-y-1">
                <div className="flex items-center gap-1.5 text-xs text-slate-400">
                  <Clock className="w-3.5 h-3.5 text-[#4F8CFF]" aria-hidden="true" />
                  Started Time
                </div>
                <div
                  data-testid="investigation-started-time"
                  className="font-mono tabular-nums text-sm font-semibold text-white"
                >
                  {activeFinding.startedTime}
                </div>
              </div>

              <div className="rounded-xl bg-[#0B1020]/65 border border-white/[0.07] p-4 space-y-1">
                <div className="flex items-center gap-1.5 text-xs text-slate-400">
                  <Sparkles className="w-3.5 h-3.5 text-[#00E676]" aria-hidden="true" />
                  Potential Recovery
                </div>
                <div
                  data-testid="investigation-potential-recovery"
                  className="font-mono tabular-nums text-sm font-semibold text-[#00E676]"
                >
                  {activeFinding.potentialRecovery.summaryLabel}
                  {activeFinding.potentialRecovery.healthGainPts > 0 && (
                    <span className="text-slate-400 font-normal ml-2">
                      (+{activeFinding.potentialRecovery.healthGainPts} health pts)
                    </span>
                  )}
                </div>
              </div>

              <div className="rounded-xl bg-[#0B1020]/65 border border-white/[0.07] p-4 space-y-1">
                <div className="flex items-center gap-1.5 text-xs text-slate-400">
                  <ShieldAlert className="w-3.5 h-3.5 text-[#FFB74D]" aria-hidden="true" />
                  Trigger
                </div>
                <div
                  data-testid="investigation-trigger"
                  className="text-sm font-medium text-white"
                >
                  {activeFinding.trigger}
                </div>
              </div>

              <div className="rounded-xl bg-[#0B1020]/65 border border-white/[0.07] p-4 space-y-1">
                <div className="flex items-center gap-1.5 text-xs text-slate-400">
                  <Activity className="w-3.5 h-3.5 text-[#FF5252]" aria-hidden="true" />
                  Impact
                </div>
                <div
                  data-testid="investigation-impact"
                  className="text-sm text-slate-200"
                >
                  {activeFinding.impact}
                </div>
              </div>
            </div>

            {/* Recommended Fix + One Click Action Context */}
            <div className="rounded-xl bg-[#0B1020]/70 border border-[#4F8CFF]/25 p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
              <div className="space-y-1 min-w-0">
                <div className="flex items-center gap-1.5 text-xs font-medium text-[#4F8CFF]">
                  <Wrench className="w-3.5 h-3.5" aria-hidden="true" />
                  Recommended Fix
                </div>
                <p
                  data-testid="investigation-recommended-fix"
                  className="text-sm font-medium text-white"
                >
                  {activeFinding.recommendedFix}
                </p>
                <p className="text-xs text-slate-400">
                  One Click Action: {activeFinding.oneClickAction.description}
                </p>
              </div>

              <button
                type="button"
                onClick={() => onJumpToDvrFrame(activeFinding.relatedFrameIndex)}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-slate-200 bg-white/[0.06] hover:bg-white/[0.11] border border-white/10 rounded-lg transition-colors whitespace-nowrap shrink-0"
              >
                <History className="w-3.5 h-3.5" aria-hidden="true" />
                Replay {activeFinding.relatedTimeLabel} in DVR
              </button>
            </div>

            {/* Evidence Chain */}
            <div className="space-y-3 pt-1">
              <div className="flex items-center justify-between">
                <h4 className="text-xs font-semibold uppercase tracking-wider text-slate-400">
                  Evidence
                </h4>
                <span className="font-mono tabular-nums text-xs text-slate-400">
                  {activeFinding.evidence.length} correlated signals
                </span>
              </div>

              <div
                data-testid="investigation-evidence-list"
                className="divide-y divide-white/[0.07] rounded-xl bg-[#0B1020]/55 border border-white/[0.07] px-4"
              >
                {activeFinding.evidence.map((ev) => (
                  <div
                    key={ev.id}
                    className="py-3 flex flex-col sm:flex-row sm:items-center justify-between gap-2.5"
                  >
                    <div className="min-w-0 space-y-0.5">
                      <div className="flex flex-wrap items-center gap-2 text-xs">
                        <span className="font-mono font-semibold text-[#4F8CFF]">
                          {ev.source}
                        </span>
                        <span className="text-slate-600" aria-hidden="true">·</span>
                        <span className="font-medium text-white">{ev.title}</span>
                      </div>
                      <p className="text-xs text-slate-400">{ev.detail}</p>
                    </div>

                    <div className="flex items-center gap-3 shrink-0">
                      <span className="font-mono tabular-nums text-xs text-[#FFB74D] whitespace-nowrap">
                        {ev.metric}
                      </span>
                      {typeof ev.frameIndex === 'number' && (
                        <button
                          type="button"
                          onClick={() => onJumpToDvrFrame(ev.frameIndex!)}
                          className="inline-flex items-center gap-1 text-xs font-mono text-slate-300 hover:text-white whitespace-nowrap"
                        >
                          <History className="w-3 h-3" aria-hidden="true" />
                          {ev.timeLabel ?? 'Frame'}
                        </button>
                      )}
                    </div>
                  </div>
                ))}
              </div>
            </div>

            {/* Affected Processes & Child Dependency Nodes */}
            <div className="space-y-3 pt-1">
              <div className="flex items-center justify-between">
                <h4 className="text-xs font-semibold uppercase tracking-wider text-slate-400">
                  Affected Processes
                </h4>
                <button
                  type="button"
                  onClick={() => onNavigate('processes')}
                  className="inline-flex items-center gap-1 text-xs font-medium text-[#4F8CFF] hover:text-blue-300 transition-colors"
                >
                  Open Process Analyzer
                  <ArrowUpRight className="w-3.5 h-3.5" aria-hidden="true" />
                </button>
              </div>

              {activeFinding.affectedProcesses.length === 0 ? (
                <div className="rounded-xl bg-[#0B1020]/55 border border-white/[0.07] p-4 text-xs text-slate-400">
                  No isolated runtime process leak — finding originates from disk cache or
                  boot startup configuration.
                </div>
              ) : (
                <div
                  data-testid="investigation-affected-processes"
                  className="grid grid-cols-1 md:grid-cols-2 gap-3"
                >
                  {activeFinding.affectedProcesses.map((proc) => (
                    <div
                      key={proc.processId}
                      className="rounded-xl bg-[#0B1020]/60 border border-white/[0.07] p-4 space-y-2.5"
                    >
                      <div className="flex flex-wrap items-start justify-between gap-2">
                        <div className="min-w-0">
                          <div className="flex items-center gap-2">
                            <Cpu className="w-3.5 h-3.5 text-[#4F8CFF] shrink-0" aria-hidden="true" />
                            <span className="text-sm font-semibold text-white">
                              {proc.name}
                            </span>
                          </div>
                          <div className="font-mono text-[11px] text-slate-400 mt-0.5">
                            {proc.executable} · {proc.activeChildren} active dependency nodes
                          </div>
                        </div>
                        <span
                          className={`font-mono text-xs font-semibold whitespace-nowrap shrink-0 ${
                            proc.riskTier === 'Critical'
                              ? 'text-[#FF5252]'
                              : proc.riskTier === 'Moderate'
                                ? 'text-[#FFB74D]'
                                : 'text-[#00E676]'
                          }`}
                        >
                          Risk {proc.riskScore}/100 ({proc.riskTier})
                        </span>
                      </div>

                      <div className="flex items-center gap-4 text-xs font-mono tabular-nums text-slate-300">
                        <span>RAM: {proc.ramGb} GB</span>
                        <span>CPU: {proc.cpuPct}%</span>
                      </div>

                      {proc.criticalChildren.length > 0 && (
                        <div className="pt-2 border-t border-white/[0.06] space-y-1">
                          {proc.criticalChildren.slice(0, 3).map((child) => (
                            <div
                              key={child.id}
                              className="flex items-center justify-between gap-2 text-[11px] font-mono tabular-nums"
                            >
                              <span className="text-slate-300 truncate">{child.name}</span>
                              <span className="text-slate-400 shrink-0">
                                {child.ramMb} MB · {child.status}
                              </span>
                            </div>
                          ))}
                        </div>
                      )}
                    </div>
                  ))}
                </div>
              )}
            </div>
          </section>
        )}
      </div>

      {/* Live Process Dependency Graph + Correlated Performance Timeline */}
      <div className="grid grid-cols-1 xl:grid-cols-12 gap-6 items-start">
        {dependencyProcess && (
          <section
            aria-label="Correlated Process Dependency Graph"
            className="xl:col-span-7 rounded-2xl bg-[#121A2F]/75 border border-white/[0.08] p-5 sm:p-6"
          >
            <ProcessDependencyGraph
              key={dependencyProcess.id}
              process={dependencyProcess}
              onChildAction={onChildNodeAction}
            />
          </section>
        )}

        <section
          aria-label="Correlated Performance Events Timeline"
          className={`${
            dependencyProcess ? 'xl:col-span-5' : 'xl:col-span-12'
          } rounded-2xl bg-[#121A2F]/75 border border-white/[0.08] p-5 sm:p-6 space-y-4`}
        >
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <History className="w-4 h-4 text-[#4F8CFF]" aria-hidden="true" />
              <h3 className="text-base font-display font-semibold text-white">
                Correlated Timeline Events
              </h3>
            </div>
            <button
              type="button"
              onClick={() => onNavigate('performance')}
              className="text-xs font-medium text-[#4F8CFF] hover:text-blue-300 transition-colors whitespace-nowrap"
            >
              Open Timeline DVR
            </button>
          </div>

          <div className="divide-y divide-white/[0.07] max-h-[430px] overflow-y-auto pr-1">
            {report.correlatedTimeline.map((ev) => (
              <div
                key={ev.id}
                className="py-3 first:pt-0 last:pb-0 flex items-start justify-between gap-3"
              >
                <div className="min-w-0 space-y-0.5">
                  <div className="flex flex-wrap items-center gap-2 text-xs font-mono tabular-nums">
                    <span className="text-[#4F8CFF] font-semibold">{ev.timeLabel}</span>
                    {ev.incidentCode && (
                      <>
                        <span className="text-slate-600" aria-hidden="true">·</span>
                        <span className="text-[#FF5252]">{ev.incidentCode}</span>
                      </>
                    )}
                    {ev.processName && (
                      <>
                        <span className="text-slate-600" aria-hidden="true">·</span>
                        <span className="text-slate-300">{ev.processName}</span>
                      </>
                    )}
                  </div>
                  <div className="text-sm font-medium text-white">{ev.label}</div>
                  <p className="text-xs text-slate-400">{ev.detail}</p>
                </div>

                <button
                  type="button"
                  onClick={() => onJumpToDvrFrame(ev.frameIndex)}
                  className="px-2.5 py-1 text-xs font-mono text-slate-200 bg-white/[0.05] hover:bg-white/[0.1] rounded-md transition-colors whitespace-nowrap shrink-0"
                >
                  Replay
                </button>
              </div>
            ))}
          </div>
        </section>
      </div>
    </div>
  );
}
