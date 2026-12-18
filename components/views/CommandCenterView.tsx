'use client';

import {
  Activity,
  ArrowUpRight,
  Cpu,
  HardDrive,
  History,
  MemoryStick,
  Microscope,
  Monitor,
  Network,
  ShieldCheck,
  Sparkles,
  Zap,
} from 'lucide-react';
import type {
  CortexState,
  GoalMode,
  NavSection,
  RootCauseRecommendedAction,
} from '@/lib/cortex-types';
import type { InvestigationOptions } from '@/lib/investigation-engine';
import {
  computeCommandInsightSummary,
  computeDigitalTwinStatus,
  computeDiskPct,
  computeHealthBreakdown,
  computePredictedDiskDays,
  computeRamForecast,
  computeRamPct,
  computeReclaimableStorageGb,
  computeRootCauseInsightReport,
  computeWhatChangedSummary,
  findIncidentFrameIndex,
} from '@/lib/cortex-engine';
import { useCortexStore } from '@/stores/cortexStore';
import { MiniSparkline } from '@/components/TelemetryChart';
import { ProvenanceBadge } from '@/components/ProvenanceBadge';
import { DvrTimelinePlayer } from '@/components/DvrTimelinePlayer';
import { WhatChangedPanel } from '@/components/observability/WhatChangedPanel';
import { DigitalTwinStatusWidget } from '@/components/observability/DigitalTwinStatusWidget';
import { IncidentCenterPanel } from '@/components/observability/IncidentCenterPanel';
import { ForecastPanel } from '@/components/observability/ForecastPanel';
import { AiRootCausePanel } from '@/components/observability/AiRootCausePanel';

const GOAL_MODES: GoalMode[] = [
  'Balanced',
  'Gaming Mode',
  'Maximize Battery',
  'Deep Focus',
];

interface CommandCenterViewProps {
  state: CortexState;
  streaming: boolean;
  onOptimizeAll: () => void;
  onOptimizeProcess: (processId: string) => void;
  onCleanStorage: () => void;
  onResolveIncident: (incidentId: string) => void;
  onChangeGoal: (goal: GoalMode) => void;
  onNavigate: (section: NavSection) => void;
  onInvestigate: (options?: InvestigationOptions) => void;
}

export function CommandCenterView({
  state,
  streaming,
  onOptimizeAll,
  onOptimizeProcess,
  onCleanStorage,
  onResolveIncident,
  onChangeGoal,
  onNavigate,
  onInvestigate,
}: CommandCenterViewProps) {
  const setDvrFrame = useCortexStore((s) => s.setDvrFrame);
  const archiveStats = useCortexStore((s) => s.archiveStats);
  const telemetryKind = useCortexStore((s) => s.telemetryKind);
  const liveSinceMs = useCortexStore((s) => s.liveSinceMs);
  const liveMode = telemetryKind === 'live';

  // Provenance (live mode): incidents are only shown when they were
  // DETECTED during this live session — the fabricated seed incidents from
  // the demo engine stay hidden.
  const liveIncidents = liveMode
    ? state.incidents.filter(
        (inc) => liveSinceMs !== null && Date.parse(inc.detectedIso) >= liveSinceMs - 2_000,
      )
    : state.incidents;

  // Provenance (live mode): demo-engine activity entries (including any
  // "action executed" fiction) are hidden; only real bridge outcomes,
  // real rejections and live detections remain.
  const visibleActivity = liveMode
    ? state.activityLog.filter((entry) => entry.provenance !== 'demo')
    : state.activityLog;

  const health = computeHealthBreakdown(state);
  const ramPct = computeRamPct(state.metrics);
  const diskPct = computeDiskPct(state.metrics);
  const reclaimableGb = computeReclaimableStorageGb(state);
  const insight = computeCommandInsightSummary(state);
  const ramForecast = computeRamForecast(state);
  const diskForecast = computePredictedDiskDays(state);
  const whatChanged = computeWhatChangedSummary(state);
  const rootCauseReport = computeRootCauseInsightReport(state);
  const twinStatus = computeDigitalTwinStatus(state, streaming, archiveStats);

  const highImpactProcs = state.processes.filter(
    (p) => !p.optimized && (p.impact === 'High' || p.isLeakSuspected),
  );
  const potentialRamGain = highImpactProcs
    .reduce((sum, p) => sum + p.estimatedSavingsGb, 0)
    .toFixed(1);

  const recent1m = state.timeSeries['1m'];

  const handleJumpToFrame = (frameIndex: number) => {
    setDvrFrame(frameIndex);
    if (typeof document !== 'undefined') {
      document
        .getElementById('command-center-dvr')
        ?.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
    }
  };

  const handleJumpToIncident = (incidentCode: string) => {
    const idx = findIncidentFrameIndex(state, incidentCode);
    handleJumpToFrame(idx);
  };

  const handleExecuteRecommendedAction = (action: RootCauseRecommendedAction) => {
    if (action.actionType === 'optimize_process' && action.targetId) {
      onOptimizeProcess(action.targetId);
    } else if (action.actionType === 'clean_storage') {
      onCleanStorage();
    } else {
      onOptimizeAll();
    }
  };

  const metricCards = [
    {
      id: 'cpu',
      label: 'CPU Load',
      value: `${state.metrics.cpuPct}`,
      unit: '%',
      meta: `${state.metrics.cpuFreqGhz} GHz · ${state.metrics.cpuTempC}°C`,
      icon: Cpu,
      color: '#4F8CFF',
      spark: recent1m.map((p) => p.cpu),
      target: 'performance' as NavSection,
    },
    {
      id: 'ram',
      label: 'Memory',
      value: `${ramPct}`,
      unit: '%',
      meta: `${state.metrics.ramUsedGb} / ${state.metrics.ramTotalGb} GB`,
      icon: MemoryStick,
      color: ramPct > 75 ? '#FFB74D' : '#00E676',
      spark: recent1m.map((p) => p.ram),
      target: 'processes' as NavSection,
    },
    {
      id: 'gpu',
      label: 'GPU Engine',
      value: `${state.metrics.gpuPct}`,
      unit: '%',
      meta: `${state.metrics.gpuVramUsedGb} GB VRAM · ${state.metrics.gpuTempC}°C`,
      icon: Monitor,
      color: '#818CF8',
      spark: recent1m.map((p) => p.gpu),
      target: 'performance' as NavSection,
    },
    {
      id: 'disk',
      label: 'Disk C:',
      value: `${diskPct}`,
      unit: '%',
      meta: `${state.metrics.diskUsedGb} / ${state.metrics.diskTotalGb} GB`,
      icon: HardDrive,
      color: diskPct > 80 ? '#FFB74D' : '#4F8CFF',
      spark: recent1m.map((p) => p.disk),
      target: 'storage' as NavSection,
    },
    {
      id: 'net',
      label: 'Network',
      value: `${state.metrics.networkDownMbps}`,
      unit: ' Mbps',
      meta: `Up ${state.metrics.networkUpMbps} Mbps · Low jitter`,
      icon: Network,
      color: '#00E676',
      spark: recent1m.map((p) => Math.min(100, Math.round(p.networkMbps / 2))),
      target: 'performance' as NavSection,
    },
  ];

  return (
    <div className="space-y-6">
      {/* Top AI Insight Bar */}
      <section
        aria-label="AI Insight Bar"
        data-testid="ai-insight-bar"
        className={`rounded-2xl border backdrop-blur-md px-5 py-4 flex flex-col lg:flex-row lg:items-center justify-between gap-4 ${
          insight.isDegraded
            ? 'bg-[#181D34]/90 border-[#FFB74D]/35'
            : 'bg-[#121A2F]/85 border-[#00E676]/30'
        }`}
      >
        <div className="flex items-start sm:items-center gap-3 min-w-0">
          <Sparkles
            className={`w-4 h-4 shrink-0 mt-0.5 sm:mt-0 ${
              insight.isDegraded ? 'text-[#FFB74D]' : 'text-[#00E676]'
            }`}
            aria-hidden="true"
          />
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-sm">
              <span
                className={`font-mono text-xs font-semibold tracking-wide uppercase ${
                  insight.isDegraded ? 'text-[#FFB74D]' : 'text-[#00E676]'
                }`}
              >
                {insight.isDegraded ? 'AI Detected' : 'AI Nominal'}
              </span>
              <ProvenanceBadge
                kind={liveMode ? 'estimated' : 'demo'}
                testId="insight-bar-provenance"
              />
              <span className="text-slate-600" aria-hidden="true">·</span>
              {insight.isDegraded ? (
                <span className="text-white font-medium">
                  System performance down {insight.degradationPct}% · Root cause:{' '}
                  <strong className="font-semibold">{insight.rootCause}</strong> · Potential
                  recovery:{' '}
                  <span className="font-mono tabular-nums text-[#00E676]">
                    {insight.potentialRecoveryGb} GB
                  </span>
                </span>
              ) : (
                <span className="text-white font-medium">
                  Desktop operating within nominal envelope · Goal:{' '}
                  <span className="text-[#4F8CFF]">{state.activeGoal}</span>
                </span>
              )}
            </div>
            <p
              data-testid="ram-forecast-line"
              className={`text-xs font-mono tabular-nums mt-1 ${
                ramForecast.minutesTo95Pct ? 'text-[#FF5252]' : 'text-slate-400'
              }`}
            >
              {ramForecast.forecastText}
            </p>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2 shrink-0">
          <button
            type="button"
            onClick={() => onInvestigate({ triggerSource: 'Top AI Banner' })}
            data-testid="investigate-pc-banner-btn"
            className="inline-flex items-center gap-1.5 px-3.5 py-1.5 text-xs font-medium text-white bg-[#4F8CFF] hover:bg-[#3B7BF6] rounded-lg transition-colors whitespace-nowrap shrink-0"
          >
            <Microscope className="w-3.5 h-3.5" aria-hidden="true" />
            Investigate My PC
          </button>
          <button
            type="button"
            onClick={() => handleJumpToFrame(whatChanged.targetFrameIndex)}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-slate-200 bg-white/[0.05] hover:bg-white/[0.1] border border-white/10 rounded-lg transition-colors whitespace-nowrap shrink-0"
          >
            <History className="w-3.5 h-3.5" aria-hidden="true" />
            Inspect Incident
          </button>
          {insight.isDegraded && (
            <button
              type="button"
              onClick={onOptimizeAll}
              className="inline-flex items-center gap-1.5 px-3.5 py-1.5 text-xs font-medium text-slate-200 bg-white/[0.07] hover:bg-white/[0.12] border border-white/10 rounded-lg transition-colors whitespace-nowrap shrink-0"
            >
              <Zap className="w-3.5 h-3.5 text-[#FFB74D]" aria-hidden="true" />
              Resolve Bottlenecks
            </button>
          )}
        </div>
      </section>

      {/* Primary Observability Split: Promoted Timeline DVR + What Changed? & Digital Twin Status */}
      <div className="grid grid-cols-1 xl:grid-cols-12 gap-6 items-start">
        <div className="xl:col-span-8 min-w-0">
          <DvrTimelinePlayer
            compact
            onExpandFullDvr={() => onNavigate('performance')}
          />
        </div>

        <div className="xl:col-span-4 space-y-6">
          <WhatChangedPanel
            summary={whatChanged}
            onJumpToTimeline={handleJumpToFrame}
            onOpenFullDvr={() => onNavigate('performance')}
          />
          <DigitalTwinStatusWidget status={twinStatus} />
        </div>
      </div>

      {/* Explainable System Health Overview */}
      <section
        aria-label="System Health Overview"
        data-testid="explainable-system-health"
        className="rounded-2xl bg-[#121A2F]/80 border border-white/[0.08] backdrop-blur-md p-5 sm:p-6"
      >
        <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-6">
          <div className="flex items-start sm:items-center gap-4">
            <div className="w-12 h-12 rounded-xl bg-[#4F8CFF]/15 border border-[#4F8CFF]/30 flex items-center justify-center shrink-0">
              <ShieldCheck className="w-6 h-6 text-[#4F8CFF]" aria-hidden="true" />
            </div>
            <div>
              <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
                <h2 className="text-lg font-display font-semibold text-white">
                  System Health
                </h2>
                <span
                  data-testid="health-score-value"
                  className="font-mono tabular-nums text-2xl font-semibold text-white"
                >
                  {health.score}/100
                </span>
                <span
                  className={`text-xs font-medium ${
                    health.statusLabel === 'Healthy'
                      ? 'text-[#00E676]'
                      : health.statusLabel === 'Attention'
                        ? 'text-[#FFB74D]'
                        : 'text-[#FF5252]'
                  }`}
                >
                  {health.statusLabel}
                </span>
              </div>
              <p className="text-xs font-mono text-slate-300 mt-1">
                {health.explanation}
              </p>
              <p className="text-xs text-slate-400 mt-0.5">
                {highImpactProcs.length > 0
                  ? `${highImpactProcs.length} active memory bottlenecks · ${reclaimableGb} GB reclaimable storage`
                  : 'All active workloads operating within nominal envelopes'}
              </p>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-3 shrink-0">
            <button
              type="button"
              onClick={() => onInvestigate({ triggerSource: 'Command Center' })}
              data-testid="investigate-pc-command-btn"
              className="inline-flex items-center gap-2 px-4 py-2 text-sm font-medium text-white bg-[#4F8CFF]/20 hover:bg-[#4F8CFF]/30 border border-[#4F8CFF]/40 rounded-lg transition-colors whitespace-nowrap shrink-0"
            >
              <Microscope className="w-4 h-4 text-[#4F8CFF]" aria-hidden="true" />
              Investigate My PC
            </button>
            <button
              type="button"
              onClick={() => onNavigate('copilot')}
              className="px-4 py-2 text-sm font-medium text-slate-200 bg-white/[0.05] hover:bg-white/[0.1] border border-white/10 rounded-lg transition-colors whitespace-nowrap shrink-0"
            >
              Ask AI Copilot
            </button>
            <button
              type="button"
              onClick={onOptimizeAll}
              disabled={highImpactProcs.length === 0}
              className="inline-flex items-center gap-2 px-4 py-2 text-sm font-medium text-white bg-[#4F8CFF] hover:bg-[#3B7BF6] disabled:opacity-50 disabled:cursor-not-allowed rounded-lg transition-colors whitespace-nowrap shrink-0"
            >
              <Zap className="w-4 h-4" aria-hidden="true" />
              {highImpactProcs.length > 0
                ? `Optimize Now (${potentialRamGain} GB)`
                : 'System Optimized'}
            </button>
          </div>
        </div>

        {/* Goal-Based AI Policy Selector */}
        <div className="mt-5 pt-4 border-t border-white/[0.07] flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div>
            <span className="text-xs font-medium text-slate-300">Goal-Based AI Operator</span>
            <span className="text-slate-600 mx-2" aria-hidden="true">·</span>
            <span className="text-xs text-slate-400">
              Automatically tunes background processes and power envelopes
            </span>
          </div>
          <div
            role="radiogroup"
            aria-label="Goal-Based AI Optimization Mode"
            className="flex flex-wrap items-center gap-1 p-1 rounded-lg bg-[#0B1020]/70 border border-white/[0.07]"
          >
            {GOAL_MODES.map((goal) => {
              const active = state.activeGoal === goal;
              return (
                <button
                  key={goal}
                  type="button"
                  role="radio"
                  aria-checked={active}
                  onClick={() => onChangeGoal(goal)}
                  className={`px-3 py-1 text-xs font-medium rounded-md transition-colors whitespace-nowrap shrink-0 ${
                    active
                      ? 'bg-[#4F8CFF] text-white'
                      : 'text-slate-400 hover:text-white'
                  }`}
                >
                  {goal}
                </button>
              );
            })}
          </div>
        </div>

        {/* Explainable 5 Contributing Health Factors */}
        <div className="mt-4 pt-4 border-t border-white/[0.07] grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-4">
          {health.factors.map((factor) => (
            <div key={factor.id} className="space-y-1.5">
              <div className="flex items-center justify-between gap-2 text-xs">
                <span className="text-slate-200 font-medium truncate">{factor.label}</span>
                <span className="font-mono tabular-nums text-white font-semibold shrink-0">
                  {factor.score}/100
                </span>
              </div>
              <div className="h-1.5 rounded-full bg-white/[0.07] overflow-hidden">
                <div
                  className="h-full rounded-full transition-all duration-300"
                  style={{
                    width: `${factor.score}%`,
                    backgroundColor:
                      factor.status === 'Healthy'
                        ? '#00E676'
                        : factor.status === 'Attention'
                          ? '#FFB74D'
                          : '#FF5252',
                  }}
                />
              </div>
              <div className="space-y-0.5 text-[11px] font-mono tabular-nums">
                <p className="text-slate-300 leading-snug">{factor.detail}</p>
                <p
                  className={
                    factor.penaltyPts > 0 ? 'text-[#FFB74D]' : 'text-[#00E676]'
                  }
                >
                  {factor.weightPct}% wt ·{' '}
                  {factor.penaltyPts > 0 ? `-${factor.penaltyPts}` : '0'} pts
                </p>
              </div>
            </div>
          ))}
        </div>
      </section>

      {/* 5 Live Metric Panels */}
      <section aria-label="Core Hardware Telemetry" className="space-y-4">
        <div className="flex items-center justify-between gap-3">
          <h3 className="text-sm font-display font-semibold text-white">
            Core Hardware Telemetry
          </h3>
          <ProvenanceBadge
            kind={liveMode ? 'measured' : 'demo'}
            testId="telemetry-provenance"
          />
        </div>
        <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-5 gap-4">
        {metricCards.map((card) => {
          const Icon = card.icon;
          return (
            <button
              key={card.id}
              type="button"
              onClick={() => onNavigate(card.target)}
              className="text-left rounded-xl bg-[#121A2F]/75 hover:bg-[#16203A] border border-white/[0.08] p-4 transition-colors group"
            >
              <span className="flex items-center justify-between gap-2">
                <span className="text-xs font-medium text-slate-400 flex items-center gap-1.5">
                  <Icon className="w-3.5 h-3.5 text-slate-400 group-hover:text-white transition-colors" aria-hidden="true" />
                  {card.label}
                </span>
                <ArrowUpRight className="w-3.5 h-3.5 text-slate-500 group-hover:text-[#4F8CFF] transition-colors" aria-hidden="true" />
              </span>
              <span className="mt-3 flex items-center justify-between gap-2">
                <span
                  data-testid={`metric-${card.id}`}
                  className="font-mono tabular-nums text-2xl font-semibold text-white whitespace-nowrap"
                >
                  {card.value}
                  <span className="text-sm font-normal text-slate-400">{card.unit}</span>
                </span>
                <MiniSparkline values={card.spark} color={card.color} />
              </span>
              <span className="block text-xs text-slate-400 font-mono tabular-nums mt-2 truncate">
                {card.meta}
              </span>
            </button>
          );
        })}
        </div>
      </section>

      {/* Root Cause Analysis + Forecast Panel */}
      <div className="grid grid-cols-1 xl:grid-cols-12 gap-6 items-stretch">
        <div className="xl:col-span-7 flex">
          <div className="w-full flex flex-col [&>section]:flex-1">
            <AiRootCausePanel
              report={rootCauseReport}
              provenance={liveMode ? 'estimated' : 'demo'}
              onExecuteAction={handleExecuteRecommendedAction}
              onJumpToFrame={handleJumpToFrame}
              onInvestigateProcesses={() => onNavigate('processes')}
            />
          </div>
        </div>

        <div className="xl:col-span-5 flex">
          <div className="w-full flex flex-col [&>section]:flex-1">
            <ForecastPanel
              ramPct={ramPct}
              ramUsedGb={state.metrics.ramUsedGb}
              ramTotalGb={state.metrics.ramTotalGb}
              ramMinutesTo95={ramForecast.minutesTo95Pct}
              ramForecastText={ramForecast.forecastText}
              provenance="demo"
              diskPct={diskPct}
              diskUsedGb={state.metrics.diskUsedGb}
              diskTotalGb={state.metrics.diskTotalGb}
              diskPredictedPct21d={diskForecast.predictedPct}
              diskDaysTo95={diskForecast.daysUntilThreshold}
              onMitigateRam={() => onOptimizeProcess('vscode')}
              onOpenStorage={() => onNavigate('storage')}
            />
          </div>
        </div>
      </div>

      {/* Bottom Split: Incident Center + Autonomous Activity Log */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
        <div className="lg:col-span-7">
          <IncidentCenterPanel
            incidents={liveIncidents}
            provenance={liveMode ? 'estimated' : 'demo'}
            onResolveIncident={onResolveIncident}
            onJumpToIncident={handleJumpToIncident}
            onViewAllReports={() => onNavigate('alerts-reports')}
            onInvestigate={(focusIncidentId) =>
              onInvestigate({
                triggerSource: 'Incident Center',
                focusIncidentId,
              })
            }
          />
        </div>

        <section
          aria-label="Live System Activity Timeline"
          data-testid="activity-log-panel"
          className="lg:col-span-5 rounded-2xl bg-[#121A2F]/75 border border-white/[0.08] p-5 sm:p-6"
        >
          <div className="flex items-center justify-between gap-4 mb-4">
            <div className="flex items-center gap-2">
              <Activity className="w-4 h-4 text-[#4F8CFF]" aria-hidden="true" />
              <h3 className="text-base font-display font-semibold text-white">
                Autonomous Activity Log
              </h3>
              <ProvenanceBadge
                kind={liveMode ? 'real' : 'demo'}
                testId="activity-log-provenance"
              />
            </div>
            <button
              type="button"
              onClick={() => onNavigate('alerts-reports')}
              className="text-xs font-medium text-[#4F8CFF] hover:text-blue-300 transition-colors whitespace-nowrap"
            >
              Export Report
            </button>
          </div>

          {liveMode ? (
            <p
              data-testid="activity-live-note"
              className="text-xs text-slate-400 leading-relaxed mb-3"
            >
              Live mode shows only verified events: real execution-bridge
              outcomes, honest refusals, and detections from live telemetry.
              Simulated-engine entries are hidden in this mode.
            </p>
          ) : null}

          <div className="divide-y divide-white/[0.07]">
            {visibleActivity.length === 0 ? (
              <div
                data-testid="activity-empty-state"
                className="py-8 text-center text-sm text-slate-400"
              >
                {liveMode
                  ? 'No real actions executed yet — live mode is read-only; executed bridge actions appear here after OS verification.'
                  : 'No activity recorded yet.'}
              </div>
            ) : (
              visibleActivity.slice(0, 6).map((entry) => (
              <div key={entry.id} className="py-3 first:pt-0 last:pb-0 flex items-start justify-between gap-4">
                <div className="min-w-0">
                  <div className="flex items-center gap-2 text-xs text-slate-400 flex-wrap">
                    <span className="font-mono tabular-nums">{entry.timestamp}</span>
                    <span aria-hidden="true">·</span>
                    <span className="text-slate-300 font-medium">{entry.actor}</span>
                    <ProvenanceBadge kind={entry.provenance} compact testId={`activity-provenance-${entry.id}`} />
                  </div>
                  <p className="text-sm text-white mt-0.5">{entry.summary}</p>
                </div>
                <span
                  className={`text-xs font-mono tabular-nums whitespace-nowrap shrink-0 ${
                    entry.provenance === 'real' ? 'text-[#00E676]' : 'text-slate-400'
                  }`}
                >
                  {entry.outcome}
                </span>
              </div>
              ))
            )}
          </div>
        </section>
      </div>
    </div>
  );
}
